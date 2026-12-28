/**
 * Trains the note models (src/note-model.ts) on songs whose score is known.
 *
 *   npx tsx scripts/note-train.ts eval bass     # accuracy on songs the model was not trained on
 *   npx tsx scripts/note-train.ts build bass    # train on everything, update src/note-models.json
 *   npx tsx scripts/note-train.ts calibrate bass # only renew what the app's accuracy estimate is based on
 */
import '../src/tfshim';
import * as tf from '@tensorflow/tfjs-node';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { addCounts as add, calibrate, expectedCounts, f1, LOWEST_CERTAINTY, type NoteCounts as Counts } from '../src/accuracy';
import { decodeMono } from '../src/audio';
import { decodeNotes, FEATURES, frameTime, NOTE_RANGES, noteFeatures, noteInputs, notePosteriors, type NoteInputs, type NoteModel, type TrainedPart } from '../src/note-model';
import type { Note } from '../src/parts';
import { noteActivations } from '../src/transcribe';
import { groupBars, listSongs, type LabelledNote } from './songs';

const MODELS = new URL('../src/note-models.json', import.meta.url);
const SCORE_PART: Record<TrainedPart, string> = { vocals: 'vocal', lead_guitar: 'guitar2', rhythm_guitar: 'guitar1', bass: 'bass' };
const SR = 22050;
/** With one song some of its bars are held out of training, with more a whole song at a time: what the app gets is a new song. */
const BAR_FOLDS = 4;
/** The songs are also learned higher and faster, lower and slower, so that nothing hangs on their own key and tempo. */
const TRANSPOSITIONS = [0, -3, 3];
/** Of the frames without a note start, the part that is learned from. */
const REST_SHARE = 0.67;
const EPOCHS = 8;
const BATCH = 512;
/** Target around the frame a note starts in: neighbours are nearly right. */
const ONSET_SHAPE: [number, number][] = [[-2, 0.3], [-1, 0.8], [0, 1], [1, 0.8], [2, 0.3]];

const [mode, id] = process.argv.slice(2) as [string, TrainedPart];
if (!['eval', 'build', 'calibrate'].includes(mode) || !NOTE_RANGES[id]) {
  console.error(`Usage: npx tsx scripts/note-train.ts eval|build|calibrate ${Object.keys(NOTE_RANGES).join('|')}`);
  process.exit(1);
}
const range = NOTE_RANGES[id];
const pitches = range.maxPitch - range.minPitch + 1;

interface Take {
  song: string;
  inputs: NoteInputs;
  notes: LabelledNote[];
  onsets: Float32Array;
  holds: Float32Array;
  group: (time: number) => number;
  original: boolean;
}

function resample(audio: Float32Array, rate: number): Float32Array {
  return Float32Array.from({ length: Math.floor(audio.length / rate) }, (_, i) => {
    const at = i * rate;
    const k = Math.floor(at);
    return audio[k] + (at - k) * ((audio[k + 1] ?? 0) - audio[k]);
  });
}

function targets(notes: LabelledNote[], frames: number) {
  const onsets = new Float32Array(frames * pitches);
  const holds = new Float32Array(frames * pitches);
  const times = Float64Array.from({ length: frames }, (_, f) => frameTime(f));
  const frameAt = (time: number) => {
    let f = Math.max(0, Math.round((time * SR) / 256));
    while (f < frames - 1 && Math.abs(times[f + 1] - time) < Math.abs(times[f] - time)) f++;
    return Math.min(frames - 1, f);
  };
  for (const n of notes) {
    const p = n.pitch - range.minPitch;
    if (p < 0 || p >= pitches) continue;
    const start = frameAt(n.time);
    for (const [d, v] of ONSET_SHAPE) {
      const i = (start + d) * pitches + p;
      if (start + d >= 0 && start + d < frames) onsets[i] = Math.max(onsets[i], v);
    }
    for (let f = start; f < frameAt(n.time + n.duration); f++) holds[f * pitches + p] = 1;
  }
  return { onsets, holds };
}

/** One voice at a time: harmonies would only confuse the melody, which is the middle of three voices or the upper of two. */
function mainVoice(notes: LabelledNote[]): LabelledNote[] {
  const chords = new Map<number, LabelledNote[]>();
  for (const n of notes) chords.set(n.time, [...(chords.get(n.time) ?? []), n]);
  return [...chords.values()].map((chord) => chord.sort((x, y) => y.pitch - x.pitch)[chord.length === 3 ? 1 : 0]);
}

async function loadTakes(): Promise<Take[]> {
  const takes: Take[] = [];
  const songs = listSongs().filter((s) => s.parts[SCORE_PART[id]]?.length);
  for (const [index, song] of songs.entries()) {
    let notes = song.parts[SCORE_PART[id]];
    const audio = await decodeMono(song.stem(id), SR);
    if (range.polyphony === 1) notes = mainVoice(notes);
    const group = songs.length > 1 ? () => index : groupBars(song, notes, BAR_FOLDS);
    for (const semitones of TRANSPOSITIONS) {
      const rate = 2 ** (semitones / 12);
      const moved = semitones ? resample(audio, rate) : audio;
      const movedNotes = notes.map((n) => ({ time: n.time / rate, duration: n.duration / rate, pitch: n.pitch + semitones }));
      const inputs = noteInputs(moved, await noteActivations(moved));
      takes.push({ song: song.name, inputs, notes: movedNotes, ...targets(movedNotes, inputs.frames), group: (t) => group(t * rate), original: !semitones });
    }
  }
  return takes;
}

/** One table for all rounds of training: it takes gigabytes, and the last one is not freed before the next is made. */
let table = new Float32Array(0);

async function train(takes: Take[], use: (group: number) => boolean): Promise<Untuned> {
  // Nearly all frames are silent for nearly all pitches: keep every start, some of the rest, few of the obvious.
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  // There are millions of them, so plain numbers: which take, and where in it.
  const picked = { take: [] as number[], at: [] as number[] };
  for (const [t, take] of takes.entries()) {
    const { inputs, onsets, holds } = take;
    for (let f = 0; f < inputs.frames; f++) {
      if (!use(take.group(frameTime(f)))) continue;
      for (let p = 0; p < pitches; p++) {
        const i = f * pitches + p;
        const key = p + range.minPitch - 21;
        const hinted = inputs.activations[f * 176 + key] > 0.15 || inputs.activations[f * 176 + 88 + key] > 0.1;
        const keep = onsets[i] > 0 ? 1 : (holds[i] ? 0.5 : hinted ? 0.7 : 0.06) * REST_SHARE;
        if (random() < keep) {
          picked.take.push(t);
          picked.at.push(i);
        }
      }
    }
  }
  const count = picked.at.length;
  if (table.length < count * FEATURES) table = new Float32Array(Math.ceil(count * 1.5) * FEATURES); // Room for a later round with more songs; unused room costs nothing.
  const x = table.subarray(0, count * FEATURES);
  const y = new Float32Array(count * 2);
  picked.at.forEach((i, j) => {
    const take = takes[picked.take[j]];
    noteFeatures(take.inputs, Math.floor(i / pitches), (i % pitches) + range.minPitch, x, j * FEATURES);
    y[2 * j] = take.onsets[i];
    y[2 * j + 1] = take.holds[i];
  });
  const mean = new Array<number>(FEATURES).fill(0);
  const std = new Array<number>(FEATURES).fill(0);
  for (let i = 0; i < x.length; i++) mean[i % FEATURES] += x[i] / count;
  for (let i = 0; i < x.length; i++) std[i % FEATURES] += (x[i] - mean[i % FEATURES]) ** 2 / count;
  for (let k = 0; k < FEATURES; k++) std[k] = Math.sqrt(std[k]) || 1;
  for (let i = 0; i < x.length; i++) x[i] = (x[i] - mean[i % FEATURES]) / std[i % FEATURES];

  const model = tf.sequential({
    layers: [
      tf.layers.dense({ inputShape: [FEATURES], units: 64, activation: 'relu', kernelRegularizer: tf.regularizers.l2({ l2: 1e-4 }) }),
      tf.layers.dropout({ rate: 0.2 }),
      tf.layers.dense({ units: 32, activation: 'relu' }),
      tf.layers.dense({ units: 2, activation: 'sigmoid' }),
    ],
  });
  model.compile({ optimizer: tf.train.adam(1e-3), loss: 'binaryCrossentropy' });
  // Batch by batch: model.fit wants everything as a tensor, a second copy of gigabytes.
  const [batchX, batchY] = [new Float32Array(BATCH * FEATURES), new Float32Array(BATCH * 2)];
  const order = Uint32Array.from({ length: count }, (_, i) => i);
  for (let epoch = 0; epoch < EPOCHS; epoch++) {
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let from = 0; from < count; from += BATCH) {
      const batch = order.subarray(from, from + BATCH);
      const [bx, by] = [batchX.subarray(0, batch.length * FEATURES), batchY.subarray(0, batch.length * 2)];
      batch.forEach((row, j) => {
        bx.set(x.subarray(row * FEATURES, (row + 1) * FEATURES), j * FEATURES);
        by.set(y.subarray(row * 2, (row + 1) * 2), j * 2);
      });
      const [xs, ys] = [tf.tensor2d(bx, [batch.length, FEATURES]), tf.tensor2d(by, [batch.length, 2])];
      await model.trainOnBatch(xs, ys);
      xs.dispose();
      ys.dispose();
    }
  }
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  const layers = model.layers
    .filter((l) => l.getClassName() === 'Dense')
    .map((l) => {
      const [kernel, bias] = l.getWeights();
      return { kernel: (kernel.arraySync() as number[][]).map((r) => r.map(round)), bias: Array.from(bias.dataSync(), round) };
    });
  model.dispose();
  return { mean: mean.map(round), std: std.map(round), layers };
}

const NONE: Counts = { right: 0, found: 0, written: 0 };

/** A note counts when its pitch is right and it starts within 50 ms. */
function compare(found: Note[], written: LabelledNote[]): Counts & { rightNotes: Set<Note> } {
  const used = new Set<LabelledNote>();
  const rightNotes = new Set<Note>();
  for (const n of found) {
    const match = written.find((w) => !used.has(w) && w.pitch === n.pitch && Math.abs(w.time - n.start) <= 0.05);
    if (!match) continue;
    used.add(match);
    rightNotes.add(n);
  }
  return { right: used.size, found: found.length, written: written.length, rightNotes };
}

function score(take: Take, notes: Note[], use: (group: number) => boolean): Counts {
  return compare(notes.filter((n) => use(take.group(n.start))), take.notes.filter((n) => use(take.group(n.time))));
}

type Untuned = Omit<NoteModel, 'onsetThreshold' | 'holdThreshold'>;
interface HeldOut {
  take: Take;
  fold: number;
  posteriors: ReturnType<typeof notePosteriors>;
}

/** What models hear in the bars they were not trained on. */
async function heldOut(takes: Take[]): Promise<HeldOut[]> {
  const out: HeldOut[] = [];
  const songs = new Set(takes.map((t) => t.song)).size;
  for (let fold = 0; fold < (songs > 1 ? songs : BAR_FOLDS); fold++) {
    const model = await train(takes, (g) => g !== fold);
    for (const take of takes.filter((t) => t.original && (songs === 1 || t.group(0) === fold))) out.push({ take, fold, posteriors: notePosteriors(take.inputs, model as NoteModel, range) });
  }
  return out;
}

const noteScore = (heard: HeldOut[], onsetThreshold: number) =>
  heard.map(({ take, fold, posteriors }) => score(take, decodeNotes(posteriors, range, { onsetThreshold, holdThreshold: 0.4 }), (g) => g === fold)).reduce(add, NONE);

/** Frames in which a pitch sounds, found and written. */
function holdScore(heard: HeldOut[], threshold: number): Counts {
  const c = { ...NONE };
  for (const { take, fold, posteriors } of heard)
    for (let f = 0; f < take.inputs.frames; f++) {
      if (take.group(frameTime(f)) !== fold) continue;
      for (let i = f * pitches; i < (f + 1) * pitches; i++) {
        const found = posteriors.holds[i] >= threshold;
        if (found) c.found++;
        if (take.holds[i]) c.written++;
        if (found && take.holds[i]) c.right++;
      }
    }
  return c;
}

/**
 * Thresholds must come from music the model has not seen: it is overconfident on the rest. Of those that do about
 * equally well the highest is taken, for a sheet with fewer wrong notes.
 */
function pickThreshold(name: string, options: number[], scoreAt: (t: number) => Counts): number {
  const scores = options.map((t) => f1(scoreAt(t)));
  console.log(`${id} ${name}: ${options.map((t, i) => `${t}: ${(100 * scores[i]).toFixed(0)}%`).join('  ')}`);
  return options[scores.findLastIndex((v) => v >= Math.max(...scores) - 0.015)];
}

/** How certain the models are of each candidate in unseen bars, and whether it is a note, per fold. */
function certainty(heard: HeldOut[], onsetThreshold: number, holdThreshold: number) {
  return heard.map(({ take, fold, posteriors }) => {
    const notes = decodeNotes(posteriors, range, { onsetThreshold: LOWEST_CERTAINTY, holdThreshold }).filter((n) => take.group(n.start) === fold);
    const { rightNotes, written } = compare(notes, take.notes.filter((n) => take.group(n.time) === fold));
    const kept = compare(notes.filter((n) => n.velocity >= onsetThreshold), take.notes.filter((n) => take.group(n.time) === fold));
    return { candidates: notes.map((n) => ({ certainty: n.velocity, right: rightNotes.has(n) })), written, real: f1(kept) };
  });
}

const takes = await loadTakes();
if (!takes.length) throw new Error(`No song in training_data has an aligned "${SCORE_PART[id]}" part and stems in the app.`);
const percent = (v: number) => `${(100 * v).toFixed(0)}%`;
const report = (label: string, c: Counts) => console.log(`${id} ${label}: precision ${percent(c.right / c.found)}, recall ${percent(c.right / c.written)}, F1 ${percent(f1(c))}`);
if (mode === 'eval' && existsSync(MODELS)) {
  const current = JSON.parse(readFileSync(MODELS, 'utf8'))[id] as NoteModel | undefined;
  if (current) for (const take of takes.filter((t) => t.original)) report(`current model, ${take.song}`, score(take, decodeNotes(notePosteriors(take.inputs, current, range), range, current), () => true));
}
const heard = await heldOut(takes);
const onsetThreshold = pickThreshold('onset', [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5], (t) => noteScore(heard, t));
const holdThreshold = pickThreshold('hold', [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5], (t) => holdScore(heard, t));
const recordingOf = new Map(listSongs().map((s) => [s.name, s.recording]));
for (const song of new Set(takes.map((t) => t.song))) report(`not trained on ${song} (${recordingOf.get(song)})`, noteScore(heard.filter((h) => h.take.song === song), onsetThreshold));
report('not trained on, all', noteScore(heard, onsetThreshold));
const folds = certainty(heard, onsetThreshold, holdThreshold);
const calibrationOf = (list: typeof folds) => calibrate(list.flatMap((f) => f.candidates), list.reduce((n, f) => n + f.written, 0));
const calibration = calibrationOf(folds);
console.log(`${id}: accuracy estimated from the others / real, per fold: ${folds
  .map((f) => `${percent(f1(expectedCounts(f.candidates.map((c) => c.certainty), onsetThreshold, calibrationOf(folds.filter((o) => o !== f)))))} / ${percent(f.real)}`)
  .join('  ')}`);
if (mode === 'calibrate') {
  const models = JSON.parse(readFileSync(MODELS, 'utf8'));
  writeFileSync(MODELS, JSON.stringify({ ...models, [id]: { ...models[id], calibration } }) + '\n');
}
if (mode === 'build') {
  const model: NoteModel = { ...(await train(takes, () => true)), onsetThreshold, holdThreshold, calibration };
  const models = existsSync(MODELS) ? JSON.parse(readFileSync(MODELS, 'utf8')) : {};
  writeFileSync(MODELS, JSON.stringify({ ...models, [id]: model }) + '\n');
  console.log(`${id}: onset ${onsetThreshold}, hold ${holdThreshold}, wrote src/note-models.json`);
}

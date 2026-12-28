/**
 * Trains the drum hit classifier on real acoustic drum recordings: the Drummer Apple Loops bundled with
 * GarageBand/Logic (audio + embedded MIDI performance), and the drum stems of songs with a known score.
 *
 * Each onset found by the detector becomes one example (log band attack/decay features) labelled with the
 * drum classes the MIDI says were hit there. A small multi-label network predicts those classes.
 *
 *   npx tsx scripts/drum-train.ts eval    # leave-one-drummer-out scores on the loops (add loops-only to train without the songs)
 *   npx tsx scripts/drum-train.ts songs   # scores on each song, by the current model and by one trained without that song
 *   npx tsx scripts/drum-train.ts build   # train on every loop, write src/drum-model.json
 *   npx tsx scripts/drum-train.ts open    # train only what tells open hi-hats from closed ones
 */
import '../src/tfshim';
import * as tf from '@tensorflow/tfjs-node';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  decodeDrumHits,
  DRUM_SR,
  type CymbalId,
  type DrumKit,
  type TomId,
  MODEL_CLASSES,
  onsetExamples,
  predictDrumClasses,
  type DrumModel,
  type ModelClass,
  type OnsetExample,
} from '../src/drums';
import { decodeMono } from '../src/audio';
import { groupBars, listSongs } from './songs';
import { addCounts, calibrate, expectedCounts, f1 as noteF1, LOWEST_CERTAINTY, type Calibration, type NoteCounts } from '../src/accuracy';
import { listDrummerLoops, loadDrummerLoop, type DrummerLoop } from './drummer-loops';

const KEY_CLASS: Record<number, ModelClass> = {
  35: 'kick', 36: 'kick',
  37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare',
  42: 'hihat', 46: 'hihat',
  41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom',
  49: 'crash', 52: 'crash', 55: 'crash', 57: 'crash',
  51: 'ride', 53: 'ride', 59: 'ride',
};
const ELECTRONIC = new Set(['Anton', 'Dez']);
const LABEL_TOLERANCE = 0.05;

interface Example extends OnsetExample {
  drummer: string;
  loop: string;
  y: number[];
  /** Of a hi-hat: whether it was open. */
  open?: boolean;
}

type Counts = { tp: number; fp: number; fn: number };
const f1 = ({ tp, fp, fn }: Counts) => (tp === 0 ? 0 : (2 * tp) / (2 * tp + fp + fn));

function truthTimes(loop: DrummerLoop, c: ModelClass): number[] {
  const times = loop.hits.filter((h) => KEY_CLASS[h.key] === c).map((h) => h.time).sort((a, b) => a - b);
  return times.filter((t, i) => i === 0 || t - times[i - 1] > 0.03);
}

function match(predicted: number[], actual: number[]): Counts {
  const used = new Set<number>();
  let tp = 0;
  for (const p of predicted) {
    const i = actual.findIndex((a, j) => !used.has(j) && Math.abs(a - p) <= LABEL_TOLERANCE);
    if (i >= 0) {
      used.add(i);
      tp++;
    }
  }
  return { tp, fp: predicted.length - tp, fn: actual.length - tp };
}

function examplesFor(loop: DrummerLoop): Example[] {
  const near = (key: number, time: number) => loop.hits.some((h) => h.key === key && Math.abs(h.time - time) <= LABEL_TOLERANCE);
  return onsetExamples(loop.audio).map((o) => ({
    ...o,
    ...(near(42, o.time) !== near(46, o.time) ? { open: near(46, o.time) } : {}),
    drummer: loop.drummer,
    loop: loop.name,
    y: MODEL_CLASSES.map((c) => (truthTimes(loop, c).some((t) => Math.abs(t - o.time) <= LABEL_TOLERANCE) ? 1 : 0)),
  }));
}

async function train(examples: Example[]): Promise<Omit<DrumModel, 'thresholds'>> {
  const dim = examples[0].x.length;
  // Standardise features with training statistics (stored in the model for inference).
  const mean = new Float32Array(dim);
  const std = new Float32Array(dim);
  for (const e of examples) for (let i = 0; i < dim; i++) mean[i] += e.x[i] / examples.length;
  for (const e of examples) for (let i = 0; i < dim; i++) std[i] += (e.x[i] - mean[i]) ** 2 / examples.length;
  for (let i = 0; i < dim; i++) std[i] = Math.sqrt(std[i]) || 1;

  const xs = tf.tensor2d(examples.map((e) => Array.from(e.x, (v, i) => (v - mean[i]) / std[i])));
  const ys = tf.tensor2d(examples.map((e) => e.y));
  tf.setBackend('tensorflow');
  const model = tf.sequential({
    layers: [
      tf.layers.dense({ inputShape: [dim], units: 96, activation: 'relu', kernelRegularizer: tf.regularizers.l2({ l2: 1e-4 }) }),
      tf.layers.dropout({ rate: 0.2 }),
      tf.layers.dense({ units: 48, activation: 'relu' }),
      tf.layers.dense({ units: examples[0].y.length, activation: 'sigmoid' }),
    ],
  });
  model.compile({ optimizer: tf.train.adam(2e-3), loss: 'binaryCrossentropy' });
  await model.fit(xs, ys, { epochs: 40, batchSize: 128, shuffle: true, verbose: 0 });
  const layers = model.layers
    .filter((l) => l.getClassName() === 'Dense')
    .map((l) => {
      const [kernel, bias] = l.getWeights();
      return { kernel: (kernel.arraySync() as number[][]).map((r) => r.map((v) => Math.round(v * 1e5) / 1e5)), bias: Array.from(bias.dataSync(), (v) => Math.round(v * 1e5) / 1e5) };
    });
  xs.dispose();
  ys.dispose();
  model.dispose();
  return { classes: [...MODEL_CLASSES], mean: Array.from(mean), std: Array.from(std), layers };
}

const probabilities = (model: Omit<DrumModel, 'thresholds'>, examples: Example[]) => examples.map((e) => predictDrumClasses(e.x, model));

/** Per-class probability threshold that maximises F1 on the given loops. */
function tuneThresholds(probs: number[][], examples: Example[], loops: DrummerLoop[]): Record<ModelClass, number> {
  const thresholds = {} as Record<ModelClass, number>;
  MODEL_CLASSES.forEach((c, ci) => {
    let best = { t: 0.5, f: -1 };
    for (let t = 0.1; t <= 0.9; t += 0.05) {
      const total = loops
        .map((loop) =>
          match(
            examples.flatMap((e, i) => (e.loop === loop.name && e.drummer === loop.drummer && probs[i][ci] >= t ? [e.time] : [])),
            truthTimes(loop, c),
          ),
        )
        .reduce((a, b) => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn }));
      if (f1(total) > best.f) best = { t, f: f1(total) };
    }
    thresholds[c] = Math.round(best.t * 100) / 100;
  });
  return thresholds;
}

const openExamples = (examples: Example[]) => examples.filter((e) => e.open !== undefined).map((e) => ({ ...e, y: [e.open ? 1 : 0] }));
/** How well open and closed hi-hats are told apart: the mean of both shares, so that guessing gives 50%. */
function openScore(found: { p: number; open: boolean }[], threshold: number) {
  const share = (open: boolean) => {
    const list = found.filter((f) => f.open === open);
    return list.length ? list.filter((f) => f.p >= threshold === open).length / list.length : NaN;
  };
  return { open: share(true), closed: share(false) };
}
/** Trained on everything; the threshold comes from songs the model had not heard. */
async function openHats(): Promise<NonNullable<DrumModel['openHat']>> {
  const found: { p: number; open: boolean; song: string }[] = [];
  for (const song of songNames) {
    const model = await train(openExamples(examplesOf([...loops, ...songLoops.filter((l) => l.drummer !== song)])));
    const own = openExamples(songLoops.filter((l) => l.drummer === song).flatMap((l) => examplesByLoop.get(l)!));
    for (const e of own) found.push({ p: predictDrumClasses(e.x, model)[0], open: e.open!, song });
  }
  const options = Array.from({ length: 17 }, (_, i) => Math.round((0.1 + 0.05 * i) * 100) / 100);
  const value = (t: number) => { const s = openScore(found, t); return s.open + s.closed; };
  const threshold = options.reduce((best, t) => (value(t) > value(best) ? t : best));
  const percent = (v: number) => (Number.isNaN(v) ? '–' : `${(100 * v).toFixed(0)}%`);
  for (const song of songNames) {
    const own = found.filter((f) => f.song === song);
    const s = openScore(own, threshold);
    console.log(`open hi-hats, not trained on ${song}: open recognised ${percent(s.open)} of ${own.filter((f) => f.open).length}, closed ${percent(s.closed)} of ${own.filter((f) => !f.open).length}`);
  }
  const { mean, std, layers } = await train(openExamples(examplesOf([...loops, ...songLoops])));
  return { mean, std, layers, threshold };
}

const loops: DrummerLoop[] = [];
for (const file of listDrummerLoops()) {
  const loop = await loadDrummerLoop(file, DRUM_SR);
  if (loop && !ELECTRONIC.has(loop.drummer)) loops.push(loop);
}
const examplesByLoop = new Map(loops.map((l) => [l, examplesFor(l)]));

/** Each song becomes a few pseudo loops, one per group of bars, so that a group can be held out. */
const SONG_GROUPS = 4;
/** One song has far fewer hits than the loops, but sounds like what the app hears: separated from a full mix. */
const SONG_WEIGHT = 3;
const songLoops: DrummerLoop[] = [];
for (const song of listSongs()) {
  if (!song.parts.drums) continue;
  const audio = await decodeMono(song.stem('drums'), DRUM_SR);
  const group = groupBars(song, song.parts.drums, SONG_GROUPS);
  const whole: DrummerLoop = { name: song.name, drummer: song.name, audio, bpm: 0, alignmentMargin: 0, hits: song.parts.drums.map((n) => ({ key: n.pitch, time: n.time, velocity: 1 })) };
  const examples = examplesFor(whole);
  for (let g = 0; g < SONG_GROUPS; g++) {
    const part = { ...whole, name: `${song.name} ${g}`, hits: whole.hits.filter((h) => group(h.time) === g) };
    songLoops.push(part);
    examplesByLoop.set(part, examples.filter((e) => group(e.time) === g).map((e) => ({ ...e, loop: part.name })));
  }
}
const examplesOf = (list: DrummerLoop[]) => list.flatMap((l) => Array.from({ length: songLoops.includes(l) ? SONG_WEIGHT : 1 }, () => examplesByLoop.get(l)!).flat());
const all = examplesOf([...loops, ...songLoops]);
const songNames = [...new Set(songLoops.map((l) => l.drummer))];
const drummers = [...new Set(loops.map((l) => l.drummer))];
console.log(`${loops.length} loops, ${drummers.length} drummers, ${examplesOf(loops).length} onset examples; ${songLoops.length / SONG_GROUPS} songs, ${examplesOf(songLoops).length / SONG_WEIGHT} examples`);
// How many true hits have a detected onset nearby at all (upper bound on recall).
for (const c of MODEL_CLASSES) {
  let found = 0;
  let total = 0;
  for (const [loop, ex] of examplesByLoop) {
    for (const t of truthTimes(loop, c)) {
      total++;
      if (ex.some((e) => Math.abs(e.time - t) <= LABEL_TOLERANCE)) found++;
    }
  }
  console.log(`  onset coverage ${c.padEnd(6)} ${((100 * found) / total).toFixed(0)}% of ${total}`);
}

/**
 * Thresholds for the given songs, each heard by a model trained without it: a model is overconfident on the songs it
 * was trained on, which is not how it will hear a new one.
 */
async function songThresholds(songs: string[]): Promise<Record<ModelClass, number>> {
  const list = songLoops.filter((l) => songs.includes(l.drummer));
  const examples: Example[] = [];
  const probs: number[][] = [];
  for (const song of songs) {
    const own = list.filter((l) => l.drummer === song).flatMap((l) => examplesByLoop.get(l)!);
    probs.push(...probabilities(await train(examplesOf([...loops, ...list.filter((l) => l.drummer !== song)])), own));
    examples.push(...own);
  }
  return tuneThresholds(probs, examples, list);
}

/** What models hear in music by drummers and songs they were not trained on, per loop. */
async function unseen() {
  const GROUPS = 3;
  const out: { loop: DrummerLoop; probs: number[][]; ex: Example[] }[] = [];
  const hear = (list: DrummerLoop[], model: Omit<DrumModel, 'thresholds'>) => {
    for (const loop of list) {
      const ex = examplesByLoop.get(loop)!;
      out.push({ loop, ex, probs: probabilities(model, ex) });
    }
  };
  for (let g = 0; g < GROUPS; g++) {
    const isTest = (l: DrummerLoop) => drummers.indexOf(l.drummer) % GROUPS === g;
    hear(loops.filter(isTest), await train(examplesOf(loops.filter((l) => !isTest(l)))));
  }
  for (const song of songNames) hear(songLoops.filter((l) => l.drummer === song), await train(examplesOf([...loops, ...songLoops.filter((l) => l.drummer !== song)])));
  return out;
}

async function calibrateDrums(thresholds: Record<ModelClass, number>): Promise<Record<ModelClass, Calibration>> {
  const heard = await unseen();
  const evidence = (list: typeof heard, c: ModelClass) => {
    const ci = MODEL_CLASSES.indexOf(c);
    const candidates: { certainty: number; right: boolean }[] = [];
    let written = 0;
    for (const { loop, ex, probs } of list) {
      const truth = truthTimes(loop, c);
      const used = new Set<number>();
      written += truth.length;
      ex.forEach((e, i) => {
        if (probs[i][ci] < LOWEST_CERTAINTY) return;
        const t = truth.findIndex((time, j) => !used.has(j) && Math.abs(time - e.time) <= LABEL_TOLERANCE);
        if (t >= 0) used.add(t);
        candidates.push({ certainty: probs[i][ci], right: t >= 0 });
      });
    }
    return { candidates, written };
  };
  const of = (list: typeof heard) =>
    Object.fromEntries(MODEL_CLASSES.map((c) => { const e = evidence(list, c); return [c, calibrate(e.candidates, e.written)]; })) as Record<ModelClass, Calibration>;
  // Check: the songs' accuracy, estimated from the loops alone.
  const isSong = (h: (typeof heard)[number]) => songLoops.includes(h.loop);
  const fromLoops = of(heard.filter((h) => !isSong(h)));
  const real: NoteCounts[] = [];
  const estimated = MODEL_CLASSES.map((c) => {
    const { candidates, written } = evidence(heard.filter(isSong), c);
    const kept = candidates.filter((e) => e.certainty >= thresholds[c]);
    real.push({ right: kept.filter((e) => e.right).length, found: kept.length, written });
    return expectedCounts(candidates.map((e) => e.certainty), thresholds[c], fromLoops[c]);
  });
  const percent = (v: number) => `${(100 * v).toFixed(0)}%`;
  console.log(`accuracy on unseen songs: estimated ${percent(noteF1(estimated.reduce(addCounts)))}, real ${percent(noteF1(real.reduce(addCounts)))}`);
  return of(heard);
}

const MODEL_FILE = new URL('../src/drum-model.json', import.meta.url);
if (process.argv[2] === 'calibrate') {
  const model = JSON.parse(readFileSync(MODEL_FILE, 'utf8')) as DrumModel;
  writeFileSync(MODEL_FILE, JSON.stringify({ ...model, calibration: await calibrateDrums(model.thresholds) }));
} else if (process.argv[2] === 'build') {
  const model = await train(all);
  // Thresholds are set on the songs, since separated stems are what the app will hear, except for pieces they hardly use.
  const onLoops = tuneThresholds(probabilities(model, examplesOf(loops)), examplesOf(loops), loops);
  const onSongs = await songThresholds(songNames);
  const played = (c: ModelClass) => songLoops.reduce((n, l) => n + truthTimes(l, c).length, 0);
  const thresholds = Object.fromEntries(MODEL_CLASSES.map((c) => [c, played(c) >= 50 ? onSongs[c] : onLoops[c]])) as Record<ModelClass, number>;
  writeFileSync(MODEL_FILE, JSON.stringify({ ...model, thresholds, openHat: await openHats(), calibration: await calibrateDrums(thresholds) }));
  console.log('thresholds', thresholds, '\nWrote src/drum-model.json');
} else if (process.argv[2] === 'open') {
  // Only the hi-hats, open or closed; everything else in the model stays.
  const model = JSON.parse(readFileSync(MODEL_FILE, 'utf8')) as DrumModel;
  writeFileSync(MODEL_FILE, JSON.stringify({ ...model, openHat: await openHats() }));
} else if (process.argv[2] === 'songs') {
  const bundled = JSON.parse(readFileSync(MODEL_FILE, 'utf8')) as DrumModel;
  for (const song of songNames) {
    const own = songLoops.filter((l) => l.drummer === song);
    const others = songLoops.filter((l) => l.drummer !== song);
    const base = await train(examplesOf([...loops, ...others]));
    const thresholds = others.length ? await songThresholds(songNames.filter((s) => s !== song)) : bundled.thresholds;
    for (const [label, model] of [['current src/drum-model.json', bundled], ['trained without this song', { ...base, thresholds }]] as [string, DrumModel][]) {
      const totals = MODEL_CLASSES.map((): Counts => ({ tp: 0, fp: 0, fn: 0 }));
      for (const loop of own) {
        const ex = examplesByLoop.get(loop)!;
        const probs = ex.map((e) => predictDrumClasses(e.x, model));
        MODEL_CLASSES.forEach((c, ci) => {
          const m = match(ex.flatMap((e, i) => (probs[i][ci] >= model.thresholds[c] ? [e.time] : [])), truthTimes(loop, c));
          totals[ci] = { tp: totals[ci].tp + m.tp, fp: totals[ci].fp + m.fp, fn: totals[ci].fn + m.fn };
        });
      }
      const all = totals.reduce((x, y) => ({ tp: x.tp + y.tp, fp: x.fp + y.fp, fn: x.fn + y.fn }));
      console.log(`${song}, ${label}: ${MODEL_CLASSES.map((c, ci) => `${c} ${f1(totals[ci]).toFixed(2)} (${totals[ci].tp + totals[ci].fn})`).join('  ')}  all ${f1(all).toFixed(2)}`);
    }
  }
} else {
  const TOM_OF_KEY: Record<number, TomId> = { 41: 'tom_floor', 43: 'tom_floor', 45: 'tom_mid', 47: 'tom_mid', 48: 'tom_high', 50: 'tom_high' };
  const tomLabels = { unknownKit: { right: 0, total: 0 }, knownKit: { right: 0, total: 0 } };
  const CYMBAL_OF_KEY: Record<number, CymbalId> = { 42: 'hihat', 46: 'hihat', 51: 'ride', 53: 'ride', 59: 'ride', 49: 'crash', 52: 'crash', 55: 'crash', 57: 'crash' };
  const cymbalScores = new Map<string, Counts>();
  const totals = new Map<ModelClass, Counts>();
  for (const drummer of drummers) {
    const trainLoops = loops.filter((l) => l.drummer !== drummer);
    const trainEx = trainLoops.flatMap((l) => examplesByLoop.get(l)!);
    const model = await train(process.argv[3] === 'loops-only' ? trainEx : [...trainEx, ...examplesOf(songLoops)]);
    const thresholds = tuneThresholds(probabilities(model, trainEx), trainEx, trainLoops);
    for (const loop of loops.filter((l) => l.drummer === drummer)) {
      const ex = examplesByLoop.get(loop)!;
      const probs = ex.map((e) => predictDrumClasses(e.x, model));
      MODEL_CLASSES.forEach((c, ci) => {
        const m = match(ex.flatMap((e, i) => (probs[i][ci] >= thresholds[c] ? [e.time] : [])), truthTimes(loop, c));
        const t = totals.get(c) ?? { tp: 0, fp: 0, fn: 0 };
        totals.set(c, { tp: t.tp + m.tp, fp: t.fp + m.fp, fn: t.fn + m.fn });
      });
      // Cymbals with the kit's cymbals known (from the MIDI) vs unknown.
      const kitCymbals = [...new Set(loop.hits.map((h) => CYMBAL_OF_KEY[h.key]).filter(Boolean))];
      for (const [label, kit] of [['unknown', { toms: [], cymbals: [] }], ['known', { toms: [], cymbals: kitCymbals }]] as [string, DrumKit][]) {
        const hits = decodeDrumHits(ex, probs, thresholds, kit);
        for (const c of ['hihat', 'ride', 'crash'] as const) {
          const m = match(hits.filter((h) => h.piece === c).map((h) => h.time), truthTimes(loop, c));
          const key = `${c} (${label} cymbals)`;
          const acc = cymbalScores.get(key) ?? { tp: 0, fp: 0, fn: 0 };
          cymbalScores.set(key, { tp: acc.tp + m.tp, fp: acc.fp + m.fp, fn: acc.fn + m.fn });
        }
      }
      // Which tom: among detected toms that line up with a real tom hit, how often is the drum right?
      const truthToms = loop.hits.filter((h) => TOM_OF_KEY[h.key]).map((h) => ({ time: h.time, tom: TOM_OF_KEY[h.key] }));
      const kitToms = [...new Set(truthToms.map((h) => h.tom))];
      if (kitToms.length > 1) {
        const kits: [keyof typeof tomLabels, DrumKit][] = [['unknownKit', { toms: [], cymbals: [] }], ['knownKit', { toms: kitToms, cymbals: [] }]];
        for (const [key, kit] of kits) {
          for (const hit of decodeDrumHits(ex, probs, thresholds, kit).filter((h) => h.piece.startsWith('tom'))) {
            const truth = truthToms.find((tt) => Math.abs(tt.time - hit.time) <= LABEL_TOLERANCE);
            if (!truth) continue;
            tomLabels[key].total++;
            if (truth.tom === hit.piece) tomLabels[key].right++;
          }
        }
      }
    }
    process.stdout.write('.');
  }
  for (const [key, v] of [...cymbalScores].sort()) console.log(`F1 ${key}: ${f1(v).toFixed(2)}`);
  for (const [key, v] of Object.entries(tomLabels)) console.log(`tom drum correct (${key}): ${((100 * v.right) / (v.total || 1)).toFixed(0)}% of ${v.total}`);
  console.log('\nLeave-one-drummer-out (classifier never heard the test drummer)');
  console.log('class     precision  recall   F1');
  for (const c of MODEL_CLASSES) {
    const t = totals.get(c)!;
    console.log(`${c.padEnd(9)} ${((100 * t.tp) / (t.tp + t.fp || 1)).toFixed(0).padStart(6)}%  ${((100 * t.tp) / (t.tp + t.fn || 1)).toFixed(0).padStart(6)}%  ${f1(t).toFixed(2)}`);
  }
}

/**
 * Puts a compiled score (labels.json) into the app as a finished song with the copied sheets. It plays the song's
 * recording, separated into instruments, once score-align.ts has matched one from end to end, to a steady tempo or to
 * the beats of a live band; until then a synthesized track per instrument. Running it again replaces that song.
 *
 *   npx tsx scripts/score-to-job.ts ../training_data/<song>
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import '../src/tfshim';
import { detectKey, type KeySignature } from '../src/analysis';
import { decodeStereo, encodeMp3, rms, SEPARATION_SR, type Stereo } from '../src/audio';
import { JOBS_DIR } from '../src/config';
import type { DrumBar } from '../src/drum-notation';
import type { Job } from '../src/jobs';
import { resolveLineup } from '../src/lineup';
import { partDef, type PartId } from '../src/parts';
import { peaks, separateAndEncode, writeSheets, type Analysis, type JobResult, type StemInfo } from '../src/pipeline';
import type { SectionKind } from '../src/structure';
import { synthesize } from '../src/synth';

const PART_OF: Record<string, PartId> = { vocal: 'vocals', guitar1: 'rhythm_guitar', guitar2: 'lead_guitar', keyboard: 'piano', bass: 'bass', drums: 'drums' };
const TAIL_SEC = 3;
const VELOCITY = 0.7;
/** The measured tempo is shown as a whole number when that moves no note further than this from the recording. */
const MAX_SHIFT_SEC = 0.07;
/** Notes under another at the same moment. */
const LOWER_VELOCITY = 0.6;

if (!process.argv[2]) {
  console.error('Usage: npx tsx scripts/score-to-job.ts ../training_data/<song>');
  process.exit(1);
}
const songDir = resolve(process.argv[2]);
const labels = JSON.parse(readFileSync(join(songDir, 'labels.json'), 'utf8')) as {
  title: string;
  tempo: number;
  /** As printed; detected from the notes when the score does not say. */
  key?: KeySignature;
  totalBeats: number;
  barStarts: number[];
  sections: { name: string; kind: SectionKind; start: number; end: number }[];
  bars: number[];
  drumBars?: DrumBar[];
  parts: Record<string, { start: number; duration: number; pitch: number }[]>;
};
const alignedPath = join(songDir, 'aligned.json');
const aligned = existsSync(alignedPath) ? (JSON.parse(readFileSync(alignedPath, 'utf8')) as { audio: string; steady?: { bpm: number; start: number }; tracked?: { bpm: number }; beats: (number | null)[] }) : undefined;
if (aligned && !aligned.steady && !aligned.tracked) console.warn('The score was not matched to the whole recording, which the app needs to follow it: using synthesized tracks instead.');
/** A live band: every beat has its own time, and the sheet is written at the printed tempo. */
const beats = aligned?.tracked && { bpm: labels.tempo, times: aligned.beats as number[] };
const recordingPath = aligned && (aligned.steady || beats) ? join(songDir, aligned.audio) : undefined;
const recording = aligned?.steady;
const halfOfBeats = labels.totalBeats / 2;
/** How far the ends of the song move at another tempo while its middle stays in place. */
const shiftAt = (bpm: number) => (recording ? halfOfBeats * (60 / recording.bpm - 60 / bpm) : 0);
const whole = recording && Math.round(recording.bpm);
const tempo = !recording ? labels.tempo : whole && Math.abs(shiftAt(whole)) <= MAX_SHIFT_SEC ? whole : Math.round(recording.bpm * 100) / 100;
const start = beats ? beats.times[0] : recording ? Math.round((recording.start + shiftAt(tempo)) * 1000) / 1000 : 0;
const secondsPerBeat = 60 / tempo;
/** Song time of a position in the score, in beats. */
const timeOf = (beat: number) => {
  if (!beats) return start + beat * secondsPerBeat;
  const i = Math.min(beats.times.length - 2, Math.floor(beat + 1e-6));
  return beats.times[i] + (beat - i) * (beats.times[i + 1] - beats.times[i]);
};
let durationSec = labels.totalBeats * secondsPerBeat + TAIL_SEC;
const title = `${labels.title} (bandscore)`;

const sections = labels.sections.map((s) => ({ ...s, start: timeOf(s.start), end: timeOf(s.end) }));
const analysis: Analysis = { title, parts: [], ...(beats ? { beats } : {}), ...(sections.length ? { sections } : {}), ...(labels.drumBars ? { printed: { bpm: tempo, start, drums: labels.drumBars } } : {}) };
for (const [name, notes] of Object.entries(labels.parts)) {
  const id = PART_OF[name];
  if (!id) throw new Error(`No app part for "${name}"`);
  const top = new Map<number, number>();
  for (const n of notes) top.set(n.start, Math.max(n.pitch, top.get(n.start) ?? 0));
  analysis.parts.push({
    id,
    notes: notes.map((n) => ({ pitch: n.pitch, start: timeOf(n.start), duration: timeOf(n.start + n.duration) - timeOf(n.start), velocity: name === 'drums' || n.pitch === top.get(n.start) ? VELOCITY : LOWER_VELOCITY, copied: true })),
  });
}

const id = `score-${basename(songDir)}`;
const jobDir = join(JOBS_DIR, id);
mkdirSync(join(jobDir, 'stems'), { recursive: true });

async function synthesizedStems(): Promise<StemInfo[]> {
  const tracks = Object.entries(labels.parts).map(([name, notes]) => ({
    id: PART_OF[name],
    audio: synthesize(notes.map((n) => ({ ...n, drum: name === 'drums' })), (beat) => beat * secondsPerBeat, durationSec, SEPARATION_SR),
  }));
  // One gain for all tracks, so their sum does not clip in the mixer.
  const mix = new Float32Array(tracks[0].audio.length);
  for (const { audio } of tracks) for (let i = 0; i < mix.length; i++) mix[i] += audio[i];
  const gain = 0.95 / mix.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const mixRms = rms([mix, mix]) * gain;
  return Promise.all(
    tracks.map(async ({ id: part, audio }) => {
      const scaled = audio.map((v) => v * gain);
      const stereo: Stereo = [scaled, scaled];
      const file = `stems/${part}.mp3`;
      await encodeMp3(stereo, join(jobDir, file));
      const { name, color } = partDef(part);
      return { id: part, name, color, file, levelDb: Math.round(200 * Math.log10(rms(stereo) / mixRms)) / 10, active: true, peaks: peaks(stereo) };
    }),
  );
}

async function recordedStems(path: string): Promise<StemInfo[]> {
  const input = join(jobDir, basename(path));
  copyFileSync(path, input);
  const mix = await decodeStereo(path);
  durationSec = mix[0].length / SEPARATION_SR;
  const lineup = resolveLineup(analysis.parts.map((p) => p.id));
  const { stemInfos } = await separateAndEncode(jobDir, mix, lineup, true, () => {});
  return stemInfos;
}

const stems = recordingPath ? await recordedStems(recordingPath) : await synthesizedStems();

const key = labels.key ?? detectKey(analysis.parts.filter((p) => p.id !== 'drums').flatMap((p) => p.notes));
/** A moment inside each bar of two beats. */
const shortBars = labels.barStarts.filter((b, i) => (labels.barStarts[i + 1] ?? labels.totalBeats) - b === 2).map((b) => Math.round(timeOf(b + 0.5) * 1000) / 1000);
const settings = { bpm: tempo, beatOffset: start, keyFifths: key.fifths, keyMode: key.mode, keyName: key.name, subdivision: 4 as const, ...(shortBars.length ? { shortBars } : {}) };
writeFileSync(join(jobDir, 'analysis.json'), JSON.stringify(analysis));
const result: JobResult = { durationSec, stems, ...(await writeSheets(jobDir, analysis, settings)), detected: settings, settings, accuracy: { percent: 100, source: 'bandscore', parts: Object.fromEntries(analysis.parts.map((p) => [p.id, 100])) }, revision: Date.now() };
const job: Job = { id, title, fileName: recordingPath ? basename(recordingPath) : 'score.txt', createdAt: new Date().toISOString(), status: 'done', stage: 'done', progress: 1, result };
writeFileSync(join(jobDir, 'job.json'), JSON.stringify(job, null, 2));
console.log(`${title}: ${durationSec.toFixed(0)} s, ${key.name}, ${result.parts.map((p) => `${p.name} ${p.noteCount}`).join(', ')}`);
console.log(`Restart the server, then open it in the app (id ${id}).`);

/**
 * Places the notes of a compiled score (labels.json) on the time axis of the song's recording.
 *
 * Writes next to it:
 *   aligned.json   the time of every beat and, per part, the notes in seconds; only where the match is trusted
 *   check.mp3      the recording in the left ear, the score at its aligned times in the right
 *
 *   npx tsx scripts/score-align.ts ../training_data/<song>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { alignScore, ALIGN_SR, timeAt, type AlignNote } from '../src/align';
import { decodeMono, encodeMp3, SEPARATION_SR } from '../src/audio';
import { percentile } from '../src/dsp';
import { synthesize } from '../src/synth';

/** On synthetic recordings with known timing, 2 beats in 3000 above this were off by more than 30 ms. */
const TRUSTED = 0.3;

interface Labels {
  title: string;
  tempo: number;
  beatsPerBar: number;
  bars: number[];
  parts: Record<string, { start: number; duration: number; pitch: number; bar: number; uncertain?: true }[]>;
  /** Hits without a pitch: muted strings, shouts. */
  dead: Record<string, { start: number; bar: number }[]>;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
const round = (seconds: number) => Number(seconds.toFixed(4));

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!process.argv[2]) stop('Usage: npx tsx scripts/score-align.ts ../training_data/<song>');
const dir = resolve(process.argv[2]);
if (!existsSync(join(dir, 'labels.json'))) stop('No labels.json yet: run scripts/score-compile.ts on this song first.');
const info = JSON.parse(readFileSync(join(dir, 'info.json'), 'utf8')) as { sources: { local?: string } };
if (!info.sources.local) stop('info.json has no sources.local: put the audio file in the song folder and write its name there.');
const audioPath = join(dir, info.sources.local);
if (!existsSync(audioPath)) stop(`Audio file not found: ${audioPath}`);

const labels = JSON.parse(readFileSync(join(dir, 'labels.json'), 'utf8')) as Labels;
const audio = await decodeMono(audioPath, ALIGN_SR);
const seconds = audio.length / ALIGN_SR;
const notes: AlignNote[] = Object.entries(labels.parts).flatMap(([part, list]) => list.map((n) => ({ ...n, drum: part === 'drums' })));
const totalBeats = labels.bars.length * labels.beatsPerBar;
const alignment = alignScore(audio, notes, totalBeats, labels.tempo);
if (!alignment.segments.length) stop('The score does not match this recording anywhere. Is it the right song and version?');

// One tempo that fits the whole song places every beat, also those without clear onsets.
const trusted = alignment.beats.map((t, b) => t !== null && (alignment.steady !== undefined || alignment.confidence[b] >= TRUSTED));
const parts = Object.fromEntries(
  Object.entries(labels.parts).map(([part, list]) => [
    part,
    list.flatMap((n) => {
      const start = timeAt(alignment, n.start);
      if (start === null || !trusted[Math.min(totalBeats - 1, Math.floor(n.start + 1e-6))]) return [];
      const end = timeAt(alignment, n.start + n.duration) ?? start + (n.duration * 60) / labels.tempo;
      return [{ time: round(start), duration: round(Math.max(0.02, end - start)), pitch: n.pitch, bar: n.bar, ...(n.uncertain ? { uncertain: true } : {}) }];
    }),
  ]),
);
const dead = Object.fromEntries(
  Object.entries(labels.dead).map(([part, list]) => [
    part,
    list.flatMap((n) => {
      const time = timeAt(alignment, n.start);
      return time === null || !trusted[Math.floor(n.start + 1e-6)] ? [] : [{ time: round(time), bar: n.bar }];
    }),
  ]),
);
writeFileSync(
  join(dir, 'aligned.json'),
  JSON.stringify({
    audio: info.sources.local,
    transposition: alignment.transposition,
    steady: alignment.steady,
    beats: alignment.beats.map((t) => (t === null ? null : round(t))),
    confidence: alignment.confidence.map((c) => Number(c.toFixed(2))),
    segments: alignment.segments,
    parts,
    dead,
  }) + '\n',
);

const recording = await decodeMono(audioPath, SEPARATION_SR);
const rendered = synthesize(
  notes.map((n) => (n.drum ? n : { ...n, pitch: n.pitch + alignment.transposition })),
  (beat) => timeAt(alignment, beat),
  recording.length / SEPARATION_SR,
  SEPARATION_SR,
).subarray(0, recording.length);
await encodeMp3([recording.subarray(0, rendered.length), rendered], join(dir, 'check.mp3'));

const periods = alignment.beats.flatMap((t, b) => {
  const next = alignment.beats[b + 1];
  return trusted[b] && t !== null && next != null ? [next - t] : [];
});
console.log(`${labels.title}: recording ${clock(seconds)}, ${trusted.filter(Boolean).length} of ${totalBeats} beats placed`);
if (periods.length) console.log(`  tempo ${(60 / percentile(periods, 50)).toFixed(1)} BPM (score says ${labels.tempo})${alignment.steady ? ', steady from start to end' : ''}`);
if (alignment.transposition) console.log(`  the recording sounds ${alignment.transposition} semitone(s) from the score`);
const barAt = (beat: number) => labels.bars[Math.floor(beat / labels.beatsPerBar)];
let heard = 0;
let next = 0;
for (const s of alignment.segments) {
  if (s.fromBeat > next) console.log(`  not in the recording: written bars ${barAt(next)}-${barAt(s.fromBeat - 1)} (${s.fromBeat - next} beats)`);
  if (s.fromTime - heard > 2) console.log(`  not in the score: ${clock(heard)}-${clock(s.fromTime)}`);
  console.log(`  matched ${clock(s.fromTime)}-${clock(s.toTime)}: written bars ${barAt(s.fromBeat)}-${barAt(s.toBeat - 1)}`);
  heard = s.toTime;
  next = s.toBeat;
}
if (next < totalBeats) console.log(`  not in the recording: written bars ${barAt(next)}-${barAt(totalBeats - 1)} (${totalBeats - next} beats)`);
if (seconds - heard > 2) console.log(`  not in the score: ${clock(heard)}-${clock(seconds)}`);
const weak = labels.bars.flatMap((bar, i) => {
  const from = i * labels.beatsPerBar;
  const beats = trusted.slice(from, from + labels.beatsPerBar);
  return alignment.beats[from] !== null && beats.some((ok) => !ok) ? [`${bar} at ${clock(alignment.beats[from]!)}`] : [];
});
if (weak.length) console.log(`  left out in part, few clear onsets: ${weak.join(', ')}`);

/**
 * Puts bars the user supplied (a tab of a few bars, copied into score.txt and compiled to labels.json) into a song the
 * app transcribed: they replace what the models heard there, and the bar lines and bar numbers follow them.
 * Run retranscribe.ts afterwards; the bars stay.
 *
 *   npx tsx scripts/given-bars.ts ../training_data/<song> <job id> <start, m:ss> [--swing] [--short-bar <m:ss>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOBS_DIR } from '../src/config';
import type { DrumBar } from '../src/drum-notation';
import { PARTS, type Note, type PartId } from '../src/parts';
import { useGivenBars, writeSheets, type Analysis } from '../src/pipeline';
import { makeTimeline, type ScoreSettings } from '../src/score';

const PART_OF: Record<string, PartId> = { vocal: 'vocals', guitar1: 'rhythm_guitar', guitar2: 'lead_guitar', keyboard: 'piano', bass: 'bass', drums: 'drums' };
const [song, id, at, ...options] = process.argv.slice(2);
if (!song || !id || !/^\d+:\d+(\.\d+)?$/.test(at ?? '')) {
  console.error('Usage: npx tsx scripts/given-bars.ts ../training_data/<song> <job id> <start, m:ss> [--swing] [--short-bar <m:ss>]');
  process.exit(1);
}
const seconds = (text: string) => Number(text.split(':')[0]) * 60 + Number(text.split(':')[1]);
const labels = JSON.parse(readFileSync(join(song, 'labels.json'), 'utf8')) as {
  bars: number[];
  drumBars?: DrumBar[];
  parts: Record<string, { start: number; duration: number; pitch: number }[]>;
};
const dir = join(JOBS_DIR, id);
const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
const analysis = JSON.parse(readFileSync(join(dir, 'analysis.json'), 'utf8')) as Analysis;

const settings: ScoreSettings = { ...job.result.settings, subdivision: 4 };
settings.swing = options.includes('--swing') || undefined;
settings.shortBars = options.flatMap((o, i) => (o === '--short-bar' ? [seconds(options[i + 1])] : []));
const beat = 60 / settings.bpm;
// A time read off a player is only good to the second: take the nearest beat.
const start = settings.beatOffset + Math.round((seconds(at) - settings.beatOffset) / beat) * beat;
settings.beatOffset = Math.round(start * 1000) / 1000;

/** Song time of a written position (beats): the second sixteenth of a pair is played late in swing. */
const timeOf = (beats: number) => {
  const eighths = Math.floor(beats * 2 + 1e-6);
  const rest = beats * 2 - eighths;
  return settings.beatOffset + ((eighths + (settings.swing && Math.abs(rest - 0.5) < 1e-6 ? 2 / 3 : rest)) / 2) * beat;
};
const parts = Object.entries(labels.parts).map(([name, notes]) => ({
  id: PART_OF[name],
  notes: notes.map((n): Note => ({ pitch: n.pitch, start: timeOf(n.start), duration: timeOf(n.start + n.duration) - timeOf(n.start), velocity: 0.7, copied: true })),
}));
analysis.given = { start: settings.beatOffset, end: timeOf(labels.bars.length * 4), drums: labels.drumBars ?? [], parts };
const merged = useGivenBars(analysis);

const tl = makeTimeline(settings, PARTS.flatMap((def) => merged.parts.filter((p) => p.id === def.id && p.notes.length).map((p) => ({ def, notes: p.notes }))));
settings.firstBar = Math.max(0, labels.bars[0] - Math.round((settings.beatOffset - tl.origin) / tl.measureSec));

job.result = { ...job.result, ...(await writeSheets(dir, merged, settings)), settings, revision: job.result.revision + 1 };
writeFileSync(join(dir, 'analysis.json'), JSON.stringify(merged));
writeFileSync(join(dir, 'job.json'), JSON.stringify(job, null, 2));
console.log(`${job.title}: bars ${labels.bars.join(', ')} from ${settings.beatOffset} s; the sheet starts with bar ${settings.firstBar}.`);

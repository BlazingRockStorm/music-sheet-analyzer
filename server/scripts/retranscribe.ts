/**
 * Transcribes a song of the app again from the stems it already has, e.g. after training the models on more songs.
 * The lineup, tempo and bar lines stay; the key is detected again unless it was asked for. The previous version is
 * copied to data/jobs-backup first. Restart the app's server afterwards.
 *
 *   npx tsx scripts/retranscribe.ts <job id>
 */
import '../src/tfshim';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateAccuracy } from '../src/accuracy';
import { decodeMono } from '../src/audio';
import { transcribeDrums } from '../src/drums';
import { detectKey } from '../src/analysis';
import { fromBarOne } from '../src/form';
import { PARTS } from '../src/parts';
import { partKind, useGivenBars, writeSheets, type Analysis } from '../src/pipeline';
import { transcribePitched } from '../src/transcribe';

const id = process.argv[2] ?? '';
if (id.startsWith('score-')) throw new Error('This song is copied from its bandscore; transcribing it would replace the right notes.');
const data = fileURLToPath(new URL('../../data/', import.meta.url));
const dir = path.join(data, 'jobs', id);
if (!id || !existsSync(path.join(dir, 'analysis.json'))) throw new Error('Usage: npx tsx scripts/retranscribe.ts <job id in data/jobs>');
const job = JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8'));
const old: Analysis = JSON.parse(readFileSync(path.join(dir, 'analysis.json'), 'utf8'));

const backup = path.join(data, 'jobs-backup', `${id}-revision-${job.result.revision}`);
if (!existsSync(backup)) for (const f of ['job.json', 'analysis.json', 'sheets']) cpSync(path.join(dir, f), path.join(backup, f), { recursive: true });

const analysis: Analysis = { ...old, parts: [] };
const heard: Parameters<typeof estimateAccuracy>[0] = [];
for (const part of old.parts) {
  const def = PARTS.find((p) => p.id === part.id)!;
  const audio = await decodeMono(path.join(dir, job.result.stems.find((s: { id: string }) => s.id === part.id).file), 22050);
  const { notes, expected } = def.kind === 'drums' ? transcribeDrums(audio, { toms: job.plan.drumToms ?? [], cymbals: job.plan.drumCymbals ?? [] }) : await transcribePitched(audio, def, () => {});
  // As when the song was first heard: nothing from the audience, nor from the count-in.
  const { span } = old;
  const music = span ? notes.filter((n) => n.start >= span.start - 0.05 && n.start < span.end) : notes;
  analysis.parts.push({ id: part.id, notes: span && span.start > 0 ? fromBarOne(music, job.result.settings) : music });
  heard.push({ id: part.id, expected });
  console.log(`${def.name}: ${part.notes.length} → ${analysis.parts.at(-1)!.notes.length} notes`);
}

let settings = job.result.settings;
if ((job.plan.keyFifths ?? null) === null) {
  const key = detectKey(analysis.parts.filter((p) => partKind(p.id) === 'pitched').flatMap((p) => p.notes));
  settings = { ...settings, keyFifths: key.fifths, keyMode: key.mode, keyName: key.name };
}
const accuracy = estimateAccuracy(heard);
const outputs = await writeSheets(dir, Object.assign(analysis, useGivenBars(analysis)), settings);
job.result = { ...job.result, ...outputs, settings, accuracy, revision: job.result.revision + 1 };
writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(analysis));
writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job, null, 2));
console.log('Estimated accuracy (%):', accuracy?.percent ?? 'unknown', accuracy?.parts ?? '');
console.log(`${settings.bpm} BPM, ${settings.keyName}. Previous version: ${backup}`);

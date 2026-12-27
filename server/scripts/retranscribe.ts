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
import { decodeMono } from '../src/audio';
import { transcribeDrums } from '../src/drums';
import { detectKey } from '../src/analysis';
import { PARTS } from '../src/parts';
import { partKind, writeSheets, type Analysis } from '../src/pipeline';
import { transcribePitched } from '../src/transcribe';

const id = process.argv[2] ?? '';
const data = fileURLToPath(new URL('../../data/', import.meta.url));
const dir = path.join(data, 'jobs', id);
if (!id || !existsSync(path.join(dir, 'analysis.json'))) throw new Error('Usage: npx tsx scripts/retranscribe.ts <job id in data/jobs>');
const job = JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8'));
const old: Analysis = JSON.parse(readFileSync(path.join(dir, 'analysis.json'), 'utf8'));

const backup = path.join(data, 'jobs-backup', `${id}-revision-${job.result.revision}`);
if (!existsSync(backup)) for (const f of ['job.json', 'analysis.json', 'sheets']) cpSync(path.join(dir, f), path.join(backup, f), { recursive: true });

const analysis: Analysis = { ...old, parts: [] };
for (const part of old.parts) {
  const def = PARTS.find((p) => p.id === part.id)!;
  const audio = await decodeMono(path.join(dir, job.result.stems.find((s: { id: string }) => s.id === part.id).file), 22050);
  const notes = def.kind === 'drums' ? transcribeDrums(audio, { toms: job.plan.drumToms ?? [], cymbals: job.plan.drumCymbals ?? [] }) : await transcribePitched(audio, def, () => {});
  analysis.parts.push({ id: part.id, notes });
  console.log(`${def.name}: ${part.notes.length} → ${notes.length} notes`);
}

let settings = job.result.settings;
if ((job.plan.keyFifths ?? null) === null) {
  const key = detectKey(analysis.parts.filter((p) => partKind(p.id) === 'pitched').flatMap((p) => p.notes));
  settings = { ...settings, keyFifths: key.fifths, keyMode: key.mode, keyName: key.name };
}
const outputs = await writeSheets(dir, analysis, settings);
job.result = { ...job.result, ...outputs, settings, revision: job.result.revision + 1 };
writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(analysis));
writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job, null, 2));
console.log(`${settings.bpm} BPM, ${settings.keyName}. Previous version: ${backup}`);

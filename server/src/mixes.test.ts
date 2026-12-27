import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = mkdtempSync(path.join(tmpdir(), 'msa-mix-'));
process.env.DATA_DIR = root;
const { buildMix, MIX_TTL_MS, sweepExpiredMixes } = await import('./mixes');

const jobDir = path.join(root, 'jobs', 'job1');
mkdirSync(path.join(jobDir, 'stems'), { recursive: true });
for (const [name, hz] of [['a', 220], ['b', 660]] as const) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=1`, '-ac', '2', path.join(jobDir, 'stems', `${name}.mp3`)]);
}

test('a mix is built once and reused until it expires', async () => {
  const first = await buildMix(jobDir, ['stems/a.mp3', 'stems/b.mp3']);
  assert.equal(first.cached, false);
  assert.ok(existsSync(path.join(jobDir, first.file)));
  assert.ok(new Date(first.expiresAt).getTime() - Date.now() > MIX_TTL_MS - 5000);

  // Same tracks in another order hit the same cache entry.
  const again = await buildMix(jobDir, ['stems/b.mp3', 'stems/a.mp3']);
  assert.equal(again.cached, true);
  assert.equal(again.file, first.file);

  // A different combination is a different file.
  const single = await buildMix(jobDir, ['stems/a.mp3']);
  assert.notEqual(single.file, first.file);

  // Expired mixes are swept; fresh ones stay.
  const old = new Date(Date.now() - MIX_TTL_MS - 60_000);
  utimesSync(path.join(jobDir, first.file), old, old);
  assert.equal(await sweepExpiredMixes(), 1);
  assert.equal(existsSync(path.join(jobDir, first.file)), false);
  assert.equal(existsSync(path.join(jobDir, single.file)), true);
});

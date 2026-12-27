import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { mixFiles } from './audio';
import { JOBS_DIR } from './config';

/** How long a generated mix is kept before it is deleted. */
export const MIX_TTL_MS = 3 * 60 * 60 * 1000;
const MIX_DIR = 'mixes';

export interface MixResult {
  /** Path inside the job folder, servable under /files/<jobId>/… */
  file: string;
  expiresAt: string;
  /** True when an earlier request already built this exact combination. */
  cached: boolean;
}

/**
 * Mix the given stem files into one MP3, cached per combination inside the job folder.
 * Cached mixes expire after three hours.
 */
export async function buildMix(jobDir: string, stemFiles: string[]): Promise<MixResult> {
  await sweepExpiredMixes();
  const key = createHash('sha1').update([...stemFiles].sort().join('|')).digest('hex').slice(0, 12);
  const file = path.join(MIX_DIR, `${key}.mp3`);
  const absolute = path.join(jobDir, file);
  const existing = existsSync(absolute) ? await stat(absolute) : null;
  if (existing && Date.now() - existing.mtimeMs < MIX_TTL_MS) {
    return { file, expiresAt: new Date(existing.mtimeMs + MIX_TTL_MS).toISOString(), cached: true };
  }
  await mkdir(path.join(jobDir, MIX_DIR), { recursive: true });
  await mixFiles(stemFiles.map((f) => path.join(jobDir, f)), absolute);
  return { file, expiresAt: new Date(Date.now() + MIX_TTL_MS).toISOString(), cached: false };
}

/** Delete mixes older than the time to live, across all jobs. */
export async function sweepExpiredMixes(): Promise<number> {
  let removed = 0;
  let jobIds: string[];
  try {
    jobIds = await readdir(JOBS_DIR);
  } catch {
    return 0;
  }
  for (const id of jobIds) {
    const dir = path.join(JOBS_DIR, id, MIX_DIR);
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of files) {
      const file = path.join(dir, name);
      const info = await stat(file).catch(() => null);
      if (info && Date.now() - info.mtimeMs >= MIX_TTL_MS) {
        await rm(file, { force: true });
        removed++;
      }
    }
  }
  return removed;
}

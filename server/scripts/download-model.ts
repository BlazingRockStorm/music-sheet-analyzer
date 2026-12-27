import { createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DEMUCS_MODEL_PATH, DEMUCS_MODEL_URL, MODELS_DIR } from '../src/config';

/** Download with resume + retries; Hugging Face's CDN occasionally drops long transfers. */
async function download(url: string, dest: string): Promise<void> {
  const part = `${dest}.part`;
  let complete = false;
  for (let attempt = 1; attempt <= 8 && !complete; attempt++) {
    const have = existsSync(part) ? statSync(part).size : 0;
    try {
      const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {} });
      if (res.status === 416) {
        complete = true; // the .part file already holds everything
        break;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const resumed = res.status === 206;
      const total = Number(res.headers.get('content-length') ?? 0) + (resumed ? have : 0);
      let done = resumed ? have : 0;
      const body = Readable.fromWeb(res.body as never);
      body.on('data', (chunk: Buffer) => {
        done += chunk.length;
        if (total) process.stdout.write(`\r  ${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`);
      });
      await pipeline(body, createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
      process.stdout.write('\n');
      complete = true;
    } catch (err) {
      console.warn(`\n  attempt ${attempt} failed: ${(err as Error).message}; retrying…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!complete) throw new Error('Download failed; run the command again to resume.');
  await rename(part, dest);
}

await mkdir(MODELS_DIR, { recursive: true });
if (existsSync(DEMUCS_MODEL_PATH)) {
  console.log(`✓ Separation model already present: ${DEMUCS_MODEL_PATH}`);
} else {
  console.log('Downloading HT-Demucs 6-stem ONNX model (~258 MB)…');
  await download(DEMUCS_MODEL_URL, DEMUCS_MODEL_PATH);
  console.log(`✓ Saved to ${DEMUCS_MODEL_PATH}`);
}

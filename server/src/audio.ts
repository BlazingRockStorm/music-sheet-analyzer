import { spawn } from 'node:child_process';

/** Planar stereo audio: [left, right]. */
export type Stereo = [Float32Array, Float32Array];

export const SEPARATION_SR = 44100;
export const ANALYSIS_SR = 22050;

function ffmpeg(args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], {
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    proc.stdout!.on('data', (d: Buffer) => out.push(d));
    proc.stderr!.on('data', (d: Buffer) => err.push(d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`ffmpeg failed (${code}): ${Buffer.concat(err).toString().trim()}`));
    });
    if (input && proc.stdin) {
      proc.stdin.on('error', () => {}); // surfaced via the exit code instead
      proc.stdin.end(input);
    }
  });
}

export async function checkFfmpeg(): Promise<boolean> {
  try {
    await ffmpeg(['-version']);
    return true;
  } catch {
    return false;
  }
}

function bufferToFloat32(buf: Buffer): Float32Array {
  // Copy so the result is aligned and owns its memory.
  const copy = new Uint8Array(buf.byteLength - (buf.byteLength % 4));
  copy.set(buf.subarray(0, copy.byteLength));
  return new Float32Array(copy.buffer);
}

function interleave([l, r]: Stereo): Buffer {
  const out = new Float32Array(l.length * 2);
  for (let i = 0; i < l.length; i++) {
    out[2 * i] = l[i];
    out[2 * i + 1] = r[i];
  }
  return Buffer.from(out.buffer);
}

/** Decode any ffmpeg-readable file to 44.1 kHz planar stereo float. */
export async function decodeStereo(filePath: string): Promise<Stereo> {
  const raw = await ffmpeg(['-i', filePath, '-vn', '-f', 'f32le', '-ac', '2', '-ar', String(SEPARATION_SR), 'pipe:1']);
  const inter = bufferToFloat32(raw);
  const n = inter.length / 2;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = inter[2 * i];
    r[i] = inter[2 * i + 1];
  }
  return [l, r];
}

/** Decode any ffmpeg-readable file to mono float at the given rate. */
export async function decodeMono(filePath: string, sampleRate: number): Promise<Float32Array> {
  return bufferToFloat32(await ffmpeg(['-i', filePath, '-vn', '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), 'pipe:1']));
}

/** Down-mix and resample 44.1 kHz stereo to 22.05 kHz mono (Basic Pitch / analysis rate). */
export async function toAnalysisMono(audio: Stereo): Promise<Float32Array> {
  const raw = await ffmpeg(
    ['-f', 'f32le', '-ar', String(SEPARATION_SR), '-ac', '2', '-i', 'pipe:0', '-f', 'f32le', '-ac', '1', '-ar', String(ANALYSIS_SR), 'pipe:1'],
    interleave(audio),
  );
  return bufferToFloat32(raw);
}

export async function encodeMp3(audio: Stereo, outPath: string): Promise<void> {
  await ffmpeg(
    ['-y', '-f', 'f32le', '-ar', String(SEPARATION_SR), '-ac', '2', '-i', 'pipe:0', '-codec:a', 'libmp3lame', '-b:a', '192k', outPath],
    interleave(audio),
  );
}

/**
 * Sum several audio files into one MP3. The stems add up to the original mix, so no extra gain is applied
 * (`normalize=0`); ffmpeg's default would quieten every track by the number of inputs.
 */
export async function mixFiles(inputs: string[], outPath: string): Promise<void> {
  const args = inputs.flatMap((file) => ['-i', file]);
  await ffmpeg([
    '-y',
    ...args,
    ...(inputs.length > 1 ? ['-filter_complex', `amix=inputs=${inputs.length}:duration=longest:normalize=0`] : []),
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '192k',
    outPath,
  ]);
}

export function rms(audio: Stereo): number {
  let sum = 0;
  const [l, r] = audio;
  for (let i = 0; i < l.length; i++) sum += l[i] * l[i] + r[i] * r[i];
  return Math.sqrt(sum / Math.max(1, 2 * l.length));
}

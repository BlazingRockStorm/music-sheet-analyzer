import * as ort from 'onnxruntime-node';
import { existsSync } from 'node:fs';
import { DEMUCS_MODEL_PATH } from './config';
import type { Stereo } from './audio';

/** Output order of the htdemucs_6s ONNX export. */
export const STEM_IDS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
export type StemId = (typeof STEM_IDS)[number];

const SEGMENT = 343980; // 7.8 s at 44.1 kHz, fixed by the exported graph
const OVERLAP = SEGMENT / 4;
const STRIDE = SEGMENT - OVERLAP;

let session: Promise<ort.InferenceSession> | undefined;

function getSession(): Promise<ort.InferenceSession> {
  if (!existsSync(DEMUCS_MODEL_PATH)) {
    throw new Error(`Separation model missing at ${DEMUCS_MODEL_PATH}. Run "npm run setup" first.`);
  }
  // CoreML cannot compile this graph, so stay on the CPU provider.
  session ??= ort.InferenceSession.create(DEMUCS_MODEL_PATH, {
    executionProviders: ['cpu'],
    // Optimizing the graph unfolds it to 4.8 GB in memory, and the arena keeps 2 GB more for reuse. Without them it peaks
    // at 1.5 GB, at the same speed and with the same result.
    graphOptimizationLevel: 'disabled',
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
  return session;
}

/** Linear fade-in/out window used for overlap-add between chunks. */
function makeWindow(): Float32Array {
  const w = new Float32Array(SEGMENT).fill(1);
  for (let i = 0; i < OVERLAP; i++) {
    const v = i / (OVERLAP - 1);
    w[i] = v;
    w[SEGMENT - 1 - i] = v;
  }
  return w;
}

export async function separate(mix: Stereo, onProgress: (fraction: number) => void): Promise<Record<StemId, Stereo>> {
  const sess = await getSession();
  const total = mix[0].length;
  const chunks = Math.max(1, Math.ceil(total / STRIDE));
  const window = makeWindow();

  const out = STEM_IDS.map(() => [new Float32Array(total), new Float32Array(total)] as Stereo);
  const weight = new Float32Array(total);
  const input = new Float32Array(2 * SEGMENT);

  for (let c = 0; c < chunks; c++) {
    const start = c * STRIDE;
    const end = Math.min(start + SEGMENT, total);
    const len = end - start;
    input.fill(0);
    input.set(mix[0].subarray(start, end), 0);
    input.set(mix[1].subarray(start, end), SEGMENT);

    const result = await sess.run({ mix: new ort.Tensor('float32', input, [1, 2, SEGMENT]) });
    const stems = result.stems.data as Float32Array; // (1, 6, 2, SEGMENT)

    // No other chunk covers the song's very start/end, so don't fade those edges out to silence.
    const w = window.slice(0, len);
    if (c === 0) w.fill(1, 0, Math.min(len, OVERLAP));
    if (end === total) w.fill(1, Math.max(0, len - OVERLAP));

    for (let s = 0; s < STEM_IDS.length; s++) {
      for (let ch = 0; ch < 2; ch++) {
        const src = stems.subarray((s * 2 + ch) * SEGMENT, (s * 2 + ch) * SEGMENT + len);
        const dst = out[s][ch];
        for (let i = 0; i < len; i++) dst[start + i] += src[i] * w[i];
      }
    }
    for (let i = 0; i < len; i++) weight[start + i] += w[i];
    onProgress((c + 1) / chunks);
  }

  for (const [l, r] of out) {
    for (let i = 0; i < total; i++) {
      const w = Math.max(weight[i], 1e-8);
      l[i] /= w;
      r[i] /= w;
    }
  }
  return Object.fromEntries(STEM_IDS.map((id, i) => [id, out[i]])) as Record<StemId, Stereo>;
}

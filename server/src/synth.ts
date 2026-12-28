import type { AlignNote } from './align';

/** Rough rendering of a score, for checking alignments by ear and testing them. `timeOf` maps beats to seconds. */
export function synthesize(notes: AlignNote[], timeOf: (beat: number) => number | null, seconds: number, sr: number): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * sr));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const n of notes) {
    const from = timeOf(n.start);
    if (from === null) continue;
    const start = Math.round(from * sr);
    if (n.drum) {
      const kick = n.pitch <= 36;
      const snare = n.pitch === 38;
      const tom = [43, 47, 50].includes(n.pitch);
      const decay = kick ? 0.09 : snare ? 0.07 : tom ? 0.12 : [49, 52, 57].includes(n.pitch) ? 0.5 : n.pitch === 55 ? 0.25 : n.pitch === 46 ? 0.15 : 0.03;
      const hz = kick ? 60 : snare ? 190 : tom ? 60 + (n.pitch - 40) * 8 : 0;
      let previous = 0;
      for (let i = 0; i < decay * 5 * sr && start + i < out.length; i++) {
        const t = i / sr;
        const raw = noise();
        const hiss = raw - previous;
        previous = raw;
        const tone = hz ? Math.sin(2 * Math.PI * hz * (t + 0.02 * (1 - Math.exp(-t * 40)))) : 0;
        if (start + i >= 0) out[start + i] += Math.exp(-t / decay) * (kick ? 0.6 * tone : snare ? 0.25 * tone + 0.25 * raw : tom ? 0.4 * tone + 0.05 * raw : 0.1 * hiss);
      }
      continue;
    }
    const length = Math.max(0.05, (timeOf(n.start + n.duration) ?? from + 0.3) - from);
    const hz = 440 * 2 ** ((n.pitch - 69) / 12);
    for (let i = 0; i < length * sr && start + i < out.length; i++) {
      if (start + i < 0) continue;
      const t = i / sr;
      const envelope = Math.min(1, t / 0.004, (length - t) / 0.01) * Math.exp(-t * 1.5);
      let v = 0;
      for (let h = 1; h <= 6 && hz * h < sr / 2; h++) v += Math.sin(2 * Math.PI * hz * h * t) / h;
      out[start + i] += 0.07 * envelope * v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]);
  return out;
}

import { bandFlux, detrend, movingAverage } from './dsp';

/** Beats may leave the average tempo by this much. */
const MAX_TEMPO_CHANGE = 0.1;
/** Cost of changing the beat length by one frame from one beat to the next, in average beat strengths. */
const CHANGE_COST = 1.2;

/**
 * Beat times (s) followed through a song whose tempo wanders, as on a live recording without a click: the path of beats
 * that collects the most onset energy while the beat length changes only gradually.
 */
export function trackBeats(audio: Float32Array, sr: number, bpm: number, from: number, to: number): number[] {
  const { fps, t0, flux } = bandFlux(audio, sr, [[0, sr / 2], [0, 200]], 1024, 128);
  const [all, low] = flux.map((f) => detrend(f, Math.round(0.25 * fps)));
  const scale = (x: Float32Array) => 1 / (x.reduce((s, v) => s + v, 0) / x.length + 1e-9);
  const [sa, sl] = [scale(all), scale(low)];
  // Even out loud and quiet passages, so that a quiet one still steers the beats.
  const raw = all.map((v, i) => Math.sqrt(v * sa + low[i] * sl));
  const env = movingAverage(raw, 1);

  const first = Math.max(0, Math.round((from - t0) * fps));
  const last = Math.min(env.length - 1, Math.round((to - t0) * fps));
  const period = (60 * fps) / bpm;
  const lengths: number[] = [];
  for (let l = Math.round(period * (1 - MAX_TEMPO_CHANGE)); l <= Math.round(period * (1 + MAX_TEMPO_CHANGE)); l++) lengths.push(l);
  const n = lengths.length;
  const frames = last - first + 1;
  if (frames < 8 * period) return [];

  // best[f * n + l]: strongest path whose last beat is at frame f, `lengths[l]` after the one before.
  const best = new Float32Array(frames * n);
  const from_ = new Int16Array(frames * n).fill(-1);
  for (let f = 0; f < frames; f++) {
    for (let l = 0; l < n; l++) {
      const p = f - lengths[l];
      let score = 0;
      if (p >= 0) {
        score = -Infinity;
        for (let m = Math.max(0, l - 3); m <= Math.min(n - 1, l + 3); m++) {
          const s = best[p * n + m] - CHANGE_COST * Math.abs(m - l);
          if (s > score) [score, from_[f * n + l]] = [s, m];
        }
      }
      best[f * n + l] = score + env[first + f];
    }
  }
  let end = (frames - 1) * n;
  for (let i = Math.max(0, frames - lengths[n - 1]) * n; i < frames * n; i++) if (best[i] > best[end]) end = i;
  const beats: number[] = [];
  for (let f = Math.floor(end / n), l = end % n; f >= 0; ) {
    beats.push(t0 + (first + f) / fps);
    const m = from_[f * n + l];
    if (m < 0) break;
    f -= lengths[l];
    l = m;
  }
  return smooth(beats.reverse());
}

/** Straight-line fit through the neighbouring beats: single hits are early or late, the pulse is not. */
function smooth(beats: number[], radius = 4): number[] {
  return beats.map((_, i) => {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(beats.length - 1, i + radius);
    const mean = beats.slice(lo, hi + 1).reduce((s, b) => s + b, 0) / (hi - lo + 1);
    const centre = (lo + hi) / 2;
    let num = 0;
    let den = 0;
    for (let k = lo; k <= hi; k++) {
      num += (k - centre) * (beats[k] - mean);
      den += (k - centre) ** 2;
    }
    return mean + (num / den) * (i - centre);
  });
}

/** Position of a time in the beats, with fractions; the tempo at either end goes on beyond them. */
export function beatPosition(beats: number[]): (time: number) => number {
  return (time) => {
    let lo = 0;
    let hi = beats.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (beats[mid] <= time) lo = mid;
      else hi = mid - 1;
    }
    return lo + (time - beats[lo]) / (beats[lo + 1] - beats[lo]);
  };
}

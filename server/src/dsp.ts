/** In-place iterative radix-2 FFT. `re.length` must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export interface BandFlux {
  fps: number;
  /** Time (s) of frame 0: frames are stamped at their window centre. */
  t0: number;
  /** One onset-strength envelope per requested band (log-magnitude spectral flux). */
  flux: Float32Array[];
}

/** Spectral flux restricted to frequency bands, e.g. [[30, 120], [7000, 11000]]. */
export function bandFlux(x: Float32Array, sr: number, bands: [number, number][], nFft = 1024, hop = 256): BandFlux {
  const frames = x.length < nFft ? 0 : Math.floor((x.length - nFft) / hop) + 1;
  const window = new Float64Array(nFft);
  for (let i = 0; i < nFft; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nFft);

  const binRanges = bands.map(([lo, hi]) => [
    Math.max(1, Math.floor((lo * nFft) / sr)),
    Math.min(nFft / 2, Math.ceil((hi * nFft) / sr)),
  ]);
  const flux = bands.map(() => new Float32Array(frames));
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  let prev = new Float64Array(nFft / 2 + 1);
  let cur = new Float64Array(nFft / 2 + 1);

  for (let f = 0; f < frames; f++) {
    const off = f * hop;
    for (let i = 0; i < nFft; i++) {
      re[i] = x[off + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k <= nFft / 2; k++) cur[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));
    if (f > 0) {
      binRanges.forEach(([lo, hi], b) => {
        let s = 0;
        for (let k = lo; k <= hi; k++) s += Math.max(0, cur[k] - prev[k]);
        flux[b][f] = s;
      });
    }
    [prev, cur] = [cur, prev];
  }
  return { fps: sr / hop, t0: nFft / 2 / sr, flux };
}

export function movingAverage(x: Float32Array, radius: number): Float32Array {
  const out = new Float32Array(x.length);
  let sum = 0;
  let count = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < x.length; i++) {
    while (hi < Math.min(x.length - 1, i + radius)) sum += x[++hi], count++;
    while (lo < i - radius) sum -= x[lo++], count--;
    out[i] = sum / count;
  }
  return out;
}

/** Remove the slowly varying baseline so only transients remain. */
export function detrend(x: Float32Array, radius: number): Float32Array {
  const avg = movingAverage(x, radius);
  return x.map((v, i) => Math.max(0, v - avg[i]));
}

export function percentile(x: ArrayLike<number>, p: number): number {
  if (x.length === 0) return 0;
  const sorted = Float32Array.from(x).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

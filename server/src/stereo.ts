import { rms, type Stereo } from './audio';
import { fft } from './dsp';

const N = 4096;
const HOP = N / 4;
/** Pan position (−1 left … +1 right) up to which a time-frequency bin counts fully as centre. */
const CENTRE_WIDTH = 0.15;
/** A half this much quieter than the other (-10 dB) holds no guitar of its own, only what leaked. */
const EMPTY_HALF = 0.3;

function istftFrame(re: Float64Array, im: Float64Array): void {
  // Inverse FFT via the forward transform of the conjugate, scaled by 1/N.
  for (let i = 0; i < N; i++) im[i] = -im[i];
  fft(re, im);
  for (let i = 0; i < N; i++) re[i] /= N;
}

/** The lead (centre) and rhythm (sides) half of a guitar stem; the whole stem twice when one half is empty. */
export function splitGuitars(guitar: Stereo): { lead: Stereo; rhythm: Stereo } {
  const { centre, sides } = splitByPan(guitar);
  const [c, s] = [rms(centre), rms(sides)];
  // Guitars mixed to the same place cannot be told apart this way: let both parts hear all of it.
  return Math.min(c, s) < EMPTY_HALF * Math.max(c, s) ? { lead: guitar, rhythm: guitar } : { lead: centre, rhythm: sides };
}

/**
 * Split a stereo recording by where sounds sit in the stereo field: a centre part and a sides part.
 * Band mixes commonly put the lead guitar in the middle and double-tracked rhythm guitars left and right,
 * so this separates two guitars that the stem separation model returns as one.
 */
export function splitByPan([l, r]: Stereo): { centre: Stereo; sides: Stereo } {
  const n = l.length;
  const window = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const centre: Stereo = [new Float32Array(n), new Float32Array(n)];
  const sides: Stereo = [new Float32Array(n), new Float32Array(n)];
  const weight = new Float32Array(n);
  const buf = Array.from({ length: 8 }, () => new Float64Array(N));
  const [reL, imL, reR, imR, cReL, cImL, cReR, cImR] = buf;
  const sReL = new Float64Array(N), sImL = new Float64Array(N), sReR = new Float64Array(N), sImR = new Float64Array(N);

  for (let off = 0; off < n; off += HOP) {
    for (let i = 0; i < N; i++) {
      reL[i] = (l[off + i] ?? 0) * window[i];
      reR[i] = (r[off + i] ?? 0) * window[i];
      imL[i] = imR[i] = 0;
    }
    fft(reL, imL);
    fft(reR, imR);
    for (let k = 0; k < N; k++) {
      const ml = Math.hypot(reL[k], imL[k]);
      const mr = Math.hypot(reR[k], imR[k]);
      const pan = (mr - ml) / (mr + ml + 1e-12);
      const c = Math.max(0, 1 - Math.abs(pan) / CENTRE_WIDTH);
      cReL[k] = reL[k] * c;
      cImL[k] = imL[k] * c;
      cReR[k] = reR[k] * c;
      cImR[k] = imR[k] * c;
      sReL[k] = reL[k] * (1 - c);
      sImL[k] = imL[k] * (1 - c);
      sReR[k] = reR[k] * (1 - c);
      sImR[k] = imR[k] * (1 - c);
    }
    istftFrame(cReL, cImL);
    istftFrame(cReR, cImR);
    istftFrame(sReL, sImL);
    istftFrame(sReR, sImR);
    for (let i = 0; i < N && off + i < n; i++) {
      centre[0][off + i] += cReL[i] * window[i];
      centre[1][off + i] += cReR[i] * window[i];
      sides[0][off + i] += sReL[i] * window[i];
      sides[1][off + i] += sReR[i] * window[i];
      weight[off + i] += window[i] * window[i];
    }
  }
  for (let i = 0; i < n; i++) {
    const w = weight[i] > 1e-6 ? weight[i] : 1;
    centre[0][i] /= w;
    centre[1][i] /= w;
    sides[0][i] /= w;
    sides[1][i] /= w;
  }
  return { centre, sides };
}

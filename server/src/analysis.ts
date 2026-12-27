import { bandFlux, detrend } from './dsp';
import type { Note } from './parts';

export interface Tempo {
  bpm: number;
  /** Time in seconds of a downbeat (beat 1 of a bar). */
  beatOffset: number;
}

function sampleAt(env: Float32Array, pos: number): number {
  const i = Math.floor(pos);
  if (i < 0 || i + 1 >= env.length) return 0;
  const f = pos - i;
  return env[i] * (1 - f) + env[i + 1] * f;
}

/** Beat grid fit: the phase (frames) collecting the most onset energy, and that energy per beat. */
function fitGrid(env: Float32Array, period: number): { phase: number; score: number } {
  let phase = 0;
  let score = -Infinity;
  for (let p = 0; p < period; p += 0.5) {
    let s = 0;
    let beats = 0;
    for (let pos = p; pos < env.length; pos += period, beats++) s += sampleAt(env, pos);
    if (s / beats > score) [phase, score] = [p, s / beats];
  }
  return { phase, score };
}

function bestPhase(env: Float32Array, period: number): number {
  return fitGrid(env, period).phase;
}

/** Onset energy halfway between beats relative to on the beats. */
function offbeatRatio(env: Float32Array, period: number, phase: number): number {
  let on = 0;
  let off = 0;
  for (let pos = phase; pos + period < env.length; pos += period) {
    let a = 0;
    let b = 0;
    for (let d = -2; d <= 2; d++) {
      a = Math.max(a, sampleAt(env, pos + d));
      b = Math.max(b, sampleAt(env, pos + period / 2 + d));
    }
    on += a;
    off += b;
  }
  return on > 0 ? off / on : 1;
}

/**
 * Half-tempo test threshold: snare-band energy between kick-anchored beats relative to on them.
 * Measured ~0.6 for real slow songs (subdivisions: hi-hats only) and >2 for fast songs (backbeat snare).
 */
const HALF_TIME_RATIO = 0.9;

/**
 * Global tempo, beat phase and downbeat from a mono mix (assumes steady tempo, 4/4).
 * With `bpmHint`, only the beat phase and downbeat are estimated.
 */
export function estimateTempo(mono: Float32Array, sr: number, bpmHint?: number): Tempo {
  const { fps, t0, flux } = bandFlux(mono, sr, [[0, sr / 2], [0, 200], [0, 150], [2500, sr / 2]]);
  const [env, low, kick, snare] = flux.map((f) => detrend(f, Math.round(0.25 * fps)));
  if (env.length < fps * 4) return { bpm: bpmHint ?? 120, beatOffset: 0 };
  if (bpmHint) return placeBeats(env, low, fps, t0, bpmHint);

  const minLag = Math.floor((60 * fps) / 200);
  const maxLag = Math.ceil((60 * fps) / 50);
  const ac = new Float64Array(2 * maxLag + 2);
  for (let lag = minLag; lag < ac.length && lag < env.length; lag++) {
    let s = 0;
    for (let i = 0; i + lag < env.length; i++) s += env[i] * env[i + lag];
    ac[lag] = s / (env.length - lag);
  }

  // Autocorrelation plus its 2x harmonic, weighted by a log-normal prior around 120 BPM.
  const score = (lag: number) => {
    const bpm = (60 * fps) / lag;
    const prior = Math.exp(-0.5 * Math.log2(bpm / 120) ** 2);
    return (ac[lag] + 0.5 * ac[2 * lag]) * prior;
  };
  let bestLag = minLag;
  for (let lag = minLag + 1; lag <= Math.floor((60 * fps) / 60); lag++) {
    if (score(lag) > score(bestLag)) bestLag = lag;
  }
  const [a, b, c] = [score(bestLag - 1), score(bestLag), score(bestLag + 1)];
  const denom = a - 2 * b + c;
  const refinedLag = bestLag + (denom !== 0 ? (0.5 * (a - c)) / denom : 0);
  let bpm = Math.round((60 * fps) / refinedLag);
  // Autocorrelation lags are whole frames, too coarse at fast tempos; a grid spanning the whole
  // song is very sensitive to small tempo errors, so pick the best-fitting nearby integer BPM.
  let bestFit = -Infinity;
  for (const candidate of [bpm - 2, bpm - 1, bpm, bpm + 1, bpm + 2]) {
    const { score } = fitGrid(env, (60 * fps) / candidate);
    if (score > bestFit) [bestFit, bpm] = [score, candidate];
  }

  // Octave check: slow songs with steady eighth notes (hi-hats, strumming) autocorrelate at double
  // tempo. Anchor half-tempo beats on the kick, then look at the snare/hi-hat band halfway between:
  // in a genuinely fast song that is the backbeat snare (louder than on the kick), in a slow song
  // it is only a subdivision (quieter).
  if (bpm > 120) {
    const halfPeriod = (60 * fps) / (bpm / 2);
    if (offbeatRatio(snare, halfPeriod, bestPhase(kick, halfPeriod)) < HALF_TIME_RATIO) bpm = Math.round(bpm / 2);
  }
  return placeBeats(env, low, fps, t0, bpm);
}

function placeBeats(env: Float32Array, low: Float32Array, fps: number, t0: number, bpm: number): Tempo {
  const period = (60 * fps) / bpm;
  const phase = bestPhase(env, period);

  // Downbeat: the beat position (mod 4) with the strongest low-frequency (kick/bass) onsets.
  const downbeatScore = [0, 0, 0, 0];
  let beat = 0;
  for (let pos = phase; pos < low.length; pos += period, beat++) {
    let m = 0;
    for (let d = -2; d <= 2; d++) m = Math.max(m, sampleAt(low, pos + d));
    downbeatScore[beat % 4] += m;
  }
  const downbeat = downbeatScore.indexOf(Math.max(...downbeatScore));

  return { bpm, beatOffset: t0 + (phase + downbeat * period) / fps };
}

export interface KeySignature {
  /** Circle-of-fifths position: negative = flats, positive = sharps. */
  fifths: number;
  mode: 'major' | 'minor';
  name: string;
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** Key signature of the major key on each pitch class (C, Db, D, Eb, E, F, F#, G, Ab, A, Bb, B). */
const MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export function keyFromFifths(fifths: number, mode: 'major' | 'minor'): KeySignature {
  const majorTonic = (((fifths * 7) % 12) + 12) % 12;
  const tonic = mode === 'major' ? majorTonic : (majorTonic + 9) % 12;
  const names = fifths < 0 ? FLAT_NAMES : SHARP_NAMES;
  return { fifths, mode, name: `${names[tonic]} ${mode}` };
}

function correlation(x: number[], y: number[]): number {
  const mx = x.reduce((s, v) => s + v, 0) / x.length;
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < x.length; i++) {
    num += (x[i] - mx) * (y[i] - my);
    dx += (x[i] - mx) ** 2;
    dy += (y[i] - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

/** Krumhansl–Schmuckler key finding over duration-weighted pitch classes. */
export function detectKey(notes: Note[]): KeySignature {
  const hist = new Array(12).fill(0);
  for (const n of notes) hist[n.pitch % 12] += n.duration * n.velocity;
  if (hist.every((v) => v === 0)) return keyFromFifths(0, 'major');

  let best = { r: -Infinity, tonic: 0, mode: 'major' as 'major' | 'minor' };
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = hist.map((_, i) => hist[(i + tonic) % 12]);
    const rMaj = correlation(rotated, MAJOR_PROFILE);
    const rMin = correlation(rotated, MINOR_PROFILE);
    if (rMaj > best.r) best = { r: rMaj, tonic, mode: 'major' };
    if (rMin > best.r) best = { r: rMin, tonic, mode: 'minor' };
  }
  const relativeMajor = best.mode === 'major' ? best.tonic : (best.tonic + 3) % 12;
  return keyFromFifths(MAJOR_FIFTHS[relativeMajor], best.mode);
}

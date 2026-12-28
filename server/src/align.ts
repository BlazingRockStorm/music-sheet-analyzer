import { trackBeats } from './beats';
import { bandFlux, detrend, fft, percentile } from './dsp';

/**
 * Aligns a written score to a recording of it: finds when every beat of the score is played.
 *
 * 0. Steady tempo: a song recorded to a click fits one tempo and one starting point from end to end. That is tried
 *    first, because it holds even where a dense mix says little about any single bar. Otherwise:
 *    A live recording without a click is tried the same way on the beats of the band, followed one by one.
 * 1. Tuning: the recording may sound some semitones off the score; a low-resolution pass picks the best shift.
 * 2. Coarse: dynamic time warping on harmony (chroma) and drum onsets. Stretches that exist on only one side
 *    (an intro, a hidden track, a repeat the band dropped) are skipped instead of being forced onto the score.
 * 3. Fine: within each matched stretch, beats are nudged onto the onsets the score predicts.
 */
export interface AlignNote {
  /** In beats from the start of the score. */
  start: number;
  duration: number;
  pitch: number;
  drum: boolean;
}

export interface Alignment {
  /** Time in seconds of each beat, null where the score is not in the recording. */
  beats: (number | null)[];
  /** Per beat, 0-1: how much the recording's onsets favour this position over nearby ones. */
  confidence: number[];
  /** Matched stretches, in beats (end exclusive) and seconds. */
  segments: { fromBeat: number; toBeat: number; fromTime: number; toTime: number }[];
  /** Semitones the recording sounds above the score. Non-zero means a different tuning, or a wrong score. */
  transposition: number;
  /** Set when the whole song keeps one tempo: beat b is at start + b * 60 / bpm. */
  steady?: { bpm: number; start: number };
  /** Set when the band kept no steady tempo but its beats could be followed from end to end: their average tempo. */
  tracked?: { bpm: number; agreement: number };
}

export const ALIGN_SR = 22050;
const HOP = 1024;
const CHROMA_FFT = 8192;
const FINE_HOP = 128;
const FINE_FFT = 1024;
const ONSET_BANDS: [number, number][] = [[30, 130], [160, 1500], [6000, 11000]];
const CHROMA_WEIGHT = 0.6;
/** DTW cost of leaving the 1:1 diagonal, per step. */
const WARP_COST = 0.15;
const TUNING_DECIMATION = 4;
const MAX_TEMPO_RATIO = 1.25;
/** Distance over which the tempo is measured: short enough that most spans contain no cut (4 s). */
const SLOPE_FRAMES = 86;
/** Matched stretches shorter than this are coincidences. */
const MIN_SEGMENT_BEATS = 16;
const FINE_RANGE_SEC = 0.09;
/** Cost of a beat arriving one fine step (6 ms) off the tempo; grows with the square. */
const FINE_SMOOTHNESS = 1.25;
/** Spectral flux peaks this long before the attack it belongs to (measured on synthetic audio). */
const FLUX_LEAD_SEC = 0.0055;

/** Which onset bands a note excites. */
function onsetBands(n: AlignNote): number[] {
  if (!n.drum) return n.pitch < 48 ? [0] : [1];
  if (n.pitch === 35 || n.pitch === 36) return [0];
  if (n.pitch === 38 || n.pitch === 40) return [1, 2];
  if ([41, 43, 45, 47, 48, 50].includes(n.pitch)) return [1];
  return [2];
}
const onsetWeight = (n: AlignNote) => (n.drum ? 1 : 0.25);

/** Zero mean, unit length, so that the dot product of two chroma vectors is their correlation. */
function normalise(v: Float32Array, at: number, size: number) {
  let mean = 0;
  for (let i = 0; i < size; i++) mean += v[at + i] / size;
  let s = 0;
  for (let i = 0; i < size; i++) s += (v[at + i] -= mean) ** 2;
  s = Math.sqrt(s);
  if (s > 1e-6) for (let i = 0; i < size; i++) v[at + i] /= s;
}

interface Features {
  frames: number;
  chroma: Float32Array;
  onsets: Float32Array;
}

function audioFeatures(audio: Float32Array): Features {
  const frames = Math.floor(audio.length / HOP);
  const chroma = new Float32Array(frames * 12);
  const window = Float64Array.from({ length: CHROMA_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / CHROMA_FFT));
  const pitchClass = Int8Array.from({ length: CHROMA_FFT / 2 }, (_, k) => {
    const hz = (k * ALIGN_SR) / CHROMA_FFT;
    return hz < 60 || hz > 2000 ? -1 : (Math.round(69 + 12 * Math.log2(hz / 440)) + 120) % 12;
  });
  const re = new Float64Array(CHROMA_FFT);
  const im = new Float64Array(CHROMA_FFT);
  for (let f = 0; f < frames; f++) {
    const from = f * HOP - CHROMA_FFT / 2;
    for (let i = 0; i < CHROMA_FFT; i++) {
      re[i] = (audio[from + i] ?? 0) * window[i];
      im[i] = 0;
    }
    fft(re, im);
    // Only spectral peaks: broadband drum noise has none, sustained notes do.
    for (let k = 2; k < pitchClass.length - 1; k++) {
      if (pitchClass[k] < 0) continue;
      const m = Math.hypot(re[k], im[k]);
      if (m > Math.hypot(re[k - 1], im[k - 1]) && m > Math.hypot(re[k + 1], im[k + 1])) chroma[f * 12 + pitchClass[k]] += Math.log1p(m);
    }
    normalise(chroma, f * 12, 12);
  }

  const { fps, t0, flux } = bandFlux(audio, ALIGN_SR, ONSET_BANDS, FINE_FFT, FINE_HOP * 2);
  const onsets = new Float32Array(frames * 3);
  flux.forEach((raw, b) => {
    const env = detrend(raw, Math.round(0.25 * fps));
    const loud = percentile(env, 97) || 1;
    for (let i = 0; i < env.length; i++) {
      const f = Math.round(((t0 + i / fps) * ALIGN_SR) / HOP);
      if (f < frames) onsets[f * 3 + b] = Math.max(onsets[f * 3 + b], Math.min(1, env[i] / loud));
    }
  });
  return { frames, chroma, onsets };
}

function scoreFeatures(notes: AlignNote[], beats: number, secondsPerBeat: number): Features {
  const perBeat = (secondsPerBeat * ALIGN_SR) / HOP;
  const frames = Math.ceil(beats * perBeat);
  const chroma = new Float32Array(frames * 12);
  const onsets = new Float32Array(frames * 3);
  for (const n of notes) {
    const from = Math.round(n.start * perBeat);
    if (from >= frames) continue;
    for (const b of onsetBands(n)) onsets[from * 3 + b] = Math.min(1, onsets[from * 3 + b] + onsetWeight(n));
    if (n.drum) continue;
    const to = Math.min(frames, Math.max(from + 1, Math.round((n.start + n.duration) * perBeat)));
    for (let f = from; f < to; f++) {
      // The note plus its third and fifth harmonics, which land on other pitch classes.
      chroma[f * 12 + (n.pitch % 12)] += 1;
      chroma[f * 12 + ((n.pitch + 7) % 12)] += 0.35;
      chroma[f * 12 + ((n.pitch + 4) % 12)] += 0.1;
    }
  }
  for (let f = 0; f < frames; f++) normalise(chroma, f * 12, 12);
  return { frames, chroma, onsets };
}

/** Cost, 0 when identical, of score frame i sounding like audio frame j. */
function distance(s: Features, a: Features, i: number, j: number): number {
  let dot = 0;
  for (let c = 0; c < 12; c++) dot += s.chroma[i * 12 + c] * a.chroma[j * 12 + c];
  let diff = 0;
  for (let b = 0; b < 3; b++) diff += Math.abs(s.onsets[i * 3 + b] - a.onsets[j * 3 + b]);
  return CHROMA_WEIGHT * (1 - dot) + ((1 - CHROMA_WEIGHT) * diff) / 3;
}

/** Every `factor` frames merged into one. */
function decimate(x: Features, factor: number): Features {
  const frames = Math.ceil(x.frames / factor);
  const out: Features = { frames, chroma: new Float32Array(frames * 12), onsets: new Float32Array(frames * 3) };
  for (let f = 0; f < x.frames; f++) {
    const to = Math.floor(f / factor);
    for (let c = 0; c < 12; c++) out.chroma[to * 12 + c] += x.chroma[f * 12 + c];
    for (let b = 0; b < 3; b++) out.onsets[to * 3 + b] = Math.max(out.onsets[to * 3 + b], x.onsets[f * 3 + b]);
  }
  for (let f = 0; f < frames; f++) normalise(out.chroma, f * 12, 12);
  return out;
}

function transpose(x: Features, semitones: number): Features {
  const chroma = new Float32Array(x.chroma.length);
  for (let f = 0; f < x.frames; f++) for (let c = 0; c < 12; c++) chroma[f * 12 + ((c + semitones + 12) % 12)] = x.chroma[f * 12 + c];
  return { ...x, chroma };
}

/** Path of matched [score frame, audio frame] pairs. Either side may skip frames; the audio may start and end freely. */
function warp(s: Features, a: Features, openFrames = 20): { path: [number, number][]; cost: number } {
  let mismatch = 0;
  const samples = 20000;
  for (let k = 0; k < samples; k++) mismatch += distance(s, a, (k * 7919) % s.frames, (k * 104729) % a.frames) / samples;
  // Skipping both sides costs a bit less than a typical mismatch. Most of it is charged to the score, because the
  // audio before and after the song is free: otherwise dropping the whole score would be the cheapest path.
  const skipAudio = 0.1 * mismatch;
  const skipScore = 0.75 * mismatch;
  const open = openFrames * mismatch;

  const width = a.frames + 1;
  const MATCH = 0;
  const SKIP_AUDIO = 1;
  const SKIP_SCORE = 2;
  // Low 2 bits: step into this match (1:1, 1:2, 2:1); next 2: state before it; then where each skip came from.
  const back = new Uint8Array((s.frames + 1) * width);
  const row = () => [0, 1, 2].map(() => new Float32Array(width).fill(Infinity));
  let before = row();
  let last = row();
  last[SKIP_AUDIO].fill(0);
  for (let i = 1; i <= s.frames; i++) {
    const now = row();
    for (let j = 0; j < width; j++) {
      let bits = 0;
      if (j > 0) {
        const d = distance(s, a, i - 1, j - 1);
        let best = Infinity;
        const step = (rows: Float32Array[], col: number, cost: number, code: number) => {
          for (let state = 0; state < 3; state++) {
            const c = rows[state][col] + cost;
            if (c < best) {
              best = c;
              bits = code | (state << 2);
            }
          }
        };
        step(last, j - 1, d, 0);
        if (j > 1) step(last, j - 2, d + 0.5 * d + WARP_COST, 1);
        if (i > 1) step(before, j - 1, 2 * d + WARP_COST, 2);
        now[MATCH][j] = best;
        const viaMatch = now[MATCH][j - 1] + open + skipAudio;
        const viaScore = now[SKIP_SCORE][j - 1] + open + skipAudio;
        const stay = now[SKIP_AUDIO][j - 1] + skipAudio;
        now[SKIP_AUDIO][j] = Math.min(viaMatch, viaScore, stay);
        bits |= (stay <= viaMatch && stay <= viaScore ? SKIP_AUDIO : viaMatch <= viaScore ? MATCH : SKIP_SCORE) << 4;
      }
      const viaMatch = last[MATCH][j] + open + skipScore;
      const viaAudio = last[SKIP_AUDIO][j] + open + skipScore;
      const stay = last[SKIP_SCORE][j] + skipScore;
      now[SKIP_SCORE][j] = Math.min(viaMatch, viaAudio, stay);
      bits |= (stay <= viaMatch && stay <= viaAudio ? SKIP_SCORE : viaMatch <= viaAudio ? MATCH : SKIP_AUDIO) << 6;
      back[i * width + j] = bits;
    }
    [before, last] = [last, now];
  }

  let i = s.frames;
  let j = 0;
  let state = MATCH;
  let best = Infinity;
  for (const st of [MATCH, SKIP_SCORE])
    for (let col = 0; col < width; col++) if (last[st][col] < best) [best, j, state] = [last[st][col], col, st];
  const path: [number, number][] = [];
  while (i > 0) {
    const bits = back[i * width + j];
    if (state === MATCH) {
      path.push([i - 1, j - 1]);
      const code = bits & 3;
      state = (bits >> 2) & 3;
      i -= code === 2 ? 2 : 1;
      j -= code === 1 ? 2 : 1;
    } else if (state === SKIP_AUDIO) {
      state = (bits >> 4) & 3;
      j--;
    } else {
      state = (bits >> 6) & 3;
      i--;
    }
  }
  // Relative to dropping the whole score, so that costs of different features compare.
  return { path: path.reverse(), cost: best / (s.frames * skipScore) };
}

/** Straight line through (x, y) that ignores outliers. */
function robustLine(xs: number[], ys: number[]): (x: number) => number {
  let weights = xs.map(() => 1);
  let line = (_: number) => 0;
  for (let pass = 0; pass < 4; pass++) {
    const w = weights.reduce((p, v) => p + v, 0);
    const mx = xs.reduce((p, x, i) => p + x * weights[i], 0) / w;
    const my = ys.reduce((p, y, i) => p + y * weights[i], 0) / w;
    let sxx = 0;
    let sxy = 0;
    xs.forEach((x, i) => {
      sxx += weights[i] * (x - mx) ** 2;
      sxy += weights[i] * (x - mx) * (ys[i] - my);
    });
    const slope = sxx > 0 ? sxy / sxx : 0;
    line = (x) => my + slope * (x - mx);
    weights = xs.map((x, i) => 1 / (1 + ((ys[i] - line(x)) / 0.03) ** 2));
  }
  return line;
}

/** Shifts each beat of a stretch (rough times in seconds) onto the onsets the score predicts around it; `fixed` only rates them. */
function refine(rough: number[], firstBeat: number, notes: AlignNote[], onset: (band: number, time: number) => number, fixed = false) {
  const stepSec = FINE_HOP / ALIGN_SR;
  const reach = Math.round(FINE_RANGE_SEC / stepSec);
  const states = 2 * reach + 1;
  const n = rough.length;
  const byBeat: { offset: number; band: number; weight: number }[][] = rough.map(() => []);
  for (const note of notes) {
    const beat = Math.floor(note.start + 0.5 - 1e-6) - firstBeat;
    if (beat < 0 || beat >= n) continue;
    for (const band of onsetBands(note)) byBeat[beat].push({ offset: note.start - firstBeat - beat, band, weight: onsetWeight(note) });
  }
  const emission = byBeat.map((events, b) => {
    const e = new Float64Array(states);
    const period = b + 1 < n ? rough[b + 1] - rough[b] : rough[b] - rough[b - 1];
    for (let k = 0; k < states; k++) for (const ev of events) e[k] += ev.weight * onset(ev.band, rough[b] + (k - reach) * stepSec + ev.offset * period);
    return e;
  });
  // Viterbi over the shift of each beat; tempo moves smoothly, so neighbouring shifts must agree.
  const from: Int16Array[] = [];
  let score = emission[0].slice();
  for (let b = 1; b < n; b++) {
    const next = new Float64Array(states).fill(-Infinity);
    const origin = new Int16Array(states);
    for (let k = 0; k < states; k++)
      for (let p = Math.max(0, k - 5); p <= Math.min(states - 1, k + 5); p++) {
        const v = score[p] - FINE_SMOOTHNESS * (k - p) ** 2;
        if (v > next[k]) [next[k], origin[k]] = [v, p];
      }
    for (let k = 0; k < states; k++) next[k] += emission[b][k];
    from.push(origin);
    score = next;
  }
  const chosen = new Array<number>(n).fill(reach);
  if (!fixed) {
    chosen[n - 1] = score.indexOf(Math.max(...score));
    for (let b = n - 1; b > 0; b--) chosen[b - 1] = from[b - 1][chosen[b]];
  }
  return {
    times: chosen.map((k, b) => rough[b] + (k - reach) * stepSec),
    confidence: chosen.map((_, b) => {
      // Onset energy at the chosen shifts over the best available, across a bar either side.
      let got = 0;
      let mean = 0;
      let possible = 0;
      for (let q = Math.max(0, b - 3); q <= Math.min(n - 1, b + 3); q++) {
        got += emission[q][chosen[q]];
        mean += emission[q].reduce((p, v) => p + v, 0) / states;
        possible += byBeat[q].reduce((p, ev) => p + ev.weight, 0);
      }
      return possible > mean ? Math.max(0, (got - mean) / (possible - mean)) : 0;
    }),
  };
}

const GRID_TEMPO_RANGE = 0.04;
const GRID_WINDOW_BEATS = 32;
/** Share of the windows that must sound best exactly where the steady tempo puts them. */
const GRID_AGREEMENT = 0.8;

/** Tempo and start (seconds) at which the whole score fits the recording, if it was played to a click. */
function fitSteadyTempo(a: Features, onset: (band: number, time: number) => number, notes: AlignNote[], beats: number, bpm: number) {
  const seconds = (a.frames * HOP) / ALIGN_SR;
  const hits = notes.flatMap((n) => (n.start < beats ? onsetBands(n).map((band) => ({ beat: n.start, band, weight: onsetWeight(n) })) : []));
  const mean = (list: typeof hits, period: number, start: number) => {
    let sum = 0;
    let total = 0;
    for (const h of list) {
      sum += h.weight * onset(h.band, start + h.beat * period);
      total += h.weight;
    }
    return total ? sum / total : 0;
  };

  // Drums alone say it most clearly; a sample of them is enough to find the candidates.
  const drums = hits.filter((h) => h.weight === 1);
  const sample = drums.filter((_, i) => i % Math.ceil(drums.length / 400) === 0);
  if (sample.length < 50) return null;
  const length = (beats * 60) / bpm;
  // A tempo step moves the last beat by about 60 ms; the envelope is widened to match.
  const wide = (band: number, time: number) => Math.max(onset(band, time - 0.012), onset(band, time), onset(band, time + 0.012));
  const candidates: { bpm: number; start: number; score: number }[] = [];
  const step = (0.06 / length) * bpm;
  for (let tempo = bpm * (1 - GRID_TEMPO_RANGE); tempo <= bpm * (1 + GRID_TEMPO_RANGE); tempo += step) {
    const period = 60 / tempo;
    let best = { bpm: tempo, start: 0, score: -1 };
    for (let start = -8 * period; start < Math.max(20, seconds - beats * period + 8 * period); start += 0.02) {
      let score = 0;
      for (const h of sample) score += wide(h.band, start + h.beat * period);
      if (score > best.score) best = { bpm: tempo, start, score };
    }
    candidates.push(best);
  }
  let fit = candidates.reduce((p, c) => (c.score > p.score ? c : p));
  fit = { ...fit, score: -1 };
  const centre = { ...fit };
  for (let tempo = centre.bpm - 2 * step; tempo <= centre.bpm + 2 * step; tempo += step / 10)
    for (let start = centre.start - 0.1; start <= centre.start + 0.1; start += 0.004) {
      const score = mean(drums, 60 / tempo, start);
      if (score > fit.score) fit = { bpm: tempo, start, score };
    }

  const period = 60 / fit.bpm;
  const s = scoreFeatures(notes, beats, period);
  const harmony = (from: number, to: number, shiftBeats: number, semitones: number) => {
    let dot = 0;
    let frames = 0;
    const perBeat = (period * ALIGN_SR) / HOP;
    for (let i = Math.round(from * perBeat); i < Math.min(s.frames, Math.round(to * perBeat)); i++) {
      const j = Math.round((fit.start * ALIGN_SR) / HOP + i + shiftBeats * perBeat);
      if (j < 0 || j >= a.frames) continue;
      for (let c = 0; c < 12; c++) dot += s.chroma[i * 12 + c] * a.chroma[j * 12 + ((c + semitones + 12) % 12)];
      frames++;
    }
    return frames ? dot / frames : 0;
  };
  const shifts = Array.from({ length: 12 }, (_, i) => i - 5);
  const tuned = shifts.map((x) => harmony(0, beats, 0, x));
  const transposition = shifts[tuned.indexOf(Math.max(...tuned))];

  let windows = 0;
  let agreeing = 0;
  for (let from = 0; from + GRID_WINDOW_BEATS <= beats; from += GRID_WINDOW_BEATS) {
    const list = hits.filter((h) => h.beat >= from && h.beat < from + GRID_WINDOW_BEATS);
    if (list.length < GRID_WINDOW_BEATS) continue;
    const at = (shift: number) => mean(list, period, fit.start + shift * period) + harmony(from, from + GRID_WINDOW_BEATS, shift, transposition);
    const here = at(0);
    windows++;
    if ([0.5, 1, 2, 3, 4, 8, 12, 16].every((d) => here > at(d) && here > at(-d))) agreeing++;
  }
  return { bpm: fit.bpm, start: fit.start, transposition, agreement: windows ? agreeing / windows : 0 };
}

/** Beats the score may lie away from where it would start if it ended with the recording or began with it. */
const LEAD_BEATS = 8;

/**
 * Lays the whole score on beats followed through a recording without a click: only the beat it starts on is unknown.
 * Every window of the song must then sound best exactly there, and not some beats earlier or later.
 */
function fitTrackedBeats(a: Features, onset: (band: number, time: number) => number, notes: AlignNote[], beats: number, times: number[]) {
  if (times.length < beats) return null;
  const average = (times.at(-1)! - times[0]) / (times.length - 1);
  const timeOf = (beat: number) => {
    const i = Math.max(0, Math.min(times.length - 2, Math.floor(beat)));
    return times[i] + (beat - i) * (times[i + 1] - times[i]);
  };
  const s = scoreFeatures(notes, beats, average);
  const perBeat = (average * ALIGN_SR) / HOP;
  // Single hits lie a little off the smoothed beats.
  const near = (band: number, time: number) => Math.max(...[-0.024, -0.012, 0, 0.012, 0.024].map((d) => onset(band, time + d)));
  const match = (from: number, to: number, first: number, semitones: number) => {
    let sum = 0;
    let total = 0;
    for (const n of notes) {
      if (n.start < from || n.start >= to) continue;
      for (const band of onsetBands(n)) {
        sum += onsetWeight(n) * near(band, timeOf(first + n.start));
        total += onsetWeight(n);
      }
    }
    let dot = 0;
    let frames = 0;
    for (let i = Math.round(from * perBeat); i < Math.min(s.frames, Math.round(to * perBeat)); i++) {
      const j = Math.round((timeOf(first + i / perBeat) * ALIGN_SR) / HOP);
      if (j < 0 || j >= a.frames) continue;
      for (let c = 0; c < 12; c++) dot += s.chroma[i * 12 + c] * a.chroma[j * 12 + ((c + semitones + 12) % 12)];
      frames++;
    }
    return (total ? sum / total : 0) + (frames ? dot / frames : 0);
  };
  const best = (values: number[], score: (v: number) => number) => values.map((v) => ({ v, score: score(v) })).reduce((p, c) => (c.score > p.score ? c : p)).v;
  const firsts = Array.from({ length: times.length - beats + 1 + 2 * LEAD_BEATS }, (_, i) => i - LEAD_BEATS);
  const shifts = Array.from({ length: 12 }, (_, i) => i - 5);
  let transposition = 0;
  const first = best(firsts, (f) => match(0, beats, f, 0));
  transposition = best(shifts, (x) => match(0, beats, first, x));

  let windows = 0;
  let agreeing = 0;
  for (let from = 0; from + GRID_WINDOW_BEATS <= beats; from += GRID_WINDOW_BEATS) {
    const at = (shift: number) => match(from, from + GRID_WINDOW_BEATS, first + shift, transposition);
    const here = at(0);
    windows++;
    if ([0.5, 1, 2, 3, 4, 8].every((d) => here > at(d) && here > at(-d))) agreeing++;
  }
  return { times: Array.from({ length: beats }, (_, b) => timeOf(first + b)), transposition, bpm: 60 / average, agreement: windows ? agreeing / windows : 0 };
}

export function alignScore(audio: Float32Array, notes: AlignNote[], beats: number, bpm: number): Alignment {
  const a = audioFeatures(audio);
  const fine = bandFlux(audio, ALIGN_SR, ONSET_BANDS, FINE_FFT, FINE_HOP);
  const envelopes = fine.flux.map((f) => {
    const env = detrend(f, Math.round(0.2 * fine.fps));
    const loud = percentile(env, 98) || 1;
    return env.map((v) => Math.min(1, v / loud));
  });
  const onset = (band: number, time: number) => envelopes[band][Math.round((time - FLUX_LEAD_SEC - fine.t0) * fine.fps)] ?? 0;

  const steady = fitSteadyTempo(a, onset, notes, beats, bpm);
  if (steady && steady.agreement >= GRID_AGREEMENT) {
    const period = 60 / steady.bpm;
    const all = Array.from({ length: beats }, (_, b) => b);
    const inside = all.filter((b) => steady.start + b * period >= 0 && steady.start + b * period < audio.length / ALIGN_SR);
    const rough = inside.map((b) => steady.start + b * period);
    // The click is the timing: single beats are not moved, the onsets only say how sure each one is.
    const { confidence } = refine(rough, inside[0], notes, onset, true);
    const result: Alignment = {
      beats: new Array(beats).fill(null),
      confidence: new Array(beats).fill(0),
      segments: [{ fromBeat: inside[0], toBeat: inside.at(-1)! + 1, fromTime: rough[0], toTime: rough.at(-1)! }],
      transposition: steady.transposition,
      steady: { bpm: steady.bpm, start: steady.start },
    };
    inside.forEach((b, k) => {
      result.beats[b] = rough[k];
      result.confidence[b] = confidence[k];
    });
    return result;
  }

  const tracked = fitTrackedBeats(a, onset, notes, beats, trackBeats(audio, ALIGN_SR, bpm, 0, audio.length / ALIGN_SR));
  if (tracked && tracked.agreement >= GRID_AGREEMENT) {
    const { times, confidence } = refine(tracked.times, 0, notes, onset);
    return {
      beats: times,
      confidence,
      segments: [{ fromBeat: 0, toBeat: beats, fromTime: times[0], toTime: times.at(-1)! }],
      transposition: tracked.transposition,
      tracked: { bpm: tracked.bpm, agreement: tracked.agreement },
    };
  }

  const coarse = decimate(a, TUNING_DECIMATION);
  const untuned = scoreFeatures(notes, beats, 60 / bpm);
  let transposition = 0;
  let best = Infinity;
  for (let shift = -5; shift <= 6; shift++) {
    const { cost } = warp(decimate(transpose(untuned, shift), TUNING_DECIMATION), coarse, 20 / TUNING_DECIMATION);
    if (cost < best) [best, transposition] = [cost, shift];
  }

  // The printed tempo is approximate. Measure it with a first pass, then match again at the real one,
  // where the path hardly needs to leave the diagonal and passages without clear onsets stay on course.
  let path = warp(transpose(untuned, transposition), a).path;
  if (path.length) {
    const slopes = path.flatMap(([i, j], k) => {
      const later = path[k + SLOPE_FRAMES];
      return later ? [(later[1] - j) / (later[0] - i)] : [];
    });
    if (slopes.length) bpm /= percentile(slopes, 50);
  }
  const s = transpose(scoreFeatures(notes, beats, 60 / bpm), transposition);
  path = warp(s, a).path;
  const framesPerBeat = (60 / bpm) * (ALIGN_SR / HOP);

  // Around a cut the path can squeeze music into the gap at an impossible tempo: not a match.
  const reach = Math.round(2 * framesPerBeat);
  path = path.filter((_, k) => {
    const [i0, j0] = path[Math.max(0, k - reach)];
    const [i1, j1] = path[Math.min(path.length - 1, k + reach)];
    const slope = (j1 - j0) / (i1 - i0);
    return slope < MAX_TEMPO_RATIO && slope > 1 / MAX_TEMPO_RATIO;
  });

  // Split where either side skipped, then place beats by local straight-line fits.
  const stretches: [number, number][][] = [];
  path.forEach((p, k) => {
    const prev = path[k - 1];
    if (!prev || p[0] - prev[0] > 2 || p[1] - prev[1] > 2) stretches.push([]);
    stretches.at(-1)!.push(p);
  });

  const result: Alignment = { beats: new Array(beats).fill(null), confidence: new Array(beats).fill(0), segments: [], transposition };
  for (const stretch of stretches) {
    const from = Math.max(0, Math.ceil(stretch[0][0] / framesPerBeat - 0.25));
    const to = Math.min(beats, Math.floor(stretch.at(-1)![0] / framesPerBeat + 0.25) + 1);
    if (to - from < MIN_SEGMENT_BEATS) continue;
    // Only frames where the score has an onset say when things happen; silence and held notes match anywhere.
    const anchors = stretch.filter(([i]) => s.onsets[i * 3] + s.onsets[i * 3 + 1] + s.onsets[i * 3 + 2] >= 0.5);
    if (anchors.length < MIN_SEGMENT_BEATS) continue;
    const xs = anchors.map(([i]) => i / framesPerBeat);
    const ys = anchors.map(([, j]) => (j * HOP) / ALIGN_SR);
    const rough: number[] = [];
    for (let b = from; b < to; b++) {
      // A window 16 beats wide, wider where anchors are scarce and one-sided at the edges.
      const centre = Math.min(Math.max(b, xs[0] + 8), xs.at(-1)! - 8);
      let inside: number[] = [];
      for (let reach = 8; inside.length < 12; reach *= 1.5) {
        inside = xs.flatMap((x, k) => (Math.abs(x - centre) <= reach ? [k] : []));
        if (inside.length === xs.length) break;
      }
      rough.push(robustLine(inside.map((k) => xs[k]), inside.map((k) => ys[k]))(b));
    }
    const { times, confidence } = refine(rough, from, notes, onset);
    times.forEach((t, k) => {
      result.beats[from + k] = t;
      result.confidence[from + k] = confidence[k];
    });
    result.segments.push({ fromBeat: from, toBeat: to, fromTime: times[0], toTime: times.at(-1)! });
  }

  return result;
}

/** Time of any score position, or null if the recording does not contain it. */
export function timeAt(alignment: Alignment, beat: number): number | null {
  const { beats } = alignment;
  const i = Math.min(beats.length - 1, Math.max(0, Math.floor(beat + 1e-6)));
  const here = beats[i];
  if (here === null) return null;
  const next = beats[i + 1] ?? null;
  const previous = beats[i - 1] ?? null;
  const period = next !== null ? next - here : previous !== null ? here - previous : null;
  return period === null ? null : here + (beat - i) * period;
}

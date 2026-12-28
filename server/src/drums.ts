import { readFileSync } from 'node:fs';
import { fft, movingAverage, percentile } from './dsp';
import { addCounts, expectedCounts, LOWEST_CERTAINTY, type Calibration, type NoteCounts } from './accuracy';
import type { Note } from './parts';

/** Drum kit pieces written to the sheet, with their General MIDI percussion keys. */
export const DRUM_PIECES = [
  { id: 'kick', pitch: 36 },
  { id: 'snare', pitch: 38 },
  { id: 'hihat', pitch: 42 },
  { id: 'hihat_open', pitch: 46 },
  { id: 'tom_high', pitch: 50 },
  { id: 'tom_mid', pitch: 47 },
  { id: 'tom_floor', pitch: 43 },
  { id: 'ride', pitch: 51 },
  { id: 'crash', pitch: 49 },
  { id: 'splash', pitch: 55 },
] as const;
export type DrumPieceId = (typeof DRUM_PIECES)[number]['id'];

export const TOM_IDS = ['tom_high', 'tom_mid', 'tom_floor'] as const;
export type TomId = (typeof TOM_IDS)[number];
export const CYMBAL_IDS = ['hihat', 'ride', 'crash'] as const;
export type CymbalId = (typeof CYMBAL_IDS)[number];

/** What the user says the drummer plays. Empty lists mean "not known": detect freely. */
export interface DrumKit {
  toms: TomId[];
  cymbals: CymbalId[];
}

export const UNKNOWN_KIT: DrumKit = { toms: [], cymbals: [] };

/** Classes the hit classifier predicts; toms are one class and are split by pitch within the song. */
export const MODEL_CLASSES = ['kick', 'snare', 'hihat', 'tom', 'ride', 'crash'] as const;
export type ModelClass = (typeof MODEL_CLASSES)[number];

export const DRUM_SR = 22050;
const N_FFT = 2048;
const HOP = 256;
const FPS = DRUM_SR / HOP;
const HZ_PER_BIN = DRUM_SR / N_FFT;
const BANDS = 40;
const BAND_EDGES = Array.from({ length: BANDS + 1 }, (_, i) => 30 * (10500 / 30) ** (i / BANDS));
const ATTACK_FRAMES = 4; // ~46 ms
const DECAY_START = 8; // ~93 ms
const DECAY_END = 22; // ~255 ms
const DECAY_WEIGHT = 0.6;
/**
 * Onsets quieter than this next to the song's loud hits (-50 dB) are other instruments leaking into the stem: where the
 * drums rest, that is all there is to hear. In the songs copied from a bandscore 99.5% of the real hits are above -41 dB.
 */
const QUIETEST_HIT = 0.003;

interface Spectrogram {
  /** frames × BANDS log-spaced band magnitudes */
  bands: Float32Array[];
  /** frames × FFT bins below 400 Hz, for tom pitch */
  low: Float32Array[];
}

function spectrogram(audio: Float32Array): Spectrogram {
  const frames = audio.length < N_FFT ? 0 : Math.floor((audio.length - N_FFT) / HOP) + 1;
  const window = new Float64Array(N_FFT).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT));
  const binOf = (hz: number) => Math.min(N_FFT / 2, Math.max(1, Math.round(hz / HZ_PER_BIN)));
  const ranges = Array.from({ length: BANDS }, (_, b) => [binOf(BAND_EDGES[b]), Math.max(binOf(BAND_EDGES[b]), binOf(BAND_EDGES[b + 1]) - 1)]);
  const lowBins = Math.round(400 / HZ_PER_BIN);
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  const bands: Float32Array[] = [];
  const low: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N_FFT; i++) {
      re[i] = audio[f * HOP + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    const b = new Float32Array(BANDS);
    ranges.forEach(([lo, hi], i) => {
      let s = 0;
      for (let k = lo; k <= hi; k++) s += re[k] * re[k] + im[k] * im[k];
      b[i] = Math.sqrt(s);
    });
    bands.push(b);
    const l = new Float32Array(lowBins);
    for (let k = 0; k < lowBins; k++) l[k] = Math.hypot(re[k], im[k]);
    low.push(l);
  }
  return { bands, low };
}

/** Frames where any drum starts: peaks of log spectral flux above an adaptive threshold. */
function detectOnsets(bands: Float32Array[]): number[] {
  const flux = new Float32Array(bands.length);
  for (let t = 1; t < bands.length; t++) {
    let s = 0;
    for (let b = 0; b < BANDS; b++) s += Math.max(0, Math.log1p(100 * bands[t][b]) - Math.log1p(100 * bands[t - 1][b]));
    flux[t] = s;
  }
  const local = movingAverage(flux, Math.round(0.15 * FPS));
  const floor = 0.08 * percentile(flux, 99);
  const minGap = Math.round(0.045 * FPS);
  const onsets: number[] = [];
  for (let t = 2; t < flux.length - 2; t++) {
    const v = flux[t];
    if (v < floor || v < 1.5 * local[t] || v < flux[t - 1] || v < flux[t - 2] || v <= flux[t + 1] || v < flux[t + 2]) continue;
    const last = onsets[onsets.length - 1];
    if (last !== undefined && t - last < minGap) {
      if (v > flux[last]) onsets[onsets.length - 1] = t;
      continue;
    }
    onsets.push(t);
  }
  return onsets;
}

/** New energy per band in the attack, and how it rings on (decay window stops at the next hit). */
function onsetFeature(bands: Float32Array[], t: number, nextOnset: number): Float32Array {
  const before = bands[Math.max(0, t - 2)];
  const v = new Float32Array(2 * BANDS);
  for (let f = t; f < Math.min(bands.length, t + ATTACK_FRAMES); f++) {
    for (let b = 0; b < BANDS; b++) v[b] += Math.max(0, bands[f][b] - before[b]) / ATTACK_FRAMES;
  }
  const decayEnd = Math.min(bands.length, t + DECAY_END, nextOnset);
  const decayStart = Math.min(t + DECAY_START, decayEnd);
  for (let f = decayStart; f < decayEnd; f++) {
    for (let b = 0; b < BANDS; b++) v[BANDS + b] += (DECAY_WEIGHT * Math.max(0, bands[f][b] - before[b])) / (decayEnd - decayStart);
  }
  return v;
}

function norm(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}

/** Strongest newly-arrived partial between 60 and 400 Hz at onset t (tom pitch). */
function lowPitchAt(low: Float32Array[], t: number): number {
  const before = low[Math.max(0, t - 2)];
  let best = Math.round(60 / HZ_PER_BIN);
  let bestV = -1;
  for (let k = best; k < before.length; k++) {
    let v = 0;
    for (let f = t; f < Math.min(low.length, t + 3); f++) v = Math.max(v, low[f][k] - before[k]);
    if (v > bestV) [best, bestV] = [k, v];
  }
  return best * HZ_PER_BIN;
}

export interface OnsetExample {
  time: number;
  /** Classifier input: log band shape, log band level relative to the song, overall loudness. */
  x: Float32Array;
  /** Loudness relative to the song's loud hits (≈0..1+). */
  level: number;
  lowPitch: number;
}

/** One classifier example per detected onset. */
export function onsetExamples(audio: Float32Array): OnsetExample[] {
  const spec = spectrogram(audio);
  const onsets = detectOnsets(spec.bands);
  const t0 = N_FFT / 2 / DRUM_SR;
  const raw = onsets.map((t, i) => onsetFeature(spec.bands, t, onsets[i + 1] ?? spec.bands.length));
  const loud = raw.map(norm);
  const ref = percentile(loud, 95) || 1;
  // Per-band level relative to the song, so a quiet hi-hat on top of a loud kick still shows up.
  const bandRef = new Float32Array(2 * BANDS);
  for (let k = 0; k < bandRef.length; k++) bandRef[k] = percentile(raw.map((r) => r[k]), 90) || 1e-6;
  const examples = onsets.map((t, i) => {
    const n = loud[i] || 1;
    const d = raw[i].length;
    const x = new Float32Array(2 * d + 1);
    for (let k = 0; k < d; k++) {
      x[k] = Math.log1p(50 * (raw[i][k] / n));
      x[d + k] = Math.log(raw[i][k] / bandRef[k] + 1e-3);
    }
    x[2 * d] = Math.log(loud[i] / ref + 1e-4);
    return { time: t0 + t / FPS, x, level: loud[i] / ref, lowPitch: lowPitchAt(spec.low, t) };
  });
  return examples.filter((e) => e.level >= QUIETEST_HIT);
}

export interface DrumModel {
  classes: ModelClass[];
  mean: number[];
  std: number[];
  /** Dense layers: kernel[input][output], ReLU between layers, sigmoid at the end. */
  layers: { kernel: number[][]; bias: number[] }[];
  thresholds: Record<ModelClass, number>;
  /** Says of a hi-hat whether it is open. */
  openHat?: Pick<DrumModel, 'mean' | 'std' | 'layers'> & { threshold: number };
  calibration?: Record<ModelClass, Calibration>;
}

/** Probability per MODEL_CLASSES entry that the onset contains that class. */
export function predictDrumClasses(x: Float32Array, model: Pick<DrumModel, 'mean' | 'std' | 'layers'>): number[] {
  let h = Array.from(x, (v, i) => (v - model.mean[i]) / model.std[i]);
  model.layers.forEach((layer, li) => {
    const out = layer.bias.slice();
    for (let i = 0; i < h.length; i++) {
      const hi = h[i];
      if (hi === 0) continue;
      const row = layer.kernel[i];
      for (let o = 0; o < out.length; o++) out[o] += hi * row[o];
    }
    h = li < model.layers.length - 1 ? out.map((v) => Math.max(0, v)) : out.map((v) => 1 / (1 + Math.exp(-v)));
  });
  return h;
}

/** 1-D k-means on log pitch; returns cluster centres (Hz, ascending) after merging centres closer than `minRatio`. */
function pitchClusters(pitches: number[], k: number, minRatio: number): number[] {
  const logs = pitches.map((p) => Math.log(p)).sort((x, y) => x - y);
  let centres = Array.from({ length: k }, (_, i) => logs[Math.min(logs.length - 1, Math.floor(((i + 0.5) / k) * logs.length))]);
  for (let it = 0; it < 30; it++) {
    const sums = centres.map(() => ({ s: 0, n: 0 }));
    for (const x of logs) {
      let best = 0;
      for (let c = 1; c < centres.length; c++) if (Math.abs(x - centres[c]) < Math.abs(x - centres[best])) best = c;
      sums[best].s += x;
      sums[best].n++;
    }
    centres = sums.filter((v) => v.n > 0).map((v) => v.s / v.n);
  }
  const merged: number[] = [];
  for (const c of centres.sort((x, y) => x - y)) {
    if (merged.length && c - merged[merged.length - 1] < Math.log(minRatio)) merged[merged.length - 1] = (merged[merged.length - 1] + c) / 2;
    else merged.push(c);
  }
  return merged.map(Math.exp);
}

/**
 * Split tom hits into drums by pitch. With a known kit, pitches are clustered into as many groups as there are toms
 * (groups closer than ~a tone count as one drum). Without it, the sorted pitches are cut at gaps wider than ~a minor third.
 */
export function labelToms(pitches: number[], kitToms: TomId[] = []): DrumPieceId[] {
  if (pitches.length === 0) return [];
  // Low to high pitch.
  const kit = (['tom_floor', 'tom_mid', 'tom_high'] as const).filter((t) => kitToms.includes(t));
  if (kit.length === 0) {
    const sorted = [...new Set(pitches.map((p) => Math.round(p)))].sort((a, b) => a - b);
    const cuts = sorted
      .slice(1)
      .map((p, i) => ({ at: p, ratio: p / sorted[i] }))
      .filter((g) => g.ratio > 1.15)
      .sort((a, b) => b.ratio - a.ratio)
      .slice(0, 2)
      .map((g) => g.at);
    const names: DrumPieceId[][] = [['tom_mid'], ['tom_floor', 'tom_high'], ['tom_floor', 'tom_mid', 'tom_high']];
    return pitches.map((p) => names[cuts.length][cuts.filter((c) => Math.round(p) >= c).length]);
  }
  const centres = pitchClusters(pitches, kit.length, 1.12);
  const nearest = (p: number) => centres.reduce((best, c, i) => (Math.abs(Math.log(p / c)) < Math.abs(Math.log(p / centres[best])) ? i : best), 0);
  if (centres.length === 1) {
    // Every tom hit sounds alike: pick the kit's drum nearest in register (floor toms ring below ~110 Hz).
    const tom = centres[0] < 110 ? kit[0] : kit[kit.length - 1];
    return pitches.map(() => tom);
  }
  // Fewer clusters than toms: spread them over the kit from low to high.
  return pitches.map((p) => kit[Math.round((nearest(p) * (kit.length - 1)) / (centres.length - 1))]);
}

export interface DrumHit {
  piece: DrumPieceId;
  time: number;
  level: number;
}

let bundledModel: DrumModel | undefined;
function loadModel(): DrumModel {
  // Trained by scripts/drum-train.ts on real acoustic drum loops.
  bundledModel ??= JSON.parse(readFileSync(new URL('./drum-model.json', import.meta.url), 'utf8'));
  return bundledModel!;
}

/**
 * Transcribe an isolated drum stem: find every onset, then let a small classifier (trained on real acoustic drum
 * recordings) say which pieces sound in it, so simultaneous hits such as kick + hi-hat come out separately.
 */
export function detectDrumHits(audio: Float32Array, kit: DrumKit = UNKNOWN_KIT, model: DrumModel = loadModel()): DrumHit[] {
  const onsets = onsetExamples(audio);
  return markOpenHats(decodeDrumHits(onsets, onsets.map((o) => predictDrumClasses(o.x, model)), model.thresholds, kit), onsets, model);
}

/**
 * Turn per-onset class probabilities into drum hits, each class against its own threshold. (Rules tried on top —
 * dropping toms that coincide with a snare, or choosing hi-hat vs ride per passage — lowered F1 on the real loops.)
 */
export function decodeDrumHits(
  onsets: OnsetExample[],
  probs: number[][],
  thresholds: Record<ModelClass, number>,
  kit: DrumKit = UNKNOWN_KIT,
): DrumHit[] {
  const hits: DrumHit[] = [];
  const toms: OnsetExample[] = [];
  // With a known set of cymbals, a hi-hat/ride detection becomes whichever timekeeping cymbal the drummer has.
  const cymbalKnown = kit.cymbals.length > 0;
  const timekeeper: CymbalId | null = !cymbalKnown ? null : kit.cymbals.includes('hihat') && !kit.cymbals.includes('ride') ? 'hihat' : kit.cymbals.includes('ride') && !kit.cymbals.includes('hihat') ? 'ride' : null;
  onsets.forEach((onset, i) => {
    const pieces = new Set<DrumPieceId>();
    MODEL_CLASSES.forEach((c, ci) => {
      if (probs[i][ci] < thresholds[c]) return;
      if (c === 'tom') {
        toms.push(onset);
        return;
      }
      if (!cymbalKnown || c === 'kick' || c === 'snare') return void pieces.add(c);
      if (c === 'crash') return void (kit.cymbals.includes('crash') && pieces.add(c));
      if (timekeeper) pieces.add(timekeeper);
      else if (kit.cymbals.includes(c)) pieces.add(c);
    });
    for (const piece of pieces) hits.push({ piece, time: onset.time, level: onset.level });
  });
  labelToms(toms.map((t) => t.lowPitch), kit.toms).forEach((piece, i) => hits.push({ piece, time: toms[i].time, level: toms[i].level }));
  return hits.sort((a, b) => a.time - b.time);
}

const RING_FFT = 512;
/** A cymbal struck alone has nearly all its sound above this. */
const CYMBAL_HZ = 3000;
const CYMBAL_SHARE = 0.85;
const CYMBAL_LEVEL = 0.05;
/** A splash struck into silence falls by 20 dB sooner than a crash; amid other hits this cannot be measured. */
const SPLASH_RING_SEC = 0.7;
const SILENCE_BEFORE_SEC = 1;
const FLUTTER = 0.25;

/** How much of the sound at an onset is high, and how long that part takes to fall by 20 dB. */
function ring(audio: Float32Array, time: number): { share: number; seconds: number } {
  const hop = RING_FFT / 2;
  const re = new Float64Array(RING_FFT);
  const im = new Float64Array(RING_FFT);
  const from = Math.max(0, Math.round((time * DRUM_SR - hop) / hop));
  const levels = (frame: number) => {
    for (let i = 0; i < RING_FFT; i++) {
      re[i] = (audio[frame * hop + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / RING_FFT));
      im[i] = 0;
    }
    fft(re, im);
    let [high, low] = [0, 0];
    for (let k = 1; k < hop; k++) {
      const energy = re[k] ** 2 + im[k] ** 2;
      if ((k * DRUM_SR) / RING_FFT > CYMBAL_HZ) high += energy;
      else low += energy;
    }
    return { high: Math.sqrt(high), low: Math.sqrt(low) };
  };
  const attack = Array.from({ length: 8 }, (_, i) => ({ frame: from + i, ...levels(from + i) }));
  const peak = attack.reduce((p, l) => (l.high > p.high ? l : p));
  let frame = peak.frame;
  while (frame * hop < audio.length && levels(frame).high > 0.1 * peak.high) frame++;
  return { share: peak.high / (peak.high + peak.low || 1), seconds: ((frame - peak.frame) * hop) / DRUM_SR };
}

/**
 * Cymbals the classifier has no name for. It learned them on top of a kick, in the loud parts of songs; struck alone in
 * a soft intro they fit none of its classes. In the songs with a known score every such sound was a cymbal.
 */
function loneCymbals(audio: Float32Array, onsets: OnsetExample[], probs: number[][], { thresholds }: DrumModel, kit: DrumKit): (DrumHit & { ringsFor: number })[] {
  if (kit.cymbals.length > 0 && !kit.cymbals.includes('crash')) return [];
  return onsets.flatMap((o, i) => {
    if (o.level < CYMBAL_LEVEL || MODEL_CLASSES.some((c, ci) => probs[i][ci] >= thresholds[c])) return [];
    const { share, seconds } = ring(audio, o.time);
    const alone = !onsets.some((p) => p.level >= CYMBAL_LEVEL && p.time < o.time && p.time > o.time - SILENCE_BEFORE_SEC);
    const piece: DrumPieceId = alone && seconds < SPLASH_RING_SEC ? 'splash' : 'crash';
    return share >= CYMBAL_SHARE ? [{ piece, time: o.time, level: o.level, ringsFor: seconds }] : [];
  });
}

/** A cymbal that rings alone flutters: much softer hits found in its sound are not hits. */
function withLoneCymbals(hits: DrumHit[], cymbals: (DrumHit & { ringsFor: number })[]): DrumHit[] {
  const flutter = (h: DrumHit) => cymbals.some((c) => h.time > c.time && h.time < c.time + Math.min(1, c.ringsFor) && h.level < FLUTTER * c.level);
  return [...hits.filter((h) => !flutter(h)), ...cymbals.map(({ piece, time, level }) => ({ piece, time, level }))].sort((a, b) => a.time - b.time);
}

function markOpenHats(hits: DrumHit[], onsets: OnsetExample[], { openHat }: DrumModel): DrumHit[] {
  if (!openHat) return hits;
  const hats = new Set(hits.filter((h) => h.piece === 'hihat').map((h) => h.time));
  const heard = onsets.filter((o) => hats.has(o.time));
  const open = new Set(heard.filter((o) => predictDrumClasses(o.x, openHat)[0] >= openHat.threshold).map((o) => o.time));
  return hits.map((h) => (h.piece === 'hihat' && open.has(h.time) ? { ...h, piece: 'hihat_open' } : h));
}

export function transcribeDrums(audio: Float32Array, kit: DrumKit = UNKNOWN_KIT): { notes: Note[]; expected?: NoteCounts } {
  const model = loadModel();
  const onsets = onsetExamples(audio);
  const probs = onsets.map((o) => predictDrumClasses(o.x, model));
  const hits = withLoneCymbals(markOpenHats(decodeDrumHits(onsets, probs, model.thresholds, kit), onsets, model), loneCymbals(audio, onsets, probs, model, kit));
  const notes = hits.map((h) => ({
    pitch: DRUM_PIECES.find((p) => p.id === h.piece)!.pitch,
    start: h.time,
    duration: 0.1,
    velocity: Math.max(0.2, Math.min(1, h.level)),
  }));
  const { calibration, thresholds } = model;
  if (!calibration) return { notes };
  const expected = MODEL_CLASSES.map((c, ci) => expectedCounts(probs.map((p) => p[ci]).filter((p) => p >= LOWEST_CERTAINTY), thresholds[c], calibration[c]));
  return { notes, expected: expected.reduce(addCounts) };
}

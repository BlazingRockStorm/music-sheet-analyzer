import * as tf from '@tensorflow/tfjs-node';
import type { Calibration } from './accuracy';
import { fft } from './dsp';
import type { Note } from './parts';

/**
 * Second stage of pitched transcription, trained on songs with a known score (scripts/note-train.ts).
 *
 * Basic Pitch hears notes in general; this small network decides, per instrument, which of its hints are notes that
 * are really played, and when. It looks at one pitch at a time with everything expressed relative to that pitch, so
 * what it learns from the notes of one song applies to all others.
 */
export interface NoteModel {
  mean: number[];
  std: number[];
  layers: { kernel: number[][]; bias: number[] }[];
  onsetThreshold: number;
  holdThreshold: number;
  calibration?: Calibration;
}

/** Basic Pitch output: per frame 88 note then 88 onset activations, from A0 (MIDI 21). */
export interface Activations {
  frames: number;
  data: Float32Array;
}

const SR = 22050;
const HOP = 256;
const LOWEST = 21;
const KEYS = 88;
/** Basic Pitch analyses windows of 172 frames that overlap by a little less than whole frames. */
const WINDOW_SLIP = (HOP / SR) * (172 - 43844 / HOP) + 0.0018;
export const frameTime = (frame: number) => (frame * HOP) / SR - WINDOW_SLIP * Math.floor(frame / 172);

const ONSET_AT = [-4, -2, -1, 0, 1, 2, 3, 4, 6, 8, 10];
const NOTE_AT = [-8, -4, -1, 1, 3, 6, 10, 16];
const NEIGHBOURS = [-24, -19, -12, -7, -5, -2, -1, 1, 2, 5, 7, 12, 19, 24];
const HARMONICS = [-12, -1, 0, 1, 12, 19, 24, 28];
const SPECTRUM_AT = [-6, -2, 2, 6, 12];
const FLUX_AT = [-4, -3, -2, -1, 0, 1, 2, 3, 4, 6, 8];
export const FEATURES = ONSET_AT.length + NOTE_AT.length + 2 * NEIGHBOURS.length + HARMONICS.length * SPECTRUM_AT.length + 2 * FLUX_AT.length + 2;

const SPECTRUM_KEYS = KEYS + 30;

/** Level per frame and semitone (long window, for pitch) and its rise per frame (short window, for timing). */
function spectra(audio: Float32Array, frames: number) {
  const level = new Float32Array(frames * SPECTRUM_KEYS);
  const flux = [new Float32Array(frames), new Float32Array(frames)];
  const long = 4096;
  const short = 512;
  const window = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const [wl, ws] = [window(long), window(short)];
  const bins = Array.from({ length: SPECTRUM_KEYS }, (_, k) => (440 * 2 ** ((k + LOWEST - 69) / 12) * long) / SR);
  const re = new Float64Array(long);
  const im = new Float64Array(long);
  const rs = new Float64Array(short);
  const is = new Float64Array(short);
  let last = new Float64Array(short / 2);
  let sum = 0;
  for (let f = 0; f < frames; f++) {
    const centre = Math.round(frameTime(f) * SR);
    for (let i = 0; i < long; i++) [re[i], im[i]] = [(audio[centre - long / 2 + i] ?? 0) * wl[i], 0];
    fft(re, im);
    for (let k = 0; k < SPECTRUM_KEYS; k++) {
      const from = Math.max(1, Math.floor(bins[k] * 0.98));
      const to = Math.min(long / 2 - 1, Math.max(from, Math.ceil(bins[k] * 1.02)));
      let m = 0;
      for (let b = from; b <= to; b++) m = Math.max(m, Math.hypot(re[b], im[b]));
      sum += level[f * SPECTRUM_KEYS + k] = Math.log(m + 1e-2);
    }
    for (let i = 0; i < short; i++) [rs[i], is[i]] = [(audio[centre - short / 2 + i] ?? 0) * ws[i], 0];
    fft(rs, is);
    const now = new Float64Array(short / 2);
    for (let b = 1; b < short / 2; b++) {
      now[b] = Math.log(Math.hypot(rs[b], is[b]) + 1e-2);
      flux[b < 24 ? 0 : 1][f] += Math.max(0, now[b] - last[b]) / (b < 24 ? 24 : short / 2 - 24);
    }
    last = now;
  }
  const mean = sum / level.length;
  for (let i = 0; i < level.length; i++) level[i] -= mean;
  return { level, flux };
}

export interface NoteInputs {
  frames: number;
  activations: Float32Array;
  level: Float32Array;
  flux: Float32Array[];
}

export const noteInputs = (audio: Float32Array, { frames, data }: Activations): NoteInputs => ({ frames, activations: data, ...spectra(audio, frames) });

/** Features of one frame and MIDI pitch, written into `out` at `at`. */
export function noteFeatures({ frames, activations, level, flux }: NoteInputs, frame: number, pitch: number, out: Float32Array, at: number): void {
  const key = pitch - LOWEST;
  const note = (f: number, k: number) => (f < 0 || f >= frames || k < 0 || k >= KEYS ? 0 : activations[f * 2 * KEYS + k]);
  const onset = (f: number, k: number) => (f < 0 || f >= frames || k < 0 || k >= KEYS ? 0 : activations[f * 2 * KEYS + KEYS + k]);
  const spectrum = (f: number, k: number) => level[Math.min(frames - 1, Math.max(0, f)) * SPECTRUM_KEYS + Math.min(SPECTRUM_KEYS - 1, Math.max(0, k))];
  for (const d of ONSET_AT) out[at++] = onset(frame + d, key);
  for (const d of NOTE_AT) out[at++] = note(frame + d, key);
  for (const n of NEIGHBOURS) {
    out[at++] = Math.max(onset(frame, key + n), onset(frame + 3, key + n), onset(frame + 6, key + n));
    out[at++] = note(frame + 6, key + n);
  }
  for (const d of SPECTRUM_AT) for (const h of HARMONICS) out[at++] = spectrum(frame + d, key + h);
  for (const band of flux) for (const d of FLUX_AT) out[at++] = band[frame + d] ?? 0;
  let loudest = 0;
  let strongest = 0;
  for (let k = 0; k < KEYS; k++) {
    loudest = Math.max(loudest, note(frame + 6, k));
    strongest = Math.max(strongest, onset(frame + 3, k));
  }
  out[at++] = loudest;
  out[at++] = strongest;
}

/** What each instrument can play, and how many notes at once. */
export const NOTE_RANGES = {
  vocals: { minPitch: 45, maxPitch: 84, polyphony: 1 },
  lead_guitar: { minPitch: 38, maxPitch: 91, polyphony: 3 },
  rhythm_guitar: { minPitch: 38, maxPitch: 83, polyphony: 6 },
  bass: { minPitch: 24, maxPitch: 60, polyphony: 1 },
} satisfies Record<string, NoteRange>;
export type TrainedPart = keyof typeof NOTE_RANGES;

export interface NoteRange {
  minPitch: number;
  maxPitch: number;
  polyphony: number;
}

/** Probability per frame and pitch of a note starting there, and of one sounding. */
export function notePosteriors(inputs: NoteInputs, model: NoteModel, { minPitch, maxPitch }: NoteRange) {
  const pitches = maxPitch - minPitch + 1;
  const onsets = new Float32Array(inputs.frames * pitches);
  const holds = new Float32Array(inputs.frames * pitches);
  const BLOCK = 512;
  const x = new Float32Array(BLOCK * pitches * FEATURES);
  for (let from = 0; from < inputs.frames; from += BLOCK) {
    const count = Math.min(BLOCK, inputs.frames - from);
    for (let f = 0; f < count; f++)
      for (let p = 0; p < pitches; p++) {
        const at = (f * pitches + p) * FEATURES;
        noteFeatures(inputs, from + f, minPitch + p, x, at);
        for (let i = 0; i < FEATURES; i++) x[at + i] = (x[at + i] - model.mean[i]) / model.std[i];
      }
    const y = tf.tidy(() => {
      let h: tf.Tensor2D = tf.tensor2d(x.subarray(0, count * pitches * FEATURES), [count * pitches, FEATURES]);
      model.layers.forEach((l, i) => {
        h = h.matMul(tf.tensor2d(l.kernel)).add(tf.tensor1d(l.bias)) as tf.Tensor2D;
        h = i < model.layers.length - 1 ? h.relu() : h.sigmoid();
      });
      return h.dataSync() as Float32Array;
    });
    for (let i = 0; i < count * pitches; i++) {
      onsets[from * pitches + i] = y[2 * i];
      holds[from * pitches + i] = y[2 * i + 1];
    }
  }
  return { onsets, holds };
}

/** Frames within which notes count as one chord, and in which one pitch cannot start twice. */
const TOGETHER = 4;
const REPEAT_GAP = 6;
const MAX_NOTE_FRAMES = 6 * 86;

export function decodeNotes(
  { onsets, holds }: ReturnType<typeof notePosteriors>,
  { minPitch, maxPitch, polyphony }: NoteRange,
  { onsetThreshold, holdThreshold }: Pick<NoteModel, 'onsetThreshold' | 'holdThreshold'>,
): Note[] {
  const pitches = maxPitch - minPitch + 1;
  const frames = onsets.length / pitches;
  const starts: { frame: number; p: number; v: number }[] = [];
  for (let p = 0; p < pitches; p++)
    for (let f = 0; f < frames; f++) {
      const v = onsets[f * pitches + p];
      if (v < onsetThreshold) continue;
      let peak = true;
      for (let d = 1; peak && d <= REPEAT_GAP; d++) peak = v > (onsets[(f - d) * pitches + p] ?? 0) && v >= (onsets[(f + d) * pitches + p] ?? 0);
      if (peak) starts.push({ frame: f, p, v });
    }
  // Loudest first: later ones only join while the chord has room.
  const kept: typeof starts = [];
  const byFrame = new Map<number, typeof starts>();
  for (const s of starts.sort((a, b) => b.v - a.v)) {
    let near = 0;
    for (let f = s.frame - TOGETHER; f <= s.frame + TOGETHER; f++) near += byFrame.get(f)?.length ?? 0;
    if (near >= polyphony) continue;
    byFrame.set(s.frame, [...(byFrame.get(s.frame) ?? []), s]);
    kept.push(s);
  }
  kept.sort((a, b) => a.frame - b.frame || a.p - b.p);
  return kept.map((s, i) => {
    const next = kept.find((n, j) => j > i && n.frame > s.frame + TOGETHER && (polyphony === 1 || n.p === s.p));
    const limit = Math.min(frames, s.frame + MAX_NOTE_FRAMES, next?.frame ?? Infinity);
    let end = s.frame + 3;
    // One weak frame does not end a note, three do.
    while (end < limit && [0, 1, 2].some((d) => (holds[(end + d) * pitches + s.p] ?? 0) >= holdThreshold)) end++;
    const start = frameTime(s.frame);
    return { pitch: s.p + minPitch, start, duration: Math.max(0.05, frameTime(end) - start), velocity: Math.min(1, s.v) };
  });
}

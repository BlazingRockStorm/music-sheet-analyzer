import './tfshim';
import * as tf from '@tensorflow/tfjs-node';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { addPitchBendsToNoteEvents, BasicPitch, noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';
import type { Note, PartDef } from './parts';

let basicPitch: BasicPitch | undefined;

function getBasicPitch(): BasicPitch {
  if (!basicPitch) {
    // The bundled model is loaded from disk; tf.loadGraphModel only understands URLs.
    const require = createRequire(import.meta.url);
    const modelJsonPath = require.resolve('@spotify/basic-pitch/model/model.json');
    const dir = modelJsonPath.replace(/model\.json$/, '');
    const modelJson = JSON.parse(readFileSync(modelJsonPath, 'utf8'));
    const weights = readFileSync(dir + modelJson.weightsManifest[0].paths[0]);
    const model = tf.loadGraphModel(
      tf.io.fromMemory({
        modelTopology: modelJson.modelTopology,
        weightSpecs: modelJson.weightsManifest[0].weights,
        weightData: weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength),
      }),
    );
    basicPitch = new BasicPitch(model);
  }
  return basicPitch;
}

/** Intervals (semitones) of strong overtones above a fundamental: octave+fifth, 2 octaves, +major third, +fifth, 3 octaves. */
const OVERTONE_INTERVALS = new Set([19, 24, 28, 31, 36]);

/**
 * Remove notes that are really overtones: they start together with a louder note exactly an overtone interval below.
 * (Plain octaves are kept: power chords and octave doublings play them on purpose.)
 */
export function removeOvertones(notes: Note[]): Note[] {
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  return sorted.filter((n, i) => {
    for (let j = i - 1; j >= 0 && n.start - sorted[j].start < 0.03; j--) if (isOvertoneOf(n, sorted[j])) return false;
    for (let j = i + 1; j < sorted.length && sorted[j].start - n.start < 0.03; j++) if (isOvertoneOf(n, sorted[j])) return false;
    return true;
  });
}

const isOvertoneOf = (n: Note, base: Note) => OVERTONE_INTERVALS.has(n.pitch - base.pitch) && n.velocity < 0.8 * base.velocity;

/** Model output frames per second (22050 Hz / 256 hop). */
const FRAMES_PER_SEC = 86;
/** Notes are decoded in windows: each owns the notes starting in its core, with context on both sides. */
const WINDOW_CORE = 30 * FRAMES_PER_SEC;
const WINDOW_CONTEXT = 10 * FRAMES_PER_SEC;

type NoteEvents = ReturnType<typeof outputToNotesPoly>;

/**
 * outputToNotesPoly's melodia pass rescans the whole activation matrix per extra note, which is
 * quadratic in song length (minutes for a long song). Decoding overlapping windows keeps it linear.
 */
function decodeNotesWindowed(frames: number[][], onsets: number[][], part: PartDef): NoteEvents {
  const { minFreq = null, maxFreq = null } = part.basicPitch ?? {};
  const events: NoteEvents = [];
  for (let core = 0; core < frames.length; core += WINDOW_CORE) {
    const from = Math.max(0, core - WINDOW_CONTEXT);
    const to = Math.min(frames.length, core + WINDOW_CORE + WINDOW_CONTEXT);
    // outputToNotesPoly mutates its inputs, so hand it copies.
    const f = frames.slice(from, to).map((row) => row.slice());
    const o = onsets.slice(from, to).map((row) => row.slice());
    // Defaults mirror the Python basic-pitch CLI: onset 0.5, frame 0.3, min note ~127 ms (11 frames).
    for (const e of outputToNotesPoly(f, o, 0.5, 0.3, 11, true, maxFreq, minFreq, true)) {
      const startFrame = e.startFrame + from;
      if (startFrame >= core && startFrame < core + WINDOW_CORE) events.push({ ...e, startFrame });
    }
  }
  return events;
}

/** Polyphonic transcription of 22.05 kHz mono audio. */
export async function transcribePitched(audio: Float32Array, part: PartDef, onProgress: (f: number) => void): Promise<Note[]> {
  const bp = getBasicPitch();
  await bp.model; // load weights outside the scope below so they survive it
  const frames: number[][] = [];
  const onsets: number[][] = [];
  const contours: number[][] = [];
  // evaluateModel leaks intermediate tensors; the scope frees them afterwards.
  tf.engine().startScope();
  try {
    await bp.evaluateModel(
      audio,
      (f, o, c) => {
        frames.push(...f);
        onsets.push(...o);
        contours.push(...c);
      },
      (p) => onProgress(0.8 * p),
    );
  } finally {
    tf.engine().endScope();
  }

  const events = decodeNotesWindowed(frames, onsets, part);
  onProgress(1);
  const notes = noteFramesToTime(addPitchBendsToNoteEvents(contours, events)).map((n) => ({
    pitch: n.pitchMidi,
    start: n.startTimeSeconds,
    duration: n.durationSeconds,
    velocity: Math.min(1, n.amplitude),
  }));
  return part.removeOvertones ? removeOvertones(notes) : notes;
}

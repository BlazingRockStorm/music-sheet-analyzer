/**
 * Real drum recordings with ground truth: GarageBand/Logic "Drummer" Apple Loops embed the performance as MIDI.
 * Loads a loop's audio plus its hits (seconds, GM key), recovering the loop tempo by aligning the MIDI to the audio.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import tonejsMidi from '@tonejs/midi';
import { decodeMono } from '../src/audio';
import { bandFlux, detrend } from '../src/dsp';

const { Midi } = tonejsMidi;
const AAC_DELAY = 0.045;
/** DRUMMER_DIR: a copy elsewhere, for Docker, which cannot read /Library. */
export const DRUMMER_DIR = process.env.DRUMMER_DIR ?? '/Library/Audio/Apple Loops/Apple/13 Drummer';

export interface LoopHit {
  key: number;
  time: number;
  velocity: number;
}

export interface DrummerLoop {
  name: string;
  drummer: string;
  audio: Float32Array;
  bpm: number;
  hits: LoopHit[];
  /** How much better the chosen tempo aligns than the runner-up (sanity check). */
  alignmentMargin: number;
}

function midiChunk(file: string): Buffer | null {
  const buf = readFileSync(file);
  let off = 8;
  while (off + 12 <= buf.length) {
    const type = buf.toString('latin1', off, off + 4);
    const size = Number(buf.readBigInt64BE(off + 4));
    if (type === 'midi') return buf.subarray(off + 12, off + 12 + size);
    off += 12 + size;
  }
  return null;
}

export async function loadDrummerLoop(file: string, sampleRate = 22050): Promise<DrummerLoop | null> {
  const chunk = midiChunk(file);
  if (!chunk) return null;
  const midi = new Midi(chunk);
  const ppq = midi.header.ppq;
  const notes = midi.tracks.flatMap((t) => t.notes).map((n) => ({ key: n.midi, ticks: n.ticks, velocity: n.velocity }));
  if (notes.length === 0) return null;
  const audio = await decodeMono(file, sampleRate);
  const seconds = audio.length / sampleRate;
  const bpm = midi.header.tempos[0]?.bpm ?? 120;
  // The performance sits somewhere later in the arrangement; the loop audio starts at the bar the first hit is in
  // (hits may land a few ticks ahead of the barline).
  const bar = ppq * 4;
  const firstTick = Math.min(...notes.map((n) => n.ticks));
  const offset = Math.round(firstTick / bar) * bar > firstTick + ppq / 4 ? Math.floor(firstTick / bar) * bar : Math.round(firstTick / bar) * bar;
  const hits = notes
    // + AAC encoder priming delay: the loop audio starts ~45 ms after its MIDI (measured by alignment).
    .map((n) => ({ key: n.key, time: Math.max(0, ((n.ticks - offset) / ppq) * (60 / bpm)) + AAC_DELAY, velocity: n.velocity }))
    .filter((h) => h.time < seconds);

  // Sanity check: onset energy at the hits vs. at the same hits shifted by half a sixteenth.
  const { fps, t0, flux } = bandFlux(audio, sampleRate, [[0, sampleRate / 2]]);
  const env = detrend(flux[0], 8);
  const energyAt = (shift: number) =>
    hits.reduce((acc, h) => {
      const i = Math.round((h.time + shift - t0) * fps);
      return acc + Math.max(env[i - 1] ?? 0, env[i] ?? 0, env[i + 1] ?? 0);
    }, 0);
  const base = path.basename(file, '.caf');
  return {
    name: base,
    drummer: base.split(' - ')[0],
    audio,
    bpm,
    hits,
    alignmentMargin: energyAt(0) / (energyAt(60 / bpm / 8) || 1e-9),
  };
}

export function listDrummerLoops(): string[] {
  return readdirSync(DRUMMER_DIR)
    .filter((f) => f.endsWith('.caf'))
    .map((f) => path.join(DRUMMER_DIR, f));
}

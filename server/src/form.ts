import { estimateTempo, type Tempo } from './analysis';
import type { Stereo } from './audio';
import { beatPosition, trackBeats } from './beats';
import type { Note } from './parts';
import type { StemId } from './separate';
import { barFeatures, findSections, placeBars, type Parts, type Section } from './structure';

/** Seconds. */
export interface Span {
  start: number;
  end: number;
}

/** Beats that were followed one by one because the band does not keep a steady tempo. `bpm` is their average. */
export interface TrackedBeats {
  bpm: number;
  times: number[];
}

const WINDOW_SEC = 0.1;
/** The band is in once an instrument is this close to its full loudness (dB); a count-in or cheering is further below. */
const ENTRY_DB: Record<StemId, number> = { drums: 12, bass: 15, guitar: 15, piano: 15, other: 15, vocals: 15 };
/** Stems this far below the loudest hold only leakage. */
const ABSENT_DB = 25;
/** The last chord rings on. */
const RING_SEC = 3;

/**
 * Where the music itself begins and ends in a recording that may open and close with an audience: from the first
 * instrument that comes in at its usual loudness and stays, to the last one that leaves.
 */
export function musicSpan(stems: Partial<Record<StemId, Float32Array>>, sr: number): Span {
  const size = Math.round(WINDOW_SEC * sr);
  const levels = Object.entries(stems).map(([id, x]) => {
    const db = Array.from({ length: Math.floor(x.length / size) }, (_, w) => {
      let s = 0;
      for (let i = w * size; i < (w + 1) * size; i++) s += x[i] * x[i];
      return 10 * Math.log10(s / size + 1e-10);
    });
    return { id: id as StemId, db, usual: [...db].sort((a, b) => a - b)[Math.floor(db.length * 0.85)] ?? -100 };
  });
  const duration = Math.max(0, ...Object.values(stems).map((x) => x.length)) / sr;
  const loudest = Math.max(...levels.map((l) => l.usual));
  let start = Infinity;
  let end = 0;
  for (const { id, db, usual } of levels) {
    if (usual < loudest - ABSENT_DB) continue;
    const on = db.map((v) => v > usual - ENTRY_DB[id]);
    // Counts only if it goes on: a shout or a single clap does not.
    const stays = (w: number, dir: 1 | -1) => {
      let n = 0;
      for (let k = 0; k < 15; k++) if (on[w + dir * k]) n++;
      return n >= 9;
    };
    const first = on.findIndex((v, w) => v && stays(w, 1));
    const last = on.findLastIndex((v, w) => v && stays(w, -1));
    if (first >= 0) start = Math.min(start, first * WINDOW_SEC);
    if (last >= 0) end = Math.max(end, (last + 1) * WINDOW_SEC);
  }
  if (start >= end) return { start: 0, end: duration };
  return { start: Math.max(0, start - WINDOW_SEC), end: Math.min(duration, end + RING_SEC) };
}

/** Quieter than this (dBFS) there is no audience, only silence. */
const SILENCE_DB = -55;

/**
 * Takes the audience before and after the music out of every stem, in place, and returns it as a track of its own; the
 * sum of all tracks stays the same. Nothing if the recording has no such part.
 */
export function splitCrowd(stems: Record<StemId, Stereo>, { start, end }: Span, sr: number): Stereo | null {
  const all = Object.values(stems);
  const length = all[0][0].length;
  const crowd: Stereo = [new Float32Array(length), new Float32Array(length)];
  const fade = 0.02 * sr;
  // How much of the sound at sample i belongs to the music.
  const music = (i: number) => Math.max(0, Math.min(1, (i - start * sr) / fade + 1, (end * sr - i) / fade + 1));
  const outside = [...[0, Math.min(length, Math.ceil(start * sr))], ...[Math.max(0, Math.floor(end * sr)), length]];
  let energy = 0;
  let count = 0;
  const each = (visit: (i: number) => void) => {
    for (const [a, b] of [outside.slice(0, 2), outside.slice(2)]) for (let i = a; i < b; i++) visit(i);
  };
  each((i) => {
    for (const ch of [0, 1] as const) {
      for (const stem of all) crowd[ch][i] += stem[ch][i] * (1 - music(i));
      energy += crowd[ch][i] ** 2 / 2;
    }
    count++;
  });
  if (count < sr || 10 * Math.log10(energy / count + 1e-12) < SILENCE_DB) return null;
  each((i) => {
    for (const stem of all) for (const ch of [0, 1] as const) stem[ch][i] *= music(i);
  });
  return crowd;
}

/** Share of the beats that has to lie on an even grid (within a tenth of a beat) for the tempo to count as steady. */
const STEADY_SHARE = 0.7;

function isSteady(beats: number[], bpm: number): boolean {
  const beat = 60 / bpm;
  const off = beats.map((t) => t / beat);
  // Mean position in the beat, as an angle.
  const [x, y] = off.reduce(([x, y], v) => [x + Math.cos(2 * Math.PI * v), y + Math.sin(2 * Math.PI * v)], [0, 0]);
  const phase = Math.atan2(y, x) / (2 * Math.PI);
  return beats.filter((_, i) => Math.abs(off[i] - phase - Math.round(off[i] - phase)) < 0.1).length >= STEADY_SHARE * beats.length;
}

const HI_HATS = [42, 46];

/** Estimates above this may be double the tempo, those below half of it. */
const HALF_TEMPO_BELOW = 120;

/** Kick and snare take turns from beat to beat; at double the real tempo both fall on every other beat instead. */
export function isBackbeat(beats: number[], drums: Note[]): boolean {
  const position = beatPosition(beats);
  const count = (pitch: number) => {
    const n = [0, 0];
    for (const d of drums) {
      const at = position(d.start);
      const beat = Math.round(at);
      if (d.pitch === pitch && beat >= 0 && beat < beats.length && Math.abs(at - beat) < 0.2) n[beat % 2]++;
    }
    return n;
  };
  const [kick, snare] = [count(36), count(38)];
  // The beats may slip by one now and then: compare within the song's larger half only.
  const kickSide = kick[0] >= kick[1] ? 0 : 1;
  return snare[1 - kickSide] > snare[kickSide];
}

/** Late sixteenths it takes to call a song swung, and how many times more of them than of any others between the eighths. */
const SWING_EVIDENCE = 24;
const SWING_MARGIN = 2;

/** Whether the drummer plays the second sixteenth of each eighth late, at two thirds of it instead of halfway. */
export function isSwung(drums: Note[], beats: number[]): boolean {
  if (beats.length < 2) return false;
  const position = beatPosition(beats);
  // Position within the eighth note, -0.5 to 0.5 around its start.
  const within = drums.map((d) => 2 * position(d.start)).map((v) => v - Math.round(v));
  const onEighth = within.filter((v) => Math.abs(v) < 0.2).sort((a, b) => a - b);
  // Hits may be found a little early or late throughout.
  const shift = onEighth[onEighth.length >> 1] ?? 0;
  const near = (at: number) => within.filter((v) => Math.abs(((((v - shift) % 1) + 1) % 1) - at) < 0.07).length;
  const late = near(2 / 3);
  return late >= SWING_EVIDENCE && late >= SWING_MARGIN * near(1 / 2) && late >= SWING_MARGIN * near(1 / 3);
}

export interface Form extends Tempo {
  /** Only if the tempo wanders. */
  beats?: TrackedBeats;
  /** Seconds inside bars of two beats. */
  shortBars: number[];
  /** Sixteenths are played long-short. */
  swing: boolean;
  sections: Section[];
}

/** Without what sounds before bar 1: the count-in. */
export function fromBarOne(notes: Note[], { beatOffset, bpm }: Tempo): Note[] {
  return notes.filter((n) => n.start >= beatOffset - 0.25 * (60 / bpm));
}

export interface FormAudio {
  mix: Float32Array;
  drums?: Float32Array;
  vocals?: Float32Array;
  /** Every other instrument together. */
  harmony: Float32Array;
}

/** Tempo, bar lines and sections of the music inside `span`. */
export function analyseForm(audio: FormAudio, sr: number, parts: Parts, span: Span, bpmHint?: number): Form {
  const offset = Math.round(span.start * sr);
  const tempo = estimateTempo(audio.mix.slice(offset, Math.round(span.end * sr)), sr, bpmHint);
  tempo.beatOffset += offset / sr;
  const track = (bpm: number) => trackBeats(audio.drums ?? audio.mix, sr, bpm, span.start, span.end);
  let tracked = track(tempo.bpm);
  const steady = tracked.length < 32 || isSteady(tracked, tempo.bpm);
  if (!steady) {
    // Telling a tempo from its half takes an even beat; here it is done again on the beats that were followed.
    if (!bpmHint) {
      const fast = tempo.bpm > HALF_TEMPO_BELOW ? tracked : track(2 * tempo.bpm);
      const drums = parts.find((p) => p.id === 'drums')?.notes ?? [];
      if (isBackbeat(fast, drums)) tracked = fast;
      else if (fast === tracked) tracked = track(tempo.bpm / 2);
    }
    // The first estimate may sit at one end of where the tempo wanders: follow again around the average.
    const average = () => (60 * (tracked.length - 1)) / (tracked.at(-1)! - tracked[0]);
    tracked = track(average());
    tempo.bpm = bpmHint ?? Math.round(average());
  }

  let times = tracked;
  if (steady) {
    const beat = 60 / tempo.bpm;
    times = [];
    for (let t = tempo.beatOffset - Math.floor((tempo.beatOffset - span.start) / beat) * beat; t < span.end; t += beat) times.push(t);
  }
  const places = placeBars(parts, times);
  let downbeats = times.filter((_, i) => places[i] === 0);
  if (span.start > 0) {
    // After an audience the drummer counts the band in on the hi-hat: that is not bar 1 yet.
    const entry = Math.min(...parts.flatMap((p) => p.notes.filter((n) => n.start >= span.start - 0.05 && (p.id !== 'drums' || !HI_HATS.includes(n.pitch))).map((n) => n.start)));
    const first = downbeats.findLastIndex((t) => t <= entry + 0.25 * (60 / tempo.bpm));
    if (first > 0) downbeats = downbeats.slice(first);
  }
  const shortBars = times.filter((_, i) => places[i] === 0 && places[i + 1] === 1 && places[i + 2] === 0).map((t) => t + 0.1);
  const sung: Note[] = parts.find((p) => p.id === 'vocals')?.notes ?? [];
  const features = barFeatures(audio.harmony, audio.vocals ?? new Float32Array(audio.mix.length), audio.mix, sr, downbeats, sung);
  return {
    bpm: tempo.bpm,
    beatOffset: downbeats[0] ?? tempo.beatOffset,
    ...(steady ? {} : { beats: { bpm: tempo.bpm, times: tracked.map((t) => Math.round(t * 1000) / 1000) } }),
    shortBars,
    swing: isSwung(parts.find((p) => p.id === 'drums')?.notes ?? [], times),
    sections: findSections(features, downbeats),
  };
}

/** Moves song times onto an even beat at the average tempo, on which the sheet is written; bar lines follow the band that way. */
export function evenTime({ bpm, times }: TrackedBeats): (time: number) => number {
  const position = beatPosition(times);
  return (time) => times[0] + (position(time) * 60) / bpm;
}

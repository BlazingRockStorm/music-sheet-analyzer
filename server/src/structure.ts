import { fft } from './dsp';
import type { Note, PartId } from './parts';

export type Parts = { id: PartId; notes: Note[] }[];

const HARMONY: PartId[] = ['bass', 'guitar', 'rhythm_guitar', 'lead_guitar', 'piano', 'other'];
const CRASH = 49;
const SNARE = 38;
/** A bar of two beats is rare: it has to explain the bars after it this much better than leaving it out. */
const SHORT_BAR_COST = 9;
/** How much the song's own drum pattern counts when the bars are counted again. */
const PATTERN_WEIGHT = 0.5;

/** Pitch classes sounding in each beat, for the bass and for the other harmony instruments. */
export function beatChroma(parts: Parts, beats: number[]): Float64Array[] {
  const out = beats.map(() => new Float64Array(24));
  for (const { id, notes } of parts) {
    if (!HARMONY.includes(id)) continue;
    const shift = id === 'bass' ? 0 : 12;
    let i = 0;
    for (const n of [...notes].sort((a, b) => a.start - b.start)) {
      while (i + 1 < beats.length && beats[i + 1] <= n.start) i++;
      for (let k = i; k < beats.length && beats[k] < n.start + n.duration; k++) {
        const end = beats[k + 1] ?? beats[k] + (beats[k] - beats[k - 1]);
        const overlap = Math.min(end, n.start + n.duration) - Math.max(beats[k], n.start);
        if (overlap > 0) out[k][shift + (n.pitch % 12)] += overlap / (end - beats[k]);
      }
    }
  }
  return out;
}

export function similarity(a: ArrayLike<number>, b: ArrayLike<number>, from = 0, to = a.length): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = from; i < to; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

/**
 * Which beats start a bar: harmony changes and crashes fall on beat 1, the snare on 2 and 4. The count may lose two
 * beats somewhere (a bar of 2/4) if everything after it fits better that way. The bars are counted twice: the first count
 * shows what kick and snare usually play on each beat of a bar, the second uses that to tell where exactly a count was
 * lost. Returns each beat's place in its bar.
 */
export function placeBars(parts: Parts, beats: number[]): number[] {
  const n = beats.length;
  const chroma = beatChroma(parts, beats);
  const drums = parts.find((p) => p.id === 'drums')?.notes ?? [];
  const near = (pitch: number) => {
    const times = drums.filter((d) => d.pitch === pitch).map((d) => d.start);
    return beats.map((t, i) => {
      const beat = (beats[i + 1] ?? t + 0.4) - t;
      return times.some((h) => Math.abs(h - t) < 0.17 * beat) ? 1 : 0;
    });
  };
  const change = beats.map((_, i) => {
    if (i < 2 || i + 1 >= n) return 0;
    const sum = (x: Float64Array, y: Float64Array) => x.map((v, k) => v + y[k]);
    const [before, after] = [sum(chroma[i - 2], chroma[i - 1]), sum(chroma[i], chroma[i + 1])];
    return 1 - (similarity(before, after, 0, 12) + similarity(before, after, 12, 24)) / 2;
  });
  const centred = (x: number[]) => {
    const mean = x.reduce((s, v) => s + v, 0) / n;
    return x.map((v) => v - mean);
  };
  const [c, k, s] = [centred(change), centred(near(CRASH)), centred(near(SNARE))];
  const fit = (i: number, place: number) => (place === 0 ? 3 * c[i] + 2 * k[i] : 0) - (place % 2 === 0 ? 0.5 : -0.5) * s[i];

  const first = countBars(n, fit);
  const hits = [[36, 0], [36, 0.5], [SNARE, 0], [SNARE, 0.5]].map(([pitch, at]) => {
    const times = drums.filter((d) => d.pitch === pitch).map((d) => d.start);
    return beats.map((t, i) => {
      const beat = (beats[i + 1] ?? t + 0.4) - t;
      return times.some((h) => Math.abs(h - t - at * beat) < 0.17 * beat);
    });
  });
  // Only beats with drums say anything: a rest fits every place.
  const played = beats.map((_, i) => hits.some((h) => h[i]));
  const usual = hits.map((h) => [0, 1, 2, 3].map((p) => {
    const on = beats.flatMap((_, i) => (played[i] && first[i] === p ? [h[i]] : []));
    return (on.filter(Boolean).length + 1) / (on.length + 2);
  }));
  const pattern = beats.map((_, i) => {
    if (!played[i]) return [0, 0, 0, 0];
    const like = [0, 1, 2, 3].map((p) => hits.reduce((sum, h, k) => sum + Math.log(h[i] ? usual[k][p] : 1 - usual[k][p]), 0));
    const mean = like.reduce((a, b) => a + b, 0) / 4;
    return like.map((v) => PATTERN_WEIGHT * (v - mean));
  });
  return countBars(n, (i, place) => fit(i, place) + pattern[i][place]);
}

/** The count 1-2-3-4 through all beats with the best total fit, where 2 may be followed by 1 at a cost. */
function countBars(n: number, fit: (i: number, place: number) => number): number[] {
  const back: Int8Array[] = [];
  let score = [0, 1, 2, 3].map((p) => fit(0, p));
  for (let i = 1; i < n; i++) {
    const from = new Int8Array(4);
    score = [0, 1, 2, 3].map((p) => {
      const usual = (p + 3) % 4;
      // After beat 2, straight on to beat 1.
      const short = p === 0 && score[1] - SHORT_BAR_COST > score[usual];
      from[p] = short ? 1 : usual;
      return (short ? score[1] - SHORT_BAR_COST : score[usual]) + fit(i, p);
    });
    back.push(from);
  }
  const places = [score.indexOf(Math.max(...score))];
  for (let i = n - 2; i >= 0; i--) places.push(back[i][places.at(-1)!]);
  return places.reverse();
}

export type SectionKind = 'intro' | 'verse' | 'pre-chorus' | 'chorus' | 'bridge' | 'interlude' | 'outro';

export interface Section {
  kind: SectionKind;
  /** "Verse 2"; numbered only where the kind comes back. */
  name: string;
  /** Seconds. */
  start: number;
  end: number;
}

export interface BarFeatures {
  /** Harmony of the bar: 12 pitch classes for each quarter of it. */
  chroma: Float64Array;
  /** Loudness (dB) of the voice and of everything together. */
  vocals: number;
  level: number;
  /** Mean sung pitch (MIDI), if anything is sung. */
  pitch?: number;
}

const CHROMA_FFT = 8192;

/** What each bar sounds like. `harmony` and `vocals` are mono signals at `sr`; bars run from one entry of `starts` to the next. */
export function barFeatures(harmony: Float32Array, vocals: Float32Array, mix: Float32Array, sr: number, starts: number[], sung: Note[]): BarFeatures[] {
  const window = Float64Array.from({ length: CHROMA_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / CHROMA_FFT));
  const classes = new Int8Array(CHROMA_FFT / 2).fill(-1);
  for (let k = Math.ceil((80 * CHROMA_FFT) / sr); k < (1600 * CHROMA_FFT) / sr; k++) classes[k] = ((Math.round(12 * Math.log2((k * sr) / CHROMA_FFT / 440)) + 69) % 12 + 12) % 12;
  const loudness = (x: Float32Array, from: number, to: number) => {
    let s = 0;
    const [a, b] = [Math.max(0, Math.round(from * sr)), Math.min(x.length, Math.round(to * sr))];
    for (let i = a; i < b; i++) s += x[i] * x[i];
    return 10 * Math.log10(s / Math.max(1, b - a) + 1e-9);
  };
  return starts.slice(0, -1).map((start, bar) => {
    const end = starts[bar + 1];
    const chroma = new Float64Array(48);
    for (let quarter = 0; quarter < 4; quarter++) {
      const centre = start + ((quarter + 0.5) / 4) * (end - start);
      const at = Math.round(centre * sr) - CHROMA_FFT / 2;
      const re = Float64Array.from(window, (w, i) => w * (harmony[at + i] ?? 0));
      const im = new Float64Array(CHROMA_FFT);
      fft(re, im);
      const c = new Float64Array(12);
      for (let k = 0; k < classes.length; k++) if (classes[k] >= 0) c[classes[k]] += Math.sqrt(Math.hypot(re[k], im[k]));
      // What all bars share says nothing; the peaks do.
      const mean = c.reduce((s, v) => s + v, 0) / 12;
      const norm = Math.hypot(...c.map((v) => v - mean)) || 1;
      c.forEach((v, i) => (chroma[quarter * 12 + i] = (v - mean) / norm));
    }
    const own = sung.filter((n) => n.start >= start && n.start < end);
    return {
      chroma,
      vocals: loudness(vocals, start, end),
      level: loudness(mix, start, end),
      ...(own.length ? { pitch: own.reduce((s, n) => s + n.pitch * n.duration, 0) / own.reduce((s, n) => s + n.duration, 0) } : {}),
    };
  });
}

const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / Math.max(1, x.length);

/** Mean harmony match of `length` bars from `a` and, `up` semitones higher, from `b`. */
function match(bars: BarFeatures[], a: number, b: number, length: number, up = 0): number {
  let s = 0;
  for (let i = 0; i < length; i++) {
    const [x, y] = [bars[a + i].chroma, bars[b + i].chroma];
    s += similarity(x, up ? y.map((_, k) => y[k - (k % 12) + ((k + up) % 12)]) : y);
  }
  return s / length;
}

/**
 * Cuts a song into intro, verses, choruses and so on. Cuts come where harmony, voice or loudness changes; passages with
 * the same chords and a similar voice are the same kind. The names are a guess from the usual build of a song.
 */
export function findSections(heard: BarFeatures[], starts: number[]): Section[] {
  const n = heard.length;
  if (n < 8) return [];
  // Chords every passage of the song shares (its key) say nothing about which passage this is.
  const usual = new Float64Array(12);
  for (const b of heard) b.chroma.forEach((v, i) => (usual[i % 12] += v / (4 * n)));
  const bars = heard.map((b) => ({ ...b, chroma: b.chroma.map((v, i) => v - usual[i % 12]) }));
  const loudVoice = [...bars.map((b) => b.vocals)].sort((a, b) => a - b)[Math.floor(n * 0.7)];
  const sung = bars.map((b) => b.vocals > loudVoice - 12);

  // How well a cut fits before each bar: the four bars on either side differ, but each side is of a piece.
  const novelty = bars.map((_, i) => {
    if (i < 2 || i > n - 2) return 0;
    const before = bars.slice(Math.max(0, i - 4), i);
    const after = bars.slice(i, i + 4);
    const across = mean(before.flatMap((x) => after.map((y) => similarity(x.chroma, y.chroma))));
    const within = [before, after].map((side) => mean(side.flatMap((x, k) => side.slice(k + 1).map((y) => similarity(x.chroma, y.chroma)))));
    const voice = Math.min(1, Math.abs(mean(before.map((b) => b.vocals)) - mean(after.map((b) => b.vocals))) / 15);
    const level = Math.min(1, Math.abs(mean(before.map((b) => b.level)) - mean(after.map((b) => b.level))) / 6);
    // Where a passage heard elsewhere begins or ends.
    let repeat = 0;
    for (let j = 0; j + 4 <= n; j++) {
      if (Math.abs(j - i) < 4 || i + 4 > n) continue;
      const starts = match(bars, i, j, 4);
      const earlier = i >= 2 && j >= 2 ? match(bars, i - 2, j - 2, 2) : 0;
      repeat = Math.max(repeat, starts - Math.max(0, earlier));
    }
    return (within[0] + within[1]) / 2 - across + voice + 0.7 * level + 0.7 * repeat;
  });

  // Best set of cuts, with sections of 4 to 16 bars and a liking for multiples of four.
  const lengthCost = (l: number) => (l % 8 === 0 ? 0 : l % 4 === 0 ? 0.1 : l % 2 === 0 ? 0.35 : 0.5) + (l < 4 ? 0.8 : 0) + (l > 16 ? 0.1 * (l - 16) : 0);
  const typical = mean(novelty) + 0.25;
  const best = [0];
  const from = [0];
  for (let i = 1; i <= n; i++) {
    best[i] = -Infinity;
    for (let l = 2; l <= Math.min(24, i); l++) {
      const s = best[i - l] + (i < n ? novelty[i] - typical : 0) - lengthCost(l);
      if (s > best[i]) [best[i], from[i]] = [s, i - l];
    }
    if (best[i] === -Infinity) [best[i], from[i]] = [-10, 0];
  }
  const cuts = [n];
  while (cuts[0] > 0) cuts.unshift(from[cuts[0]]);
  const parts = cuts.slice(0, -1).map((a, i) => ({ a, b: cuts[i + 1], voice: mean(sung.slice(a, cuts[i + 1]).map(Number)) >= 0.5, group: -1 }));

  // Same kind: same chords, bar for bar or shifted a little. A last chorus is often moved up a tone or two.
  const alike = (x: { a: number; b: number }, y: { a: number; b: number }) => {
    const length = Math.min(x.b - x.a, y.b - y.a, 8);
    let top = -1;
    for (let sx = 0; sx <= x.b - x.a - length; sx++) for (let sy = 0; sy <= y.b - y.a - length; sy++) if (sx === 0 || sy === 0) {
      top = Math.max(top, match(bars, x.a + sx, y.a + sy, length));
      if (length >= 8) for (const up of [1, 2, 3]) top = Math.max(top, match(bars, x.a + sx, y.a + sy, length, up) - KEY_CHANGE_COST);
    }
    return top;
  };
  let groups = 0;
  parts.forEach((p, i) => {
    const earlier = parts.slice(0, i).filter((q) => q.voice === p.voice).map((q) => ({ q, s: alike(p, q) }));
    const ranked = [...new Set(earlier.map((e) => e.q.group))]
      .map((group) => ({ group, long: Math.min(p.b - p.a, ...earlier.filter((e) => e.q.group === group).map((e) => e.q.b - e.q.a)) >= 12, best: Math.max(...earlier.filter((e) => e.q.group === group).map((e) => e.s)) }))
      .sort((a, b) => b.best - a.best);
    const [first, second] = ranked;
    const same = first && (first.best > SAME_SECTION || (first.long && first.best > CLOSEST_SECTION && first.best - (second?.best ?? 0) > CLEARLY_CLOSER));
    p.group = same ? first.group : groups++;
  });

  // The chorus comes back and is the loudest, highest sung of what does.
  const inGroup = (g: number) => parts.filter((p) => p.group === g);
  const height = (g: number) => {
    const own = inGroup(g).flatMap((p) => bars.slice(p.a, p.b));
    return mean(own.map((b) => b.level)) / 3 + mean(own.flatMap((b) => b.pitch ?? [])) / 4 + mean(own.map((b) => b.vocals)) / 6;
  };
  const sungGroups = [...new Set(parts.filter((p) => p.voice).map((p) => p.group))];
  const returning = sungGroups.filter((g) => parts.findLastIndex((p) => p.group === g) - parts.findIndex((p) => p.group === g) >= inGroup(g).length);
  const chorus = (returning.length ? returning : sungGroups).sort((a, b) => height(b) - height(a))[0];
  const firstSung = parts.findIndex((p) => p.voice);
  const lastSung = parts.findLastIndex((p) => p.voice);
  const verse = parts.find((p) => p.voice && p.group !== chorus)?.group;
  const lastChorus = parts.findLastIndex((p) => p.group === chorus);
  const kinds = parts.map((p, i): SectionKind => {
    if (!p.voice) return i < firstSung ? 'intro' : i > lastSung ? 'outro' : 'interlude';
    if (p.group === chorus) return 'chorus';
    if (p.group === verse) return 'verse';
    if (inGroup(p.group).some((q) => parts[parts.indexOf(q) + 1]?.group === chorus && parts[parts.indexOf(q) - 1]?.voice && parts[parts.indexOf(q) - 1].group !== chorus)) return 'pre-chorus';
    // Something new after two choruses.
    return i < lastChorus && inGroup(p.group).length === 1 && new Set(parts.slice(0, i).flatMap((q, k) => (q.group === chorus && parts[k + 1]?.group !== chorus ? [k] : []))).size > 1 ? 'bridge' : 'verse';
  });

  const merged: { kind: SectionKind; a: number; b: number }[] = [];
  parts.forEach((p, i) => {
    const last = merged.at(-1);
    if (last?.kind === kinds[i]) last.b = p.b;
    else merged.push({ kind: kinds[i], a: p.a, b: p.b });
  });
  const seen = new Map<SectionKind, number>();
  return merged.map(({ kind, a, b }) => {
    seen.set(kind, (seen.get(kind) ?? 0) + 1);
    const title = kind[0].toUpperCase() + kind.slice(1);
    return { kind, name: merged.filter((m) => m.kind === kind).length > 1 ? `${title} ${seen.get(kind)}` : title, start: starts[a], end: starts[b] };
  });
}

/** Mean harmony match (-1 to 1) from which two passages count as the same. */
const SAME_SECTION = 0.64;
/** Long passages match less well when played live: enough if no other kind comes near. */
const CLOSEST_SECTION = 0.5;
const CLEARLY_CLOSER = 0.1;
/** A match in another key has to be this much better. */
const KEY_CHANGE_COST = 0.05;

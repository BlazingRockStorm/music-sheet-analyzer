import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Stereo } from './audio';
import { trackBeats } from './beats';
import { analyseForm, evenTime, isBackbeat, isSwung, musicSpan, splitCrowd } from './form';
import { PARTS, type Note } from './parts';
import { buildMusicXml } from './score';
import type { StemId } from './separate';
import { findSections, placeBars, type BarFeatures } from './structure';

const SR = 22050;
const note = (pitch: number, start: number, duration = 0.1): Note => ({ pitch, start, duration, velocity: 0.8 });

/** Beats of a band that drifts slowly between 114 and 126 BPM. */
function wanderingBeats(count: number, from = 0): number[] {
  const beats = [from];
  for (let i = 1; i < count; i++) beats.push(beats[i - 1] + 60 / (120 + 6 * Math.sin(i / 14)));
  return beats;
}

function clicks(times: number[], seconds: number, gain = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let seed = 7;
  for (const t of times) for (let i = 0; i < 1500; i++) out[Math.round(t * SR) + i] += gain * Math.exp(-i / 300) * (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1);
  return out;
}

test('beats are followed through a tempo that wanders', () => {
  const beats = wanderingBeats(160, 1);
  const end = beats.at(-1)! + 0.5;
  const found = trackBeats(clicks(beats, end + 1), SR, 120, 1, end);
  const errors = beats.slice(4, -4).map((b) => Math.min(...found.map((f) => Math.abs(f - b))));
  assert.ok(Math.max(...errors) < 0.03, `worst beat is ${Math.max(...errors)} s off`);
  assert.ok(Math.abs(found.length - beats.length) <= 1);
});

test('a wandering tempo is written on an even beat', () => {
  const times = wanderingBeats(65, 2);
  const even = evenTime({ bpm: 120, times });
  assert.ok(Math.abs(even(times[40]) - (times[0] + 20)) < 1e-9);
  const bass = PARTS.find((p) => p.id === 'bass')!;
  const notes = times.slice(0, 64).map((t) => note(40, even(t), 0.5));
  const xml = buildMusicXml('x', [{ def: bass, notes }], { bpm: 120, beatOffset: times[0], keyFifths: 0, keyMode: 'major' }, undefined, undefined, [], [{ name: 'Chorus <1>', start: even(times[32]) }]);
  const bars = xml.match(/<measure.*?<\/measure>/g)!;
  assert.equal(bars.length, 16);
  for (const bar of bars) assert.equal(bar.match(/<type>quarter<\/type>/g)?.length, 4);
  // Right behind a short bar the name still belongs to the bar that starts there.
  const short = buildMusicXml('x', [{ def: bass, notes }], { bpm: 120, beatOffset: times[0], keyFifths: 0, keyMode: 'major', shortBars: [even(times[29])] }, undefined, undefined, [], [{ name: 'Verse', start: even(times[30]) }]);
  assert.deepEqual(short.match(/<measure.*?<\/measure>/g)!.flatMap((b, i) => (b.includes('>Verse</words>') ? [i] : [])), [8]);
  assert.deepEqual(bars.flatMap((b, i) => (b.includes('>Chorus &lt;1&gt;</words>') ? [i] : [])), [8]);
});

test('an audience before and after the music gets a track of its own', () => {
  const seconds = 40;
  const silent = () => new Float32Array(seconds * SR);
  const tone = silent().map((_, i) => (i > 10 * SR && i < 30 * SR ? 0.3 * Math.sin(i / 20) : 0));
  const drums = clicks(Array.from({ length: 80 }, (_, i) => 10 + i / 4), seconds);
  const cheer = clicks(Array.from({ length: 700 }, (_, i) => 1 + i / 78 + (i % 7) / 300), seconds, 0.03);
  const mono: Record<StemId, Float32Array> = { drums: drums.map((v, i) => v + cheer[i]), bass: tone, vocals: silent(), guitar: silent(), piano: silent(), other: silent() };
  const span = musicSpan(mono, SR);
  assert.ok(Math.abs(span.start - 10) < 0.3 && span.end > 29.5 && span.end < 34, JSON.stringify(span));

  const stems = Object.fromEntries(Object.entries(mono).map(([id, x]) => [id, [x.slice(), x.slice()]])) as Record<StemId, Stereo>;
  const crowd = splitCrowd(stems, span, SR)!;
  assert.equal(stems.drums[0].slice(0, 9 * SR).some((v) => v !== 0), false);
  for (const i of [3 * SR, Math.round(span.start * SR) - 100, 20 * SR]) {
    const total = crowd[0][i] + Object.values(stems).reduce((s, x) => s + x[0][i], 0);
    assert.ok(Math.abs(total - Object.values(mono).reduce((s, x) => s + x[i], 0)) < 1e-6);
  }
  // A studio recording has nothing to take out.
  assert.equal(splitCrowd({ ...stems, drums: [silent(), silent()] }, span, SR), null);
});

/** Four beats a bar: kick, snare, kick, snare, and a new bass note on beat 1. */
function band(beats: number[]) {
  const roots = [40, 45, 47, 42];
  return [
    { id: 'drums' as const, notes: beats.map((t, i) => note(i % 2 ? 38 : 36, t)) },
    { id: 'bass' as const, notes: beats.map((t, i) => note(roots[Math.floor(i / 4) % 4], t, (beats[i + 1] ?? t + 0.5) - t)) },
  ];
}

test('bars start where the harmony changes, and a bar may lose two beats', () => {
  const beats = Array.from({ length: 128 }, (_, i) => i / 2);
  assert.deepEqual(placeBars(band(beats).map((p) => ({ ...p })), beats).slice(0, 8), [0, 1, 2, 3, 0, 1, 2, 3]);
  // The band plays two beats fewer in bar 17.
  const longer = Array.from({ length: 130 }, (_, i) => (i < 66 ? i : i - 2) / 2);
  const parts = band(longer).map((p) => ({ ...p, notes: p.notes.filter((_, i) => i < 66 || i >= 68) }));
  const places = placeBars(parts, beats);
  assert.equal(places[60], 0);
  assert.equal(places[66], 0);
  assert.equal(places.filter((p, i) => i > 0 && p !== (places[i - 1] + 1) % 4).length, 1);
});

test('kick and snare taking turns tell a tempo from its double', () => {
  const beats = Array.from({ length: 64 }, (_, i) => i / 3);
  const { notes } = band(beats)[0];
  assert.equal(isBackbeat(beats, notes), true);
  assert.equal(isBackbeat(Array.from({ length: 128 }, (_, i) => i / 6), notes), false);
});

test('a live recording: bar 1 is where the band enters, not the cheering or the count-in', () => {
  const beats = wanderingBeats(132, 8);
  const parts = band(beats.slice(4));
  parts[0].notes.unshift(...beats.slice(0, 4).map((t) => note(42, t)));
  const seconds = beats.at(-1)! + 1;
  const drums = clicks(beats, seconds);
  const silent = new Float32Array(drums.length);
  const form = analyseForm({ mix: drums, drums, vocals: silent, harmony: silent }, SR, parts, { start: 7.9, end: seconds });
  assert.ok(Math.abs(form.bpm - 120) <= 2);
  assert.ok(form.beats, 'the tempo is recognised as wandering');
  assert.ok(Math.abs(form.beatOffset - beats[4]) < 0.05, `bar 1 at ${form.beatOffset}, expected ${beats[4]}`);
});

test('passages with the same chords get the same name, the loudest sung one is the chorus', () => {
  const chords: Record<string, number[]> = { i: [0, 0, 5, 5], v: [9, 5, 0, 7], c: [5, 7, 4, 9] };
  const bars: BarFeatures[] = [...'iivvccvvcci'].flatMap((kind) =>
    chords[kind].map((root) => {
      const chroma = new Float64Array(48);
      for (let q = 0; q < 4; q++) for (const step of [0, 4, 7]) chroma[q * 12 + ((root + step) % 12)] = 1;
      return { chroma, vocals: kind === 'i' ? -60 : kind === 'c' ? -12 : -16, level: kind === 'c' ? -8 : -11, ...(kind === 'i' ? {} : { pitch: kind === 'c' ? 69 : 64 }) };
    }),
  );
  const starts = Array.from({ length: bars.length + 1 }, (_, i) => 2 * i);
  assert.deepEqual(findSections(bars, starts).map((s) => `${s.name}@${s.start / 2}`), ['Intro@0', 'Verse 1@8', 'Chorus 1@16', 'Verse 2@24', 'Chorus 2@32', 'Outro@40']);
});

test('swung sixteenths are told from straight ones', () => {
  const beats = Array.from({ length: 41 }, (_, i) => 1 + i * 0.75);
  const hits = (late: number) => beats.slice(0, 40).flatMap((t) => [0, late / 2, 0.5, 0.5 + late / 2].map((at) => ({ pitch: 42, start: t + at * 0.75, duration: 0.1, velocity: 0.5 })));
  assert.equal(isSwung(hits(2 / 3), beats), true);
  assert.equal(isSwung(hits(1 / 2), beats), false);
  assert.equal(isSwung(hits(2 / 3).slice(0, 20), beats), false);
});

test('a lost half bar is placed where the drum pattern breaks off', () => {
  const beats = Array.from({ length: 82 }, (_, i) => i * 0.5);
  // Bars of kick, snare, kick-kick, snare; the bar from beat 40 on has only two beats, and the chords are the same throughout.
  const place = (i: number) => (i < 42 ? i % 4 : (i - 42) % 4);
  const drums = beats.flatMap((t, i) => (place(i) % 2 ? [{ pitch: 38, start: t }] : place(i) ? [{ pitch: 36, start: t }, { pitch: 36, start: t + 0.25 }] : [{ pitch: 36, start: t }, { pitch: 49, start: t }]).map((n) => ({ ...n, duration: 0.1, velocity: 0.7 })));
  assert.deepEqual(placeBars([{ id: 'drums', notes: drums }], beats), beats.map((_, i) => place(i)));
});

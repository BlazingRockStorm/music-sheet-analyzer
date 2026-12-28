import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeDrumHits, DRUM_SR, labelToms, MODEL_CLASSES, onsetExamples, transcribeDrums, type OnsetExample } from './drums';

test('toms are split by pitch; a known kit fixes how many drums there are', () => {
  // Two rack-tom pitches close together (~1.1×) and a floor tom far below.
  const pitches = [150, 165, 150, 90, 92, 165];
  assert.deepEqual(labelToms(pitches), ['tom_high', 'tom_high', 'tom_high', 'tom_floor', 'tom_floor', 'tom_high']);
  // 150 and 165 Hz are less than a tone apart: one drum, even on a three-tom kit.
  assert.deepEqual(labelToms(pitches, ['tom_high', 'tom_mid', 'tom_floor']), ['tom_high', 'tom_high', 'tom_high', 'tom_floor', 'tom_floor', 'tom_high']);
  assert.deepEqual(labelToms([100, 150, 225, 100, 150, 225], ['tom_high', 'tom_mid', 'tom_floor']), ['tom_floor', 'tom_mid', 'tom_high', 'tom_floor', 'tom_mid', 'tom_high']);
  assert.deepEqual(labelToms([95, 96, 97], ['tom_high', 'tom_floor']), ['tom_floor', 'tom_floor', 'tom_floor']);
  // Spread-out detections with a few outliers still form two balanced groups for a two-tom kit.
  const spread = [200, 210, 220, 205, 215, 60, 95, 100, 105, 98, 102, 400];
  assert.deepEqual(labelToms(spread, ['tom_high', 'tom_floor']), [...Array(5).fill('tom_high'), ...Array(6).fill('tom_floor'), 'tom_high']);
});

test('known cymbals turn hi-hat/ride detections into the cymbal the drummer has', () => {
  const onset = (time: number): OnsetExample => ({ time, x: new Float32Array(), level: 1, lowPitch: 100 });
  const probs = (p: Partial<Record<(typeof MODEL_CLASSES)[number], number>>) => MODEL_CLASSES.map((c) => p[c] ?? 0);
  const thresholds = { kick: 0.5, snare: 0.5, hihat: 0.5, tom: 0.5, ride: 0.5, crash: 0.5 };
  const onsets = [onset(0), onset(0.5), onset(1)];
  const p = [probs({ kick: 0.9, ride: 0.7 }), probs({ hihat: 0.8 }), probs({ crash: 0.95 })];
  const pieces = (kit?: Parameters<typeof decodeDrumHits>[3]) => decodeDrumHits(onsets, p, thresholds, kit).map((h) => `${h.piece}@${h.time}`);
  assert.deepEqual(pieces(), ['kick@0', 'ride@0', 'hihat@0.5', 'crash@1']);
  assert.deepEqual(pieces({ toms: [], cymbals: ['hihat', 'crash'] }), ['kick@0', 'hihat@0', 'hihat@0.5', 'crash@1']);
  assert.deepEqual(pieces({ toms: [], cymbals: ['ride'] }), ['kick@0', 'ride@0', 'ride@0.5']);
});

test('sound far below the real hits is leakage, not drums', () => {
  // Bursts of noise: two loud hits, a soft one (-34 dB) and leakage in a rest (-66 dB).
  const audio = new Float32Array(5 * DRUM_SR);
  let seed = 1;
  const burst = (time: number, gain: number) => {
    for (let i = 0; i < 0.2 * DRUM_SR; i++) audio[Math.round(time * DRUM_SR) + i] += gain * Math.exp(-i / 800) * (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1);
  };
  burst(1, 0.5);
  burst(2, 0.00025);
  burst(3, 0.01);
  burst(4, 0.5);
  assert.deepEqual(onsetExamples(audio).map((o) => Math.round(o.time)), [1, 3, 4]);
});

test('a short cymbal struck alone in silence is a splash', () => {
  const sr = 22050;
  const audio = new Float32Array(sr * 6);
  let seed = 3;
  const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
  let [p1, p2] = [0, 0];
  for (let i = 0; i < sr * 2; i++) {
    const raw = noise();
    // Differences of noise: hardly anything below 3 kHz.
    audio[3 * sr + i] = 0.2 * Math.exp(-i / sr / 0.2) * (raw - 2 * p1 + p2);
    [p1, p2] = [raw, p1];
  }
  const cymbals = transcribeDrums(audio).notes.filter((n) => Math.abs(n.start - 3) < 0.1).map((n) => n.pitch);
  assert.ok(cymbals.some((p) => [55, 49, 42, 46, 51].includes(p)), `heard ${cymbals}`);
  assert.ok(!cymbals.includes(36) && !cymbals.includes(38));
});

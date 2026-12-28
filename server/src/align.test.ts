import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignScore, ALIGN_SR, timeAt, type AlignNote } from './align';
import { synthesize } from './synth';

const BEATS = 96;
const BPM = 150;
const PERIOD = 60 / BPM;

/** A song whose bars all differ: chord roots and riff notes from a fixed pseudo-random sequence. */
function song(): AlignNote[] {
  let seed = 11;
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const notes: AlignNote[] = [];
  for (let beat = 0; beat < BEATS; beat++) {
    const root = beat % 2 === 0 ? 40 + pick(12) : notes.findLast((n) => !n.drum && n.pitch < 52)!.pitch;
    notes.push({ start: beat, duration: 1, pitch: root, drum: false }, { start: beat, duration: 1, pitch: root + 19, drum: false });
    notes.push({ start: beat, duration: 0.25, pitch: beat % 2 ? 38 : 36, drum: true });
    notes.push({ start: beat + 0.5, duration: 0.25, pitch: 42, drum: true });
    if (pick(2)) notes.push({ start: beat + 0.75, duration: 0.25, pitch: 36, drum: true });
  }
  return notes;
}

function worstError(beats: (number | null)[], truth: (beat: number) => number | null): number {
  return Math.max(...beats.map((t, b) => (t === null || truth(b) === null ? 0 : Math.abs(t - truth(b)!))));
}

test('finds every beat when the tempo and tuning differ from the score', () => {
  const notes = song();
  const truth = (beat: number) => 2 + (beat * PERIOD) / 0.95;
  const played = notes.map((n) => (n.drum ? n : { ...n, pitch: n.pitch - 1 }));
  const result = alignScore(synthesize(played, truth, truth(BEATS) + 1, ALIGN_SR), notes, BEATS, BPM);
  assert.equal(result.transposition, -1);
  assert.ok(result.beats.filter((t) => t !== null).length >= BEATS - 2);
  assert.ok(worstError(result.beats, truth) < 0.03, `worst error ${worstError(result.beats, truth)}`);
});

test('leaves out bars the recording skips', () => {
  const notes = song();
  const truth = (beat: number) => (beat < 32 ? 1 + beat * PERIOD : beat < 56 ? null : 1 + (beat - 24) * PERIOD);
  const audio = synthesize(notes, truth, 1 + 72 * PERIOD + 1, ALIGN_SR);
  const result = alignScore(audio, notes, BEATS, BPM);
  const wrong = result.beats.filter((t, b) => (t === null) !== (truth(b) === null)).length;
  assert.ok(wrong <= 4, `${wrong} beats on the wrong side of the cut`);
  assert.ok(worstError(result.beats, truth) < 0.03, `worst error ${worstError(result.beats, truth)}`);
  assert.equal(timeAt(result, 44.5), null);
});

test('fits one steady tempo to a song played to a click', () => {
  const notes = song();
  const truth = (beat: number) => 3.4 + (beat * PERIOD) / 1.01;
  const { steady, transposition, beats } = alignScore(synthesize(notes, truth, truth(BEATS) + 1, ALIGN_SR), notes, BEATS, BPM);
  assert.ok(steady && Math.abs(steady.bpm - BPM * 1.01) < 0.1, `tempo ${steady?.bpm}`);
  assert.equal(transposition, 0);
  assert.ok(worstError(beats, truth) < 0.015, `worst error ${worstError(beats, truth)}`);
});

test('follows a live band whose tempo wanders, after a count-in that is not in the score', () => {
  const notes = song();
  const times = [2.5];
  for (let beat = 0; beat < BEATS + 1; beat++) times.push(times.at(-1)! + PERIOD * (1 + 0.04 * Math.sin(beat / 11)));
  const truth = (beat: number) => times[Math.floor(beat)] + (beat % 1) * (times[Math.floor(beat) + 1] - times[Math.floor(beat)]);
  const audio = synthesize(notes, truth, truth(BEATS) + 1, ALIGN_SR);
  const countIn: AlignNote[] = [0, 1, 2, 3].map((start) => ({ start, duration: 0.25, pitch: 42, drum: true }));
  synthesize(countIn, (b) => 2.5 + (b - 4) * PERIOD, 2.5, ALIGN_SR).forEach((v, i) => (audio[i] += v));
  const result = alignScore(audio, notes, BEATS, BPM);
  assert.equal(result.steady, undefined);
  assert.ok(result.tracked, 'the beats were not followed');
  assert.ok(result.beats.every((t) => t !== null));
  assert.ok(worstError(result.beats, truth) < 0.03, `worst error ${worstError(result.beats, truth)}`);
});

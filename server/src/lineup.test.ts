import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chordalShare, resolveLineup } from './lineup';

const summary = (lineup: Parameters<typeof resolveLineup>[0]) =>
  resolveLineup(lineup).map((p) => `${p.def.id}:${p.sources.join('+')}${p.split ? `/${p.split}` : ''}${p.transcribe ? '' : '(mixer only)'}`);

test('no lineup keeps one part per stem', () => {
  assert.deepEqual(summary([]), ['vocals:vocals', 'guitar:guitar', 'piano:piano', 'other:other', 'bass:bass', 'drums:drums']);
});

test('instrumental band: vocal stem becomes lead guitar, leftovers join rhythm guitar', () => {
  assert.deepEqual(summary(['lead_guitar', 'rhythm_guitar', 'bass', 'drums']), [
    'lead_guitar:vocals',
    'rhythm_guitar:guitar+other+piano',
    'bass:bass',
    'drums:drums',
  ]);
});

test('singer plus two guitars splits the guitar stem', () => {
  assert.deepEqual(summary(['vocals', 'lead_guitar', 'rhythm_guitar', 'bass', 'drums']), [
    'vocals:vocals',
    'lead_guitar:guitar/lead',
    'rhythm_guitar:guitar+other+piano/rhythm',
    'bass:bass',
    'drums:drums',
  ]);
});

test('solo piano keeps unclaimed drum and bass audio as mixer-only tracks', () => {
  assert.deepEqual(summary(['piano']), ['piano:piano+other+vocals+guitar', 'drums:drums(mixer only)', 'bass:bass(mixer only)']);
});

test('chordal share tells strummed chords from a melody', () => {
  const chords = [0, 1, 2].flatMap((bar) => [52, 55, 59].map((pitch) => ({ pitch, start: bar, duration: 0.9, velocity: 0.8 })));
  const melody = [67, 69, 71, 72].map((pitch, i) => ({ pitch, start: i * 0.5, duration: 0.45, velocity: 0.9 }));
  assert.ok(chordalShare(chords) > 0.6);
  assert.equal(chordalShare(melody), 0);
});

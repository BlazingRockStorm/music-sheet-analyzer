import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removeOvertones } from './transcribe';

const n = (pitch: number, start: number, velocity: number) => ({ pitch, start, duration: 0.5, velocity });

test('overtones of a louder note are removed, played octaves and separate notes stay', () => {
  const kept = removeOvertones([
    n(40, 0, 0.9), // E2 power chord root
    n(47, 0, 0.8), // fifth: played
    n(52, 0, 0.7), // octave: played
    n(59, 0.01, 0.4), // octave + fifth, quieter, same attack: overtone
    n(64, 0, 0.3), // two octaves, quieter: overtone
    n(64, 1, 0.8), // same pitch later on its own: a real note
    n(71, 0, 0.95), // harmonic interval but louder than the root: keep
  ]);
  assert.deepEqual(
    kept.map((x) => `${x.pitch}@${x.start}`),
    ['40@0', '47@0', '52@0', '71@0', '64@1'],
  );
});

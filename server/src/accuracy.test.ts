import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibrate, estimateAccuracy, expectedCounts, f1 } from './accuracy';

test('the estimate matches the real accuracy on music like that it was calibrated on', () => {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  // Overconfident listener: right only half as often as it believes.
  const listen = (n: number) =>
    Array.from({ length: n }, () => {
      const certainty = 0.05 + 0.95 * random();
      return { certainty, right: random() < certainty / 2 };
    });
  const known = listen(5000);
  const calibration = calibrate(known, known.filter((c) => c.right).length / 0.8);
  const song = listen(3000);
  const kept = song.filter((c) => c.certainty >= 0.4);
  const real = f1({ right: kept.filter((c) => c.right).length, found: kept.length, written: song.filter((c) => c.right).length / 0.8 });
  const estimate = f1(expectedCounts(song.map((c) => c.certainty), 0.4, calibration));
  assert.ok(Math.abs(real - estimate) < 0.04, `real ${real}, estimate ${estimate}`);
});

test('parts without an estimate are left out, and no estimate at all gives nothing', () => {
  assert.equal(estimateAccuracy([{ id: 'piano' }]), undefined);
  const accuracy = estimateAccuracy([{ id: 'piano' }, { id: 'bass', expected: { right: 80, found: 100, written: 100 } }]);
  assert.deepEqual(accuracy, { percent: 80, source: 'estimate', parts: { bass: 80 } });
});

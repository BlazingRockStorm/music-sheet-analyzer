import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Stereo } from './audio';
import { splitByPan, splitGuitars } from './stereo';

test('pan split separates a centred tone from tones panned to the sides', () => {
  const sr = 44100;
  const n = sr * 2;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const centre = 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr);
    const left = 0.3 * Math.sin((2 * Math.PI * 196 * i) / sr);
    const right = 0.3 * Math.sin((2 * Math.PI * 247 * i) / sr);
    l[i] = centre + left + 0.2 * right;
    r[i] = centre + right + 0.2 * left;
  }
  const { centre, sides } = splitByPan([l, r] as Stereo);
  // Correlate each output with each source tone (middle second only, away from the edges).
  const amp = (x: Float32Array, hz: number) => {
    let s = 0;
    let c = 0;
    for (let i = sr / 2; i < (3 * sr) / 2; i++) {
      s += x[i] * Math.sin((2 * Math.PI * hz * i) / sr);
      c += x[i] * Math.cos((2 * Math.PI * hz * i) / sr);
    }
    return Math.hypot(s, c) / (sr / 2);
  };
  const mono = (x: Stereo) => x[0].map((v, i) => (v + x[1][i]) / 2);
  assert.ok(amp(mono(centre), 440) > 0.25, 'centre keeps the centred tone');
  assert.ok(amp(mono(centre), 196) < 0.03 && amp(mono(centre), 247) < 0.03, 'centre drops the panned tones');
  assert.ok(amp(mono(sides), 196) > 0.1 && amp(mono(sides), 247) > 0.1, 'sides keep the panned tones');
  assert.ok(amp(mono(sides), 440) < 0.03, 'sides drop the centred tone');
});

test('guitars mixed to the same place are not split', () => {
  const tone = (hz: number, level: number) => Float32Array.from({ length: 44100 }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / 44100));
  const middle = tone(440, 0.5);
  const both = splitGuitars([middle, middle]);
  assert.equal(both.lead[0], middle);
  assert.equal(both.rhythm[0], middle);
  const side = tone(660, 0.5);
  const left = middle.map((v, i) => v + side[i]);
  assert.notEqual(splitGuitars([left, middle]).rhythm[0], left);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectKey, estimateTempo, keyFromFifths } from './analysis';
import { PARTS, type Note } from './parts';
import { drumBarXml, drumRhythm, notateDrums, type DrumMarks, type DrumPiece } from './drum-notation';
import { useGivenBars } from './pipeline';
import { buildMusicXml, drumBars, makeTimeline, splitDuration, staffEvents, type ScoreSettings } from './score';

const piano = PARTS.find((p) => p.id === 'piano')!;
const vocals = PARTS.find((p) => p.id === 'vocals')!;
const settings: ScoreSettings = { bpm: 120, beatOffset: 0, keyFifths: 0, keyMode: 'major' };
const note = (pitch: number, start: number, duration: number, velocity = 0.8): Note => ({ pitch, start, duration, velocity });

test('splitDuration keeps long values on strong positions', () => {
  assert.deepEqual(splitDuration(0, 16).map((v) => v.type), ['whole']);
  assert.deepEqual(splitDuration(0, 6).map((v) => v.length), [6]);
  // A quarter's worth starting on the "e" of beat 1 is split rather than notated as an off-beat quarter.
  assert.deepEqual(splitDuration(1, 4).map((v) => v.length), [3, 1]);
  assert.equal(splitDuration(3, 13).reduce((s, v) => s + v.length, 0), 13);
});

test('notes are quantized onto a 16th grid and split into piano staves', () => {
  const notes = [note(72, 0.01, 0.2), note(48, 0.0, 1.0), note(76, 0.26, 0.2)];
  const tl = makeTimeline(settings, [{ def: piano, notes }]);
  const treble = staffEvents({ def: piano, notes }, piano.staves[0], tl);
  const bass = staffEvents({ def: piano, notes }, piano.staves[1], tl);
  // 120 BPM -> a 16th is 0.125 s.
  assert.deepEqual(treble, [
    { start: 0, end: 2, pitches: [72] },
    { start: 2, end: 4, pitches: [76] },
  ]);
  assert.deepEqual(bass, [{ start: 0, end: 8, pitches: [48] }]);
});

test('short gaps close up but real rests stay', () => {
  const notes = [note(60, 0, 0.3), note(62, 0.5, 0.2), note(64, 1.5, 0.25)];
  const tl = makeTimeline(settings, [{ def: vocals, notes }]);
  assert.deepEqual(
    staffEvents({ def: vocals, notes }, vocals.staves[0], tl).map((e) => [e.start, e.end]),
    [[0, 4], [4, 6], [12, 14]],
  );
});

test('monophonic parts keep only the loudest note of a chord', () => {
  const notes = [note(60, 0, 0.5, 0.4), note(64, 0, 0.5, 0.9)];
  const tl = makeTimeline(settings, [{ def: vocals, notes }]);
  assert.deepEqual(staffEvents({ def: vocals, notes }, vocals.staves[0], tl)[0].pitches, [64]);
});

test('notes that start before the downbeat get a pickup bar', () => {
  const tl = makeTimeline({ ...settings, beatOffset: 1.5 }, [{ def: vocals, notes: [note(60, 1.0, 0.5)] }]);
  assert.equal(tl.origin, -0.5);
});

test('MusicXML ties notes across bar lines and fills rests', () => {
  const xml = buildMusicXml('Test', [{ def: vocals, notes: [note(67, 1.5, 1.0)] }], settings);
  assert.match(xml, /<measure number="2">/);
  assert.equal(xml.match(/<tie type="start"\/>/g)?.length, 1);
  assert.equal(xml.match(/<tie type="stop"\/>/g)?.length, 1);
  assert.match(xml, /<rest\/><duration>12<\/duration>/);
});

test('key detection finds C major and A minor scales', () => {
  const scale = (pcs: number[], tonicWeight: number[]) =>
    pcs.map((pc, i) => note(60 + pc, i, 1 + tonicWeight[i]));
  assert.equal(detectKey(scale([0, 2, 4, 5, 7, 9, 11], [3, 0, 2, 0, 2, 0, 0])).name, 'C major');
  assert.equal(detectKey(scale([9, 11, 0, 2, 4, 5, 7], [3, 0, 2, 0, 2, 0, 0])).name, 'A minor');
  assert.equal(keyFromFifths(-3, 'major').name, 'Eb major');
  assert.equal(keyFromFifths(3, 'minor').name, 'F# minor');
});

test('tempo estimation locks onto a click track', () => {
  const sr = 22050;
  const bpm = 96;
  const audio = new Float32Array(sr * 20);
  const beat = (60 / bpm) * sr;
  for (let b = 0; b * beat < audio.length; b++) {
    const start = Math.round(0.3 * sr + b * beat);
    const accent = b % 4 === 0;
    for (let i = 0; i < 2000 && start + i < audio.length; i++) {
      const env = Math.exp(-i / 300);
      audio[start + i] += env * (accent ? Math.sin((2 * Math.PI * 60 * i) / sr) : 0.5 * Math.sin((2 * Math.PI * 2000 * i) / sr));
    }
  }
  const tempo = estimateTempo(audio, sr);
  assert.equal(tempo.bpm, bpm);
  const measureSec = (4 * 60) / bpm;
  const phaseError = (((tempo.beatOffset - 0.3) % measureSec) + measureSec) % measureSec;
  assert.ok(Math.min(phaseError, measureSec - phaseError) < 0.03, `downbeat off by ${phaseError}s`);
});

/** Synthetic drum loop: kick on 1 and 3, snare (330 Hz body + noise) on 2 and 4, closed hi-hat on every eighth. */
function drumLoop(bpm: number, seconds: number, sr = 22050): Float32Array {
  const audio = new Float32Array(sr * seconds);
  const beat = (60 / bpm) * sr;
  const hit = (at: number, freq: number, amp: number, decay: number, noise = false) => {
    for (let i = 0; i < 3000 && at + i < audio.length; i++) {
      const env = amp * Math.exp(-i / decay);
      audio[at + i] += env * (noise ? Math.random() * 2 - 1 : Math.sin((2 * Math.PI * freq * i) / sr));
    }
  };
  for (let b = 0; b * beat < audio.length; b++) {
    const at = Math.round(0.5 * sr + b * beat);
    if (b % 2 === 0) hit(at, 55, 1, 600);
    else {
      hit(at, 330, 0.6, 300);
      hit(at, 0, 0.6, 400, true);
    }
    hit(at, 0, 0.15, 60, true);
    hit(Math.round(at + beat / 2), 0, 0.15, 60, true);
  }
  return audio;
}

test('slow songs with eighth-note hi-hats are not doubled', () => {
  assert.equal(estimateTempo(drumLoop(78, 30), 22050).bpm, 78);
});

test('fast songs keep their tempo', () => {
  assert.equal(estimateTempo(drumLoop(160, 30), 22050).bpm, 160);
});

test('a tempo hint fixes the BPM and still finds the downbeat', () => {
  const tempo = estimateTempo(drumLoop(78, 30), 22050, 78);
  assert.equal(tempo.bpm, 78);
  const measureSec = (4 * 60) / 78;
  // Kick on 1 and 3 makes beats 1 and 3 indistinguishable, so compare modulo half a bar.
  const half = measureSec / 2;
  const err = (((tempo.beatOffset - 0.5) % half) + half) % half;
  assert.ok(Math.min(err, half - err) < 0.03, `downbeat off by ${err}s`);
});

test('transcribed drums are written like the ones copied from a book: beamed, hands stem up, feet stem down', () => {
  const drums = PARTS.find((p) => p.id === 'drums')!;
  const hit = (pitch: number, eighth: number) => note(pitch, eighth * 0.25, 0.1); // 120 BPM
  const eighths = Array.from({ length: 8 }, (_, i) => hit(42, i));
  const xml = buildMusicXml('Beat', [{ def: drums, notes: [...eighths, hit(38, 2), hit(38, 6), hit(36, 0), hit(36, 4)] }], settings);
  assert.deepEqual([...xml.matchAll(/<beam number="1">(\w+)/g)].map((m) => m[1]), ['begin', 'continue', 'continue', 'end', 'begin', 'continue', 'continue', 'end']);
  assert.equal(xml.match(/<stem>down/g)?.length, 2);
  assert.match(xml, /<sign>percussion<\/sign>/);

  // Everything hit at once: the kick stays although the hands are full.
  const crowded = buildMusicXml('Hit', [{ def: drums, notes: [49, 42, 38, 50, 36].map((p) => hit(p, 0)) }], settings);
  assert.equal(crowded.match(/<stem>down/g)?.length, 1);
  assert.match(crowded, /<notehead smufl="noteheadXOrnate">x/);
});

test('a printed drum bar keeps its hi-hat signs, rests, beams and ties', () => {
  const marks: DrumMarks = {
    plainHats: new Set(), held: new Set(), oneVoice: new Set(), crescendo: new Map(), long: new Set(), doubleBars: new Set(),
    fermatas: new Set(), alternatives: new Set(), noAccent: new Map(), flams: new Map(), tacet: new Map([[1, [{ piece: 'S', at: 7 }]]]), plus: new Map(), plainOpen: new Set(), cups: new Set(), ghosts: new Map(), circledOpen: new Set(),
    graceOpen: new Map(), silent: new Map(), lengths: new Map(),
  };
  const hits = (text: string) => text.split(' ').map((t) => ({ piece: t.replace(/\d+/, '') as DrumPiece, at: Number(/\d+/.exec(t)![0]) }));
  const bar = hits('C0 HO2 HC4 S4 HO6 HC8 HO14 K0 K10');
  const [first] = notateDrums([{ number: 1, pass: 1, hits: bar }, { number: 2, pass: 1, hits: bar }], marks);

  const feet = drumRhythm(first.notes.filter((n) => n.piece === 'K')).map((i) => `${i.notes.length ? 'n' : 'r'}${i.at}:${i.length}`);
  assert.deepEqual(feet, ['n0:4', 'r4:4', 'r8:2', 'n10:2', 'r12:4']);
  const hands = drumRhythm(first.notes.filter((n) => n.piece !== 'K')).map((i) => `${i.at}:${i.length}:${i.beams?.join('+') ?? ''}`);
  assert.deepEqual(hands, ['0:2:begin', '2:2:end', '4:2:begin', '6:1:continue+begin', '7:1:end+end', '8:4:', '12:2:', '14:2:']);
  const hats = first.notes.filter((n) => n.sign).map((n) => `${n.at}${n.sign}${n.tieFrom ?? ''}`);
  assert.deepEqual(hats, ['2otrue', '4+', '6otrue', '8+', '14o']); // the next bar starts with a crash: nothing to tie to
  assert.equal(first.notes.find((n) => n.at === 7)?.tacet, true);

  assert.match(drumBarXml(first), /<unpitched><display-step>A<\/display-step><display-octave>5<\/display-octave>.*?<notehead smufl="noteheadXOrnate">x<\/notehead>.*?<accent/);
});

test('the triplet grid splits eighths in three and keeps plain eighths plain', () => {
  const triplets: ScoreSettings = { ...settings, subdivision: 6 };
  const beat = 60 / settings.bpm;
  const at = (pitch: number, beats: number) => note(pitch, settings.beatOffset + beats * beat, 0.05);
  const drums = PARTS.find((p) => p.id === 'drums')!;
  // Shuffle: the third part of each eighth, then two plain eighths.
  const xml = buildMusicXml('Shuffle', [{ def: drums, notes: [0, 1 / 3, 1 / 2, 5 / 6, 1, 1.5].map((b) => at(42, b)) }], triplets);
  assert.match(xml, /<divisions>6</);
  const hands = xml.split('<backup>')[0];
  const values = [...hands.matchAll(/<unpitched>.*?<duration>(\d+)<\/duration>.*?<type>(\w+)<\/type>(<time-modification>)?/g)].map((m) => `${m[1]}${m[2]}${m[3] ? '*' : ''}`);
  assert.deepEqual(values, ['2eighth*', '116th*', '2eighth*', '116th*', '3eighth', '3eighth']);
  assert.deepEqual([...hands.matchAll(/<tuplet type="(\w+)"/g)].map((m) => m[1]), ['start', 'stop', 'start', 'stop']);

  // A note that merely ends inside an eighth makes no triplet.
  assert.doesNotMatch(buildMusicXml('x', [{ def: PARTS.find((p) => p.id === 'bass')!, notes: [note(40, settings.beatOffset, beat * 0.8)] }], triplets), /<tuplet/);

  // Whatever the notes, every voice fills its bar exactly.
  const bass = PARTS.find((p) => p.id === 'bass')!;
  for (let seed = 1; seed < 40; seed++) {
    const notes = Array.from({ length: 9 }, (_, i) => note(40 + i, settings.beatOffset + (((i * 7 * seed) % 24) / 6) * beat, (((i * seed) % 11) + 1) * 0.07));
    for (const def of [bass, drums]) {
      const own = def === bass ? notes : notes.map((n, i) => ({ ...n, pitch: [36, 38, 42][i % 3] }));
      for (const measure of buildMusicXml('x', [{ def, notes: own }], triplets).match(/<measure.*?<\/measure>/g)!) {
        for (const voice of measure.split(/<backup>.*?<\/backup>/)) {
          const sum = [...voice.matchAll(/<note>(?!<chord)(?:(?!<\/note>).)*?<duration>(\d+)/g)].reduce((s, m) => s + Number(m[1]), 0);
          assert.equal(sum, 24);
          assert.equal(voice.match(/type="start" bracket/g)?.length, voice.match(/type="stop" bracket/g)?.length);
        }
      }
    }
  }
});

test('swung sixteenths are written straight, and a two-beat bar moves the bar lines after it', () => {
  const beat = 60 / settings.bpm;
  const drums = PARTS.find((p) => p.id === 'drums')!;
  const bass = PARTS.find((p) => p.id === 'bass')!;
  const at = (pitch: number, beats: number) => note(pitch, settings.beatOffset + beats * beat, 0.05);
  const swung = buildMusicXml('Swing', [{ def: drums, notes: [0, 1 / 3, 1 / 2, 5 / 6, 1].map((b) => at(42, b)) }], { ...settings, swing: true });
  const hands = [...swung.split('<backup>')[0].matchAll(/<unpitched>.*?<duration>(\d+)/g)].map((m) => m[1]);
  assert.deepEqual(hands, ['1', '1', '1', '1', '4']);

  // Downbeats at 0 and 4, a short bar from 8 to 10, then 10 and 14.
  const downbeats = [0, 4, 8, 10, 14];
  const short: ScoreSettings = { ...settings, shortBars: [settings.beatOffset + 9 * beat], firstBar: 3 };
  for (const [def, pitch] of [[bass, 40], [drums, 36]] as const) {
    const measures = buildMusicXml('Short', [{ def, notes: downbeats.map((b) => at(pitch, b)) }], short).match(/<measure.*?<\/measure>/g)!;
    assert.deepEqual(measures.map((m) => /number="(\d+)"/.exec(m)![1]), ['3', '4', '5', '6', '7']);
    assert.deepEqual(measures.map((m) => /<beats>(\d)/.exec(m)?.[1]), ['4', undefined, '2', '4', undefined]);
    for (const [i, m] of measures.entries()) {
      const voice = m.split(/<backup>.*?<\/backup>/).at(-1)!;
      assert.match(/<note>.*?<\/note>/.exec(voice)![0], /<pitch>|<unpitched>/, `bar ${i} starts with its note`);
      const total = [...voice.matchAll(/<duration>(\d+)/g)].reduce((s, d) => s + Number(d[1]), 0);
      assert.equal(total, i === 2 ? 8 : 16);
    }
  }
});

test('bars the user supplied replace only their own parts, and a supplied rest silences the bar', () => {
  // 120 BPM: a bar lasts 2 s. Bar 2 has no drums, bar 4 is one splash.
  const hits = [0, 2, 3, 4, 6.5].map((t) => note(42, t, 0.1));
  const analysis = useGivenBars({
    title: 'Given',
    parts: [{ id: 'drums', notes: hits }, { id: 'bass', notes: [note(40, 2, 1)] }],
    given: [
      { start: 2, end: 4, drums: [{ number: 2, notes: [] }], parts: [{ id: 'drums', notes: [] }] },
      { start: 6, end: 8, drums: [{ number: 4, oneVoice: true, notes: [{ at: 0, piece: 'SP', accent: true }] }], parts: [{ id: 'drums', notes: [note(55, 6, 0.1)] }] },
    ],
  });
  assert.deepEqual(analysis.parts[0].notes.map((n) => [n.start, n.pitch]), [[0, 42], [4, 42], [6, 55]]);
  assert.equal(analysis.parts[1].notes.length, 1);
  const drums = PARTS.find((p) => p.id === 'drums')!;
  const measures = buildMusicXml('Given', [{ def: drums, notes: analysis.parts[0].notes }], settings, undefined, undefined, analysis.given).match(/<measure.*?<\/measure>/g)!;
  assert.deepEqual(measures.map((m) => m.match(/<unpitched>/g)?.length ?? 0), [1, 0, 1, 1]);
  // As printed: an accented heavy x on the second ledger line, stem down, in a voice of its own.
  assert.match(measures[3], /<display-step>C<\/display-step><display-octave>6<.*?<stem>down<\/stem><notehead smufl="noteheadXOrnate">x<.*?<accent/);
  assert.doesNotMatch(measures[3], /<backup>/);
});

test('a supplied bar may hold an eighth-note triplet on a grid of sixteenths', () => {
  const thirds = [12, 12 + 4 / 3, 12 + 8 / 3];
  const drums = PARTS.find((p) => p.id === 'drums')!;
  const given = [{ start: 0, drums: [{ number: 1, notes: thirds.map((at) => ({ at, piece: 'HC' as const })) }] }];
  const xml = buildMusicXml('Triplet', [{ def: drums, notes: [note(42, 1.5, 0.1), note(36, 2, 0.1)] }], settings, undefined, undefined, given);
  assert.match(xml, /<divisions>12</);
  const [first, second] = xml.match(/<measure.*?<\/measure>/g)!;
  const hands = first.split('<backup>')[0];
  assert.deepEqual([...hands.matchAll(/<duration>(\d+)/g)].map((m) => Number(m[1])), [24, 12, 4, 4, 4]);
  assert.deepEqual([...hands.matchAll(/<beam number="1">(\w+)/g)].map((m) => m[1]), ['begin', 'continue', 'end']);
  assert.deepEqual([...hands.matchAll(/<tuplet type="(\w+)"/g)].map((m) => m[1]), ['start', 'stop']);
  for (const voice of [hands, ...second.split(/<backup>.*?<\/backup>/)]) assert.equal([...voice.matchAll(/<duration>(\d+)/g)].reduce((s, m) => s + Number(m[1]), 0), 48);
});

test('a beat of two sixteenth triplets is beamed in threes, in one voice under a hairpin', () => {
  const notes = [0, 1, 2, 3, 4, 5].map((i) => ({ at: 12 + (i * 2) / 3, piece: 'R' as const }));
  const xml = drumBarXml({ number: 13, notes, oneVoice: true, crescendo: 12 }, 4, 3);
  assert.doesNotMatch(xml, /<backup>/);
  assert.deepEqual([...xml.matchAll(/<duration>(\d+)/g)].map((m) => Number(m[1])), [24, 12, 2, 2, 2, 2, 2, 2]);
  for (const level of [1, 2]) assert.deepEqual([...xml.matchAll(new RegExp(`<beam number="${level}">(\\w+)`, 'g'))].map((m) => m[1]), ['begin', 'continue', 'end', 'begin', 'continue', 'end']);
  assert.deepEqual([...xml.matchAll(/<tuplet type="(\w+)"/g)].map((m) => m[1]), ['start', 'stop', 'start', 'stop']);
  assert.deepEqual([...xml.matchAll(/<wedge type="(\w+)"/g)].map((m) => m[1]), ['crescendo', 'stop']);
});

test('every drum sits and looks as in the drum key', () => {
  const key: [DrumPiece, string, string][] = [
    ['HF', 'D4', '<notehead>x'], ['K', 'F4', ''], ['F', 'A4', ''], ['S', 'C5', ''], ['T', 'D5', ''], ['H', 'E5', ''], ['R', 'F5', '<notehead>x'], ['HC', 'G5', '<notehead>x'],
    ['C', 'A5', '<notehead smufl="noteheadXOrnate">x'], ['CC', 'B5', '<notehead smufl="noteheadXOrnate">x'], ['SP', 'C6', '<notehead smufl="noteheadXOrnate">x'], ['CH', 'C6', '<notehead smufl="noteheadXOrnateEllipse">circle-x'],
  ];
  const drawn = (note: Parameters<typeof drumRhythm>[0][number]) => {
    const xml = drumBarXml({ number: 1, notes: [note], oneVoice: true });
    const [, step, octave] = /<unpitched><display-step>(\w)<\/display-step><display-octave>(\d)/.exec(xml)!;
    return [step + octave, /<notehead[^>]*>[\w-]+/.exec(xml)?.[0] ?? ''];
  };
  for (const [piece, place, head] of key) assert.deepEqual(drawn({ at: 0, piece }), [place, head], piece);
  assert.deepEqual(drawn({ at: 0, piece: 'R', cup: true }), ['F5', '<notehead filled="yes">diamond']);
  // The foot is written with the kick, below.
  assert.match(drumBarXml({ number: 1, notes: [{ at: 0, piece: 'HF' }] }).split('<backup>')[1], /<stem>down/);
});

test('a printed bar of two beats is written as 2/4 and the bars after it move up', () => {
  const part = { def: PARTS.find((p) => p.id === 'bass')!, notes: [0, 4, 6].map((beat): Note => ({ pitch: 40, start: beat / 2, duration: 0.5, velocity: 0.7, copied: true })) };
  const settings: ScoreSettings = { bpm: 120, beatOffset: 0, keyFifths: 0, keyMode: 'major', shortBars: [2.2] };
  const drums = [{ number: 34, notes: [] }, { number: 35, notes: [], beats: 2 as const }, { number: 36, notes: [] }];
  const bars = buildMusicXml('t', [part], settings, makeTimeline(settings, [part]), { drums }).split('<measure ').slice(1);
  assert.deepEqual(bars.map((b) => /number="(\d+)"/.exec(b)![1]), ['34', '35', '36']);
  assert.deepEqual(bars.map((b) => /<beats>(\d)/.exec(b)?.[1]), ['4', '2', '4']);
  for (const [bar, length] of [[bars[0], 16], [bars[1], 8], [bars[2], 16]] as const) {
    assert.match(bar, /<pitch>/);
    assert.equal([...bar.matchAll(/<duration>(\d+)/g)].reduce((s, m) => s + Number(m[1]), 0), length);
  }
});

test('transcribed hits on sixths of a beat are written as two triplets, sixteenths are not', () => {
  const part = (hits: number[]) => ({ def: PARTS.find((p) => p.id === 'drums')!, notes: [0, ...hits].map((beat): Note => ({ pitch: 42, start: beat * 0.75, duration: 0.1, velocity: 0.5 })) });
  const at = (hits: number[], swing: boolean) => {
    const settings: ScoreSettings = { bpm: 80, beatOffset: 0, keyFifths: 0, keyMode: 'major', swing };
    return drumBars(part(hits), makeTimeline(settings, [part(hits)]))[0].notes.map((n) => Math.round(n.at * 100) / 100);
  };
  assert.deepEqual(at([3.13, 3.33, 3.63], true), [0, 12.67, 13.33, 14.67]);
  assert.deepEqual(at([3, 3.32, 3.5, 3.82], true), [0, 12, 13, 14, 15]);
  assert.deepEqual(at([3, 3.25, 3.5, 3.75], false), [0, 12, 13, 14, 15]);
});

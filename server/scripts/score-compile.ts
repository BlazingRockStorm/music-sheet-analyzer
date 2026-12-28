/**
 * Compiles a hand-copied bandscore (training_data/<song>/score.txt) into training labels.
 *
 * Checks that every written bar is complete, unrolls the repeats, and writes next to it:
 *   labels.json   every note in played order, in beats (audio alignment turns beats into seconds)
 *   score.mid     the same notes, to check the copy by ear
 *
 *   npx tsx scripts/score-compile.ts ../training_data/<song>
 *
 * The score syntax is described in training_data/README.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import tonejsMidi from '@tonejs/midi';
import { keyFromFifths } from '../src/analysis';
import { notateDrums, type DrumMarks, type DrumPiece } from '../src/drum-notation';

const { Midi } = tonejsMidi;

const BAR = 16;
/** A bar of 2/4 among bars of 4/4. */
const SHORT_BAR = 8;
const UNITS_PER_BEAT = 4;
const EPS = 1e-6;
const DRUM_KEYS: Record<string, number> = { K: 36, S: 38, HC: 42, HO: 46, F: 43, T: 47, H: 50, C: 49, R: 51, SP: 55, HF: 44, CC: 57, CH: 52 };
const DRUM_GRIDS: Record<string, number[]> = { q: [0, 4, 8, 12], e: [0, 2, 4, 6, 8, 10, 12, 14] };
/** "t12": an eighth-note triplet that fills the beat starting at 12; "tt12": two triplets of sixteenths. */
const tripletFrom = (text: string) => {
  const [, two, at] = /^t(t?)(\d+)$/.exec(text) ?? [];
  const count = two ? 6 : 3;
  return at && Number(at) % UNITS_PER_BEAT === 0 ? Array.from({ length: count }, (_, i) => Number(at) + (i * UNITS_PER_BEAT) / count) : [NaN];
};
const GUITAR: Record<string, number> = { 6: 40, 5: 45, 4: 50, 3: 55, 2: 59, 1: 64 };
const BASS: Record<string, number> = { E: 28, A: 33, D: 38, G: 43 };
/** Semitones above the open string for a natural harmonic touched at this fret. */
const HARMONIC: Record<string, number> = { 3: 31, 4: 28, 5: 24, 7: 19, 12: 12 };
const SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const PROGRAMS: Record<string, number> = { bass: 34, guitar1: 30, guitar2: 29, keyboard: 4, vocal: 53 };

interface Event {
  start: number;
  length: number;
  kind: 'note' | 'dead' | 'tie';
  pitches: number[];
}
interface Label {
  start: number;
  duration: number;
  pitch: number;
  bar: number;
  uncertain?: true;
}
/** `first` is what the first pass plays; `later` holds what replaces it from a given pass on ("@2", "@3", ...). */
interface Bar {
  first: string;
  later: Map<number, string>;
}
const textOf = (bar: Bar, pass: number) => bar.later.get(Math.max(...[...bar.later.keys()].filter((from) => from <= pass))) ?? bar.first;
interface Part {
  defs: Map<string, string>;
  bars: Map<number, Bar>;
}

const fail = (where: string, message: string): never => {
  throw new Error(`${where}: ${message}`);
};

function range(text: string): number[] {
  const [from, to = from] = text.split('-').map(Number);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function scientificPitch(text: string): number | undefined {
  const m = /^([A-G])([#b]?)(\d)$/.exec(text);
  if (!m) return undefined;
  return (Number(m[3]) + 1) * 12 + SEMITONE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}

function pitchOf(part: string, text: string): number | undefined {
  if (part === 'bass') {
    const m = /^([EADG])(\d+)$/.exec(text);
    return m ? BASS[m[1]] + Number(m[2]) : undefined;
  }
  if (part.startsWith('guitar')) {
    const m = /^([1-6])-(h?)(\d+)(?:\^(\d))?$/.exec(text);
    if (!m) return undefined;
    const above = m[2] ? HARMONIC[m[3]] : Number(m[3]);
    return above === undefined ? undefined : GUITAR[m[1]] + above + Number(m[4] ?? 0);
  }
  return scientificPitch(text);
}

function parseLength(text: string | undefined): number {
  if (text === undefined) return 2;
  const [a, b = '1'] = text.split('/');
  return Number(a) / Number(b);
}

/** One voice of a melodic bar. `previous` is the chord "/" repeats, carried across bars. */
function parseVoice(where: string, part: string, defs: Map<string, string>, text: string, previous: number[], bar: number) {
  const events: Event[] = [];
  let at = 0;
  let last = previous;
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const [body, lengthText] = token.split(':');
    const length = parseLength(lengthText);
    if (!(length > 0)) fail(where, `bad length in "${token}"`);
    if (body === 'x') events.push({ start: at, length, kind: 'dead', pitches: [] });
    else if (body.startsWith('~')) {
      const own = body.slice(1);
      const pitches = own ? (defs.get(own) ?? own).split(',').map((raw) => pitchOf(part, raw) ?? fail(where, `unknown note "${token}"`)) : [];
      events.push({ start: at, length, kind: 'tie', pitches });
      if (pitches.length) last = pitches;
    } else if (body !== 'r') {
      if (body !== '/') {
        const pitches = new Set<number>();
        for (const raw of (defs.get(body) ?? body).split(',')) {
          const doubled = raw.endsWith('+');
          const pitch = pitchOf(part, doubled ? raw.slice(0, -1) : raw) ?? fail(where, `unknown note "${raw}"`);
          pitches.add(pitch);
          if (doubled) pitches.add(pitch - 12);
        }
        last = [...pitches];
      }
      if (last.length === 0) fail(where, '"/" has nothing to repeat');
      events.push({ start: at, length, kind: 'note', pitches: last });
    }
    at += length;
  }
  if (Math.abs(at - bar) > EPS) fail(where, `bar lasts ${at} units instead of ${bar}`);
  return { events, last };
}

function parseDrums(where: string, text: string, bar: number): Map<string, Set<number>> {
  const hits = new Map<string, Set<number>>();
  if (text === 'r') return hits;
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const m = /^([+-]?)([A-Z]+):(.+)$/.exec(token) ?? fail(where, `bad token "${token}"`);
    if (!DRUM_KEYS[m[2]]) fail(where, `unknown drum "${m[2]}"`);
    const set = hits.get(m[2]) ?? new Set<number>();
    hits.set(m[2], set);
    for (const position of DRUM_GRIDS[m[3]] ?? m[3].split(',').flatMap((p) => (p.startsWith('t') ? tripletFrom(p) : [Number(p)]))) {
      if (!(position >= 0 && position < bar)) fail(where, `bad position in "${token}"`);
      if (m[1] === '-') {
        if (!set.delete(position)) fail(where, `"${token}" removes a hit that is not there`);
      } else if (set.has(position)) fail(where, `"${token}" repeats a hit`);
      else set.add(position);
    }
  }
  return hits;
}

/** How the drum staff is printed, where it does not follow from the hits: "name: 7-9 38@12 11@S7". */
function parseDrumMarks(lines: string[]): DrumMarks {
  const left = new Map(lines.map((l) => l.split(/:\s*/, 2) as [string, string]));
  const take = (name: string) => {
    const items = (left.get(name) ?? '').split(/\s+/).filter(Boolean);
    left.delete(name);
    return items.map((item) => {
      const m = /^([\d-]+)(?:@(\S+))?$/.exec(item) ?? fail(`drum_marks ${name}`, `cannot read "${item}"`);
      return { bars: range(m[1]), at: m[2]?.split(',') ?? [] };
    });
  };
  const bars = (name: string) => new Set(take(name).flatMap((i) => i.bars));
  const positions = (name: string) => new Map(take(name).flatMap((i) => i.bars.map((b): [number, number[]] => [b, i.at.length ? i.at.map(Number) : DRUM_GRIDS.e])));
  const pieces = (name: string) =>
    new Map(take(name).map((i) => [i.bars[0], i.at.map((a) => ({ piece: a.replace(/\d+$/, '') as DrumPiece, at: Number(/\d+$/.exec(a)?.[0]) }))]));
  const marks: DrumMarks = {
    plainHats: bars('plain_hats'),
    held: bars('held'),
    long: bars('long'),
    oneVoice: bars('one_voice'),
    crescendo: positions('crescendo'),
    doubleBars: bars('double_bar'),
    fermatas: bars('fermata'),
    alternatives: bars('2x'),
    noAccent: positions('no_accent'),
    flams: positions('flam'),
    tacet: pieces('tacet'),
    plus: positions('plus'),
    plainOpen: bars('plain_open'),
    cups: bars('cup'),
    ghosts: positions('ghost'),
    circledOpen: bars('circled_open'),
    graceOpen: positions('grace_open'),
    silent: pieces('silent'),
    lengths: new Map(
      take('length').flatMap((i) => i.bars.map((b): [number, { at: number; length: number }[]] => [b, i.at.map((a) => ({ at: Number(a.split('/')[0]), length: Number(a.split('/')[1]) }))])),
    ),
  };
  if (left.size) fail('drum_marks', `unknown mark "${[...left.keys()][0]}"`);
  return marks;
}

function parseScore(text: string) {
  const sections = new Map<string, string[]>();
  let current: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('# ')) continue;
    const header = /^\[(\w+)\]$/.exec(line);
    if (header) sections.set(header[1], (current = []));
    else current.push(line);
  }
  const song: Record<string, string> = Object.fromEntries((sections.get('song') ?? []).map((l) => l.split(/:\s*/, 2)));
  const uncertain = (sections.get('uncertain') ?? []).map((l) => {
    const m = /^(\w+) ([\d,-]+): (.+)$/.exec(l) ?? fail('uncertain', `cannot read "${l}"`);
    return { part: m[1], bars: m[2].split(',').flatMap(range), reason: m[3] };
  });

  const parts = new Map<string, Part>();
  for (const [name, lines] of sections) {
    if (['song', 'uncertain', 'drum_marks', 'sections'].includes(name)) continue;
    const part: Part = { defs: new Map(), bars: new Map() };
    parts.set(name, part);
    const defined = new Set<string>();
    for (const line of lines) {
      const where = `${name}: "${line}"`;
      let m: RegExpExecArray | null;
      if ((m = /^include (\w+)$/.exec(line))) {
        for (const [k, v] of parts.get(m[1])?.defs ?? fail(where, 'unknown part')) part.defs.set(k, v);
      } else if ((m = /^def (\w+) = (.+)$/.exec(line))) part.defs.set(m[1], m[2]);
      else if ((m = /^(\d+)(?:@(\d+))?: (.+)$/.exec(line))) {
        const n = Number(m[1]);
        const base = part.bars.get(n);
        if (m[2]) {
          if (!base) fail(where, 'the first pass must come before the later ones');
          base!.later.set(Number(m[2]), /^[+-]/.test(m[3]) ? `${base!.first} ${m[3]}` : m[3]);
        } else part.bars.set(n, { first: m[3], later: new Map() });
      } else if ((m = /^([\d-]+)(?:@(\d+))? = (?:(\w+):)?([\d-]+)((?: [+-]\S+)*)$/.exec(line))) {
        const targets = range(m[1]);
        const sources = range(m[4]);
        const from = m[3] ? parts.get(m[3]) ?? fail(where, 'unknown part') : part;
        if (sources.length !== targets.length && sources.length !== 1) fail(where, 'ranges differ in length');
        targets.forEach((target, i) => {
          const source = from.bars.get(sources[sources.length === 1 ? 0 : i]) ?? fail(where, 'source bar is not defined yet');
          if (m![2]) (part.bars.get(target) ?? fail(where, 'the first pass must come before the later ones')).later.set(Number(m![2]), source.first);
          else part.bars.set(target, { first: source.first + m![5], later: new Map(m![5] ? [] : source.later) });
        });
      } else fail(where, 'cannot read this line');
      const [key, bars, pass = ''] = /^([\d-]+)(@\d+)?/.exec(line) ?? [];
      if (key && name !== 'chords') {
        for (const n of range(bars)) {
          const id = `${n}${pass}`;
          if (defined.has(id)) fail(where, `bar ${id} is written twice`);
          defined.add(id);
        }
      }
    }
  }
  const printedSections = new Map(
    (sections.get('sections') ?? []).map((l) => {
      const m = /^(\d+): (.+) (intro|verse|pre-chorus|chorus|interlude|bridge|outro)$/.exec(l) ?? fail('sections', `cannot read "${l}"`);
      return [Number(m[1]), { name: m[2], kind: m[3] }];
    }),
  );
  return { song, uncertain, parts, sections: printedSections, marks: parseDrumMarks(sections.get('drum_marks') ?? []) };
}

function compile(dir: string) {
  const info = JSON.parse(readFileSync(join(dir, 'info.json'), 'utf8')) as { title: string; artist: string };
  const { song, uncertain, parts, sections, marks } = parseScore(readFileSync(join(dir, 'score.txt'), 'utf8'));
  const order = song.play.split(/\s+/).flatMap(range);
  const tempo = Number(song.tempo);
  const short = new Set((song.short_bars ?? '').split(/\s+/).filter(Boolean).flatMap(range));
  const lengthOf = (bar: number) => (short.has(bar) ? SHORT_BAR : BAR);
  /** Where each played bar starts, in units; one more entry for the end. */
  const origins = [0];
  for (const bar of order) origins.push(origins.at(-1)! + lengthOf(bar));
  const totalBeats = origins.at(-1)! / UNITS_PER_BEAT;
  const signatures = Array.from({ length: 13 }, (_, i) => i - 6).flatMap((f) => [keyFromFifths(f, 'major'), keyFromFifths(f, 'minor')]);
  const key = song.key ? (signatures.find((k) => k.name === song.key) ?? fail('song', `unknown key "${song.key}", write it like "B major"`)) : undefined;
  const seen = new Map<number, number>();
  const played = order.map((bar) => {
    seen.set(bar, (seen.get(bar) ?? 0) + 1);
    return { bar, pass: seen.get(bar)! };
  });
  const begins = order.flatMap((bar, i) => (sections.has(bar) ? [{ ...sections.get(bar)!, start: origins[i] / UNITS_PER_BEAT }] : []));
  const playedSections = begins.map((s, i) => ({ ...s, end: begins[i + 1]?.start ?? totalBeats }));
  const drums = parts.get('drums');
  const drumBars =
    drums &&
    notateDrums(
      played.map(({ bar, pass }) => {
        const written = drums.bars.get(bar);
        const text = written ? textOf(written, pass) : '';
        const hits = [...parseDrums(`drums bar ${bar}`, text, lengthOf(bar))].flatMap(([piece, at]) => [...at].map((a) => ({ piece: piece as DrumPiece, at: a })));
        return { number: bar, pass, hits, ...(short.has(bar) ? { beats: 2 as const } : {}) };
      }),
      marks,
    );
  const chords = parts.get('chords');
  parts.delete('chords');

  const labels: Record<string, Label[]> = {};
  /** Which bars each part is written in: a part may be left out of a bar, which is not the same as resting there. */
  const written = Object.fromEntries([...parts].map(([name, part]) => [name, [...part.bars.keys()].sort((a, b) => a - b)]));
  const dead: Record<string, { start: number; bar: number }[]> = {};
  const warnings = new Set<string>();
  for (const [name, part] of parts) {
    const isUncertain = (bar: number) => uncertain.some((u) => u.part === name && u.bars.includes(bar));
    const notes: Label[] = (labels[name] = []);
    const previous: number[][] = [];
    played.forEach(({ bar, pass }, index) => {
      const written = part.bars.get(bar);
      if (!written) return;
      const text = textOf(written, pass);
      const where = `${name} bar ${bar}${pass > 1 ? ` (pass ${pass})` : ''}`;
      const origin = origins[index];
      const add = (start: number, length: number, pitch: number) =>
        notes.push({
          start: (origin + start) / UNITS_PER_BEAT,
          duration: length / UNITS_PER_BEAT,
          pitch,
          bar,
          ...(isUncertain(bar) ? { uncertain: true as const } : {}),
        });
      if (name === 'drums') {
        for (const [drum, positions] of parseDrums(where, text, lengthOf(bar))) for (const p of positions) add(p, 1, DRUM_KEYS[drum]);
        return;
      }
      text.split(' & ').forEach((voice, v) => {
        const parsed = parseVoice(where, name, part.defs, voice, previous[v] ?? [], lengthOf(bar));
        previous[v] = parsed.last;
        for (const e of parsed.events) {
          const at = (origin + e.start) / UNITS_PER_BEAT;
          if (e.kind === 'dead') (dead[name] ??= []).push({ start: at, bar });
          else if (e.kind === 'note') for (const p of e.pitches) add(e.start, e.length, p);
          else {
            const held = notes.filter((n) => Math.abs(n.start + n.duration - at) < EPS && (!e.pitches.length || e.pitches.includes(n.pitch)));
            for (const n of held) n.duration += e.length / UNITS_PER_BEAT;
            if (!held.length) {
              if (!e.pitches.length) warnings.add(`${where}: tie from a rest`);
              for (const p of e.pitches) add(e.start, e.length, p);
            }
          }
        }
      });
    });
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    for (const n of notes) {
      n.start = Number(n.start.toFixed(4));
      n.duration = Number(n.duration.toFixed(4));
    }
  }

  for (const [bar, { first }] of chords?.bars ?? []) {
    const roots = first.split(' ').map((c) => (SEMITONE[c[0]] + (c[1] === '#' ? 1 : 0)) % 12);
    const index = order.indexOf(bar);
    roots.forEach((root, i) => {
      const beat = origins[index] / UNITS_PER_BEAT + (i * 4) / roots.length;
      for (const name of ['bass', 'guitar1']) {
        const at = labels[name]?.filter((n) => Math.abs(n.start - beat) < EPS);
        if (at?.length && Math.min(...at.map((n) => n.pitch)) % 12 !== root)
          warnings.add(`${name} bar ${bar}: lowest note on beat ${1 + (i * 4) / roots.length} is not the root of ${first.split(' ')[i]}`);
      }
    });
  }

  writeFileSync(
    join(dir, 'labels.json'),
    JSON.stringify({ title: info.title, artist: info.artist, tempo, ...(key ? { key } : {}), barStarts: origins.slice(0, -1).map((o) => o / UNITS_PER_BEAT), totalBeats, sections: playedSections, bars: played.map((p) => p.bar), uncertain, written, parts: labels, dead, drumBars }) + '\n',
  );

  const midi = new Midi();
  midi.header.setTempo(tempo);
  const seconds = 60 / tempo;
  for (const [name, notes] of Object.entries(labels)) {
    const track = midi.addTrack();
    track.name = name;
    track.channel = name === 'drums' ? 9 : Object.keys(PROGRAMS).indexOf(name);
    if (name !== 'drums') track.instrument.number = PROGRAMS[name];
    for (const n of notes) track.addNote({ midi: n.pitch, time: n.start * seconds, duration: n.duration * seconds * 0.95, velocity: 0.7 });
  }
  writeFileSync(join(dir, 'score.mid'), midi.toArray());

  console.log(`${info.title}: ${new Set(order).size} written bars, ${order.length} played, ${((totalBeats * 60) / tempo).toFixed(0)} s at ${tempo} BPM`);
  for (const [name, notes] of Object.entries(labels)) {
    const pitches = notes.map((n) => n.pitch);
    console.log(`  ${name.padEnd(9)} ${String(notes.length).padStart(5)} notes, pitch ${Math.min(...pitches)}-${Math.max(...pitches)}, ${notes.filter((n) => n.uncertain).length} uncertain`);
  }
  for (const w of warnings) console.log(`  check: ${w}`);
}

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: npx tsx scripts/score-compile.ts ../training_data/<song>');
  process.exit(1);
}
compile(resolve(dir));

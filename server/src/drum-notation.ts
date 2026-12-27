/**
 * Drum staff written the way a printed Japanese bandscore does it, for songs copied from one: bass clef, hands stem
 * up and feet stem down with their own rests, hi-hat x with + / o above, crash as an open diamond with an accent.
 *
 * Rhythm values, rests and beams follow from the hits; what does not is listed as marks in score.txt.
 */

export type DrumPiece = 'K' | 'S' | 'HC' | 'HO' | 'F' | 'T' | 'H' | 'C' | 'R';

export interface DrumNote {
  /** Sixteenths into the bar. */
  at: number;
  piece: DrumPiece;
  /** Hi-hat sign above the note. */
  sign?: '+' | 'o';
  accent?: boolean;
  /** Preceded by a small slashed grace note. */
  flam?: boolean;
  /** Closed hi-hat preceded by a small open one, tied to it ("o +"). */
  graceOpen?: boolean;
  /** Ride played on its cup, printed as an open diamond like a crash. */
  cup?: boolean;
  /** Printed length in sixteenths, where the book lets a note last past its beat. */
  length?: number;
  /** Printed in parentheses: silent the first time. */
  tacet?: boolean;
  /** Sounds on from the previous bar. */
  held?: boolean;
  tieFrom?: boolean;
  tieTo?: boolean;
}

export interface DrumBar {
  /** Bar number printed in the book. */
  number: number;
  notes: DrumNote[];
  /** Notes ring for as long as nothing else is played (half and whole notes, printed as circled diamonds). */
  long?: boolean;
  /** Printed in large parentheses marked "2x". */
  alternative?: boolean;
  /** "H.O" above the staff: open hi-hats from here on are printed without their "o". */
  openHats?: boolean;
  doubleBar?: boolean;
  fermata?: boolean;
}

/** Marks by bar number; the lists hold positions in the bar. */
export interface DrumMarks {
  plainHats: Set<number>;
  held: Set<number>;
  long: Set<number>;
  doubleBars: Set<number>;
  fermatas: Set<number>;
  alternatives: Set<number>;
  noAccent: Map<number, number[]>;
  flams: Map<number, number[]>;
  tacet: Map<number, { piece: DrumPiece; at: number }[]>;
  /** Closed hi-hats that do have a "+" in a bar of plain ones. */
  plus: Map<number, number[]>;
  /** Open hi-hats printed as plain x under one "H.O" for the whole passage. */
  plainOpen: Set<number>;
  cups: Set<number>;
  graceOpen: Map<number, number[]>;
  /** Printed, but not a hit: a reversed cymbal. */
  silent: Map<number, { piece: DrumPiece; at: number }[]>;
  lengths: Map<number, { at: number; length: number }[]>;
}

const BAR = 16;
const HATS: DrumPiece[] = ['HC', 'HO'];

/** Combines the hits of every played bar with the printed marks. */
export function notateDrums(played: { number: number; pass: number; hits: { piece: DrumPiece; at: number }[] }[], marks: DrumMarks): DrumBar[] {
  const bars = played.map(({ number, pass, hits }, index): DrumBar => {
    const notes: DrumNote[] = hits.map(({ piece, at }) => ({
      at,
      piece,
      ...(piece === 'HO' && !marks.plainOpen.has(number) ? { sign: 'o' as const } : piece === 'HC' && (!marks.plainHats.has(number) || marks.plus.get(number)?.includes(at)) ? { sign: '+' as const } : {}),
      ...(piece === 'C' && !marks.noAccent.get(number)?.includes(at) ? { accent: true } : {}),
      ...(piece === 'S' && marks.flams.get(number)?.includes(at) ? { flam: true } : {}),
      ...(piece === 'HC' && marks.graceOpen.get(number)?.includes(at) ? { graceOpen: true } : {}),
      ...(piece === 'R' && marks.cups.has(number) ? { cup: true } : {}),
    }));
    for (const { piece, at } of marks.silent.get(number) ?? []) notes.push({ at, piece, held: true });
    for (const { piece, at } of marks.tacet.get(number) ?? []) {
      const played = notes.find((n) => n.piece === piece && n.at === at);
      if (played) played.tacet = true;
      else notes.push({ at, piece, tacet: true });
    }
    if (marks.held.has(number)) notes.push({ at: 0, piece: 'C', held: true });
    for (const { at, length } of marks.lengths.get(number) ?? []) for (const n of notes) if (n.at === at && n.piece !== 'K') n.length = length;
    notes.sort((a, b) => a.at - b.at);
    return {
      number,
      notes,
      ...(marks.long.has(number) ? { long: true } : {}),
      ...(pass > 1 && marks.alternatives.has(number) ? { alternative: true } : {}),
      ...(marks.plainOpen.has(number) && !marks.plainOpen.has(played[index - 1]?.number) ? { openHats: true } : {}),
      ...(marks.doubleBars.has(number) ? { doubleBar: true } : {}),
      ...(marks.fermatas.has(number) ? { fermata: true } : {}),
    };
  });

  // An open hi-hat is tied to the "+" that closes it, a crash to the note that holds it over the bar line.
  const cymbals = bars.flatMap((bar) => bar.notes.filter((n) => HATS.includes(n.piece) || n.piece === 'C' || n.cup));
  cymbals.forEach((from, i) => {
    const to = cymbals[i + 1];
    if (!to || !((from.sign === 'o' && to.sign === '+') || ((from.piece === 'C' || from.cup) && to.held))) return;
    from.tieFrom = true;
    to.tieTo = true;
  });
  return bars;
}

/** Staff positions counted in steps above the bottom line; the kick sits in the lowest space. */
const POSITION: Record<DrumPiece, number> = { K: 1, F: 3, T: 4, S: 5, H: 6, R: 8, HC: 9, HO: 9, C: 9 };
const STEPS = 'CDEFGAB';
const BOTTOM_LINE = 2 * 7 + STEPS.indexOf('G'); // G2 in bass clef

function display(position: number): string {
  const n = BOTTOM_LINE + position;
  return `<display-step>${STEPS[n % 7]}</display-step><display-octave>${Math.floor(n / 7)}</display-octave>`;
}

const TYPES: Record<number, [type: string, dots: number]> = {
  16: ['whole', 0],
  12: ['half', 1],
  8: ['half', 0],
  6: ['quarter', 1],
  4: ['quarter', 0],
  3: ['eighth', 1],
  2: ['eighth', 0],
  1: ['16th', 0],
};

interface Item {
  at: number;
  length: number;
  /** Empty for a rest. */
  notes: DrumNote[];
  beams?: string[];
}

/** Notes last until the next one, at most to the end of the beat they start in; rests fill what is left. */
export function drumRhythm(notes: DrumNote[], long = false): Item[] {
  const starts = [...new Set(notes.map((n) => n.at))].sort((a, b) => a - b);
  const items: Item[] = [];
  let cursor = 0;
  const restUntil = (end: number) => {
    while (cursor < end) {
      const length = [16, 8, 4, 2, 1].find((l) => cursor % l === 0 && cursor + l <= end)!;
      items.push({ at: cursor, length, notes: [] });
      cursor += length;
    }
  };
  starts.forEach((at, i) => {
    restUntil(at);
    const gap = (starts[i + 1] ?? BAR) - at;
    const printed = notes.find((n) => n.at === at && n.length)?.length;
    const length = printed ?? (long ? gap : Math.min(gap, 4 - (at % 4)));
    items.push({ at, length, notes: notes.filter((n) => n.at === at) });
    cursor = at + length;
  });
  restUntil(BAR);
  addBeams(items);
  return items;
}

const beamCount = (length: number) => (length >= 4 ? 0 : length === 1 ? 2 : 1);

/** Eighths are beamed by half bar, by beat where the half bar has sixteenths. Beams run over rests. */
function addBeams(items: Item[]): void {
  const isShort = (i: Item) => i.notes.length > 0 && i.length < 4;
  for (const half of [0, 8]) {
    const inHalf = items.filter((i) => i.at >= half && i.at < half + 8);
    const byBeat = inHalf.some((i) => isShort(i) && i.length % 2 === 1);
    const groups: Item[][] = [[]];
    let beat = -1;
    for (const item of inHalf) {
      const itemBeat = Math.floor(item.at / 4);
      if (item.length >= 4 || (byBeat && itemBeat !== beat)) groups.push([]);
      beat = itemBeat;
      if (isShort(item)) groups.at(-1)!.push(item);
    }
    for (const group of groups.filter((g) => g.length > 1)) {
      group.forEach((item, i) => {
        item.beams = [i === 0 ? 'begin' : i === group.length - 1 ? 'end' : 'continue'];
        if (beamCount(item.length) < 2) return;
        const before = i > 0 && beamCount(group[i - 1].length) === 2;
        const after = i < group.length - 1 && beamCount(group[i + 1].length) === 2;
        item.beams.push(before && after ? 'continue' : after ? 'begin' : before ? 'end' : i > 0 ? 'backward hook' : 'forward hook');
      });
    }
  }
}

/** Contents of one measure element (4 divisions per quarter), after its attributes. */
export function drumBarXml(bar: DrumBar): string {
  const voice = (n: number) => `<voice>${n}</voice>`;
  const wholeRest = (n: number, position?: number, extra = '') =>
    `<note>${position === undefined ? '<rest measure="yes"/>' : `<rest measure="yes">${display(position)}</rest>`}<duration>${BAR}</duration>${voice(n)}<type>whole</type>${extra}</note>`;

  if (bar.notes.length === 0) return wholeRest(1, undefined, bar.fermata ? '<notations><fermata/></notations>' : '');

  const layer = (n: 1 | 2, notes: DrumNote[]) => {
    const [stem, restPosition] = n === 1 ? ['up', 9] : ['down', 1];
    if (notes.length === 0) return wholeRest(n, n === 1 ? 9 : -2);
    let xml = '';
    for (const item of drumRhythm(notes, bar.long && n === 1)) {
      const [type, dots] = TYPES[item.length];
      const value = `<duration>${item.length}</duration>${voice(n)}<type>${type}</type>${'<dot/>'.repeat(dots)}`;
      if (item.notes.length === 0) {
        xml += `<note><rest>${display(n === 2 && item.length === 8 ? 0 : (restPosition as number))}</rest>${value}</note>`;
        continue;
      }
      if (item.notes.some((d) => d.tacet)) xml += `<direction placement="below"><direction-type><words font-size="8">1×tacet</words></direction-type>${voice(n)}</direction>`;
      const flam = item.notes.find((d) => d.flam);
      if (flam) {
        xml += `<note><grace slash="yes"/><unpitched>${display(POSITION[flam.piece])}</unpitched>${voice(n)}<type>eighth</type><stem>up</stem><notations><slur type="start" number="1" placement="below"/></notations></note>`;
      }
      if (item.notes.some((d) => d.graceOpen)) {
        xml += `<note><grace slash="yes"/><unpitched>${display(POSITION.HO)}</unpitched>${voice(n)}<type>eighth</type><stem>up</stem><notehead>x</notehead><notations><slur type="start" number="2" placement="above"/><technical><open-string placement="above"/></technical></notations></note>`;
      }
      const place = (d: DrumNote) => (d.cup ? POSITION.C : POSITION[d.piece]);
      const sorted = [...item.notes].sort((a, b) => place(a) - place(b));
      const sign = item.notes.find((d) => d.sign)?.sign;
      sorted.forEach((d, i) => {
        const above =
          i > 0
            ? ''
            : (flam ? '<slur type="stop" number="1"/>' : '') +
              (item.notes.some((x) => x.graceOpen) ? '<slur type="stop" number="2"/>' : '') +
              (sign ? `<technical>${sign === '+' ? '<stopped placement="above"/>' : '<open-string placement="above"/>'}</technical>` : '') +
              (item.notes.some((x) => x.accent) ? '<articulations><accent placement="above"/></articulations>' : '');
        const tied =
          (d.tieTo ? '<tied type="stop"/>' : '') +
          (d.tieFrom ? '<tied type="start"/>' : '');
        const head =
          d.piece === 'C' || d.cup
            ? '<notehead filled="no">diamond</notehead>'
            : HATS.includes(d.piece) || d.piece === 'R'
              ? '<notehead>x</notehead>'
              : d.tacet
                ? '<notehead parentheses="yes">normal</notehead>'
                : '';
        const beams = i === 0 ? (item.beams ?? []).map((b, k) => `<beam number="${k + 1}">${b}</beam>`).join('') : '';
        xml +=
          `<note>${i > 0 ? '<chord/>' : ''}<unpitched>${display(place(d))}</unpitched>${value}` +
          `${item.length === BAR ? '' : `<stem>${stem}</stem>`}${head}${beams}${tied || above ? `<notations>${tied}${above}</notations>` : ''}</note>`;
      });
    }
    return xml;
  };
  const feet = bar.notes.filter((d) => d.piece === 'K');
  const hands = bar.notes.filter((d) => d.piece !== 'K');
  const second = bar.alternative ? '<direction placement="above"><direction-type><words font-size="9">2×</words></direction-type></direction>' : '';
  const open = bar.openHats ? '<direction placement="above"><direction-type><words font-size="9">H.O</words></direction-type></direction>' : '';
  return second + open + layer(1, hands) + `<backup><duration>${BAR}</duration></backup>` + layer(2, feet);
}

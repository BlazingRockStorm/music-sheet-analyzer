/**
 * Drum staff, the same for every song wherever its notes come from (a bandscore, a tab, a recording): percussion clef,
 * hands stem up and feet stem down with their own rests. Where each piece sits and what its notehead looks like follows
 * the user's drum key, see POSITION and noteheadXml.
 *
 * Rhythm values, rests and beams follow from the hits; what does not is listed as marks in score.txt.
 */

import { beatTripletXml, eighth, NOTE_VALUES, noteValue, tripletXml, type Grid } from './rhythm';

/**
 * K kick, S snare, HC / HO hi-hat closed / open, HF hi-hat with the foot, F T H toms from low to high, C and CC crashes,
 * R ride, SP splash, CH china.
 */
export type DrumPiece = 'K' | 'S' | 'HC' | 'HO' | 'HF' | 'F' | 'T' | 'H' | 'C' | 'CC' | 'R' | 'SP' | 'CH';

/** Played with the feet, written stem down. */
export const isFoot = (piece: DrumPiece): boolean => piece === 'K' || piece === 'HF';

export interface DrumNote {
  /** Steps of the rhythm grid into the bar: sixteenths in a copied score, where thirds of a beat fall between them. */
  at: number;
  piece: DrumPiece;
  /** Hi-hat sign above the note. */
  sign?: '+' | 'o';
  accent?: boolean;
  /** Preceded by a small slashed grace note. */
  flam?: boolean;
  /** Closed hi-hat preceded by a small open one, tied to it ("o +"). */
  graceOpen?: boolean;
  /** Ride played on its bell. */
  cup?: boolean;
  /** Printed length in sixteenths, where the book lets a note last past its beat. */
  length?: number;
  /** Barely audible buzzed stroke: in parentheses with two tremolo strokes. */
  ghost?: boolean;
  /** Open hi-hat printed as a circled x. */
  circled?: boolean;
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
  /** Missing = 4. */
  beats?: 2;
  /** Notes ring for as long as nothing else is played (half and whole notes). */
  long?: boolean;
  /** Printed in large parentheses marked "2x". */
  alternative?: boolean;
  /** "H.O" above the staff: open hi-hats from here on are printed without their "o". */
  openHats?: boolean;
  /** Hands and feet written together: stems and triplet brackets down, rests in the middle of the staff. */
  oneVoice?: boolean;
  /** Hairpin from this position to the end of the bar. */
  crescendo?: number;
  doubleBar?: boolean;
  fermata?: boolean;
}

/** Marks by bar number; the lists hold positions in the bar. */
export interface DrumMarks {
  plainHats: Set<number>;
  held: Set<number>;
  long: Set<number>;
  oneVoice: Set<number>;
  crescendo: Map<number, number[]>;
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
  ghosts: Map<number, number[]>;
  /** Bars whose open hi-hats are circled instead of marked "o". */
  circledOpen: Set<number>;
  graceOpen: Map<number, number[]>;
  /** Printed, but not a hit: a reversed cymbal. */
  silent: Map<number, { piece: DrumPiece; at: number }[]>;
  lengths: Map<number, { at: number; length: number }[]>;
}

const HATS: DrumPiece[] = ['HC', 'HO'];

/** Combines the hits of every played bar with the printed marks. */
export function notateDrums(played: { number: number; pass: number; hits: { piece: DrumPiece; at: number }[]; beats?: 2 }[], marks: DrumMarks): DrumBar[] {
  const bars = played.map(({ number, pass, hits, beats }, index): DrumBar => {
    const notes: DrumNote[] = hits.map(({ piece, at }) => ({
      at,
      piece,
      ...(piece === 'HO' && marks.circledOpen.has(number) ? { circled: true } : piece === 'HO' && !marks.plainOpen.has(number) ? { sign: 'o' as const } : piece === 'HC' && (!marks.plainHats.has(number) || marks.plus.get(number)?.includes(at)) ? { sign: '+' as const } : {}),
      ...((piece === 'C' || piece === 'SP') && !marks.noAccent.get(number)?.includes(at) ? { accent: true } : {}),
      ...(piece === 'S' && marks.flams.get(number)?.includes(at) ? { flam: true } : {}),
      ...(piece === 'S' && marks.ghosts.get(number)?.includes(at) ? { ghost: true } : {}),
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
    for (const { at, length } of marks.lengths.get(number) ?? []) for (const n of notes) if (n.at === at && !isFoot(n.piece)) n.length = length;
    notes.sort((a, b) => a.at - b.at);
    return {
      number,
      notes,
      ...(beats ? { beats } : {}),
      ...(marks.long.has(number) ? { long: true } : {}),
      ...(marks.oneVoice.has(number) ? { oneVoice: true } : {}),
      ...(marks.crescendo.has(number) ? { crescendo: marks.crescendo.get(number)![0] } : {}),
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

/** Staff positions counted in steps above the bottom line: even = on a line, 8 = top line, 10 and 12 = ledger lines above. */
const POSITION: Record<DrumPiece, number> = { HF: -1, K: 1, F: 3, S: 5, T: 6, H: 7, R: 8, HC: 9, HO: 9, C: 10, CC: 11, SP: 12, CH: 12 };

/** MusicXML has no heavy x of its own: the SMuFL name says so, and the app draws it (web/src/printedMarks.ts). */
function noteheadXml(d: DrumNote): string {
  if (d.piece === 'CH') return '<notehead smufl="noteheadXOrnateEllipse">circle-x</notehead>';
  if (d.piece === 'C' || d.piece === 'CC' || d.piece === 'SP') return '<notehead smufl="noteheadXOrnate">x</notehead>';
  if (d.cup) return '<notehead filled="yes">diamond</notehead>';
  if (d.circled) return '<notehead>circle-x</notehead>';
  if (HATS.includes(d.piece) || d.piece === 'HF' || d.piece === 'R') return '<notehead>x</notehead>';
  return d.tacet || d.ghost ? '<notehead parentheses="yes">normal</notehead>' : '';
}
const STEPS = 'CDEFGAB';
const BOTTOM_LINE = 4 * 7 + STEPS.indexOf('E'); // E4 in the percussion clef

function display(position: number): string {
  const n = BOTTOM_LINE + position;
  return `<display-step>${STEPS[n % 7]}</display-step><display-octave>${Math.floor(n / 7)}</display-octave>`;
}

interface Item {
  at: number;
  length: number;
  /** Empty for a rest. */
  notes: DrumNote[];
  beams?: string[];
  /** Place in a beat split into one triplet of eighths (3) or two of sixteenths (6). */
  split?: { index: number; of: 3 | 6 };
}

/** Whether a position is a third of a beat, between the steps of the grid. */
const isThird = (at: number) => !Number.isInteger(at);

/** Whether a bar needs note lengths that sixteenths cannot add up to. */
export const hasTriplets = (bar: DrumBar): boolean => bar.notes.some((n) => isThird(n.at));

/** Notes last until the next one, at most to the end of the beat they start in; rests fill what is left. */
export function drumRhythm(notes: DrumNote[], long = false, grid: Grid = 4, beats = 4): Item[] {
  const bar = beats * grid;
  const starts = [...new Set(notes.map((n) => n.at))].sort((a, b) => a - b);
  const items: Item[] = [];
  let cursor = 0;
  const restUntil = (end: number) => {
    while (cursor < end) {
      const { length } = NOTE_VALUES[grid].find((v) => !v.dots && (v.triplet ? (cursor % 3) + v.length <= 3 : cursor % v.length === 0) && cursor + v.length <= end)!;
      items.push({ at: cursor, length, notes: [] });
      cursor += length;
    }
  };
  /** The part of a gap up to the next note that a note there can fill. */
  const fill = (at: number, gap: number) => {
    const inBeat = Math.min(gap, grid - (at % grid));
    if (grid === 4 || (at % 3 === 0 && inBeat % 3 === 0)) return inBeat;
    return Math.min(inBeat, 3 - (at % 3));
  };
  const beatOf = (at: number) => Math.floor(at / grid);
  const tripletBeats = new Set(starts.filter(isThird).map(beatOf));
  starts.forEach((at, i) => {
    if (at < cursor) return; // already written with the triplet it belongs to
    if (tripletBeats.has(beatOf(at))) {
      const from = beatOf(at) * grid;
      restUntil(from);
      const sixths = notes.filter((n) => beatOf(n.at) === beatOf(at)).map((note) => ({ note, sixth: Math.round(((note.at - from) * 6) / grid) }));
      const of = sixths.some((n) => n.sixth % 2 === 1) ? 6 : 3;
      for (let index = 0; index < of; index++) {
        items.push({ at: from + (index * grid) / of, length: grid / of, notes: sixths.filter((n) => n.sixth * of === index * 6).map((n) => n.note), split: { index, of } });
      }
      cursor = from + grid;
      return;
    }
    restUntil(at);
    const next = starts[i + 1] ?? bar;
    const gap = (tripletBeats.has(beatOf(next)) ? beatOf(next) * grid : next) - at;
    const printed = notes.find((n) => n.at === at && n.length)?.length;
    const length = printed ?? (long ? gap : fill(at, gap));
    items.push({ at, length, notes: notes.filter((n) => n.at === at) });
    cursor = at + length;
  });
  restUntil(bar);
  addBeams(items, grid);
  return items;
}

/** Eighths are beamed by half bar, by beat where the half bar has anything shorter. Beams run over rests. */
function addBeams(items: Item[], grid: Grid): void {
  const isShort = (i: Item) => i.notes.length > 0 && i.length < grid;
  const beamCount = (length: number) => (length >= grid ? 0 : length <= 1 ? 2 : 1);
  for (const half of [0, 2 * grid]) {
    const inHalf = items.filter((i) => i.at >= half && i.at < half + 2 * grid);
    const byBeat = inHalf.some((i) => isShort(i) && i.length % eighth(grid) !== 0);
    const groups: Item[][] = [[]];
    let beat = -1;
    for (const item of inHalf) {
      const itemBeat = Math.floor(item.at / grid);
      if (item.length >= grid || (byBeat && itemBeat !== beat) || (item.split?.of === 6 && item.split.index === 3)) groups.push([]);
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

/** Contents of one measure element, after its attributes; `perStep` divisions last one step of the grid. */
export function drumBarXml(bar: DrumBar, grid: Grid = 4, perStep = 1): string {
  const beats = bar.beats ?? 4;
  const full = beats * grid * perStep;
  const voice = (n: number) => `<voice>${n}</voice>`;
  const wholeRest = (n: number, position?: number, extra = '') =>
    `<note>${position === undefined ? '<rest measure="yes"/>' : `<rest measure="yes">${display(position)}</rest>`}<duration>${full}</duration>${voice(n)}<type>whole</type>${extra}</note>`;

  if (bar.notes.length === 0) return wholeRest(1, undefined, bar.fermata ? '<notations><fermata/></notations>' : '');

  const { oneVoice } = bar;
  const layer = (n: 1 | 2, notes: DrumNote[]) => {
    const [stem, restPosition] = n === 1 ? [oneVoice ? 'down' : 'up', 9] : ['down', 1];
    if (notes.length === 0) return wholeRest(n, n === 1 ? 9 : -2);
    let xml = '';
    for (const item of drumRhythm(notes, bar.long && n === 1, grid, beats)) {
      const { type, dots, modification, notation } =
        item.split === undefined
          ? { ...noteValue(item.length, grid), ...tripletXml(noteValue(item.length, grid), item.at) }
          : { type: item.split.of === 6 ? '16th' : 'eighth', dots: 0, ...beatTripletXml(item.split, oneVoice ? 'below' : 'above') };
      if (n === 1 && bar.crescendo === item.at) xml += `<direction placement="below"><direction-type><wedge type="crescendo" number="1"/></direction-type>${voice(n)}</direction>`;
      const value = `<duration>${Math.round(item.length * perStep)}</duration>${voice(n)}<type>${type}</type>${'<dot/>'.repeat(dots)}${modification}`;
      if (item.notes.length === 0) {
        xml += `<note><rest>${oneVoice ? '' : display(n === 2 && item.length === 2 * grid ? 0 : (restPosition as number))}</rest>${value}${notation ? `<notations>${notation}</notations>` : ''}</note>`;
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
      const place = (d: DrumNote) => POSITION[d.piece];
      const sorted = [...item.notes].sort((a, b) => place(a) - place(b));
      const sign = item.notes.find((d) => d.sign)?.sign;
      sorted.forEach((d, i) => {
        const above =
          i > 0
            ? ''
            : notation +
              (flam ? '<slur type="stop" number="1"/>' : '') +
              (item.notes.some((x) => x.graceOpen) ? '<slur type="stop" number="2"/>' : '') +
              (item.notes.some((x) => x.ghost) ? '<ornaments><tremolo type="single">2</tremolo></ornaments>' : '') +
              (sign ? `<technical>${sign === '+' ? '<stopped placement="above"/>' : '<open-string placement="above"/>'}</technical>` : '') +
              (item.notes.some((x) => x.accent) ? '<articulations><accent placement="above"/></articulations>' : '');
        const tied =
          (d.tieTo ? '<tied type="stop"/>' : '') +
          (d.tieFrom ? '<tied type="start"/>' : '');
        const head = noteheadXml(d);
        const beams = i === 0 ? (item.beams ?? []).map((b, k) => `<beam number="${k + 1}">${b}</beam>`).join('') : '';
        xml +=
          `<note>${i > 0 ? '<chord/>' : ''}<unpitched>${display(place(d))}</unpitched>${value}` +
          `${item.length === 4 * grid ? '' : `<stem>${stem}</stem>`}${head}${beams}${tied || above ? `<notations>${tied}${above}</notations>` : ''}</note>`;
      });
    }
    if (n === 1 && bar.crescendo !== undefined) xml += `<direction placement="below"><direction-type><wedge type="stop" number="1"/></direction-type>${voice(n)}</direction>`;
    return xml;
  };
  const feet = bar.notes.filter((d) => isFoot(d.piece));
  const hands = bar.notes.filter((d) => !isFoot(d.piece));
  const second = bar.alternative ? '<direction placement="above"><direction-type><words font-size="9">2×</words></direction-type></direction>' : '';
  const open = bar.openHats ? '<direction placement="above"><direction-type><words font-size="9">H.O</words></direction-type></direction>' : '';
  if (oneVoice) return second + open + layer(1, bar.notes);
  return second + open + layer(1, hands) + `<backup><duration>${full}</duration></backup>` + layer(2, feet);
}

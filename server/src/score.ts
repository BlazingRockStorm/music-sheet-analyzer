import { drumBarXml, type DrumBar, type DrumPiece } from './drum-notation';
import { eighth, NOTE_VALUES, tripletXml, type Grid, type NoteValue } from './rhythm';
import type { Clef, Note, PartDef, StaffDef } from './parts';

export interface ScoreSettings {
  bpm: number;
  /** Seconds; any downbeat of the song. */
  beatOffset: number;
  keyFifths: number;
  keyMode: 'major' | 'minor';
  /** Rhythm grid in steps per quarter note: 4 = sixteenths, 2 = eighths, 6 = eighths split in three. Missing on older jobs = 4. */
  subdivision?: 2 | 4 | 6;
}

export interface ScorePart {
  def: PartDef;
  notes: Note[];
}

/** Copied from a printed score: its bar numbers and drum staff, one entry per measure of the sheet. */
export interface PrintedBars {
  drums: DrumBar[];
}

export interface Timeline {
  /** Song time (s) of tick 0, always a downbeat at or before the first note. */
  origin: number;
  tickSec: number;
  measureSec: number;
  /** Ticks per quarter note, also the MusicXML divisions. */
  grid: Grid;
  /** Quantization step in ticks. */
  step: number;
}

export function makeTimeline(settings: ScoreSettings, parts: ScorePart[]): Timeline {
  const grid = settings.subdivision === 6 ? 6 : 4;
  const tickSec = 60 / settings.bpm / grid;
  const measureSec = tickSec * 4 * grid;
  const step = settings.subdivision === 2 ? 2 : 1;
  let origin = settings.beatOffset;
  const firstNote = Math.min(...parts.flatMap((p) => p.notes.map((n) => n.start)), Infinity);
  // Snap anything within half a grid step onto the grid, so a note on beat 1 doesn't create a pickup bar.
  if (Number.isFinite(firstNote)) {
    while (origin - firstNote > (step * tickSec) / 2) origin -= measureSec;
    while (firstNote - origin >= measureSec) origin += measureSec;
  }
  return { origin, tickSec, measureSec, grid, step };
}

interface Event {
  start: number;
  end: number;
  pitches: number[];
}

function inStaff(pitch: number, staff: StaffDef): boolean {
  return (staff.minPitch === undefined || pitch >= staff.minPitch) && (staff.maxPitch === undefined || pitch <= staff.maxPitch);
}

/** Quantize notes to the grid and reduce them to non-overlapping chord events for one staff. */
export function staffEvents(part: ScorePart, staff: StaffDef, tl: Timeline): Event[] {
  const isDrums = part.def.kind === 'drums';
  const byStart = new Map<number, { pitch: number; end: number; velocity: number }[]>();
  for (const n of part.notes) {
    const pitch = n.pitch + 12 * part.def.writtenOctaveShift;
    if (!inStaff(pitch, staff)) continue;
    const toGrid = (sec: number) => Math.round((sec - tl.origin) / tl.tickSec / tl.step) * tl.step;
    const start = Math.max(0, toGrid(n.start));
    const end = Math.max(start + tl.step, toGrid(n.start + n.duration));
    const group = byStart.get(start) ?? [];
    group.push({ pitch, end, velocity: n.velocity });
    byStart.set(start, group);
  }

  const starts = [...byStart.keys()].sort((a, b) => a - b);
  return starts.map((start, i) => {
    const group = byStart.get(start)!.sort((a, b) => b.velocity - a.velocity).slice(0, part.def.maxPolyphony);
    let end = isDrums ? start + tl.grid : Math.max(...group.map((g) => g.end));
    // Only note starts are worth a triplet: ends go to the nearest eighth, at least the one the note starts in.
    if (tl.grid === 6) end = 3 * Math.max(Math.round(end / 3), Math.floor(start / 3) + 1);
    if (i + 1 < starts.length) {
      const next = starts[i + 1];
      // Transcribed notes tend to end a little early; close gaps up to an eighth so the sheet isn't littered with short rests.
      end = next - end <= eighth(tl.grid) ? next : Math.min(end, next);
    }
    // Drum hits never tie across a bar line.
    if (isDrums) end = Math.min(end, Math.ceil((start + 1) / (4 * tl.grid)) * 4 * tl.grid);
    const pitches = [...new Set(group.map((g) => g.pitch))].sort((a, b) => a - b);
    return { start, end, pitches };
  });
}

/** Longer values may only start where they keep the beat readable (e.g. no quarter note on a 16th off-beat). */
function allowedAt(v: NoteValue, pos: number, grid: Grid): boolean {
  if (v.triplet) return (pos % 3) + v.length <= 3;
  if (v.length === 4 * grid) return pos === 0;
  if (v.length >= 2 * grid) return pos % grid === 0;
  if (v.length >= grid || grid === 6) return pos % eighth(grid) === 0;
  return true;
}

/** Split a duration starting at `pos` (ticks into the bar) into notatable values. */
export function splitDuration(pos: number, length: number, grid: Grid = 4): NoteValue[] {
  const out: NoteValue[] = [];
  while (length > 0) {
    const value = NOTE_VALUES[grid].find((v) => v.length <= length && allowedAt(v, pos, grid))!;
    out.push(value);
    pos += value.length;
    length -= value.length;
  }
  return out;
}

const SHARP_STEPS: [string, number][] = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
const FLAT_STEPS: [string, number][] = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];

function pitchXml(midi: number, keyFifths: number): string {
  const [step, alter] = (keyFifths < 0 ? FLAT_STEPS : SHARP_STEPS)[midi % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>`;
}

/** Drums by General MIDI key. */
const DRUM_PIECE: Record<number, DrumPiece> = { 36: 'K', 38: 'S', 42: 'HC', 43: 'F', 47: 'T', 50: 'H', 49: 'C', 51: 'R' };

/** Transcribed drums as bars of the same staff that scores copied from a book use. Open hi-hats are not told apart. */
export function drumBars(part: ScorePart, tl: Timeline): DrumBar[] {
  const bars: DrumBar[] = [];
  // Hands and feet are limited separately, so that a busy moment does not lose its kick.
  const [feet, hands] = [true, false].map((kick) => staffEvents({ def: part.def, notes: part.notes.filter((n) => (DRUM_PIECE[n.pitch] === 'K') === kick) }, part.def.staves[0], tl));
  for (const { start, pitches } of [...hands, ...feet]) {
    const m = Math.floor(start / (4 * tl.grid));
    while (bars.length <= m) bars.push({ number: bars.length + 1, notes: [] });
    for (const piece of pitches.flatMap((p) => DRUM_PIECE[p] ?? [])) bars[m].notes.push({ at: start % (4 * tl.grid), piece, ...(piece === 'C' ? { accent: true } : {}) });
  }
  return bars;
}

/** One voice written into a staff. */
interface Layer {
  staff: StaffDef;
  staffNo: number;
  voice: number;
}

function layersOf(def: PartDef): Layer[] {
  return def.staves.map((staff, i) => ({ staff, staffNo: i + 1, voice: i * 4 + 1 }));
}

function clefXml(clef: Clef, number: number): string {
  const [sign, line] = clef === 'treble' ? ['G', 2] : ['F', 4];
  return `<clef number="${number}"><sign>${sign}</sign><line>${line}</line></clef>`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

interface MeasureCtx {
  part: ScorePart;
  keyFifths: number;
  layer: Layer;
  grid: Grid;
}

function staffMeasureXml(events: Event[], measureStart: number, ctx: MeasureCtx): string {
  const { layer, grid } = ctx;
  const measureEnd = measureStart + 4 * grid;
  const tail = ({ type, dots }: NoteValue, modification: string) =>
    `<voice>${layer.voice}</voice><type>${type}</type>${'<dot/>'.repeat(dots)}${modification}<staff>${layer.staffNo}</staff>`;

  let xml = '';
  let cursor = measureStart;
  const rest = (from: number, to: number) => {
    for (const value of splitDuration(from - measureStart, to - from, grid)) {
      const { modification, notation } = tripletXml(value, from - measureStart);
      xml += `<note><rest/><duration>${value.length}</duration>${tail(value, modification)}${notation ? `<notations>${notation}</notations>` : ''}</note>`;
      from += value.length;
    }
  };

  const inMeasure = events.filter((e) => e.end > measureStart && e.start < measureEnd);
  if (inMeasure.length === 0) {
    return `<note><rest measure="yes"/><duration>${4 * grid}</duration><voice>${layer.voice}</voice><staff>${layer.staffNo}</staff></note>`;
  }

  for (const e of inMeasure) {
    if (e.start > cursor) rest(cursor, e.start);
    const segStart = Math.max(e.start, measureStart);
    const segEnd = Math.min(e.end, measureEnd);
    const pieces = splitDuration(segStart - measureStart, segEnd - segStart, grid);
    let at = segStart - measureStart;
    pieces.forEach((value, i) => {
      const { modification, notation } = tripletXml(value, at);
      at += value.length;
      const tieStop = i > 0 || e.start < measureStart;
      const tieStart = i < pieces.length - 1 || e.end > measureEnd;
      e.pitches.forEach((pitch, j) => {
        const chord = j > 0 ? '<chord/>' : '';
        const ties = (tieStop ? '<tie type="stop"/>' : '') + (tieStart ? '<tie type="start"/>' : '');
        const tied = (tieStop ? '<tied type="stop"/>' : '') + (tieStart ? '<tied type="start"/>' : '');
        const inner = tied + (j === 0 ? notation : '');
        const notations = inner ? `<notations>${inner}</notations>` : '';
        xml += `<note>${chord}${pitchXml(pitch, ctx.keyFifths)}<duration>${value.length}</duration>${ties}${tail(value, modification)}${notations}</note>`;
      });
    });
    cursor = segEnd;
  }
  if (cursor < measureEnd) rest(cursor, measureEnd);
  return xml;
}

export function buildMusicXml(title: string, parts: ScorePart[], settings: ScoreSettings, tl = makeTimeline(settings, parts), printed?: PrintedBars): string {
  const { grid } = tl;
  const measure = 4 * grid;
  const layersByPart = parts.map((p) => layersOf(p.def));
  const eventsByPart = parts.map((p, pi) => layersByPart[pi].map((l) => staffEvents(p, l.staff, tl)));
  const drumsByPart = parts.map((p) => (p.def.kind === 'drums' ? (printed?.drums ?? drumBars(p, tl)) : undefined));
  const lastTick = Math.max(0, ...eventsByPart.flat(2).map((e) => e.end));
  const measureCount = printed?.drums.length ?? Math.max(1, Math.ceil(lastTick / measure));

  const partList = parts
    .map((p, i) => {
      const id = `P${i + 1}`;
      const channel = p.def.kind === 'drums' ? 10 : i + 1 >= 10 ? i + 2 : i + 1;
      return `<score-part id="${id}"><part-name>${escapeXml(p.def.name)}</part-name><score-instrument id="${id}-I1"><instrument-name>${escapeXml(p.def.name)}</instrument-name></score-instrument><midi-instrument id="${id}-I1"><midi-channel>${channel}</midi-channel><midi-program>${p.def.midiProgram + 1}</midi-program></midi-instrument></score-part>`;
    })
    .join('');

  const partsXml = parts
    .map((p, pi) => {
      const staves = p.def.staves;
      let xml = `<part id="P${pi + 1}">`;
      for (let m = 0; m < measureCount; m++) {
        const printedBar = printed?.drums[m];
        const isDrums = p.def.kind === 'drums';
        xml += `<measure number="${printedBar?.number ?? m + 1}">`;
        if (m === 0) {
          const key = isDrums ? '' : `<key><fifths>${settings.keyFifths}</fifths><mode>${settings.keyMode}</mode></key>`;
          const stavesXml = staves.length > 1 ? `<staves>${staves.length}</staves>` : '';
          const clefs = staves.map((s, si) => clefXml(s.clef, si + 1)).join('');
          const transpose = p.def.writtenOctaveShift
            ? `<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>${-p.def.writtenOctaveShift}</octave-change></transpose>`
            : '';
          xml += `<attributes><divisions>${grid}</divisions>${key}<time${isDrums ? ' symbol="common"' : ''}><beats>4</beats><beat-type>4</beat-type></time>${stavesXml}${clefs}${transpose}</attributes>`;
          if (pi === 0) {
            xml += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${settings.bpm}</per-minute></metronome></direction-type><sound tempo="${settings.bpm}"/></direction>`;
          }
        }
        if (isDrums) xml += drumBarXml(drumsByPart[pi]![m] ?? { number: m + 1, notes: [] }, grid);
        else layersByPart[pi].forEach((layer, li) => {
          if (li > 0) xml += `<backup><duration>${measure}</duration></backup>`;
          xml += staffMeasureXml(eventsByPart[pi][li], m * measure, { part: p, keyFifths: settings.keyFifths, layer, grid });
        });
        if (printedBar?.doubleBar) xml += `<barline location="right"><bar-style>light-light</bar-style></barline>`;
        if (m === measureCount - 1) xml += `<barline location="right"><bar-style>light-heavy</bar-style></barline>`;
        xml += `</measure>`;
      }
      return xml + `</part>`;
    })
    .join('');

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n` +
    `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n` +
    `<score-partwise version="4.0"><work><work-title>${escapeXml(title)}</work-title></work>` +
    `<identification><encoding><software>Music Sheet Analyzer</software></encoding></identification>` +
    `<part-list>${partList}</part-list>${partsXml}</score-partwise>\n`
  );
}

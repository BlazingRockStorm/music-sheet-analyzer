import { drumBarXml, type DrumBar } from './drum-notation';
import type { Clef, Note, PartDef, StaffDef } from './parts';

export interface ScoreSettings {
  bpm: number;
  /** Seconds; any downbeat of the song. */
  beatOffset: number;
  keyFifths: number;
  keyMode: 'major' | 'minor';
  /** Rhythm grid in steps per quarter note: 4 = sixteenths, 2 = eighths. Missing on older jobs = 4. */
  subdivision?: 2 | 4;
}

export interface ScorePart {
  def: PartDef;
  notes: Note[];
}

/** Copied from a printed score: its bar numbers and drum staff, one entry per measure of the sheet. */
export interface PrintedBars {
  drums: DrumBar[];
}

/** Grid resolution: MusicXML divisions per quarter note (16th-note grid). */
const DIVISIONS = 4;
const MEASURE = 4 * DIVISIONS; // 4/4
/** Gaps between consecutive notes up to this many ticks are absorbed into the earlier note. */
const LEGATO_GAP = 2;

export interface Timeline {
  /** Song time (s) of tick 0, always a downbeat at or before the first note. */
  origin: number;
  tickSec: number;
  measureSec: number;
  /** Quantization step in ticks (1 = sixteenth, 2 = eighth). */
  step: number;
}

export function makeTimeline(settings: ScoreSettings, parts: ScorePart[]): Timeline {
  const tickSec = 60 / settings.bpm / DIVISIONS;
  const measureSec = tickSec * MEASURE;
  const step = DIVISIONS / (settings.subdivision ?? DIVISIONS);
  let origin = settings.beatOffset;
  const firstNote = Math.min(...parts.flatMap((p) => p.notes.map((n) => n.start)), Infinity);
  // Snap anything within half a grid step onto the grid, so a note on beat 1 doesn't create a pickup bar.
  if (Number.isFinite(firstNote)) {
    while (origin - firstNote > (step * tickSec) / 2) origin -= measureSec;
    while (firstNote - origin >= measureSec) origin += measureSec;
  }
  return { origin, tickSec, measureSec, step };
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
export function staffEvents(part: ScorePart, staff: StaffDef, tl: Timeline, only?: (pitch: number) => boolean): Event[] {
  const isDrums = part.def.kind === 'drums';
  const byStart = new Map<number, { pitch: number; end: number; velocity: number }[]>();
  for (const n of part.notes) {
    if (only && !only(n.pitch)) continue;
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
    let end = isDrums ? start + DIVISIONS : Math.max(...group.map((g) => g.end));
    if (i + 1 < starts.length) {
      const next = starts[i + 1];
      // Transcribed notes tend to end a little early; close gaps up to an eighth so the sheet isn't littered with short rests.
      end = next - end <= LEGATO_GAP ? next : Math.min(end, next);
    }
    // Drum hits never tie across a bar line.
    if (isDrums) end = Math.min(end, Math.ceil((start + 1) / MEASURE) * MEASURE);
    const pitches = [...new Set(group.map((g) => g.pitch))].sort((a, b) => a - b);
    return { start, end, pitches };
  });
}

const NOTE_VALUES: [length: number, type: string, dots: number][] = [
  [16, 'whole', 0],
  [12, 'half', 1],
  [8, 'half', 0],
  [6, 'quarter', 1],
  [4, 'quarter', 0],
  [3, 'eighth', 1],
  [2, 'eighth', 0],
  [1, '16th', 0],
];

/** Longer values may only start where they keep the beat readable (e.g. no quarter note on a 16th off-beat). */
function allowedAt(length: number, pos: number): boolean {
  if (length === 16) return pos === 0;
  if (length >= 8) return pos % 4 === 0;
  if (length >= 4) return pos % 2 === 0;
  return true;
}

/** Split a duration starting at `pos` (ticks into the bar) into notatable values. */
export function splitDuration(pos: number, length: number): (typeof NOTE_VALUES)[number][] {
  const out: (typeof NOTE_VALUES)[number][] = [];
  while (length > 0) {
    const value = NOTE_VALUES.find(([l]) => l <= length && allowedAt(l, pos))!;
    out.push(value);
    pos += value[0];
    length -= value[0];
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

/**
 * Standard drum-kit staff positions by General MIDI key: cymbals as x noteheads above (crash on the ledger line,
 * hi-hat above the staff, ride on the top line), toms and snare in the spaces, kick and pedal hi-hat at the bottom.
 */
const DRUM_DISPLAY: Record<number, { step: string; octave: number; notehead?: string; foot?: boolean }> = {
  49: { step: 'A', octave: 5, notehead: 'x' }, // crash
  42: { step: 'G', octave: 5, notehead: 'x' }, // closed hi-hat
  51: { step: 'F', octave: 5, notehead: 'x' }, // ride
  50: { step: 'E', octave: 5 }, // high tom
  47: { step: 'D', octave: 5 }, // mid tom
  38: { step: 'C', octave: 5 }, // snare
  43: { step: 'A', octave: 4 }, // floor tom
  36: { step: 'F', octave: 4, foot: true }, // kick
  44: { step: 'D', octave: 4, notehead: 'x', foot: true }, // hi-hat pedal
};

/** One voice written into a staff. Drums use two voices on one staff: hands (stems up) and feet (stems down). */
interface Layer {
  staff: StaffDef;
  staffNo: number;
  voice: number;
  stem?: 'up' | 'down';
  hideRests?: boolean;
  only?: (pitch: number) => boolean;
}

function layersOf(def: PartDef): Layer[] {
  if (def.kind === 'drums') {
    return [
      { staff: def.staves[0], staffNo: 1, voice: 1, stem: 'up', only: (p) => DRUM_DISPLAY[p] !== undefined && !DRUM_DISPLAY[p].foot },
      { staff: def.staves[0], staffNo: 1, voice: 2, stem: 'down', hideRests: true, only: (p) => DRUM_DISPLAY[p]?.foot === true },
    ];
  }
  return def.staves.map((staff, i) => ({ staff, staffNo: i + 1, voice: i * 4 + 1 }));
}

function clefXml(clef: Clef, number: number): string {
  const [sign, line] = clef === 'treble' ? ['G', 2] : clef === 'bass' ? ['F', 4] : ['percussion', 2];
  return `<clef number="${number}"><sign>${sign}</sign><line>${line}</line></clef>`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

interface MeasureCtx {
  part: ScorePart;
  keyFifths: number;
  layer: Layer;
}

function staffMeasureXml(events: Event[], measureStart: number, ctx: MeasureCtx): string {
  const measureEnd = measureStart + MEASURE;
  const isDrums = ctx.part.def.kind === 'drums';
  const { layer } = ctx;
  const tail = (type: string, dots: number, extra = '') =>
    `<voice>${layer.voice}</voice><type>${type}</type>${'<dot/>'.repeat(dots)}${extra}<staff>${layer.staffNo}</staff>`;
  const restOpen = layer.hideRests ? '<note print-object="no">' : '<note>';

  let xml = '';
  let cursor = measureStart;
  const rest = (from: number, to: number) => {
    for (const [length, type, dots] of splitDuration(from - measureStart, to - from)) {
      xml += `${restOpen}<rest/><duration>${length}</duration>${tail(type, dots)}</note>`;
    }
  };

  const inMeasure = events.filter((e) => e.end > measureStart && e.start < measureEnd);
  if (inMeasure.length === 0) {
    return `${restOpen}<rest measure="yes"/><duration>${MEASURE}</duration><voice>${layer.voice}</voice><staff>${layer.staffNo}</staff></note>`;
  }

  for (const e of inMeasure) {
    if (e.start > cursor) rest(cursor, e.start);
    const segStart = Math.max(e.start, measureStart);
    const segEnd = Math.min(e.end, measureEnd);
    const pieces = splitDuration(segStart - measureStart, segEnd - segStart);
    pieces.forEach(([length, type, dots], i) => {
      const tieStop = i > 0 || e.start < measureStart;
      const tieStart = i < pieces.length - 1 || e.end > measureEnd;
      e.pitches.forEach((pitch, j) => {
        const chord = j > 0 ? '<chord/>' : '';
        const ties = (tieStop ? '<tie type="stop"/>' : '') + (tieStart ? '<tie type="start"/>' : '');
        const tied = (tieStop ? '<tied type="stop"/>' : '') + (tieStart ? '<tied type="start"/>' : '');
        const notations = tied ? `<notations>${tied}</notations>` : '';
        if (isDrums) {
          const d = DRUM_DISPLAY[pitch];
          const head = d.notehead ? `<notehead>${d.notehead}</notehead>` : '';
          xml += `<note>${chord}<unpitched><display-step>${d.step}</display-step><display-octave>${d.octave}</display-octave></unpitched><duration>${length}</duration>${tail(type, dots, `<stem>${layer.stem ?? 'up'}</stem>${head}`)}</note>`;
        } else {
          xml += `<note>${chord}${pitchXml(pitch, ctx.keyFifths)}<duration>${length}</duration>${ties}${tail(type, dots)}${notations}</note>`;
        }
      });
    });
    cursor = segEnd;
  }
  if (cursor < measureEnd) rest(cursor, measureEnd);
  return xml;
}

export function buildMusicXml(title: string, parts: ScorePart[], settings: ScoreSettings, tl = makeTimeline(settings, parts), printed?: PrintedBars): string {
  const layersByPart = parts.map((p) => layersOf(p.def));
  const eventsByPart = parts.map((p, pi) => layersByPart[pi].map((l) => staffEvents(p, l.staff, tl, l.only)));
  const lastTick = Math.max(0, ...eventsByPart.flat(2).map((e) => e.end));
  const measureCount = printed?.drums.length ?? Math.max(1, Math.ceil(lastTick / MEASURE));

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
        const printedDrums = p.def.kind === 'drums' ? printedBar : undefined;
        xml += `<measure number="${printedBar?.number ?? m + 1}">`;
        if (m === 0) {
          const isDrums = p.def.kind === 'drums';
          const key = isDrums ? '' : `<key><fifths>${settings.keyFifths}</fifths><mode>${settings.keyMode}</mode></key>`;
          const stavesXml = staves.length > 1 ? `<staves>${staves.length}</staves>` : '';
          const clefs = staves.map((s, si) => clefXml(printedDrums ? 'bass' : s.clef, si + 1)).join('');
          const transpose = p.def.writtenOctaveShift
            ? `<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>${-p.def.writtenOctaveShift}</octave-change></transpose>`
            : '';
          xml += `<attributes><divisions>${DIVISIONS}</divisions>${key}<time${printedDrums ? ' symbol="common"' : ''}><beats>4</beats><beat-type>4</beat-type></time>${stavesXml}${clefs}${transpose}</attributes>`;
          if (pi === 0) {
            xml += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${settings.bpm}</per-minute></metronome></direction-type><sound tempo="${settings.bpm}"/></direction>`;
          }
        }
        if (printedDrums) xml += drumBarXml(printedDrums);
        else layersByPart[pi].forEach((layer, li) => {
          if (li > 0) xml += `<backup><duration>${MEASURE}</duration></backup>`;
          xml += staffMeasureXml(eventsByPart[pi][li], m * MEASURE, { part: p, keyFifths: settings.keyFifths, layer });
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

/**
 * Note values on the two rhythm grids: 4 steps per quarter note (sixteenths), or 6, where every eighth can be split
 * in three. On the second one a length of one or two steps is part of a sixteenth-note triplet.
 */
export type Grid = 4 | 6;

export interface NoteValue {
  length: number;
  type: string;
  dots: number;
  triplet?: boolean;
}

const value = (length: number, type: string, dots = 0): NoteValue => ({ length, type, dots });
const triplet = (length: number, type: string): NoteValue => ({ length, type, dots: 0, triplet: true });

/** Longest first. */
export const NOTE_VALUES: Record<Grid, NoteValue[]> = {
  4: [value(16, 'whole'), value(12, 'half', 1), value(8, 'half'), value(6, 'quarter', 1), value(4, 'quarter'), value(3, 'eighth', 1), value(2, 'eighth'), value(1, '16th')],
  6: [value(24, 'whole'), value(18, 'half', 1), value(12, 'half'), value(9, 'quarter', 1), value(6, 'quarter'), value(3, 'eighth'), triplet(2, 'eighth'), triplet(1, '16th')],
};

export const noteValue = (length: number, grid: Grid): NoteValue => NOTE_VALUES[grid].find((v) => v.length === length)!;

/** Steps in an eighth note; a triplet fills exactly one. */
export const eighth = (grid: Grid): number => grid / 2;

/** MusicXML of a triplet member: its place among the note's elements, and the bracket ends for its notations. */
export function tripletXml(v: NoteValue, at: number): { modification: string; notation: string } {
  if (!v.triplet) return { modification: '', notation: '' };
  const edge = at % 3 === 0 ? 'start' : (at + v.length) % 3 === 0 ? 'stop' : undefined;
  return {
    modification: '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>16th</normal-type></time-modification>',
    notation: edge ? `<tuplet type="${edge}" bracket="yes"/>` : '',
  };
}

/** The same for a beat split into one triplet of eighths (`of` 3) or two of sixteenths (6). */
export function beatTripletXml({ index, of }: { index: number; of: 3 | 6 }, placement: 'above' | 'below'): { modification: string; notation: string } {
  const edge = index % 3 === 0 ? 'start' : index % 3 === 2 ? 'stop' : undefined;
  return {
    modification: `<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes><normal-type>${of === 6 ? '16th' : 'eighth'}</normal-type></time-modification>`,
    notation: edge ? `<tuplet type="${edge}" bracket="yes" placement="${placement}"/>` : '',
  };
}

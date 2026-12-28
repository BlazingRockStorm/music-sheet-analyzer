import type { StemId } from './separate';

/** A sheet/mixer track: one of the separation stems, or a guitar role mapped from them. */
export type PartId = StemId | 'lead_guitar' | 'rhythm_guitar';
export const PART_IDS = ['vocals', 'lead_guitar', 'rhythm_guitar', 'guitar', 'piano', 'other', 'bass', 'drums'] as const satisfies readonly PartId[];

export interface Note {
  /** MIDI pitch (sounding). For drums: General MIDI percussion key. */
  pitch: number;
  start: number;
  duration: number;
  /** 0..1 */
  velocity: number;
  /** Copied from a printed score, not heard: always written. */
  copied?: boolean;
}

export type Clef = 'treble' | 'bass' | 'percussion';

export interface StaffDef {
  clef: Clef;
  /** Inclusive written-pitch range routed to this staff. */
  minPitch?: number;
  maxPitch?: number;
}

export interface PartDef {
  id: PartId;
  name: string;
  kind: 'pitched' | 'drums';
  /** 0-based General MIDI program. */
  midiProgram: number;
  staves: StaffDef[];
  /** Octaves the part is written above sounding pitch (guitar and bass read an octave up). */
  writtenOctaveShift: number;
  /** Max simultaneous notes kept per onset; 1 makes the line monophonic. */
  maxPolyphony: number;
  basicPitch?: { minFreq?: number; maxFreq?: number };
  /** Drop notes that are overtones of a louder note (distorted guitars ring strong harmonics). */
  removeOvertones?: boolean;
  color: string;
}

/** Highest note a guitar realistically plays (~24th fret on the high E string is 1319 Hz). */
const GUITAR_MAX_HZ = 1400;

/** Parts in score order (top to bottom). */
export const PARTS: PartDef[] = [
  { id: 'vocals', name: 'Vocals', kind: 'pitched', midiProgram: 53, staves: [{ clef: 'treble' }], writtenOctaveShift: 0, maxPolyphony: 1, basicPitch: { minFreq: 70, maxFreq: 1400 }, color: '#f472b6' },
  { id: 'lead_guitar', name: 'Lead Guitar', kind: 'pitched', midiProgram: 29, staves: [{ clef: 'treble' }], writtenOctaveShift: 1, maxPolyphony: 2, basicPitch: { minFreq: 70, maxFreq: GUITAR_MAX_HZ }, removeOvertones: true, color: '#f97316' },
  { id: 'rhythm_guitar', name: 'Rhythm Guitar', kind: 'pitched', midiProgram: 27, staves: [{ clef: 'treble' }], writtenOctaveShift: 1, maxPolyphony: 6, basicPitch: { minFreq: 70, maxFreq: GUITAR_MAX_HZ }, removeOvertones: true, color: '#fdba74' },
  { id: 'guitar', name: 'Guitar', kind: 'pitched', midiProgram: 27, staves: [{ clef: 'treble' }], writtenOctaveShift: 1, maxPolyphony: 6, basicPitch: { minFreq: 70, maxFreq: GUITAR_MAX_HZ }, removeOvertones: true, color: '#fb923c' },
  { id: 'piano', name: 'Piano', kind: 'pitched', midiProgram: 0, staves: [{ clef: 'treble', minPitch: 60 }, { clef: 'bass', maxPitch: 59 }], writtenOctaveShift: 0, maxPolyphony: 5, color: '#60a5fa' },
  { id: 'other', name: 'Other', kind: 'pitched', midiProgram: 48, staves: [{ clef: 'treble' }], writtenOctaveShift: 0, maxPolyphony: 4, color: '#a78bfa' },
  { id: 'bass', name: 'Bass', kind: 'pitched', midiProgram: 33, staves: [{ clef: 'bass' }], writtenOctaveShift: 1, maxPolyphony: 1, basicPitch: { minFreq: 30, maxFreq: 450 }, color: '#34d399' },
  { id: 'drums', name: 'Drums', kind: 'drums', midiProgram: 0, staves: [{ clef: 'percussion' }], writtenOctaveShift: 0, maxPolyphony: 3, color: '#facc15' },
];

export function partDef(id: PartId): PartDef {
  return PARTS.find((p) => p.id === id)!;
}


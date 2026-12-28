// Mirrors server/src/pipeline.ts and server/src/jobs.ts.

export type StemId = 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano' | 'lead_guitar' | 'rhythm_guitar';

/** Instrument roles in score order, with display names. */
export const INSTRUMENTS: { id: StemId; name: string }[] = [
  { id: 'vocals', name: 'Vocals' },
  { id: 'lead_guitar', name: 'Lead guitar' },
  { id: 'rhythm_guitar', name: 'Rhythm guitar' },
  { id: 'guitar', name: 'Guitar' },
  { id: 'piano', name: 'Piano' },
  { id: 'other', name: 'Other (keys, synths, strings…)' },
  { id: 'bass', name: 'Bass' },
  { id: 'drums', name: 'Drums' },
];
export type Stage = 'queued' | 'decoding' | 'separating' | 'encoding' | 'transcribing' | 'scoring' | 'done';
export type KeyMode = 'major' | 'minor';

export interface ScoreSettings {
  bpm: number;
  beatOffset: number;
  keyFifths: number;
  keyMode: KeyMode;
  subdivision?: 2 | 4 | 6;
  /** Sixteenths played swung, written straight. */
  swing?: boolean;
  /** A time (s) inside each bar of only two beats. */
  shortBars?: number[];
  firstBar?: number;
}

export type TomId = 'tom_high' | 'tom_mid' | 'tom_floor';
export type CymbalId = 'hihat' | 'ride' | 'crash';

export const TOMS: { id: TomId; name: string }[] = [
  { id: 'tom_high', name: 'Rack tom (high)' },
  { id: 'tom_mid', name: 'Rack tom 2 (mid)' },
  { id: 'tom_floor', name: 'Floor tom' },
];

export const CYMBALS: { id: CymbalId; name: string }[] = [
  { id: 'hihat', name: 'Hi-hat' },
  { id: 'ride', name: 'Ride' },
  { id: 'crash', name: 'Crash' },
];

export interface ProcessingPlan {
  lineup: StemId[];
  instruments: StemId[];
  drumToms: TomId[];
  drumCymbals: CymbalId[];
  bpm: number | null;
  keyFifths: number | null;
  keyMode: KeyMode | null;
  rhythm: 'sixteenth' | 'eighth' | 'triplet';
}

export const DEFAULT_PLAN: ProcessingPlan = { lineup: [], instruments: [], drumToms: [], drumCymbals: [], bpm: null, keyFifths: null, keyMode: null, rhythm: 'sixteenth' };

// CHAT OFF
// export interface ChatMessage {
//   role: 'user' | 'assistant';
//   content: string;
// }

export interface StemInfo {
  /** "crowd" is the audience before and after the music. */
  id: StemId | 'crowd';
  name: string;
  color: string;
  file: string;
  levelDb: number;
  active: boolean;
  peaks: number[];
}

export interface PartOutput {
  id: StemId;
  name: string;
  noteCount: number;
  musicxml: string;
  midi: string;
}

export interface Accuracy {
  /** 0-100 */
  percent: number;
  source: 'estimate' | 'bandscore';
  parts: Partial<Record<StemId, number>>;
}

export interface Section {
  kind: 'intro' | 'verse' | 'pre-chorus' | 'chorus' | 'bridge' | 'interlude' | 'outro';
  name: string;
  /** Seconds. */
  start: number;
  end: number;
}

export interface JobResult {
  durationSec: number;
  stems: StemInfo[];
  parts: PartOutput[];
  full: { musicxml: string; midi: string } | null;
  timelineOrigin: number;
  /** Set when the sheet follows a tempo that wanders; timelineOrigin then counts in even beats (see followTime). */
  beats?: { bpm: number; times: number[] };
  sections?: Section[];
  detected: ScoreSettings & { keyName: string };
  settings: ScoreSettings & { keyName: string };
  accuracy?: Accuracy;
  revision: number;
}

export interface Job {
  id: string;
  title: string;
  fileName: string;
  createdAt: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  stage: Stage;
  progress: number;
  error?: string;
  plan?: ProcessingPlan;
  // CHAT OFF
  // conversation?: ChatMessage[];
  result?: JobResult;
}

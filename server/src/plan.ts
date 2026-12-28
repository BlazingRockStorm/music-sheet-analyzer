import { z } from 'zod';
import { CYMBAL_IDS, TOM_IDS } from './drums';
import { PART_IDS } from './parts';

/** What the user asked for before processing; every field falls back to automatic behaviour. */
export const PlanSchema = z.object({
  lineup: z
    .array(z.enum(PART_IDS))
    .describe(
      'Every instrument actually playing in the song, only if the user described it. Empty array = unknown (use the six separation stems as they are).',
    ),
  instruments: z
    .array(z.enum(PART_IDS))
    .describe('Instruments to write sheet music for, when the user wants only some. Empty array = all of them.'),
  bpm: z.number().nullable().describe('Tempo in quarter notes per minute, only if the user stated it. null = detect automatically.'),
  keyFifths: z
    .number()
    .int()
    .nullable()
    .describe('Key signature as circle-of-fifths position, -7 (7 flats) to 7 (7 sharps), only if the user stated the key. null = detect.'),
  keyMode: z.enum(['major', 'minor']).nullable().describe('Mode of the stated key. null when keyFifths is null.'),
  drumToms: z
    .array(z.enum(TOM_IDS))
    .describe('Toms on the drum kit, only if the user said: tom_high (a single rack tom, or the higher of two), tom_mid (second rack tom), tom_floor. Empty = unknown.'),
  drumCymbals: z
    .array(z.enum(CYMBAL_IDS))
    .describe('Cymbals the drummer plays, only if the user listed them: hihat, ride, crash. Empty = unknown.'),
  rhythm: z
    .enum(['sixteenth', 'eighth', 'triplet'])
    .describe('Smallest note value on the sheet: "sixteenth" (default, detailed) "eighth" (simpler, easier to read), or "triplet" (eighths split in three: songs with a shuffle, swing or triplet feel).'),
});

export type ProcessingPlan = z.infer<typeof PlanSchema>;

export const DEFAULT_PLAN: ProcessingPlan = { lineup: [], instruments: [], bpm: null, keyFifths: null, keyMode: null, drumToms: [], drumCymbals: [], rhythm: 'sixteenth' };

/** Clamp values the schema can't express (ranges) so a plan is always safe to run. */
export function normalizePlan(plan: ProcessingPlan): ProcessingPlan {
  const bpm = plan.bpm !== null && Number.isFinite(plan.bpm) && plan.bpm >= 30 && plan.bpm <= 300 ? Math.round(plan.bpm * 10) / 10 : null;
  const keyFifths = plan.keyFifths !== null && plan.keyFifths >= -7 && plan.keyFifths <= 7 ? plan.keyFifths : null;
  // "Guitar" is the generic single-guitar role; with lead/rhythm roles present it would duplicate one of them.
  const withoutGeneric = (ids: ProcessingPlan['lineup']) =>
    ids.some((id) => id === 'lead_guitar' || id === 'rhythm_guitar') ? ids.filter((id) => id !== 'guitar') : ids;
  return {
    lineup: withoutGeneric([...new Set(plan.lineup ?? [])]),
    instruments: withoutGeneric([...new Set(plan.instruments)]),
    bpm,
    keyFifths,
    keyMode: keyFifths === null ? null : (plan.keyMode ?? 'major'),
    drumToms: [...new Set(plan.drumToms ?? [])],
    drumCymbals: [...new Set(plan.drumCymbals ?? [])],
    rhythm: plan.rhythm,
  };
}

// CHAT OFF
// export interface ChatMessage {
//   role: 'user' | 'assistant';
//   content: string;
// }

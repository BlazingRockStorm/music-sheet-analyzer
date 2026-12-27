import type { PartId } from './parts';

/**
 * How much of a transcription is probably right, without knowing the real score. The models say how sure they are of
 * every note; on music with a known score that they were not trained on (scripts/note-train.ts, drum-train.ts) we
 * counted how often they are right when they are that sure, and how many written notes they do not notice at all.
 */
export interface Calibration {
  /** Certainty levels, ascending, and the share of notes that are right at each. */
  at: number[];
  right: number[];
  /** Share of the written notes that show up among the candidates at all. */
  reach: number;
}

/** Notes right, notes found and notes really in the music. */
export interface NoteCounts {
  right: number;
  found: number;
  written: number;
}

export interface Accuracy {
  /** 0-100. For an estimate, the balance of wrong and missed notes (F1). */
  percent: number;
  /** `bandscore`: the sheets are copied from a printed score, nothing was guessed. */
  source: 'estimate' | 'bandscore';
  parts: Partial<Record<PartId, number>>;
}

/** Candidates below this certainty are practically never notes. */
export const LOWEST_CERTAINTY = 0.05;
const LEVELS = [LOWEST_CERTAINTY, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01];

export const f1 = ({ right, found, written }: NoteCounts) => (2 * right) / (found + written || 1);
export const addCounts = (a: NoteCounts, b: NoteCounts): NoteCounts => ({ right: a.right + b.right, found: a.found + b.found, written: a.written + b.written });

export function calibrate(candidates: { certainty: number; right: boolean }[], written: number): Calibration {
  let groups = LEVELS.slice(1).flatMap((to, i) => {
    const inside = candidates.filter((c) => c.certainty >= LEVELS[i] && c.certainty < to);
    return inside.length ? [{ n: inside.length, sum: inside.reduce((s, c) => s + c.certainty, 0), right: inside.filter((c) => c.right).length }] : [];
  });
  // Being surer never means being wrong more often: merge levels where chance says otherwise.
  for (let i = 1; i < groups.length; ) {
    const [a, b] = [groups[i - 1], groups[i]];
    if (a.right / a.n <= b.right / b.n) i++;
    else {
      groups = [...groups.slice(0, i - 1), { n: a.n + b.n, sum: a.sum + b.sum, right: a.right + b.right }, ...groups.slice(i + 1)];
      i = Math.max(1, i - 1);
    }
  }
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return { at: groups.map((g) => round(g.sum / g.n)), right: groups.map((g) => round(g.right / g.n)), reach: round(Math.min(1, candidates.filter((c) => c.right).length / (written || 1))) };
}

function chanceRight({ at, right }: Calibration, certainty: number): number {
  const i = at.findIndex((a) => a >= certainty);
  if (i === 0) return right[0];
  if (i < 0) return right.at(-1) ?? 0;
  return right[i - 1] + ((right[i] - right[i - 1]) * (certainty - at[i - 1])) / (at[i] - at[i - 1]);
}

/** Expected counts, given the certainty of every candidate; those from `threshold` on were written down. */
export function expectedCounts(certainties: number[], threshold: number, calibration: Calibration): NoteCounts {
  const counts = { right: 0, found: 0, written: 0 };
  for (const c of certainties) {
    const chance = chanceRight(calibration, c);
    counts.written += chance / (calibration.reach || 1);
    if (c < threshold) continue;
    counts.found++;
    counts.right += chance;
  }
  return counts;
}

/** Undefined when no part could be estimated. Parts without a trained model are left out. */
export function estimateAccuracy(parts: { id: PartId; expected?: NoteCounts }[]): Accuracy | undefined {
  const known = parts.flatMap((p) => (p.expected && p.expected.found > 0 ? [{ id: p.id, expected: p.expected }] : []));
  if (!known.length) return undefined;
  const percent = (c: NoteCounts) => Math.round(100 * f1(c));
  return {
    percent: percent(known.map((p) => p.expected).reduce(addCounts)),
    source: 'estimate',
    parts: Object.fromEntries(known.map((p) => [p.id, percent(p.expected)])),
  };
}

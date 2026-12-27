import type { Accuracy, Job, Stage } from './types';

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const STAGES: { id: Stage; label: string; weight: number }[] = [
  { id: 'decoding', label: 'Reading audio', weight: 0.02 },
  { id: 'separating', label: 'Separating instruments', weight: 0.66 },
  { id: 'encoding', label: 'Saving stems', weight: 0.1 },
  { id: 'transcribing', label: 'Transcribing notes', weight: 0.2 },
  { id: 'scoring', label: 'Writing sheet music', weight: 0.02 },
];

/** Overall 0..1 progress across all stages. */
export function overallProgress(job: Job): number {
  if (job.status === 'done') return 1;
  let total = 0;
  for (const stage of STAGES) {
    if (stage.id === job.stage) return total + stage.weight * job.progress;
    total += stage.weight;
  }
  return 0;
}

export function statusLabel(job: Job): string {
  if (job.status === 'done') return 'Ready';
  if (job.status === 'error') return 'Failed';
  if (job.status === 'queued') return 'Waiting';
  return `${Math.round(overallProgress(job) * 100)}%`;
}

export function accuracyLabel({ percent, source }: Accuracy): string {
  return source === 'bandscore' ? `${percent}% · from bandscore` : `≈ ${percent}% accurate`;
}

export function accuracyHint({ source }: Accuracy): string {
  return source === 'bandscore'
    ? 'The sheets are copied from the printed bandscore, not transcribed by ear.'
    : 'Rough estimate from how sure the app is of each note, counting wrong and missed notes. Not checked against a real score.';
}

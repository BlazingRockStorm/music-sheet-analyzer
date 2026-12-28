import type { Cursor } from 'opensheetmusicdisplay';

const EPS = 1e-6;

/** Song time to time on the sheet, which is written at an even tempo even where the band sped up or slowed down. */
export function followTime(beats: { bpm: number; times: number[] } | undefined): (time: number) => number {
  if (!beats) return (time) => time;
  const { bpm, times } = beats;
  let i = 0;
  return (time) => {
    while (i > 0 && times[i] > time) i--;
    while (i + 2 < times.length && times[i + 1] <= time) i++;
    return times[0] + ((i + (time - times[i]) / (times[i + 1] - times[i])) * 60) / bpm;
  };
}

/** Puts the cursor on the last note at or before `target` (whole notes from the start), redrawing it once. */
export function moveCursorTo(cursor: Cursor, target: number): void {
  if (cursor.Iterator.CurrentEnrolledTimestamp.RealValue > target + EPS) cursor.reset();
  const iterator = cursor.Iterator;
  // Looks one note ahead on a copy: stepping back over hidden notes does not return to where it started.
  const ahead = iterator.clone();
  ahead.SkipInvisibleNotes = iterator.SkipInvisibleNotes;
  let steps = 0;
  for (;;) {
    ahead.moveToNextVisibleVoiceEntry(false);
    if (ahead.EndReached || ahead.CurrentEnrolledTimestamp.RealValue > target + EPS) break;
    steps++;
  }
  if (steps === 0) return;
  for (let i = 0; i < steps; i++) iterator.moveToNextVisibleVoiceEntry(false);
  cursor.update();
}

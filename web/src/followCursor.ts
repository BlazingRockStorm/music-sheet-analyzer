import type { Cursor } from 'opensheetmusicdisplay';

const EPS = 1e-6;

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

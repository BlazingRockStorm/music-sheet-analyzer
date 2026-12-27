import tonejsMidi from '@tonejs/midi';
import type { ScorePart, Timeline } from './score';

const { Midi } = tonejsMidi;

/**
 * Standard MIDI file with one track per part. Notes keep their original (unquantized) timing,
 * shifted so the detected downbeat lines up with the DAW bar grid at the detected tempo.
 */
export function buildMidi(parts: ScorePart[], bpm: number, tl: Timeline): Buffer {
  const midi = new Midi();
  midi.header.setTempo(bpm);
  midi.header.timeSignatures.push({ ticks: 0, timeSignature: [4, 4] });

  let channel = 0;
  for (const part of parts) {
    const track = midi.addTrack();
    track.name = part.def.name;
    if (part.def.kind === 'drums') {
      track.channel = 9;
    } else {
      if (channel === 9) channel++;
      track.channel = channel++;
      track.instrument.number = part.def.midiProgram;
    }
    for (const n of part.notes) {
      const time = n.start - tl.origin;
      if (time < 0) continue;
      track.addNote({ midi: n.pitch, time, duration: Math.max(0.02, n.duration), velocity: n.velocity });
    }
  }
  return Buffer.from(midi.toArray());
}

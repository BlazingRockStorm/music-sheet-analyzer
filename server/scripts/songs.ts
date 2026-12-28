/**
 * Songs to train on, those marked "verified" and not "use": "test" in info.json: training_data/<song> aligned to its recording, and the recording's stems in the app.
 * WITHOUT=<folder> leaves a song out, to see what it adds.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOBS_DIR, ROOT } from '../src/config';

export interface LabelledNote {
  time: number;
  duration: number;
  pitch: number;
}

export interface Song {
  name: string;
  recording: 'record' | 'live';
  stem: (part: string) => string;
  parts: Record<string, LabelledNote[]>;
  /** Played bar a time falls in. */
  barAt: (time: number) => number;
  /** Position within its bar, 0-1. */
  phase: (time: number) => number;
}

export function listSongs(): Song[] {
  const root = join(ROOT, 'training_data');
  return readdirSync(root).flatMap((name) => {
    const aligned = join(root, name, 'aligned.json');
    const stems = join(JOBS_DIR, `score-${name}`, 'stems');
    if (!existsSync(aligned) || !existsSync(stems) || process.env.WITHOUT === name) return [];
    const { recording, verified, use } = JSON.parse(readFileSync(join(root, name, 'info.json'), 'utf8')) as { recording: Song['recording']; verified: boolean; use?: 'train' | 'test' };
    // A test song must stay unheard, or its score says nothing about new songs.
    if (!verified || use === 'test') return [];
    const { parts, beats, barStarts } = JSON.parse(readFileSync(aligned, 'utf8')) as { parts: Song['parts']; beats: (number | null)[]; barStarts?: number[] };
    const starts = barStarts ?? Array.from({ length: Math.ceil(beats.length / 4) }, (_, i) => 4 * i);
    const bars = starts.flatMap((b, bar) => (beats[b] != null ? [{ bar, t: beats[b] }] : []));
    // A hit written on a bar line may sound a little before it.
    const find = (time: number) => bars.findLast((b) => b.t <= time + 0.03) ?? bars[0];
    const length = (bars.at(-1)!.t - bars[0].t) / (bars.at(-1)!.bar - bars[0].bar);
    return [{ name, recording, stem: (part: string) => join(stems, `${part}.mp3`), parts, barAt: (t: number) => find(t).bar, phase: (t: number) => (t - find(t).t) / length }];
  });
}

/** Splits bars into groups so that bars with the same notes, such as repeats, never end up in different groups. */
export function groupBars(song: Song, notes: LabelledNote[], groups: number): (time: number) => number {
  const content = new Map<number, string>();
  for (const n of notes) {
    const bar = song.barAt(n.time);
    content.set(bar, `${content.get(bar) ?? ''}${Math.round(song.phase(n.time) * 48)}:${n.pitch} `);
  }
  const hash = (text: string) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1000003, 7);
  return (time) => {
    const bar = song.barAt(time);
    return (content.has(bar) ? hash(content.get(bar)!) : bar) % groups;
  };
}

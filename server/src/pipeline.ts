import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ANALYSIS_SR, decodeStereo, encodeMp3, rms, toAnalysisMono, type Stereo } from './audio';
import { detectKey, estimateTempo, keyFromFifths } from './analysis';
import { MAX_DURATION_SEC } from './config';
import { estimateAccuracy, type Accuracy, type NoteCounts } from './accuracy';
import { transcribeDrums } from './drums';
import { buildMidi } from './midi';
import { audioKey, chordalShare, resolveLineup, type OutputPart } from './lineup';
import { PARTS, type Note, type PartId } from './parts';
import type { ProcessingPlan } from './plan';
import type { DrumBar } from './drum-notation';
import { buildMusicXml, makeTimeline, type GivenBars, type PrintedBars, type ScorePart, type ScoreSettings, type Timeline } from './score';
import { separate, type StemId } from './separate';
import { splitGuitars } from './stereo';
import { transcribePitched } from './transcribe';

/** A stem quieter than this relative to the full mix is treated as absent (no sheet generated). */
const ACTIVE_STEM_DB = -24;

export type Stage = 'queued' | 'decoding' | 'separating' | 'encoding' | 'transcribing' | 'scoring' | 'done';

export interface StemInfo {
  id: PartId;
  name: string;
  color: string;
  file: string;
  /** RMS level relative to the mix, in dB. */
  levelDb: number;
  /** Whether the track gets transcribed: in the lineup, or loud enough when the lineup is unknown. */
  active: boolean;
  /** Waveform overview: per-bucket peak amplitude, 0..255. */
  peaks: number[];
}

export interface PartOutput {
  id: PartId;
  name: string;
  noteCount: number;
  musicxml: string;
  midi: string;
}

export interface JobResult {
  durationSec: number;
  stems: StemInfo[];
  parts: PartOutput[];
  full: { musicxml: string; midi: string } | null;
  /** Song time (s) where bar 1 of the sheets begins. */
  timelineOrigin: number;
  detected: ScoreSettings & { keyName: string };
  settings: ScoreSettings & { keyName: string };
  /** How much of the sheets is probably right; absent when nothing could be estimated. */
  accuracy?: Accuracy;
  /** Bumped whenever sheet files are regenerated, for cache busting. */
  revision: number;
}

/** Raw transcription kept on disk so the sheet can be regenerated with different tempo/key. */
export interface Analysis {
  title: string;
  parts: { id: PartId; notes: Note[] }[];
  /** Songs copied from a printed score: the drum staff as printed, one bar after another from `start` (seconds) at `bpm`. */
  printed?: { bpm: number; start: number; drums: DrumBar[] };
  /** Bars the user supplied for this song. They replace what is heard from `start` to `end` seconds, also when it is transcribed again. */
  given?: GivenBars & { end: number; parts: { id: PartId; notes: Note[] }[] };
}

export function useGivenBars(analysis: Analysis): Analysis {
  const { given } = analysis;
  if (!given) return analysis;
  const EARLY = 0.1; // a note of the first bar may be heard a little before it
  const inside = (n: Note) => n.start >= given.start - EARLY && n.start < given.end - EARLY;
  return {
    ...analysis,
    parts: analysis.parts.map((part) => {
      const own = given.parts.find((p) => p.id === part.id);
      if (!own) return part;
      const around = part.notes.filter((n) => !inside(n)).map((n) => (n.start < given.start ? { ...n, duration: Math.min(n.duration, given.start - n.start) } : n));
      return { ...part, notes: [...around, ...own.notes].sort((a, b) => a.start - b.start) };
    }),
  };
}

type Report = (stage: Stage, progress: number) => void;

export async function processSong(dir: string, inputPath: string, title: string, plan: ProcessingPlan, report: Report): Promise<JobResult> {
  report('decoding', 0);
  const mix = await decodeStereo(inputPath);
  const durationSec = mix[0].length / 44100;
  if (durationSec < 1) throw new Error('Audio is shorter than one second or could not be decoded.');
  if (durationSec > MAX_DURATION_SEC) {
    throw new Error(`Song is ${Math.round(durationSec / 60)} min long; the limit is ${MAX_DURATION_SEC / 60} min.`);
  }
  const mixMono = await toAnalysisMono(mix);
  const tracks = resolveLineup(plan.lineup);
  // Full-rate stereo stems are large (~1 GB for 8 min); only their 22 kHz mono versions outlive this call.
  const { stemInfos, monoByAudio } = await separateAndEncode(dir, mix, tracks, plan.lineup.length > 0, report);

  report('transcribing', 0);
  const analysis: Analysis = { title, parts: [] };
  const expected = new Map<PartId, NoteCounts | undefined>();
  const wanted = (id: PartId) => plan.instruments.length === 0 || plan.instruments.includes(id);
  const toTranscribe = tracks.filter((o) => o.transcribe && monoByAudio.has(audioKey(o)) && wanted(o.def.id));
  for (const [i, output] of toTranscribe.entries()) {
    const audio = monoByAudio.get(audioKey(output))!;
    const heard =
      output.def.kind === 'drums'
        ? transcribeDrums(audio, { toms: plan.drumToms, cymbals: plan.drumCymbals })
        : await transcribePitched(audio, output.def, (f) => report('transcribing', (i + f) / toTranscribe.length));
    analysis.parts.push({ id: output.def.id, notes: heard.notes });
    expected.set(output.def.id, heard.expected);
    report('transcribing', (i + 1) / toTranscribe.length);
  }
  if (swapGuitarsIfNeeded(tracks, analysis, stemInfos)) {
    const lead = expected.get('lead_guitar');
    expected.set('lead_guitar', expected.get('rhythm_guitar')).set('rhythm_guitar', lead);
  }
  await writeFile(path.join(dir, 'analysis.json'), JSON.stringify(analysis));

  report('scoring', 0);
  const subdivision = ({ eighth: 2, sixteenth: 4, triplet: 6 } as const)[plan.rhythm];
  const tempo = estimateTempo(mixMono, ANALYSIS_SR);
  const key = detectKey(analysis.parts.filter((p) => partKind(p.id) === 'pitched').flatMap((p) => p.notes));
  const detected = { bpm: tempo.bpm, beatOffset: round3(tempo.beatOffset), keyFifths: key.fifths, keyMode: key.mode, keyName: key.name, subdivision } as const;

  // Requested values win over detection; a requested tempo still needs its bar lines placed.
  const requestedTempo = plan.bpm ? estimateTempo(mixMono, ANALYSIS_SR, plan.bpm) : tempo;
  const requestedKey = plan.keyFifths !== null ? keyFromFifths(plan.keyFifths, plan.keyMode ?? 'major') : key;
  const settings = {
    ...detected,
    bpm: requestedTempo.bpm,
    beatOffset: round3(requestedTempo.beatOffset),
    keyFifths: requestedKey.fifths,
    keyMode: requestedKey.mode,
    keyName: requestedKey.name,
  };

  const outputs = await writeSheets(dir, analysis, settings);
  report('done', 1);
  return { durationSec, stems: stemInfos, ...outputs, detected, settings, accuracy: estimateAccuracy([...expected].map(([id, e]) => ({ id, expected: e }))), revision: 1 };
}

export function peaks([l, r]: Stereo, buckets = 1000): number[] {
  const size = Math.max(1, Math.floor(l.length / buckets));
  const out: number[] = [];
  for (let b = 0; b < buckets && b * size < l.length; b++) {
    let max = 0;
    for (let i = b * size; i < Math.min(l.length, (b + 1) * size); i++) max = Math.max(max, Math.abs(l[i]), Math.abs(r[i]));
    out.push(Math.min(255, Math.round(max * 255)));
  }
  return out;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export const partKind = (id: PartId) => PARTS.find((p) => p.id === id)?.kind;

/**
 * The stereo split assumes the lead guitar sits in the centre. If the centre part turns out to be the one playing
 * chords, the mix is the other way round: swap the two parts' notes and audio.
 */
function swapGuitarsIfNeeded(tracks: OutputPart[], analysis: Analysis, stemInfos: StemInfo[]): boolean {
  if (!tracks.some((t) => t.split)) return false;
  const lead = analysis.parts.find((p) => p.id === 'lead_guitar');
  const rhythm = analysis.parts.find((p) => p.id === 'rhythm_guitar');
  if (!lead || !rhythm || chordalShare(lead.notes) <= chordalShare(rhythm.notes) + 0.1) return false;
  [lead.notes, rhythm.notes] = [rhythm.notes, lead.notes];
  const leadStem = stemInfos.find((s) => s.id === 'lead_guitar');
  const rhythmStem = stemInfos.find((s) => s.id === 'rhythm_guitar');
  if (leadStem && rhythmStem) {
    [leadStem.file, rhythmStem.file] = [rhythmStem.file, leadStem.file];
    [leadStem.peaks, rhythmStem.peaks] = [rhythmStem.peaks, leadStem.peaks];
    [leadStem.levelDb, rhythmStem.levelDb] = [rhythmStem.levelDb, leadStem.levelDb];
  }
  return true;
}

function sumStereo(parts: Stereo[]): Stereo {
  if (parts.length === 1) return parts[0];
  const n = parts[0][0].length;
  const out: Stereo = [new Float32Array(n), new Float32Array(n)];
  for (const part of parts) {
    for (let ch = 0; ch < 2; ch++) {
      const src = part[ch];
      const dst = out[ch];
      for (let i = 0; i < n; i++) dst[i] += src[i];
    }
  }
  return out;
}

export async function separateAndEncode(dir: string, mix: Stereo, outputs: OutputPart[], lineupKnown: boolean, report: Report) {
  const mixRms = rms(mix);
  report('separating', 0);
  const stems = await separate(mix, (f) => report('separating', f));

  report('encoding', 0);
  await mkdir(path.join(dir, 'stems'), { recursive: true });
  const stemInfos: StemInfo[] = [];
  const monoByAudio = new Map<string, Float32Array>();
  let guitars: { lead: Stereo; rhythm: Stereo } | undefined;
  for (const [i, output] of outputs.entries()) {
    const { def } = output;
    let parts = output.sources.map((s) => stems[s]);
    if (output.split) {
      // Lead and rhythm guitar share the guitar stem: take its centre or its sides instead of all of it.
      guitars ??= splitGuitars(stems.guitar);
      parts = [output.split === 'lead' ? guitars.lead : guitars.rhythm, ...output.sources.filter((s) => s !== 'guitar').map((s) => stems[s])];
    }
    const audio = sumStereo(parts);
    const file = `stems/${def.id}.mp3`;
    await encodeMp3(audio, path.join(dir, file));
    const levelDb = 20 * Math.log10(Math.max(rms(audio), 1e-9) / Math.max(mixRms, 1e-9));
    // A user-described lineup is trusted even for quiet parts; otherwise quiet stems are treated as bleed.
    const active = output.transcribe && (lineupKnown || levelDb > ACTIVE_STEM_DB);
    const key = audioKey(output);
    if (active && !monoByAudio.has(key)) monoByAudio.set(key, await toAnalysisMono(audio));
    stemInfos.push({ id: def.id, name: def.name, color: def.color, file, levelDb: Math.round(levelDb * 10) / 10, active, peaks: peaks(audio) });
    report('encoding', (i + 1) / outputs.length);
  }
  return { stemInfos, monoByAudio };
}

/** (Re)generate MusicXML + MIDI for every part and the full score. */
/** The printed bars from the sheet's first measure on; none if the user moved the bar lines away from the printed ones. */
function printedBars({ printed }: Analysis, settings: ScoreSettings, tl: Timeline): PrintedBars | undefined {
  if (!printed || printed.bpm !== settings.bpm || tl.grid !== 4) return undefined;
  const skipped = (tl.origin - printed.start) / tl.measureSec;
  if (Math.abs(skipped - Math.round(skipped)) > 0.01 || skipped < -0.01) return undefined;
  return { drums: printed.drums.slice(Math.round(skipped)) };
}

export async function writeSheets(dir: string, analysis: Analysis, settings: ScoreSettings) {
  await mkdir(path.join(dir, 'sheets'), { recursive: true });
  const scoreParts: ScorePart[] = PARTS.flatMap((def) => {
    const notes = analysis.parts.find((p) => p.id === def.id)?.notes;
    return notes && notes.length > 0 ? [{ def, notes }] : [];
  });
  if (scoreParts.length === 0) return { parts: [], full: null, timelineOrigin: 0 };

  // All files share one timeline so bar numbers line up across parts.
  const tl = makeTimeline(settings, scoreParts);
  const printed = printedBars(analysis, settings, tl);
  const parts: PartOutput[] = [];
  for (const sp of scoreParts) {
    const musicxml = `sheets/${sp.def.id}.musicxml`;
    const midi = `sheets/${sp.def.id}.mid`;
    await writeFile(path.join(dir, musicxml), buildMusicXml(`${analysis.title} — ${sp.def.name}`, [sp], settings, tl, printed, analysis.given));
    await writeFile(path.join(dir, midi), buildMidi([sp], settings.bpm, tl));
    parts.push({ id: sp.def.id, name: sp.def.name, noteCount: sp.notes.length, musicxml, midi });
  }
  const full = { musicxml: 'sheets/full-score.musicxml', midi: 'sheets/full-score.mid' };
  await writeFile(path.join(dir, full.musicxml), buildMusicXml(analysis.title, scoreParts, settings, tl, printed, analysis.given));
  await writeFile(path.join(dir, full.midi), buildMidi(scoreParts, settings.bpm, tl));
  return { parts, full, timelineOrigin: tl.origin };
}

export async function rescore(dir: string, result: JobResult, settings: ScoreSettings): Promise<JobResult> {
  const analysis: Analysis = JSON.parse(await readFile(path.join(dir, 'analysis.json'), 'utf8'));
  const outputs = await writeSheets(dir, analysis, settings);
  const keyName = keyFromFifths(settings.keyFifths, settings.keyMode).name;
  return { ...result, ...outputs, settings: { ...settings, keyName }, revision: result.revision + 1 };
}

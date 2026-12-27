import { partDef, PARTS, type Note, type PartDef, type PartId } from './parts';
import { STEM_IDS, type StemId } from './separate';

/** A mixer track / sheet: the sum of one or more separation stems. */
export interface OutputPart {
  def: PartDef;
  sources: StemId[];
  /**
   * When lead and rhythm guitar share the guitar stem, it is split by stereo position:
   * the lead takes the centre, the rhythm the sides (swapped later if the transcription says otherwise).
   */
  split?: 'lead' | 'rhythm';
  /** False for a mixer-only track holding audio no instrument in the lineup claimed. */
  transcribe: boolean;
}

/** Stems that are only bleed when the user lists the lineup are folded into the first of these parts. */
const LEFTOVER_HOSTS: PartId[] = ['rhythm_guitar', 'guitar', 'piano', 'other', 'lead_guitar', 'vocals'];

/**
 * Map the instruments the user says are in the song onto the six separation stems.
 * An empty lineup means "unknown": every stem becomes its own part.
 */
export function resolveLineup(lineup: PartId[]): OutputPart[] {
  if (lineup.length === 0) {
    return PARTS.filter((p) => (STEM_IDS as readonly string[]).includes(p.id)).map((def) => ({ def, sources: [def.id as StemId], transcribe: true }));
  }

  const has = (id: PartId) => lineup.includes(id);
  const parts = new Map<PartId, Omit<OutputPart, 'def' | 'transcribe'>>();
  for (const id of ['vocals', 'piano', 'other', 'bass', 'drums'] as const) {
    if (has(id)) parts.set(id, { sources: [id] });
  }

  // Without a singer, the separation model files the lead melody instrument under "vocals".
  const noSinger = !has('vocals');
  const lead = has('lead_guitar');
  const rhythm = has('rhythm_guitar') || has('guitar');
  const rhythmId: PartId = has('rhythm_guitar') ? 'rhythm_guitar' : 'guitar';
  if (lead && rhythm) {
    if (noSinger) {
      parts.set('lead_guitar', { sources: ['vocals'] });
      parts.set(rhythmId, { sources: ['guitar'] });
    } else {
      parts.set('lead_guitar', { sources: ['guitar'], split: 'lead' });
      parts.set(rhythmId, { sources: ['guitar'], split: 'rhythm' });
    }
  } else if (lead) {
    parts.set('lead_guitar', { sources: noSinger ? ['vocals', 'guitar'] : ['guitar'] });
  } else if (rhythm) {
    parts.set(rhythmId, { sources: noSinger ? ['guitar', 'vocals'] : ['guitar'] });
  }

  const used = new Set([...parts.values()].flatMap((p) => p.sources));
  const leftovers = STEM_IDS.filter((s) => !used.has(s));
  const hostId = LEFTOVER_HOSTS.find((id) => parts.has(id));
  const pitchedLeftovers = leftovers.filter((s) => s !== 'drums' && s !== 'bass');
  if (hostId && pitchedLeftovers.length > 0) {
    const host = parts.get(hostId)!;
    parts.set(hostId, { ...host, sources: [...host.sources, ...pitchedLeftovers] });
  }

  const out: OutputPart[] = PARTS.filter((def) => parts.has(def.id)).map((def) => ({ def, ...parts.get(def.id)!, transcribe: true }));
  // Keep unclaimed audio audible (e.g. drum bleed in a song without drums) but don't write a sheet for it.
  const orphaned = hostId ? leftovers.filter((s) => s === 'drums' || s === 'bass') : leftovers;
  for (const stem of orphaned) out.push({ def: { ...partDef(stem), name: `${partDef(stem).name} (not in lineup)` }, sources: [stem], transcribe: false });
  return out;
}

/** Share of notes that overlap another note by more than 50 ms: high for chord playing, low for melodies. */
export function chordalShare(notes: Note[]): number {
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  let chordal = 0;
  for (let i = 0; i < sorted.length; i++) {
    const end = sorted[i].start + sorted[i].duration;
    for (let j = i + 1; j < sorted.length && sorted[j].start < end; j++) {
      if (end - sorted[j].start > 0.05) {
        chordal++;
        break;
      }
    }
  }
  return sorted.length ? chordal / sorted.length : 0;
}

/** Stable key for "same audio", so parts with identical sources share one transcription. */
export const audioKey = (part: Pick<OutputPart, 'sources' | 'split'>) => [...part.sources].sort().join('+') + (part.split ? `/${part.split}` : '');

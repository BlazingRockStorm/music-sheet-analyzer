import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';

/**
 * Notation of drum staves that OSMD does not draw: ties from open to closed hi-hat, parentheses, and the heavy x of
 * crash, splash and china.
 * They are read from the MusicXML and drawn into the rendered SVG.
 */
interface NoteRef {
  measure: number;
  /** Quarter notes from the start of the measure. */
  at: number;
  /** Index among the noteheads at that moment in that voice, from the lowest. */
  head: number;
  voice: number;
}

export interface PrintedMarks {
  staff: number;
  ties: { from: NoteRef; to: NoteRef }[];
  /** With a text such as "1×tacet" below the staff. */
  parentheses: { note: NoteRef; text?: string }[];
  heavy: NoteRef[];
  /** Measures printed as "2x ( ... )". */
  alternatives: number[];
}

/** Takes the marks out of a sheet; returns the MusicXML for OSMD to draw the rest. */
export function readPrintedMarks(xml: string): { xml: string; marks: PrintedMarks | null } {
  // The server writes common time as C only on printed drum staves.
  const PRINTED = 'time[symbol="common"]';
  if (!xml.includes('symbol="common"')) return { xml, marks: null };
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  let staff = 0;
  for (const part of doc.querySelectorAll('part')) {
    if (part.querySelector(PRINTED)) break;
    staff += Number(part.querySelector('staves')?.textContent ?? 1);
  }
  const part = [...doc.querySelectorAll('part')].find((p) => p.querySelector(PRINTED))!;
  const divisions = Number(part.querySelector('divisions')!.textContent);
  const marks: PrintedMarks = { staff, ties: [], parentheses: [], heavy: [], alternatives: [] };
  let open: NoteRef | undefined;

  [...part.querySelectorAll(':scope > measure')].forEach((measure, m) => {
    const second = [...measure.querySelectorAll('direction')].find((d) => d.querySelector('words')?.textContent === '2×');
    if (second) {
      marks.alternatives.push(m);
      second.remove();
    }
    let time = 0;
    let start = 0;
    let head = 0;
    let below: Element | undefined;
    for (const el of [...measure.children]) {
      if (el.tagName === 'direction' && el.getAttribute('placement') === 'below') below = el;
      const duration = Number(el.querySelector(':scope > duration')?.textContent ?? 0);
      if (el.tagName === 'backup') time -= duration;
      if (el.tagName !== 'note' || el.querySelector('grace')) continue;
      if (el.querySelector('chord')) head++;
      else {
        head = 0;
        start = time;
        time += duration;
      }
      const ref: NoteRef = { measure: m, at: start / divisions, head, voice: Number(el.querySelector('voice')?.textContent ?? 1) };
      const notehead = el.querySelector('notehead');
      if (notehead?.getAttribute('parentheses') === 'yes') {
        marks.parentheses.push({ note: ref, text: below?.querySelector('words')?.textContent ?? undefined });
        below?.remove();
        below = undefined;
      }
      // Half and whole notes have a hollow x of their own.
      if (notehead?.getAttribute('smufl')?.startsWith('noteheadXOrnate') && duration < 2 * divisions) marks.heavy.push(ref);
      const tied = [...el.querySelectorAll('tied')];
      const has = (type: string) => tied.some((t) => t.getAttribute('type') === type);
      if (has('stop') && open) marks.ties.push({ from: open, to: ref });
      if (has('start')) open = ref;
      for (const t of tied) t.remove();
    }
  });
  return { xml: new XMLSerializer().serializeToString(doc), marks };
}

interface Head {
  x: number;
  y: number;
  svg: SVGSVGElement;
  system: unknown;
}

export function drawPrintedMarks(osmd: OpenSheetMusicDisplay, marks: PrintedMarks): void {
  // Vexflow objects behind OSMD's graphical notes; not part of its typed interface.
  const measures = osmd.GraphicSheet.MeasureList as any[][];
  const measureAt = (m: number) => measures[m]?.[marks.staff];
  const svgOf = (measure: any): SVGSVGElement => measure.stave.context.svg;

  const headOf = (ref: NoteRef): Head | undefined => {
    const measure = measureAt(ref.measure);
    for (const entry of measure?.staffEntries ?? []) {
      if (Math.abs(entry.relInMeasureTimestamp.RealValue * 4 - ref.at) > 1e-3) continue;
      for (const voice of entry.graphicalVoiceEntries) {
        const vf = voice.vfStaveNote;
        if (!vf?.note_heads || voice.parentVoiceEntry.IsGrace || voice.parentVoiceEntry.ParentVoice.VoiceId !== ref.voice) continue;
        const heads = [...vf.note_heads].sort((a: any, b: any) => b.y - a.y);
        const h = heads[ref.head];
        if (h) return { x: h.getAbsoluteX() + h.width / 2, y: h.y, svg: svgOf(measure), system: measure.ParentMusicSystem };
      }
    }
    return undefined;
  };
  const add = (svg: SVGSVGElement, tag: string, attributes: Record<string, string | number>) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v));
    svg.append(el);
    return el;
  };
  const arc = (svg: SVGSVGElement, x1: number, x2: number, y: number) => {
    const rise = Math.min(14, 4 + (x2 - x1) * 0.14);
    const [a, b] = [x1 + (x2 - x1) * 0.25, x1 + (x2 - x1) * 0.75];
    add(svg, 'path', { d: `M${x1} ${y}C${a} ${y - rise} ${b} ${y - rise} ${x2} ${y}C${b} ${y - rise + 2} ${a} ${y - rise + 2} ${x1} ${y}Z`, fill: '#000', stroke: '#000', 'stroke-width': 0.4 });
  };
  const HALF_TIE = 16;
  const ABOVE_HEAD = 7;

  for (const { from, to } of marks.ties) {
    const a = headOf(from);
    const b = headOf(to);
    if (a && b && a.system === b.system) arc(a.svg, a.x + 4, b.x - 4, Math.min(a.y, b.y) - ABOVE_HEAD);
    else {
      // The line breaks in between: half a tie at each end.
      if (a) arc(a.svg, a.x + 4, a.x + 4 + HALF_TIE, a.y - ABOVE_HEAD);
      if (b) arc(b.svg, b.x - 4 - HALF_TIE, b.x - 4, b.y - ABOVE_HEAD);
    }
  }
  const parenthesis = (svg: SVGSVGElement, x: number, top: number, bottom: number, bulge: number, width: number) =>
    add(svg, 'path', { d: `M${x} ${top}Q${x + bulge} ${(top + bottom) / 2} ${x} ${bottom}`, fill: 'none', stroke: '#000', 'stroke-width': width });
  for (const { note, text } of marks.parentheses) {
    const h = headOf(note);
    if (!h) continue;
    parenthesis(h.svg, h.x - 8, h.y - 7, h.y + 7, -6, 1.3);
    parenthesis(h.svg, h.x + 9, h.y - 7, h.y + 7, 6, 1.3);
    const staffBottom = measureAt(note.measure).stave.getYForLine(4);
    if (text) add(h.svg, 'text', { x: h.x, y: staffBottom + 46, 'text-anchor': 'middle', 'font-family': 'Times New Roman, serif', 'font-size': 13 }).textContent = text;
  }
  // A plain x lies underneath: thicken its strokes and give them the broad ends of an engraved crash.
  const ARM = 4.6;
  for (const ref of marks.heavy) {
    const h = headOf(ref);
    if (!h) continue;
    add(h.svg, 'path', { d: `M${h.x - ARM} ${h.y - ARM}L${h.x + ARM} ${h.y + ARM}M${h.x - ARM} ${h.y + ARM}L${h.x + ARM} ${h.y - ARM}`, stroke: '#000', 'stroke-width': 2, fill: 'none' });
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) add(h.svg, 'circle', { cx: h.x + dx * (ARM - 0.4), cy: h.y + dy * (ARM - 0.4), r: 1.7, fill: '#000' });
  }

  const box = (m: number) => {
    const measure = measureAt(m);
    if (!measure) return undefined;
    const { stave } = measure;
    return { svg: svgOf(measure), start: stave.x as number, right: (stave.x + stave.width) as number, top: stave.getYForLine(0) as number, bottom: stave.getYForLine(4) as number };
  };
  for (const m of marks.alternatives) {
    const b = box(m);
    if (!b) continue;
    parenthesis(b.svg, b.start + 8, b.top - 14, b.bottom + 14, -7, 1.6);
    add(b.svg, 'text', { x: b.start + 4, y: b.top - 56, 'font-family': 'Times New Roman, serif', 'font-size': 14 }).textContent = '2×';
    parenthesis(b.svg, b.right - 7, b.top - 14, b.bottom + 14, 7, 1.6);
  }
}

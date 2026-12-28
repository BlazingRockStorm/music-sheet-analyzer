/**
 * Compares what the app transcribed with the copied bandscore of the same recording, note by note, and writes the result
 * to training_data/<song>/score.log: how much is right per instrument, per section and per bar, and what kind of
 * mistakes were made where.
 *
 *   npx tsx scripts/score-check.ts ../training_data/<song> <job id | folder with analysis.json and job.json> [log name]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { addCounts, f1, type NoteCounts } from '../src/accuracy';
import { JOBS_DIR } from '../src/config';
import { partDef, type Note, type PartId } from '../src/parts';
import type { Analysis } from '../src/pipeline';

/** A note counts when it starts within this of the written one (s), as in training. */
const TOLERANCE = 0.05;
/** The same note this far off is there, but written at the wrong moment. */
const LATE = 0.13;

/** The app hears one guitar part where the book writes two. */
const WRITTEN: Partial<Record<PartId, string[]>> = { vocals: ['vocal'], lead_guitar: ['guitar2'], rhythm_guitar: ['guitar1'], guitar: ['guitar1', 'guitar2'], bass: ['bass'], piano: ['keyboard'], drums: ['drums'] };
/** Hi-hats count as right whether open or closed: the app does not tell them apart. */
const DRUM_NAMES: Record<number, string> = { 36: 'kick', 38: 'snare', 42: 'hi-hat', 46: 'hi-hat', 49: 'crash', 57: 'crash', 55: 'crash', 52: 'crash', 51: 'ride', 43: 'tom trầm', 47: 'tom giữa', 50: 'tom cao', 44: 'hi-hat chân' };
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const [songArg, jobArg, logName = 'score.log'] = process.argv.slice(2);
if (!songArg || !jobArg) {
  console.error('Usage: npx tsx scripts/score-check.ts ../training_data/<song> <job id | folder> [log name]');
  process.exit(1);
}
const songDir = resolve(songArg);
const jobDir = existsSync(join(JOBS_DIR, jobArg)) ? join(JOBS_DIR, jobArg) : resolve(jobArg);
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const info = read(join(songDir, 'info.json')) as { title: string; artist: string; recording?: string };
const labels = read(join(songDir, 'labels.json')) as { tempo: number; key?: { name: string; fifths: number }; bars: number[]; barStarts: number[]; totalBeats: number; sections: { name: string; start: number; end: number }[] };
const aligned = read(join(songDir, 'aligned.json')) as { beats: number[]; parts: Record<string, { time: number; duration: number; pitch: number; uncertain?: true }[]> };
const analysis = read(join(jobDir, 'analysis.json')) as Analysis;
const { result } = read(join(jobDir, 'job.json'));
if (aligned.beats.some((t) => t === null)) throw new Error('The score is not matched to the whole recording: comparing would call the missing bars wrong.');

const { barStarts } = labels;
const barTimes = barStarts.map((b) => aligned.beats[b]);
const endTime = aligned.beats.at(-1)! + (aligned.beats.at(-1)! - aligned.beats.at(-2)!);
/** Played bar of a time; -1 before the first. A note on a bar line may sound a little early. */
const barOf = (time: number) => (time >= endTime ? -1 : barTimes.findLastIndex((t) => t <= time + 0.04));
const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const percent = (c: NoteCounts) => (c.found + c.written === 0 ? '  –' : `${Math.round(100 * f1(c))}%`);
const share = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '–');

type Kind = 'right' | 'late' | 'octave' | 'pitch' | 'missing' | 'extra';
const KIND_NAMES: Record<Kind, string> = { right: 'đúng', late: 'đúng nốt, lệch thời điểm', octave: 'sai quãng tám', pitch: 'sai cao độ', missing: 'thiếu', extra: 'thừa' };
interface Verdict {
  kind: Kind;
  bar: number;
  time: number;
  written?: string;
  /** Struck again: the same note was written within the last half second. For hi-hats, whether it is open. */
  again?: boolean;
  open?: boolean;
  heard?: string;
}
/** All pitches that would be right at one moment: one sung note may have a second voice, one hit has one drum. */
interface Expected {
  time: number;
  names: string[];
  pitches: number[];
  again: boolean;
}

function check(id: PartId, heardNotes: Note[]): { verdicts: Verdict[]; skipped: number[] } {
  const drums = id === 'drums';
  const name = (p: number) => (drums ? (DRUM_NAMES[p] ?? `trống ${p}`) : `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`);
  const written = (WRITTEN[id] ?? []).flatMap((p) => aligned.parts[p] ?? []);
  const uncertain = new Set(written.filter((n) => n.uncertain).map((n) => barOf(n.time)));
  const usable = (time: number) => !uncertain.has(barOf(time));

  const expected: Expected[] = [];
  const seen = new Map<string, Expected>();
  const last = new Map<number, number>();
  for (const n of [...written].sort((a, b) => a.time - b.time || a.pitch - b.pitch)) {
    if (!usable(n.time)) continue;
    const key = id === 'vocals' ? `${n.time}` : `${n.time} ${name(n.pitch)}`;
    const there = seen.get(key);
    if (there) {
      if (!there.pitches.includes(n.pitch)) there.pitches.push(n.pitch), there.names.push(name(n.pitch));
      continue;
    }
    const e = { time: n.time, names: [name(n.pitch)], pitches: [n.pitch], again: n.time - (last.get(n.pitch) ?? -9) < 0.5 };
    last.set(n.pitch, n.time);
    seen.set(key, e);
    expected.push(e);
  }
  const heard = heardNotes.filter((n) => usable(n.start)).sort((a, b) => a.start - b.start);

  const verdicts: Verdict[] = [];
  const about = (e: Expected) => ({ written: e.names.join('/'), again: e.again, open: e.pitches.includes(46) });
  const openWritten = new Set(expected);
  const openHeard = new Set(heard);
  /** Pairs up what is left, nearest in time first. */
  const pair = (kind: Kind, reach: number, fits: (e: Expected, n: Note) => boolean) => {
    const pairs = [...openWritten].flatMap((e) => [...openHeard].filter((n) => Math.abs(n.start - e.time) <= reach && fits(e, n)).map((n) => ({ e, n, d: Math.abs(n.start - e.time) })));
    for (const { e, n } of pairs.sort((a, b) => a.d - b.d)) {
      if (!openWritten.has(e) || !openHeard.has(n)) continue;
      openWritten.delete(e);
      openHeard.delete(n);
      verdicts.push({ kind, bar: barOf(e.time), time: e.time, ...about(e), heard: name(n.pitch) });
    }
  };
  pair('right', TOLERANCE, (e, n) => e.names.includes(name(n.pitch)));
  // Both voices written down for one sung moment: the second is right as well, and not one more note.
  if (id === 'vocals') for (const n of openHeard) if (expected.some((e) => !openWritten.has(e) && Math.abs(n.start - e.time) <= TOLERANCE && e.pitches.includes(n.pitch))) openHeard.delete(n);
  pair('late', LATE, (e, n) => e.names.includes(name(n.pitch)));
  if (!drums) pair('octave', TOLERANCE, (e, n) => e.pitches.some((p) => (p - n.pitch) % 12 === 0));
  pair('pitch', TOLERANCE, () => true);
  for (const e of openWritten) verdicts.push({ kind: 'missing', bar: barOf(e.time), time: e.time, ...about(e) });
  for (const n of openHeard) verdicts.push({ kind: 'extra', bar: barOf(n.start), time: n.start, heard: name(n.pitch) });
  return { verdicts: verdicts.sort((a, b) => a.time - b.time), skipped: [...uncertain].sort((a, b) => a - b) };
}

const countsOf = (list: Verdict[]): NoteCounts => ({ right: list.filter((v) => v.kind === 'right').length, found: list.filter((v) => v.heard).length, written: list.filter((v) => v.written).length });
const NONE: NoteCounts = { right: 0, found: 0, written: 0 };
const parts = analysis.parts.filter((p) => WRITTEN[p.id]?.some((w) => aligned.parts[w])).map((p) => ({ id: p.id, title: partDef(p.id).name, ...check(p.id, p.notes) }));
const total = parts.map((p) => countsOf(p.verdicts)).reduce(addCounts, NONE);

const out: string[] = [];
const line = (text = '') => out.push(text);
const title = (text: string) => (line(), line(`== ${text} ==`));
const W = 14;
const cells = (first: string, values: string[], width = 22) => line(first.padEnd(width) + values.map((v) => v.padStart(W)).join(''));

line(`# ${info.title} / ${info.artist} (bản thu ${info.recording === 'live' ? 'live' : 'studio'})`);
line(`# Bản app tự nghe (bài ${read(join(jobDir, 'job.json')).id}, lần ghi ${result.revision}) so với bandscore.`);
line(`# Nốt đúng = đúng cao độ (hoặc đúng trống) và vào đúng lúc, sai không quá ${TOLERANCE * 1000} ms.`);
line('# Điểm = F1: gộp "nốt app viết ra có đúng không" và "nốt trong sách app có nghe ra không". Đoán thừa hay bỏ sót đều bị trừ.');
line('# Hi-hat mở và đóng tính như nhau vì app chưa phân biệt được. Độ dài nốt và thế bấm không chấm.');
if (parts.some((p) => WRITTEN[p.id]!.length > 1)) line('# App viết một phần guitar, sách có hai: chấm theo mọi nốt của cả hai cây.');
if (parts.some((p) => p.id === 'vocals')) line('# Giọng hát: hát đúng bè chính hay bè phụ đều tính là đúng.');
for (const p of parts) if (p.skipped.length) line(`# Không chấm ${p.title}, ô ${[...new Set(p.skipped.map((b) => labels.bars[b]))].join(', ')}: ảnh mờ, chưa chắc sách ghi gì.`);
const unheard = Object.keys(aligned.parts).filter((w) => aligned.parts[w].length && !parts.some((p) => WRITTEN[p.id]!.includes(w)));
if (unheard.length) line(`# App không viết phần này nên không tính vào điểm: ${unheard.join(', ')}.`);

title('TỔNG ĐIỂM');
line(`Cả bài: ${percent(total)}   (app tự ước lượng: ${result.accuracy?.percent ?? '?'}%)`);
line();
cells('Nhạc cụ', ['Điểm', 'Viết ra đúng', 'Nghe ra được', 'Nốt đúng', 'App viết', 'Sách ghi', 'App đoán']);
for (const p of parts) {
  const c = countsOf(p.verdicts);
  cells(p.title, [percent(c), share(c.right, c.found), share(c.right, c.written), `${c.right}`, `${c.found}`, `${c.written}`, `${result.accuracy?.parts?.[p.id] ?? '?'}%`]);
}
const drumPart = parts.find((p) => p.id === 'drums');
if (drumPart) {
  line();
  cells('Từng trống', ['Điểm', 'Viết ra đúng', 'Nghe ra được', 'Nốt đúng', 'App viết', 'Sách ghi']);
  for (const piece of new Set(Object.values(DRUM_NAMES))) {
    // A hit taken for another drum is missing from its own drum and extra on the other.
    const c = {
      right: drumPart.verdicts.filter((v) => v.kind === 'right' && v.written === piece).length,
      found: drumPart.verdicts.filter((v) => v.heard === piece).length,
      written: drumPart.verdicts.filter((v) => v.written === piece).length,
    };
    if (c.found + c.written) cells(piece, [percent(c), share(c.right, c.found), share(c.right, c.written), `${c.right}`, `${c.found}`, `${c.written}`]);
  }
}

title('KHUNG BÀI');
line(`Tempo: app ${result.settings.bpm}, sách ${labels.tempo}`);
line(`Giọng: app ${result.settings.keyName}, sách ${labels.key?.name ?? '?'}${labels.key?.fifths === result.settings.keyFifths && labels.key?.name !== result.settings.keyName ? ' (cùng hoá biểu)' : ''}`);
line(`Ô nhịp 1 bắt đầu: app ${clock(result.settings.beatOffset)}, khớp với sách ${clock(barTimes[0])}`);
const shortOf = (times: number[]) => times.map((t) => clock(t)).join(', ') || 'không có';
line(`Ô 2/4: app ở ${shortOf(result.settings.shortBars ?? [])}; sách ở ${shortOf(barTimes.filter((_, i) => (barStarts[i + 1] ?? labels.totalBeats) - barStarts[i] === 2))}`);

title('KIỂU LỖI');
cells('', parts.map((p) => p.title), 30);
for (const kind of Object.keys(KIND_NAMES) as Kind[]) cells(KIND_NAMES[kind], parts.map((p) => `${p.verdicts.filter((v) => v.kind === kind).length}`), 30);
line();
line('Nhầm nhiều nhất (sách ghi → app viết):');
for (const p of parts) {
  const counts = new Map<string, number>();
  for (const v of p.verdicts) if (v.kind === 'pitch' || v.kind === 'octave') counts.set(`${v.written} → ${v.heard}`, (counts.get(`${v.written} → ${v.heard}`) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8);
  line(`  ${p.title}: ${top.map(([k, n]) => `${k} (${n})`).join(', ') || 'không có'}`);
}

line();
line('Nghe ra được bao nhiêu, tuỳ loại nốt:');
const reach = (label: string, list: Verdict[]) => list.length && line(`  ${label.padEnd(44)} ${share(list.filter((v) => v.kind === 'right').length, list.length).padStart(4)} của ${list.length} nốt`);
for (const p of parts) {
  const written = p.verdicts.filter((v) => v.written);
  if (p.id === 'drums') {
    const hats = written.filter((v) => v.written === 'hi-hat');
    reach(`${p.title}: hi-hat đóng`, hats.filter((v) => !v.open));
    reach(`${p.title}: hi-hat mở`, hats.filter((v) => v.open));
    continue;
  }
  reach(`${p.title}: nốt mới`, written.filter((v) => !v.again));
  reach(`${p.title}: đánh lại nốt vừa chơi (dưới 0.5 s)`, written.filter((v) => v.again));
}

title('THEO ĐOẠN');
cells('Đoạn', ['Từ', ...parts.map((p) => p.title), 'Cả đoạn']);
for (const s of labels.sections) {
  const inside = (v: Verdict) => v.bar >= 0 && barStarts[v.bar] >= s.start && barStarts[v.bar] < s.end;
  const each = parts.map((p) => countsOf(p.verdicts.filter(inside)));
  cells(s.name, [clock(aligned.beats[s.start]), ...each.map(percent), percent(each.reduce(addCounts, NONE))]);
}
const outside = parts.map((p) => p.verdicts.filter((v) => v.bar < 0).length);
if (outside.some(Boolean)) line(`Nốt app viết ngoài phần nhạc trong sách (đều là thừa): ${parts.map((p, i) => `${p.title} ${outside[i]}`).join(', ')}`);

title('TỪNG Ô');
line('Mỗi dòng: số nốt đúng / sách ghi, +n = viết thừa. Vị trí trong ô tính theo nốt móc kép, 0-15.');
line('Thứ tự chi tiết: thiếu, sai (sách → app), lệch lúc, thừa. "OK" = đúng hết.');
labels.bars.forEach((bar, i) => {
  const next = barTimes[i + 1] ?? endTime;
  const length = 4 * ((barStarts[i + 1] ?? labels.totalBeats) - barStarts[i]);
  const at = (time: number) => Math.max(0, Math.min(length - 1, Math.round(((time - barTimes[i]) / (next - barTimes[i])) * length)));
  line();
  line(`Ô ${bar} (ô chơi thứ ${i + 1}, ${clock(barTimes[i])})`);
  for (const p of parts) {
    if (p.skipped.includes(i)) {
      line(`  ${p.title}: không chấm (ảnh mờ)`);
      continue;
    }
    const list = p.verdicts.filter((v) => v.bar === i);
    if (!list.length) continue;
    const c = countsOf(list);
    const extra = list.filter((v) => v.kind === 'extra').length;
    const group = (kinds: Kind[], label: string, text: (v: Verdict) => string) => {
      const byPlace = new Map<number, string[]>();
      for (const v of list) if (kinds.includes(v.kind)) byPlace.set(at(v.time), [...(byPlace.get(at(v.time)) ?? []), text(v)]);
      return byPlace.size ? [`${label} ${[...byPlace].map(([k, t]) => `${t.join('+')}@${k}`).join(' ')}`] : [];
    };
    const details = [
      ...group(['missing'], 'thiếu', (v) => v.written!),
      ...group(['pitch', 'octave'], 'sai', (v) => `${v.written}→${v.heard}`),
      ...group(['late'], 'lệch lúc', (v) => v.written!),
      ...group(['extra'], 'thừa', (v) => v.heard!),
    ];
    line(`  ${p.title}: ${c.right}/${c.written}${extra ? ` +${extra}` : ''}  ${details.length ? details.join('; ') : 'OK'}`);
  }
});

writeFileSync(join(songDir, logName), out.join('\n') + '\n');
console.log(out.slice(0, out.indexOf('== TỪNG Ô ==')).join('\n'));
console.log(`\nWrote ${join(songDir, logName)}`);

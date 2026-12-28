import { CursorType, OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { fileUrl, rescoreJob } from '../api';
import { accuracyHint } from '../format';
import { followTime, moveCursorTo } from '../followCursor';
import { drawPrintedMarks, readPrintedMarks } from '../printedMarks';
import type { Mixer } from '../useMixer';
import type { Job, JobResult, KeyMode, ScoreSettings } from '../types';

const FULL_SCORE = 'full';

interface Props {
  job: Job;
  mixer: Mixer;
  onChange: (job: Job) => void;
}

export function SheetPanel({ job, mixer, onChange }: Props) {
  const result = job.result!;
  const [tab, setTab] = useState<string>(() => result.parts.find((p) => p.id === 'vocals')?.id ?? result.parts[0]?.id ?? FULL_SCORE);
  const [zoom, setZoom] = useState(0.8);
  const [follow, setFollow] = useState(true);
  const [showSettings, setShowSettings] = useState(false);

  if (!result.full || result.parts.length === 0) {
    return (
      <section className="card">
        <h2>Sheet music</h2>
        <p className="muted">No notes were detected in any instrument.</p>
      </section>
    );
  }

  const part = result.parts.find((p) => p.id === tab);
  const files = part ?? result.full;
  const downloadName = `${job.title}${part ? ` - ${part.name}` : ''}`;

  return (
    <section className="card sheet-panel" aria-label="Sheet music">
      <div className="sheet-toolbar">
        <div className="tabs" role="tablist">
          {result.parts.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={tab === p.id} className={`tab ${tab === p.id ? 'active' : ''}`} onClick={() => setTab(p.id)}>
              {p.name}
              {result.accuracy?.parts[p.id] !== undefined && (
                <span className="tab-accuracy" title={accuracyHint(result.accuracy)}>
                  {result.accuracy.source === 'estimate' && '≈'}
                  {result.accuracy.parts[p.id]}%
                </span>
              )}
            </button>
          ))}
          <button type="button" role="tab" aria-selected={tab === FULL_SCORE} className={`tab ${tab === FULL_SCORE ? 'active' : ''}`} onClick={() => setTab(FULL_SCORE)}>
            Full score
          </button>
        </div>
        <div className="toolbar-actions">
          <label className="check">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            Follow playback
          </label>
          <div className="zoom" role="group" aria-label="Zoom">
            <button type="button" className="btn btn-ghost" onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))} aria-label="Zoom out">
              −
            </button>
            <span className="zoom-value">{Math.round(zoom * 100)}%</span>
            <button type="button" className="btn btn-ghost" onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))} aria-label="Zoom in">
              +
            </button>
          </div>
          <button type="button" className={`btn btn-ghost ${showSettings ? 'active' : ''}`} onClick={() => setShowSettings((s) => !s)}>
            Tempo & key
          </button>
          <a className="btn" href={fileUrl(job, files.musicxml)} download={`${downloadName}.musicxml`}>
            MusicXML
          </a>
          <a className="btn" href={fileUrl(job, files.midi)} download={`${downloadName}.mid`}>
            MIDI
          </a>
        </div>
      </div>

      {showSettings && <SettingsForm job={job} onChange={onChange} />}

      {tab === FULL_SCORE && (
        <p className="muted small sheet-note">The full score can take several seconds to lay out for a long song; the page is unresponsive meanwhile.</p>
      )}
      <SheetErrorBoundary resetKey={files.musicxml + result.revision}>
        <SheetViewer url={fileUrl(job, files.musicxml)} zoom={zoom} follow={follow} mixer={mixer} origin={result.timelineOrigin} bpm={result.settings.bpm} beats={result.beats} />
      </SheetErrorBoundary>

      <p className="muted small sheet-hint">
        Automatic transcription is a starting point: expect wrong rhythms and extra notes, especially in dense mixes. Open the
        MusicXML in MuseScore to edit it.
      </p>
    </section>
  );
}

function SheetViewer({ url, zoom, follow, mixer, origin, bpm, beats }: { url: string; zoom: number; follow: boolean; mixer: Mixer; origin: number; bpm: number; beats: JobResult['beats'] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    const container = containerRef.current!;
    let cancelled = false;
    setState('loading');
    setError('');
    container.innerHTML = '';
    const osmd = new OpenSheetMusicDisplay(container, {
      autoResize: true,
      backend: 'svg',
      drawTitle: false,
      drawPartNames: true,
      drawMeasureNumbers: true,
      // OSMD's own follow scrolls the whole page; we scroll the sheet box ourselves while playing.
      followCursor: false,
      // Beam eighths and sixteenths; keep the explicit stem directions (drum hands up, feet down).
      autoBeam: true,
      autoBeamOptions: { maintain_stem_directions: true },
      cursorsOptions: [{ type: CursorType.CurrentArea, color: '#6d8bff', alpha: 0.35, follow: false }],
    });
    osmdRef.current = osmd;

    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load sheet (${res.status})`);
        const xml = await res.text();
        const printed = readPrintedMarks(xml);
        if (printed.marks) {
          const marks = printed.marks;
          // Empty bars are printed one by one, not merged into one long rest.
          osmd.setOptions({ autoGenerateMultipleRestMeasuresFromRestMeasures: false });
          // A single printed part carries its own beams; other parts still need them made.
          if (!xml.includes('<score-part id="P2"')) osmd.setOptions({ autoBeam: false });
          // OSMD renders again by itself when the window is resized, which clears our marks.
          const render = osmd.render.bind(osmd);
          osmd.render = () => {
            render();
            drawPrintedMarks(osmd, marks);
          };
        }
        await osmd.load(printed.xml);
        // Let the loading state paint before the (synchronous, possibly slow) layout.
        await new Promise((r) => setTimeout(r, 30));
        if (cancelled) return;
        osmd.Zoom = zoomRef.current;
        osmd.render();
        osmd.cursor.show();
        setState('ready');
      } catch (err) {
        if (cancelled) return;
        setError((err as Error).message);
        setState('error');
      }
    })();

    return () => {
      cancelled = true;
      osmdRef.current = null;
      try {
        osmd.clear();
      } catch {
        // OSMD throws if nothing was loaded yet.
      }
    };
  }, [url]);

  useEffect(() => {
    const osmd = osmdRef.current;
    if (state !== 'ready' || !osmd || osmd.Zoom === zoom) return;
    osmd.Zoom = zoom;
    osmd.render();
    osmd.cursor.show();
  }, [zoom, state]);

  // Move the highlight to the note position under the playhead.
  useEffect(() => {
    if (state !== 'ready' || !follow) return;
    const osmd = osmdRef.current;
    if (!osmd) return;
    const onSheet = followTime(beats);
    const measureSec = 240 / bpm; // 4/4: one measure = one whole note
    let lastTarget = -1;
    let frame = 0;
    // Every frame, so that the highlight does not trail behind the note that is heard.
    const loop = () => {
      sync();
      frame = requestAnimationFrame(loop);
    };
    const sync = () => {
      // The sheet may have been swapped out (new file / cleared) since this timer started.
      const cursor = osmdRef.current === osmd ? osmd.cursor : undefined;
      if (!cursor?.Iterator) return;
      const target = (onSheet(mixer.getTime()) - origin) / measureSec;
      if (Math.abs(target - lastTarget) < 0.001) return;
      lastTarget = target;
      moveCursorTo(cursor, target);
      if (mixer.playing) scrollIntoView(scrollRef.current, cursor.cursorElement);
    };
    loop();
    return () => cancelAnimationFrame(frame);
  }, [state, follow, mixer, origin, bpm, beats, url]);

  return (
    <div ref={scrollRef} className="sheet-scroll">
      {state === 'loading' && <div className="sheet-status">Rendering sheet music…</div>}
      {state === 'error' && <div className="sheet-status error">{error}</div>}
      <div ref={containerRef} className="sheet" />
    </div>
  );
}

class SheetErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: { resetKey: string }, state: { key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  render() {
    if (this.state.error) {
      return (
        <div className="sheet-scroll">
          <div className="sheet-status error">Could not display this sheet: {this.state.error.message}</div>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Keep the cursor's system visible inside the sheet box without scrolling the page. */
function scrollIntoView(box: HTMLElement | null, el: HTMLElement | undefined) {
  if (!box || !el) return;
  const boxRect = box.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const margin = boxRect.height * 0.15;
  if (elRect.top < boxRect.top + margin || elRect.bottom > boxRect.bottom - margin) {
    box.scrollTo({ top: box.scrollTop + elRect.top - boxRect.top - margin, behavior: 'smooth' });
  }
}

const KEY_NAMES_MAJOR = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const KEY_NAMES_MINOR = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

function SettingsForm({ job, onChange }: { job: Job; onChange: (job: Job) => void }) {
  const result = job.result!;
  const [draft, setDraft] = useState<ScoreSettings>(() => pickSettings(result.settings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const beat = 60 / draft.bpm;
  const dirty = JSON.stringify(draft) !== JSON.stringify(pickSettings(result.settings));

  const set = (patch: Partial<ScoreSettings>) => setDraft((d) => ({ ...d, ...patch }));
  const nudge = (sec: number) => set({ beatOffset: Math.round((draft.beatOffset + sec) * 1000) / 1000 });

  async function apply(settings: ScoreSettings) {
    setSaving(true);
    setError(null);
    try {
      onChange(await rescoreJob(job.id, settings));
      setDraft(settings);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault();
        void apply(draft);
      }}
    >
      <div className="field">
        <label htmlFor="bpm">Tempo (BPM)</label>
        <div className="row">
          <input id="bpm" type="number" min={30} max={300} step={1} value={draft.bpm} onChange={(e) => set({ bpm: Number(e.target.value) })} />
          <button type="button" className="btn btn-ghost" onClick={() => set({ bpm: Math.max(30, Math.round(draft.bpm / 2)) })}>
            ½×
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => set({ bpm: Math.min(300, draft.bpm * 2) })}>
            2×
          </button>
        </div>
        <span className="hint">Detected {result.detected.bpm} BPM. Try ½× or 2× if the rhythms look too dense or sparse.</span>
      </div>

      <div className="field">
        <label htmlFor="offset">First downbeat (seconds)</label>
        <div className="row">
          <input id="offset" type="number" step={0.001} value={draft.beatOffset} onChange={(e) => set({ beatOffset: Number(e.target.value) })} />
          <button type="button" className="btn btn-ghost" onClick={() => nudge(-beat)} title="Move bar lines one beat earlier">
            −1 beat
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => nudge(beat)} title="Move bar lines one beat later">
            +1 beat
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => nudge(beat / 4)} title="Shift by a sixteenth note">
            +1/16
          </button>
        </div>
        <span className="hint">Shift this if bar lines fall in the wrong place.</span>
      </div>

      <div className="field">
        <label htmlFor="short-bars">Bars of 2 beats (seconds)</label>
        <div className="row">
          <input
            id="short-bars"
            type="text"
            placeholder="none"
            defaultValue={(draft.shortBars ?? []).join(', ')}
            onChange={(e) => {
              const times = e.target.value.split(/[,\s]+/).filter(Boolean).map(Number).filter((t) => t >= 0);
              set({ shortBars: times.length ? times : undefined });
            }}
          />
        </div>
        <span className="hint">If the bar lines are right at first and two beats off later: a time inside the short bar where it changes.</span>
      </div>

      <div className="field">
        <label htmlFor="key">Key signature</label>
        <div className="row">
          <select id="key" value={draft.keyFifths} onChange={(e) => set({ keyFifths: Number(e.target.value) })}>
            {KEY_NAMES_MAJOR.map((name, i) => (
              <option key={name} value={i - 7}>
                {draft.keyMode === 'major' ? `${name} major` : `${KEY_NAMES_MINOR[i]} minor`} ({i - 7 === 0 ? 'no accidentals' : i - 7 > 0 ? `${i - 7}♯` : `${7 - i}♭`})
              </option>
            ))}
          </select>
          <select value={draft.keyMode} onChange={(e) => set({ keyMode: e.target.value as KeyMode })} aria-label="Mode">
            <option value="major">major</option>
            <option value="minor">minor</option>
          </select>
        </div>
        <span className="hint">Detected {result.detected.keyName}.</span>
      </div>

      <div className="field">
        <label htmlFor="rhythm">Rhythm detail</label>
        <div className="row">
          <select id="rhythm" value={draft.swing ? 'swing' : (draft.subdivision ?? 4)}
            onChange={(e) => set(e.target.value === 'swing' ? { subdivision: 4, swing: true } : { subdivision: Number(e.target.value) as 2 | 4 | 6, swing: undefined })}
          >
            <option value={4}>Detailed (sixteenth notes)</option>
            <option value={2}>Simple (eighth notes)</option>
            <option value="swing">Swung sixteenths, written straight</option>
            <option value={6}>Triplets</option>
          </select>
        </div>
        <span className="hint">Simple rounds every note to the nearest eighth, which is easier to read. Swung and Triplets are both for songs with a shuffle feel.</span>
      </div>

      <div className="settings-actions">
        <button type="submit" className="btn btn-primary" disabled={!dirty || saving}>
          {saving ? 'Regenerating…' : 'Regenerate sheets'}
        </button>
        <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => void apply(pickSettings(result.detected))}>
          Reset to detected
        </button>
        {error && <span className="form-error">{error}</span>}
      </div>
    </form>
  );
}

function pickSettings(s: ScoreSettings): ScoreSettings {
  return { bpm: s.bpm, beatOffset: s.beatOffset, keyFifths: s.keyFifths, keyMode: s.keyMode, subdivision: s.subdivision ?? 4, swing: s.swing || undefined, shortBars: s.shortBars?.length ? s.shortBars : undefined, firstBar: s.firstBar };
}

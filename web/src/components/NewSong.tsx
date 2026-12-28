import { useEffect, useRef, useState } from 'react';
import { /* CHAT OFF: askAssistant, */ reprocessJob, uploadSong } from '../api';
import { formatTime } from '../format';
import { CYMBALS, DEFAULT_PLAN, INSTRUMENTS, TOMS, /* CHAT OFF: type ChatMessage, */ type Job, type ProcessingPlan, type StemId } from '../types';

const MAJOR_KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_KEYS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

// CHAT OFF
// const SUGGESTIONS = ['The song is 78 BPM', 'Two guitars (lead and rhythm), bass and drums, no vocals', 'Only the bass part', 'Keep the rhythms simple'];

interface Props {
  // CHAT OFF
  // assistantEnabled: boolean;
  /** When set, the screen re-runs this already-uploaded song instead of uploading a new one. */
  job?: Job;
  onCreated: (job: Job) => void;
  onCancel?: () => void;
}

export function NewSong({ /* CHAT OFF: assistantEnabled, */ job, onCreated, onCancel }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [duration, setDuration] = useState<number | null>(job?.result?.durationSec ?? null);
  const [plan, setPlan] = useState<ProcessingPlan>({ ...DEFAULT_PLAN, ...job?.plan });
  // CHAT OFF
  // const [messages, setMessages] = useState<ChatMessage[]>(job?.conversation ?? []);
  const [upload, setUpload] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (job) return;
    if (!file) return setDuration(null);
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => setDuration(audio.duration);
    audio.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file, job]);

  async function start() {
    setError(null);
    setUpload(0);
    try {
      if (job) onCreated(await reprocessJob(job.id, plan /* CHAT OFF: , messages */));
      else if (file) onCreated(await uploadSong(file, plan, /* CHAT OFF: messages, */ setUpload));
    } catch (err) {
      setError((err as Error).message);
      setUpload(null);
    }
  }

  const busy = upload !== null;
  const ready = Boolean(job || file);

  return (
    <div className="new-song">
      <header className="job-header">
        <div>
          <h1 className="ellipsis">{job ? `Reprocess “${job.title}”` : 'New song'}</h1>
          <p className="muted subtitle">
            {job
              ? 'Run the song again. Stems and sheets are rebuilt from the original audio.'
              : 'Choose an audio file and start processing.'}
          </p>
        </div>
        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </header>

      <div className="new-song-grid">
        {job ? (
          <section className="card file-card" aria-label="Audio file">
            <h2>Audio file</h2>
            <div className="dropzone big has-file static">
              <span className="file-icon" aria-hidden>
                ♪
              </span>
              <span className="dropzone-title ellipsis">{job.fileName}</span>
              {duration && <span className="dropzone-sub muted">{formatTime(duration)}</span>}
            </div>
          </section>
        ) : (
          <FilePicker file={file} duration={duration} disabled={busy} onFile={setFile} />
        )}
        {/* CHAT OFF
        <Chat
          enabled={assistantEnabled}
          fileName={job?.fileName ?? file?.name ?? null}
          messages={messages}
          plan={plan}
          disabled={busy}
          onUpdate={(nextMessages, nextPlan) => {
            setMessages(nextMessages);
            setPlan(nextPlan);
          }}
        />
        */}
      </div>

      <section className="card plan-card" aria-label="Processing plan">
        <div className="plan-head">
          <div>
            <h2>Processing plan</h2>
            <p className="muted small plan-sub">Optional. Everything left unset is detected automatically.</p>
          </div>
          {JSON.stringify(plan) !== JSON.stringify(DEFAULT_PLAN) && (
            <button type="button" className="btn btn-ghost" onClick={() => setPlan(DEFAULT_PLAN)} disabled={busy}>
              Reset to automatic
            </button>
          )}
        </div>
        <PlanEditor plan={plan} disabled={busy} onChange={setPlan} />
        <div className="plan-actions">
          <button type="button" className="btn btn-primary btn-lg" disabled={!ready || busy} onClick={start}>
            {!busy ? (job ? 'Reprocess song' : 'Start processing') : upload < 1 ? `Uploading… ${Math.round(upload * 100)}%` : 'Starting…'}
          </button>
          {!ready && <span className="muted small">Choose an audio file first.</span>}
          {error && <span className="form-error">{error}</span>}
        </div>
      </section>
    </div>
  );
}

function FilePicker({ file, duration, disabled, onFile }: { file: File | null; duration: number | null; disabled: boolean; onFile: (f: File | null) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <section className="card file-card" aria-label="Audio file">
      <h2>Audio file</h2>
      <button
        type="button"
        className={`dropzone big ${dragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
        }}
        disabled={disabled}
      >
        {file ? (
          <>
            <span className="file-icon" aria-hidden>
              ♪
            </span>
            <span className="dropzone-title ellipsis">{file.name}</span>
            <span className="dropzone-sub muted">
              {(file.size / 1024 / 1024).toFixed(1)} MB{duration ? ` · ${formatTime(duration)}` : ''}
            </span>
            <span className="dropzone-sub link">Choose a different file</span>
          </>
        ) : (
          <>
            <span className="file-icon" aria-hidden>
              ↑
            </span>
            <span className="dropzone-title">Drop audio here or click to browse</span>
            <span className="dropzone-sub muted">MP3, WAV, FLAC, M4A, OGG · up to 10 min</span>
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aiff"
        hidden
        onChange={(e) => {
          if (e.target.files?.[0]) onFile(e.target.files[0]);
          e.target.value = '';
        }}
      />
      {duration !== null && duration > 600 && <p className="form-error">This song is longer than 10 minutes and will be rejected.</p>}
    </section>
  );
}

// CHAT OFF
// interface ChatProps {
//   enabled: boolean;
//   fileName: string | null;
//   messages: ChatMessage[];
//   plan: ProcessingPlan;
//   disabled: boolean;
//   onUpdate: (messages: ChatMessage[], plan: ProcessingPlan) => void;
// }
//
// function Chat({ enabled, fileName, messages, plan, disabled, onUpdate }: ChatProps) {
//   const [draft, setDraft] = useState('');
//   const [pending, setPending] = useState(false);
//   const [error, setError] = useState<string | null>(null);
//   const logRef = useRef<HTMLDivElement>(null);
//
//   useEffect(() => {
//     logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
//   }, [messages, pending]);
//
//   async function send(text: string) {
//     const content = text.trim();
//     if (!content || pending) return;
//     const next: ChatMessage[] = [...messages, { role: 'user', content }];
//     onUpdate(next, plan);
//     setDraft('');
//     setPending(true);
//     setError(null);
//     try {
//       const res = await askAssistant(next, plan, fileName);
//       onUpdate([...next, { role: 'assistant', content: res.reply }], res.plan);
//     } catch (err) {
//       // Drop the unanswered message so the conversation stays valid, and put the text back to retry.
//       onUpdate(messages, plan);
//       setDraft(content);
//       setError((err as Error).message);
//     } finally {
//       setPending(false);
//     }
//   }
//
//   return (
//     <section className="card chat-card" aria-label="Assistant">
//       <h2>2. Custom instructions</h2>
//       <div className="chat-log" ref={logRef} aria-live="polite">
//         <div className="bubble assistant">
//           Hi! Tell me about the song: which instruments play in it (for example two guitars, bass and drums, no vocals), what the drum kit has,
//           the tempo or key if you know them, which parts you want sheets for, or that you want simpler rhythms. You can
//           also skip this and just start.
//         </div>
//         {messages.map((m, i) => (
//           <div key={i} className={`bubble ${m.role}`}>
//             {m.content}
//           </div>
//         ))}
//         {pending && (
//           <div className="bubble assistant typing" aria-label="Assistant is typing">
//             <span />
//             <span />
//             <span />
//           </div>
//         )}
//       </div>
//
//       {!enabled ? (
//         <p className="chat-disabled">
//           The assistant needs an Anthropic API key: put <code>ANTHROPIC_API_KEY=…</code> in a <code>.env</code> file in the project folder and
//           restart the server. Until then, set the plan below by hand.
//         </p>
//       ) : (
//         <>
//           {messages.length === 0 && (
//             <div className="suggestions">
//               {SUGGESTIONS.map((s) => (
//                 <button key={s} type="button" className="suggestion" onClick={() => void send(s)} disabled={pending || disabled}>
//                   {s}
//                 </button>
//               ))}
//             </div>
//           )}
//           {error && <p className="form-error">{error}</p>}
//           <form
//             className="chat-input"
//             onSubmit={(e) => {
//               e.preventDefault();
//               void send(draft);
//             }}
//           >
//             <textarea
//               value={draft}
//               onChange={(e) => setDraft(e.target.value)}
//               onKeyDown={(e) => {
//                 if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
//                   e.preventDefault();
//                   void send(draft);
//                 }
//               }}
//               placeholder="e.g. Two guitars (lead and rhythm), bass and drums. The song is 78 BPM."
//               rows={2}
//               maxLength={2000}
//               disabled={disabled}
//               aria-label="Message the assistant"
//             />
//             <button type="submit" className="btn btn-primary" disabled={!draft.trim() || pending || disabled}>
//               Send
//             </button>
//           </form>
//         </>
//       )}
//     </section>
//   );
// }

function PlanEditor({ plan, disabled, onChange }: { plan: ProcessingPlan; disabled: boolean; onChange: (plan: ProcessingPlan) => void }) {
  const set = (patch: Partial<ProcessingPlan>) => onChange({ ...plan, ...patch });
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  const toggleLineup = (id: StemId) => {
    let lineup = plan.lineup.includes(id) ? plan.lineup.filter((x) => x !== id) : [...plan.lineup, id];
    // A single "Guitar" and the lead/rhythm pair describe the same stem; keep them exclusive.
    if (id === 'guitar' && lineup.includes('guitar')) lineup = lineup.filter((x) => x !== 'lead_guitar' && x !== 'rhythm_guitar');
    if ((id === 'lead_guitar' || id === 'rhythm_guitar') && lineup.includes(id)) lineup = lineup.filter((x) => x !== 'guitar');
    set({ lineup, instruments: plan.instruments.filter((x) => lineup.length === 0 || lineup.includes(x)) });
  };

  const keyValue = plan.keyFifths === null ? '' : `${plan.keyFifths}:${plan.keyMode ?? 'major'}`;

  return (
    <div className="plan-editor">
      <div className="plan-field wide">
        <span className="plan-label">Instruments in the song</span>
        <div className="lineup" role="group" aria-label="Instruments in the song">
          {INSTRUMENTS.map((inst) => (
            <button
              key={inst.id}
              type="button"
              className={`lineup-chip ${plan.lineup.includes(inst.id) ? 'on' : ''}`}
              aria-pressed={plan.lineup.includes(inst.id)}
              onClick={() => toggleLineup(inst.id)}
              disabled={disabled}
            >
              {inst.name}
            </button>
          ))}
        </div>
        <span className="hint">
          {plan.lineup.length === 0
            ? 'Not set: the song is split into vocals, guitar, piano, bass, drums and other, and every part that is present gets a sheet.'
            : 'Only these instruments get tracks and sheets. Without vocals, the melody the separation model files as “vocals” becomes the lead instrument.'}
        </span>
        {plan.instruments.length > 0 && (
          <span className="hint custom-note">
            Sheets only for: {plan.instruments.map((id) => INSTRUMENTS.find((i) => i.id === id)?.name).join(', ')}{' '}
            <button type="button" className="text-btn" onClick={() => set({ instruments: [] })} disabled={disabled}>
              Clear
            </button>
          </span>
        )}
      </div>

      {(plan.lineup.length === 0 || plan.lineup.includes('drums')) && (
        <div className="plan-field wide">
          <span className="plan-label">Drum kit</span>
          <div className="drum-kit">
            <div className="lineup" role="group" aria-label="Toms">
              {TOMS.map((tom) => (
                <button
                  key={tom.id}
                  type="button"
                  className={`lineup-chip ${plan.drumToms.includes(tom.id) ? 'on' : ''}`}
                  aria-pressed={plan.drumToms.includes(tom.id)}
                  onClick={() => set({ drumToms: toggle(plan.drumToms, tom.id) })}
                  disabled={disabled}
                >
                  {tom.name}
                </button>
              ))}
            </div>
            <div className="lineup" role="group" aria-label="Cymbals">
              {CYMBALS.map((cymbal) => (
                <button
                  key={cymbal.id}
                  type="button"
                  className={`lineup-chip ${plan.drumCymbals.includes(cymbal.id) ? 'on' : ''}`}
                  aria-pressed={plan.drumCymbals.includes(cymbal.id)}
                  onClick={() => set({ drumCymbals: toggle(plan.drumCymbals, cymbal.id) })}
                  disabled={disabled}
                >
                  {cymbal.name}
                </button>
              ))}
            </div>
          </div>
          <span className="hint">
            Optional. Toms and cymbals left unselected are detected freely; selecting them tells the transcription how many
            toms to tell apart and which cymbals can appear. One rack tom? Pick “Rack tom (high)”.
          </span>
        </div>
      )}

      <label className="plan-field">
        <span className="plan-label">Tempo (BPM)</span>
        <input
          type="number"
          min={30}
          max={300}
          step={1}
          placeholder="Detect automatically"
          value={plan.bpm ?? ''}
          onChange={(e) => set({ bpm: e.target.value === '' ? null : Number(e.target.value) })}
          disabled={disabled}
        />
      </label>

      <label className="plan-field">
        <span className="plan-label">Key</span>
        <select
          value={keyValue}
          onChange={(e) => {
            if (!e.target.value) return set({ keyFifths: null, keyMode: null });
            const [fifths, mode] = e.target.value.split(':');
            set({ keyFifths: Number(fifths), keyMode: mode as 'major' | 'minor' });
          }}
          disabled={disabled}
        >
          <option value="">Detect automatically</option>
          <optgroup label="Major">
            {MAJOR_KEYS.map((name, i) => (
              <option key={`M${name}`} value={`${i - 7}:major`}>
                {name} major
              </option>
            ))}
          </optgroup>
          <optgroup label="Minor">
            {MINOR_KEYS.map((name, i) => (
              <option key={`m${name}`} value={`${i - 7}:minor`}>
                {name} minor
              </option>
            ))}
          </optgroup>
        </select>
      </label>

      <label className="plan-field">
        <span className="plan-label">Rhythm detail</span>
        <select value={plan.rhythm} onChange={(e) => set({ rhythm: e.target.value as ProcessingPlan['rhythm'] })} disabled={disabled}>
          <option value="sixteenth">Detailed (sixteenth notes)</option>
          <option value="eighth">Simple (eighth notes)</option>
          <option value="triplet">Triplets (shuffle, swing)</option>
        </select>
      </label>
    </div>
  );
}

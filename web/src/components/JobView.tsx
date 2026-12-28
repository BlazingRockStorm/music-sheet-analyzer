import { useState } from 'react';
import { deleteJob } from '../api';
import { accuracyHint, accuracyLabel, formatTime, overallProgress, STAGES } from '../format';
import { useMixer } from '../useMixer';
import { INSTRUMENTS, type Job } from '../types';
import { Mixer } from './Mixer';
import { SheetPanel } from './SheetPanel';

interface Props {
  job: Job;
  onChange: (job: Job) => void;
  onEdit: () => void;
  onDeleted: () => void;
}

export function JobView({ job, onChange, onEdit, onDeleted }: Props) {
  const [deleting, setDeleting] = useState(false);
  const result = job.result;

  async function remove() {
    if (!confirm(`Delete "${job.title}" and all of its stems and sheets?`)) return;
    setDeleting(true);
    try {
      await deleteJob(job.id);
      onDeleted();
    } catch (err) {
      alert((err as Error).message);
      setDeleting(false);
    }
  }

  return (
    <div className="job-view">
      <header className="job-header">
        <div>
          <h1 className="ellipsis">{job.title}</h1>
          <div className="chips">
            {result ? (
              <>
                <span className="chip">{formatTime(result.durationSec)}</span>
                <span className="chip">{result.settings.bpm} BPM</span>
                <span className="chip">{result.settings.keyName}</span>
                <span className="chip">4/4</span>
                {result.accuracy && (
                  <span className="chip chip-accuracy" title={accuracyHint(result.accuracy)}>
                    {accuracyLabel(result.accuracy)}
                  </span>
                )}
              </>
            ) : (
              <span className="chip">{job.fileName}</span>
            )}
          </div>
        </div>
        {(job.status === 'done' || job.status === 'error') && (
          <div className="header-actions">
            <button type="button" className="btn" onClick={onEdit} title="Change instruments, tempo or key and run the song again">
              Reprocess
            </button>
            <button type="button" className="btn btn-ghost danger" onClick={remove} disabled={deleting}>
              Delete
            </button>
          </div>
        )}
      </header>

      {/* CHAT OFF: job.conversation?.some((m) => m.role === 'user') || */ (job.plan?.lineup?.length ?? 0) > 0 && <RequestCard job={job} />}
      {(job.status === 'queued' || job.status === 'processing') && <Progress job={job} />}
      {job.status === 'error' && (
        <div className="card error-card">
          <h2>Processing failed</h2>
          <p>{job.error}</p>
        </div>
      )}
      {job.status === 'done' && result && <Results job={job} onChange={onChange} />}
    </div>
  );
}

// CHAT OFF
// function RequestCard({ job }: { job: Job }) {
//   const conversation = job.conversation ?? [];
//   const requests = conversation.filter((m) => m.role === 'user');
//   const lineup = (job.plan?.lineup ?? []).map((id) => INSTRUMENTS.find((i) => i.id === id)?.name ?? id);
//   const summary = requests.length ? `“${requests.map((m) => m.content).join(' · ')}”` : `Instruments: ${lineup.join(', ')}`;
//   return (
//     <details className="card request-card">
//       <summary>
//         <span className="request-label">Your instructions</span>
//         <span className="muted ellipsis">{summary}</span>
//       </summary>
//       {lineup.length > 0 && requests.length > 0 && <p className="muted small request-lineup">Instruments: {lineup.join(', ')}</p>}
//       <div className="chat-log static">
//         {conversation.map((m, i) => (
//           <div key={i} className={`bubble ${m.role}`}>
//             {m.content}
//           </div>
//         ))}
//       </div>
//     </details>
//   );
// }

function RequestCard({ job }: { job: Job }) {
  const lineup = (job.plan?.lineup ?? []).map((id) => INSTRUMENTS.find((i) => i.id === id)?.name ?? id);
  return (
    <section className="card request-card">
      <span className="request-label">Instruments:</span> <span className="muted">{lineup.join(', ')}</span>
    </section>
  );
}

function Results({ job, onChange }: { job: Job; onChange: (job: Job) => void }) {
  const mixer = useMixer(job);
  return (
    <>
      <Mixer job={job} mixer={mixer} />
      <SheetPanel job={job} mixer={mixer} onChange={onChange} />
    </>
  );
}

function Progress({ job }: { job: Job }) {
  const current = STAGES.findIndex((s) => s.id === job.stage);
  return (
    <section className="card progress-card">
      <div className="progress-head">
        <h2>{job.status === 'queued' ? 'Waiting for the previous song to finish…' : 'Processing'}</h2>
        <span className="progress-pct">{Math.round(overallProgress(job) * 100)}%</span>
      </div>
      <span className="bar">
        <span style={{ width: `${overallProgress(job) * 100}%` }} />
      </span>
      <ol className="stages">
        {STAGES.map((stage, i) => {
          const state = job.status === 'queued' || i > current ? 'todo' : i < current ? 'done' : 'active';
          return (
            <li key={stage.id} className={`stage stage-${state}`}>
              <span className="stage-dot" aria-hidden>
                {state === 'done' ? '✓' : ''}
              </span>
              <span>{stage.label}</span>
              {state === 'active' && <span className="muted">{Math.round(job.progress * 100)}%</span>}
            </li>
          );
        })}
      </ol>
      <p className="muted small">Separation takes roughly half the song's length on an Apple M-series CPU.</p>
    </section>
  );
}

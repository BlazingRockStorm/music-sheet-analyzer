import { formatTime, overallProgress, statusLabel } from '../format';
import type { Job } from '../types';

interface Props {
  jobs: Job[];
  selectedId: string | null;
  newActive: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
}

export function Sidebar({ jobs, selectedId, newActive, onSelect, onNew }: Props) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark" aria-hidden>
          🎼
        </span>
        <span>Music Sheet Analyzer</span>
      </div>

      <button type="button" className={`new-song-btn ${newActive ? 'active' : ''}`} onClick={onNew}>
        <span className="dropzone-title">+ New song</span>
        <span className="dropzone-sub muted">Upload audio and add instructions</span>
      </button>

      <nav className="job-list" aria-label="Songs">
        {jobs.map((job) => (
          <button
            type="button"
            key={job.id}
            className={`job-item ${job.id === selectedId ? 'active' : ''}`}
            onClick={() => onSelect(job.id)}
          >
            <span className="job-title ellipsis">{job.title}</span>
            <span className="job-meta">
              <span className={`pill pill-${job.status}`}>{statusLabel(job)}</span>
              {job.result && <span className="muted">{formatTime(job.result.durationSec)}</span>}
            </span>
            {(job.status === 'processing' || job.status === 'queued') && (
              <span className="bar thin">
                <span style={{ width: `${overallProgress(job) * 100}%` }} />
              </span>
            )}
          </button>
        ))}
      </nav>
    </aside>
  );
}

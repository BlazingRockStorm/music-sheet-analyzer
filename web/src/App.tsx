import { useCallback, useEffect, useState } from 'react';
import { getHealth, listJobs } from './api';
import { JobView } from './components/JobView';
import { NewSong } from './components/NewSong';
import { Sidebar } from './components/Sidebar';
import type { Job } from './types';

type Route = { page: 'home' } | { page: 'new' } | { page: 'song'; id: string } | { page: 'edit'; id: string };

function routeFromHash(): Route {
  const hash = window.location.hash;
  if (hash === '#/new') return { page: 'new' };
  const edit = hash.match(/^#\/song\/(.+)\/edit$/)?.[1];
  if (edit) return { page: 'edit', id: edit };
  const id = hash.match(/^#\/song\/(.+)$/)?.[1];
  return id ? { page: 'song', id } : { page: 'home' };
}

function navigate(route: Route) {
  window.location.hash =
    route.page === 'new' ? '#/new' : route.page === 'song' ? `#/song/${route.id}` : route.page === 'edit' ? `#/song/${route.id}/edit` : '';
}

export function App() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [setupIssues, setSetupIssues] = useState<string[]>([]);
  // CHAT OFF
  // const [assistantEnabled, setAssistantEnabled] = useState(false);
  const [route, setRoute] = useState<Route>(routeFromHash);

  const refresh = useCallback(async () => {
    try {
      setJobs(await listJobs());
      setServerError(null);
    } catch {
      setServerError('Cannot reach the server. Is `npm run dev` running?');
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    getHealth()
      .then((h) => {
        const issues: string[] = [];
        if (!h.ffmpeg) issues.push('ffmpeg is not installed — run `brew install ffmpeg`.');
        if (!h.model) issues.push('The separation model is missing — run `npm run setup`.');
        setSetupIssues(issues);
        // CHAT OFF
        // setAssistantEnabled(h.assistant);
      })
      .catch(() => {});
  }, []);

  // Poll quickly while something is processing, slowly otherwise.
  const busy = jobs.some((j) => j.status === 'queued' || j.status === 'processing');
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, busy ? 1000 : 10000);
    return () => clearInterval(timer);
  }, [refresh, busy]);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = (next: Route) => {
    navigate(next);
    setRoute(next);
  };

  const upsert = (job: Job) => setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));

  const selectedId = route.page === 'song' || route.page === 'edit' ? route.id : null;
  const selected = jobs.find((j) => j.id === selectedId) ?? null;

  return (
    <div className="app">
      <Sidebar jobs={jobs} selectedId={selectedId} newActive={route.page === 'new'} onSelect={(id) => go({ page: 'song', id })} onNew={() => go({ page: 'new' })} />
      <main className="main">
        {serverError && <div className="banner banner-error">{serverError}</div>}
        {setupIssues.map((issue) => (
          <div key={issue} className="banner banner-warn">
            {issue}
          </div>
        ))}
        {route.page === 'new' ? (
          <NewSong
            // CHAT OFF: assistantEnabled={assistantEnabled}
            onCreated={(job) => {
              upsert(job);
              go({ page: 'song', id: job.id });
            }}
          />
        ) : route.page === 'edit' && selected ? (
          <NewSong
            key={selected.id}
            // CHAT OFF: assistantEnabled={assistantEnabled}
            job={selected}
            onCreated={(job) => {
              upsert(job);
              go({ page: 'song', id: job.id });
            }}
            onCancel={() => go({ page: 'song', id: selected.id })}
          />
        ) : selected ? (
          <JobView
            key={selected.id}
            job={selected}
            onChange={upsert}
            onEdit={() => go({ page: 'edit', id: selected.id })}
            onDeleted={() => {
              setJobs((prev) => prev.filter((j) => j.id !== selected.id));
              go({ page: 'home' });
            }}
          />
        ) : (
          loaded && <EmptyState hasJobs={jobs.length > 0} onNew={() => go({ page: 'new' })} />
        )}
      </main>
    </div>
  );
}

function EmptyState({ hasJobs, onNew }: { hasJobs: boolean; onNew: () => void }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden>
        🎼
      </div>
      <h1>Turn any song into stems and sheet music</h1>
      <p>
        Upload an audio file. It is split into vocals, guitar, piano, bass, drums and other instruments, then each part
        is transcribed to notation you can view, play along with and export as MusicXML or MIDI.
      </p>
      <p>
        <button type="button" className="btn btn-primary btn-lg" onClick={onNew}>
          + New song
        </button>
      </p>
      {hasJobs && <p className="muted">Or pick a song on the left.</p>}
      <p className="muted small">Everything runs locally on this computer.</p>
    </div>
  );
}

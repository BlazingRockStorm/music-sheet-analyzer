import type { /* CHAT OFF: ChatMessage, */ Job, ProcessingPlan, ScoreSettings, StemInfo } from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.message ?? body?.error ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const listJobs = () => request<Job[]>('/api/jobs');

export const getHealth = () => request<{ ffmpeg: boolean; model: boolean /* CHAT OFF: ; assistant: boolean */ }>('/api/health');

// CHAT OFF
// export const askAssistant = (messages: ChatMessage[], plan: ProcessingPlan, fileName: string | null) =>
//   request<{ reply: string; plan: ProcessingPlan }>('/api/assistant', {
//     method: 'POST',
//     headers: { 'Content-Type': 'application/json' },
//     body: JSON.stringify({ messages, plan, fileName }),
//   });

export const deleteJob = (id: string) => request<void>(`/api/jobs/${id}`, { method: 'DELETE' });

export const rescoreJob = (id: string, settings: ScoreSettings) =>
  request<Job>(`/api/jobs/${id}/score`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });

export interface MixResult {
  file: string;
  expiresAt: string;
  cached: boolean;
  parts: StemInfo['id'][];
  names: string[];
}

/** Ask the server to mix the given tracks into one file (cached there for three hours). */
export const createMix = (id: string, parts: StemInfo['id'][]) =>
  request<MixResult>(`/api/jobs/${id}/mix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parts }),
  });

export const reprocessJob = (id: string, plan: ProcessingPlan /* CHAT OFF: , conversation: ChatMessage[] */) =>
  request<Job>(`/api/jobs/${id}/reprocess`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan /* CHAT OFF: , conversation */ }),
  });

/** Upload via XHR so we can report upload progress. */
export function uploadSong(
  file: File,
  plan: ProcessingPlan,
  // CHAT OFF
  // conversation: ChatMessage[],
  onProgress: (fraction: number) => void,
): Promise<Job> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/jobs');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = JSON.parse(xhr.responseText || 'null');
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(body?.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed: server unreachable'));
    const form = new FormData();
    // Fields must precede the file so the server has them when the upload stream starts.
    form.append('plan', JSON.stringify(plan));
    // CHAT OFF
    // form.append('conversation', JSON.stringify(conversation));
    form.append('file', file);
    xhr.send(form);
  });
}

export function fileUrl(job: Job, path: string): string {
  return `/files/${job.id}/${path}?v=${job.result?.revision ?? 0}`;
}

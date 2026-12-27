import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { JOBS_DIR } from './config';
import { processSong, rescore, type JobResult, type Stage } from './pipeline';
import { DEFAULT_PLAN, type ChatMessage, type ProcessingPlan } from './plan';
import type { ScoreSettings } from './score';

export class UploadTooLargeError extends Error {}

export interface Job {
  id: string;
  title: string;
  fileName: string;
  createdAt: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  stage: Stage;
  /** Progress within the current stage, 0..1. */
  progress: number;
  error?: string;
  /** What the user asked for on the new-song screen. Missing on older jobs. */
  plan?: ProcessingPlan;
  conversation?: ChatMessage[];
  result?: JobResult;
}

export class JobStore {
  private jobs = new Map<string, Job>();
  private queue: Promise<void> = Promise.resolve();

  async load(): Promise<void> {
    await mkdir(JOBS_DIR, { recursive: true });
    for (const id of await readdir(JOBS_DIR)) {
      try {
        const job: Job = JSON.parse(await readFile(path.join(JOBS_DIR, id, 'job.json'), 'utf8'));
        if (job.status === 'queued' || job.status === 'processing') {
          Object.assign(job, { status: 'error', error: 'Interrupted by a server restart. Upload the song again.' });
          await this.save(job);
        }
        this.jobs.set(job.id, job);
      } catch {
        // Not a job directory (or a half-written one); ignore.
      }
    }
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  dir(id: string): string {
    return path.join(JOBS_DIR, id);
  }

  async create(fileName: string, stream: Readable, plan: ProcessingPlan = DEFAULT_PLAN, conversation: ChatMessage[] = []): Promise<Job> {
    const id = randomUUID();
    const dir = this.dir(id);
    await mkdir(dir, { recursive: true });
    const ext = path.extname(fileName).toLowerCase().replace(/[^.a-z0-9]/g, '');
    const inputPath = path.join(dir, `input${ext}`);
    await pipeline(stream, createWriteStream(inputPath));
    if ((stream as Readable & { truncated?: boolean }).truncated) {
      await rm(dir, { recursive: true, force: true });
      throw new UploadTooLargeError();
    }

    const job: Job = {
      id,
      title: path.basename(fileName, path.extname(fileName)),
      fileName,
      createdAt: new Date().toISOString(),
      status: 'queued',
      stage: 'queued',
      progress: 0,
      plan,
      conversation,
    };
    this.jobs.set(id, job);
    await this.save(job);

    // One song at a time: separation already saturates the CPU and uses a lot of memory.
    this.queue = this.queue.then(() => this.run(job, inputPath));
    return job;
  }

  private async run(job: Job, inputPath: string): Promise<void> {
    job.status = 'processing';
    const started = Date.now();
    try {
      job.result = await processSong(this.dir(job.id), inputPath, job.title, { ...DEFAULT_PLAN, ...job.plan }, (stage, progress) => {
        const stageChanged = stage !== job.stage;
        job.stage = stage;
        job.progress = progress;
        if (stageChanged) void this.save(job);
      });
      job.status = 'done';
      console.log(`[job ${job.id}] done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
      console.error(`[job ${job.id}] failed`, err);
    }
    await this.save(job);
  }

  /** Run an already-uploaded song again with new instructions (keeps the original audio). */
  async reprocess(job: Job, plan: ProcessingPlan, conversation: ChatMessage[]): Promise<Job> {
    const dir = this.dir(job.id);
    const input = (await readdir(dir)).find((f) => f.startsWith('input'));
    if (!input) throw new Error('The original audio file is missing; upload the song again.');
    // Cached mixes belong to the old stems.
    await Promise.all(['stems', 'sheets', 'mixes', 'analysis.json'].map((f) => rm(path.join(dir, f), { recursive: true, force: true })));
    Object.assign(job, { status: 'queued', stage: 'queued', progress: 0, error: undefined, result: undefined, plan, conversation });
    await this.save(job);
    this.queue = this.queue.then(() => this.run(job, path.join(dir, input)));
    return job;
  }

  async rescore(job: Job, settings: ScoreSettings): Promise<Job> {
    if (!job.result) throw new Error('Job has no result yet.');
    job.result = await rescore(this.dir(job.id), job.result, settings);
    await this.save(job);
    return job;
  }

  async delete(id: string): Promise<void> {
    this.jobs.delete(id);
    await rm(this.dir(id), { recursive: true, force: true });
  }

  private async save(job: Job): Promise<void> {
    await writeFile(path.join(this.dir(job.id), 'job.json'), JSON.stringify(job, null, 2));
  }
}

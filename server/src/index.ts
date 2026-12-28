import './tfshim';
// CHAT OFF
// import Anthropic from '@anthropic-ai/sdk';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { checkFfmpeg } from './audio';
import { DEMUCS_MODEL_PATH, HOST, JOBS_DIR, MAX_UPLOAD_BYTES, PORT, WEB_DIST_DIR } from './config';
import { z } from 'zod';
// CHAT OFF
// import { AssistantRefusalError, assistantAvailable, planFromChat } from './assistant';
import { JobStore, UploadTooLargeError } from './jobs';
import type { ScoreSettings } from './score';
import { buildMix, MIX_TTL_MS, sweepExpiredMixes } from './mixes';
import { DEFAULT_PLAN, normalizePlan, PlanSchema } from './plan';
// CHAT OFF
// import type { ChatMessage, ProcessingPlan } from './plan';

// CHAT OFF
// const ChatSchema = z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(40);

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.webm', '.mp4']);

const jobs = new JobStore();
await jobs.load();

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 1024 * 1024 });
await app.register(cors);
await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
await app.register(fastifyStatic, { root: JOBS_DIR, prefix: '/files/', decorateReply: false });

app.get('/api/health', async () => ({
  ffmpeg: await checkFfmpeg(),
  model: existsSync(DEMUCS_MODEL_PATH),
  // CHAT OFF
  // assistant: assistantAvailable(),
}));

// CHAT OFF
// app.post<{ Body: { messages: ChatMessage[]; plan?: ProcessingPlan; fileName?: string | null } }>('/api/assistant', async (req, reply) => {
//   if (!assistantAvailable()) {
//     return reply.code(503).send({ error: 'The AI assistant needs an Anthropic API key. Set ANTHROPIC_API_KEY and restart the server.' });
//   }
//   const messages = ChatSchema.safeParse(req.body?.messages);
//   // Plans saved by older versions lack newer fields; fill them with defaults.
//   const plan = PlanSchema.safeParse({ ...DEFAULT_PLAN, ...(req.body?.plan ?? {}) });
//   if (!messages.success || messages.data.length === 0 || messages.data.at(-1)!.role !== 'user' || !plan.success) {
//     return reply.code(400).send({ error: 'Expected a conversation ending with a user message, and a valid plan.' });
//   }
//   try {
//     return await planFromChat(messages.data, normalizePlan(plan.data), req.body.fileName ?? null);
//   } catch (err) {
//     if (err instanceof AssistantRefusalError) return reply.code(422).send({ error: err.message });
//     if (err instanceof Anthropic.AuthenticationError) return reply.code(503).send({ error: 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.' });
//     if (err instanceof Anthropic.RateLimitError) return reply.code(429).send({ error: 'The AI assistant is rate limited. Try again in a moment.' });
//     if (err instanceof Anthropic.APIConnectionError) return reply.code(502).send({ error: 'Could not reach the Anthropic API. Check your internet connection.' });
//     if (err instanceof Anthropic.APIError) return reply.code(502).send({ error: `The AI assistant failed (${err.status ?? 'unknown'}): ${err.message}` });
//     throw err;
//   }
// });

app.get('/api/jobs', async () => {
  await jobs.refresh();
  return jobs.list();
});

app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
  const job = jobs.get(req.params.id);
  return job ?? reply.code(404).send({ error: 'Job not found' });
});

app.post('/api/jobs', async (req, reply) => {
  const file = await req.file();
  if (!file) return reply.code(400).send({ error: 'No file uploaded' });
  const ext = path.extname(file.filename).toLowerCase();
  if (!AUDIO_EXTENSIONS.has(ext)) {
    file.file.resume();
    return reply.code(400).send({ error: `Unsupported file type "${ext || 'unknown'}"` });
  }
  // The client appends "plan" before the file, so it is parsed by now.
  const field = (name: string) => {
    const f = file.fields[name];
    return f && !Array.isArray(f) && f.type === 'field' ? String(f.value) : undefined;
  };
  let plan = DEFAULT_PLAN;
  // CHAT OFF
  // let conversation: ChatMessage[] = [];
  try {
    const rawPlan = field('plan');
    if (rawPlan) plan = normalizePlan(PlanSchema.parse(JSON.parse(rawPlan)));
    // CHAT OFF
    // const rawConversation = field('conversation');
    // if (rawConversation) conversation = ChatSchema.parse(JSON.parse(rawConversation));
  } catch {
    file.file.resume();
    return reply.code(400).send({ error: 'Invalid processing plan.' });
  }
  try {
    return reply.code(201).send(await jobs.create(file.filename, file.file, plan /* CHAT OFF: , conversation */));
  } catch (err) {
    if (!(err instanceof UploadTooLargeError)) throw err;
    return reply.code(413).send({ error: `File is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` });
  }
});

app.post<{ Params: { id: string }; Body: ScoreSettings }>(
  '/api/jobs/:id/score',
  {
    schema: {
      body: {
        type: 'object',
        required: ['bpm', 'beatOffset', 'keyFifths', 'keyMode'],
        additionalProperties: false,
        properties: {
          bpm: { type: 'number', minimum: 30, maximum: 300 },
          beatOffset: { type: 'number', minimum: -60, maximum: 600 },
          keyFifths: { type: 'integer', minimum: -7, maximum: 7 },
          keyMode: { type: 'string', enum: ['major', 'minor'] },
          subdivision: { type: 'integer', enum: [2, 4, 6] },
          swing: { type: 'boolean' },
          shortBars: { type: 'array', maxItems: 50, items: { type: 'number', minimum: 0 } },
          firstBar: { type: 'integer', minimum: 0, maximum: 999 },
        },
      },
    },
  },
  async (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job) return reply.code(404).send({ error: 'Job not found' });
    if (job.status !== 'done') return reply.code(409).send({ error: 'Job is not finished yet' });
    return jobs.rescore(job, req.body);
  },
);

app.post<{ Params: { id: string }; Body: { parts?: unknown } }>('/api/jobs/:id/mix', async (req, reply) => {
  const job = jobs.get(req.params.id);
  if (!job?.result) return reply.code(404).send({ error: 'Job not found' });
  const wanted = z.array(z.string()).min(1).safeParse(req.body?.parts);
  if (!wanted.success) return reply.code(400).send({ error: 'Expected the tracks to mix.' });
  const stems = job.result.stems.filter((s) => wanted.data.includes(s.id));
  if (stems.length !== wanted.data.length) return reply.code(400).send({ error: 'Unknown track in the mix.' });
  const mix = await buildMix(jobs.dir(job.id), stems.map((s) => s.file));
  return { ...mix, parts: stems.map((s) => s.id), names: stems.map((s) => s.name) };
});

app.post<{ Params: { id: string }; Body: { plan?: unknown /* CHAT OFF: ; conversation?: unknown */ } }>('/api/jobs/:id/reprocess', async (req, reply) => {
  const job = jobs.get(req.params.id);
  if (!job) return reply.code(404).send({ error: 'Job not found' });
  if (job.status === 'queued' || job.status === 'processing') return reply.code(409).send({ error: 'This song is already being processed' });
  const plan = PlanSchema.safeParse({ ...DEFAULT_PLAN, ...((req.body?.plan as object) ?? {}) });
  // CHAT OFF
  // const conversation = ChatSchema.safeParse(req.body?.conversation ?? []);
  if (!plan.success /* CHAT OFF: || !conversation.success */) return reply.code(400).send({ error: 'Invalid processing plan.' });
  return jobs.reprocess(job, normalizePlan(plan.data) /* CHAT OFF: , conversation.data */);
});

app.delete<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
  const job = jobs.get(req.params.id);
  if (!job) return reply.code(404).send({ error: 'Job not found' });
  if (job.status === 'queued' || job.status === 'processing') {
    return reply.code(409).send({ error: 'Cannot delete a song while it is being processed' });
  }
  await jobs.delete(job.id);
  return reply.code(204).send();
});

if (existsSync(WEB_DIST_DIR)) {
  // Wildcard lookups hit the disk per request, so rebuilding the UI doesn't require a server restart.
  await app.register(fastifyStatic, { root: WEB_DIST_DIR, prefix: '/' });
  app.setNotFoundHandler((req, reply) =>
    // Client-side routes get the app; API calls and missing files (anything with an extension) get a real 404.
    req.url.startsWith('/api/') || /\.[a-z0-9]+(\?|$)/i.test(req.url) ? reply.code(404).send({ error: 'Not found' }) : reply.sendFile('index.html'),
  );
}

if (!(await checkFfmpeg())) console.warn('⚠ ffmpeg was not found on PATH. Install it with: brew install ffmpeg');
if (!existsSync(DEMUCS_MODEL_PATH)) console.warn('⚠ Separation model missing. Run: npm run setup');
// CHAT OFF
// if (!assistantAvailable()) console.warn('ℹ AI assistant disabled: set ANTHROPIC_API_KEY to enable custom prompts.');

// Cached mixes are temporary; clear the stale ones at startup and periodically.
void sweepExpiredMixes();
setInterval(() => void sweepExpiredMixes(), Math.min(MIX_TTL_MS, 30 * 60 * 1000)).unref();

await app.listen({ host: HOST, port: PORT });
console.log(`API listening on http://${HOST}:${PORT}`);

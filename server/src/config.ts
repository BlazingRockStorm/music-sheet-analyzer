import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '../..');

// Optional local secrets (e.g. ANTHROPIC_API_KEY); real environment variables take precedence.
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  const shellEnv = { ...process.env };
  process.loadEnvFile(envFile);
  Object.assign(process.env, shellEnv);
}

export const MODELS_DIR = path.join(ROOT, 'models');
export const DEMUCS_MODEL_PATH = path.join(MODELS_DIR, 'htdemucs_6s.onnx');
export const DEMUCS_MODEL_URL =
  'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s.onnx';

export const DATA_DIR = process.env.DATA_DIR ?? path.join(ROOT, 'data');
export const JOBS_DIR = path.join(DATA_DIR, 'jobs');
export const WEB_DIST_DIR = path.join(ROOT, 'web', 'dist');

export const HOST = process.env.HOST ?? '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 5174);

export const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
export const MAX_DURATION_SEC = 10 * 60;

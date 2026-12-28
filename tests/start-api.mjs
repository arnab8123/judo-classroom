import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = mkdtempSync(join(tmpdir(), 'judo-browser-test-'));
const cwd = fileURLToPath(new URL('../server/', import.meta.url));
const env = {
  ...process.env,
  NODE_ENV: 'development',
  DB_PATH: join(directory, 'classroom.sqlite'),
  UPLOAD_DIR: join(directory, 'uploads'),
  APP_BASE_URL: process.env.CLIENT_ORIGIN,
  AUTH_SECRET: 'judo-browser-test-only',
  LIVEKIT_URL: 'ws://localhost:7880',
  LIVEKIT_HTTP_URL: 'http://localhost:7880',
  LIVEKIT_API_KEY: 'devkey',
  LIVEKIT_API_SECRET: 'secret',
  SEED_TEACHER_EMAIL: 'teacher@demo.local',
  SEED_TEACHER_PASSWORD: 'Classroom123!',
  SEED_TEACHER_NAME: 'Test Teacher',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
};
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));
const options = { cwd, env, stdio: 'inherit' };
const seed = spawnSync(process.execPath, ['src/seed.js'], options);
if (seed.status !== 0) process.exit(seed.status ?? 1);
const api = spawn(process.execPath, ['src/index.js'], options);
process.on('SIGTERM', () => api.kill('SIGTERM'));
process.on('SIGINT', () => api.kill('SIGINT'));
api.on('exit', (code) => process.exit(code ?? 0));

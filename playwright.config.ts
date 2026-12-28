import { defineConfig, devices } from '@playwright/test';

const apiOrigin = 'http://localhost:3101';
const webOrigin = 'http://localhost:5181';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 45_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: webOrigin,
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    permissions: ['camera', 'microphone'],
    launchOptions: {
      executablePath: process.env.JUDO_CHROMIUM,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
  webServer: [
    {
      command: 'node tests/start-api.mjs',
      url: `${apiOrigin}/api/health`,
      env: { PORT: '3101', CLIENT_ORIGIN: webOrigin },
      gracefulShutdown: { signal: 'SIGTERM', timeout: 3000 },
    },
    {
      command: 'npm run dev --workspace client -- --port 5181 --strictPort',
      url: webOrigin,
      env: { VITE_API_URL: apiOrigin },
    },
  ],
});

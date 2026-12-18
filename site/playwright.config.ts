import { defineConfig } from '@playwright/test';

// 127.0.0.1, not localhost: on some hosts localhost resolves to ::1 while wrangler listens on IPv4.
const baseURL = 'http://127.0.0.1:8787';
export default defineConfig({
  // One retry absorbs timing flakes under full parallel load (keyboard file dialog).
  retries: 1,
  testDir: './tests/e2e',
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: { args: ['--no-sandbox'] },
  },
  webServer: {
    command: 'npx wrangler dev --ip 127.0.0.1 --port 8787',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

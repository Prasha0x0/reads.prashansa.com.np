import { defineConfig } from '@playwright/test';

const baseURL = 'http://localhost:8787';
export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: { args: ['--no-sandbox'] },
  },
  webServer: {
    command: 'npx wrangler dev --port 8787',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120000,
  workers: 1,
  use: {
    baseURL: 'http://localhost:4399',
    launchOptions: { executablePath: process.env['CHROMIUM_PATH'] },
  },
});

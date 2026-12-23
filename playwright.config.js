import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 30_000,
  globalTimeout: 8 * 60_000,
  workers: 2,
  reporter: 'list',
  use: { channel: 'chrome', viewport: { width: 1280, height: 800 } },
});

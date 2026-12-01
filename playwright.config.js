import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser', fullyParallel: false, workers: 1, timeout: 120000,
  testIgnore: 'live.spec.js',
  use: { baseURL: 'http://127.0.0.1:4173', ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  // Static fallback regression suite. The streamed/SSR path has its own server
  // and publication/reconnection assertions in npm run test:live.
  webServer: { command: 'npm run preview', env: { LIVE_CMS: 'false' }, url: 'http://127.0.0.1:4173/fr/', reuseExistingServer: !process.env.CI },
});

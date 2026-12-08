import { defineConfig, devices } from '@playwright/test'

// The Next.js example spec on its own, without the shared Studio servers of playwright.config.ts (it starts its own CMS
// and the app): `npx playwright test -c next-example.config.ts`. The full suite runs it too, in the desktop project.
export default defineConfig({
  testDir: './tests',
  testMatch: /next-example\.spec\.ts/,
  outputDir: 'test-results',
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'off', screenshot: 'only-on-failure', actionTimeout: 10_000, navigationTimeout: 20_000 },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
})

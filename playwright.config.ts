import { defineConfig } from '@playwright/test'

/**
 * Real-app E2E suite: launches the built app in `out/` (run `npm run build`
 * first — `npm run test:e2e` does both) through Playwright's Electron
 * support. Every spec launches the app through tests/e2e/helpers/launch.ts,
 * which isolates userData + library in a temp folder and hides the window.
 *
 * E2E_RUN tags this run's output folder, so several runs can execute side by
 * side in one checkout without clobbering each other's artifacts.
 */
const run = process.env.E2E_RUN ?? 'local'

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  // One worker: each test launches the real app, and the journeys are cheap.
  // Parallelism comes from running spec files in separate processes.
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  forbidOnly: true,
  reporter: [['list']],
  outputDir: `test-results/${run}`
})

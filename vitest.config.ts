import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      // Never let a vitest worker load the real electron package: it
      // downloads the Electron binary mid-test on CI (see
      // tests/stubs/electron-stub.ts for the incident). vi.mock('electron')
      // in individual suites still takes precedence over this alias.
      electron: fileURLToPath(new URL('./tests/stubs/electron-stub.ts', import.meta.url))
    }
  },
  test: {
    // Unmounts what a test rendered once it ends (see the file for why).
    setupFiles: [fileURLToPath(new URL('./tests/setup.ts', import.meta.url))],
    // tests/e2e/ holds the Playwright Electron specs (npm run test:e2e),
    // which launch the real app and must never run under vitest.
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/e2e/**']
  }
})

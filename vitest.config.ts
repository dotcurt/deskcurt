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
  }
})

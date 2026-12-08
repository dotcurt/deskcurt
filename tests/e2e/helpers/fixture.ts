import { test as base } from '@playwright/test'
import { Deskcurt } from './launch'
import type { LaunchOptions } from './launch'
import { createSandbox } from './sandbox'
import type { Sandbox } from './sandbox'

/**
 * The suite's `test`. Besides Playwright's built-ins it provides:
 *
 *   box   — a sandbox for this test. Nothing launches until the test calls
 *           `await box.launch()`; each launch() is a fresh app instance on
 *           the same sandbox (pass `args` for deep links).
 *
 * When a test fails, its sandbox is kept and the path is printed.
 */
export interface Box {
  readonly sandbox: Sandbox
  /**
   * Launch the app on this test's sandbox. With no `settings`, an existing
   * settings.json is kept (like a real restart); pass a `settings` object to
   * write it before launch (merged over the sandbox library defaults).
   */
  launch(opts?: LaunchOptions): Promise<Deskcurt>
}

export const test = base.extend<{ box: Box }>({
  box: [
    async ({}, use, testInfo) => {
      const sandbox = await createSandbox(testInfo.titlePath.join(' '))
      const live: Deskcurt[] = []
      const box: Box = {
        sandbox,
        async launch(opts = {}) {
          const d = await Deskcurt.launch(sandbox, opts)
          live.push(d)
          return d
        }
      }
      await use(box)
      for (const d of live) await d.close()
      if (testInfo.status === testInfo.expectedStatus) {
        await sandbox.remove()
      } else {
        // Keep the scene of the failure for inspection.
        console.log(`e2e: kept sandbox for failed test: ${sandbox.root}`)
      }
    },
    { auto: true }
  ]
})

export { expect } from '@playwright/test'

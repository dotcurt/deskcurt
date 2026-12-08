import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * A per-test folder tree under the OS temp dir. Everything a launched app
 * may write lives here: its userData (settings, caches, Chromium profile) and
 * the libraries / watch folders / drop folders the test creates. Nothing in
 * the suite is allowed to write outside a sandbox.
 *
 *   <root>/userData        Electron userData for this test's app instances
 *   <root>/library         the default library handed to the app
 *   <root>/<name>          extra folders, via dir('name')
 */
export interface Sandbox {
  readonly root: string
  readonly userData: string
  readonly library: string
  /** A folder inside the sandbox, created on first call. Same path each time. */
  dir(name: string): string
  remove(): Promise<void>
}

let counter = 0

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'test'
  )
}

export async function createSandbox(testTitle: string): Promise<Sandbox> {
  const run = (process.env.E2E_RUN ?? 'local').replace(/[^a-z0-9-]/gi, '-')
  const root = path.join(
    os.tmpdir(),
    'deskcurt-e2e',
    run,
    `${Date.now().toString(36)}-${++counter}-${slugify(testTitle)}`
  )
  const userData = path.join(root, 'userData')
  const library = path.join(root, 'library')
  await fsp.mkdir(userData, { recursive: true })
  await fsp.mkdir(library, { recursive: true })
  const dirs = new Map<string, string>()
  return {
    root,
    userData,
    library,
    dir(name: string): string {
      let d = dirs.get(name)
      if (d == null) {
        d = path.join(root, name)
        fs.mkdirSync(d, { recursive: true })
        dirs.set(name, d)
      }
      return d
    },
    async remove(): Promise<void> {
      // Windows: a just-exited Electron can still hold handles for a moment.
      await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }
}

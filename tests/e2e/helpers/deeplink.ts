import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Deskcurt } from './launch'

/**
 * The second-instance door: what Explorer (double-clicked .curt) or a
 * browser (curtis:// link) does while deskcurt is already running. Electron's
 * single-instance lock is keyed by userData, so a second process started on
 * the sandbox's userData hands its argv to the running instance and quits.
 *
 * launch.ts keeps its env builder private; this mirrors it exactly.
 */

const ROOT = path.resolve(__dirname, '../../..')
const EXIT_TIMEOUT_MS = 15_000

const electronPath: string = createRequire(__filename)('electron')

export interface SecondInstance {
  code: number | null
  signal: NodeJS.Signals | null
}

function appEnv(library: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v != null && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  return { ...env, DESKCURT_E2E: '1', DESKCURT_LIBRARY: library }
}

/**
 * Start a second Electron process on `d`'s userData with `targets` as argv
 * (absolute .curt paths and curtis:// URLs). Resolves once that process has
 * exited. Before spawning it proves the running instance really lives in the
 * sandbox: a broken --user-data-dir seam would forward the argv to whatever
 * instance holds the user's real lock.
 */
export async function secondInstance(d: Deskcurt, ...targets: string[]): Promise<SecondInstance> {
  const sandbox = d.sandbox
  const userData = await d.app.evaluate(({ app }) => app.getPath('userData'))
  if (path.resolve(userData).toLowerCase() !== path.resolve(sandbox.userData).toLowerCase()) {
    throw new Error(`refusing to spawn: userData ${userData} is outside the sandbox ${sandbox.userData}`)
  }
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath, ['.', `--user-data-dir=${sandbox.userData}`, ...targets], {
      cwd: ROOT,
      env: appEnv(sandbox.library),
      stdio: 'ignore',
      windowsHide: true
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`second instance did not exit within ${EXIT_TIMEOUT_MS}ms`))
    }, EXIT_TIMEOUT_MS)
    child.once('error', e => {
      clearTimeout(timer)
      reject(e)
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })
}

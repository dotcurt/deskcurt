import { _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { IndexRow, Settings } from '../../../src/shared/types'
import type { WatchedSettings } from '../../../src/main/settings'
import type { Sandbox } from './sandbox'

/**
 * Launcher for the real built app (out/ — run `npm run build` first).
 *
 * Every launch is hermetic:
 *   - userData is the sandbox's folder (`--user-data-dir`), never the user's
 *     real %APPDATA%/deskcurt;
 *   - the default library comes from DESKCURT_LIBRARY (sandbox), so even a
 *     first run with no settings.json writes inside the sandbox;
 *   - DESKCURT_E2E=1 makes the window transparent and focus-less.
 * Both are verified after launch: if the app is not running inside the
 * sandbox it is closed and the launch throws, so a broken seam can never let
 * a test touch a real library.
 */

const ROOT = path.resolve(__dirname, '../../..')

export interface LaunchOptions {
  /** Written to userData/settings.json before launch. Omit for a true first run (no settings file). */
  settings?: Partial<WatchedSettings>
  /** Extra argv for the app: .curt paths and curtis:// URLs (deep-link and second-instance doors). */
  args?: string[]
}

export interface PickerResult {
  canceled: boolean
  filePaths: string[]
}

function samePath(a: string, b: string): boolean {
  const n = (p: string): string => {
    const r = path.resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return n(a) === n(b)
}

function inside(root: string, p: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(p))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export class Deskcurt {
  private _app: ElectronApplication
  private _page: Page
  readonly sandbox: Sandbox
  /** renderer console.error + uncaught exceptions, in order */
  readonly rendererErrors: string[] = []
  /** main-process stderr (console.log/warn from main), in order */
  readonly mainLog: string[] = []

  private constructor(app: ElectronApplication, page: Page, sandbox: Sandbox) {
    this._app = app
    this._page = page
    this.sandbox = sandbox
    this.watch(app, page)
  }

  get app(): ElectronApplication {
    return this._app
  }

  get page(): Page {
    return this._page
  }

  /** Everything the main process printed on stderr, joined. */
  get mainOutput(): string {
    return this.mainLog.join('')
  }

  static async launch(sandbox: Sandbox, opts: LaunchOptions = {}): Promise<Deskcurt> {
    if (opts.settings != null) {
      fs.writeFileSync(
        path.join(sandbox.userData, 'settings.json'),
        JSON.stringify({ library: sandbox.library, defaultMode: 'normal', watched: [], ...opts.settings }, null, 2)
      )
    }
    return Deskcurt.start(sandbox, opts.args ?? [])
  }

  /** Close and start again on the same sandbox (userData + libraries persist). */
  async relaunch(opts: Pick<LaunchOptions, 'args'> = {}): Promise<void> {
    await this.close()
    const next = await Deskcurt.start(this.sandbox, opts.args ?? [])
    this._app = next._app
    this._page = next._page
    this.rendererErrors.push(...next.rendererErrors)
    this.mainLog.push(...next.mainLog)
  }

  private static async start(sandbox: Sandbox, extraArgs: string[]): Promise<Deskcurt> {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v != null && k !== 'ELECTRON_RUN_AS_NODE' && k !== 'ELECTRON_RENDERER_URL') env[k] = v
    }
    Object.assign(env, { DESKCURT_E2E: '1', DESKCURT_LIBRARY: sandbox.library })

    const app = await electron.launch({
      args: ['.', `--user-data-dir=${sandbox.userData}`, ...extraArgs],
      cwd: ROOT,
      env,
      timeout: 60_000
    })

    try {
      const page = await app.firstWindow()

      // Isolation checks — before any test code can drive the app.
      const userData = await app.evaluate(({ app }) => app.getPath('userData'))
      if (!samePath(userData, sandbox.userData)) {
        throw new Error(
          `userData is outside the sandbox: app reports ${userData}, sandbox is ${sandbox.userData}. ` +
            'The --user-data-dir seam is broken; refusing to run.'
        )
      }
      await page.waitForFunction(() => Boolean((window as unknown as { deskcurt?: unknown }).deskcurt), undefined, {
        timeout: 30_000
      })
      const library = (await page.evaluate(() => (window as unknown as { deskcurt: { getLibrary(): Promise<string> } }).deskcurt.getLibrary()))
      if (!inside(sandbox.root, library)) {
        throw new Error(
          `library is outside the sandbox: app reports ${library}, sandbox root is ${sandbox.root}. ` +
            'The DESKCURT_LIBRARY seam is broken; refusing to run.'
        )
      }

      const box = new Deskcurt(app, page, sandbox)
      await settle(page)
      // Desktop side effects are off by default: a directory picker cancels
      // until a test picks a folder, and REVEAL never opens Explorer.
      await box.stubDesktop({ pick: null })
      return box
    } catch (e) {
      await app.close().catch(() => {})
      throw e
    }
  }

  private watch(app: ElectronApplication, page: Page): void {
    page.on('console', m => {
      if (m.type() === 'error') this.rendererErrors.push(m.text())
    })
    page.on('pageerror', e => this.rendererErrors.push(`pageerror: ${e.message}`))
    app.process().stderr?.on('data', (b: Buffer) => this.mainLog.push(b.toString()))
    app.process().stdout?.on('data', (b: Buffer) => this.mainLog.push(b.toString()))
  }

  /**
   * Replace the desktop-facing Electron APIs in the main process:
   *  - pick: null → the directory picker cancels; a path → it "chooses" that folder
   *  - reveal: recorded instead of opening an Explorer window
   */
  async stubDesktop(opts: { pick?: string | null; reveal?: 'stub' | 'real' }): Promise<void> {
    await this._app.evaluate(({ dialog, shell }, o) => {
      const d = dialog as unknown as { showOpenDialog: () => Promise<PickerResult> }
      const globalThis_ = globalThis as unknown as { __e2eRevealed?: string[] }
      d.showOpenDialog = async () =>
        o.pick == null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [o.pick] }
      if (o.reveal !== 'real') {
        globalThis_.__e2eRevealed = []
        const s = shell as unknown as { showItemInFolder: (p: string) => void }
        s.showItemInFolder = (p: string) => {
          ;(globalThis_.__e2eRevealed ??= []).push(p)
        }
      }
    }, { pick: opts.pick ?? null, reveal: opts.reveal ?? 'stub' })
  }

  /** Paths handed to Explorer's reveal since the last stubDesktop call. */
  async revealedPaths(): Promise<string[]> {
    return this._app.evaluate(() => (globalThis as unknown as { __e2eRevealed?: string[] }).__e2eRevealed ?? [])
  }

  async close(): Promise<void> {
    await this._app.close().catch(() => {})
  }
}

export async function rowsOf(page: Page): Promise<IndexRow[]> {
  return page.evaluate(() => (window as unknown as { deskcurt: { listRows(): Promise<IndexRow[]> } }).deskcurt.listRows())
}

export async function settingsOf(page: Page): Promise<Settings> {
  return page.evaluate(() => (window as unknown as { deskcurt: { getSettings(): Promise<Settings> } }).deskcurt.getSettings())
}

/** Wait until the library view has finished its first fetch (empty pitch, grid, list, or no-match). */
export async function settle(page: Page): Promise<void> {
  await page.locator('.library').locator('.empty, .grid, .rows, .no-match').first().waitFor({ state: 'attached', timeout: 20_000 })
}

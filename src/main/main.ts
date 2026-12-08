import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { initIpc, closeIpc, importExternal } from './ipc'
import { extractCurtTargets, curtisUrlFilePath } from './protocol'

// DESKCURT_E2E=1 (set by the Playwright harness): the window is created
// hidden, then shown transparent and inactive — it renders normally, never
// takes focus, and stays invisible while the suite runs on a working desktop.
const E2E_WINDOW = process.env.DESKCURT_E2E === '1'

// How long a cold-start deep link waits for the renderer's app:ready before
// importing anyway. A renderer mounts in well under a second, so the fallback
// only ever fires when the page never loaded.
const RENDERER_READY_TIMEOUT_MS = 10_000

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#0A0A0A',
    show: !E2E_WINDOW,
    webPreferences: { preload: path.join(__dirname, '../preload/preload.js') }
  })
  if (E2E_WINDOW) {
    win.setOpacity(0)
    win.showInactive()
  }
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Task 18 deep links: argv entries (.curt file association) + curtis:// URLs
 * resolve to absolute paths; URLs without an embedded path are skipped with a
 * log (per spec, a bare curtis:// ping is a no-op).
 */
function launchTargets(argv: string[]): string[] {
  const { curtPaths, curtisUrls } = extractCurtTargets(argv)
  const fromUrls: string[] = []
  for (const url of curtisUrls) {
    const filePath = curtisUrlFilePath(url)
    if (filePath) fromUrls.push(filePath)
    else console.warn(`[deskcurt] curtis:// URL carries no file path, ignoring: ${url}`)
  }
  return [...curtPaths, ...fromUrls]
}

/** Ingest already-resolved targets; a rejection is logged, never thrown. */
async function importTargets(targets: string[]): Promise<void> {
  if (targets.length === 0) return
  try {
    await importExternal(targets)
  } catch (e) {
    console.warn('[deskcurt] deep-link import failed:', e)
  }
}

async function importLaunchTargets(argv: string[]): Promise<void> {
  await importTargets(launchTargets(argv))
}

/**
 * Resolves on the renderer's app:ready, or on the fallback timer if the
 * signal never comes. Whichever fires first tears the other half down.
 */
function waitForRendererReady(): Promise<void> {
  return new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      ipcMain.removeListener('app:ready', onReady)
      resolve()
    }, RENDERER_READY_TIMEOUT_MS)
    const onReady = (): void => {
      clearTimeout(timer)
      resolve()
    }
    ipcMain.once('app:ready', onReady)
  })
}

/**
 * Cold-start deep link (issues #10, #11). The import reaches the window only
 * through its library:changed broadcast — that is what opens the conversation
 * and banners a failure — and at whenReady the renderer has not mounted its
 * listener yet, so an import run right away lands the row and nothing else.
 * With targets at boot, hold them until the renderer signals app:ready. A
 * boot with no targets never waits. If the signal never comes (page failed
 * to load, renderer crashed) the timer imports anyway: the file is never
 * lost, the window just opens unnotified as it did before this wait.
 */
async function importColdStart(argv: string[]): Promise<void> {
  const targets = launchTargets(argv)
  if (targets.length === 0) return
  await waitForRendererReady()
  await importTargets(targets)
}

// Single-instance: the first instance wins; late launches (double-clicked
// .curt, curtis:// activation) forward their argv through 'second-instance'.
// Must be requested before app.ready so a second boot exits immediately.
const gotLock = app.requestSingleInstanceLock()

// macOS open-file can fire BEFORE ready (Finder double-click on a cold app);
// park those and drain them once IPC is initialized.
const pendingOpenFiles: string[] = []

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => { void importLaunchTargets(argv) })

  app.on('open-file', (e, filePath) => {
    // macOS only: dock/recent-list/Finder activation with a document.
    e.preventDefault()
    if (app.isReady()) void importLaunchTargets([filePath])
    else pendingOpenFiles.push(filePath)
  })

  app.whenReady().then(() => {
    // Dev-mode setAsDefaultProtocolClient points the registry at electron.exe
    // + dev args — noisy and wrong. Register only when packaged (or explicit
    // opt-in for manual dev testing).
    if (app.isPackaged || process.env.DESKCURT_REGISTER_PROTOCOL === '1') {
      app.setAsDefaultProtocolClient('curtis')
    }
    initIpc()
    createWindow()
    // Cold-start double-click: the launching argv already carries the file /
    // URL. Scan the whole argv — extractCurtTargets ignores exe paths + flags.
    // Held for the renderer's app:ready (see importColdStart).
    void importColdStart([...pendingOpenFiles, ...process.argv])
    pendingOpenFiles.length = 0

    // Auto-update silent CHECK, packaged installs only. Feed = GitHub
    // Releases latest.yml (see build.publish + artifactName in package.json).
    // Check-only by ruling: autoDownload/autoInstallOnAppQuit defaults would
    // silently install (still-unsigned) exes at app quit — flip to
    // download+install only after code signing exists. electron-updater
    // RETHROWS after emitting 'error', so both the check call and the module
    // import are caught: an offline boot must never surface an unhandled
    // rejection as a main-process error dialog. Full in-app update UX is
    // deferred polish (docs/POLISH-LEDGER.md).
    if (app.isPackaged) {
      void import('electron-updater')
        .then(({ autoUpdater }) => {
          autoUpdater.autoDownload = false
          autoUpdater
            .checkForUpdatesAndNotify()
            .catch(e => console.warn('updater:', e instanceof Error ? e.message : String(e)))
          autoUpdater.on('error', e => console.warn('updater:', e.message))
        })
        .catch(e => console.warn('updater:', e instanceof Error ? e.message : String(e)))
    }
  })
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', closeIpc)

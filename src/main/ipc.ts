import { ipcMain, dialog, shell, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { openIndex, rebuild } from './index'
import type { IDatabase } from './index'
import { ingestPath } from './pipeline'
import type { PipelineCtx } from './pipeline'
import { ingestPaste } from './clipboard'
import { sweepZip } from './zip'
import { resolveInside } from './containment'
import { copyFileToClipboard } from './fileClipboard'
import { loadSettings, saveSettings, libraryWritable } from './settings'
import type { WatchedSettings } from './settings'
import { startWatcher, stopWatcher, restoreWatchers, closeAllWatchers, normalizeKey, watchRegistry } from './watch'
import { defaultLibrary } from './library'
import { parseCurt } from './converters/emit'
import { readFailureReason } from './reasons'
import type { ImportResult, IndexRow, Mode, SearchFilters, Source, ViewerConversation, WatchFolder } from '../shared/types'

/**
 * `library` is the library the SERVED db actually targets. It diverges from
 * settings.library only during the startup fallback (configured dir dead →
 * default served in-session, user's choice kept on disk): every fs-side
 * handler (viewer read, reveal, imports, watchers, rebuild) must use the
 * served library, while settings:get reports the CONFIGURED one so its W_OK
 * probe fails and the renderer shows the read-only banner.
 */
interface IpcCtx { settings: WatchedSettings; db: IDatabase; library: string }

let ctx: IpcCtx | null = null

/**
 * Single-flight gate at module scope: shared by the import:paths handler and
 * deep-link imports (file association / curtis:// / open-file, Task 18) so a
 * double-click landing mid-renderer-import can never interleave.
 */
const importFlight = createFlightGate()

/**
 * Broadcast a library mutation to every live renderer. The payload carries
 * the full ImportResult[] of the deep-link import: failure-only batches have
 * no converted entry, so the renderer can surface them in its import banner
 * instead of the double-click appearing to do nothing. Sending to a
 * destroyed window throws — guard before send.
 */
export function broadcastLibraryChanged(results: ImportResult[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('library:changed', results)
  }
}

/**
 * Tell every live renderer that the index changed behind its back — a watched
 * file landed, or REBUILD INDEX ran. No payload: the view refetches with its
 * current filters and keeps whatever is selected. Unlike a deep link, a
 * background change never moves the selection or opens a banner.
 */
export function broadcastLibraryMutated(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('library:mutated')
  }
}

/**
 * Deep-link import entry (Task 18): ingest absolute paths through the same
 * single-flight + ingestPath pipeline as import:paths, then broadcast
 * library:changed with the FULL results (converted AND failed/unsupported —
 * the renderer routes failures into its banner). Rejections propagate to
 * the caller (main.ts logs them); nothing here silently swallows.
 */
export async function importExternal(paths: string[]): Promise<ImportResult[]> {
  const c = assertCtx()
  const results = await importFlight.run(
    async () => {
      const out = []
      for (const absPath of paths) {
        out.push(await ingestPath(String(absPath), { library: c.library, db: c.db }))
      }
      return out
    },
    () => paths.map(() => ({ state: 'unsupported' as const, reason: BUSY_REASON }))
  )
  broadcastLibraryChanged(results)
  return results
}

function assertCtx(): IpcCtx {
  if (!ctx) throw new Error('IPC not initialized — initIpc() must run before handlers fire')
  return ctx
}

/**
 * Single-flight guard shared by import:paths and import:zip. Two concurrent
 * import invokes must never interleave (both mutate the same index + slug
 * namespace). While a run is in flight, `run` resolves immediately with the
 * caller's busy value instead of starting the work; `finally` guarantees the
 * gate opens even when the run rejects. Exported for headless tests.
 */
export function createFlightGate(): {
  busy(): boolean
  run<T>(fn: () => Promise<T>, busyValue: () => T): Promise<T>
} {
  let inFlight = false
  return {
    busy: () => inFlight,
    run: async (fn, busyValue) => {
      if (inFlight) return busyValue()
      inFlight = true
      try {
        return await fn()
      } finally {
        inFlight = false
      }
    }
  }
}

const BUSY_REASON = 'import already in progress'

/**
 * Switch to a newly chosen library. Watchers are drained FIRST (awaited):
 * they capture {library, db} at creation, and a pending 'add' event firing
 * after db.close() would silently miss. With every watcher closed and its
 * ingestion settled, the new db opens, the old closes, settings persist, and
 * restoreWatchers re-registers against the new {library, db}. If openIndex
 * throws (read-only dir, disconnected share), the old db handle stays open,
 * settings.json is untouched, and the app keeps working on the old library;
 * the library:choose handler restarts its watchers (it knows the served
 * library, this function does not).
 */
export async function switchLibrary(settings: WatchedSettings, db: IDatabase, next: string): Promise<IDatabase> {
  await closeAllWatchers()
  const nextDb = openIndex(next)
  db.close()
  settings.library = next
  saveSettings(settings)
  restoreWatchers({ library: next, db: nextDb }, settings.watched)
  return nextDb
}

/**
 * Startup guard: a settings.json naming an unopenable library (moved/deleted
 * dir, a file where the folder should be, disconnected share) must not
 * crash-loop the app in whenReady. Serve the default library IN-SESSION
 * without persisting the swap — the user's configured choice survives on
 * disk (they restore the folder / fix perms / re-mount and it just works on
 * next launch). Because settings.library still names the dead path,
 * settings:get reports writable:false → the renderer shows the read-only
 * banner instead of silently writing somewhere the user didn't ask for.
 * Returns which library the served db actually targets so fs-side handlers
 * stay coherent (IpcCtx.library).
 *
 * A configured path that is missing or not a directory is caught BEFORE
 * openIndex: its recursive mkdir would recreate a deleted folder as an
 * empty, writable library. The default library is the one exception — a
 * first run still creates it.
 */
export function openDbFor(settings: WatchedSettings): { db: IDatabase; library: string } {
  const fallback = defaultLibrary()
  const configured = settings.library
  const missing = !fs.existsSync(configured) || !fs.statSync(configured).isDirectory()
  const isDefault = normalizeKey(configured) === normalizeKey(fallback)
  if (!missing || isDefault) {
    try {
      return { db: openIndex(configured), library: configured }
    } catch {
      // Any other open failure (read-only dir, disconnected share) falls
      // through to the default library.
    }
  }
  return { db: openIndex(fallback), library: fallback }
}

/**
 * Watch-door validation + persistence, extracted from the ipcMain handler so
 * it is testable headless (no electron runtime needed). `save` defaults to
 * saveSettings; tests inject a no-op.
 */
export function addWatchFolder(
  settings: WatchedSettings,
  pctx: PipelineCtx,
  folder: unknown,
  save: (s: WatchedSettings) => void = saveSettings
): WatchFolder {
  if (typeof folder !== 'string' || folder === '') throw new Error('invalid folder')
  if (!path.isAbsolute(folder)) throw new Error('watch folder must be an absolute path')
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('watch folder does not exist or is not a directory')
  const normalized = path.resolve(folder)
  const key = normalizeKey(normalized)
  // Live watcher for this exact folder: report its truth, start nothing.
  // An INACTIVE registry entry (folder vanished once) falls through —
  // startWatcher evicts it and starts fresh, so a re-created folder actually
  // watches again instead of returning a hardcoded active:true.
  const existing = watchRegistry.get(key)
  if (existing != null && existing.active) return { path: normalized, active: existing.active }
  // Persist once per distinct folder (case/separator-insensitive on win32).
  if (!settings.watched.some(p => normalizeKey(p) === key)) {
    settings.watched.push(normalized)
    save(settings)
  }
  startWatcher(normalized, pctx)
  return { path: normalized, active: true }
}

export function removeWatchFolder(
  settings: WatchedSettings,
  folder: unknown,
  save: (s: WatchedSettings) => void = saveSettings
): void {
  if (typeof folder !== 'string' || folder === '') throw new Error('invalid folder')
  const key = normalizeKey(folder)
  settings.watched = settings.watched.filter(p => normalizeKey(p) !== key)
  save(settings)
  void stopWatcher(folder)
}

/** watchList truth: a persisted entry is active only while its watcher lives. */
export function listWatchFolders(settings: WatchedSettings): WatchFolder[] {
  return settings.watched.map(p => {
    const w = watchRegistry.get(normalizeKey(p))
    return { path: p, active: w != null && w.active }
  })
}

/**
 * viewer:read body, extracted from the ipcMain handler so containment +
 * parse failure are testable headless (same pattern as addWatchFolder).
 * `source` is looked up by the caller (db) and passed through verbatim —
 * the .curt envelope itself does not carry it.
 */
export function readConversationFile(library: string, relPath: string, source: Source): ViewerConversation {
  const abs = resolveInside(library, relPath)
  const parsed = parseCurt(fs.readFileSync(abs))
  if (!parsed) throw new Error('invalid .curt file')
  return {
    title: parsed.title,
    source,
    createdAt: parsed.createdAt ?? '',
    messages: parsed.messages.map(m => ({
      role: m.role,
      content: m.content,
      ...(m.timestamp != null ? { timestamp: m.timestamp } : {})
    }))
  }
}

export function initIpc(): void {
  const settings = loadSettings()
  const opened = openDbFor(settings)
  ctx = { settings, db: opened.db, library: opened.library }
  const s = () => assertCtx().settings
  const db = () => assertCtx().db
  const served = () => assertCtx().library
  const pipelineCtx = (): PipelineCtx => ({ library: served(), db: db(), notify: broadcastLibraryMutated })

  // Watch folders persist across launches — revive their watchers. Entries
  // whose folder vanished stay in settings and report active:false.
  restoreWatchers(pipelineCtx(), s().watched)

  // ---- library ----
  ipcMain.handle('library:choose', async () => {
    const picked = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    const next = picked.filePaths[0]
    try {
      const nextDb = await switchLibrary(s(), db(), next)
      ctx = { settings: s(), db: nextDb, library: next }
    } catch (e) {
      // The current library stays open (see switchLibrary), so its watchers
      // go back on it: ctx still names it.
      restoreWatchers(pipelineCtx(), s().watched)
      // The raw error is engine or filesystem text with a path in it: keep it
      // in the main log for diagnosis, hand the renderer one plain reason.
      console.warn(`library: could not open ${next}: ${e instanceof Error ? e.message.slice(0, 120) : 'unknown error'}`)
      throw new Error('folder could not be opened as a library')
    }
    return next
  })

  ipcMain.handle('library:get', () => s().library)
  ipcMain.handle('library:list', () => db().search({}))

  ipcMain.handle('library:search', (_e, filters: SearchFilters) => {
    // Task 6 review carry-forward: null (JSON-has-no-undefined) must not
    // reach db.search as a "filter by starred" signal — treat as unset.
    const normalized: SearchFilters = { ...filters, starred: filters?.starred != null ? filters.starred : undefined }
    return db().search(normalized)
  })

  ipcMain.handle('library:star', (_e, id: number, starred: boolean) => {
    if (!Number.isInteger(id)) throw new Error('invalid id')
    const row: IndexRow | null = db().getById(id)
    if (!row) throw new Error(`no conversation with id ${id}`)
    db().setStarred(row.relPath, starred === true)
  })

  // Full reindex against the SERVED library (equals settings.library except
  // during the startup fallback). Returns the count of reindexed
  // conversations; corrupt/vanished files are skipped main-side with a
  // console.warn (renderer shows just the count). The view is told the index
  // changed: without that its rows stay stale (and hold ids that predate the
  // rebuild).
  ipcMain.handle('library:rebuild', () => {
    const count = rebuild(served(), db())
    broadcastLibraryMutated()
    return count
  })

  ipcMain.handle('library:openPath', (_e, relPath: string) => resolveInside(served(), relPath))

  // ---- viewer (reading pane) ----
  ipcMain.handle('viewer:read', (_e, relPath: string) => {
    const row = db().get(relPath)
    try {
      return readConversationFile(served(), relPath, row?.source ?? 'unknown')
    } catch (e) {
      // A raw fs error names a path on disk; the user needs what went wrong.
      throw new Error(readFailureReason(e))
    }
  })

  ipcMain.handle('library:reveal', (_e, relPath: string) => {
    shell.showItemInFolder(resolveInside(served(), relPath))
  })

  // Win32 file-clipboard: places the library file's path so Explorer paste
  // writes the file. Non-win32 rejects honestly (see fileClipboard.ts).
  ipcMain.handle('library:copyFile', (_e, relPath: string) => {
    copyFileToClipboard(resolveInside(served(), relPath))
  })

  // ---- import ----
  // Single-flight: a second concurrent import invoke gets a per-item
  // 'import already in progress' result instead of interleaving with the
  // run in progress. The gate is module-scoped (shared with importExternal).
  ipcMain.handle('import:paths', async (_e, paths: string[]) => {
    const c = assertCtx()
    const list = Array.isArray(paths) ? paths : []
    return importFlight.run(
      async () => {
        const results = []
        for (const absPath of list) {
          results.push(await ingestPath(String(absPath), { library: c.library, db: c.db }))
        }
        return results
      },
      () => list.map(() => ({ state: 'unsupported' as const, reason: BUSY_REASON }))
    )
  })

  // Paste door. IPC payloads arrive as unknown over the wire — non-string
  // title/text must yield a failed result, not throw out of the handler.
  ipcMain.handle('import:paste', (_e, title: unknown, text: unknown) => {
    if (typeof title !== 'string' || typeof text !== 'string') {
      return { state: 'failed' as const, reason: 'paste needs a title and text' }
    }
    const c = assertCtx()
    return ingestPaste(title, text, { library: c.library, db: c.db })
  })

  // Bulk zip sweep. Preload pins the progress contract: it registers a
  // listener `(_e, done, total, r)` on `import:zip:progress:<seqId>` — three
  // positional args, so send them positionally. Conversion may run in the
  // worker thread but planAndWrite (file + index) always runs here: one db
  // writer. The invoke result is the full ImportResult[].
  ipcMain.handle('import:zip', (e, seqId: unknown, zipPath: unknown) => {
    if (typeof seqId !== 'number' || !Number.isInteger(seqId) || seqId <= 0) throw new Error('invalid importZip progress id')
    if (typeof zipPath !== 'string' || zipPath === '') throw new Error('invalid zip path')
    const c = assertCtx()
    const channel = `import:zip:progress:${seqId}`
    return importFlight.run(
      () =>
        sweepZip(String(zipPath), { library: c.library, db: c.db }, (done, total, r) => {
          // A renderer reload destroys the sender mid-sweep; sending to it throws
          // and would wedge the invoke. Throwing here is the signal sweepZip uses
          // to abort cleanly and settle with the partial results.
          if (e.sender.isDestroyed()) throw new Error('renderer gone')
          e.sender.send(channel, done, total, r)
        }),
      () => [{ state: 'unsupported' as const, reason: BUSY_REASON }]
    )
  })

  // ---- watch ----
  ipcMain.handle('watch:list', () => listWatchFolders(s()))

  ipcMain.handle('watch:add', (_e, folder: unknown) => addWatchFolder(s(), pipelineCtx(), folder))

  ipcMain.handle('watch:remove', (_e, folder: unknown) => removeWatchFolder(s(), folder))

  // ---- settings ----
  // Reports the CONFIGURED library (s().library), never the startup
  // fallback: a dead configured dir yields writable:false → the renderer's
  // read-only banner, while fs-side handlers keep targeting the served lib.
  ipcMain.handle('settings:get', () => ({
    library: s().library,
    defaultMode: s().defaultMode,
    writable: libraryWritable(s().library)
  }))

  ipcMain.handle('settings:setMode', (_e, mode: Mode) => {
    const settings = s()
    if (mode !== 'normal' && mode !== 'lite') throw new Error('invalid mode')
    settings.defaultMode = mode
    saveSettings(settings)
  })
}

/** Shutdown hygiene: release the sqlite handle and every watcher on quit. */
export function closeIpc(): void {
  void closeAllWatchers()
  ctx?.db.close()
  ctx = null
}

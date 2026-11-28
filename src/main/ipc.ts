import { ipcMain, dialog, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { openIndex, rebuild } from './index'
import type { IDatabase } from './index'
import { ingestPath } from './pipeline'
import type { PipelineCtx } from './pipeline'
import { ingestPaste } from './clipboard'
import { sweepZip } from './zip'
import { resolveInside } from './containment'
import { loadSettings, saveSettings, libraryWritable } from './settings'
import type { WatchedSettings } from './settings'
import { startWatcher, stopWatcher, restoreWatchers, closeAllWatchers, normalizeKey, watchRegistry } from './watch'
import { defaultLibrary } from './library'
import { parseCurt } from './converters/emit'
import type { IndexRow, Mode, SearchFilters, Source, ViewerConversation, WatchFolder } from '../shared/types'

interface IpcCtx { settings: WatchedSettings; db: IDatabase }

let ctx: IpcCtx | null = null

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
 * Switch to a newly chosen library. The new db is opened FIRST: if openIndex
 * throws (read-only dir, disconnected share), the old db handle stays open,
 * settings.json is untouched, and the app keeps working on the old library.
 * Only on success do we close the old db, persist, and hand back the new one.
 *
 * Watchers restart against the new library too (Task 11 review pin): they
 * capture {library, db} at creation, so leaving them would keep ingesting
 * into the OLD library until restart. closeAllWatchers clears the registry
 * synchronously before its async closes settle, so restoreWatchers below
 * registers clean watchers bound to the new ctx. On a failed open neither
 * runs — the old watchers stay valid.
 */
export function switchLibrary(settings: WatchedSettings, db: IDatabase, next: string): IDatabase {
  const nextDb = openIndex(next)
  db.close()
  settings.library = next
  saveSettings(settings)
  void closeAllWatchers()
  restoreWatchers({ library: next, db: nextDb }, settings.watched)
  return nextDb
}

/**
 * Startup guard: a settings.json naming an unopenable library (moved/deleted
 * dir, disconnected share) must not crash-loop the app in whenReady. Fall
 * back to the default library and persist the reset so the next launch is
 * clean too.
 */
export function openDbFor(settings: WatchedSettings): IDatabase {
  try {
    return openIndex(settings.library)
  } catch {
    settings.library = defaultLibrary()
    saveSettings(settings)
    return openIndex(settings.library)
  }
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
  ctx = { settings, db: openDbFor(settings) }
  const s = () => assertCtx().settings
  const db = () => assertCtx().db
  const pipelineCtx = (): PipelineCtx => ({ library: s().library, db: db() })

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
    ctx = { settings: s(), db: switchLibrary(s(), db(), next) }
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

  // Full reindex against the CURRENT library. Returns the count of
  // reindexed conversations; corrupt files are skipped main-side with a
  // console.warn (renderer shows just the count).
  ipcMain.handle('library:rebuild', () => rebuild(s().library, db()))

  ipcMain.handle('library:openPath', (_e, relPath: string) => resolveInside(s().library, relPath))

  // ---- viewer (reading pane) ----
  ipcMain.handle('viewer:read', (_e, relPath: string) => {
    const row = db().get(relPath)
    return readConversationFile(s().library, relPath, row?.source ?? 'unknown')
  })

  ipcMain.handle('library:reveal', (_e, relPath: string) => {
    shell.showItemInFolder(resolveInside(s().library, relPath))
  })

  // Honest placeholder — cross-platform clipboard file copy needs per-OS
  // plumbing; the M3-critical path never calls it. Implemented in Task 19.
  ipcMain.handle('library:copyFile', () => {
    throw new Error('copyFileToClipboard is not implemented until Task 19')
  })

  // ---- import ----
  // Single-flight: a second concurrent import invoke gets a per-item
  // 'import already in progress' result instead of interleaving with the
  // run in progress.
  const importFlight = createFlightGate()

  ipcMain.handle('import:paths', async (_e, paths: string[]) => {
    const c = assertCtx()
    const list = Array.isArray(paths) ? paths : []
    return importFlight.run(
      async () => {
        const results = []
        for (const absPath of list) {
          results.push(await ingestPath(String(absPath), { library: c.settings.library, db: c.db }))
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
    return ingestPaste(title, text, { library: c.settings.library, db: c.db })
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
        sweepZip(String(zipPath), { library: c.settings.library, db: c.db }, (done, total, r) => {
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
  // writable drives the renderer's read-only banner (degraded mode): a
  // read-only library disables IMPORT and the drop door.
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

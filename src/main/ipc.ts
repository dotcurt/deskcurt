import { ipcMain, dialog, shell } from 'electron'
import path from 'node:path'
import { openIndex } from './index'
import type { IDatabase } from './index'
import { ingestPath } from './pipeline'
import { ingestPaste } from './clipboard'
import { sweepZip } from './zip'
import { resolveInside } from './containment'
import { loadSettings, saveSettings } from './settings'
import type { WatchedSettings } from './settings'
import { defaultLibrary } from './library'
import type { IndexRow, Mode, SearchFilters } from '../shared/types'

interface IpcCtx { settings: WatchedSettings; db: IDatabase }

let ctx: IpcCtx | null = null

function assertCtx(): IpcCtx {
  if (!ctx) throw new Error('IPC not initialized — initIpc() must run before handlers fire')
  return ctx
}

/**
 * Switch to a newly chosen library. The new db is opened FIRST: if openIndex
 * throws (read-only dir, disconnected share), the old db handle stays open,
 * settings.json is untouched, and the app keeps working on the old library.
 * Only on success do we close the old db, persist, and hand back the new one.
 */
export function switchLibrary(settings: WatchedSettings, db: IDatabase, next: string): IDatabase {
  const nextDb = openIndex(next)
  db.close()
  settings.library = next
  saveSettings(settings)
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

export function initIpc(): void {
  const settings = loadSettings()
  ctx = { settings, db: openDbFor(settings) }
  const s = () => assertCtx().settings
  const db = () => assertCtx().db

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

  // Task 17 swaps this for a real full reindex; wired now so the renderer
  // surface is complete.
  ipcMain.handle('library:rebuild', () => 0)

  ipcMain.handle('library:openPath', (_e, relPath: string) => resolveInside(s().library, relPath))

  ipcMain.handle('library:reveal', (_e, relPath: string) => {
    shell.showItemInFolder(resolveInside(s().library, relPath))
  })

  // Honest placeholder — cross-platform clipboard file copy needs per-OS
  // plumbing; the M3-critical path never calls it. Implemented in Task 19.
  ipcMain.handle('library:copyFile', () => {
    throw new Error('copyFileToClipboard is not implemented until Task 19')
  })

  // ---- import ----
  ipcMain.handle('import:paths', async (_e, paths: string[]) => {
    const c = assertCtx()
    const results = []
    for (const absPath of Array.isArray(paths) ? paths : []) {
      results.push(await ingestPath(String(absPath), { library: c.settings.library, db: c.db }))
    }
    return results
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
    return sweepZip(String(zipPath), { library: c.settings.library, db: c.db }, (done, total, r) => {
      // A renderer reload destroys the sender mid-sweep; sending to it throws
      // and would wedge the invoke. Throwing here is the signal sweepZip uses
      // to abort cleanly and settle with the partial results.
      if (e.sender.isDestroyed()) throw new Error('renderer gone')
      e.sender.send(channel, done, total, r)
    })
  })

  // ---- watch ----
  // Settings-only for now: the watcher itself starts in Task 11; `active` is a
  // placeholder so the renderer contract is final.
  ipcMain.handle('watch:list', () => s().watched.map(p => ({ path: p, active: true })))

  ipcMain.handle('watch:add', (_e, folder: string) => {
    const settings = s()
    if (typeof folder !== 'string' || folder === '') throw new Error('invalid folder')
    // Watched folders outlive the session in settings.json — only absolute
    // paths may be persisted. (Normalization/dedupe + fs-existence checks
    // belong to Task 11 when the real watcher lands.)
    if (!path.isAbsolute(folder)) throw new Error('watch folder must be an absolute path')
    if (!settings.watched.includes(folder)) {
      settings.watched.push(folder)
      saveSettings(settings)
    }
  })

  ipcMain.handle('watch:remove', (_e, folder: string) => {
    const settings = s()
    settings.watched = settings.watched.filter(p => p !== folder)
    saveSettings(settings)
  })

  // ---- settings ----
  ipcMain.handle('settings:get', () => ({ library: s().library, defaultMode: s().defaultMode }))

  ipcMain.handle('settings:setMode', (_e, mode: Mode) => {
    const settings = s()
    if (mode !== 'normal' && mode !== 'lite') throw new Error('invalid mode')
    settings.defaultMode = mode
    saveSettings(settings)
  })
}

/** Shutdown hygiene: release the sqlite handle when the app quits. */
export function closeIpc(): void {
  ctx?.db.close()
  ctx = null
}

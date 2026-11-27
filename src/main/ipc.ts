import { ipcMain, dialog, shell } from 'electron'
import path from 'node:path'
import { openIndex } from './index'
import type { IDatabase } from './index'
import { ingestPath } from './pipeline'
import { loadSettings, saveSettings } from './settings'
import type { WatchedSettings } from './settings'
import type { IndexRow, Mode, SearchFilters } from '../shared/types'

interface IpcCtx { settings: WatchedSettings; db: IDatabase }

let ctx: IpcCtx | null = null

function assertCtx(): IpcCtx {
  if (!ctx) throw new Error('IPC not initialized — initIpc() must run before handlers fire')
  return ctx
}

/**
 * relPath values arrive from the renderer (untrusted). Reject absolute paths
 * and '..' traversal, then confirm the resolved path stays inside the library.
 */
function resolveInside(library: string, relPath: string): string {
  if (typeof relPath !== 'string' || relPath === '') throw new Error('invalid relPath')
  if (path.isAbsolute(relPath)) throw new Error('relPath must be relative')
  if (relPath.split(/[\\/]+/).includes('..')) throw new Error('relPath must not traverse upward')
  const root = path.resolve(library)
  const abs = path.resolve(root, relPath)
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('relPath escapes the library')
  return abs
}

function switchLibrary(settings: WatchedSettings, db: IDatabase, next: string): void {
  db.close()
  settings.library = next
  saveSettings(settings)
  ctx = { settings, db: openIndex(next) }
}

export function initIpc(): void {
  const settings = loadSettings()
  ctx = { settings, db: openIndex(settings.library) }
  const s = () => assertCtx().settings
  const db = () => assertCtx().db

  // ---- library ----
  ipcMain.handle('library:choose', async () => {
    const picked = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    const next = picked.filePaths[0]
    switchLibrary(s(), db(), next)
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

  // Task 9 swaps in the real paste importer (title + text -> pasted .curt).
  ipcMain.handle('import:paste', () =>
    ({ state: 'unsupported' as const, reason: 'paste import arrives in Milestone 2' }))

  // Task 9 swaps in the real zip sweep (per-entry ingest + progress events on
  // `import:zip:progress:<id>`).
  ipcMain.handle('import:zip', () =>
    [{ state: 'unsupported' as const, reason: 'bulk import arrives in Milestone 2' }])

  // ---- watch ----
  // Settings-only for now: the watcher itself starts in Task 11; `active` is a
  // placeholder so the renderer contract is final.
  ipcMain.handle('watch:list', () => s().watched.map(p => ({ path: p, active: true })))

  ipcMain.handle('watch:add', (_e, folder: string) => {
    const settings = s()
    if (typeof folder !== 'string' || folder === '') throw new Error('invalid folder')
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

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { ipcErrorMessage } from '../shared/ipcError'
import type { DeskcurtApi, ImportResult, SearchFilters, Settings, WatchFolder, Mode } from '../shared/types'

let zipSeq = 0

/**
 * ipcRenderer.invoke with Electron's wrapper peeled off a rejection: a
 * handler that throws reaches the renderer as
 * "Error invoking remote method '<channel>': Error: <message>", and only the
 * message is meant for the user.
 */
function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args).catch((e: unknown) => {
    throw new Error(ipcErrorMessage(channel, e instanceof Error ? e.message : String(e)))
  })
}

const api: DeskcurtApi = {
  // library
  chooseLibrary: () => invoke('library:choose'),
  getLibrary: () => invoke('library:get'),
  listRows: () => invoke('library:list'),
  search: (filters: SearchFilters) => invoke('library:search', filters),
  rebuildIndex: () => invoke('library:rebuild'),
  openPath: (relPath: string) => invoke('library:openPath', relPath),
  readConversation: (relPath: string) => invoke('viewer:read', relPath),
  revealInExplorer: (relPath: string) => invoke('library:reveal', relPath),
  copyFileToClipboard: (relPath: string) => invoke('library:copyFile', relPath),
  setStarred: (id: number, starred: boolean) => invoke('library:star', id, starred),
  // import
  importPaths: (paths: string[]) => invoke('import:paths', paths),
  // Must be synchronous and take the File object directly — File is not
  // serializable over IPC, and webUtils is preload-only in sandboxed renderers.
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  importPaste: (title: string, text: string) => invoke('import:paste', title, text),
  importZip: (path: string, onProgress: (done: number, total: number, r: ImportResult) => void) => {
    // Progress events arrive on a per-invocation channel; Task 9's handler
    // starts emitting them. The listener contract is final now so the
    // renderer API never has to change.
    const id = ++zipSeq
    const channel = `import:zip:progress:${id}`
    const listener = (_e: Electron.IpcRendererEvent, done: number, total: number, r: ImportResult): void => {
      onProgress(done, total, r)
    }
    ipcRenderer.on(channel, listener)
    return ipcRenderer
      .invoke('import:zip', id, path)
      .finally(() => { ipcRenderer.removeListener(channel, listener) })
  },
  // watch
  watchList: (): Promise<WatchFolder[]> => invoke('watch:list'),
  watchAdd: (path: string) => invoke('watch:add', path),
  watchRemove: (path: string) => invoke('watch:remove', path),
  // settings
  getSettings: (): Promise<Settings> => invoke('settings:get'),
  setDefaultMode: (mode: Mode) => invoke('settings:setMode', mode),
  // Push channel for main-side imports (deep link / file association).
  onLibraryChanged: (cb: (results: ImportResult[]) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, results: ImportResult[]): void => cb(results)
    ipcRenderer.on('library:changed', listener)
    return () => { ipcRenderer.removeListener('library:changed', listener) }
  },
  // Push channel for background index changes (watch folder, index rebuild).
  onLibraryMutated: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('library:mutated', listener)
    return () => { ipcRenderer.removeListener('library:mutated', listener) }
  },
  // Renderer's "I'm listening" signal: the push channels above are registered.
  // Main holds a cold-start deep-link import until it arrives.
  appReady: (): void => { ipcRenderer.send('app:ready') }
}

contextBridge.exposeInMainWorld('deskcurt', api)

declare global {
  interface Window {
    deskcurt: DeskcurtApi
  }
}

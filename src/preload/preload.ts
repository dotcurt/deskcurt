import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DeskcurtApi, ImportResult, SearchFilters, Settings, WatchFolder, Mode } from '../shared/types'

let zipSeq = 0

const api: DeskcurtApi = {
  // library
  chooseLibrary: () => ipcRenderer.invoke('library:choose'),
  getLibrary: () => ipcRenderer.invoke('library:get'),
  listRows: () => ipcRenderer.invoke('library:list'),
  search: (filters: SearchFilters) => ipcRenderer.invoke('library:search', filters),
  rebuildIndex: () => ipcRenderer.invoke('library:rebuild'),
  openPath: (relPath: string) => ipcRenderer.invoke('library:openPath', relPath),
  readConversation: (relPath: string) => ipcRenderer.invoke('viewer:read', relPath),
  revealInExplorer: (relPath: string) => ipcRenderer.invoke('library:reveal', relPath),
  copyFileToClipboard: (relPath: string) => ipcRenderer.invoke('library:copyFile', relPath),
  setStarred: (id: number, starred: boolean) => ipcRenderer.invoke('library:star', id, starred),
  // import
  importPaths: (paths: string[]) => ipcRenderer.invoke('import:paths', paths),
  // Must be synchronous and take the File object directly — File is not
  // serializable over IPC, and webUtils is preload-only in sandboxed renderers.
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  importPaste: (title: string, text: string) => ipcRenderer.invoke('import:paste', title, text),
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
  watchList: (): Promise<WatchFolder[]> => ipcRenderer.invoke('watch:list'),
  watchAdd: (path: string) => ipcRenderer.invoke('watch:add', path),
  watchRemove: (path: string) => ipcRenderer.invoke('watch:remove', path),
  // settings
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  setDefaultMode: (mode: Mode) => ipcRenderer.invoke('settings:setMode', mode),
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

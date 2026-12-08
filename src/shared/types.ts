export type Source = 'curt' | 'chatgpt' | 'claude-code' | 'claudeai' | 'wildchat' | 'openwebui' | 'pasted' | 'unknown'

export interface IndexRow {
  id: number
  relPath: string       // path relative to library root, forward slashes
  source: Source
  title: string
  slug: string
  createdAt: string     // ISO
  msgCount: number
  starred: boolean
  preview: string       // first ~120 chars of first user message
}

export type ImportState = 'converted' | 'failed' | 'unsupported'

export interface ImportResult {
  state: ImportState
  relPath?: string
  source?: Source
  title?: string
  reason?: string       // one line, user-facing
  deduplicated?: boolean // true when a dedup hit overwrote an existing row (renderer shows "updated existing")
}

export interface SearchFilters {
  q?: string
  source?: Source
  starred?: boolean
}

export interface WatchFolder { path: string; active: boolean }

export type Mode = 'normal' | 'lite'

/** Plain preview of a .curt conversation as read back off disk (viewer pane). */
export interface ViewerMessage {
  role: string
  content: string
  timestamp?: number   // epoch seconds, absent when unknown
}

export interface ViewerConversation {
  title: string
  source: Source
  createdAt: string    // ISO
  messages: ViewerMessage[]
}

export interface Settings {
  library: string
  defaultMode: Mode
  /** false = library dir failed the W_OK probe → read-only degraded mode */
  writable: boolean
}

export interface DeskcurtApi {
  // library
  chooseLibrary(): Promise<string | null>  // null = user cancelled
  getLibrary(): Promise<string>
  listRows(): Promise<IndexRow[]>
  search(filters: SearchFilters): Promise<IndexRow[]>
  rebuildIndex(): Promise<number>  // returns count of reindexed rows
  openPath(relPath: string): Promise<string>          // returns absolute path
  readConversation(relPath: string): Promise<ViewerConversation>
  revealInExplorer(relPath: string): Promise<void>
  copyFileToClipboard(relPath: string): Promise<void>
  setStarred(id: number, starred: boolean): Promise<void>
  // import
  importPaths(paths: string[]): Promise<ImportResult[]>  // results[i] corresponds to paths[i]
  // webUtils lives in preload: sandboxed renderers cannot require('electron')
  pathForFile(file: File): string
  importPaste(title: string, text: string): Promise<ImportResult>
  importZip(path: string, onProgress: (done: number, total: number, r: ImportResult) => void): Promise<ImportResult[]>
  // watch
  watchList(): Promise<WatchFolder[]>
  watchAdd(path: string): Promise<WatchFolder>
  watchRemove(path: string): Promise<void>
  // settings
  getSettings(): Promise<Settings>
  setDefaultMode(mode: Mode): Promise<void>
  /**
   * Main-side library mutation push (deep-link import, Task 18). Fires once
   * per importExternal with the full ImportResult[] — failure-only batches
   * carry no converted entry, so the renderer can banner them. Returns an
   * unsubscribe function.
   */
  onLibraryChanged(cb: (results: ImportResult[]) => void): () => void
  /**
   * Push channel for index changes the renderer cannot see (watch-folder
   * ingest, index rebuild). Refetch, but do not move the selection. Returns an
   * unsubscribe function.
   */
  onLibraryMutated(cb: () => void): () => void
  /**
   * Fire-and-forget "I'm listening" signal to main. App sends it once its
   * push subscriptions above are registered, so a cold-start deep-link import
   * in main can wait on it and know its library:changed broadcast lands on a
   * live listener instead of a renderer that has not mounted yet.
   */
  appReady(): void
}

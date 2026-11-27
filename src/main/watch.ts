import chokidar from 'chokidar'
import fs from 'node:fs'
import path from 'node:path'
import { ingestPath } from './pipeline'
import type { PipelineCtx } from './pipeline'

/**
 * Watch-folder service: the "Dropbox is the truck" door. Any export a sync
 * client drops into a watched folder converts into the library automatically.
 *
 * Bounded by design: files are processed ONE at a time as chokidar reports
 * them (awaitWriteFinish debounces partial writes) on the main thread through
 * the existing ctx.db — no second db connection, no queue, no WAL.
 */

export interface Watcher {
  /** Resolved absolute watch root as stored in settings. */
  dir: string
  /** Truth: false once the watcher errored/closed (e.g. folder deleted). */
  active: boolean
  /** Resolves after chokidar finished the initial scan (ignoreInitial:true). */
  whenReady(): Promise<void>
  /** Test seam: runs the exact handler the 'add' event uses. */
  emitAdd(absPath: string): void
  close(): Promise<void>
}

/** normalizedKey → Watcher. One live watcher per distinct folder. */
export const watchRegistry = new Map<string, Watcher>()

const SIDECAR_DIR = '.deskcurt'

/**
 * Canonical compare/store key for watch paths: resolved, and lowercased on
 * win32 so NTFS's case-insensitivity cannot register the same folder twice.
 */
export function normalizeKey(p: string): string {
  const r = path.resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

const inside = (child: string, parent: string): boolean => {
  const c = path.resolve(child)
  const p = path.resolve(parent)
  return c === p || c.startsWith(p + path.sep)
}

/**
 * Known limitation (pinned to plan Task 17): a watcher captures
 * {library, db} at creation and switchLibrary does NOT restart watchers, so a
 * mid-session library switch leaves watch ingestion targeting the OLD library
 * until the app restarts. Real fix when the full-reindex task lands:
 * closeAllWatchers() + restoreWatchers() against the new library.
 */
export function startWatcher(dir: string, ctx: PipelineCtx): Watcher {
  const resolved = path.resolve(dir)
  const key = normalizeKey(resolved)
  const existing = watchRegistry.get(key)
  if (existing) {
    if (existing.active) return existing
    // Dead entry (its folder vanished once). Returning it would report a
    // hardcoded active:true and never watch again — evict and start fresh.
    watchRegistry.delete(key)
    void existing.close().catch(() => {})
  }

  // Swallows duplicate 'add' events for the same path for the life of this
  // watcher session. v0 caveat: a file MODIFIED in place after its first
  // import is intentionally not re-imported — no mtime comparison here yet.
  const handled = new Set<string>()

  const watcher: Watcher = {
    dir: resolved,
    active: true,
    whenReady: () => ready,
    emitAdd(absPath: string): void {
      const k = normalizeKey(absPath)
      if (handled.has(k)) return
      // Feedback-loop guard: never re-ingest what lands inside the library
      // (covers someone pointing the watcher AT the library) or inside a
      // .deskcurt sidecar dir anywhere under the watch root.
      if (inside(absPath, ctx.library)) return
      const parts = path.resolve(absPath).split(path.sep)
      if (parts.includes(SIDECAR_DIR)) return
      // Reserve before the await: a second event arriving while the ingest is
      // in flight is a duplicate, not a new file.
      handled.add(k)
      void ingestPath(absPath, ctx)
        .then((r) => {
          // A failed/unsupported ingest must not poison the path forever:
          // free it so a later add event (e.g. the sync client finishing the
          // download) retries. A converted import is harmless to retry —
          // dedup overwrites the same relPath. Never swallow silently.
          if (r.state !== 'converted') {
            handled.delete(k)
            console.warn(`watch: ${absPath}: ${r.reason ?? r.state}`)
          }
        })
        .catch((e: unknown) => {
          // ingestPath normally converts throws into failed results; an
          // escape here (fs race, bug) must still retry later, and an
          // unhandled rejection would take down the main process.
          handled.delete(k)
          console.warn(`watch: ${absPath}: ${e instanceof Error ? e.message.slice(0, 120) : 'ingest error'}`)
        })
    },
    close: () => watcherInstance.close()
  }

  let fireReady: () => void = () => {}
  const ready = new Promise<void>((res) => { fireReady = res })

  const watcherInstance = chokidar.watch(resolved, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 }
  })
  watcherInstance
    .on('ready', () => {
      fireReady()
      // A root deleted between the caller's existsSync and the backend
      // attaching produces NO error events (nothing to watch) — the initial
      // scan is the only honest signal that the folder is already gone.
      if (!fs.existsSync(resolved)) watcher.active = false
    })
    .on('add', (p: string) => watcher.emitAdd(p))
    .on('error', () => {
      // chokidar errors when the watched root disappears (fs.watch ENOENT/
      // EPERM on Windows) or the backend dies. Truth over optimism.
      watcher.active = false
    })
    .on('unlinkDir', (p: string) => {
      // Some platforms surface a deleted root as unlinkDir, not error.
      if (normalizeKey(p) === key) watcher.active = false
    })

  watchRegistry.set(key, watcher)
  return watcher
}

export async function stopWatcher(dir: string): Promise<void> {
  const w = watchRegistry.get(normalizeKey(dir))
  if (!w) return
  watchRegistry.delete(normalizeKey(dir))
  w.active = false
  await w.close().catch(() => {})
}

/**
 * Startup: revive watchers for every settings-persisted folder that still
 * exists as a directory. Entries pointing at vanished folders are left alone
 * (kept in settings, reported inactive by watchList) — truth, not a lie.
 */
export function restoreWatchers(ctx: PipelineCtx, watched: readonly string[]): void {
  for (const dir of watched) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) startWatcher(dir, ctx)
    } catch {
      // unreadable dir — leave it unwatched/inactive
    }
  }
}

/** Teardown for app quit (and tests): close every live watcher. */
export async function closeAllWatchers(): Promise<void> {
  const entries = [...watchRegistry.entries()]
  watchRegistry.clear()
  for (const [, w] of entries) {
    w.active = false
    await w.close().catch(() => {})
  }
}

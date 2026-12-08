import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startWatcher, stopWatcher, watchRegistry, closeAllWatchers, normalizeKey } from '../../src/main/watch'
import { addWatchFolder, removeWatchFolder, listWatchFolders } from '../../src/main/ipc'
import { openIndex } from '../../src/main/index'
import type { PipelineCtx } from '../../src/main/pipeline'
import type { WatchedSettings } from '../../src/main/settings'
import type { WatchFolder } from '../../src/shared/types'

const fx = (f: string): string => path.join(__dirname, '../fixtures', f)

const isWin = process.platform === 'win32'

let lib: string
let watchedDir: string
let tmpRoots: string[]
let ctx: PipelineCtx
let settings: WatchedSettings

beforeEach(() => {
  lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-wlib-'))
  watchedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-wsrc-'))
  tmpRoots = [lib, watchedDir]
  ctx = { library: lib, db: openIndex(':memory:') }
  settings = { library: lib, defaultMode: 'normal', watched: [] }
})

afterEach(async () => {
  // No leaked watcher handles — on Windows an open chokidar/ReadDirectoryW
  // handle makes the tmpdir removal fail and wedges later tests.
  await closeAllWatchers()
  ctx.db.close()
  for (const t of tmpRoots) fs.rmSync(t, { recursive: true, force: true })
})

/** Wait for a condition; fails with the last observed value on timeout. */
async function waitFor(desc: string, cond: () => boolean, timeout = 5000): Promise<void> {
  const start = Date.now()
  let last = cond()
  while (!last) {
    if (Date.now() - start > timeout) throw new Error(`waitFor(${desc}) timed out (last=${String(last)})`)
    await new Promise((r) => setTimeout(r, 50))
    last = cond()
  }
}

/** Assert a condition stays false for the whole window (absence checks). */
async function expectStaysFalse(desc: string, cond: () => boolean, window = 1200): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < window) {
    if (cond()) throw new Error(`${desc} unexpectedly became true within ${window}ms`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

const dropSample = (name: string, dir = watchedDir): string => {
  const dest = path.join(dir, name)
  fs.copyFileSync(fx('sample.jsonl'), dest)
  return dest
}

describe('watch-folder service', () => {
  // Real chokidar events + real fs: generous-but-bounded timeouts. The waits
  // themselves poll (no sleeps), but a cold CI worker can need more than the
  // 5s default before the first event lands.
  it('auto-ingests a dropped JSONL export into the library', async () => {
    const w = startWatcher(watchedDir, ctx)
    await w.whenReady()
    const dest = dropSample('export.jsonl')
    await waitFor('ingest', () => ctx.db.count() === 1)
    expect(ctx.db.count()).toBe(1)
    expect(fs.readdirSync(path.join(lib, 'claude-code'))).toEqual(['hi.curt'])
    expect(fs.existsSync(dest)).toBe(true)
    expect(w.active).toBe(true)
    expect(watchRegistry.get(normalizeKey(watchedDir))).toBe(w)
  }, 15000)

  it('swallows duplicate add events for the same path (still one row)', async () => {
    const w = startWatcher(watchedDir, ctx)
    await w.whenReady()
    const dest = dropSample('dup.jsonl')
    await waitFor('ingest', () => ctx.db.count() === 1)
    // chokidar may re-emit after a rewrite; drive the same handler directly
    fs.copyFileSync(fx('sample.jsonl'), dest)
    w.emitAdd(dest)
    await expectStaysFalse('re-ingest', () => ctx.db.count() > 1)
    expect(ctx.db.count()).toBe(1)
  }, 15000)

  it('marks the watcher inactive when the watched folder is deleted', { timeout: 15000 }, async () => {
    const doomed = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-wdoom-'))
    tmpRoots.push(doomed)
    const w = startWatcher(doomed, ctx)
    await w.whenReady()
    fs.rmSync(doomed, { recursive: true, force: true })
    await waitFor('inactive', () => w.active === false)
    expect(w.active).toBe(false)
    // registry truth surfaces in the list, no crash
    const listed = listWatchFolders(settings).length
    expect(listed).toBe(0) // not registered in settings here — just no crash
  })

  it('stopWatcher closes the watcher: later drops are not ingested', async () => {
    const w = startWatcher(watchedDir, ctx)
    await w.whenReady()
    await stopWatcher(watchedDir)
    expect(watchRegistry.has(normalizeKey(watchedDir))).toBe(false)
    dropSample('after-stop.jsonl')
    await expectStaysFalse('post-stop ingest', () => ctx.db.count() > 0)
    expect(ctx.db.count()).toBe(0)
  })

  it('does not re-ingest files inside the library (self-watch guard)', async () => {
    const w = startWatcher(lib, ctx)
    await w.whenReady()
    fs.mkdirSync(path.join(lib, 'claude-code'), { recursive: true })
    fs.copyFileSync(fx('sample.jsonl'), path.join(lib, 'claude-code', 'self.jsonl'))
    await expectStaysFalse('feedback-loop ingest', () => ctx.db.count() > 0)
    expect(ctx.db.count()).toBe(0)
    expect(w.active).toBe(true)
  })

  it('ignores drops inside .deskcurt sidecar dirs', async () => {
    const w = startWatcher(watchedDir, ctx)
    await w.whenReady()
    fs.mkdirSync(path.join(watchedDir, '.deskcurt', 'nested'), { recursive: true })
    fs.copyFileSync(fx('sample.jsonl'), path.join(watchedDir, '.deskcurt', 'nested', 'sidecar.jsonl'))
    await expectStaysFalse('sidecar ingest', () => ctx.db.count() > 0)
    expect(ctx.db.count()).toBe(0)
  })

  it('a failed ingest frees the path for retry and warns (not silently dead)', { timeout: 15000 }, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const w = startWatcher(watchedDir, ctx)
      await w.whenReady()
      // jsonl sniff ({"a":1} first line + .jsonl ext) routes to the claude-code
      // converter, which throws on the garbage body → ingestPath 'failed'
      fs.writeFileSync(path.join(watchedDir, 'flaky.jsonl'), '{"a":1}\ngarbage-not-a-transcript\n')
      await waitFor('warned', () => warn.mock.calls.some(c => String(c[0]).includes('flaky.jsonl')))
      expect(ctx.db.count()).toBe(0)
      // the user replaces the broken file (sync client finishes downloading):
      // a later add event for the same path must retry, not stay dead
      fs.copyFileSync(fx('sample.jsonl'), path.join(watchedDir, 'flaky.jsonl'))
      w.emitAdd(path.join(watchedDir, 'flaky.jsonl'))
      await waitFor('retry ingested', () => ctx.db.count() === 1)
      expect(ctx.db.count()).toBe(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('processes multiple drops one at a time (each ingested)', async () => {
    const w = startWatcher(watchedDir, ctx)
    await w.whenReady()
    // Two different fixtures (jsonl + chatgpt json): same fixture twice would
    // dedup to one row and prove nothing about the second ingest.
    dropSample('one.jsonl')
    fs.copyFileSync(fx('chatgpt-conversations.json'), path.join(watchedDir, 'two.json'))
    await waitFor('both ingested', () => ctx.db.count() === 2)
    expect(ctx.db.count()).toBe(2)
  }, 15000)
})

describe('watch IPC helpers', () => {
  const save = (): void => {} // headless: persisting is caller's concern in tests

  it('watchAdd rejects relative paths and nonexistent dirs', () => {
    expect(() => addWatchFolder(settings, ctx, 'relative/path', save)).toThrow('absolute')
    expect(() => addWatchFolder(settings, ctx, path.join(watchedDir, 'nope'), save)).toThrow()
    expect(settings.watched).toEqual([])
    expect(watchRegistry.size).toBe(0)
  })

  it('watchAdd persists the normalized path and starts a watcher', () => {
    const unnormalized = path.join(watchedDir, 'sub', '..', '.')
    const wf: WatchFolder = addWatchFolder(settings, ctx, unnormalized, save)
    expect(wf.active).toBe(true)
    expect(settings.watched).toEqual([path.resolve(watchedDir)])
    expect(watchRegistry.size).toBe(1)
    expect(listWatchFolders(settings)).toEqual([wf])
  })

  it('watchAdd is idempotent: same dir twice starts no second watcher', () => {
    addWatchFolder(settings, ctx, watchedDir, save)
    const wf = addWatchFolder(settings, ctx, watchedDir, save)
    expect(settings.watched).toHaveLength(1)
    expect(watchRegistry.size).toBe(1)
    expect(wf.active).toBe(true)
  })

  it('re-adding a recreated folder restarts the dead watcher and ingests again', { timeout: 15000 }, async () => {
    addWatchFolder(settings, ctx, watchedDir, save)
    const dead = watchRegistry.get(normalizeKey(watchedDir))!
    expect(dead.active).toBe(true)
    fs.rmSync(watchedDir, { recursive: true, force: true })
    await waitFor('dead', () => dead.active === false)
    // folder comes back (e.g. Dropbox re-syncs it) — re-add must revive
    fs.mkdirSync(watchedDir, { recursive: true })
    const wf = addWatchFolder(settings, ctx, watchedDir, save)
    expect(wf.active).toBe(true)
    expect(watchRegistry.size).toBe(1)
    const revived = watchRegistry.get(normalizeKey(watchedDir))!
    expect(revived).not.toBe(dead)
    expect(revived.active).toBe(true)
    await revived.whenReady()
    dropSample('revived.jsonl')
    await waitFor('ingest after revival', () => ctx.db.count() === 1)
    expect(ctx.db.count()).toBe(1)
  })

  it.skipIf(!isWin)('watchAdd dedupes case-insensitively on win32', () => {
    const upper = watchedDir.toUpperCase()
    const lower = watchedDir.toLowerCase()
    addWatchFolder(settings, ctx, upper, save)
    addWatchFolder(settings, ctx, lower, save)
    expect(settings.watched).toHaveLength(1)
    expect(watchRegistry.size).toBe(1)
  })

  it('watchRemove stops the watcher and clears settings', async () => {
    addWatchFolder(settings, ctx, watchedDir, save)
    removeWatchFolder(settings, watchedDir, save)
    expect(settings.watched).toEqual([])
    expect(watchRegistry.size).toBe(0)
    dropSample('removed.jsonl')
    await expectStaysFalse('post-remove ingest', () => ctx.db.count() > 0)
    expect(ctx.db.count()).toBe(0)
  })

  it('watchList reports active:false for entries with no live watcher', () => {
    settings.watched.push(path.join(watchedDir, 'ghost'))
    const listed = listWatchFolders(settings)
    expect(listed).toEqual([{ path: path.join(watchedDir, 'ghost'), active: false }])
  })

  it('asks for a view refresh once a watched file is ingested, and not for a refused one', async () => {
    const notify = vi.fn()
    const w = startWatcher(watchedDir, { ...ctx, notify })
    await w.whenReady()
    dropSample('export.jsonl')
    await waitFor('ingest', () => ctx.db.count() === 1)
    await waitFor('notify', () => notify.mock.calls.length === 1)

    // A zip is refused by the per-file door: nothing changed, so no refresh.
    w.emitAdd(fx('any.zip'))
    await expectStaysFalse('notify for a refused file', () => notify.mock.calls.length > 1)
  })
})

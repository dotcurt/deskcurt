import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defaultLibrary } from '../../src/main/library'
import type { WatchedSettings } from '../../src/main/settings'
import type { IDatabase } from '../../src/main/index'

// Controllable stand-ins for the two side-effecting deps of the switch logic.
const calls: string[] = []
const fakeDb = (lib: string) => ({ lib, closed: false, close() { this.closed = true; calls.push(`close:${this.lib}`) } })
const openIndex = vi.fn((lib: string) => {
  calls.push(`open:${lib}`)
  if (lib === 'E:/dead') throw new Error('SQLITE_CANTOPEN')
  return fakeDb(lib)
})
const saveSettings = vi.fn((s: WatchedSettings) => { calls.push('save') })

vi.mock('../../src/main/index', () => ({
  openIndex: (lib: string) => openIndex(lib),
  rebuild: () => 0
}))
vi.mock('../../src/main/settings', () => ({
  saveSettings: (s: WatchedSettings) => saveSettings(s),
  libraryWritable: () => true
}))
// switchLibrary drains + restarts watchers around the db swap.
// Stub the whole watch module — ipc.ts imports every one of these names.
// normalizeKey keeps its real contract (resolved, lowercased on win32):
// openDbFor compares the configured library against the default with it.
const closeAllWatchers = vi.fn(async () => { calls.push('closeWatchers') })
const restoreWatchers = vi.fn((_ctx: unknown, _watched: readonly string[]) => {})
vi.mock('../../src/main/watch', () => ({
  startWatcher: () => {},
  stopWatcher: async () => {},
  restoreWatchers: (ctx: unknown, watched: readonly string[]) => restoreWatchers(ctx, watched),
  closeAllWatchers: () => closeAllWatchers(),
  normalizeKey: (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)),
  watchRegistry: new Map()
}))

import { switchLibrary, openDbFor } from '../../src/main/ipc'

const settings = (): WatchedSettings => ({ library: 'E:/lib', defaultMode: 'normal', watched: [] })

beforeEach(() => {
  calls.length = 0
  openIndex.mockClear()
  openIndex.mockImplementation((lib: string) => {
    calls.push(`open:${lib}`)
    if (lib === 'E:/dead') throw new Error('SQLITE_CANTOPEN')
    return fakeDb(lib)
  })
  saveSettings.mockClear()
  closeAllWatchers.mockClear()
  restoreWatchers.mockClear()
})

describe('switchLibrary', () => {
  it('drains watchers, opens the new db, closes the old, persists, hands back the new db', async () => {
    const s = settings()
    const oldDb = openIndex('E:/lib') as unknown as { closed: boolean }
    calls.length = 0
    const nextDb = await switchLibrary(s, oldDb as never, 'E:/next') as unknown as { lib: string }
    // ordering is the whole point: pending watcher adds drain against the
    // still-open old db BEFORE it closes (no silent miss), then the new db
    // opens before the old one closes
    expect(calls).toEqual(['closeWatchers', 'open:E:/next', 'close:E:/lib', 'save'])
    expect(s.library).toBe('E:/next')
    expect(saveSettings).toHaveBeenCalledWith(s)
    expect(nextDb.lib).toBe('E:/next')
    expect(oldDb.closed).toBe(true)
  })

  it('on openIndex failure: throws, old db stays open, settings untouched, nothing persisted', async () => {
    const s = settings()
    const oldDb = openIndex('E:/lib') as unknown as { closed: boolean }
    calls.length = 0
    await expect(switchLibrary(s, oldDb as never, 'E:/dead')).rejects.toThrow('SQLITE_CANTOPEN')
    expect(oldDb.closed).toBe(false)
    // watchers were drained first (they target the switch in progress) but
    // no close of the old db, no save, and no restore happened
    expect(calls).toEqual(['closeWatchers', 'open:E:/dead'])
    expect(s.library).toBe('E:/lib')
    expect(saveSettings).not.toHaveBeenCalled()
    expect(restoreWatchers).not.toHaveBeenCalled()
  })

  it('restarts watchers against the new {library, db} after a successful switch', async () => {
    const s = settings()
    s.watched = ['E:/watched']
    const oldDb = openIndex('E:/lib') as unknown as { closed: boolean }
    calls.length = 0
    const nextDb = (await switchLibrary(s, oldDb as never, 'E:/next')) as unknown as IDatabase
    expect(closeAllWatchers).toHaveBeenCalledTimes(1)
    // restore is bound to the NEW library and the NEW db handle, reviving
    // exactly the persisted watch list
    expect(restoreWatchers).toHaveBeenCalledTimes(1)
    expect(restoreWatchers).toHaveBeenCalledWith({ library: 'E:/next', db: nextDb }, ['E:/watched'])
  })
})

describe('openDbFor (startup guard)', () => {
  const savedLibrary = process.env.DESKCURT_LIBRARY
  let root: string

  beforeEach(() => {
    // openDbFor stats the configured library before opening it, so the paths
    // are real. openIndex stays mocked (nothing is created), and pointing the
    // default at this test's folder keeps a fallback from ever naming ~/deskcurt.
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-opendbfor-'))
    process.env.DESKCURT_LIBRARY = path.join(root, 'default-library')
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
    if (savedLibrary == null) delete process.env.DESKCURT_LIBRARY
    else process.env.DESKCURT_LIBRARY = savedLibrary
  })

  it('opens the configured library when it works', () => {
    const s = settings()
    s.library = fs.mkdtempSync(path.join(root, 'live-'))
    const opened = openDbFor(s)
    expect(openIndex).toHaveBeenCalledTimes(1)
    expect(openIndex).toHaveBeenCalledWith(s.library)
    expect(opened.db).toBeDefined()
    expect(opened.library).toBe(s.library)
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('serves the default library in-session on a dead configured dir WITHOUT persisting the swap', () => {
    const s = settings()
    const dead = fs.mkdtempSync(path.join(root, 'unopenable-'))
    s.library = dead
    openIndex.mockImplementation((lib: string) => {
      calls.push(`open:${lib}`)
      if (lib === dead) throw new Error('SQLITE_CANTOPEN')
      return fakeDb(lib)
    })
    const opened = openDbFor(s)
    // the fallback db targets the default library…
    expect(openIndex).toHaveBeenNthCalledWith(1, dead)
    expect(openIndex).toHaveBeenNthCalledWith(2, defaultLibrary())
    expect(opened.library).toBe(defaultLibrary())
    // …but the user's configured choice survives on disk and in settings:
    // settings:get keeps reporting it, so the banner follows its probe and
    // nothing is persisted
    expect(s.library).toBe(dead)
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('never opens a configured dir that is missing: the default library is served and the folder is not created', () => {
    const s = settings()
    s.library = path.join(root, 'gone')
    const opened = openDbFor(s)
    // openIndex's mkdirSync(recursive) would recreate a deleted folder, so
    // the configured path must not reach it at all
    expect(openIndex).toHaveBeenCalledTimes(1)
    expect(openIndex).toHaveBeenCalledWith(defaultLibrary())
    expect(openIndex).not.toHaveBeenCalledWith(s.library)
    expect(opened.library).toBe(defaultLibrary())
    expect(fs.existsSync(s.library)).toBe(false)
    expect(s.library).toBe(path.join(root, 'gone'))
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('serves the default library when the configured path is a regular file, without touching the file', () => {
    const s = settings()
    s.library = path.join(root, 'not-a-folder')
    fs.writeFileSync(s.library, 'this is a file, not a library folder')
    const opened = openDbFor(s)
    expect(openIndex).toHaveBeenCalledTimes(1)
    expect(openIndex).toHaveBeenCalledWith(defaultLibrary())
    expect(openIndex).not.toHaveBeenCalledWith(s.library)
    expect(opened.library).toBe(defaultLibrary())
    expect(fs.readFileSync(s.library, 'utf8')).toBe('this is a file, not a library folder')
    expect(s.library).toBe(path.join(root, 'not-a-folder'))
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('still opens the default library on first run, before its folder exists', () => {
    const s = settings()
    s.library = defaultLibrary()
    expect(fs.existsSync(s.library)).toBe(false)
    const opened = openDbFor(s)
    // not dead: a brand-new user must get the default library created, never a banner
    expect(openIndex).toHaveBeenCalledTimes(1)
    expect(openIndex).toHaveBeenCalledWith(s.library)
    expect(opened.library).toBe(s.library)
  })

  it.skipIf(process.platform !== 'win32')('treats a case variant of the default library as the default', () => {
    const s = settings()
    s.library = defaultLibrary().toUpperCase()
    const opened = openDbFor(s)
    expect(openIndex).toHaveBeenCalledTimes(1)
    expect(openIndex).toHaveBeenCalledWith(s.library)
    expect(opened.library).toBe(s.library)
  })

  it('propagates (without persisting anything) when even the default library cannot open', () => {
    const s = settings()
    s.library = path.join(root, 'gone')
    openIndex.mockImplementation(() => { throw new Error('nope') })
    expect(() => openDbFor(s)).toThrow('nope')
    expect(openIndex).toHaveBeenCalledTimes(1)
    expect(openIndex).toHaveBeenCalledWith(defaultLibrary())
    // user's choice still intact — they fix perms and retry
    expect(s.library).toBe(path.join(root, 'gone'))
    expect(saveSettings).not.toHaveBeenCalled()
  })
})

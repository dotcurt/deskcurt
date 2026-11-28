import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defaultLibrary } from '../../src/main/library'
import type { WatchedSettings } from '../../src/main/settings'
import type { IDatabase } from '../../src/main/index'

// Controllable stand-ins for the two side-effecting deps of the switch logic.
const calls: string[] = []
const openIndex = vi.fn((lib: string) => {
  calls.push(`open:${lib}`)
  if (lib === 'E:/dead') throw new Error('SQLITE_CANTOPEN')
  return { lib, closed: false, close() { this.closed = true; calls.push(`close:${this.lib}`) } }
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
const closeAllWatchers = vi.fn(async () => { calls.push('closeWatchers') })
const restoreWatchers = vi.fn((_ctx: unknown, _watched: readonly string[]) => {})
vi.mock('../../src/main/watch', () => ({
  startWatcher: () => {},
  stopWatcher: async () => {},
  restoreWatchers: (ctx: unknown, watched: readonly string[]) => restoreWatchers(ctx, watched),
  closeAllWatchers: () => closeAllWatchers(),
  normalizeKey: (p: string) => p,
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
    return { lib, closed: false, close() { this.closed = true; calls.push(`close:${this.lib}`) } }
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
  it('opens the configured library when it works', () => {
    const s = settings()
    const opened = openDbFor(s)
    expect(openIndex).toHaveBeenCalledWith('E:/lib')
    expect(opened.db).toBeDefined()
    expect(opened.library).toBe('E:/lib')
    expect(saveSettings).not.toHaveBeenCalled()
    expect(s.library).toBe('E:/lib')
  })

  it('serves the default library in-session on a dead configured dir WITHOUT persisting the swap', () => {
    const s = settings()
    s.library = 'E:/dead'
    const opened = openDbFor(s)
    // the fallback db targets the default library…
    expect(openIndex).toHaveBeenNthCalledWith(2, defaultLibrary())
    expect(opened.library).toBe(defaultLibrary())
    // …but the user's configured choice survives on disk and in settings —
    // settings:get reads it and its W_OK probe fails → read-only banner
    expect(s.library).toBe('E:/dead')
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('propagates (without persisting anything) when even the default library cannot open', () => {
    const s = settings()
    s.library = 'E:/dead'
    openIndex.mockImplementation(() => { throw new Error('nope') })
    expect(() => openDbFor(s)).toThrow('nope')
    // user's choice still intact — they fix perms and retry
    expect(s.library).toBe('E:/dead')
    expect(saveSettings).not.toHaveBeenCalled()
  })
})

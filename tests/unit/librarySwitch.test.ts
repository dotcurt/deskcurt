import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defaultLibrary } from '../../src/main/library'
import type { WatchedSettings } from '../../src/main/settings'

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
// switchLibrary restarts watchers after a successful swap (Task 11 pin).
// Stub the whole watch module — ipc.ts imports every one of these names.
const closeAllWatchers = vi.fn(async () => {})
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
  saveSettings.mockClear()
  closeAllWatchers.mockClear()
  restoreWatchers.mockClear()
})

describe('switchLibrary', () => {
  it('opens the new db first, then closes the old, persists, and hands back the new db', () => {
    const s = settings()
    const oldDb = openIndex('E:/lib') as unknown as { closed: boolean }
    calls.length = 0
    const nextDb = switchLibrary(s, oldDb as never, 'E:/next') as unknown as { lib: string }
    // ordering is the whole point: the new db must be open BEFORE the old closes
    expect(calls[0]).toBe('open:E:/next')
    expect(calls[1]).toBe('close:E:/lib')
    expect(calls).toContain('save')
    expect(s.library).toBe('E:/next')
    expect(saveSettings).toHaveBeenCalledWith(s)
    expect(nextDb.lib).toBe('E:/next')
    expect(oldDb.closed).toBe(true)
  })

  it('on openIndex failure: throws, old db stays open, settings untouched, nothing persisted', () => {
    const s = settings()
    const oldDb = openIndex('E:/lib') as unknown as { closed: boolean }
    calls.length = 0
    expect(() => switchLibrary(s, oldDb as never, 'E:/dead')).toThrow('SQLITE_CANTOPEN')
    expect(oldDb.closed).toBe(false)
    // only the failed open is recorded (old db was opened before the log reset) — no close, no save
    expect(calls).toEqual(['open:E:/dead'])
    expect(s.library).toBe('E:/lib')
    expect(saveSettings).not.toHaveBeenCalled()
    // Task 11 pin: a failed switch leaves the old watchers untouched —
    // they are still correctly bound to the still-open old library.
    expect(closeAllWatchers).not.toHaveBeenCalled()
    expect(restoreWatchers).not.toHaveBeenCalled()
  })

  it('restarts watchers against the new {library, db} after a successful switch', () => {
    const s = settings()
    s.watched = ['E:/watched']
    const oldDb = openIndex('E:/lib') as unknown as { closed: boolean }
    calls.length = 0
    const nextDb = switchLibrary(s, oldDb as never, 'E:/next')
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
    const db = openDbFor(s)
    expect(openIndex).toHaveBeenCalledWith('E:/lib')
    expect(db).toBeDefined()
    expect(saveSettings).not.toHaveBeenCalled()
    expect(s.library).toBe('E:/lib')
  })

  it('falls back to the default library when the configured one cannot open, and persists the reset', () => {
    const s = settings()
    s.library = 'E:/dead'
    const db = openDbFor(s)
    expect(s.library).toBe(defaultLibrary())
    expect(openIndex).toHaveBeenNthCalledWith(2, defaultLibrary())
    expect(saveSettings).toHaveBeenCalledWith(s)
    expect(db).toBeDefined()
  })

  it('propagates (persisting the reset first) when even the default library cannot open', () => {
    const s = settings()
    s.library = 'E:/dead'
    openIndex.mockImplementation(() => { throw new Error('nope') })
    expect(() => openDbFor(s)).toThrow('nope')
    expect(s.library).toBe(defaultLibrary())
    expect(saveSettings).toHaveBeenCalledWith(s)
  })
})

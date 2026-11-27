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
  openIndex: (lib: string) => openIndex(lib)
}))
vi.mock('../../src/main/settings', () => ({
  saveSettings: (s: WatchedSettings) => saveSettings(s)
}))

import { switchLibrary, openDbFor } from '../../src/main/ipc'

const settings = (): WatchedSettings => ({ library: 'E:/lib', defaultMode: 'normal', watched: [] })

beforeEach(() => { calls.length = 0; openIndex.mockClear(); saveSettings.mockClear() })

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

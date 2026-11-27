import { describe, it, expect } from 'vitest'
import { mergeSettings } from '../../src/main/settings'
import { defaultLibrary } from '../../src/main/library'

describe('mergeSettings', () => {
  it('merges a valid blob onto defaults', () => {
    const s = mergeSettings({ library: 'E:/lib', defaultMode: 'lite', watched: ['E:/watch'] })
    expect(s).toEqual({ library: 'E:/lib', defaultMode: 'lite', watched: ['E:/watch'] })
  })

  it('returns pure defaults for a garbage blob', () => {
    for (const garbage of [null, undefined, 42, 'nope', [], { library: 7 }, { defaultMode: 'turbo' }, { watched: 'x' }]) {
      expect(mergeSettings(garbage)).toEqual({
        library: defaultLibrary(),
        defaultMode: 'normal',
        watched: []
      })
    }
  })

  it('falls back per-key on a partial blob', () => {
    expect(mergeSettings({ library: '/tmp/lib' })).toEqual({
      library: '/tmp/lib', defaultMode: 'normal', watched: []
    })
    expect(mergeSettings({ defaultMode: 'lite' })).toEqual({
      library: defaultLibrary(), defaultMode: 'lite', watched: []
    })
    expect(mergeSettings({ watched: ['a', 'b'] })).toEqual({
      library: defaultLibrary(), defaultMode: 'normal', watched: ['a', 'b']
    })
  })

  it('filters non-string entries out of watched', () => {
    expect(mergeSettings({ watched: ['ok', 5, null, 'also-ok', {}, 'x'] }))
      .toEqual({ library: defaultLibrary(), defaultMode: 'normal', watched: ['ok', 'also-ok', 'x'] })
  })

  it('rejects a non-Mode defaultMode (strict whitelist)', () => {
    expect(mergeSettings({ defaultMode: 'lite' }).defaultMode).toBe('lite')
    expect(mergeSettings({ defaultMode: 'normal' }).defaultMode).toBe('normal')
    expect(mergeSettings({ defaultMode: 'LITE' }).defaultMode).toBe('normal')
    expect(mergeSettings({ defaultMode: true }).defaultMode).toBe('normal')
  })
})

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mergeSettings, libraryWritable } from '../../src/main/settings'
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

describe('libraryWritable', () => {
  const isWin = process.platform === 'win32'

  it('reports an existing writable dir as writable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-writable-'))
    try {
      expect(libraryWritable(dir)).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports a missing dir as not writable', () => {
    expect(libraryWritable(path.join(os.tmpdir(), 'deskcurt-nope-xyz'))).toBe(false)
  })

  it('reports a regular file as not writable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-file-'))
    const file = path.join(dir, 'not-a-library')
    fs.writeFileSync(file, 'this is a file, not a library folder')
    try {
      expect(libraryWritable(file)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // POSIX only: win32 accessSync W_OK passes for a read-only dir too (ACLs
  // are not POSIX bits), so a chmod 555 dir is only detectable off win32.
  it.skipIf(isWin)('reports a chmod 555 dir as not writable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-readonly-'))
    fs.chmodSync(dir, 0o555)
    try {
      expect(libraryWritable(dir)).toBe(false)
    } finally {
      fs.chmodSync(dir, 0o755)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

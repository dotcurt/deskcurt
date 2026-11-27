import { describe, it, expect } from 'vitest'
import { slugify, uniquify, sourceDir } from '../../src/main/library'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

describe('slugify', () => {
  it('lowercases, strips non-filename chars, truncates', () => {
    expect(slugify('Lease Questions — March!!')).toBe('lease-questions-march')
    expect(slugify('  A very long title that goes on and on and on forever and ever')).toBe(
      'a-very-long-title-that-goes-on-and-on-and-on-forever-and'
    )
    expect(slugify('')).toBe('untitled')
  })
})

describe('sourceDir', () => {
  it('sanitizes the source so the dir stays inside the library', () => {
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-src-'))
    const dir = sourceDir(lib, '../evil')
    expect(dir).toBe(path.join(lib, 'evil'))
    expect(dir.startsWith(lib + path.sep)).toBe(true)
    expect(fs.existsSync(dir)).toBe(true)
    const dir2 = sourceDir(lib, 'claude-code')
    expect(dir2).toBe(path.join(lib, 'claude-code'))
  })
})

describe('uniquify', () => {
  it('returns base path when free, else -2, -3', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-'))
    expect(uniquify(dir, 'chat.curt')).toBe(path.join(dir, 'chat.curt'))
    fs.writeFileSync(path.join(dir, 'chat.curt'), 'x')
    expect(uniquify(dir, 'chat.curt')).toBe(path.join(dir, 'chat-2.curt'))
    fs.writeFileSync(path.join(dir, 'chat-2.curt'), 'x')
    expect(uniquify(dir, 'chat.curt')).toBe(path.join(dir, 'chat-3.curt'))
  })
})

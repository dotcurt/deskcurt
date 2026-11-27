import { describe, it, expect } from 'vitest'
import { slugify, uniquify } from '../../src/main/library'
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

import { describe, it, expect, afterEach } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { basename } from 'node:path'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { writeCurt } from '../../src/main/converters/emit'
import { readConversationFile } from '../../src/main/ipc'

const LIB = tmpdir()
const paths: string[] = []
afterEach(() => {
  for (const p of paths) {
    try { unlinkSync(p) } catch { /* already gone */ }
  }
  paths.length = 0
})

function tmpName(name: string): string {
  const p = join(LIB, `${name}-${process.pid}.curt`)
  paths.push(p)
  return p
}

describe('readConversationFile (viewer:read handler helper)', () => {
  it('rejects an absolute relPath before touching the filesystem', () => {
    // POSIX-absolute reads as absolute on EVERY platform (path.isAbsolute
    // agrees), so the guard fires pre-fs identically here and on CI's
    // ubuntu legs.
    expect(() => readConversationFile(LIB, '/etc/passwd', 'curt')).toThrow(/relPath must be relative/)
    expect(() => readConversationFile(LIB, '/abs/x.curt', 'curt')).toThrow(/relPath must be relative/)
    if (process.platform === 'win32') {
      // win32: 'C:\\evil\\x.curt' is absolute, so 'must be relative' fires first
      expect(() => readConversationFile(LIB, 'C:\\evil\\x.curt', 'curt')).toThrow(/relPath must be relative/)
    } else {
      // POSIX: the same path is NOT absolute, so the drive-prefix guard
      // rejects it instead — still pre-fs containment, different arm.
      expect(() => readConversationFile(LIB, 'C:\\evil\\x.curt', 'curt')).toThrow(
        /relPath must not contain a drive prefix/
      )
    }
  })

  it('rejects a ".." traversal relPath', () => {
    expect(() => readConversationFile(LIB, '../outside.curt', 'curt')).toThrow(/traverse upward/)
  })

  it('throws a clear error on garbage bytes in a .curt file', () => {
    const out = tmpName('deskcurt-garbage')
    writeFileSync(out, Buffer.from([0x00, 0xff, 0x10, 0xde, 0xad, 0xbe, 0xef]))
    expect(() => readConversationFile(LIB, basename(out), 'curt')).toThrow('invalid .curt file')
  })

  it('names the date limit for a .curt whose timestamp JavaScript cannot represent', () => {
    const out = tmpName('deskcurt-out-of-time')
    const doc = JSON.parse(readFileSync(join(__dirname, '../fixtures/real.curt'), 'utf8')) as {
      conversation: { createdAt: number }
    }
    doc.conversation.createdAt = 1e17
    writeFileSync(out, JSON.stringify(doc))
    expect(() => readConversationFile(LIB, basename(out), 'curt')).toThrow(
      'date out of range — deskcurt cannot open this file'
    )
  })

  it('round-trips a written doc: title, createdAt ISO, messages in order', () => {
    const out = tmpName('deskcurt-viewer-read')
    writeCurt(
      {
        title: 'Viewer Read Fixture',
        createdAt: '2026-01-02T03:04:05.000Z',
        messages: [
          { role: 'user', content: 'hello there', timestamp: 1767320645 },
          { role: 'assistant', content: 'hi back', timestamp: 1767320646 }
        ]
      },
      out
    )
    const conv = readConversationFile(LIB, basename(out), 'chatgpt')
    expect(conv.title).toBe('Viewer Read Fixture')
    expect(conv.source).toBe('chatgpt')
    expect(conv.createdAt).toBe('2026-01-02T03:04:05.000Z')
    expect(conv.messages.map(m => ({ role: m.role, content: m.content }))).toEqual([
      { role: 'user', content: 'hello there' },
      { role: 'assistant', content: 'hi back' }
    ])
    expect(conv.messages.every(m => typeof m.timestamp === 'number')).toBe(true)
  })

  it('throws (ENOENT) when containment passes but the file is missing', () => {
    const missing = `deskcurt-missing-${process.pid}.curt`
    expect(() => readConversationFile(LIB, missing, 'curt')).toThrow()
  })
})

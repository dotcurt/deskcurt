import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openIndex, rebuild } from '../../src/main/index'
import { writeCurt } from '../../src/main/converters/emit'
import type { CurtDoc } from '../../src/main/converters/types'

let lib: string
let db: ReturnType<typeof openIndex>

beforeEach(() => {
  lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-rebuild-'))
  db = openIndex(':memory:')
})

afterEach(() => {
  db.close()
  fs.rmSync(lib, { recursive: true, force: true })
})

const doc = (title: string): CurtDoc => ({
  title,
  createdAt: '2024-01-01T00:00:00.000Z',
  messages: [{ role: 'user', content: `hello from ${title}` }]
})

/** Write a .curt under <lib>/<dir>/<name> (dir created as needed). */
const seed = (dir: string, name: string, title: string): string => {
  const p = path.join(lib, dir, name)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  writeCurt(doc(title), p)
  return p
}

describe('rebuild', () => {
  it('reindexes every valid .curt under nested dirs, skips corrupt files, keeps FTS searchable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      seed('curt', 'alpha.curt', 'Alpha')
      seed('curt', 'beta.curt', 'Beta')
      seed('chatgpt', 'gamma.curt', 'Gamma')
      seed('deep', path.join('nested', 'delta.curt'), 'Delta')
      fs.writeFileSync(path.join(lib, 'curt', 'broken.curt'), 'not a curt file at all')

      expect(rebuild(lib, db)).toBe(4)
      expect(db.count()).toBe(4)
      // FTS works after the delete+re-upsert round trip
      expect(db.search({ q: 'alpha' }).map((r) => r.slug)).toEqual(['alpha'])
      expect(db.search({ q: 'gamma' }).map((r) => r.slug)).toEqual(['gamma'])
      // corrupt file skipped with a warning, never a throw
      expect(warn.mock.calls.some((c) => String(c[0]).includes('broken.curt'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('maps the source from the first relPath segment (library layout), root files fall back to curt', () => {
    seed('chatgpt', 'gamma.curt', 'Gamma')
    seed('claude-code', 'delta.curt', 'Delta')
    seed('', 'alpha.curt', 'Alpha')
    expect(rebuild(lib, db)).toBe(3)
    const byTitle = new Map(db.search({}).map((r) => [r.title, r.source]))
    expect(byTitle.get('Gamma')).toBe('chatgpt')
    expect(byTitle.get('Delta')).toBe('claude-code')
    expect(byTitle.get('Alpha')).toBe('curt')
  })

  it('rebuilds an empty (or missing) library to 0', () => {
    expect(rebuild(lib, db)).toBe(0)
    expect(rebuild(path.join(lib, 'never-created'), db)).toBe(0)
    expect(db.count()).toBe(0)
  })

  it('keeps a row id when its file survives, so ids held by the renderer stay valid', () => {
    seed('curt', 'alpha.curt', 'Alpha')
    seed('curt', 'beta.curt', 'Beta')
    seed('curt', 'gamma.curt', 'Gamma')
    expect(rebuild(lib, db)).toBe(3)
    const before = new Map(db.search({}).map((r) => [r.relPath, r.id]))

    // The first file disappears and another is added: with ids reissued in
    // file order, the two rows behind it would shift onto its id.
    fs.rmSync(path.join(lib, 'curt', 'alpha.curt'))
    seed('curt', 'delta.curt', 'Delta')
    expect(rebuild(lib, db)).toBe(3)
    const after = db.search({})
    expect(after.find((r) => r.relPath === 'curt/beta.curt')?.id).toBe(before.get('curt/beta.curt'))
    expect(after.find((r) => r.relPath === 'curt/gamma.curt')?.id).toBe(before.get('curt/gamma.curt'))
    const taken = new Set(after.map((r) => r.id))
    expect(taken.size).toBe(3)
  })

  it('drops rows whose file vanished from disk and cleans their FTS entries', () => {
    const alpha = seed('curt', 'alpha.curt', 'Alpha')
    seed('curt', 'beta.curt', 'Beta')
    expect(rebuild(lib, db)).toBe(2)

    fs.rmSync(alpha)
    expect(rebuild(lib, db)).toBe(1)
    expect(db.count()).toBe(1)
    // the vanished conversation must not haunt the FTS index
    expect(db.search({ q: 'alpha' })).toEqual([])
    expect(db.search({ q: 'beta' }).map((r) => r.slug)).toEqual(['beta'])
  })

  it('preserves starred flags across the full reindex', () => {
    seed('curt', 'alpha.curt', 'Alpha')
    seed('curt', 'beta.curt', 'Beta')
    expect(rebuild(lib, db)).toBe(2)
    db.setStarred('curt/alpha.curt', true)

    expect(rebuild(lib, db)).toBe(2)
    expect(db.search({ starred: true }).map((r) => r.relPath)).toEqual(['curt/alpha.curt'])
    expect(db.search({ q: 'beta' })[0].starred).toBe(false)
  })

  it('ignores the .deskcurt sidecar dir and non-.curt files', () => {
    seed('curt', 'alpha.curt', 'Alpha')
    fs.mkdirSync(path.join(lib, '.deskcurt'))
    writeCurt(doc('Hidden'), path.join(lib, '.deskcurt', 'hidden.curt'))
    fs.writeFileSync(path.join(lib, 'curt', 'notes.txt'), 'nope')

    expect(rebuild(lib, db)).toBe(1)
    expect(db.search({ q: 'hidden' })).toEqual([])
  })

  it('skips a file that vanishes between the walk and the read (ENOENT) instead of aborting', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      seed('curt', 'alpha.curt', 'Alpha')
      seed('curt', 'beta.curt', 'Beta')

      // Simulate the file disappearing after the walk saw it (sync-client
      // race): any read of alpha.curt throws ENOENT.
      const realRead = fs.readFileSync.bind(fs)
      const spy = vi.spyOn(fs, 'readFileSync').mockImplementation((p: fs.PathOrFileDescriptor) => {
        if (String(p).endsWith('alpha.curt')) {
          const e = new Error(`ENOENT: no such file, open '${String(p)}'`) as NodeJS.ErrnoException
          e.code = 'ENOENT'
          throw e
        }
        return realRead(p)
      })

      try {
        expect(rebuild(lib, db)).toBe(1) // beta only — no abort, no throw
      } finally {
        spy.mockRestore()
      }
      expect(db.count()).toBe(1)
      expect(db.search({ q: 'beta' }).map((r) => r.slug)).toEqual(['beta'])
      expect(db.search({ q: 'alpha' })).toEqual([])
      expect(warn.mock.calls.some((c) => String(c[0]).includes('alpha.curt'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })
})

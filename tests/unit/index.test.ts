import { describe, it, expect, beforeEach } from 'vitest'
import { openIndex } from '../../src/main/index'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let db: ReturnType<typeof openIndex>
beforeEach(() => { db = openIndex(':memory:') })

const row = (over: Partial<Parameters<typeof db.upsert>[0]> = {}): Parameters<typeof db.upsert>[0] => ({
  relPath: 'x.curt', source: 'curt', title: 'X', slug: 'x',
  createdAt: '2026-01-01T00:00:00Z', msgCount: 1, starred: false, preview: 'p', ...over
})

describe('index', () => {
  it('upserts by relPath (idempotent)', () => {
    db.upsert(row({ relPath: 'chatgpt/trip.curt', title: 'Trip' }))
    db.upsert(row({ relPath: 'chatgpt/trip.curt', title: 'Trip', msgCount: 3 }))
    expect(db.search({}).length).toBe(1)
    expect(db.search({})[0].msgCount).toBe(3)
  })
  it('FTS searches title + preview', () => {
    db.upsert(row({ relPath: 'a.curt', title: 'Lease questions', preview: 'draft the lease question list' }))
    db.upsert(row({ relPath: 'b.curt', title: 'Japan plan', preview: 'kyoto in march' }))
    expect(db.search({ q: 'lease' }).map(r => r.slug)).toEqual(['x'])
  })
  it('filters by source and starred', () => {
    db.upsert(row({ relPath: 'a.curt', source: 'curt', slug: 'a', starred: true }))
    db.upsert(row({ relPath: 'b.curt', source: 'chatgpt', slug: 'b' }))
    expect(db.search({ source: 'chatgpt' }).map(r => r.slug)).toEqual(['b'])
    expect(db.search({ starred: true }).map(r => r.slug)).toEqual(['a'])
  })
  it('orders reverse-chron by createdAt', () => {
    db.upsert(row({ relPath: 'a.curt', slug: 'a', createdAt: '2026-01-01T00:00:00Z' }))
    db.upsert(row({ relPath: 'b.curt', slug: 'b', createdAt: '2026-06-01T00:00:00Z' }))
    expect(db.search({}).map(r => r.slug)).toEqual(['b', 'a'])
  })
  it('upsert does not clobber starred', () => {
    db.upsert(row({ relPath: 'a.curt', slug: 'a' }))
    db.setStarred('a.curt', true)
    db.upsert(row({ relPath: 'a.curt', slug: 'a', msgCount: 5 }))
    expect(db.search({ starred: true }).map(r => r.slug)).toEqual(['a'])
  })
  it('search does not throw on ordinary FTS-unfriendly queries', () => {
    db.upsert(row({ relPath: 'a.curt', slug: 'a', title: "Re: it's a test", preview: 'foo-bar baz' }))
    expect(db.search({ q: "it's" }).map(r => r.slug)).toEqual(['a'])
    expect(db.search({ q: 'foo-bar' }).map(r => r.slug)).toEqual(['a'])
    expect(() => db.search({ q: 'a "b' })).not.toThrow()
    expect(() => db.search({ q: 'AND' })).not.toThrow()
    expect(() => db.search({ q: '(' })).not.toThrow()
  })
  it('findBySourceTitle returns the newest matching row or null', () => {
    db.upsert(row({ relPath: 'claude-code/hi.curt', source: 'claude-code', title: 'hi', slug: 'hi', msgCount: 1 }))
    db.upsert(row({ relPath: 'claude-code/hi-2.curt', source: 'claude-code', title: 'hi', slug: 'hi', msgCount: 4, createdAt: '2026-02-01T00:00:00Z' }))
    const hit = db.findBySourceTitle('claude-code', 'hi', 1)
    expect(hit?.relPath).toBe('claude-code/hi.curt')
    expect(db.findBySourceTitle('claude-code', 'hi', 4)?.relPath).toBe('claude-code/hi-2.curt')
    expect(db.findBySourceTitle('chatgpt', 'hi', 1)).toBeNull()
    expect(db.findBySourceTitle('claude-code', 'nope', 1)).toBeNull()
  })
  it('findBySourceTitle matches createdAt when given', () => {
    db.upsert(row({ relPath: 'curt/a.curt', title: 'Dup', slug: 'dup', createdAt: '2024-01-01T00:00:00.000Z' }))
    expect(db.findBySourceTitle('curt', 'Dup', 1, '2024-01-01T00:00:00.000Z')?.relPath).toBe('curt/a.curt')
    expect(db.findBySourceTitle('curt', 'Dup', 1, '2024-02-02T00:00:00.000Z')).toBeNull()
    // omitted createdAt ignores the stored value (timestamp-less docs)
    expect(db.findBySourceTitle('curt', 'Dup', 1)?.relPath).toBe('curt/a.curt')
  })
  it('getById returns the row by primary key, null for unknown ids', () => {
    db.upsert(row({ relPath: 'a.curt', slug: 'a' }))
    const hit = db.getById(1)
    expect(hit?.relPath).toBe('a.curt')
    expect(hit?.starred).toBe(false)
    db.setStarred('a.curt', true)
    expect(db.getById(1)?.starred).toBe(true)
    expect(db.getById(999)).toBeNull()
  })
  it('persists to <library>/.deskcurt/index.db, setStarred works, and survives reopen', () => {
    const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-lib-'))
    const db2 = openIndex(lib)
    db2.upsert(row({ relPath: 's.curt', slug: 's' }))
    db2.setStarred('s.curt', true)
    expect(fs.existsSync(path.join(lib, '.deskcurt', 'index.db'))).toBe(true)
    expect(db2.search({ starred: true }).map(r => r.slug)).toEqual(['s'])
    db2.close()
    const db3 = openIndex(lib)
    expect(db3.count()).toBe(1)
    expect(db3.search({ starred: true }).map(r => r.slug)).toEqual(['s'])
    expect(db3.search({ q: 'p' }).map(r => r.slug)).toEqual(['s'])
    db3.close()
  })
})

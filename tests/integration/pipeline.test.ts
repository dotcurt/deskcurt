import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ingestPath, type PipelineCtx } from '../../src/main/pipeline'
import { openIndex } from '../../src/main/index'
import { writeCurt, parseCurt } from '../../src/main/converters/emit'
import type { CurtDoc } from '../../src/main/converters/types'

const fx = (f: string): string => path.join(__dirname, '../fixtures', f)

let lib: string
let ctx: PipelineCtx

beforeEach(() => {
  lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-pipeline-'))
  ctx = { library: lib, db: openIndex(':memory:') }
})
afterEach(() => {
  ctx.db.close()
  fs.rmSync(lib, { recursive: true, force: true })
})

const rowForFile = (relPath: string) => ctx.db.search({}).find((r) => r.relPath === relPath)

describe('ingestPath', () => {
  it('converts a Claude Code JSONL file and indexes it under claude-code/', async () => {
    const r = await ingestPath(fx('sample.jsonl'), ctx)
    expect(r.state).toBe('converted')
    expect(r.source).toBe('claude-code')
    expect(r.title).toBe('hi')
    expect(r.relPath).toMatch(/^claude-code\/hi\.curt$/)
    expect(fs.existsSync(path.join(lib, 'claude-code', 'hi.curt'))).toBe(true)
    const row = rowForFile(r.relPath!)!
    expect(row.source).toBe('claude-code')
    expect(row.msgCount).toBe(1)
    expect(typeof row.createdAt).toBe('string')
    expect(Number.isFinite(Date.parse(row.createdAt))).toBe(true)
  })

  it('converts a claude.ai export and indexes it under claudeai/', async () => {
    const r = await ingestPath(fx('claudeai-export.json'), ctx)
    expect(r.state).toBe('converted')
    expect(r.source).toBe('claudeai')
    expect(r.relPath).toMatch(/^claudeai\//)
    expect(rowForFile(r.relPath!)!.source).toBe('claudeai')
  })

  it('converts a WildChat record and indexes it under wildchat/', async () => {
    const r = await ingestPath(fx('wildchat-record.json'), ctx)
    expect(r.state).toBe('converted')
    expect(r.source).toBe('wildchat')
    expect(r.relPath).toMatch(/^wildchat\//)
    expect(rowForFile(r.relPath!)!.createdAt).toBe('2024-01-15T10:30:05.000Z')
  })

  it('converts a chatgpt export (first conversation) and indexes it under chatgpt/', async () => {
    const r = await ingestPath(fx('chatgpt-conversations.json'), ctx)
    expect(r.state).toBe('converted')
    expect(r.source).toBe('chatgpt')
    expect(r.relPath).toMatch(/^chatgpt\//)
    expect(rowForFile(r.relPath!)!.msgCount).toBe(1)
  })

  it('stores a prebuilt .curt verbatim under curt/ with source curt', async () => {
    const r = await ingestPath(fx('real.curt'), ctx)
    expect(r.state).toBe('converted')
    expect(r.source).toBe('curt')
    expect(r.relPath).toBe('curt/basic-conversation.curt') // slug-named, bytes verbatim
    const dest = path.join(lib, 'curt', 'basic-conversation.curt')
    expect(fs.readFileSync(dest)).toEqual(fs.readFileSync(fx('real.curt'))) // bytes preserved
    expect(parseCurt(fs.readFileSync(dest))!.messages).toHaveLength(2)
    expect(rowForFile('curt/basic-conversation.curt')!.title).toBe('Basic conversation')
  })

  it('rejects plain text as unsupported', async () => {
    const r = await ingestPath(fx('plain.txt'), ctx)
    expect(r.state).toBe('unsupported')
    expect(r.reason).toBeTruthy()
  })

  it('rejects zips as unsupported (bulk import)', async () => {
    const r = await ingestPath(fx('any.zip'), ctx)
    expect(r.state).toBe('unsupported')
    expect(r.reason).toContain('bulk')
  })

  it('reports unreadable for a missing file', async () => {
    const r = await ingestPath(fx('missing.bin'), ctx)
    expect(r.state).toBe('unsupported')
    expect(r.reason).toBe('unreadable file')
  })

  it('rejects a zero-message jsonl (log lines) without writing or indexing', async () => {
    const r = await ingestPath(fx('log-lines.jsonl'), ctx)
    expect(r.state).toBe('failed')
    expect(r.reason).toContain('no messages')
    expect(fs.readdirSync(lib)).toEqual([]) // no file, not even a source dir
    expect(ctx.db.count()).toBe(0)
  })

  it('dedups re-imports: one row, same relPath, no title-2 file', async () => {
    const r1 = await ingestPath(fx('sample.jsonl'), ctx)
    const r2 = await ingestPath(fx('sample.jsonl'), ctx)
    expect(r2.state).toBe('converted')
    expect(r2.relPath).toBe(r1.relPath)
    // Fresh convert vs dedup overwrite must be distinguishable in the UI.
    expect(r1.deduplicated).toBeFalsy()
    expect(r2.deduplicated).toBe(true)
    expect(ctx.db.count()).toBe(1)
    expect(fs.readdirSync(path.join(lib, 'claude-code'))).toEqual(['hi.curt'])
  })

  it('appends a date to the slug of a unicode-only title', async () => {
    const doc: CurtDoc = { title: '会議', createdAt: '2024-03-01T00:00:00.000Z', messages: [{ role: 'user', content: 'hello' }] }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-drop-'))
    const dropPath = path.join(tmp, 'unicode.curt')
    writeCurt(doc, dropPath)
    const r = await ingestPath(dropPath, ctx)
    expect(r.state).toBe('converted')
    expect(r.relPath).toMatch(/^curt\/untitled-20240301\.curt$/)
    expect(fs.existsSync(path.join(lib, 'curt', 'untitled-20240301.curt'))).toBe(true)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('keeps same-title docs with different createdAt (no silent overwrite)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-dup-'))
    const created = ['2024-01-01T00:00:00.000Z', '2024-02-02T00:00:00.000Z']
    for (let i = 0; i < created.length; i++) {
      const p = path.join(tmp, `dup-${i + 1}.curt`)
      writeCurt({ title: 'Dup', createdAt: created[i], messages: [{ role: 'user', content: 'same content' }] }, p)
      const r = await ingestPath(p, ctx)
      expect(r.state).toBe('converted')
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    expect(ctx.db.count()).toBe(2)
    expect(fs.readdirSync(path.join(lib, 'curt')).sort()).toEqual(['dup-2.curt', 'dup.curt'])
  })

  it('never dedups untitled-derived slugs (both same-day docs preserved)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-untd-'))
    for (const name of ['a.curt', 'b.curt']) {
      const p = path.join(tmp, name)
      writeCurt({ title: '会議', createdAt: '2024-03-01T00:00:00.000Z', messages: [{ role: 'user', content: 'hello' }] }, p)
      const r = await ingestPath(p, ctx)
      expect(r.state).toBe('converted')
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    expect(ctx.db.count()).toBe(2)
    expect(fs.readdirSync(path.join(lib, 'curt')).sort()).toEqual(['untitled-20240301-2.curt', 'untitled-20240301.curt'])
  })

  it('reports failed for a corrupt non-curt file of a known format', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-bad-'))
    const bad = path.join(tmp, 'bad-wildchat.json')
    fs.writeFileSync(bad, '{"conversation_hash":"x","conversation":{}}') // conversation not an array
    const r = await ingestPath(bad, ctx)
    expect(r.state).toBe('failed')
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('reports failed for an invalid .curt file', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-bad-'))
    const bad = path.join(tmp, 'broken.curt')
    fs.writeFileSync(bad, 'not a curt file at all')
    const r = await ingestPath(bad, ctx)
    expect(r.state).toBe('failed')
    expect(r.reason).toContain('invalid .curt')
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('reports a malformed export with a plain reason, never engine text', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-malformed-'))
    const broken = path.join(tmp, 'broken.json')
    fs.writeFileSync(broken, JSON.stringify([{ title: 'broken', mapping: null }]))
    const r = await ingestPath(broken, ctx)
    expect(r).toEqual({ state: 'failed', reason: 'could not be read as a conversation export' })
    expect(ctx.db.count()).toBe(0)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('names the date limit for a .curt whose timestamp JavaScript cannot represent', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-outoftime-'))
    const far = path.join(tmp, 'far.curt')
    const doc = JSON.parse(fs.readFileSync(fx('real.curt'), 'utf8')) as { conversation: { createdAt: number } }
    doc.conversation.createdAt = 1e17
    fs.writeFileSync(far, JSON.stringify(doc))
    const r = await ingestPath(far, ctx)
    expect(r).toEqual({ state: 'failed', reason: 'date out of range — deskcurt cannot open this file' })
    expect(ctx.db.count()).toBe(0)
    fs.rmSync(tmp, { recursive: true, force: true })
  })
})

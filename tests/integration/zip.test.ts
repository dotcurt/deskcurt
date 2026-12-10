import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import AdmZip from 'adm-zip'
import { sweepZip, extractUnits, ZipAbort, assertNoEscapes } from '../../src/main/zip'
import { openIndex } from '../../src/main/index'
import { writeCurt, parseCurt } from '../../src/main/converters/emit'
import type { ImportResult } from '../../src/shared/types'
import type { PipelineCtx } from '../../src/main/pipeline'

const fx = (f: string): string => path.join(__dirname, '../fixtures', f)

const gptEntry = (title: string): unknown => ({
  title,
  create_time: 1730000000,
  mapping: { a: { message: { author: { role: 'user' }, content: { parts: [`hi from ${title}`] } } } }
})

let lib: string
let ctx: PipelineCtx
let tmpRoots: string[]

beforeEach(() => {
  lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-ziplib-'))
  ctx = { library: lib, db: openIndex(':memory:') }
  tmpRoots = []
})
afterEach(() => {
  ctx.db.close()
  fs.rmSync(lib, { recursive: true, force: true })
  for (const t of tmpRoots) fs.rmSync(t, { recursive: true, force: true })
})

/** Build a real zip in a temp dir; returns the zip's absolute path. */
function makeZip(files: Record<string, Buffer | string>): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zipbuild-'))
  tmpRoots.push(tmp)
  const zip = new AdmZip()
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, typeof content === 'string' ? Buffer.from(content, 'utf8') : content)
  }
  const zipPath = path.join(tmp, 'export.zip')
  zip.writeZip(zipPath)
  return zipPath
}

/**
 * Hand-crafted zip bytes — adm-zip's own addFile sanitizes '../' at add time
 * and re-serializes entries it can't trust, so the only honest fixture for
 * hostile names / fake declared sizes is raw zip structure. `declaredSize`
 * overrides the size fields in BOTH the local header and the central
 * directory (extraction libraries trust the central one).
 */
interface RawEntry { name: string; data: string; declaredSize?: number }

function rawZipBytes(entries: RawEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const { name: entryName, data: content, declaredSize } of entries) {
    const name = Buffer.from(entryName, 'utf8')
    const data = Buffer.from(content, 'utf8')
    const size = declaredSize ?? data.length
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(size, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(size, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, eocd])
}

function hostileZipBytes(entryName: string, content: string, declaredSize?: number): Buffer {
  return rawZipBytes([{ name: entryName, data: content, declaredSize }])
}

const collect = (): { progress: Array<{ done: number; total: number; r: ImportResult }>; onProgress: (d: number, t: number, r: ImportResult) => void } => {
  const progress: Array<{ done: number; total: number; r: ImportResult }> = []
  return { progress, onProgress: (done, total, r) => { progress.push({ done, total, r }) } }
}

const tempDirsOfPattern = (prefix: string): string[] =>
  fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith(prefix)).map((d) => path.join(os.tmpdir(), d))

describe('sweepZip', () => {
  it('converts every entry of a ChatGPT conversations.json (3 entries) with progress', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([gptEntry('alpha'), gptEntry('beta'), gptEntry('gamma')])
    })
    const { progress, onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results).toHaveLength(3)
    expect(results.every((r) => r.state === 'converted')).toBe(true)
    expect(results.every((r) => r.source === 'chatgpt')).toBe(true)
    expect(ctx.db.count()).toBe(3)
    expect(fs.existsSync(path.join(lib, 'chatgpt', 'alpha.curt'))).toBe(true)
    expect(fs.existsSync(path.join(lib, 'chatgpt', 'gamma.curt'))).toBe(true)
    // progress contract: total===3, done reaches 3, one callback per unit
    expect(progress.length).toBe(3)
    expect(progress.every((p) => p.total === 3)).toBe(true)
    expect(progress.map((p) => p.done)).toEqual([1, 2, 3])
  })

  it('handles a mixed zip: conversations.json + valid .curt + plain text (2 converted, 1 skipped)', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([gptEntry('mixed-one')]),
      'loose.curt': fs.readFileSync(fx('real.curt')),
      'notes.txt': 'just some text'
    })
    const { progress, onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    const converted = results.filter((r) => r.state === 'converted')
    expect(converted).toHaveLength(2)
    expect(converted.map((r) => r.source).sort()).toEqual(['chatgpt', 'curt'])
    const skipped = results.filter((r) => r.state === 'unsupported')
    expect(skipped).toHaveLength(1)
    expect(skipped[0].reason).toBeTruthy()
    expect(ctx.db.count()).toBe(2)
    // .curt bytes preserved verbatim, like single-file ingest
    expect(fs.readFileSync(path.join(lib, 'curt', 'basic-conversation.curt')))
      .toEqual(fs.readFileSync(fx('real.curt')))
    expect(progress.every((p) => p.total === 3)).toBe(true)
    expect(progress[progress.length - 1].done).toBe(3)
  })

  it('reports a malformed export entry with a plain reason, never engine text', async () => {
    const zipPath = makeZip({ 'conversations.json': JSON.stringify([{ title: 'broken', mapping: null }]) })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results).toEqual([{ state: 'failed', reason: 'could not be read as a conversation export' }])
    expect(ctx.db.count()).toBe(0)
  })

  it('names the date limit for a .curt entry dated outside JavaScript\'s date range', async () => {
    const doc = JSON.parse(fs.readFileSync(fx('real.curt'), 'utf8')) as { conversation: { createdAt: number } }
    doc.conversation.createdAt = 1e17
    const zipPath = makeZip({ 'far.curt': JSON.stringify(doc) })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results).toEqual([{ state: 'failed', reason: 'date out of range — deskcurt cannot open this file' }])
    expect(ctx.db.count()).toBe(0)
  })

  it('returns a single failed result for a corrupt zip without throwing', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zipbuild-'))
    tmpRoots.push(tmp)
    const zipPath = path.join(tmp, 'corrupt.zip')
    fs.writeFileSync(zipPath, Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(512, 0xab)]))
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results).toEqual([{ state: 'failed', reason: expect.any(String) }])
    expect(results[0].reason).toBeTruthy()
    expect(ctx.db.count()).toBe(0)
    expect(fs.readdirSync(lib)).toEqual([])
  })

  it('isolates per-item failures: one good + one garbage conversation entry', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([gptEntry('good-one'), { title: 'garbage', mapping: null }])
    })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results.map((r) => r.state)).toEqual(['converted', 'failed'])
    expect(ctx.db.count()).toBe(1)
    expect(fs.existsSync(path.join(lib, 'chatgpt', 'good-one.curt'))).toBe(true)
  })

  // claude.ai exports use a different per-conversation shape: `chat_messages`
  // with sender/text blocks instead of chatgpt's `mapping` tree. The sweep
  // must convert those entries, not fail them.
  const claudeEntry = (name: string): unknown => ({
    uuid: `u-${name}`,
    name,
    created_at: '2026-01-01T00:00:00Z',
    chat_messages: [
      { sender: 'human', text: `hello from ${name}`, created_at: '2026-01-01T00:00:01Z' },
      { sender: 'assistant', text: 'hi there', created_at: '2026-01-01T00:00:02Z' }
    ]
  })

  it('converts claudeai-shaped entries of a conversations.json (2 entries)', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([claudeEntry('claude one'), claudeEntry('claude two')])
    })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results).toHaveLength(2)
    expect(results.every((r) => r.state === 'converted')).toBe(true)
    expect(results.every((r) => r.source === 'claudeai')).toBe(true)
    expect(ctx.db.count()).toBe(2)
    expect(fs.existsSync(path.join(lib, 'claudeai', 'claude-one.curt'))).toBe(true)
  })

  it('converts a mixed conversations.json: chatgpt and claudeai entries side by side', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([gptEntry('gpt-mixed'), claudeEntry('claude mixed')])
    })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results.map((r) => r.state)).toEqual(['converted', 'converted'])
    expect(results.map((r) => r.source).sort()).toEqual(['chatgpt', 'claudeai'])
    expect(ctx.db.count()).toBe(2)
    expect(fs.existsSync(path.join(lib, 'chatgpt', 'gpt-mixed.curt'))).toBe(true)
    expect(fs.existsSync(path.join(lib, 'claudeai', 'claude-mixed.curt'))).toBe(true)
  })

  it('single-object claudeai export body (non-array) converts too', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify(claudeEntry('claude single'))
    })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results.map((r) => r.state)).toEqual(['converted'])
    expect(results[0].source).toBe('claudeai')
  })

  it('aborts on a zip-slip entry and leaves no file outside the temp dir', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zipbuild-'))
    tmpRoots.push(tmp)
    const zipPath = path.join(tmp, 'hostile.zip')
    fs.writeFileSync(zipPath, hostileZipBytes('../evil.txt', 'pwned'))
    // extraction seam refuses before anything is written
    await expect(extractUnits(zipPath)).rejects.toMatchObject({ message: 'unsafe zip entry' })
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results).toEqual([{ state: 'failed', reason: 'unsafe zip entry' }])
    // no file escaped to any plausible landing zone
    expect(fs.existsSync(path.join(tmp, 'evil.txt'))).toBe(false)
    expect(fs.existsSync(path.join(os.tmpdir(), 'evil.txt'))).toBe(false)
    expect(fs.existsSync(path.join(lib, 'evil.txt'))).toBe(false)
    expect(fs.readdirSync(tmp).filter((f) => f !== 'hostile.zip')).toEqual([])
  })

  it('leaves no temp extraction dirs behind after normal and failed sweeps', async () => {
    const before = tempDirsOfPattern('deskcurt-zip-')
    const good = makeZip({ 'conversations.json': JSON.stringify([gptEntry('cleanup')]) })
    await sweepZip(good, ctx, () => {})
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zipbuild-'))
    tmpRoots.push(tmp)
    const corrupt = path.join(tmp, 'corrupt.zip')
    fs.writeFileSync(corrupt, Buffer.from('not a zip'))
    await sweepZip(corrupt, ctx, () => {})
    const after = tempDirsOfPattern('deskcurt-zip-')
    expect(after).toEqual(before)
    // any dir the sweep created must be gone; leftovers in `before` would be
    // pre-existing junk from a crashed earlier run — still reported honestly
    for (const d of after) if (!before.includes(d)) expect(fs.existsSync(d)).toBe(false)
  })

  it('exposes extraction as a test seam: temp dir + units, caller cleans up', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([gptEntry('seam-one'), gptEntry('seam-two')]),
      'notes.txt': 'text'
    })
    const sweep = await extractUnits(zipPath)
    try {
      expect(fs.existsSync(path.join(sweep.tempDir, 'conversations.json'))).toBe(true)
      // 2 conversation entries + 1 skipped file = 3 units, chatgpt entries first
      expect(sweep.units).toHaveLength(3)
      expect(sweep.units[0]).toMatchObject({ kind: 'chatgpt-entry' })
      expect(sweep.units[2]).toMatchObject({ kind: 'skip' })
    } finally {
      fs.rmSync(sweep.tempDir, { recursive: true, force: true })
    }
    expect(ZipAbort).toBeDefined()
  })

  it('aborts when total extracted size exceeds the cap', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zipbuild-'))
    tmpRoots.push(tmp)
    const zipPath = path.join(tmp, 'huge.zip')
    // Hand-craft a stored (uncompressed) entry whose declared size exceeds the
    // 1GB total cap without 1GB of real bytes in the fixture.
    fs.writeFileSync(zipPath, hostileZipBytes('big.bin', 'x', 1_100_000_000))
    const results = await sweepZip(zipPath, ctx, () => {})
    expect(results).toEqual([{ state: 'failed', reason: expect.stringContaining('1GB') }])
    expect(ctx.db.count()).toBe(0)
  })

  it('skips oversize entries (>100MB) without extracting them', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zipbuild-'))
    tmpRoots.push(tmp)
    const bytes = rawZipBytes([
      { name: 'big.bin', data: 'x', declaredSize: 150_000_000 },
      { name: 'conversations.json', data: JSON.stringify([gptEntry('after-big')]) }
    ])
    const zipPath = path.join(tmp, 'mixed-size.zip')
    fs.writeFileSync(zipPath, bytes)
    const { onProgress } = collect()
    const results = await sweepZip(zipPath, ctx, onProgress)
    expect(results.map((r) => r.state).sort()).toEqual(['converted', 'unsupported'])
    expect(results.find((r) => r.state === 'unsupported')!.reason).toContain('100MB')
    expect(ctx.db.count()).toBe(1)
  })

  it('a throwing progress callback aborts the sweep and settles with partial results', async () => {
    const zipPath = makeZip({
      'conversations.json': JSON.stringify([gptEntry('p1'), gptEntry('p2'), gptEntry('p3')])
    })
    let calls = 0
    const results = await sweepZip(zipPath, ctx, () => {
      calls++
      if (calls === 2) throw new Error('sender destroyed')
    })
    // renderer reload mid-sweep: invoke must settle, units already written
    // and indexed stay; the rest of the batch is dropped
    expect(results).toHaveLength(2)
    expect(results.every((r) => r.state === 'converted')).toBe(true)
    expect(ctx.db.count()).toBe(2)
  })

  it('rejects a symlink inside the extraction tree (the real escape vector)', (ctx) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-zip-'))
    try {
      const target = path.join(dir, 'target.txt')
      fs.writeFileSync(target, 'x')
      try {
        // adm-zip cannot produce symlink entries, so the vector is simulated
        // by hand-placing the link before the containment walk (same lstat
        // branch a hostile symlink-carrying archive would hit)
        fs.symlinkSync(target, path.join(dir, 'link.txt'))
      } catch {
        ctx.skip() // Windows without developer-mode/admin cannot create symlinks
      }
      expect(() => assertNoEscapes(dir)).toThrow('unsafe zip entry')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import AdmZip from 'adm-zip'
import { detectFormat } from './detect'
import { parseCurt } from './converters/emit'
import { convertChatgptConversation, isChatgptConversation } from './converters/chatgpt'
import { convertVia } from './converters/suite'
import { convertDetected, planAndWrite } from './pipeline'
import { failureReason } from './reasons'
import type { ConvertibleFormat, PipelineCtx } from './pipeline'
import type { CurtDoc } from './converters/types'
import type { ImportResult, Source } from '../shared/types'

const MAX_ENTRY_BYTES = 100 * 1024 * 1024 // skip individual entries above this
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024 // abort the whole sweep above this
const TEMP_PREFIX = 'deskcurt-zip-'

/** Fatal, user-facing abort: extraction failed before any unit ran. */
export class ZipAbort extends Error {}

/**
 * One conversation unit discovered inside the zip. The worker converts the
 * convertible kinds into WorkerUnit messages; the main thread turns every
 * message into an ImportResult via planAndWrite (single db writer).
 */
export type ZipUnit =
  | { kind: 'chatgpt-entry'; entry: unknown }
  | { kind: 'claudeai-entry'; entry: unknown }
  | { kind: 'convert'; fmt: ConvertibleFormat; absPath: string }
  | { kind: 'curt'; absPath: string }
  | { kind: 'skip'; reason: string }

/** What the worker (or inline fallback) sends per unit to the main thread. */
export type WorkerUnit =
  | { type: 'doc'; doc: CurtDoc; source: Source }
  | { type: 'curt'; bytes: Uint8Array }
  | { type: 'fail'; reason: string }
  | { type: 'skip'; reason: string }

/** Control messages wrapping the per-unit stream. */
export type WorkerMsg =
  | { type: 'start'; total: number }
  | WorkerUnit
  | { type: 'fatal'; reason: string }
  | { type: 'done' }

export type ZipProgress = (done: number, total: number, r: ImportResult) => void

export interface ZipSweep { tempDir: string; units: ZipUnit[] }

function errReason(e: unknown): string {
  return failureReason(e, 'could not be read as a conversation export')
}

/**
 * Zip entry names are attacker-controlled. Reject traversal segments, absolute
 * paths, drive prefixes and NULs BEFORE extraction — adm-zip's extractAllTo
 * sanitizes today, but the sweep must not depend on one library's habit.
 */
function isUnsafeEntryName(name: string): boolean {
  if (name.includes('\0')) return true
  if (path.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) return true
  return name.split(/[\\/]+/).includes('..')
}

function walkFiles(dir: string): string[] {
  const out: string[] = []
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) out.push(...walkFiles(p))
    else if (d.isFile()) out.push(p)
  }
  return out
}

/**
 * Layer 2 extraction defense, run after extractAllTo. The real escape vector
 * is a symlink entry (adm-zip CVE-2026-76845): layer 1's name check validates
 * only the entry NAME and cannot see where a link points, and a symlinked
 * directory inside the tree redirects every later read/write. So lstat every
 * entry and abort on symlinks and anything that is not a regular file or
 * directory. The resolved-startsWith containment check is belt-and-braces on
 * top; the primary defenses are layer 1 plus adm-zip's own sanitization.
 * Exported for tests (Windows cannot always create the simulating fixture).
 */
export function assertNoEscapes(tempDir: string): void {
  const stack = [tempDir]
  while (stack.length > 0) {
    const dir = stack.pop()!
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name)
      // lstat, not stat: stat would follow the very link we are hunting.
      const st = fs.lstatSync(p)
      if (st.isSymbolicLink()) throw new ZipAbort('unsafe zip entry')
      if (st.isDirectory()) stack.push(p)
      else if (!st.isFile()) throw new ZipAbort('unsafe zip entry')
      const resolved = path.resolve(p)
      if (resolved !== tempDir && !resolved.startsWith(tempDir + path.sep)) {
        throw new ZipAbort('unsafe zip entry')
      }
    }
  }
}

/**
 * Extract + classify a zip into conversation units. Exported as the test/
 * diagnostics seam: callers own the returned tempDir cleanup (sweepZip always
 * cleans up in its own finally).
 */
export async function extractUnits(zipPath: string): Promise<ZipSweep> {
  let zip: AdmZip
  try {
    zip = new AdmZip(zipPath)
  } catch {
    throw new ZipAbort('invalid or corrupt zip archive')
  }
  const entries = zip.getEntries()
  let totalBytes = 0
  for (const e of entries) {
    if (isUnsafeEntryName(e.entryName)) throw new ZipAbort('unsafe zip entry')
    if (!e.isDirectory) totalBytes += e.header.size
  }
  if (totalBytes > MAX_TOTAL_BYTES) throw new ZipAbort('zip contents exceed the 1GB extraction limit')
  const oversize = entries.filter((e) => !e.isDirectory && e.header.size > MAX_ENTRY_BYTES)
  for (const e of oversize) zip.deleteEntry(e.entryName)

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX))
  try {
    zip.extractAllTo(tempDir, true)
    assertNoEscapes(tempDir)
  } catch (e) {
    fs.rmSync(tempDir, { recursive: true, force: true })
    throw e
  }

  const units: ZipUnit[] = oversize.map((e) => ({ kind: 'skip', reason: `zip entry "${e.entryName}" exceeds the 100MB per-file limit` }))
  const files = walkFiles(tempDir).sort()
  for (const f of files) {
    if (path.basename(f) === 'conversations.json') {
      // Exporter conversations: one unit per array entry; a non-array body
      // still gets one unit so the per-item failure discipline reports it.
      // Entries are classified per-item \u2014 a single conversations.json can
      // mix chatgpt (`mapping` tree) and claude.ai (`chat_messages`) shapes.
      let parsed: unknown
      try {
        parsed = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))
      } catch {
        parsed = null
      }
      const bodies: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
      for (const entry of bodies) units.push(classifyEntry(entry))
      continue
    }
    const fmt = await detectFormat(f)
    if (fmt === null) units.push({ kind: 'skip', reason: 'unreadable file' })
    else if (fmt === 'text') units.push({ kind: 'skip', reason: 'plain text — use Paste import' })
    else if (fmt === 'zip') units.push({ kind: 'skip', reason: 'nested zip not supported' })
    else if (fmt === 'curt') units.push({ kind: 'curt', absPath: f })
    else units.push({ kind: 'convert', fmt, absPath: f })
  }
  return { tempDir, units }
}

/**
 * claude.ai exports key conversations on `chat_messages` (sender/text
 * blocks); chatgpt exports use a `mapping` tree. Anything else keeps the
 * chatgpt-entry kind so convertUnit's guard reports it through the normal
 * per-item failure path instead of silently vanishing.
 */
function classifyEntry(entry: unknown): ZipUnit {
  if (isChatgptConversation(entry)) return { kind: 'chatgpt-entry', entry }
  if (
    typeof entry === 'object' &&
    entry !== null &&
    Array.isArray((entry as { chat_messages?: unknown }).chat_messages)
  ) {
    return { kind: 'claudeai-entry', entry }
  }
  return { kind: 'chatgpt-entry', entry }
}

/**
 * Convert one unit to a worker message. Pure-ish: reads files, never touches
 * the library or index — safe to run on the worker thread.
 */
export function convertUnit(unit: ZipUnit): WorkerUnit {
  try {
    switch (unit.kind) {
      case 'skip':
        return { type: 'skip', reason: unit.reason }
      case 'chatgpt-entry':
        if (!isChatgptConversation(unit.entry)) throw new Error('chatgpt export entry is not a conversation object')
        return { type: 'doc', doc: convertChatgptConversation(unit.entry), source: 'chatgpt' }
      case 'claudeai-entry':
        // convertVia('claudeai') runs parseExport, which accepts a single
        // conversation object — the exact shape a zip entry is. Broken
        // entries throw and land in the per-item failure path.
        return { type: 'doc', doc: convertVia('claudeai', JSON.stringify(unit.entry)), source: 'claudeai' }
      case 'convert': {
        const raw = fs.readFileSync(unit.absPath, 'utf8')
        const { doc, source } = convertDetected(unit.fmt, raw)
        return { type: 'doc', doc, source }
      }
      case 'curt':
        return { type: 'curt', bytes: fs.readFileSync(unit.absPath) }
    }
  } catch (e) {
    return { type: 'fail', reason: errReason(e) }
  }
}

/** Main-thread side of a unit message: write + index via planAndWrite. */
async function unitResult(m: WorkerUnit, ctx: PipelineCtx): Promise<ImportResult> {
  try {
    switch (m.type) {
      case 'doc':
        return await planAndWrite(m.doc, m.source, ctx)
      case 'curt': {
        const bytes = Buffer.from(m.bytes)
        const doc = parseCurt(bytes)
        if (!doc) return { state: 'failed', reason: 'invalid .curt file' }
        return await planAndWrite(doc, 'curt', ctx, bytes)
      }
      case 'fail':
        return { state: 'failed', reason: m.reason }
      case 'skip':
        return { state: 'unsupported', reason: m.reason }
    }
  } catch (e) {
    return { state: 'failed', reason: errReason(e) }
  }
}

/**
 * The built/dev app resolves out/main/convert-worker.js next to the main
 * entry (electron-vite bundles it as a second input). Vitest runs this module
 * straight from src/, where no built worker exists — the inline sweep below
 * runs the exact same shared logic on the main thread instead.
 */
function workerEntryPath(): string | null {
  try {
    const p = path.join(__dirname, 'convert-worker.js')
    return fs.existsSync(p) ? p : null
  } catch {
    return null
  }
}

/** Inline (main-thread) sweep: same units, same unitResult, no worker. */
async function sweepInline(zipPath: string, ctx: PipelineCtx, onProgress: ZipProgress): Promise<ImportResult[]> {
  let sweep: ZipSweep
  try {
    sweep = await extractUnits(zipPath)
  } catch (e) {
    const reason = e instanceof ZipAbort ? e.message : errReason(e)
    return [{ state: 'failed', reason }]
  }
  try {
    const results: ImportResult[] = []
    let done = 0
    for (const unit of sweep.units) {
      const r = await unitResult(convertUnit(unit), ctx)
      done++
      results.push(r)
      try {
        onProgress(done, sweep.units.length, r)
      } catch {
        // Progress consumer died (e.g. renderer reload destroyed the
        // sender): stop the sweep, settle with the partial results — the
        // units already written and indexed are kept.
        return results
      }
    }
    return results
  } finally {
    fs.rmSync(sweep.tempDir, { recursive: true, force: true })
  }
}

/** Worker-backed sweep: conversion off the main thread, indexing stays here. */
function sweepViaWorker(workerFile: string, zipPath: string, ctx: PipelineCtx, onProgress: ZipProgress): Promise<ImportResult[]> {
  return new Promise((resolve) => {
    const results: ImportResult[] = []
    let total = 0
    let done = 0
    let settled = false
    const finish = (r: ImportResult[]): void => {
      if (settled) return
      settled = true
      resolve(r)
    }
    // Serialize planAndWrite calls so message order === result order.
    let chain: Promise<void> = Promise.resolve()
    const worker = new Worker(workerFile)
    const emit = (r: ImportResult): void => {
      done++
      results.push(r)
      try {
        onProgress(done, total, r)
      } catch {
        // Progress consumer died mid-stream: abort the sweep, settle the
        // invoke with partial results instead of wedging the chain. The
        // throw is caught here so the message chain stays resolved.
        void worker.terminate()
        finish(results)
      }
    }
    worker.on('message', (m: WorkerMsg) => {
      chain = chain.then(async () => {
        if (settled) return
        if (m.type === 'start') {
          total = m.total
        } else if (m.type === 'fatal') {
          void worker.terminate()
          finish([{ state: 'failed', reason: m.reason }])
        } else if (m.type === 'done') {
          finish(results)
        } else {
          emit(await unitResult(m, ctx))
        }
      })
    })
    worker.on('error', () => {
      chain.then(() =>
        finish(results.length > 0 ? [...results, { state: 'failed' as const, reason: 'zip worker crashed' }] : [{ state: 'failed' as const, reason: 'zip worker crashed' }]))
    })
    worker.on('exit', () => { chain.then(() => finish(results)) })
    worker.postMessage({ zipPath })
  })
}

/**
 * Bulk import: every conversation inside a zip file, converted (worker) and
 * written + indexed (main thread) one unit at a time. Extraction aborts —
 * corrupt archive, hostile entry name, size caps — resolve to a single failed
 * result; per-unit failures never kill the batch.
 */
export async function sweepZip(zipPath: string, ctx: PipelineCtx, onProgress: ZipProgress): Promise<ImportResult[]> {
  const workerFile = workerEntryPath()
  if (workerFile) return sweepViaWorker(workerFile, zipPath, ctx, onProgress)
  return sweepInline(zipPath, ctx, onProgress)
}

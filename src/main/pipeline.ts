import path from 'node:path'
import fs from 'node:fs/promises'
import { detectFormat } from './detect'
import type { DetectedFormat } from './detect'
import { slugify, uniquify, sourceDir } from './library'
import { writeCurt, parseCurt } from './converters/emit'
import { convertChatgptConversation, isChatgptConversation } from './converters/chatgpt'
import { convertVia } from './converters/suite'
import { failureReason } from './reasons'
import type { CurtDoc } from './converters/types'
import type { ImportResult, IndexRow, Source } from '../shared/types'
import type { IDatabase } from './index'

export interface PipelineCtx {
  library: string
  db: IDatabase
  /** Called after an ingest lands through a door the renderer cannot see (a watched folder). */
  notify?: () => void
}

/** Formats that route through a converter instead of the prebuilt/store path. */
export type ConvertibleFormat = Exclude<DetectedFormat, 'curt' | 'zip' | 'text'>

function assertNever(x: never): never {
  throw new Error(`unhandled detected format: ${JSON.stringify(x)}`)
}

/**
 * Exhaustive DetectedFormat -> (CurtDoc, Source) mapping. No casts. Exported
 * so the ZIP sweep (worker thread) uses the exact same conversion path as
 * single-file ingest.
 */
export function convertDetected(fmt: ConvertibleFormat, raw: string): { doc: CurtDoc; source: Source } {
  switch (fmt) {
    case 'chatgpt':
      return { doc: convertChatgptDoc(raw), source: 'chatgpt' }
    case 'claude-code':
      return { doc: convertVia('claude-code', raw), source: 'claude-code' }
    case 'claudeai':
      return { doc: convertVia('claudeai', raw), source: 'claudeai' }
    case 'wildchat':
      return { doc: convertVia('wildchat', raw), source: 'wildchat' }
    default:
      return assertNever(fmt)
  }
}

/**
 * chatgpt exports come as a single conversation object or an array of many.
 * Single-file import converts the first entry; array-of-many arrives via the
 * ZIP sweep (bulk import) instead.
 */
function convertChatgptDoc(raw: string): CurtDoc {
  const parsed: unknown = JSON.parse(raw)
  if (Array.isArray(parsed)) {
    const first = parsed[0]
    if (!isChatgptConversation(first)) throw new Error('chatgpt export array has no conversations')
    return convertChatgptConversation(first)
  }
  if (!isChatgptConversation(parsed)) throw new Error('chatgpt export is not a conversation object')
  return convertChatgptConversation(parsed)
}

/** UTC YYYYMMDD from an ISO string, or today's when missing/unparseable. */
function stamp(createdAt?: string): string {
  const parsed = createdAt ? new Date(createdAt) : new Date()
  const d = Number.isFinite(parsed.getTime()) ? parsed : new Date()
  return d.toISOString().slice(0, 10).replace(/-/g, '')
}

function preview(doc: CurtDoc): string {
  const firstUser = doc.messages.find((m) => m.role === 'user')
  const text = (firstUser ?? doc.messages[0])?.content ?? ''
  return text.slice(0, 120)
}

/**
 * Index row shape for one written .curt. Shared by planAndWrite (normal
 * ingest) and rebuild (Task 17 full reindex) so both paths build identical
 * rows — single definition, no drift.
 */
export function rowFor(dest: string, library: string, doc: CurtDoc, source: Source, slug: string): Omit<IndexRow, 'id'> {
  const relPath = path.relative(library, dest).split(path.sep).join('/')
  return {
    relPath,
    source,
    title: doc.title,
    slug,
    createdAt: doc.createdAt ?? new Date().toISOString(),
    msgCount: doc.messages.length,
    starred: false,
    preview: preview(doc)
  }
}

/**
 * Naming + file write + index upsert for one converted document. Extracted
 * from the old storeDoc so the ZIP sweep reuses the identical slug/dedup/
 * write logic — the index stays single-writer (main thread only). `dedup`
 * (default true) lets a caller opt out when a meaningful-title key cannot be
 * formed (e.g. paste with the fallback title).
 */
export async function planAndWrite(doc: CurtDoc, source: Source, ctx: PipelineCtx, rawBytes?: Buffer, dedup = true): Promise<ImportResult> {
  // A converter that yields nothing (e.g. a log-file .jsonl sniffed as
  // claude-code) produced no conversation — fail before writing anything.
  if (doc.messages.length === 0) {
    return { state: 'failed', reason: 'no messages found — not a conversation export' }
  }
  const dir = sourceDir(ctx.library, source)
  let slug = slugify(doc.title)
  if (slug === 'untitled') slug = `${slug}-${stamp(doc.createdAt)}`
  // Re-import dedup: same source+title+msgCount+createdAt overwrites the
  // existing file instead of piling up title-2.curt. createdAt shrinks the
  // collision window (docs omitted from the key only when the source has no
  // timestamp at all). Untitled-derived slugs never dedup — the user could
  // not recognize an 'untitled-...' file as a duplicate of this doc.
  const existing = dedup && !slug.startsWith('untitled-')
    ? ctx.db.findBySourceTitle(source, doc.title, doc.messages.length, doc.createdAt)
    : null
  const dest = existing ? path.join(ctx.library, existing.relPath) : uniquify(dir, `${slug}.curt`)
  if (rawBytes) await fs.writeFile(dest, rawBytes)
  else writeCurt(doc, dest)
  // On overwrite, keep the stored slug so row and filename don't drift.
  const row = rowFor(dest, ctx.library, doc, source, existing ? existing.slug : slug)
  ctx.db.upsert(row)
  return existing
    ? { state: 'converted', relPath: row.relPath, source, title: doc.title, deduplicated: true }
    : { state: 'converted', relPath: row.relPath, source, title: doc.title }
}

async function storePrebuilt(absPath: string, ctx: PipelineCtx): Promise<ImportResult> {
  const bytes = await fs.readFile(absPath)
  const doc = parseCurt(bytes)
  if (!doc) return { state: 'failed', reason: 'invalid .curt file' }
  // Preserve the original file verbatim (ids/generator intact); only the
  // destination name follows the slug/dedup convention.
  return planAndWrite(doc, 'curt', ctx, bytes)
}

export async function ingestPath(absPath: string, ctx: PipelineCtx): Promise<ImportResult> {
  const fmt = await detectFormat(absPath)
  if (!fmt) return { state: 'unsupported', reason: 'unreadable file' }
  if (fmt === 'zip') return { state: 'unsupported', reason: 'ZIPs go through bulk import' }
  if (fmt === 'text') return { state: 'unsupported', reason: 'plain text — use Paste import' }
  try {
    if (fmt === 'curt') return await storePrebuilt(absPath, ctx)
    const raw = await fs.readFile(absPath, 'utf8')
    const { doc, source } = convertDetected(fmt, raw)
    return await planAndWrite(doc, source, ctx)
  } catch (e) {
    return { state: 'failed', reason: failureReason(e, 'could not be read as a conversation export') }
  }
}

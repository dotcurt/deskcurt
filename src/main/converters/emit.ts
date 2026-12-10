import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { serializeCurt, parseCurt as parseCurtRaw } from 'curt-format'
import { isCurtRole } from './types'
import type { CurtDoc } from './types'

const GENERATOR = 'deskcurt@0.1.0'

/**
 * The single seam over the curt-format writer/parser API. Everything
 * downstream (Tasks 6/7/9/10) goes through writeCurt/parseCurt and never
 * touches curt-format directly.
 */
export function writeCurt(doc: CurtDoc, outPath: string): void {
  // serializeCurt performs no validation while parseCurt strictly rejects
  // unknown roles — guard here so we never write a file we cannot read back.
  for (const m of doc.messages) {
    if (!isCurtRole(m.role)) {
      throw new Error(`writeCurt: invalid message role "${m.role}" — .curt v1 allows only user|assistant|system|tool`)
    }
  }
  const parsed = doc.createdAt ? Date.parse(doc.createdAt) : NaN
  const createdAt = Number.isFinite(parsed) ? parsed : Date.now()
  const messages = doc.messages.map((m) => ({
    id: randomUUID(),
    role: m.role,
    content: m.content,
    timestamp: Math.round((m.timestamp ?? Math.floor(createdAt / 1000)) * 1000)
  }))
  const updatedAt = messages.length
    ? Math.max(createdAt, ...messages.map((m) => m.timestamp))
    : createdAt
  const conversation = {
    id: randomUUID(),
    title: doc.title,
    createdAt,
    updatedAt,
    messages
  }
  writeFileSync(outPath, serializeCurt(conversation, GENERATOR), 'utf8')
}

/** Why a .curt the format accepts is still refused: its date has no ISO form to store. */
const DATE_OUT_OF_RANGE = 'date out of range — deskcurt cannot open this file'

/**
 * Parse a .curt body (string or bytes) into a CurtDoc. Null = invalid file.
 * Throws DATE_OUT_OF_RANGE for a valid file whose timestamp falls outside
 * JavaScript's date range: every caller routes a thrown message to the user
 * as the reason, so the limitation is named instead of reading as corruption.
 */
export function parseCurt(bytesOrString: string | Uint8Array): (CurtDoc & { id: string }) | null {
  const raw = typeof bytesOrString === 'string'
    ? bytesOrString
    : new TextDecoder().decode(bytesOrString)
  const c = parseCurtRaw(raw)
  if (!c) return null
  const createdAt = new Date(c.createdAt)
  if (Number.isNaN(createdAt.getTime())) throw new Error(DATE_OUT_OF_RANGE)
  return {
    id: c.id,
    title: c.title,
    createdAt: createdAt.toISOString(),
    messages: c.messages.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: Math.round(m.timestamp / 1000)
    }))
  }
}

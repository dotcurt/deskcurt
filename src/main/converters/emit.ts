import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { serializeCurt, parseCurt as parseCurtRaw } from 'curt-format'
import type { CurtDoc, CurtMessage } from './chatgpt'

const GENERATOR = 'deskcurt@0.1.0'

type CurtRole = 'user' | 'assistant' | 'system' | 'tool'

/**
 * The single seam over the curt-format writer/parser API. Everything
 * downstream (Tasks 6/7/9/10) goes through writeCurt/parseCurt and never
 * touches curt-format directly.
 */
export function writeCurt(doc: CurtDoc, outPath: string): void {
  const createdAt = doc.createdAt ? Date.parse(doc.createdAt) : Date.now()
  const messages = doc.messages.map((m) => ({
    id: randomUUID(),
    role: m.role as CurtRole,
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

/** Parse a .curt body (string or bytes) into a CurtDoc. Null = invalid file. */
export function parseCurt(bytesOrString: string | Uint8Array): (CurtDoc & { id: string }) | null {
  const raw = typeof bytesOrString === 'string'
    ? bytesOrString
    : new TextDecoder().decode(bytesOrString)
  const c = parseCurtRaw(raw)
  if (!c) return null
  return {
    id: c.id,
    title: c.title,
    createdAt: new Date(c.createdAt).toISOString(),
    messages: c.messages.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: Math.round(m.timestamp / 1000)
    }))
  }
}

export type { CurtMessage }

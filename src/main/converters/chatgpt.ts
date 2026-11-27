import { isCurtRole } from './types'
import type { CurtDoc, CurtMessage, CurtRole } from './types'

interface ChatgptMessage {
  author: { role: string }
  content?: { parts: unknown[] }
  create_time?: number
}
interface ChatgptNode {
  message?: ChatgptMessage
  children?: string[]
}
export interface ChatgptConversation {
  title: string
  create_time?: number
  mapping: Record<string, ChatgptNode>
}

/** Structural guard for JSON-parsed chatgpt export entries (no casts). */
export function isChatgptConversation(v: unknown): v is ChatgptConversation {
  return typeof v === 'object' && v !== null && 'title' in v && 'mapping' in v
}

function partsToText(parts: unknown[]): string {
  return parts.filter((p) => typeof p === 'string').join('\n')
}

export function convertChatgptConversation(conv: ChatgptConversation): CurtDoc {
  const messages: CurtMessage[] = []
  const nodes = Object.values(conv.mapping)
    .map((n) => n.message)
    .filter((m): m is ChatgptMessage => !!m && isCurtRole(m.author.role) && m.author.role !== 'system')
    .sort((x, y) => (x.create_time ?? 0) - (y.create_time ?? 0))
  for (const m of nodes) {
    const content = partsToText(m.content?.parts ?? [])
    if (!content) continue
    // Safe: the filter above narrows author.role to a valid, non-system CurtRole.
    messages.push({ role: m.author.role as CurtRole, content, timestamp: m.create_time })
  }
  return {
    title: conv.title,
    createdAt: conv.create_time ? new Date(conv.create_time * 1000).toISOString() : undefined,
    messages
  }
}

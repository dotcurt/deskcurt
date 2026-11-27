interface ChatgptMessage {
  author: { role: string }
  content: { parts: unknown[] }
  create_time?: number
}
interface ChatgptNode {
  message?: ChatgptMessage
  children?: string[]
}
interface ChatgptConversation {
  title: string
  create_time?: number
  mapping: Record<string, ChatgptNode>
}

export interface CurtMessage {
  role: string
  content: string
  timestamp?: number
}
export interface CurtDoc {
  title: string
  createdAt?: string
  messages: CurtMessage[]
}

function partsToText(parts: unknown[]): string {
  return parts.filter((p) => typeof p === 'string').join('\n')
}

export function convertChatgptConversation(conv: ChatgptConversation): CurtDoc {
  const messages: CurtMessage[] = []
  const nodes = Object.values(conv.mapping)
    .map((n) => n.message)
    .filter((m): m is ChatgptMessage => !!m && m.author.role !== 'system')
    .sort((x, y) => (x.create_time ?? 0) - (y.create_time ?? 0))
  for (const m of nodes) {
    const content = partsToText(m.content.parts ?? [])
    if (!content) continue
    messages.push({ role: m.author.role, content, timestamp: m.create_time })
  }
  return {
    title: conv.title,
    createdAt: conv.create_time ? new Date(conv.create_time * 1000).toISOString() : undefined,
    messages
  }
}

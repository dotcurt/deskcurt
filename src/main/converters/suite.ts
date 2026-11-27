import { convertTranscript } from 'curt-convert'
import { convertConversation, parseExport } from 'curt-claudeai'
import { convertWildchat } from 'curt-wildchat'
import type { CurtConversation } from 'curt-format'
import type { CurtDoc, CurtMessage } from './types'

/** Formats handled by the npm converter-suite adapters. */
export type SuiteFormat = 'claude-code' | 'claudeai' | 'wildchat'

function assertNever(x: never): never {
  throw new Error(`unhandled suite format: ${JSON.stringify(x)}`)
}

/**
 * Map a converter-suite CurtConversation onto a CurtDoc. Suite timestamps are
 * epoch ms (0 = unknown); CurtMessage.timestamp is epoch seconds and
 * CurtDoc.createdAt a uniform ISO-8601 UTC string.
 */
function toDoc(conv: CurtConversation): CurtDoc {
  const messages: CurtMessage[] = conv.messages.map((m) => ({
    role: m.role,
    content: m.content,
    timestamp: m.timestamp > 0 ? Math.round(m.timestamp / 1000) : undefined
  }))
  return {
    title: conv.title,
    createdAt: conv.createdAt > 0 ? new Date(conv.createdAt).toISOString() : undefined,
    messages
  }
}

/**
 * Uniform adapter over the three converter-suite packages. `raw` is the
 * dropped file's contents; each adapter parses raw into the package's own
 * input shape, so callers never touch the packages directly.
 */
export function convertVia(fmt: SuiteFormat, raw: string): CurtDoc {
  switch (fmt) {
    case 'claude-code':
      return toDoc(convertTranscript(raw, 'deskcurt-session').conversation)
    case 'claudeai': {
      const parsed = parseExport(raw)
      if ('error' in parsed) throw new Error(parsed.error)
      if (parsed.conversations.length === 0) throw new Error('claude.ai export contains no conversations')
      // Single-file import converts the first conversation; bulk exports
      // (arrays of many) arrive via the ZIP sweep instead.
      return toDoc(convertConversation(parsed.conversations[0]).conversation)
    }
    case 'wildchat': {
      let record: unknown
      try {
        record = JSON.parse(raw)
      } catch {
        throw new Error('wildchat file is not valid JSON')
      }
      const result = convertWildchat(record)
      if (!result) throw new Error('not a usable WildChat record — no conversation array')
      return toDoc(result.conversation)
    }
    default:
      return assertNever(fmt)
  }
}

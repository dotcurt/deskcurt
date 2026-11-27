import { planAndWrite } from './pipeline'
import type { PipelineCtx } from './pipeline'
import type { CurtDoc, CurtMessage, CurtRole } from './converters/types'
import type { ImportResult } from '../shared/types'

/** "You:/Me:/User: ..." lines are the human; everything else prefixing is the assistant. */
const USER_PREFIX = /^(you|me|user)\s*:/i
const AI_PREFIX = /^(ai|assistant|gpt|claude|gemini|curtis)\s*:/i

/**
 * Heuristic speaker split for pasted plain-text conversations. Lines starting
 * with a recognized prefix open a new block (role from the prefix); following
 * non-prefixed lines join the same block. With no prefixes at all we assume a
 * strict user/assistant alternation, one line per message. Lines before the
 * first prefix attach to an implicit first user block. Blank lines are
 * skipped and blocks whose content trims to empty are dropped. Non-ASCII
 * prefixes (CJK "你：" etc.) are not recognized in v0 — those lines fall to
 * alternation.
 */
export function splitSpeakers(text: string): CurtMessage[] {
  const messages: CurtMessage[] = []
  const implicit: string[] = []
  let current: { role: CurtRole; lines: string[] } | null = null
  let anyPrefix = false

  const flush = (): void => {
    if (!current) return
    const content = current.lines.join('\n').trim()
    if (content) messages.push({ role: current.role, content })
    current = null
  }

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    const user = line.match(USER_PREFIX)
    const ai = line.match(AI_PREFIX)
    if (user || ai) {
      anyPrefix = true
      flush()
      current = { role: user ? 'user' : 'assistant', lines: [line.replace(user ? USER_PREFIX : AI_PREFIX, '').trim()] }
    } else if (current) {
      current.lines.push(line)
    } else {
      implicit.push(line)
    }
  }
  flush()
  if (!anyPrefix) {
    // No speaker prefixes anywhere: alternate starting with the human.
    return implicit.map((content, i) => ({ role: i % 2 === 0 ? ('user' as const) : ('assistant' as const), content }))
  }
  if (implicit.length > 0) messages.unshift({ role: 'user', content: implicit.join('\n') })
  return messages
}

/**
 * Paste door: turn arbitrary chat-app text into a generic .curt via the
 * shared planAndWrite sink (same slug/dedup/write path as file imports).
 */
export async function ingestPaste(title: string, text: string, ctx: PipelineCtx): Promise<ImportResult> {
  if (!text.trim()) return { state: 'failed', reason: 'nothing to import — paste is empty' }
  // When the user gave no title, every paste would share the fallback title
  // and dedup (source+title+msgCount) could silently overwrite two distinct
  // same-length conversations — skip dedup for defaulted titles, mirroring
  // the untitled-slug guard in planAndWrite.
  const defaulted = !title
  const doc: CurtDoc = {
    title: defaulted ? 'Pasted conversation' : title,
    // Deliberately NO createdAt: planAndWrite passes doc.createdAt into the
    // dedup lookup, and a fresh timestamp there would make every re-paste a
    // new document. Omitting it dedups on source+title+msgCount alone; a
    // same-title different-content paste overwrites (v0 heuristic — index
    // row still gets now-ISO via planAndWrite's rowFor fallback).
    messages: splitSpeakers(text)
  }
  try {
    return await planAndWrite(doc, 'pasted', ctx, undefined, !defaulted)
  } catch (e) {
    return { state: 'failed', reason: e instanceof Error ? e.message.slice(0, 120) : 'paste import error' }
  }
}

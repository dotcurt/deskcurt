import { memo } from 'react'
import type { JSX } from 'react'
import type { ViewerConversation, ViewerMessage } from '../../../shared/types'

type LiteBlock =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'msg'; key: string; message: ViewerMessage }
  | { kind: 'toolrun'; key: string; count: number }

/** Local calendar-day key (YYYY-MM-DD) for grouping messages under headers. */
function dayKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** "March 14" style label for the collapsed timestamp header. */
function dayLabel(date: Date): string {
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
}

/**
 * Date a message groups under. Timestamp-less messages fall back to the
 * conversation-level day (createdAt) so they still get exactly one header.
 */
function dateFor(message: ViewerMessage, fallbackIso: string): Date {
  return message.timestamp !== undefined
    ? new Date(message.timestamp * 1000)
    : new Date(fallbackIso)
}

function bubbleClass(role: string): string {
  if (role === 'user') return 'lite-msg-user'
  if (role === 'assistant') return 'lite-msg-assistant'
  return 'lite-msg-system'
}

/**
 * Group a message list into lite blocks: one day header per local calendar
 * day, chat bubbles for user/assistant/system, and each run of consecutive
 * tool messages collapsed to a single "· N tool calls hidden" line.
 * Empty-content messages are skipped entirely (they never form a tool run).
 */
export function groupLiteBlocks(conversation: ViewerConversation): LiteBlock[] {
  const blocks: LiteBlock[] = []
  const msgs = conversation.messages.filter(m => (m.content ?? '').trim() !== '')
  let lastDay: string | null = null
  let i = 0
  while (i < msgs.length) {
    const date = dateFor(msgs[i], conversation.createdAt)
    const day = dayKey(date)
    if (day !== lastDay) {
      blocks.push({ kind: 'day', key: `day-${day}-${i}`, label: dayLabel(date) })
      lastDay = day
    }
    if (msgs[i].role === 'tool') {
      let count = 0
      while (i < msgs.length && msgs[i].role === 'tool') {
        count += 1
        i += 1
      }
      blocks.push({ kind: 'toolrun', key: `run-${i}`, count })
    } else {
      blocks.push({ kind: 'msg', key: `msg-${i}`, message: msgs[i] })
      i += 1
    }
  }
  return blocks
}

interface LiteBodyProps {
  conversation: ViewerConversation
}

/**
 * Curt lite reader: chat bubbles (user right, assistant deep-green left),
 * day headers between messages, tool runs collapsed to one muted line.
 * memo'd: 5k-message conversations must not re-render on pane chrome changes.
 */
export const LiteBody = memo(function LiteBody({ conversation }: LiteBodyProps): JSX.Element {
  return (
    <div className="lite-body" data-testid="lite-body">
      {groupLiteBlocks(conversation).map(b => {
        if (b.kind === 'day') {
          return (
            <div key={b.key} className="lite-day" data-testid="lite-day">
              {b.label}
            </div>
          )
        }
        if (b.kind === 'toolrun') {
          return (
            <div key={b.key} className="lite-toolrun" data-testid="lite-toolrun">
              {`· ${b.count} tool call${b.count === 1 ? '' : 's'} hidden`}
            </div>
          )
        }
        return (
          <div key={b.key} className={`lite-msg ${bubbleClass(b.message.role)}`} data-testid="lite-msg">
            <div className="lite-msg-content" data-testid="lite-msg-content">
              {b.message.content}
            </div>
          </div>
        )
      })}
    </div>
  )
})

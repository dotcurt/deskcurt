import { memo } from 'react'
import type { JSX } from 'react'
import type { ViewerConversation, ViewerMessage } from '../../../shared/types'

/** `[NNN]` line index, 001-based. */
function formatIndex(i: number): string {
  return `[${String(i + 1).padStart(3, '0')}]`
}

/** HH:MM from epoch seconds; undefined timestamp → null (omitted in the head). */
function formatTime(seconds: number | undefined): string | null {
  if (seconds === undefined) return null
  const d = new Date(seconds * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function roleClass(role: string): string {
  if (role === 'user') return 'normal-role-user'
  if (role === 'assistant') return 'normal-role-assistant'
  return 'normal-role-system'
}

interface NormalBodyProps {
  conversation: ViewerConversation
}

/**
 * Curt normal reader: monochrome transcript, one indexed head line per message.
 * memo'd: 5k-message conversations must not re-render on pane chrome changes.
 */
export const NormalBody = memo(function NormalBody({ conversation }: NormalBodyProps): JSX.Element {
  return (
    <div className="normal-body">
      {conversation.messages.map((m: ViewerMessage, i: number) => {
        const time = formatTime(m.timestamp)
        const isTool = m.role === 'tool'
        return (
          <div key={i} className="normal-msg">
            <div className="normal-msg-head">
              <span>{formatIndex(i)}</span>
              <span className={roleClass(m.role)} data-testid="normal-role">
                {m.role}
              </span>
              {time !== null && (
                <span className="normal-msg-time" data-testid="normal-time">
                  {time}
                </span>
              )}
            </div>
            <div
              className={`normal-msg-content${isTool ? ' normal-msg-content-tool' : ''}`}
              data-testid="normal-content"
            >
              {isTool ? `→ ${m.content}` : m.content}
            </div>
          </div>
        )
      })}
    </div>
  )
})

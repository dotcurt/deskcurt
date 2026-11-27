import type { JSX } from 'react'
import type { ViewerConversation } from '../../../shared/types'

export type PaneBody =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'data'; conversation: ViewerConversation }

interface ReadingPaneProps {
  /** From the selected IndexRow — shown in the header while data loads. */
  title: string
  body: PaneBody
  /** Inline note shown after a copy attempt (Task 19 not implemented yet). */
  copyNote: string | null
  onClose(): void
  onReveal(): void
  onCopy(): void
}

export function ReadingPane(props: ReadingPaneProps): JSX.Element {
  const conv = props.body.kind === 'data' ? props.body.conversation : null
  return (
    <section className="reading-pane" aria-label="Reading pane">
      <div className="reading-head">
        <span className="reading-title">{props.title}</span>
        <button type="button" className="reading-close" aria-label="Close reading pane" onClick={props.onClose}>
          ✕
        </button>
      </div>
      {conv !== null && (
        <div className="reading-meta">
          <span className="reading-source">{conv.source}</span>
          <span className="reading-date">{conv.createdAt.slice(0, 10)}</span>
          <span className="reading-chip">SAVED AS .CURT</span>
        </div>
      )}
      {props.body.kind === 'loading' && <div className="reading-loading">loading…</div>}
      {props.body.kind === 'error' && (
        <div className="reading-error">could not read conversation: {props.body.message}</div>
      )}
      {conv !== null && (
        <>
          <div className="reading-messages">
            {conv.messages.map((m, i) => (
              <div key={i} className={`reading-msg${m.role === 'user' ? ' reading-msg-user' : ''}`}>
                <div className="reading-msg-role">{m.role.toUpperCase()}</div>
                <div className="reading-msg-content">{m.content}</div>
              </div>
            ))}
          </div>
          <div className="reading-foot">
            <button type="button" onClick={props.onReveal}>REVEAL</button>
            <button type="button" onClick={props.onCopy}>COPY</button>
            {props.copyNote !== null && <span className="reading-note">{props.copyNote}</span>}
          </div>
        </>
      )}
    </section>
  )
}

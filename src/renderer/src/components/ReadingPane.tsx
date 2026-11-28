import { useState } from 'react'
import type { JSX } from 'react'
import type { Mode, ViewerConversation } from '../../../shared/types'
import { NormalBody } from './NormalBody'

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
  /** Which reader the pane body renders (Task 15 adds the lite body). */
  readMode: Mode
  onClose(): void
  onReveal(): void
  onCopy(): void
}

export function ReadingPane(props: ReadingPaneProps): JSX.Element {
  const conv = props.body.kind === 'data' ? props.body.conversation : null
  const [full, setFull] = useState(false)
  return (
    <section
      className={`reading-pane${full ? ' reading-pane-full' : ''}`}
      aria-label="Reading pane"
    >
      <div className="reading-head" onDoubleClick={() => setFull(f => !f)}>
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
            {/* Switch point on props.readMode: 'normal' renders the indexed
                transcript. Task 15 adds the lite body at this branch; until
                then every mode reads normal. */}
            <NormalBody conversation={conv} />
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

import { useEffect, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Mode, ViewerConversation } from '../../../shared/types'
import { NormalBody } from './NormalBody'
import { LiteBody } from './LiteBody'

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
  /** Which reader the pane body renders: 'normal' transcript or 'lite' bubbles. */
  readMode: Mode
  onClose(): void
  onReveal(): void
  onCopy(): void
}

export function ReadingPane(props: ReadingPaneProps): JSX.Element {
  const conv = props.body.kind === 'data' ? props.body.conversation : null
  const [full, setFull] = useState(false)

  // Escape exits the full-window overlay (mirrors the double-click toggle).
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFull(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [full])

  const toggleFull = (): void => setFull(f => !f)
  const onHeadKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') toggleFull()
  }

  return (
    <section
      className={`reading-pane${full ? ' reading-pane-full' : ''}`}
      aria-label="Reading pane"
      role={full ? 'dialog' : undefined}
      aria-modal={full ? true : undefined}
    >
      <div
        className="reading-head"
        onDoubleClick={toggleFull}
        tabIndex={0}
        onKeyDown={onHeadKeyDown}
        aria-label="Toggle full-window reading"
      >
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
            {props.readMode === 'lite' ? <LiteBody conversation={conv} /> : <NormalBody conversation={conv} />}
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

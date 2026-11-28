import { useState } from 'react'
import type { JSX } from 'react'

interface PasteDialogProps {
  onSubmit(title: string, text: string): void
  onClose(): void
}

/**
 * Paste door: title (optional) + conversation text, submitted straight to
 * main's import:paste (heuristic speaker split happens main-side). Esc and
 * the ✕ both dismiss without importing. Rendered as an overlay anchored to
 * the app root, not a modal — v0 keeps dialog chrome minimal.
 */
export function PasteDialog(props: PasteDialogProps): JSX.Element {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')

  return (
    <div
      className="paste-dialog"
      role="dialog"
      aria-label="Paste import"
      onKeyDown={e => {
        if (e.key === 'Escape') props.onClose()
      }}
    >
      <div className="paste-head">
        <span>PASTE IMPORT</span>
        <button
          type="button"
          className="paste-close"
          aria-label="Close paste import"
          onClick={props.onClose}
        >
          ✕
        </button>
      </div>
      <input
        type="text"
        className="paste-input"
        aria-label="Title"
        placeholder="conversation title (optional)"
        value={title}
        onChange={e => setTitle(e.target.value)}
        autoFocus
      />
      <textarea
        className="paste-text"
        aria-label="Conversation text"
        placeholder="paste the conversation — You:/assistant: prefixes are recognized, strict alternation otherwise"
        rows={10}
        value={text}
        onChange={e => setText(e.target.value)}
      />
      <button
        type="button"
        className="btn-primary paste-submit"
        onClick={() => props.onSubmit(title, text)}
      >
        IMPORT PASTE
      </button>
    </div>
  )
}

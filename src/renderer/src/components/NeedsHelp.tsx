import type { JSX } from 'react'
import { useState } from 'react'
import type { ImportResult } from '../../../shared/types'

interface NeedsHelpProps {
  items: ImportResult[]
  onClearItem(index: number): void
  onClearAll(): void
}

function reason(r: ImportResult): string {
  return r.reason ?? r.title ?? r.relPath ?? 'unknown error'
}

export function NeedsHelp(props: NeedsHelpProps): JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (props.items.length === 0) return null

  return (
    <section className="needs-help">
      <button
        type="button"
        className="needs-help-head"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <span>NEEDS HELP {open ? '▾' : '▸'}</span>
        <span className="needs-help-badge">{props.items.length}</span>
      </button>
      {open && (
        <>
          <div className="needs-help-items">
            {props.items.map((r, i) => (
              <div key={i} className="needs-help-item">
                <span className="needs-help-item-tag">{r.state.toUpperCase()}</span>
                <span className="needs-help-item-reason">{reason(r)}</span>
                <button
                  type="button"
                  className="needs-help-item-dismiss"
                  aria-label="Dismiss item"
                  onClick={() => props.onClearItem(i)}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="needs-help-clear" onClick={props.onClearAll}>
            CLEAR ALL
          </button>
        </>
      )}
    </section>
  )
}

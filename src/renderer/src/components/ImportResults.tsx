import type { JSX } from 'react'
import type { ImportResult } from '../../../shared/types'

interface ImportResultsProps {
  results: ImportResult[]
  /** Live zip-sweep progress (design screen 2); null when no sweep runs. */
  progress?: { done: number; total: number } | null
  onDismiss(): void
}

function line(r: ImportResult): string {
  if (r.state === 'converted' && r.deduplicated) return `updated existing — ${r.relPath ?? r.title ?? ''}`
  return r.relPath ?? r.title ?? r.reason ?? 'unknown'
}

export function ImportResults(props: ImportResultsProps): JSX.Element {
  return (
    <div className="import-banner" role="status">
      <div className="import-banner-head">
        <span>IMPORT</span>
        <button
          type="button"
          className="import-banner-dismiss"
          aria-label="Dismiss import results"
          onClick={props.onDismiss}
        >
          ✕
        </button>
      </div>
      {props.progress != null && (
        <div className="import-progress">importing zip… {props.progress.done}/{props.progress.total}</div>
      )}
      {props.results.map((r, i) => (
        <div key={i} className={`import-item ${r.state}`}>
          <span className="mark">{r.state === 'converted' ? '✓' : '✕'}</span>
          <span className="body">{line(r)}</span>
        </div>
      ))}
    </div>
  )
}

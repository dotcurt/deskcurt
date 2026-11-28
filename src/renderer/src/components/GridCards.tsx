import type { JSX } from 'react'
import type { IndexRow } from '../../../shared/types'

interface GridCardsProps {
  rows: IndexRow[]
  selectedId: number | null
  onSelect(id: number): void
  onToggleStar(id: number, starred: boolean): void
}

function shortDate(iso: string): string {
  return iso.slice(0, 10)
}

export function GridCards(props: GridCardsProps): JSX.Element {
  return (
    <div className="grid">
      {props.rows.map(row => (
        <button
          key={row.id}
          type="button"
          className={`card${props.selectedId === row.id ? ' selected' : ''}`}
          onClick={() => props.onSelect(row.id)}
        >
          <span className="card-title">{row.title}</span>
          <span className="card-preview">{row.preview}</span>
          <span className="card-meta">
            <span className="card-source">{row.source}</span>
            {/* span, not button: the card itself is a <button> and nesting
                interactive elements inside it is invalid HTML */}
            <span
              role="button"
              tabIndex={-1}
              className={`card-star${row.starred ? ' starred' : ''}`}
              aria-label={row.starred ? `Unstar ${row.title}` : `Star ${row.title}`}
              onClick={e => {
                e.stopPropagation()
                props.onToggleStar(row.id, !row.starred)
              }}
            >
              {row.starred ? '★' : '☆'}
            </span>
            <span className="card-date">{shortDate(row.createdAt)}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

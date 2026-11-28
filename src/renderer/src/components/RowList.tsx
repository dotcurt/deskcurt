import type { JSX } from 'react'
import type { IndexRow } from '../../../shared/types'

export type SortKey = 'title' | 'source' | 'createdAt' | 'msgCount'
export type SortDir = 'asc' | 'desc'

interface RowListProps {
  rows: IndexRow[]
  sortKey: SortKey
  sortDir: SortDir
  onSort(key: SortKey): void
  selectedId: number | null
  onSelect(id: number): void
  onToggleStar(id: number, starred: boolean): void
}

const COLUMNS: Array<{ key: SortKey; label: string }> = [
  { key: 'title', label: 'TITLE' },
  { key: 'source', label: 'SOURCE' },
  { key: 'createdAt', label: 'DATE' },
  { key: 'msgCount', label: 'MSGS' }
]

export function RowList(props: RowListProps): JSX.Element {
  return (
    <div className="rows">
      <div className="row-head">
        {COLUMNS.map(col => (
          <button
            key={col.key}
            type="button"
            className={props.sortKey === col.key ? 'active' : ''}
            onClick={() => props.onSort(col.key)}
          >
            {col.label}
            {props.sortKey === col.key ? (props.sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
          </button>
        ))}
      </div>
      {props.rows.map(row => (
        <div
          key={row.id}
          role="button"
          tabIndex={0}
          className={`row${props.selectedId === row.id ? ' selected' : ''}`}
          onClick={() => props.onSelect(row.id)}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') props.onSelect(row.id)
          }}
        >
          <button
            type="button"
            className={`row-star${row.starred ? ' starred' : ''}`}
            aria-label={row.starred ? `Unstar ${row.title}` : `Star ${row.title}`}
            onClick={e => {
              e.stopPropagation()
              props.onToggleStar(row.id, !row.starred)
            }}
            // keep Enter/Space on the star from also selecting the row
            onKeyDown={e => e.stopPropagation()}
          >
            {row.starred ? '★' : '☆'}
          </button>
          <span className="row-title">{row.title}</span>
          <span className="row-source">{row.source}</span>
          <span className="row-date">{row.createdAt.slice(0, 10)}</span>
          <span className="row-count">{row.msgCount}</span>
        </div>
      ))}
    </div>
  )
}

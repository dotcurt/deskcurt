import type { JSX } from 'react'
import type { IndexRow } from '../../../shared/types'
import { GridCards } from './GridCards'
import { RowList } from './RowList'
import type { SortDir, SortKey } from './RowList'
import type { ViewMode } from './Toolbar'

interface LibraryProps {
  rows: IndexRow[]
  loading: boolean
  // true when the result set is narrowed by search/filters: an empty list is
  // "no match", not the empty-library pitch.
  searchActive: boolean
  viewMode: ViewMode
  sortKey: SortKey
  sortDir: SortDir
  onSort(key: SortKey): void
  selectedId: number | null
  onSelect(id: number): void
  onToggleStar(id: number, starred: boolean): void
  onImport(): void
}

const EMPTY_TITLE = 'Your AI history, as files.'
const EMPTY_SUB =
  'Drop ChatGPT, Claude, or Curtis exports — every conversation becomes a .curt file you own. No account. Offline forever.'

export function Library(props: LibraryProps): JSX.Element {
  if (props.loading) return <div className="library" />

  if (props.rows.length === 0) {
    if (props.searchActive) {
      return (
        <div className="library">
          <p className="no-match">no conversations match</p>
        </div>
      )
    }
    return (
      <div className="library">
        <div className="empty">
          <button type="button" className="empty-box" onClick={props.onImport}>
            <h1 className="empty-title">{EMPTY_TITLE}</h1>
            <p className="empty-sub">{EMPTY_SUB}</p>
            <p className="empty-hint">DROP FILES ANYWHERE — OR CLICK TO BROWSE</p>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="library">
      {props.viewMode === 'grid' ? (
        <GridCards
          rows={props.rows}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
          onToggleStar={props.onToggleStar}
        />
      ) : (
        <RowList
          rows={props.rows}
          sortKey={props.sortKey}
          sortDir={props.sortDir}
          onSort={props.onSort}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
          onToggleStar={props.onToggleStar}
        />
      )}
    </div>
  )
}

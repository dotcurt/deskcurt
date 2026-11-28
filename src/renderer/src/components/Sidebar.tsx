import type { JSX } from 'react'
import type { Source } from '../../../shared/types'

export type SourceFilter = Source | 'all'

interface SidebarProps {
  sourceCounts: Array<[Source, number]>
  total: number
  starredCount: number
  sourceFilter: SourceFilter
  starredOnly: boolean
  onSelectSource(source: Source): void
  onSelectAll(): void
  onSelectStarred(): void
  onOpenSettings(): void
}

function Item(props: {
  active: boolean
  label: string
  count: number
  onSelect(): void
}): JSX.Element {
  return (
    <button
      type="button"
      className={`sidebar-item${props.active ? ' active' : ''}`}
      onClick={props.onSelect}
    >
      <span className="sidebar-item-name">{props.label}</span>
      <span className="sidebar-count">{props.count}</span>
    </button>
  )
}

export function Sidebar(props: SidebarProps): JSX.Element {
  return (
    <nav className="sidebar" aria-label="Sources and views">
      <div className="sidebar-group">
        <p className="sidebar-label">VIEWS</p>
        <Item
          active={!props.starredOnly}
          label="All"
          count={props.total}
          onSelect={props.onSelectAll}
        />
        <Item
          active={props.starredOnly}
          label="Starred"
          count={props.starredCount}
          onSelect={props.onSelectStarred}
        />
      </div>
      <div className="sidebar-group">
        <p className="sidebar-label">SOURCES</p>
        {props.sourceCounts.map(([source, count]) => (
          <Item
            key={source}
            active={props.sourceFilter === source}
            label={source}
            count={count}
            onSelect={() => props.onSelectSource(source)}
          />
        ))}
      </div>
      <button
        type="button"
        className="sidebar-gear"
        aria-label="Open settings"
        onClick={props.onOpenSettings}
      >
        ⚙ SETTINGS
      </button>
    </nav>
  )
}

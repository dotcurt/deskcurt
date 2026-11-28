import type { JSX } from 'react'
import type { Mode } from '../../../shared/types'

export type ViewMode = 'grid' | 'list'

interface ToolbarProps {
  query: string
  onQueryChange(query: string): void
  viewMode: ViewMode
  onViewModeChange(mode: ViewMode): void
  readMode: Mode
  onReadModeChange(mode: Mode): void
  onImport(): void
  /** Read-only library (writable:false) — IMPORT and PASTE disabled. */
  importDisabled?: boolean
  onPaste(): void
}

export function Seg(props: {
  ariaLabel: string
  options: Array<{ value: string; label: string }>
  value: string
  onChange(value: string): void
}): JSX.Element {
  return (
    <div className="seg" role="group" aria-label={props.ariaLabel}>
      {props.options.map(o => (
        <button
          key={o.value}
          type="button"
          className={props.value === o.value ? 'active' : ''}
          aria-pressed={props.value === o.value}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toolbar(props: ToolbarProps): JSX.Element {
  return (
    <div className="toolbar">
      <input
        type="text"
        className="toolbar-input"
        placeholder="Search"
        aria-label="Search"
        value={props.query}
        onChange={e => props.onQueryChange(e.target.value)}
      />
      <div className="toolbar-spacer" />
      <Seg
        ariaLabel="View mode"
        options={[
          { value: 'grid', label: 'GRID' },
          { value: 'list', label: 'LIST' }
        ]}
        value={props.viewMode}
        onChange={v => props.onViewModeChange(v as ViewMode)}
      />
      <Seg
        ariaLabel="Read mode"
        options={[
          { value: 'normal', label: 'NORMAL' },
          { value: 'lite', label: 'LITE' }
        ]}
        value={props.readMode}
        onChange={v => props.onReadModeChange(v as Mode)}
      />
      <button
        type="button"
        className="btn-primary"
        disabled={props.importDisabled === true}
        title={props.importDisabled === true ? 'library is read-only — imports disabled' : undefined}
        onClick={props.onPaste}
      >
        PASTE
      </button>
      <button
        type="button"
        className="btn-primary"
        disabled={props.importDisabled === true}
        title={props.importDisabled === true ? 'library is read-only — imports disabled' : undefined}
        onClick={props.onImport}
      >
        IMPORT
      </button>
    </div>
  )
}

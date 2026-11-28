import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { ImportResult, IndexRow, Mode, Source } from '../../shared/types'
import { Sidebar } from './components/Sidebar'
import type { SourceFilter } from './components/Sidebar'
import { Toolbar } from './components/Toolbar'
import type { ViewMode } from './components/Toolbar'
import { Library } from './components/Library'
import { ReadingPane } from './components/ReadingPane'
import type { PaneBody } from './components/ReadingPane'
import { ImportResults } from './components/ImportResults'
import { NeedsHelp } from './components/NeedsHelp'
import type { SortDir, SortKey } from './components/RowList'

const CONVERTED_AUTO_DISMISS_MS = 4000

export default function App(): JSX.Element {
  const [rows, setRows] = useState<IndexRow[]>([])
  const [results, setResults] = useState<ImportResult[] | null>(null)
  const [needsHelp, setNeedsHelp] = useState<ImportResult[]>([])
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  const [readMode, setReadMode] = useState<Mode>('normal')
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [starredOnly, setStarredOnly] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('createdAt')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [paneBody, setPaneBody] = useState<PaneBody>({ kind: 'loading' })
  const [copyNote, setCopyNote] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dismissTimer = useRef<number | undefined>(undefined)
  const resultsRef = useRef<ImportResult[] | null>(null)
  resultsRef.current = results

  const refreshRows = useCallback(async (): Promise<void> => {
    setRows(await window.deskcurt.listRows())
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [settings, allRows] = await Promise.all([
          window.deskcurt.getSettings(),
          window.deskcurt.listRows()
        ])
        if (cancelled) return
        setReadMode(settings.defaultMode)
        setRows(allRows)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      window.clearTimeout(dismissTimer.current)
    }
  }, [])

  const runImport = useCallback(
    async (paths: string[]): Promise<void> => {
      if (paths.length === 0) return
      let batch: ImportResult[]
      try {
        batch = await window.deskcurt.importPaths(paths)
      } catch (e) {
        // import:paths can reject (assertCtx throw, IPC error). Surface it
        // through the same banner/needs-help machinery as per-file failures.
        batch = [
          {
            state: 'failed',
            reason: e instanceof Error ? e.message.slice(0, 120) : 'import failed'
          }
        ]
      }
      // Accumulate: merge into the still-visible banner instead of replacing
      // it, so drop B arriving before drop A is dismissed cannot erase A's
      // failures. Stale converted lines from earlier batches are dropped —
      // only the newest batch's conversions are shown.
      setResults(cur => {
        const prev = (cur ?? []).filter(r => r.state !== 'converted')
        const next = [...prev, ...batch]
        return next.length > 0 ? next : null
      })
      await refreshRows()
      window.clearTimeout(dismissTimer.current)
      dismissTimer.current = window.setTimeout(() => {
        // Converted entries auto-dismiss after ~4s; failures stay until the
        // user dismisses the banner into the Needs help tray.
        setResults(cur => {
          if (!cur) return null
          const remaining = cur.filter(r => r.state !== 'converted')
          return remaining.length > 0 ? remaining : null
        })
      }, CONVERTED_AUTO_DISMISS_MS)
    },
    [refreshRows]
  )

  const importFiles = useCallback(
    (files: FileList | null): void => {
      const list = Array.from(files ?? [])
      if (list.length === 0) return
      const paths = list.map(f => window.deskcurt.pathForFile(f))
      void runImport(paths).catch(() => {}) // runImport already turns rejections into failed results
    },
    [runImport]
  )

  const dismissResults = useCallback((): void => {
    window.clearTimeout(dismissTimer.current)
    const problems = (resultsRef.current ?? []).filter(r => r.state !== 'converted')
    if (problems.length > 0) setNeedsHelp(prev => [...prev, ...problems])
    setResults(null)
  }, [])

  const visibleRows = useMemo(() => {
    const filtered = rows.filter(
      r =>
        (sourceFilter === 'all' || r.source === sourceFilter) &&
        (!starredOnly || r.starred)
    )
    const dir = sortDir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv))
      return cmp * dir
    })
  }, [rows, sourceFilter, starredOnly, sortKey, sortDir])

  const sourceCounts = useMemo(() => {
    const counts = new Map<Source, number>()
    for (const r of rows) counts.set(r.source, (counts.get(r.source) ?? 0) + 1)
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])
  }, [rows])

  const starredCount = useMemo(() => rows.filter(r => r.starred).length, [rows])

  const selectedRow = useMemo(() => rows.find(r => r.id === selectedId) ?? null, [rows, selectedId])
  const selectedRelPath = selectedRow?.relPath ?? null

  // Reading pane load. Keyed on relPath (stable across row refreshes, so a
  // re-index does not refetch an open conversation); the cancelled flag makes
  // a fast row-swap drop the stale response instead of clobbering the pane.
  useEffect(() => {
    if (selectedRelPath === null) return
    let cancelled = false
    setPaneBody({ kind: 'loading' })
    setCopyNote(null)
    window.deskcurt
      .readConversation(selectedRelPath)
      .then(conv => {
        if (!cancelled) setPaneBody({ kind: 'data', conversation: conv })
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setPaneBody({
          kind: 'error',
          message: e instanceof Error ? e.message.slice(0, 120) : 'read failed'
        })
      })
    return () => {
      cancelled = true
    }
  }, [selectedRelPath])

  const closePane = useCallback((): void => setSelectedId(null), [])

  const revealSelected = useCallback((): void => {
    if (selectedRelPath !== null) void window.deskcurt.revealInExplorer(selectedRelPath)
  }, [selectedRelPath])

  const copySelected = useCallback((): void => {
    if (selectedRelPath === null) return
    // Task 19 implements the real copy; until then surface the rejection as
    // an inline note instead of swallowing it.
    window.deskcurt.copyFileToClipboard(selectedRelPath).catch((e: unknown) => {
      setCopyNote(
        e instanceof Error
          ? `${e.message.slice(0, 80)} — copy arrives later`
          : 'copy arrives later'
      )
    })
  }, [selectedRelPath])

  const handleSort = useCallback(
    (key: SortKey): void => {
      // Next key+dir computed from current state outside any updater —
      // state updaters must stay pure (React may double-invoke them).
      if (key === sortKey) {
        setSortDir(sortDir === 'asc' ? 'desc' : 'asc')
      } else {
        setSortKey(key)
        setSortDir(key === 'title' ? 'asc' : 'desc')
      }
    },
    [sortKey, sortDir]
  )

  return (
    <div
      className="app"
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault()
        importFiles(e.dataTransfer.files)
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={e => {
          importFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <aside className="app-side">
        <Sidebar
          sourceCounts={sourceCounts}
          total={rows.length}
          starredCount={starredCount}
          sourceFilter={sourceFilter}
          starredOnly={starredOnly}
          onSelectSource={s => {
            setSourceFilter(s)
            setStarredOnly(false)
          }}
          onSelectAll={() => {
            setSourceFilter('all')
            setStarredOnly(false)
          }}
          onSelectStarred={() => setStarredOnly(true)}
        />
        <NeedsHelp
          items={needsHelp}
          onClearItem={i => setNeedsHelp(prev => prev.filter((_, idx) => idx !== i))}
          onClearAll={() => setNeedsHelp([])}
        />
      </aside>
      <main className="app-main">
        <Toolbar
          query={query}
          onQueryChange={setQuery}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          readMode={readMode}
          onReadModeChange={setReadMode}
          onImport={() => fileInputRef.current?.click()}
        />
        <div className="main-body">
          <Library
            rows={visibleRows}
            loading={loading}
            viewMode={viewMode}
            sortKey={sortKey}
            sortDir={sortDir}
            onSort={handleSort}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onImport={() => fileInputRef.current?.click()}
          />
          {selectedRelPath !== null && selectedRow !== null && (
            <ReadingPane
              title={selectedRow.title}
              body={paneBody}
              copyNote={copyNote}
              readMode={readMode}
              onClose={closePane}
              onReveal={revealSelected}
              onCopy={copySelected}
            />
          )}
        </div>
      </main>
      {results !== null && results.length > 0 && (
        <ImportResults results={results} onDismiss={dismissResults} />
      )}
    </div>
  )
}

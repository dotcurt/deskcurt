import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { ImportResult, IndexRow, Mode, SearchFilters, Source } from '../../shared/types'
import { Sidebar } from './components/Sidebar'
import type { SourceFilter } from './components/Sidebar'
import { Toolbar } from './components/Toolbar'
import type { ViewMode } from './components/Toolbar'
import { Library } from './components/Library'
import { ReadingPane } from './components/ReadingPane'
import type { PaneBody } from './components/ReadingPane'
import { ImportResults } from './components/ImportResults'
import { PasteDialog } from './components/PasteDialog'
import { NeedsHelp } from './components/NeedsHelp'
import { Settings } from './components/Settings'
import type { SortDir, SortKey } from './components/RowList'

const CONVERTED_AUTO_DISMISS_MS = 4000
const SEARCH_DEBOUNCE_MS = 200

export default function App(): JSX.Element {
  // rows = what server-side search currently matches (the grid/list source).
  // allRows = the last unfiltered fetch — sidebar counts must not shrink when
  // a search or filter narrows results.
  const [rows, setRows] = useState<IndexRow[]>([])
  const [allRows, setAllRows] = useState<IndexRow[]>([])
  const [results, setResults] = useState<ImportResult[] | null>(null)
  const [needsHelp, setNeedsHelp] = useState<ImportResult[]>([])
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  const [readMode, setReadMode] = useState<Mode>('normal')
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [starredOnly, setStarredOnly] = useState(false)
  const [sortKey, setSortKey] = useState<SortKey>('createdAt')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [paneBody, setPaneBody] = useState<PaneBody>({ kind: 'loading' })
  const [copyNote, setCopyNote] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  // Settings screen surface (replaces the library view while open).
  const [screen, setScreen] = useState<'library' | 'settings'>('library')
  const [library, setLibrary] = useState('')
  // Degraded read-only mode: settings:get writable=false disables imports.
  // Strict ===false so a missing field (older main) degrades to writable.
  const [readOnly, setReadOnly] = useState(false)
  // Live zip-sweep progress (import:zip onProgress); null = no sweep running.
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null)
  // Paste dialog overlay (toolbar PASTE button).
  const [pasteOpen, setPasteOpen] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dismissTimer = useRef<number | undefined>(undefined)
  const debounceTimer = useRef<number | undefined>(undefined)
  const resultsRef = useRef<ImportResult[] | null>(null)
  resultsRef.current = results

  // Full-list fetch for sidebar counts; the nonce tells the search effect to
  // re-run with the current filters (e.g. after an import).
  const refreshRows = useCallback(async (): Promise<void> => {
    setAllRows(await window.deskcurt.listRows())
    setRefreshNonce(n => n + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const settings = await window.deskcurt.getSettings()
        if (cancelled) return
        setReadMode(settings.defaultMode)
        setLibrary(settings.library)
        setReadOnly(settings.writable === false)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
      window.clearTimeout(dismissTimer.current)
      window.clearTimeout(debounceTimer.current)
    }
  }, [])

  // Server-side search (SQLite FTS5). Query, source filter and starred filter
  // compose in one call; an unfiltered run doubles as the full-list fetch that
  // feeds the sidebar counts. Debounced query edits land here via
  // debouncedQuery; the cancelled flag drops stale responses.
  useEffect(() => {
    let cancelled = false
    const filters: SearchFilters = {
      q: debouncedQuery || undefined,
      source: sourceFilter === 'all' ? undefined : sourceFilter,
      starred: starredOnly || undefined
    }
    void (async () => {
      const res = await window.deskcurt.search(filters)
      if (cancelled) return
      setRows(res)
      if (!filters.q && !filters.source && !filters.starred) setAllRows(res)
    })()
    return () => {
      cancelled = true
    }
  }, [debouncedQuery, sourceFilter, starredOnly, refreshNonce])

  // Deep-link imports (double-clicked .curt, curtis:// activation) land in
  // main, not in runImport. Main pushes library:changed with the FULL
  // results: failures route into the same banner machinery as runImport
  // (a vanished file must not read as "nothing happened"), a converted
  // entry triggers re-selection after the row refresh.
  useEffect(() => {
    const off = window.deskcurt.onLibraryChanged(batch => {
      void (async () => {
        await refreshRows()
        const failures = batch.filter(r => r.state !== 'converted')
        if (failures.length > 0) {
          setResults(cur => {
            const prev = (cur ?? []).filter(r => r.state !== 'converted')
            const next = [...prev, ...failures]
            return next.length > 0 ? next : null
          })
        }
        const converted = batch.find(r => r.state === 'converted' && r.relPath != null)
        if (!converted?.relPath) return
        const rows = await window.deskcurt.listRows()
        const row = rows.find(r => r.relPath === converted.relPath)
        if (row) setSelectedId(row.id)
      })()
    })
    return off
  }, [refreshRows])

  // Background changes (a watched file landed, REBUILD INDEX ran) also land
  // in main. The view only refetches: filters stay, and so does the selection
  // while that conversation is still in the result set.
  useEffect(() => window.deskcurt.onLibraryMutated(() => { void refreshRows() }), [refreshRows])

  // Declared after both subscription effects on purpose: main holds a
  // cold-start deep-link import until this arrives, so that import's
  // library:changed broadcast lands on a renderer that is already listening.
  useEffect(() => { window.deskcurt.appReady() }, [])

  /**
   * Shared tail of every import door (paths, zip, paste): merge the batch
   * into the still-visible banner instead of replacing it, so drop B
   * arriving before drop A is dismissed cannot erase A's failures. Stale
   * converted lines from earlier batches are dropped — only the newest
   * batch's conversions are shown.
   */
  const mergeBatch = useCallback(
    async (batch: ImportResult[]): Promise<void> => {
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

  const runImport = useCallback(
    async (paths: string[]): Promise<void> => {
      if (paths.length === 0) return
      const batch: ImportResult[] = []
      // .zip paths route to the bulk sweep door (worker conversion + live
      // progress); everything else stays on the per-file path. The split is
      // per-path so a mixed drop uses both doors in one banner.
      const zips = paths.filter(p => p.toLowerCase().endsWith('.zip'))
      const rest = paths.filter(p => !p.toLowerCase().endsWith('.zip'))
      for (const zipPath of zips) {
        setZipProgress({ done: 0, total: 0 })
        try {
          batch.push(
            ...(await window.deskcurt.importZip(zipPath, (done, total) => setZipProgress({ done, total })))
          )
        } catch (e) {
          batch.push({
            state: 'failed',
            reason: e instanceof Error ? e.message.slice(0, 120) : 'zip import failed'
          })
        } finally {
          setZipProgress(null)
        }
      }
      if (rest.length > 0) {
        try {
          batch.push(...(await window.deskcurt.importPaths(rest)))
        } catch (e) {
          // import:paths can reject (assertCtx throw, IPC error). Surface it
          // through the same banner/needs-help machinery as per-file failures.
          batch.push({
            state: 'failed',
            reason: e instanceof Error ? e.message.slice(0, 120) : 'import failed'
          })
        }
      }
      await mergeBatch(batch)
    },
    [mergeBatch]
  )

  const runPaste = useCallback(
    async (title: string, text: string): Promise<void> => {
      setPasteOpen(false)
      let batch: ImportResult[]
      try {
        batch = [await window.deskcurt.importPaste(title, text)]
      } catch (e) {
        batch = [
          { state: 'failed', reason: e instanceof Error ? e.message.slice(0, 120) : 'paste import failed' }
        ]
      }
      await mergeBatch(batch)
    },
    [mergeBatch]
  )

  const importFiles = useCallback(
    (files: FileList | null): void => {
      // Read-only library: the drop door and the file-input door both close.
      if (readOnly) return
      const list = Array.from(files ?? [])
      if (list.length === 0) return
      const paths = list.map(f => window.deskcurt.pathForFile(f))
      void runImport(paths).catch(() => {}) // runImport already turns rejections into failed results
    },
    [runImport, readOnly]
  )

  /**
   * Library switch (Settings screen): chooseLibrary returns null on cancel.
   * A picked library invalidates everything view-state — search filters too
   * (a stale query/source would re-run against the new library and read as a
   * misleading no-match), so query + filters reset while view prefs
   * (sortKey/sortDir/viewMode) survive. Full refresh via getSettings +
   * search({}); selection/needs-help/banner from the old library are dropped.
   */
  const changeLibrary = useCallback(async (): Promise<boolean> => {
    const next = await window.deskcurt.chooseLibrary()
    if (next === null) return false
    const settings = await window.deskcurt.getSettings()
    setLibrary(settings.library)
    setReadOnly(settings.writable === false)
    setReadMode(settings.defaultMode)
    setQuery('')
    setDebouncedQuery('')
    setSourceFilter('all')
    setStarredOnly(false)
    setSelectedId(null)
    setNeedsHelp([])
    setResults(null)
    await refreshRows()
    return true
  }, [refreshRows])

  const dismissResults = useCallback((): void => {
    window.clearTimeout(dismissTimer.current)
    const problems = (resultsRef.current ?? []).filter(r => r.state !== 'converted')
    if (problems.length > 0) setNeedsHelp(prev => [...prev, ...problems])
    setResults(null)
  }, [])

  // Debounce keystrokes into debouncedQuery; re-typing and unmount cancel the
  // pending timer.
  const handleQueryChange = useCallback((q: string): void => {
    setQuery(q)
    window.clearTimeout(debounceTimer.current)
    debounceTimer.current = window.setTimeout(() => setDebouncedQuery(q), SEARCH_DEBOUNCE_MS)
  }, [])

  // Optimistic star flip in both row sets; revert only on error. No refetch —
  // the server persists and the sidebar counts update locally in lockstep.
  // The Starred filter is the one case a flip outlives its own match: an
  // un-starred row leaves the filtered set at once (allRows keeps it, flipped,
  // for the counts) and a failed save puts it back.
  const toggleStar = useCallback(
    (id: number, next: boolean): void => {
      const flip = (list: IndexRow[]): IndexRow[] =>
        list.map(r => (r.id === id ? { ...r, starred: next } : r))
      const revert = (list: IndexRow[]): IndexRow[] =>
        list.map(r => (r.id === id ? { ...r, starred: !next } : r))
      const row = rows.find(r => r.id === id)
      const leaves = starredOnly && !next && row !== undefined
      setRows(leaves ? (list: IndexRow[]): IndexRow[] => list.filter(r => r.id !== id) : flip)
      setAllRows(flip)
      window.deskcurt.setStarred(id, next).catch(() => {
        if (leaves && row !== undefined) setRows(list => [...list, row])
        else setRows(revert)
        setAllRows(revert)
      })
    },
    [rows, starredOnly]
  )

  const visibleRows = useMemo(() => {
    // Filtering already happened server-side; sorting stays client-side so the
    // sort/view toggles keep working over whatever rows are loaded.
    const dir = sortDir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv))
      return cmp * dir
    })
  }, [rows, sortKey, sortDir])

  const sourceCounts = useMemo(() => {
    const counts = new Map<Source, number>()
    for (const r of allRows) counts.set(r.source, (counts.get(r.source) ?? 0) + 1)
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])
  }, [allRows])

  const starredCount = useMemo(() => allRows.filter(r => r.starred).length, [allRows])

  // True when the current result set is narrowed by search/filters — an empty
  // list then means "no match", not "empty library".
  const searchActive =
    debouncedQuery !== '' || sourceFilter !== 'all' || starredOnly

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
    // Success confirms in the pane; failure shows the honest reason (e.g.
    // "works on Windows only in v0" on mac/linux builds).
    window.deskcurt.copyFileToClipboard(selectedRelPath).then(
      () => setCopyNote('copied — paste into any folder to save it'),
      (e: unknown) => setCopyNote(e instanceof Error ? e.message.slice(0, 120) : 'copy failed')
    )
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
        accept=".curt,.json,.jsonl,.txt,.zip"
        onChange={e => {
          importFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <aside className="app-side">
        <Sidebar
          sourceCounts={sourceCounts}
          total={allRows.length}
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
          onOpenSettings={() => setScreen('settings')}
        />

        <NeedsHelp
          items={needsHelp}
          onClearItem={i => setNeedsHelp(prev => prev.filter((_, idx) => idx !== i))}
          onClearAll={() => setNeedsHelp([])}
        />
      </aside>
      {screen === 'settings' ? (
        <Settings
          library={library}
          readMode={readMode}
          onSetMode={setReadMode}
          onClose={() => setScreen('library')}
          onChangeLibrary={changeLibrary}
        />
      ) : (
        <main className="app-main">
          {readOnly && (
            <div className="readonly-banner" role="status">
              library is read-only — imports disabled
            </div>
          )}
          <Toolbar
            query={query}
            onQueryChange={handleQueryChange}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            readMode={readMode}
            onReadModeChange={setReadMode}
            onImport={() => fileInputRef.current?.click()}
            onPaste={() => setPasteOpen(true)}
            importDisabled={readOnly}
          />
          <div className="main-body">
            <Library
              rows={visibleRows}
              loading={loading}
              searchActive={searchActive}
              viewMode={viewMode}
              sortKey={sortKey}
              sortDir={sortDir}
              onSort={handleSort}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onToggleStar={toggleStar}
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
      )}
      {results !== null && results.length > 0 && (
        <ImportResults results={results} onDismiss={dismissResults} />
      )}
      {zipProgress !== null && (
        <ImportResults results={[]} progress={zipProgress} onDismiss={dismissResults} />
      )}
      {pasteOpen && (
        <PasteDialog
          onSubmit={(title, text) => void runPaste(title, text)}
          onClose={() => setPasteOpen(false)}
        />
      )}
    </div>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { Mode, WatchFolder } from '../../../shared/types'
import { Seg } from './Toolbar'

/**
 * Self-contained settings screen (replaces the library view, not a modal —
 * simplest v0). Owns its watch-list state; library path and read mode are
 * App-owned and flow in as props. Kept out of App per the Task 16 review:
 * App gains no new state cluster for this screen.
 */
interface SettingsProps {
  library: string
  readMode: Mode
  onSetMode(mode: Mode): void
  onClose(): void
  /** Resolves true when a new library was actually picked (not cancelled); rejects when the folder could not be opened. */
  onChangeLibrary(): Promise<boolean>
}

const NOTE_DISMISS_MS = 4000

export function Settings(props: SettingsProps): JSX.Element {
  const [watched, setWatched] = useState<WatchFolder[]>([])
  const [watchPath, setWatchPath] = useState('')
  const [watchError, setWatchError] = useState<string | null>(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [rebuildNote, setRebuildNote] = useState<string | null>(null)
  const [switchNote, setSwitchNote] = useState(false)
  const [libraryError, setLibraryError] = useState<string | null>(null)

  const refreshWatched = useCallback(async (): Promise<void> => {
    setWatched(await window.deskcurt.watchList())
  }, [])

  useEffect(() => {
    void refreshWatched().catch(() => {})
  }, [refreshWatched])

  // 'library switched' note: the CHANGE button lives here but the swap +
  // full refresh happen in App — the library prop changing after mount is
  // the one honest signal that a pick succeeded.
  const firstLibrary = useRef(true)
  useEffect(() => {
    if (firstLibrary.current) {
      firstLibrary.current = false
      return
    }
    setSwitchNote(true)
    const t = window.setTimeout(() => setSwitchNote(false), NOTE_DISMISS_MS)
    return () => window.clearTimeout(t)
  }, [props.library])

  // The swap happens in App; a refusal (the folder cannot be opened as a
  // library) reaches here as a rejection and is shown under the path, the
  // same way the watch form shows its errors.
  const changeLibrary = useCallback(async (): Promise<void> => {
    setLibraryError(null)
    try {
      await props.onChangeLibrary()
    } catch (e) {
      setLibraryError(e instanceof Error ? e.message.slice(0, 120) : 'folder could not be opened as a library')
    }
  }, [props.onChangeLibrary])

  const addWatch = useCallback(async (): Promise<void> => {
    const p = watchPath.trim()
    if (p === '') return
    try {
      await window.deskcurt.watchAdd(p)
      setWatchPath('')
      setWatchError(null)
      await refreshWatched()
    } catch (e) {
      setWatchError(e instanceof Error ? e.message.slice(0, 120) : 'could not add folder')
    }
  }, [watchPath, refreshWatched])

  const removeWatch = useCallback(async (p: string): Promise<void> => {
    try {
      await window.deskcurt.watchRemove(p)
      setWatchError(null)
    } catch (e) {
      setWatchError(e instanceof Error ? e.message.slice(0, 120) : 'could not remove folder')
    }
    await refreshWatched()
  }, [refreshWatched])

  const setMode = useCallback((m: Mode): void => {
    // Persist first, then lift to App — on a persist failure App's state
    // stays honest instead of drifting from settings.json.
    window.deskcurt.setDefaultMode(m).then(() => props.onSetMode(m)).catch(() => {})
  }, [props.onSetMode])

  const runRebuild = useCallback(async (): Promise<void> => {
    setRebuilding(true)
    setRebuildNote(null)
    try {
      const n = await window.deskcurt.rebuildIndex()
      setRebuildNote(`rebuilt: ${n} conversations`)
    } catch (e) {
      setRebuildNote(e instanceof Error ? `rebuild failed: ${e.message.slice(0, 100)}` : 'rebuild failed')
    } finally {
      setRebuilding(false)
    }
  }, [])

  return (
    <main className="app-main">
      <div className="settings">
        <div className="settings-head">
          <h1 className="settings-title">SETTINGS</h1>
          <button
            type="button"
            className="settings-close"
            aria-label="Close settings"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <section className="settings-section">
          <p className="settings-label">LIBRARY</p>
          <div className="settings-row">
            <span className="settings-path">{props.library}</span>
            <button
              type="button"
              className="btn-primary"
              onClick={() => void changeLibrary()}
            >
              CHANGE
            </button>
            {switchNote && (
              <span className="settings-note" role="status">library switched</span>
            )}
          </div>
          {libraryError !== null && <p className="settings-error" role="alert">{libraryError}</p>}
        </section>

        <section className="settings-section">
          <p className="settings-label">WATCHED FOLDERS</p>
          {watched.map(w => (
            <div key={w.path} className="settings-row">
              <span
                className={`watch-dot${w.active ? '' : ' watch-dot-off'}`}
                aria-hidden="true"
              />
              <span className="settings-path">{w.path}</span>
              <button
                type="button"
                className="settings-btn"
                aria-label={`Remove watch ${w.path}`}
                onClick={() => void removeWatch(w.path)}
              >
                REMOVE
              </button>
            </div>
          ))}
          {watched.length === 0 && <p className="settings-empty">no watched folders</p>}
          <div className="settings-row">
            <input
              type="text"
              className="settings-input"
              aria-label="Absolute folder path to watch"
              placeholder="absolute folder path to watch"
              value={watchPath}
              onChange={e => setWatchPath(e.target.value)}
            />
            <button
              type="button"
              className="btn-primary"
              onClick={() => void addWatch()}
            >
              ADD
            </button>
          </div>
          {watchError !== null && <p className="settings-error" role="alert">{watchError}</p>}
        </section>

        <section className="settings-section">
          <p className="settings-label">DEFAULT READ MODE</p>
          <Seg
            ariaLabel="Default read mode"
            options={[
              { value: 'normal', label: 'NORMAL' },
              { value: 'lite', label: 'LITE' }
            ]}
            value={props.readMode}
            onChange={v => setMode(v as Mode)}
          />
        </section>

        <section className="settings-section">
          <p className="settings-label">INDEX</p>
          <div className="settings-row">
            <button
              type="button"
              className="btn-primary"
              disabled={rebuilding}
              onClick={() => void runRebuild()}
            >
              REBUILD INDEX
            </button>
            {rebuildNote !== null && (
              <span className="settings-note" role="status">{rebuildNote}</span>
            )}
          </div>
        </section>

        <section className="settings-section">
          <p className="settings-label">ABOUT</p>
          <p className="settings-about">
            deskcurt 0.1.0 · .curt files open with deskcurt (registered by the installer) ·
            curtis:// links enabled — dotcurt.org
          </p>
        </section>
      </div>
    </main>
  )
}

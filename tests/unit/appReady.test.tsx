// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, ImportResult, IndexRow } from '../../src/shared/types'

/**
 * The cold-start deep-link handshake (issues #10, #11).
 *
 * Renderer side: App announces app:ready once its push subscriptions exist,
 * and a library:changed that arrives after that is handled like any other.
 *
 * Main side: main.ts touches electron at module load, so electron and ./ipc
 * are mocked here and the module is re-imported per test with a fresh launch
 * argv. whenReady() is captured, not run, so each test controls the boot.
 */

// ---- renderer side ----

const row = (id: number, title: string): IndexRow => ({
  id,
  relPath: `curt/${title.toLowerCase()}.curt`,
  source: 'curt',
  title,
  slug: title.toLowerCase(),
  createdAt: `2026-01-0${id}T00:00:00Z`,
  msgCount: 2,
  starred: false,
  preview: `preview of ${title}`
})

const A = row(1, 'Alpha')
const B = row(2, 'Beta')

describe('App app:ready', () => {
  let onChanged: ((results: ImportResult[]) => void) | null
  let onMutated: (() => void) | null
  let rows: IndexRow[]
  /** Push-channel subscriptions and the ready signal, in call order. */
  let events: string[]
  /** The subscriptions that existed at the moment appReady was sent. */
  let listeningAtReady = { changed: false, mutated: false }

  function stubApi(): DeskcurtApi {
    const base = {
      chooseLibrary: async () => null,
      getLibrary: async () => 'E:/lib',
      listRows: async () => rows,
      rebuildIndex: async () => rows.length,
      openPath: async (p: string) => p,
      readConversation: async (relPath: string) => ({
        title: rows.find((r) => r.relPath === relPath)?.title ?? 't',
        source: 'curt' as const,
        createdAt: '',
        messages: []
      }),
      revealInExplorer: async () => {},
      copyFileToClipboard: async () => {},
      importPaths: async () => [],
      pathForFile: (f: File) => (f as File & { path?: string }).path ?? '',
      importPaste: async () => ({ state: 'converted' as const }),
      importZip: async () => [],
      watchList: async () => [],
      watchAdd: async (path: string) => ({ path, active: true }),
      watchRemove: async () => {},
      getSettings: async () => ({ library: 'E:/lib', defaultMode: 'normal' as const, writable: true }),
      setDefaultMode: async () => {},
      setStarred: async () => {},
      onLibraryChanged: (cb: (results: ImportResult[]) => void) => {
        onChanged = cb
        events.push('library:changed')
        return () => { onChanged = null }
      },
      onLibraryMutated: (cb: () => void) => {
        onMutated = cb
        events.push('library:mutated')
        return () => { onMutated = null }
      },
      appReady: () => {
        listeningAtReady = { changed: onChanged !== null, mutated: onMutated !== null }
        events.push('app:ready')
      }
    }
    return { ...base, search: async () => rows } as unknown as DeskcurtApi
  }

  beforeEach(() => {
    onChanged = null
    onMutated = null
    rows = []
    events = []
    listeningAtReady = { changed: false, mutated: false }
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
  })

  // Vitest globals are off, so Testing Library's automatic cleanup never
  // runs. Unmount here: a root left mounted lets the React scheduler fire
  // after the jsdom environment is gone.
  afterEach(() => {
    act(() => { cleanup() })
  })

  it('signals app:ready once, after both push subscriptions are registered', async () => {
    render(<App />)
    await screen.findByText('Your AI history, as files.')

    expect(events).toEqual(['library:changed', 'library:mutated', 'app:ready'])
    expect(listeningAtReady).toEqual({ changed: true, mutated: true })

    // Later traffic re-fires the subscriptions' callbacks, never the signal.
    rows = [A]
    act(() => { onMutated?.() })
    act(() => { onChanged?.([{ state: 'failed', reason: 'gone' }]) })
    expect(events.filter((e) => e === 'app:ready')).toHaveLength(1)
  })

  it('opens the conversation of a converted batch that arrives after app:ready', async () => {
    render(<App />)
    await screen.findByText('Your AI history, as files.')
    expect(events).toContain('app:ready')

    rows = [A, B]
    act(() => { onChanged?.([{ state: 'converted', relPath: 'curt/alpha.curt' }]) })

    expect(await screen.findByText('SAVED AS .CURT')).toBeTruthy()
    expect(document.querySelector('.reading-title')?.textContent).toBe('Alpha')
  })

  it('banners a failed batch that arrives after app:ready', async () => {
    render(<App />)
    await screen.findByText('Your AI history, as files.')

    act(() => { onChanged?.([{ state: 'failed', reason: 'ghost.curt is missing' }]) })

    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('ghost.curt is missing')
    expect(document.querySelector('.reading-pane')).toBeNull()
  })
})

// ---- main side ----

type Handler = (...args: unknown[]) => void

const main = vi.hoisted(() => {
  type Bus = Map<string, Handler[]>
  const on = (bus: Bus, channel: string, handler: Handler): void => {
    bus.set(channel, [...(bus.get(channel) ?? []), handler])
  }
  const off = (bus: Bus, channel: string, handler: Handler): void => {
    bus.set(channel, (bus.get(channel) ?? []).filter((h) => h !== handler))
  }
  return {
    on,
    off,
    appBus: new Map<string, Handler[]>(),
    ipcBus: new Map<string, Handler[]>(),
    /** Set by whenReady(): runs what the app does once ready. */
    ready: null as (() => void) | null,
    booted: false,
    importExternal: vi.fn(async (): Promise<ImportResult[]> => [])
  }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    isReady: () => main.booted,
    quit: () => {},
    on: (event: string, handler: Handler) => { main.on(main.appBus, event, handler) },
    whenReady: () => ({
      then: (fn: () => void) => {
        main.ready = () => {
          main.booted = true
          fn()
        }
      }
    })
  },
  BrowserWindow: class {
    loadFile(): void {}
    setOpacity(): void {}
    showInactive(): void {}
  },
  ipcMain: {
    once: (channel: string, handler: Handler) => { main.on(main.ipcBus, channel, handler) },
    removeListener: (channel: string, handler: Handler) => { main.off(main.ipcBus, channel, handler) }
  }
}))

vi.mock('../../src/main/ipc', () => ({
  initIpc: vi.fn(),
  closeIpc: vi.fn(),
  importExternal: main.importExternal
}))

describe('main: a cold-start deep link waits for app:ready', () => {
  const savedArgv = process.argv

  /** A fresh main.ts, launched with `args`, up to (not through) app ready. */
  async function load(args: string[]): Promise<void> {
    vi.resetModules()
    process.argv = ['C:\\app\\deskcurt.exe', '.', ...args]
    await import('../../src/main/main')
  }

  const emit = (bus: Map<string, Handler[]>, channel: string, ...args: unknown[]): void => {
    for (const handler of [...(bus.get(channel) ?? [])]) handler(...args)
  }
  const readyWaiters = (): number => main.ipcBus.get('app:ready')?.length ?? 0

  beforeEach(() => {
    main.appBus.clear()
    main.ipcBus.clear()
    main.ready = null
    main.booted = false
    main.importExternal.mockClear()
  })

  afterEach(() => {
    process.argv = savedArgv
    vi.useRealTimers()
  })

  it('imports the launch targets only once the renderer signals app:ready', async () => {
    await load(['C:/drops/a.curt', 'C:/drops/b.curt'])
    main.ready?.()

    expect(main.importExternal).not.toHaveBeenCalled()
    expect(readyWaiters()).toBe(1)

    emit(main.ipcBus, 'app:ready')

    await vi.waitFor(() => { expect(main.importExternal).toHaveBeenCalledTimes(1) })
    expect(main.importExternal).toHaveBeenCalledWith(['C:/drops/a.curt', 'C:/drops/b.curt'])
  })

  it('never waits when the launch carries no deep link', async () => {
    await load(['.', '--user-data-dir=C:/sandbox/userData', 'C:/drops/notes.txt'])
    main.ready?.()

    expect(readyWaiters()).toBe(0)
    expect(main.importExternal).not.toHaveBeenCalled()

    emit(main.ipcBus, 'app:ready')
    await Promise.resolve()
    expect(main.importExternal).not.toHaveBeenCalled()
  })

  it('still imports when the renderer never signals', async () => {
    await load(['C:/drops/a.curt'])
    vi.useFakeTimers()
    main.ready?.()

    // main's fallback window, then the awaiting import runs.
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.waitFor(() => { expect(main.importExternal).toHaveBeenCalledTimes(1) })
    expect(main.importExternal).toHaveBeenCalledWith(['C:/drops/a.curt'])
    expect(readyWaiters()).toBe(0)
  })

  it('an open-file arriving before ready waits behind the same signal', async () => {
    await load([])
    expect(main.booted).toBe(false)

    const preventDefault = vi.fn()
    emit(main.appBus, 'open-file', { preventDefault }, 'C:/drops/dock.curt')
    expect(main.importExternal).not.toHaveBeenCalled()

    main.ready?.()
    expect(main.importExternal).not.toHaveBeenCalled()

    emit(main.ipcBus, 'app:ready')
    await vi.waitFor(() => { expect(main.importExternal).toHaveBeenCalledTimes(1) })
    expect(main.importExternal).toHaveBeenCalledWith(['C:/drops/dock.curt'])
    expect(preventDefault).toHaveBeenCalledTimes(1)
  })
})

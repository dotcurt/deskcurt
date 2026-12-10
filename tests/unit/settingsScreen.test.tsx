// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { Mock } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Settings } from '../../src/renderer/src/components/Settings'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, IndexRow, Mode, WatchFolder } from '../../src/shared/types'

/* ---- shared stubs ---- */

let watchListMock: Mock<() => Promise<WatchFolder[]>>
let watchAddMock: Mock<(path: string) => Promise<WatchFolder>>
let watchRemoveMock: Mock<(path: string) => Promise<void>>
let setDefaultModeMock: Mock<(mode: Mode) => Promise<void>>
let rebuildIndexMock: Mock<() => Promise<number>>
let getSettingsMock: Mock<() => Promise<{ library: string; defaultMode: Mode; writable: boolean }>>
let importPathsMock: Mock<(paths: string[]) => Promise<unknown[]>>
let searchMock: Mock<(filters: unknown) => Promise<IndexRow[]>>

// A tiny library so the sidebar's source items exist in App tests.
const rows: IndexRow[] = [
  {
    id: 1, relPath: 'chatgpt/a.curt', source: 'chatgpt', title: 'alpha', slug: 'a',
    createdAt: '2026-01-01T00:00:00Z', msgCount: 1, starred: false, preview: 'p'
  }
]

const baseApi = (): DeskcurtApi =>
  ({
    chooseLibrary: async () => null,
    getLibrary: async () => 'E:/lib',
    listRows: async () => rows,
    search: (filters: unknown) => searchMock(filters),
    rebuildIndex: () => rebuildIndexMock(),
    openPath: async (p: string) => p,
    readConversation: async () => ({ title: 't', source: 'curt', createdAt: '', messages: [] }),
    revealInExplorer: async () => {},
    copyFileToClipboard: async () => {},
    setStarred: async () => {},
    importPaths: (paths: string[]) => importPathsMock(paths),
    pathForFile: (f: File) => (f as File & { path?: string }).path ?? '',
    importPaste: async () => ({ state: 'converted' as const }),
    importZip: async () => [],
    watchList: () => watchListMock(),
    watchAdd: (path: string) => watchAddMock(path),
    watchRemove: (path: string) => watchRemoveMock(path),
    getSettings: () => getSettingsMock(),
    setDefaultMode: (mode: Mode) => setDefaultModeMock(mode),
    onLibraryChanged: () => () => {},
    appReady: () => {},
    onLibraryMutated: () => () => {}
  }) as unknown as DeskcurtApi

function installApi(over: Partial<DeskcurtApi> = {}): DeskcurtApi {
  const api = { ...baseApi(), ...over }
  ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = api
  return api
}

beforeEach(() => {
  watchListMock = vi.fn(async () => [])
  watchAddMock = vi.fn(async (path: string) => ({ path, active: true }))
  watchRemoveMock = vi.fn(async () => {})
  setDefaultModeMock = vi.fn(async () => {})
  rebuildIndexMock = vi.fn(async () => 0)
  getSettingsMock = vi.fn(async () => ({ library: 'E:/lib', defaultMode: 'normal' as const, writable: true }))
  importPathsMock = vi.fn(async () => [])
  searchMock = vi.fn(async () => rows)
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/* ---- Settings screen ---- */

const defaultProps = () => ({
  library: 'E:/lib',
  readMode: 'normal' as Mode,
  onSetMode: vi.fn<(m: Mode) => void>(),
  onClose: vi.fn(),
  onChangeLibrary: vi.fn(async (): Promise<boolean> => true)
})

function renderSettings(over: Partial<ReturnType<typeof defaultProps>> = {}) {
  const props = { ...defaultProps(), ...over }
  installApi() // Settings talks to window.deskcurt directly for watch/rebuild/mode
  render(<Settings {...props} />)
  return props
}

describe('Settings screen', () => {
  it('renders the library path, watched rows with active dots, and the about line', async () => {
    watchListMock.mockResolvedValue([
      { path: 'E:/watch/live', active: true },
      { path: 'E:/watch/dead', active: false }
    ])
    renderSettings()
    await flush() // watched list loads in an effect

    expect(screen.getByText('E:/lib')).toBeDefined()
    expect(screen.getByText('E:/watch/live')).toBeDefined()
    expect(screen.getByText('E:/watch/dead')).toBeDefined()
    expect(screen.getByText(/\.curt files open with deskcurt/)).toBeDefined()
    expect(screen.getByText(/curtis:\/\/ links enabled/)).toBeDefined()
    const dots = document.querySelectorAll('.watch-dot')
    expect(dots).toHaveLength(2)
    expect(dots[0].classList.contains('watch-dot-off')).toBe(false)
    expect(dots[1].classList.contains('watch-dot-off')).toBe(true)
  })

  it('shows an empty line when nothing is watched', async () => {
    renderSettings()
    await flush()
    expect(screen.getByText('no watched folders')).toBeDefined()
  })

  it('ADD persists via watchAdd with the typed path and refreshes the list', async () => {
    renderSettings()
    await flush()
    watchListMock.mockResolvedValue([{ path: 'E:/inbox', active: true }])

    const input = screen.getByRole('textbox', { name: 'Absolute folder path to watch' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '  E:/inbox  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD' }))
    await flush()
    expect(watchAddMock).toHaveBeenCalledWith('E:/inbox')
    // input cleared + list refreshed
    expect(input.value).toBe('')
    expect(screen.getByText('E:/inbox')).toBeDefined()
  })

  it('surfaces a watchAdd rejection inline instead of throwing', async () => {
    watchAddMock.mockRejectedValue(new Error('watch folder must be an absolute path'))
    renderSettings()
    await flush()
    const input = screen.getByRole('textbox', { name: 'Absolute folder path to watch' })
    fireEvent.change(input, { target: { value: 'relative/path' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD' }))
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('absolute path')
  })

  it('REMOVE calls watchRemove and refreshes the list', async () => {
    watchListMock
      .mockResolvedValueOnce([{ path: 'E:/watch/live', active: true }])
      .mockResolvedValue([])
    renderSettings()
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Remove watch E:/watch/live' }))
    await flush()
    expect(watchRemoveMock).toHaveBeenCalledWith('E:/watch/live')
    expect(screen.getByText('no watched folders')).toBeDefined()
  })

  it('mode toggle persists via setDefaultMode and lifts the change to App', async () => {
    const onSetMode = vi.fn()
    setDefaultModeMock.mockResolvedValue(undefined)
    renderSettings({ onSetMode })
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'LITE' }))
    await flush()
    expect(setDefaultModeMock).toHaveBeenCalledWith('lite')
    expect(onSetMode).toHaveBeenCalledWith('lite')
  })

  it('does not lift the mode change when persistence fails', async () => {
    const onSetMode = vi.fn()
    setDefaultModeMock.mockRejectedValue(new Error('disk full'))
    renderSettings({ onSetMode })
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'LITE' }))
    await flush()
    expect(onSetMode).not.toHaveBeenCalled()
  })

  it('REBUILD INDEX calls rebuildIndex, shows the count inline, and disables while running', async () => {
    let release!: (n: number) => void
    rebuildIndexMock.mockReturnValue(new Promise<number>((res) => { release = res }))
    renderSettings()

    const btn = screen.getByRole('button', { name: 'REBUILD INDEX' }) as HTMLButtonElement
    fireEvent.click(btn)
    await flush()
    expect(rebuildIndexMock).toHaveBeenCalledTimes(1)
    expect(btn.disabled).toBe(true)

    await act(async () => {
      release(7)
    })
    await flush()
    expect(btn.disabled).toBe(false)
    expect(screen.getByText('rebuilt: 7 conversations')).toBeDefined()
  })

  it('shows a rebuild failure inline and re-enables the button', async () => {
    rebuildIndexMock.mockRejectedValue(new Error('db locked'))
    renderSettings()
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'REBUILD INDEX' }))
    await flush()
    expect(screen.getByText(/rebuild failed: db locked/)).toBeDefined()
    expect((screen.getByRole('button', { name: 'REBUILD INDEX' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('CHANGE delegates to onChangeLibrary; a library-prop change shows the switched note', async () => {
    const onChangeLibrary = vi.fn(async (): Promise<boolean> => true)
    const { rerender } = render(<Settings {...defaultProps()} onChangeLibrary={onChangeLibrary} />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'CHANGE' }))
    await flush()
    expect(onChangeLibrary).toHaveBeenCalledTimes(1)
    // no note before the library actually changed
    expect(screen.queryByText('library switched')).toBeNull()

    rerender(<Settings {...defaultProps()} library="E:/next" onChangeLibrary={onChangeLibrary} />)
    expect(screen.getByText('library switched')).toBeDefined()
    // auto-dismisses
    await flush(4100)
    expect(screen.queryByText('library switched')).toBeNull()
    // still displays the new path
    expect(screen.getByText('E:/next')).toBeDefined()
  })

  it('CHANGE that is refused shows the reason under the path, and a later switch clears it', async () => {
    let attempt = 0
    const onChangeLibrary = vi.fn(async (): Promise<boolean> => {
      attempt += 1
      if (attempt === 1) throw new Error('folder could not be opened as a library')
      return true
    })
    const { rerender } = render(<Settings {...defaultProps()} onChangeLibrary={onChangeLibrary} />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'CHANGE' }))
    await flush()
    expect(screen.getByRole('alert').textContent).toBe('folder could not be opened as a library')
    // nothing switched: same path, no switched note
    expect(screen.getByText('E:/lib')).toBeDefined()
    expect(screen.queryByText('library switched')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'CHANGE' }))
    await flush()
    rerender(<Settings {...defaultProps()} library="E:/next" onChangeLibrary={onChangeLibrary} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('library switched')).toBeDefined()
  })

  it('✕ close returns control to App via onClose', () => {
    const onClose = vi.fn()
    renderSettings({ onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

/* ---- App read-only degraded mode ---- */

describe('App read-only mode', () => {
  it('renders the read-only banner, disables IMPORT, and drops file drops', async () => {
    getSettingsMock.mockResolvedValue({ library: 'E:/lib', defaultMode: 'normal', writable: false })
    installApi()
    render(<App />)
    await flush()

    expect(screen.getByText('library is read-only — imports disabled')).toBeDefined()
    expect((screen.getByRole('button', { name: 'IMPORT' }) as HTMLButtonElement).disabled).toBe(true)

    // drop door closed: files landing on the app never reach importPaths
    const appEl = document.querySelector('.app') as HTMLElement
    const dt = { files: [new File(['x'], 'dropped.jsonl')] } as unknown as DataTransfer
    fireEvent.drop(appEl, { dataTransfer: dt })
    await flush()
    expect(importPathsMock).not.toHaveBeenCalled()
  })

  it('no banner and IMPORT enabled when the library is writable', async () => {
    installApi()
    render(<App />)
    await flush()
    expect(screen.queryByText('library is read-only — imports disabled')).toBeNull()
    expect((screen.getByRole('button', { name: 'IMPORT' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

/* ---- App library switch: stale filters must not survive ---- */

// Sidebar items carry no unique role names — target them structurally.
function sidebarItem(label: string): HTMLElement {
  const el = Array.from(document.querySelectorAll('.sidebar-item')).find(
    b => (b.querySelector('.sidebar-item-name')?.textContent ?? '') === label
  )
  if (!el) throw new Error(`sidebar item "${label}" not found`)
  return el as HTMLElement
}

describe('App changeLibrary filter reset', () => {
  it('clears query + source filter on switch (search re-runs unfiltered against the new library)', async () => {
    getSettingsMock.mockResolvedValue({ library: 'E:/next', defaultMode: 'normal', writable: true })
    installApi({ chooseLibrary: async () => 'E:/next' })
    render(<App />)
    await flush()

    // set both a debounced query and a source filter
    const input = screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'stale' } })
    await flush(200) // debounce lands
    fireEvent.click(sidebarItem('chatgpt'))
    await flush()
    expect(searchMock).toHaveBeenLastCalledWith({ q: 'stale', source: 'chatgpt' })
    searchMock.mockClear()

    // open Settings and switch the library
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'CHANGE' }))
    await flush()

    expect(getSettingsMock).toHaveBeenCalledTimes(2) // mount + post-switch refresh
    // the first search after the switch is UNFILTERED — no stale q/source
    expect(searchMock).toHaveBeenLastCalledWith({})
    // back on the library view, the search box is visibly cleared too
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    await flush()
    expect((screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement).value).toBe('')
    expect(screen.queryByText('library is read-only — imports disabled')).toBeNull()
  })
})

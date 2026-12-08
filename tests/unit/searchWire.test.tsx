// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, ImportResult, IndexRow, SearchFilters } from '../../src/shared/types'

// Minimal IndexRow factory; fields not under test get canned values.
function row(over: Partial<IndexRow> & { id: number }): IndexRow {
  return {
    relPath: `c/${over.id}.curt`,
    source: 'curt',
    title: `conv ${over.id}`,
    slug: `conv-${over.id}`,
    createdAt: '2026-01-01T00:00:00Z',
    msgCount: 3,
    starred: false,
    preview: 'p',
    ...over
  }
}

// The "full list" the stub hands back for unfiltered fetches — sidebar counts
// must be computed from this even while searches return subsets.
const fullList: IndexRow[] = [
  row({ id: 1, source: 'curt', title: 'alpha' }),
  row({ id: 2, source: 'chatgpt', title: 'beta', starred: true }),
  row({ id: 3, source: 'chatgpt', title: 'gamma' })
]

let searchMock: Mock<(f: SearchFilters) => Promise<IndexRow[]>>
let setStarredMock: Mock<(id: number, starred: boolean) => Promise<void>>

function stubApi(): DeskcurtApi {
  const base = {
    chooseLibrary: async () => null,
    getLibrary: async () => 'E:/lib',
    listRows: async () => fullList,
    rebuildIndex: async () => 0,
    openPath: async (p: string) => p,
    readConversation: async () => ({
      title: 't',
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
    onLibraryChanged: () => () => {},
    appReady: () => {},
    onLibraryMutated: () => () => {}
  }
  return { ...base, search: searchMock, setStarred: setStarredMock } as unknown as DeskcurtApi
}

beforeEach(() => {
  searchMock = vi.fn(async (filters: SearchFilters) =>
    fullList.filter(
      r =>
        (!filters.q || r.title.includes(filters.q)) &&
        (!filters.source || r.source === filters.source) &&
        (!filters.starred || r.starred)
    )
  )
  setStarredMock = vi.fn(async () => {})
  ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

// Advance fake timers and flush the resulting state updates inside act.
async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

// Render App and flush the mount effect's promise before making assertions.
async function mount(): Promise<void> {
  render(<App />)
  await flush()
}

function searchBox(): HTMLInputElement {
  return screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement
}

// Sidebar items carry no unique role names (card text also mentions sources),
// so target them structurally.
function sidebarItem(label: string): HTMLElement {
  const el = Array.from(document.querySelectorAll('.sidebar-item')).find(
    b => (b.querySelector('.sidebar-item-name')?.textContent ?? '') === label
  )
  if (!el) throw new Error(`sidebar item "${label}" not found`)
  return el as HTMLElement
}

function sidebarCount(label: string): string {
  return sidebarItem(label).querySelector('.sidebar-count')?.textContent ?? ''
}

describe('search wiring', () => {
  it('mounts with one unfiltered search and debounces typing (silent at 150ms, one call at 200ms)', async () => {
    await mount()
    expect(searchMock).toHaveBeenCalledTimes(1)
    expect(searchMock).toHaveBeenLastCalledWith({})

    searchMock.mockClear()
    fireEvent.change(searchBox(), { target: { value: 'beta' } })
    await flush(150)
    expect(searchMock).not.toHaveBeenCalled()
    await flush(50)
    expect(searchMock).toHaveBeenCalledTimes(1)
    expect(searchMock).toHaveBeenLastCalledWith({ q: 'beta' })
  })

  it('re-typed keystrokes reset the timer (one call 200ms after the last keystroke)', async () => {
    await mount()
    searchMock.mockClear()

    const input = searchBox()
    fireEvent.change(input, { target: { value: 'al' } })
    await flush(150)
    fireEvent.change(input, { target: { value: 'alpha' } })
    await flush(150)
    // 300ms since the first keystrokes, only 150ms since the last — no call yet
    expect(searchMock).not.toHaveBeenCalled()
    await flush(50)
    expect(searchMock).toHaveBeenCalledTimes(1)
    expect(searchMock).toHaveBeenLastCalledWith({ q: 'alpha' })
  })

  it('composes the sidebar source filter with the query in a single search call', async () => {
    await mount()
    searchMock.mockClear()

    fireEvent.click(sidebarItem('chatgpt'))
    await flush()
    expect(searchMock).toHaveBeenLastCalledWith({ source: 'chatgpt' })

    searchMock.mockClear()
    fireEvent.change(searchBox(), { target: { value: 'beta' } })
    await flush(200)
    expect(searchMock).toHaveBeenCalledTimes(1)
    expect(searchMock).toHaveBeenLastCalledWith({ q: 'beta', source: 'chatgpt' })
  })

  it('keeps sidebar counts on the full list while results are filtered', async () => {
    await mount()
    searchMock.mockClear()

    fireEvent.change(searchBox(), { target: { value: 'beta' } })
    await flush(200)
    // search stub returns only the matching row
    expect(screen.queryByText('alpha')).toBeNull()
    // but the source counts still reflect the full library: 1 curt, 2 chatgpt
    expect(sidebarCount('curt')).toBe('1')
    expect(sidebarCount('chatgpt')).toBe('2')
    // ...and the All view count stays pinned to the full total too
    expect(sidebarCount('All')).toBe('3')
  })
})

describe('grid card selection', () => {
  it('Enter on a focused card selects it (keyboard access)', async () => {
    await mount()
    const card = screen.getByText('alpha').closest('.card') as HTMLElement
    expect(card.getAttribute('role')).toBe('button')
    expect(card.getAttribute('tabindex')).toBe('0')

    fireEvent.keyDown(card, { key: 'Enter' })
    await flush()
    expect(document.querySelector('.reading-pane')).not.toBeNull()

    // Space selects too
    fireEvent.keyDown(card, { key: ' ' })
    await flush()
    expect(document.querySelector('.reading-pane')).not.toBeNull()
  })

  it('Enter on the focused star button stars the card without selecting it', async () => {
    await mount()
    const star = screen.getByRole('button', { name: 'Star alpha' })
    star.focus()
    // jsdom does not synthesize click from Enter on a focused button the way
    // browsers do, so fire both: keyDown (propagation to the card is what we
    // pin) then the browser-equivalent click (the actual toggle).
    fireEvent.keyDown(star, { key: 'Enter' })
    fireEvent.click(star)
    await flush()
    expect(setStarredMock).toHaveBeenCalledWith(1, true)
    expect(document.querySelector('.reading-pane')).toBeNull()
  })
})

describe('star toggle', () => {
  it('flips the row optimistically and persists via setStarred without a refetch', async () => {
    await mount()
    searchMock.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Star alpha' }))
    await flush()
    expect(setStarredMock).toHaveBeenCalledWith(1, true)
    expect(screen.getByRole('button', { name: 'Unstar alpha' })).toBeDefined()
    expect(searchMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Unstar alpha' }))
    await flush()
    expect(setStarredMock).toHaveBeenCalledWith(1, false)
    expect(screen.getByRole('button', { name: 'Star alpha' })).toBeDefined()
  })

  it('reverts the flip when setStarred rejects', async () => {
    setStarredMock = vi.fn(async () => {
      throw new Error('db locked')
    })
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
    await mount()

    fireEvent.click(screen.getByRole('button', { name: 'Star alpha' }))
    await flush()
    expect(screen.getByRole('button', { name: 'Star alpha' })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Unstar alpha' })).toBeNull()
  })

  it('works in list view too (row star button does not select the row)', async () => {
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'LIST' }))
    searchMock.mockClear()

    // beta starts starred in the fixture — the toggle unstars it
    fireEvent.click(screen.getByRole('button', { name: 'Unstar beta' }))
    await flush()
    expect(setStarredMock).toHaveBeenCalledWith(2, false)
    expect(searchMock).not.toHaveBeenCalled()
    // clicking the star did not open the reading pane (no row selection)
    expect(document.querySelector('.reading-pane')).toBeNull()
  })
})

describe('empty search results', () => {
  it('shows the muted no-match line, not the import pitch', async () => {
    await mount()
    searchMock.mockResolvedValue([])
    fireEvent.change(searchBox(), { target: { value: 'zzz' } })
    await flush(200)
    expect(screen.getByText('no conversations match')).toBeDefined()
    expect(screen.queryByText('Your AI history, as files.')).toBeNull()
  })
})

describe('needs help tray with search active', () => {
  it('failed imports still land in the tray while a source filter is active', async () => {
    const api = stubApi()
    api.importPaths = vi.fn(async (): Promise<ImportResult[]> => [
      { state: 'failed', reason: 'bad file' }
    ])
    // unfiltered fetch populates the sidebar counts; any filter matches nothing
    api.search = vi.fn(async (f: SearchFilters): Promise<IndexRow[]> =>
      f.q || f.source || f.starred ? [] : fullList
    )
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = api
    await mount()

    // search active: filter to a source with no rows
    fireEvent.click(sidebarItem('chatgpt'))
    await flush()

    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'drop.txt')] } })
    await flush()
    expect(screen.getByRole('status')).toBeDefined() // banner

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss import results' }))
    await flush()
    expect(screen.getByText(/NEEDS HELP/)).toBeDefined()
  })
})

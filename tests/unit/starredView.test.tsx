// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, IndexRow, SearchFilters } from '../../src/shared/types'

// A star toggle never re-runs the search, so the Starred view has to drop an
// un-starred conversation itself — and put it back when the save fails.

function row(id: number, title: string, starred: boolean): IndexRow {
  return {
    id,
    relPath: `curt/${title}.curt`,
    source: 'curt',
    title,
    slug: title,
    createdAt: `2026-01-0${id}T00:00:00Z`,
    msgCount: 2,
    starred,
    preview: `preview of ${title}`
  }
}

// beta and gamma start starred; alpha is the un-starred control.
const library: IndexRow[] = [row(1, 'alpha', false), row(2, 'beta', true), row(3, 'gamma', true)]

let searchMock: Mock<(filters: SearchFilters) => Promise<IndexRow[]>>
let setStarredMock: Mock<(id: number, starred: boolean) => Promise<void>>

function stubApi(): DeskcurtApi {
  const base = {
    chooseLibrary: async () => null,
    getLibrary: async () => 'E:/lib',
    listRows: async () => library,
    rebuildIndex: async () => library.length,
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
    appReady: () => {},
    onLibraryChanged: () => () => {},
    onLibraryMutated: () => () => {}
  }
  return { ...base, search: searchMock, setStarred: setStarredMock } as unknown as DeskcurtApi
}

beforeEach(() => {
  searchMock = vi.fn(async (filters: SearchFilters) => library.filter(r => !filters.starred || r.starred))
  setStarredMock = vi.fn(async () => {})
  ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
})

// Vitest globals are off, so Testing Library's automatic cleanup never runs.
// Unmount here: a root left mounted lets the React scheduler fire after the
// jsdom environment is gone.
afterEach(() => {
  act(() => { cleanup() })
})

// Let pending promises settle and flush the state updates they trigger.
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

async function mount(): Promise<void> {
  render(<App />)
  await settle()
  await screen.findByText('alpha')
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

async function openStarredView(): Promise<void> {
  fireEvent.click(sidebarItem('Starred'))
  await vi.waitFor(() => expect(screen.queryByText('alpha')).toBeNull())
}

describe('Starred view', () => {
  it('drops an un-starred conversation at once, without a refetch, and keeps the sidebar counts', async () => {
    await mount()
    await openStarredView()
    expect(screen.getByText('beta')).toBeDefined()
    expect(screen.getByText('gamma')).toBeDefined()
    expect(sidebarCount('Starred')).toBe('2')
    searchMock.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Unstar beta' }))
    await settle()

    expect(setStarredMock).toHaveBeenCalledWith(2, false)
    expect(screen.queryByText('beta')).toBeNull()
    expect(screen.getByText('gamma')).toBeDefined()
    expect(sidebarCount('Starred')).toBe('1')
    expect(sidebarCount('All')).toBe('3')
    expect(searchMock).not.toHaveBeenCalled()

    // The last one leaving empties the view into the no-match line.
    fireEvent.click(screen.getByRole('button', { name: 'Unstar gamma' }))
    await settle()
    expect(screen.queryByText('gamma')).toBeNull()
    expect(screen.getByText('no conversations match')).toBeDefined()
    expect(sidebarCount('Starred')).toBe('0')
  })

  it('does the same from a list row', async () => {
    await mount()
    await openStarredView()
    fireEvent.click(screen.getByRole('button', { name: 'LIST' }))
    expect(document.querySelectorAll('.rows .row')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Unstar beta' }))
    await settle()

    expect(document.querySelectorAll('.rows .row')).toHaveLength(1)
    expect(document.querySelector('.row-title')?.textContent).toBe('gamma')
    expect(sidebarCount('Starred')).toBe('1')
  })

  it('keeps the conversation listed when the Starred filter is off', async () => {
    await mount()

    fireEvent.click(screen.getByRole('button', { name: 'Unstar beta' }))
    await settle()

    expect(screen.getByRole('button', { name: 'Star beta' })).toBeDefined()
    expect(screen.getByText('beta')).toBeDefined()
    expect(sidebarCount('Starred')).toBe('1')
  })

  it('puts the conversation back when the save fails', async () => {
    setStarredMock = vi.fn(async () => {
      throw new Error('db locked')
    })
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
    await mount()
    await openStarredView()

    fireEvent.click(screen.getByRole('button', { name: 'Unstar beta' }))
    await settle()

    expect(screen.getByRole('button', { name: 'Unstar beta' })).toBeDefined()
    expect(sidebarCount('Starred')).toBe('2')
  })
})

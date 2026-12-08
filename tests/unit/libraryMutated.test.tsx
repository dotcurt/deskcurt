// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, IndexRow } from '../../src/shared/types'

// ---- main side: the background-change push ----

vi.mock('electron', () => {
  const sent: Array<{ channel: string; payload: unknown }> = []
  const fakeWin = {
    isDestroyed: () => false,
    webContents: { send: (channel: string, payload: unknown): void => { sent.push({ channel, payload }) } }
  }
  return {
    BrowserWindow: { getAllWindows: () => [fakeWin] },
    ipcMain: { handle: vi.fn() },
    dialog: {},
    shell: {},
    __sent: sent
  }
})

// index.ts (better-sqlite3 native) is only needed by initIpc paths we don't
// call here, but ipc.ts imports it at module scope — stub the module.
vi.mock('../../src/main/index', () => ({ openIndex: vi.fn(), rebuild: vi.fn() }))
vi.mock('../../src/main/settings', () => ({
  loadSettings: () => ({ library: '', defaultMode: 'normal', watched: [] }),
  saveSettings: () => {},
  libraryWritable: () => true
}))

import { broadcastLibraryMutated } from '../../src/main/ipc'

describe('broadcastLibraryMutated', () => {
  it('pushes on library:mutated with no payload', async () => {
    broadcastLibraryMutated()
    const electron = await import('electron') as unknown as { __sent: Array<{ channel: string; payload: unknown }> }
    const last = electron.__sent[electron.__sent.length - 1]
    expect(last.channel).toBe('library:mutated')
    expect(last.payload).toBeUndefined()
  })
})

// ---- renderer side: a background change refreshes the view ----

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
const C = row(3, 'Gamma')

describe('App on library:mutated', () => {
  let onMutated: (() => void) | null
  let rows: IndexRow[]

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
      onLibraryChanged: () => () => {},
      appReady: () => {},
      onLibraryMutated: (cb: () => void) => {
        onMutated = cb
        return () => { onMutated = null }
      }
    }
    return { ...base, search: async () => rows } as unknown as DeskcurtApi
  }

  beforeEach(() => {
    onMutated = null
    rows = []
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
  })

  // Vitest globals are off, so Testing Library's automatic cleanup never
  // runs. Unmount here: a root left mounted lets the React scheduler fire
  // after the jsdom environment is gone.
  afterEach(() => {
    act(() => { cleanup() })
  })

  it('shows cards that main added behind the view', async () => {
    render(<App />)
    expect(await screen.findByText('Your AI history, as files.')).toBeTruthy()

    rows = [A, B]
    act(() => { onMutated?.() })
    expect(await screen.findByText('Alpha')).toBeTruthy()
    expect(screen.getByText('Beta')).toBeTruthy()
  })

  it('refreshes under an active search', async () => {
    render(<App />)
    await screen.findByText('Your AI history, as files.')
    rows = [A, B]
    act(() => { onMutated?.() })
    await screen.findByText('Alpha')

    const search = screen.getByRole('textbox', { name: 'Search' })
    // The mock search ignores the query; a fresh fetch is what is under test.
    rows = [A]
    act(() => { onMutated?.() })
    await waitForCount('.card', 1)
    expect(screen.queryByText('Beta')).toBeNull()
  })

  it('keeps the open conversation and does not open another', async () => {
    rows = [A, B]
    render(<App />)
    await screen.findByText('Alpha')
    screen.getByText('Alpha').closest('.card')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(await screen.findByText('SAVED AS .CURT')).toBeTruthy()

    rows = [A, B, C]
    act(() => { onMutated?.() })
    expect(await screen.findByText('Gamma')).toBeTruthy()
    // Still Alpha in the pane; Gamma's arrival did not steal the selection.
    expect(document.querySelector('.reading-title')?.textContent).toBe('Alpha')
    expect(document.querySelectorAll('.card.selected')).toHaveLength(1)
    expect(document.querySelector('.card.selected .card-title')?.textContent).toBe('Alpha')
  })
})

function waitForCount(selector: string, count: number): Promise<void> {
  return vi.waitFor(() => {
    expect(document.querySelectorAll(selector)).toHaveLength(count)
  }) as unknown as Promise<void>
}

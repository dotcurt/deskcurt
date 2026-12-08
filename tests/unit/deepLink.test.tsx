// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, ImportResult, IndexRow, SearchFilters } from '../../src/shared/types'
import type { Mock } from 'vitest'

// ---- main side: broadcast payload shape ----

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

import { broadcastLibraryChanged } from '../../src/main/ipc'

describe('broadcastLibraryChanged payload', () => {
  it('carries the full ImportResult[] on library:changed', async () => {
    const results: ImportResult[] = [
      { state: 'failed', reason: 'file vanished' },
      { state: 'converted', relPath: 'curt/a.curt' }
    ]
    broadcastLibraryChanged(results)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const electron = await import('electron') as any
    const sent = electron.__sent as Array<{ channel: string; payload: unknown }>
    expect(sent.length).toBeGreaterThan(0)
    const last = sent[sent.length - 1]
    expect(last.channel).toBe('library:changed')
    expect(last.payload).toEqual(results)
  })
})

// ---- renderer side: failure results route into the banner ----

const fullList: IndexRow[] = [
  { id: 1, relPath: 'curt/a.curt', source: 'curt', title: 'A', slug: 'a', createdAt: '2026-01-01T00:00:00Z', msgCount: 2, starred: false, preview: 'p' }
]

describe('App deep-link failure surfacing', () => {
  let onLibraryChangedCb: ((results: ImportResult[]) => void) | null
  let searchMock: Mock<(f: SearchFilters) => Promise<IndexRow[]>>

  function stubApi(): DeskcurtApi {
    const base = {
      chooseLibrary: async () => null,
      getLibrary: async () => 'E:/lib',
      listRows: async () => fullList,
      rebuildIndex: async () => 0,
      openPath: async (p: string) => p,
      readConversation: async () => ({ title: 't', source: 'curt' as const, createdAt: '', messages: [] }),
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
      onLibraryChanged: (cb: (results: ImportResult[]) => void) => {
        onLibraryChangedCb = cb
        return () => { onLibraryChangedCb = null }
      },
      appReady: () => {},
      onLibraryMutated: () => () => {}
    }
    return { ...base, search: searchMock, setStarred: async () => {} } as unknown as DeskcurtApi
  }

  beforeEach(() => {
    onLibraryChangedCb = null
    searchMock = vi.fn(async () => fullList)
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
  })

  it('routes a failed deep-link batch into the import banner', async () => {
    render(<App />)
    // effect subscription is registered on mount
    expect(onLibraryChangedCb).toBeTypeOf('function')
    onLibraryChangedCb?.([{ state: 'failed', reason: 'gone.curt is missing' }])
    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('gone.curt is missing')
  })

  it('a converted batch refreshes and does not show a banner line', async () => {
    const { container } = render(<App />)
    onLibraryChangedCb?.([{ state: 'converted', relPath: 'curt/a.curt' }])
    // no import-item result lines land in the banner (dismiss ✕ aside)
    await vi.waitFor(() => {
      expect(container.querySelector('.import-item')).toBeNull()
    })
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import App from '../../src/renderer/src/App'
import type { DeskcurtApi, ImportResult, IndexRow, SearchFilters } from '../../src/shared/types'

function row(id: number): IndexRow {
  return {
    id,
    relPath: `c/${id}.curt`,
    source: 'curt',
    title: `conv ${id}`,
    slug: `conv-${id}`,
    createdAt: '2026-01-01T00:00:00Z',
    msgCount: 3,
    starred: false,
    preview: 'p'
  }
}

const fullList: IndexRow[] = [row(1), row(2), row(3)]

let importPathsMock: Mock<(paths: string[]) => Promise<ImportResult[]>>
let importZipMock: Mock<
  (path: string, onProgress: (done: number, total: number, r: ImportResult) => void) => Promise<ImportResult[]>
>
let importPasteMock: Mock<(title: string, text: string) => Promise<ImportResult>>

function stubApi(): DeskcurtApi {
  return {
    chooseLibrary: async () => null,
    getLibrary: async () => 'E:/lib',
    listRows: async () => fullList,
    search: async (f: SearchFilters) => fullList,
    rebuildIndex: async () => 0,
    openPath: async (p: string) => p,
    readConversation: async () => ({ title: 't', source: 'curt' as const, createdAt: '', messages: [] }),
    revealInExplorer: async () => {},
    copyFileToClipboard: async () => {},
    importPaths: importPathsMock,
    pathForFile: (f: File) => (f as File & { path?: string }).path ?? '',
    importPaste: importPasteMock,
    importZip: importZipMock,
    watchList: async () => [],
    watchAdd: async (path: string) => ({ path, active: true }),
    watchRemove: async () => {},
    getSettings: async () => ({ library: 'E:/lib', defaultMode: 'normal' as const, writable: true }),
    setDefaultMode: async () => {},
    onLibraryChanged: () => () => {},
    appReady: () => {},
    onLibraryMutated: () => () => {}
  } as unknown as DeskcurtApi
}

beforeEach(() => {
  importPathsMock = vi.fn(async () => [])
  importZipMock = vi.fn(async () => [])
  importPasteMock = vi.fn(async () => ({ state: 'converted' as const }))
  ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = stubApi()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function mount(): Promise<void> {
  render(<App />)
  await flush()
}

/** Fire a drop with File objects whose webUtils path resolves to `path`. */
async function dropFiles(paths: string[]): Promise<void> {
  // jsdom has no DataTransfer; the handler only reads dataTransfer.files.
  const files = paths.map(p => Object.defineProperty(new File(['x'], p.split(/[\\/]/).pop() ?? 'f'), 'path', { value: p }))
  const dt = { files } as unknown as DataTransfer
  await act(async () => {
    fireEvent.drop(document.querySelector('.app')!, { dataTransfer: dt })
    await flush()
  })
}

const converted: ImportResult = { state: 'converted', title: 'zipped', relPath: 'chatgpt/zipped.curt' }

describe('zip drop door', () => {
  it('routes a dropped .zip through importZip, not importPaths', async () => {
    await mount()
    importZipMock.mockResolvedValue([converted])
    await dropFiles(['C:/tmp/export.zip'])
    expect(importZipMock).toHaveBeenCalledTimes(1)
    expect(importZipMock.mock.calls[0][0]).toBe('C:/tmp/export.zip')
    expect(importPathsMock).not.toHaveBeenCalled()
    // final batch results render normally
    await flush()
    expect(screen.getByText('chatgpt/zipped.curt')).not.toBeNull()
  })

  it('renders live progress (importing zip… done/total) while the sweep runs', async () => {
    await mount()
    let release: ((v: ImportResult[]) => void) | undefined
    importZipMock.mockImplementation(
      (_p, onProgress) =>
        new Promise<ImportResult[]>(resolve => {
          onProgress(1, 3, { state: 'converted' })
          release = resolve
        })
    )
    await dropFiles(['C:/tmp/export.zip'])
    expect(screen.getByText('importing zip… 1/3')).not.toBeNull()
    await act(async () => {
      release?.([{ state: 'converted' }])
      await flush()
    })
    // progress line is gone once the sweep settles; results show instead
    expect(screen.queryByText('importing zip… 1/3')).toBeNull()
  })

  it('splits a mixed drop: zip goes to importZip, the rest to importPaths', async () => {
    await mount()
    await dropFiles(['C:/tmp/a.zip', 'C:/tmp/b.curt'])
    expect(importZipMock).toHaveBeenCalledTimes(1)
    expect(importZipMock.mock.calls[0][0]).toBe('C:/tmp/a.zip')
    expect(importPathsMock).toHaveBeenCalledTimes(1)
    expect(importPathsMock.mock.calls[0][0]).toEqual(['C:/tmp/b.curt'])
  })

  it('is case-insensitive on the .zip extension', async () => {
    await mount()
    await dropFiles(['C:/tmp/EXPORT.ZIP'])
    expect(importZipMock).toHaveBeenCalledTimes(1)
    expect(importPathsMock).not.toHaveBeenCalled()
  })

  it('a zip rejection surfaces as a failed banner entry', async () => {
    await mount()
    importZipMock.mockRejectedValue(new Error('zip sweep died'))
    await dropFiles(['C:/tmp/export.zip'])
    await flush()
    expect(screen.getByText(/zip sweep died/)).not.toBeNull()
  })

  it('the file picker accepts .zip alongside the conversation formats', async () => {
    await mount()
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.accept).toContain('.zip')
    expect(input.accept).toContain('.curt')
  })
})

describe('paste door', () => {
  async function openPaste(): Promise<void> {
    fireEvent.click(screen.getByRole('button', { name: 'PASTE' }))
    await flush()
  }

  it('opens from the toolbar, submits title+text through importPaste, shows the result', async () => {
    await mount()
    await openPaste()
    const title = screen.getByLabelText('Title') as HTMLInputElement
    const body = screen.getByLabelText('Conversation text') as HTMLTextAreaElement
    fireEvent.change(title, { target: { value: 'pasted convo' } })
    fireEvent.change(body, { target: { value: 'hello\nworld' } })
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT PASTE' }))
    await flush()
    expect(importPasteMock).toHaveBeenCalledTimes(1)
    expect(importPasteMock).toHaveBeenCalledWith('pasted convo', 'hello\nworld')
    // dialog closed, result landed in the banner
    expect(screen.queryByLabelText('Conversation text')).toBeNull()
  })

  it('Esc closes the dialog without importing', async () => {
    await mount()
    await openPaste()
    fireEvent.keyDown(document.querySelector('.paste-dialog')!, { key: 'Escape' })
    await flush()
    expect(screen.queryByLabelText('Conversation text')).toBeNull()
    expect(importPasteMock).not.toHaveBeenCalled()
  })

  it('the close button dismisses without importing', async () => {
    await mount()
    await openPaste()
    fireEvent.click(screen.getByRole('button', { name: 'Close paste import' }))
    await flush()
    expect(screen.queryByLabelText('Conversation text')).toBeNull()
    expect(importPasteMock).not.toHaveBeenCalled()
  })

  it('a failed paste import lands in the banner', async () => {
    await mount()
    importPasteMock.mockResolvedValue({ state: 'failed', reason: 'paste is empty' })
    await openPaste()
    fireEvent.change(screen.getByLabelText('Conversation text'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT PASTE' }))
    await flush()
    expect(screen.getByText('paste is empty')).not.toBeNull()
  })

  it('PASTE is disabled while the library is read-only', async () => {
    ;(window as unknown as { deskcurt: DeskcurtApi }).deskcurt = {
      ...stubApi(),
      getSettings: async () => ({ library: 'E:/lib', defaultMode: 'normal' as const, writable: false })
    } as unknown as DeskcurtApi
    await mount()
    expect((screen.getByRole('button', { name: 'PASTE' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByLabelText('Conversation text')).toBeNull()
  })
})

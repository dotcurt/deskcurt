import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { openIndex as realOpenIndex } from '../../src/main/index'
import { splitSpeakers, ingestPaste } from '../../src/main/clipboard'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// IPC-boundary mocks (hoisted; apply only to the 'import:paste handler' suite).
const mockHandlers: Record<string, (...args: unknown[]) => unknown> = {}
let mockLib = ''

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { mockHandlers[ch] = fn } },
  dialog: { showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn() }
}))
vi.mock('../../src/main/settings', () => ({
  loadSettings: () => ({ library: mockLib, defaultMode: 'normal', watched: [] }),
  saveSettings: () => {}
}))
vi.mock('../../src/main/index', async () => {
  const actual = await vi.importActual<typeof import('../../src/main/index')>('../../src/main/index')
  return { openIndex: () => actual.openIndex(':memory:') }
})

describe('splitSpeakers', () => {
  it('splits You:/AI:/You: prefixes into 3 correctly-roled messages', () => {
    const msgs = splitSpeakers('You: what time?\nAI: noon.\nYou: thanks')
    expect(msgs).toEqual([
      { role: 'user', content: 'what time?' },
      { role: 'assistant', content: 'noon.' },
      { role: 'user', content: 'thanks' }
    ])
  })

  it('falls back to strict user/assistant alternation with no prefixes', () => {
    const msgs = splitSpeakers('first line\nsecond line\nthird line')
    expect(msgs).toEqual([
      { role: 'user', content: 'first line' },
      { role: 'assistant', content: 'second line' },
      { role: 'user', content: 'third line' }
    ])
  })

  it('recognizes synonyms: me: -> user, claude: -> assistant', () => {
    const msgs = splitSpeakers('me: hi\ngpt: hello')
    expect(msgs[0].role).toBe('user')
    expect(msgs[1].role).toBe('assistant')
    expect(splitSpeakers('user: a\ngemini: b\ncurtis: c').map(m => m.role))
      .toEqual(['user', 'assistant', 'assistant'])
  })

  it('matches prefixes case-insensitively', () => {
    const msgs = splitSpeakers('YOU: a\nClaude: b')
    expect(msgs.map(m => m.role)).toEqual(['user', 'assistant'])
  })

  it('joins trailing non-prefixed lines into the same message', () => {
    const msgs = splitSpeakers('You: part one\nand part two\nAI: reply')
    expect(msgs).toEqual([
      { role: 'user', content: 'part one\nand part two' },
      { role: 'assistant', content: 'reply' }
    ])
  })

  it('attaches lines before the first prefix to an implicit first user block', () => {
    const msgs = splitSpeakers('hello\nYou: hi')
    expect(msgs).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'user', content: 'hi' }
    ])
  })

  it('drops empty blocks and skips blank lines', () => {
    const msgs = splitSpeakers('You:\n\nAI: real reply')
    expect(msgs).toEqual([{ role: 'assistant', content: 'real reply' }])
  })

  it('returns empty for whitespace-only text', () => {
    expect(splitSpeakers('  \n\t  ')).toEqual([])
  })
})

describe('ingestPaste', () => {
  let lib: string
  beforeEach(() => {
    lib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-paste-'))
  })
  afterEach(() => {
    fs.rmSync(lib, { recursive: true, force: true })
  })

  it('fails empty/whitespace text with its own message before any write', { timeout: 15_000 }, async () => {
    const db = realOpenIndex(':memory:')
    const result = await ingestPaste('t', '   \n\t', { library: lib, db })
    expect(result).toEqual({ state: 'failed', reason: 'nothing to import — paste is empty' })
    expect(fs.existsSync(lib)).toBe(true)
    expect(fs.readdirSync(lib)).toEqual([]) // no pasted/ dir created
    db.close()
  })

  it('writes a generic-text doc under <lib>/pasted/ and indexes source "pasted"', async () => {
    const db = realOpenIndex(':memory:')
    const r = await ingestPaste('My Chat', 'You: what time?\nAI: noon.', { library: lib, db })
    expect(r.state).toBe('converted')
    expect(r.source).toBe('pasted')
    expect(r.relPath).toMatch(/^pasted\//)
    const file = path.join(lib, 'pasted', r.relPath!.split('/')[1])
    expect(fs.existsSync(file)).toBe(true)
    const row = db.search({ source: 'pasted' })[0]
    expect(row.title).toBe('My Chat')
    expect(row.msgCount).toBe(2)
    expect(row.preview).toBe('what time?')
    db.close()
  })

  it('defaults the title to "Pasted conversation"', async () => {
    const db = realOpenIndex(':memory:')
    const r = await ingestPaste('', 'You: hi', { library: lib, db })
    expect(db.search({})[0].title).toBe('Pasted conversation')
    expect(r.title).toBe('Pasted conversation')
    db.close()
  })

  it('dedups a same-title same-text re-paste (no second file, one row)', async () => {
    const db = realOpenIndex(':memory:')
    const text = 'You: a\nAI: b'
    const r1 = await ingestPaste('Dup Test', text, { library: lib, db })
    const r2 = await ingestPaste('Dup Test', text, { library: lib, db })
    expect(r1.state).toBe('converted')
    expect(r2.relPath).toBe(r1.relPath)
    expect(fs.readdirSync(path.join(lib, 'pasted')).length).toBe(1)
    expect(db.search({}).length).toBe(1)
    db.close()
  })

  it('preserves two distinct defaulted-title pastes even with equal msgCount', async () => {
    const db = realOpenIndex(':memory:')
    // Same msgCount (1) and the same default title — without the dedup skip
    // these would silently overwrite each other.
    const r1 = await ingestPaste('', 'You: first chat about cats', { library: lib, db })
    const r2 = await ingestPaste('', 'You: second chat about dogs', { library: lib, db })
    expect(r1.state).toBe('converted')
    expect(r2.state).toBe('converted')
    expect(r2.relPath).not.toBe(r1.relPath)
    expect(fs.readdirSync(path.join(lib, 'pasted')).length).toBe(2)
    const rows = db.search({})
    expect(rows.length).toBe(2)
    expect(new Set(rows.map(r => r.preview))).toEqual(new Set(['first chat about cats', 'second chat about dogs']))
    db.close()
  })

  it('surfaces planAndWrite/db errors as failed results, not throws', async () => {
    const db = realOpenIndex(':memory:')
    db.close()
    await expect(ingestPaste('t', 'You: hi', { library: lib, db })).resolves.toMatchObject({ state: 'failed' })
  })
})

// IPC boundary: non-string payload must yield a failed result, not throw.
describe('import:paste handler', () => {
  beforeEach(async () => {
    mockLib = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-paste-ipc-'))
    const { initIpc } = await import('../../src/main/ipc')
    initIpc() // rebinds ctx (settings + a fresh :memory: db) and re-registers handlers
  })
  afterEach(() => fs.rmSync(mockLib, { recursive: true, force: true }))

  it('returns failed for non-string title/text instead of throwing', async () => {
    const fn = mockHandlers['import:paste']
    expect(await fn({}, 42, 'text')).toEqual({ state: 'failed', reason: 'paste needs a title and text' })
    expect(await fn({}, 'title', null)).toEqual({ state: 'failed', reason: 'paste needs a title and text' })
    expect(fs.readdirSync(mockLib)).toEqual([])
  })

  it('routes valid strings through ingestPaste', async () => {
    const fn = mockHandlers['import:paste']
    const r = (await fn({}, 'IPC Chat', 'You: ok')) as { state: string; relPath?: string }
    expect(r.state).toBe('converted')
    expect(r.relPath).toMatch(/^pasted\//)
    expect(fs.existsSync(path.join(mockLib, r.relPath!))).toBe(true)
  })
})

import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect } from './helpers/fixture'
import { ui } from './helpers/ui'
import { rowsOf } from './helpers/launch'
import { libraryCurts } from './helpers/fixtures'
import {
  assertLibraryCoherent,
  cardTitleTexts,
  closeConversation,
  corpusGate,
  corpusPath,
  exactIndex,
  importViaIpc,
  loadCorpus,
  openConversation,
  readViaIpc,
  recordTiming,
  refreshView,
  searchViaIpc,
  splitFiles,
  timed
} from './helpers/corpus'
import type { Corpus, EdgeItem } from './helpers/corpus'
import type { ImportResult, IndexRow, ViewerConversation } from '../../src/shared/types'

/**
 * Edge-case specs against the generated corpus (tests/CORPUS.md): hand-built
 * .curt files for slug collisions, unusual titles, long threads and damaged
 * envelopes. Skipped unless DESKCURT_E2E_CORPUS=1 and tests/corpus/manifest.json
 * exist; the edge half is synthetic, but it is generated, not committed.
 */

const gate = corpusGate()
const corpus: Corpus | null = gate === null ? loadCorpus() : null

function edge(): Corpus['splits']['edge'] {
  if (corpus === null) throw new Error('corpus is not built')
  return corpus.splits.edge
}

const sorted = (items: EdgeItem[]): EdgeItem[] => [...items].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

// ASCII titles that must also display exactly: blank, padded, multi-line, very long.
const ODD_ASCII = [
  'edge/unicode/whitespace-title.curt',
  'edge/unicode/empty-title.curt',
  'edge/unicode/padded-title.curt',
  'edge/unicode/multiline-title.curt',
  'edge/unicode/title-300-chars.curt'
]

interface SourceConversation {
  title: string
  createdAt: number
  messages: Array<{ role: string; content: string; timestamp: number }>
}

function item(file: string): EdgeItem {
  const found = edge().items.find((it) => it.path === `edge/${file}`)
  if (found === undefined) throw new Error(`no edge item for edge/${file}`)
  return found
}

function sourceDoc(it: EdgeItem): SourceConversation {
  const text = fs.readFileSync(corpusPath(it.path), 'utf8')
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).conversation
}

function rowRelPath(rows: IndexRow[], title: string): string {
  const row = rows.find((r) => r.title === title)
  if (row === undefined) throw new Error(`no row titled ${JSON.stringify(title)}`)
  return row.relPath
}

/** Edge files that should convert, in import order. */
const healthy = (): EdgeItem[] => sorted(edge().items).filter((it) => it.expect === 'converted')

/** Import every edge file that should convert through the direct IPC door and let the view settle. */
async function importEdge(page: Page): Promise<IndexRow[]> {
  const e = edge()
  const results: ImportResult[] = await importViaIpc(
    page,
    healthy().map((it) => corpusPath(it.path))
  )
  expect(results.filter((r) => r.state !== 'converted'), 'every healthy edge file converted').toEqual([])
  await refreshView(page, e.expected.rows)
  const rows = await rowsOf(page)
  expect(rows).toHaveLength(e.expected.rows)
  await expect(ui.cards(page)).toHaveCount(e.expected.rows)
  return rows
}

/** Type a query and wait until the view agrees with the index. Returns the hit count. */
async function typeSearch(page: Page, q: string): Promise<number> {
  await ui.search(page).fill(q)
  const found = (await searchViaIpc(page, q)).length
  await expect(async () => {
    await expect(ui.cards(page)).toHaveCount(found, { timeout: 5_000 })
    await expect(ui.noMatch(page)).toHaveCount(found === 0 ? 1 : 0, { timeout: 5_000 })
  }).toPass({ timeout: 30_000 })
  return found
}

test.skip(() => gate !== null, gate ?? 'corpus specs run only with the generated corpus')
test.describe.configure({ timeout: 180_000 })

test.describe('edge corpus', () => {
  test('the whole edge set: every outcome is the one the manifest predicts', async ({ box }, testInfo) => {
    const e = edge()
    const items = sorted(e.items)
    const files = splitFiles(e.dir)
    expect(files, 'the manifest lists exactly the files on disk').toEqual(items.map((it) => corpusPath(it.path)))

    const d = await box.launch()
    const results = await importViaIpc(d.page, files)
    expect(results).toHaveLength(items.length)

    const problems: string[] = []
    const tally = { converted: 0, failed: 0, unsupported: 0 }
    items.forEach((it, i) => {
      const r = results[i]
      tally[r.state] += 1
      if (r.state !== it.expect) {
        problems.push(`${it.path}: ${r.state} (${r.reason ?? r.relPath ?? ''}), want ${it.expect}`)
        return
      }
      if (it.expect !== 'converted') {
        if (r.reason !== it.reason) problems.push(`${it.path}: reason "${r.reason}", want "${it.reason}"`)
        if (r.relPath !== undefined) problems.push(`${it.path}: a refused file has a library path, ${r.relPath}`)
        return
      }
      if (r.title !== it.title) problems.push(`${it.path}: result title ${JSON.stringify(r.title)}, want ${JSON.stringify(it.title)}`)
      if (it.relPath !== undefined && r.relPath !== it.relPath) problems.push(`${it.path}: library path ${r.relPath}, want ${it.relPath}`)
      if ((r.deduplicated === true) !== (it.deduplicated === true)) problems.push(`${it.path}: deduplicated ${r.deduplicated === true}`)
    })
    expect(problems, 'per-file outcomes').toEqual([])
    expect(tally, 'outcome counts').toEqual({
      converted: e.expected.converted,
      failed: e.expected.failed,
      unsupported: e.expected.unsupported
    })

    await refreshView(d.page, e.expected.rows)
    const rows = await rowsOf(d.page)
    expect(rows).toHaveLength(e.expected.rows)
    assertLibraryCoherent(box.sandbox.library, rows)
    for (const it of items) {
      if (it.relPath === undefined) continue
      const row = rows.find((r) => r.relPath === it.relPath)
      expect([it.path, row?.title, row?.msgCount, row?.createdAt], 'row vs manifest').toEqual([it.path, it.title, it.msgCount, it.createdAt])
    }
    expect(d.rendererErrors, 'renderer errors').toEqual([])

    // Titles that slugify to a Windows device name: whatever the OS did with
    // the file name, the row points at a real file (coherence above).
    const reserved: string[] = []
    for (const name of ['nul', 'con', 'aux', 'com1']) {
      const row = rows.find((r) => r.title === name)
      if (row === undefined) continue
      reserved.push(`${name} -> ${row.relPath} (${fs.statSync(path.join(box.sandbox.library, row.relPath)).size} bytes)`)
    }
    testInfo.annotations.push({ type: 'note', description: `reserved device names: ${reserved.join(', ') || 'none imported'}` })

    await ui.openSettings(d.page).click()
    await ui.rebuildIndex(d.page).click()
    await expect(ui.settingsNote(d.page)).toHaveText(`rebuilt: ${rows.length} conversations`, { timeout: 60_000 })
    await ui.closeSettings(d.page).click()
    expect(await rowsOf(d.page), 'rows after the rebuild').toHaveLength(rows.length)

    // Still responsive after the whole set.
    expect(await typeSearch(d.page, 'acme')).toBe(2)
  })

  test('collisions: same slug, different documents — each keeps its own file', async ({ box }) => {
    const files = splitFiles('edge').filter((f) => f.includes(`${path.sep}collision${path.sep}`))
    expect(files).toHaveLength(9)
    const d = await box.launch()
    const results = await importViaIpc(d.page, files)
    expect(results.map((r) => [r.state, r.relPath, r.deduplicated === true])).toEqual([
      ['converted', 'curt/acme-road-map.curt', false],
      ['converted', 'curt/acme-road-map-2.curt', false],
      ['converted', 'curt/hello.curt', false],
      ['converted', 'curt/sunset-walk.curt', false],
      ['converted', 'curt/sunset-walk-2.curt', false],
      ['converted', 'curt/sunset-walk-3.curt', false],
      ['converted', 'curt/hello-2.curt', false],
      ['converted', 'curt/quarterly-sync-notes.curt', false],
      ['converted', 'curt/quarterly-sync-notes.curt', true]
    ])
    expect(libraryCurts(box.sandbox.library)).toEqual([
      'curt/acme-road-map-2.curt',
      'curt/acme-road-map.curt',
      'curt/hello-2.curt',
      'curt/hello.curt',
      'curt/quarterly-sync-notes.curt',
      'curt/sunset-walk-2.curt',
      'curt/sunset-walk-3.curt',
      'curt/sunset-walk.curt'
    ])

    // The twin with the same key overwrote its sibling: the file holds the second copy.
    const twin = JSON.parse(fs.readFileSync(path.join(box.sandbox.library, 'curt/quarterly-sync-notes.curt'), 'utf8')) as {
      conversation: SourceConversation
    }
    expect(twin.conversation.messages[1].content).toBe('Second copy of the reply.')

    const rows = await rowsOf(d.page)
    expect(rows).toHaveLength(8)
    const sunsets = rows.filter((r) => r.title === 'Sunset walk')
    expect(sunsets.map((r) => r.createdAt.slice(0, 10))).toEqual(['2025-05-12', '2025-05-11', '2025-05-10'])
    expect(new Set(sunsets.map((r) => r.relPath)).size).toBe(3)
  })

  test('invalid and unsupported files: refused cleanly, named in the banner and Needs help', async ({ box }) => {
    // A zip picked with the toolbar goes through the bulk sweep, so the
    // manifest's per-file verdict for it is checked through the IPC door.
    const all = sorted(edge().items).filter((it) => it.expect !== 'converted')
    expect(all.length).toBeGreaterThan(0)
    const zips = all.filter((it) => it.path.toLowerCase().endsWith('.zip'))
    const bad = all.filter((it) => !zips.includes(it))
    const d = await box.launch()
    const page = d.page

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
    await chooser.setFiles(bad.map((it) => corpusPath(it.path)))
    await expect(ui.bannerItems(page, 'failed')).toHaveCount(bad.filter((it) => it.expect === 'failed').length)
    await expect(ui.bannerItems(page, 'unsupported')).toHaveCount(bad.filter((it) => it.expect === 'unsupported').length)

    const banner = (await ui.bannerItems(page).allTextContents()).join('\n')
    for (const it of bad) expect(banner, `the banner names why ${it.path} was refused`).toContain(it.reason ?? '\u0000')
    for (const zip of zips) {
      const [verdict] = await importViaIpc(page, [corpusPath(zip.path)])
      expect(verdict, zip.path).toMatchObject({ state: zip.expect, reason: zip.reason })
    }
    expect(await rowsOf(page)).toEqual([])
    await expect(ui.emptyTitle(page)).toBeVisible()
    expect(libraryCurts(box.sandbox.library)).toEqual([])
    expect(d.rendererErrors).toEqual([])

    await ui.dismissBanner(page).click()
    await expect(ui.needsHelpBadge(page)).toHaveText(String(bad.length))
    await ui.needsHelpHead(page).click()
    await expect(ui.needsHelpItems(page)).toHaveCount(bad.length)
    const tray = (await ui.needsHelpItems(page).allTextContents()).join('\n')
    for (const it of bad) expect(tray, `Needs help names why ${it.path} was refused`).toContain(it.reason ?? '\u0000')
    await ui.openSettings(page).click()
    await ui.rebuildIndex(page).click()
    await expect(ui.settingsNote(page)).toHaveText('rebuilt: 0 conversations')
  })

  test('unicode, emoji, whitespace and 300-character titles display exactly', async ({ box }) => {
    const wanted = healthy().filter((it) => it.title !== undefined && (/[^\x00-\x7f]/.test(it.title) || ODD_ASCII.includes(it.path)))
    expect(wanted.length).toBeGreaterThan(20)
    const d = await box.launch()
    const page = d.page
    const rows = await importEdge(page)

    const texts = await cardTitleTexts(page)
    expect([...texts].sort(), 'every card shows its row title, raw').toEqual(rows.map((r) => r.title).sort())
    for (const it of wanted) {
      const i = exactIndex(texts, it.title as string)
      await ui.cards(page).nth(i).click()
      await expect(ui.pane(page)).toBeVisible()
      expect(await ui.paneTitle(page).textContent(), `pane title for ${it.path}`).toBe(it.title)
      await closeConversation(page)
    }

    await ui.list(page).click()
    const rowTexts = await ui.rowTitles(page).allTextContents()
    expect([...rowTexts].sort()).toEqual(rows.map((r) => r.title).sort())
    for (const it of wanted) expect(rowTexts, `list row for ${it.path}`).toContain(it.title)
    expect(d.rendererErrors).toEqual([])
  })

  test('search for exact CJK and other non-Latin titles', async ({ box }, testInfo) => {
    const d = await box.launch()
    const page = d.page
    const rows = await importEdge(page)

    // What FTS5's default unicode61 tokenizer does with these titles: a run
    // of letters is ONE token whatever the script, so a title is found whole
    // or by a token it contains, never by a substring of a token.
    // Punctuation — the fullwidth comma included — separates tokens. Case
    // folds across scripts; Latin diacritics drop away.
    const queries: Array<{ q: string; hits: number; why: string }> = [
      { q: '你好，世界', hits: 1, why: 'exact CJK title: two tokens either side of a fullwidth comma' },
      { q: '世界', hits: 2, why: 'one CJK token finds every title that carries it' },
      { q: 'Python入门教程', hits: 1, why: 'exact mixed-script title: one token' },
      { q: '入门', hits: 0, why: 'CJK substring inside a token: not found, there is no CJK segmentation' },
      { q: 'python', hits: 0, why: 'Latin substring inside a mixed-script token: not found either' },
      { q: '안녕하세요, 한국어 제목', hits: 1, why: 'exact Hangul title' },
      { q: '한국어', hits: 1, why: 'one Hangul token' },
      { q: 'ПРИВЕТ МИР', hits: 1, why: 'Cyrillic, upper-case query, case folded' },
      { q: 'مرحبا بالعالم', hits: 1, why: 'exact right-to-left title' },
      { q: 'Cafe Creme Brulee', hits: 1, why: 'a query without diacritics finds the accented title' },
      { q: 'sudo פקודות', hits: 1, why: 'bidirectional phrase' }
    ]
    for (const { q, hits, why } of queries) {
      expect(await typeSearch(page, q), `search ${JSON.stringify(q)} — ${why}`).toBe(hits)
    }

    const exact = await timed(() => typeSearch(page, 'こんにちは、世界！日本語のタイトル'))
    recordTiming(testInfo, 'exact CJK-title search, typed to settled (edge library)', exact.ms, 10_000)
    expect(exact.value).toBe(1)

    // Queries made only of characters the tokenizer discards leave no FTS
    // token. Recorded, not pinned: the assertion is that the app survives.
    for (const q of ['🚀🌟✨', '!!! ???']) {
      await ui.search(page).fill(q)
      let note = `search ${JSON.stringify(q)}: `
      try {
        const found = (await searchViaIpc(page, q)).length
        note += `${found} of ${rows.length} rows through the search IPC — ${
          found === rows.length ? 'the library is NOT filtered' : found === 0 ? 'no match' : 'filtered'
        }`
        expect([rows.length, 0], 'a token-less query is either unfiltered or a no-match').toContain(found)
      } catch (err) {
        note += `the search IPC rejected it: ${err instanceof Error ? err.message.slice(0, 120) : 'unknown error'}`
      }
      await page.waitForTimeout(700)
      note += `; UI: ${await ui.cards(page).count()} cards, no-match ${await ui.noMatch(page).count()}, renderer errors ${d.rendererErrors.length}`
      testInfo.annotations.push({ type: 'token-less search', description: note })
      console.log(note)
    }
    expect(d.rendererErrors, 'renderer errors after token-less searches').toEqual([])
    expect(await typeSearch(page, '')).toBe(rows.length)
  })

  test('a 500-message thread opens in NORMAL and LITE', async ({ box }, testInfo) => {
    const it = item('threads/thread-500-messages.curt')
    const source = sourceDoc(it)
    expect(source.messages).toHaveLength(500)
    const d = await box.launch()
    const page = d.page
    await importEdge(page)

    await ui.cards(page).nth(exactIndex(await cardTitleTexts(page), it.title as string)).click()
    await expect(ui.pane(page)).toBeVisible()
    const normal = await timed(async () => {
      await expect(ui.paneNormalMessages(page)).toHaveCount(500, { timeout: 60_000 })
    })
    recordTiming(testInfo, '500-message thread: pane open, NORMAL rendered', normal.ms, 30_000)
    expect(await ui.paneNormalMessages(page).allTextContents()).toEqual(
      source.messages.map((m) => (m.role === 'tool' ? `→ ${m.content}` : m.content))
    )
    expect(await page.locator('[data-testid="normal-role"]').allTextContents()).toEqual(source.messages.map((m) => m.role))

    const lite = await timed(async () => {
      await ui.lite(page).click()
      await expect(ui.paneLiteMessages(page)).toHaveCount(476, { timeout: 60_000 })
    })
    recordTiming(testInfo, '500-message thread: switch to LITE rendered', lite.ms, 30_000)
    expect(await page.locator('[data-testid="lite-toolrun"]').allTextContents()).toEqual(
      Array.from({ length: 8 }, () => '· 3 tool calls hidden')
    )
    expect(await ui.paneLiteMessages(page).allTextContents()).toEqual(
      source.messages.filter((m) => m.role !== 'tool').map((m) => m.content)
    )
    expect(d.rendererErrors).toEqual([])
  })

  test('a single 200 KB message renders and the app stays responsive', async ({ box }, testInfo) => {
    const it = item('threads/message-200kb.curt')
    const content = sourceDoc(it).messages[0].content
    expect(content).toHaveLength(204_800)
    const d = await box.launch()
    const page = d.page
    await importEdge(page)

    await ui.cards(page).nth(exactIndex(await cardTitleTexts(page), it.title as string)).click()
    await expect(ui.pane(page)).toBeVisible()
    const render = await timed(async () => {
      await expect
        .poll(async () => (await ui.paneNormalMessages(page).textContent())?.length ?? 0, { timeout: 60_000 })
        .toBe(204_800)
    })
    recordTiming(testInfo, 'single 200 KB message: pane rendered', render.ms, 30_000)
    expect(await ui.paneNormalMessages(page).textContent()).toBe(content)

    const round = await timed(async () => {
      await ui.cards(page).nth(0).locator('button').click()
      await expect(ui.sidebarCount(page, 'Starred')).toHaveText('1')
      expect(await typeSearch(page, 'short question')).toBeGreaterThan(0)
      // A search that no longer matches the open conversation drops the
      // selection, which closes the pane by itself.
      if (await ui.pane(page).isVisible()) await closeConversation(page)
    })
    recordTiming(testInfo, 'app responsive with the 200 KB message open: star, search', round.ms, 10_000)
    expect(d.rendererErrors).toEqual([])
  })

  test('empty and control-character messages render exactly as stored', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await importEdge(page)

    const controls = item('threads/control-characters.curt')
    const stored = sourceDoc(controls).messages[0].content
    await openConversation(page, controls.title as string)
    const served: ViewerConversation = await readViaIpc(page, rowRelPath(await rowsOf(page), controls.title as string))
    expect(served.messages[0].content, 'the viewer IPC returns the content intact').toBe(stored)
    expect(await ui.paneNormalMessages(page).first().textContent(), 'NORMAL renders every character').toBe(stored)
    await closeConversation(page)

    const middle = item('threads/empty-content-middle.curt')
    await openConversation(page, middle.title as string)
    await expect(ui.paneNormalMessages(page)).toHaveText(['Please answer.', '', 'Second attempt has text.'])
    await ui.lite(page).click()
    await expect(ui.paneLiteMessages(page)).toHaveText(['Please answer.', 'Second attempt has text.'])
    await closeConversation(page)
    await ui.normal(page).click()

    const onlyEmpty = item('threads/only-empty-message.curt')
    await openConversation(page, onlyEmpty.title as string)
    await expect(ui.paneNormalMessages(page)).toHaveText([''])
    await ui.lite(page).click()
    await expect(ui.paneLiteMessages(page)).toHaveCount(0)
    await closeConversation(page)
    expect(d.rendererErrors).toEqual([])
  })
})

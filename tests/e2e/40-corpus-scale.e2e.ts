import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import type { Box } from './helpers/fixture'
import { ui } from './helpers/ui'
import { rowsOf } from './helpers/launch'
import type { Deskcurt } from './helpers/launch'
import { readJson } from './helpers/fixtures'
import {
  assertLibraryCoherent,
  buildGoldenLibrary,
  cardTitleTexts,
  corpusGate,
  corpusPath,
  importViaIpc,
  loadCorpus,
  mentions,
  pasteViaIpc,
  recordTiming,
  recordZipProgress,
  refreshView,
  searchViaIpc,
  splitFiles,
  switchLibrary,
  timed,
  waitForRows,
  zipProgressSeen
} from './helpers/corpus'
import type { Corpus, CorpusSplit, GoldenLibrary, SyntheticConversation } from './helpers/corpus'
import { slugify } from '../../src/main/library'
import type { ImportResult, IndexRow, Source } from '../../src/shared/types'

/**
 * Large-library specs against the generated corpus (tests/CORPUS.md).
 *
 * Every test is skipped unless DESKCURT_E2E_CORPUS=1 and
 * tests/corpus/manifest.json exist: the WildChat half is real user content
 * and is never committed, so CI runs without it.
 *
 * Timings include the harness overhead (Playwright launch, the isolation
 * checks) and whatever other Electron instances a parallel run has up.
 */

const gate = corpusGate()
const corpus: Corpus | null = gate === null ? loadCorpus() : null

function splits(): Corpus['splits'] {
  if (corpus === null) throw new Error('corpus is not built')
  return corpus.splits
}

let golden: GoldenLibrary | null = null

test.skip(() => gate !== null, gate ?? 'corpus specs run only with the generated corpus')
test.describe.configure({ timeout: 240_000 })

// The 1,000-row library is built once through the real pipeline and copied
// into each test's sandbox: the state a relaunch finds, without eight imports.
test.beforeAll(async () => {
  if (corpus !== null) golden = await buildGoldenLibrary(splits().wildchatAll.dir, 'wildchat-all')
})

test.afterAll(async () => {
  await golden?.remove()
})

async function launchGolden(box: Box): Promise<Deskcurt> {
  if (golden === null) throw new Error('the golden library was not built')
  golden.copyInto(box.sandbox.library)
  return box.launch()
}

interface SourceDoc {
  conversation: { title: string; createdAt: number; messages: unknown[] }
}

/** `promise`, or a rejection after `ms` — for a call that has no timeout of its own. */
function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms`)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}

/** Import a split through the direct IPC door into `library` and hold it to its manifest entry. */
async function importSplit(d: Deskcurt, split: CorpusSplit, library: string): Promise<{ rows: IndexRow[]; ms: number }> {
  const files = splitFiles(split.dir)
  expect(files, `${split.dir} files on disk`).toHaveLength(split.files)
  const { value: results, ms } = await timed(() => importViaIpc(d.page, files))
  expect(results, `${split.dir} results`).toHaveLength(files.length)
  expect(results.filter((r) => r.state !== 'converted'), `${split.dir}: every result converted`).toEqual([])
  const merged = results.filter((r) => r.deduplicated === true).length
  expect(merged, `${split.dir}: title-keyed merges`).toBe(split.files - split.rows)
  const rows = await rowsOf(d.page)
  expect(rows, `${split.dir} index rows`).toHaveLength(split.rows)
  assertLibraryCoherent(library, rows)
  return { rows, ms }
}

/** Every source conversation is a row with its exact title, message count and createdAt. */
function expectTitlesSurvived(files: string[], rows: IndexRow[]): void {
  const keys = new Set(rows.map((r) => `${r.title}\u0000${r.msgCount}\u0000${r.createdAt}`))
  const missing = files.filter((f) => {
    const c = readJson<SourceDoc>(f).conversation
    return !keys.has(`${c.title}\u0000${c.messages.length}\u0000${new Date(c.createdAt).toISOString()}`)
  })
  expect(missing, 'source conversations without a row').toEqual([])
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

interface NamingReport {
  nonAsciiSourceNames: number
  renamedToUntitledDate: number
  renamedWithLettersDropped: number
}

/**
 * What the app does to non-ASCII source file names: the library file is
 * named from the TITLE's slug, never from the source name. Latin letters
 * with diacritics drop out of the slug; non-Latin titles become
 * untitled-<YYYYMMDD>. Counts only — names carry real user text.
 */
function namingReport(files: string[], rows: IndexRow[]): NamingReport {
  const nonAscii = files.filter((f) => /[^\x00-\x7f]/.test(path.basename(f)))
  let untitled = 0
  const offConvention: string[] = []
  for (const f of nonAscii) {
    const c = readJson<SourceDoc>(f).conversation
    const row = rows.find((r) => r.title === c.title && r.msgCount === c.messages.length)
    if (!row) continue
    const raw = slugify(c.title)
    if (raw === 'untitled') untitled += 1
    const slug = raw === 'untitled' ? `untitled-${row.createdAt.slice(0, 10).replace(/-/g, '')}` : raw
    const base = path.posix.basename(row.relPath, '.curt')
    if (base !== slug && !new RegExp(`^${escapeRegExp(slug)}-\\d+$`).test(base)) offConvention.push(row.relPath)
  }
  expect(offConvention, 'library file names follow the slug convention').toEqual([])
  return {
    nonAsciiSourceNames: nonAscii.length,
    renamedToUntitledDate: untitled,
    renamedWithLettersDropped: nonAscii.length - untitled
  }
}

interface RowExpectation {
  source?: Source
  title: string
  msgCount: number
  createdAt: string | null
}

/** Row-level check for generated conversations: one row each, exact title, message count and createdAt. */
function rowProblems(rows: IndexRow[], want: RowExpectation[]): string[] {
  const problems: string[] = []
  for (const w of want) {
    const hits = rows.filter((r) => (w.source === undefined || r.source === w.source) && r.title === w.title)
    if (hits.length !== 1) {
      problems.push(`${JSON.stringify(w.title)}: ${hits.length} rows`)
      continue
    }
    if (hits[0].msgCount !== w.msgCount) problems.push(`${JSON.stringify(w.title)}: msgCount ${hits[0].msgCount}, want ${w.msgCount}`)
    if (w.createdAt !== null && hits[0].createdAt !== w.createdAt) {
      problems.push(`${JSON.stringify(w.title)}: createdAt ${hits[0].createdAt}, want ${w.createdAt}`)
    }
  }
  return problems
}

test.describe('large library', () => {
  test('bulk import: 1,000 .curt files through the IMPORT door', async ({ box }, testInfo) => {
    const all = splits().wildchatAll
    const files = splitFiles(all.dir)
    expect(files).toHaveLength(all.files)
    const d = await box.launch()
    let page = d.page

    // Door under measurement: the real IMPORT button with every path at once.
    // If the chooser cannot take them, restart clean and time the door the
    // renderer itself calls; the annotation says which one produced the number.
    let door = 'IMPORT button (file chooser, 1000 paths)'
    const started = performance.now()
    try {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
      await withDeadline(chooser.setFiles(files), 60_000, 'file chooser')
    } catch (e) {
      const why = e instanceof Error ? e.message.slice(0, 160) : 'unknown error'
      door = `direct IPC call — the IMPORT button did not take 1000 paths: ${why}`
      await d.relaunch()
      page = d.page
      await importViaIpc(page, files)
      await refreshView(page, all.rows)
    }
    await waitForRows(page, all.rows)
    await expect(ui.cards(page)).toHaveCount(all.rows, { timeout: 120_000 })
    const ms = performance.now() - started
    recordTiming(testInfo, 'bulk import of 1000 files + first render', ms, 120_000, `${door}; ${all.files} files, ${all.rows} rows`)

    const rows = await rowsOf(page)
    expect(rows).toHaveLength(all.rows)
    expect(rows.every((r) => r.source === 'curt')).toBe(true)
    assertLibraryCoherent(box.sandbox.library, rows)
    expect(d.rendererErrors).toEqual([])
    if (all.rows < all.files) {
      testInfo.annotations.push({
        type: 'note',
        description: `${all.files - all.rows} source files merged into existing rows (same title, message count and createdAt)`
      })
    }
  })

  test('bulk import: every one of the 1,000 pipeline results is converted (direct IPC call)', async ({}, testInfo) => {
    if (golden === null) throw new Error('the golden library was not built')
    const all = splits().wildchatAll
    const results: ImportResult[] = golden.results
    expect(results).toHaveLength(all.files)
    expect(results.filter((r) => r.state !== 'converted'), 'results that were not converted').toEqual([])
    const merged = results.filter((r) => r.deduplicated === true).length
    expect(merged, 'title-keyed merges').toBe(all.files - all.rows)
    expect(new Set(results.map((r) => r.relPath)).size, 'distinct library files').toBe(all.rows)
    recordTiming(testInfo, 'bulk import of 1000 files, pipeline only', golden.ms, 120_000, `direct IPC call; ${merged} merges`)
  })

  test('grid and list render 1,000 rows', async ({ box }, testInfo) => {
    const all = splits().wildchatAll
    const started = performance.now()
    const d = await launchGolden(box)
    const page = d.page
    await expect(ui.cards(page)).toHaveCount(all.rows, { timeout: 120_000 })
    recordTiming(testInfo, 'boot to 1000 rendered cards (launch + isolation checks included)', performance.now() - started, 60_000)

    const toList = performance.now()
    await ui.list(page).click()
    await expect(ui.rows(page)).toHaveCount(all.rows, { timeout: 60_000 })
    recordTiming(testInfo, 'switch grid to list, 1000 rows rendered', performance.now() - toList, 30_000)

    const toGrid = performance.now()
    await ui.grid(page).click()
    await expect(ui.cards(page)).toHaveCount(all.rows, { timeout: 60_000 })
    recordTiming(testInfo, 'switch list to grid, 1000 cards rendered', performance.now() - toGrid, 30_000)
    expect(await ui.cardTitles(page).count()).toBe(all.rows)
  })

  test('search over 1,000 conversations narrows, and a no-match query says so', async ({ box }, testInfo) => {
    const probe = corpus?.probes.search ?? null
    if (probe === null) throw new Error('the manifest carries no search probe')
    const d = await launchGolden(box)
    const page = d.page
    await expect(ui.cards(page)).toHaveCount(splits().wildchatAll.rows, { timeout: 60_000 })
    const rows = await rowsOf(page)
    const expected = mentions(rows, probe.term).map((r) => r.id).sort()
    expect(expected.length, `rows mentioning "${probe.term}"`).toBe(probe.matches)
    expect(expected.length).toBeGreaterThan(1)
    expect(expected.length).toBeLessThan(rows.length / 2)

    const hit = await timed(async () => {
      await ui.search(page).fill(probe.term)
      await expect(ui.cards(page)).toHaveCount(expected.length, { timeout: 30_000 })
    })
    recordTiming(
      testInfo,
      `search "${probe.term}" over 1000 (typed to settled count)`,
      hit.ms,
      10_000,
      `${rows.length} to ${expected.length} rows`
    )
    const hits = await searchViaIpc(page, probe.term)
    expect(hits.map((r) => r.id).sort()).toEqual(expected)
    for (const row of hits) expect(mentions([row], probe.term), row.relPath).toHaveLength(1)

    const miss = 'zzqxjwvv'
    expect(mentions(rows, miss), 'the no-match query is in no row').toEqual([])
    const noMatch = await timed(async () => {
      await ui.search(page).fill(miss)
      await expect(ui.noMatch(page)).toBeVisible({ timeout: 30_000 })
    })
    recordTiming(testInfo, 'no-match search over 1000 (typed to no-match state)', noMatch.ms, 10_000)
    expect(await ui.cards(page).count()).toBe(0)
  })

  test('sidebar source counts match the manifest with the synthetic corpus imported alongside', async ({ box }, testInfo) => {
    const syn = splits().synthetic
    const wildRows = splits().wildchatAll.rows
    const d = await launchGolden(box)
    const page = d.page

    const pasted = syn.conversations.filter((c) => c.source === 'pasted')
    const body = (c: SyntheticConversation): string => fs.readFileSync(corpusPath(`${syn.dir}/${c.path}`), 'utf8')
    const singleFiles = syn.conversations
      .filter((c) => c.source !== 'pasted')
      .map((c) => corpusPath(`${syn.dir}/${c.path}`))
    expect(singleFiles).toHaveLength(syn.importableFiles)

    // Two pastes take the real dialog; the rest take the IPC door it calls.
    for (const c of pasted.slice(0, 2)) {
      await ui.pasteBtn(page).click()
      await ui.pasteTitle(page).fill(c.title)
      await ui.pasteText(page).fill(body(c))
      await ui.pasteSubmit(page).click()
      await expect(ui.pasteDialog(page)).toBeHidden()
    }
    const pastedResults: ImportResult[] = []
    for (const c of pasted.slice(2)) pastedResults.push(await pasteViaIpc(page, c.title, body(c)))
    const results = [...(await importViaIpc(page, singleFiles)), ...pastedResults]
    // The two dialog pastes above are not in this list.
    expect(results).toHaveLength(syn.conversations.length - 2)
    expect(results.filter((r) => r.state !== 'converted' || r.deduplicated === true), 'every synthetic import converted once').toEqual([])

    const total = wildRows + Object.values(syn.bySource).reduce((a, b) => a + b, 0)
    await refreshView(page, total)
    const rows = await rowsOf(page)
    expect(rows).toHaveLength(total)
    expect(rowProblems(rows, syn.conversations), 'generated conversations vs index rows').toEqual([])
    // A pasted row's createdAt is stamped when the row is written, a moment
    // after its file: title and count must match, the stamp may drift.
    assertLibraryCoherent(box.sandbox.library, rows, (row) => (row.source === 'pasted' ? null : row.createdAt))

    for (const [source, count] of Object.entries(syn.bySource)) {
      const expected = source === 'curt' ? count + wildRows : count
      await expect(ui.sidebarCount(page, source), `sidebar count for ${source}`).toHaveText(String(expected))
      await ui.source(page, source).click()
      await expect(ui.cards(page), `cards for source ${source}`).toHaveCount(expected, { timeout: 30_000 })
    }
    await expect(ui.sidebarCount(page, 'All')).toHaveText(String(total))
    await ui.view(page, 'All').click()
    await expect(ui.cards(page)).toHaveCount(total, { timeout: 30_000 })

    // The company split exists on disk only: the index records the source,
    // never the company or the model.
    testInfo.annotations.push({
      type: 'note',
      description: `on-disk company split: ${Object.entries(syn.byCompany).map(([company, n]) => `${company} ${n}`).join(', ')}`
    })
    expect(d.rendererErrors).toEqual([])
  })

  test('star 3 of 1,000: the Starred view shows exactly those 3', async ({ box }) => {
    const all = splits().wildchatAll
    const d = await launchGolden(box)
    const page = d.page
    await expect(ui.cards(page)).toHaveCount(all.rows, { timeout: 60_000 })
    for (const i of [0, Math.floor(all.rows / 2), all.rows - 1]) await ui.cards(page).nth(i).locator('button').click()

    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('3')
    const starred = (await rowsOf(page)).filter((r) => r.starred)
    expect(starred.map((r) => r.id)).toHaveLength(3)
    await ui.view(page, 'Starred').click()
    await expect(ui.cards(page)).toHaveCount(3)
    expect((await cardTitleTexts(page)).sort()).toEqual(starred.map((r) => r.title).sort())
  })

  test('REBUILD INDEX on the 1,000-file library keeps stars', async ({ box }, testInfo) => {
    const all = splits().wildchatAll
    const d = await launchGolden(box)
    const page = d.page
    await expect(ui.cards(page)).toHaveCount(all.rows, { timeout: 60_000 })
    for (const i of [3, 7]) await ui.cards(page).nth(i).locator('button').click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('2')

    await ui.openSettings(page).click()
    const rebuild = await timed(async () => {
      await ui.rebuildIndex(page).click()
      await expect(ui.settingsNote(page)).toHaveText(`rebuilt: ${all.rows} conversations`, { timeout: 120_000 })
    })
    recordTiming(testInfo, 'rebuild index of 1000 conversations', rebuild.ms, 60_000)

    await ui.closeSettings(page).click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('2')
    const rows = await rowsOf(page)
    expect(rows).toHaveLength(all.rows)
    expect(rows.filter((r) => r.starred)).toHaveLength(2)
    assertLibraryCoherent(box.sandbox.library, rows)
  })

  test('relaunch with the 1,000-row library boots with every row', async ({ box }, testInfo) => {
    const all = splits().wildchatAll
    const d = await launchGolden(box)
    await expect(ui.cards(d.page)).toHaveCount(all.rows, { timeout: 60_000 })
    const before = (await rowsOf(d.page)).map((r) => r.relPath).sort()

    const relaunch = await timed(async () => {
      await d.relaunch()
      await expect(ui.cards(d.page)).toHaveCount(all.rows, { timeout: 120_000 })
    })
    recordTiming(testInfo, 'relaunch to 1000 rendered cards (launch overhead included)', relaunch.ms, 60_000)
    const rows = await rowsOf(d.page)
    expect(rows.map((r) => r.relPath).sort()).toEqual(before)
    assertLibraryCoherent(box.sandbox.library, rows)
  })
})

test.describe('bulk zip sweep', () => {
  test('a 300-conversation ChatGPT zip through IMPORT: sweep with live progress', async ({ box }, testInfo) => {
    const zip = splits().synthetic.zips['chatgpt-300.zip']
    const expected = zip.conversations ?? []
    const d = await box.launch()
    const page = d.page
    await recordZipProgress(page)

    const started = performance.now()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
    await chooser.setFiles(corpusPath(zip.path))
    await waitForRows(page, expected.length)
    await expect(ui.cards(page)).toHaveCount(expected.length, { timeout: 60_000 })
    const ms = performance.now() - started
    recordTiming(testInfo, 'zip sweep of 300 conversations through IMPORT', ms, 120_000, 'worker conversion, per-unit progress')

    const seen = await zipProgressSeen(page)
    expect(seen[seen.length - 1], 'last progress line').toEqual([expected.length, expected.length])
    expect(seen.some(([done, total]) => total > 0 && done < total), 'progress was shown mid-sweep').toBe(true)

    const rows = await rowsOf(page)
    expect(rows.every((r) => r.source === 'chatgpt')).toBe(true)
    const want: RowExpectation[] = expected.map((c) => ({ source: 'chatgpt', title: c.title, msgCount: c.msgCount, createdAt: c.createdAt }))
    expect(rowProblems(rows, want), 'zip conversations vs index rows').toEqual([])
    assertLibraryCoherent(box.sandbox.library, rows)
    expect(d.rendererErrors).toEqual([])
  })

  test('a mixed zip: every unit kind converted, the skips and failures reported', async ({ box }) => {
    const zip = splits().synthetic.zips['mixed.zip']
    const expected = zip.expected
    if (expected === undefined) throw new Error('the manifest carries no expectations for the mixed zip')
    const d = await box.launch()
    const page = d.page

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
    await chooser.setFiles(corpusPath(zip.path))
    await waitForRows(page, expected.converted)
    await expect(ui.cards(page)).toHaveCount(expected.converted, { timeout: 60_000 })
    await expect(ui.bannerItems(page, 'failed')).toHaveCount(expected.failed)
    await expect(ui.bannerItems(page, 'unsupported')).toHaveCount(expected.unsupported)

    const rows = await rowsOf(page)
    const bySource: Record<string, number> = {}
    for (const r of rows) bySource[r.source] = (bySource[r.source] ?? 0) + 1
    expect(bySource).toEqual(expected.bySource)
    assertLibraryCoherent(box.sandbox.library, rows)

    const banner = (await ui.bannerItems(page).allTextContents()).join('\n')
    for (const reason of [
      'chatgpt export entry is not a conversation object',
      'no messages found — not a conversation export',
      'plain text — use Paste import',
      'nested zip not supported'
    ]) {
      expect(banner, `banner names "${reason}"`).toContain(reason)
    }

    await ui.dismissBanner(page).click()
    await expect(ui.banner(page)).toBeHidden()
    await expect(ui.needsHelpBadge(page)).toHaveText(String(expected.failed + expected.unsupported))
    await ui.needsHelpHead(page).click()
    await expect(ui.needsHelpItems(page)).toHaveCount(expected.failed + expected.unsupported)
    expect(d.rendererErrors).toEqual([])
  })
})

test.describe('split imports', () => {
  test('by-model split: each model folder imports into its own library', async ({ box }, testInfo) => {
    const groups = splits().wildchatByModel
    expect(groups.length).toBeGreaterThan(0)
    const d = await box.launch()
    let first = true
    for (const g of groups) {
      const library = first ? box.sandbox.library : box.sandbox.dir(`library-${g.model}`)
      if (!first) await switchLibrary(d, library)
      first = false
      const { rows, ms } = await importSplit(d, g, library)
      const files = splitFiles(g.dir)
      expectTitlesSurvived(files, rows)
      recordTiming(testInfo, `import ${g.dir} (${g.files} files)`, ms, 60_000, JSON.stringify(namingReport(files, rows)))
    }
    expect(d.rendererErrors).toEqual([])
  })

  test('by-language, long-thread, large and redacted splits: counts per folder', async ({ box }, testInfo) => {
    const s = splits()
    const groups: Array<{ label: string; split: CorpusSplit }> = [
      ...s.wildchatByLanguage.map((g) => ({ label: g.language ?? 'other', split: g })),
      { label: 'long-threads', split: s.wildchatLongThreads },
      { label: 'large', split: s.wildchatLarge },
      { label: 'redacted', split: s.wildchatRedacted }
    ]
    const d = await box.launch()
    let first = true
    let totals: NamingReport = { nonAsciiSourceNames: 0, renamedToUntitledDate: 0, renamedWithLettersDropped: 0 }
    for (const g of groups) {
      const library = first ? box.sandbox.library : box.sandbox.dir(`library-${g.label.replace(/[^a-z0-9-]+/gi, '-')}`)
      if (!first) await switchLibrary(d, library)
      first = false
      const { rows, ms } = await importSplit(d, g.split, library)
      const files = splitFiles(g.split.dir)
      expectTitlesSurvived(files, rows)
      const report = namingReport(files, rows)
      totals = {
        nonAsciiSourceNames: totals.nonAsciiSourceNames + report.nonAsciiSourceNames,
        renamedToUntitledDate: totals.renamedToUntitledDate + report.renamedToUntitledDate,
        renamedWithLettersDropped: totals.renamedWithLettersDropped + report.renamedWithLettersDropped
      }
      recordTiming(testInfo, `import ${g.split.dir} (${g.split.files} files)`, ms, 60_000, g.label)
    }
    testInfo.annotations.push({ type: 'note', description: `non-ASCII source names across the splits: ${JSON.stringify(totals)}` })
    expect(d.rendererErrors).toEqual([])
  })
})

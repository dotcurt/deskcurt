import fs from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import { Deskcurt, rowsOf } from './launch'
import { ui } from './ui'
import { libraryCurts, listFiles } from './fixtures'
import { createSandbox } from './sandbox'
import type { Sandbox } from './sandbox'
import type { DeskcurtApi, ImportResult, IndexRow, Source, ViewerConversation } from '../../../src/shared/types'

/**
 * The generated corpus (tests/corpus/manifest.json + folders, built by
 * scripts/build-corpus.mjs, never committed). Everything here is read-only
 * towards the corpus: sandboxes take the copies.
 *
 * Parts of this file are spec helpers rather than corpus plumbing (timing
 * records, a direct-IPC import door, exact-title card lookup, the view
 * refresh after a direct import). They live here because the shared harness
 * files were read-only while the corpus specs were written.
 */

const CORPUS_DIR = path.resolve(__dirname, '../../corpus')
const MANIFEST = path.join(CORPUS_DIR, 'manifest.json')

export type Expect = 'converted' | 'failed' | 'unsupported'

export interface CorpusSplit {
  dir: string
  license: string
  files: number
  valid: number
  /** Index rows a sorted import leaves: title-keyed duplicates merge. */
  rows: number
  bytes: number
}

export interface ModelSplit extends CorpusSplit {
  model: string
}

export interface LanguageSplit extends CorpusSplit {
  language: string | null
}

export interface SyntheticConversation {
  path: string
  source: Source
  provider: string | null
  title: string
  msgCount: number
  createdAt: string | null
}

export interface EdgeItem {
  path: string
  expect: Expect
  reason?: string
  title?: string
  msgCount?: number
  createdAt?: string
  relPath?: string
  deduplicated?: boolean
  note?: string
}

export interface ZipExpectation {
  converted: number
  failed: number
  unsupported: number
  bySource: Record<string, number>
}

export interface Corpus {
  kind: string
  schemaVersion: number
  seed: number
  generatedAt: string
  corpusHash: string
  source: { dataset: string; converter: string; dir: string; files: number; bytes: number; license: string }
  splits: {
    wildchatAll: CorpusSplit
    wildchatByModel: ModelSplit[]
    wildchatByLanguage: LanguageSplit[]
    wildchatLongThreads: CorpusSplit & { minTurns: number }
    wildchatLarge: CorpusSplit
    wildchatRedacted: CorpusSplit
    synthetic: {
      dir: string
      bySource: Record<string, number>
      byProvider: Record<string, { dir: string; files: number; sources: string[] }>
      byCompany: Record<string, number>
      models: Record<string, number>
      importableFiles: number
      conversations: SyntheticConversation[]
      zips: Record<string, { path: string; conversations?: SyntheticConversation[]; expected?: ZipExpectation }>
    }
    edge: {
      dir: string
      files: number
      expected: { converted: number; deduplicated: number; rows: number; failed: number; unsupported: number }
      items: EdgeItem[]
      unicodeTitles: string[]
      longThread: { path: string; messages: number; tools: number; system: number }
      bigMessage: { path: string; chars: number }
    }
  }
  stats: {
    models: Record<string, number>
    providers: Record<string, number>
    languages: Record<string, number>
    turns: { min: number; median: number; p90: number; max: number; total: number }
    messages: { min: number; median: number; p90: number; max: number; total: number }
    bytes: { min: number; median: number; p90: number; max: number; total: number }
    redacted: number
    toxic: number
    nonAsciiFileNames: number
    nonLatinTitles: number
    sharedTitles: number
  }
  probes: { search: { term: string; matches: number; scope: string } | null }
}

// ---- locating the corpus ----

/** Why the corpus specs must skip, or null when they should run. */
export function corpusGate(): string | null {
  if (process.env.DESKCURT_E2E_CORPUS !== '1') {
    return 'DESKCURT_E2E_CORPUS is not 1: corpus specs run only on demand, on a machine that built the corpus'
  }
  if (!fs.existsSync(MANIFEST)) {
    return `${path.relative(process.cwd(), MANIFEST)} is missing: run node scripts/build-corpus.mjs (see tests/CORPUS.md)`
  }
  return null
}

let cached: Corpus | null = null

export function loadCorpus(): Corpus {
  if (cached) return cached
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as Corpus
  if (manifest.kind !== 'deskcurt-e2e-corpus' || manifest.schemaVersion !== 1) {
    throw new Error(`unknown corpus manifest ${MANIFEST}: kind ${manifest.kind}, schema ${manifest.schemaVersion}`)
  }
  cached = manifest
  return manifest
}

/** Absolute path of a path listed in the manifest (relative to tests/corpus). */
export function corpusPath(rel: string): string {
  return path.join(CORPUS_DIR, rel)
}

/** Absolute paths of every file under a split folder, sorted — the order the import door receives. */
export function splitFiles(dir: string): string[] {
  const abs = corpusPath(dir)
  return listFiles(abs).map((rel) => path.join(abs, rel))
}

// ---- import doors ----

/**
 * The per-file import door as the renderer calls it (detect → convert →
 * write → index, all in the real main process), minus the UI. The renderer
 * is NOT told about a direct import: call refreshView afterwards.
 */
export async function importViaIpc(page: Page, paths: string[]): Promise<ImportResult[]> {
  return page.evaluate((list) => (window as unknown as { deskcurt: DeskcurtApi }).deskcurt.importPaths(list), paths)
}

/** The paste door as the PASTE dialog calls it. */
export async function pasteViaIpc(page: Page, title: string, text: string): Promise<ImportResult> {
  return page.evaluate(([t, body]) => (window as unknown as { deskcurt: DeskcurtApi }).deskcurt.importPaste(t, body), [title, text])
}

export async function searchViaIpc(page: Page, q: string): Promise<IndexRow[]> {
  return page.evaluate((query) => (window as unknown as { deskcurt: DeskcurtApi }).deskcurt.search({ q: query }), q)
}

export async function readViaIpc(page: Page, relPath: string): Promise<ViewerConversation> {
  return page.evaluate((rel) => (window as unknown as { deskcurt: DeskcurtApi }).deskcurt.readConversation(rel), relPath)
}

/** Poll the index (not the DOM) until it holds exactly `count` rows. */
export async function waitForRows(page: Page, count: number, timeout = 60_000): Promise<void> {
  await expect.poll(async () => (await rowsOf(page)).length, { timeout, message: `index holds ${count} rows` }).toBe(count)
}

/**
 * Re-run the renderer's unfiltered fetch after a direct IPC import: leaving
 * and re-entering the All view re-runs the search effect, and the All count
 * in the sidebar tracks the unfiltered list.
 */
export async function refreshView(page: Page, expectedRows: number, timeout = 60_000): Promise<void> {
  await ui.view(page, 'Starred').click()
  await ui.view(page, 'All').click()
  await expect(ui.sidebarCount(page, 'All')).toHaveText(String(expectedRows), { timeout })
}

/** Switch the live app to another library through Settings → CHANGE (the picker is stubbed to `dir`). */
export async function switchLibrary(d: Deskcurt, dir: string): Promise<void> {
  await d.stubDesktop({ pick: dir })
  const page = d.page
  await ui.openSettings(page).click()
  await ui.changeLibrary(page).click()
  await expect(ui.settingsPath(page)).toHaveText(dir)
  await ui.closeSettings(page).click()
}

// ---- a 1,000-row library without re-importing it in every test ----

export interface GoldenLibrary {
  results: ImportResult[]
  ms: number
  rows: number
  copyInto(library: string): void
  remove(): Promise<void>
}

/**
 * Build the library once through the real pipeline (direct IPC door, app on
 * a private sandbox), close the app, and let tests copy the folder into
 * their own sandbox before launch — the same state a relaunch would find.
 */
export async function buildGoldenLibrary(dir: string, label: string): Promise<GoldenLibrary> {
  const files = splitFiles(dir)
  const sandbox: Sandbox = await createSandbox(`corpus golden ${label}`)
  const d = await Deskcurt.launch(sandbox)
  const started = performance.now()
  let results: ImportResult[] = []
  try {
    results = await importViaIpc(d.page, files)
  } finally {
    await d.close()
  }
  const ms = performance.now() - started
  const relPaths = new Set(results.filter((r) => r.state === 'converted').map((r) => r.relPath))
  return {
    results,
    ms,
    rows: relPaths.size,
    copyInto(library) {
      fs.cpSync(sandbox.library, library, { recursive: true })
    },
    remove: () => sandbox.remove()
  }
}

// ---- library truth checks ----

interface CurtOnDisk {
  conversation: { title: string; createdAt: number; messages: unknown[] }
}

/**
 * The index must describe the disk exactly: one .curt per row and no stray
 * file, and every row's title, message count and createdAt equal to what the
 * file holds. Catches a write that landed on a device, a lost overwrite, a
 * stale row. `createdAtOf` returns null for rows whose stamp is written a
 * moment after the file (pastes).
 */
export function assertLibraryCoherent(
  library: string,
  rows: IndexRow[],
  createdAtOf: (row: IndexRow) => string | null = (row) => row.createdAt
): void {
  const onDisk = libraryCurts(library)
  expect(onDisk, 'files on disk vs index rows').toEqual(rows.map((r) => r.relPath).sort())
  for (const row of rows) {
    const abs = path.join(library, row.relPath)
    expect(fs.existsSync(abs), `${row.relPath} exists in the library`).toBe(true)
    const text = fs.readFileSync(abs, 'utf8')
    const doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as CurtOnDisk
    expect([row.relPath, doc.conversation.title], 'row title vs file').toEqual([row.relPath, row.title])
    expect([row.relPath, doc.conversation.messages.length], 'row msgCount vs file').toEqual([row.relPath, row.msgCount])
    const createdAt = createdAtOf(row)
    if (createdAt !== null) {
      expect([row.relPath, new Date(doc.conversation.createdAt).toISOString()], 'row createdAt vs file').toEqual([
        row.relPath,
        createdAt
      ])
    }
  }
}

// ---- search model ----

// unicode61 tokens: runs of letters, numbers, marks and private-use characters.
const TOKEN = /[\p{L}\p{N}\p{M}\p{Co}]+/gu

/** Lowercased FTS5-unicode61-style tokens of a text. */
export function tokensOf(text: string): string[] {
  return text.toLowerCase().match(TOKEN) ?? []
}

/** Rows whose title or preview carries `term` as a whole token. */
export function mentions(rows: IndexRow[], term: string): IndexRow[] {
  return rows.filter((r) => tokensOf(`${r.title} ${r.preview}`).includes(term.toLowerCase()))
}

// ---- cards by exact title ----

/** Index of the card whose title text is exactly `title` (text nodes are compared raw). */
export function exactIndex(texts: string[], title: string): number {
  const i = texts.indexOf(title)
  expect(i, `exactly one visible item titled ${JSON.stringify(title)}`).toBeGreaterThanOrEqual(0)
  return i
}

export async function cardTitleTexts(page: Page): Promise<string[]> {
  return ui.cardTitles(page).allTextContents()
}

/** Click the card with exactly this title and wait for the reading pane. */
export async function openConversation(page: Page, title: string): Promise<void> {
  const i = exactIndex(await cardTitleTexts(page), title)
  await ui.cards(page).nth(i).click()
  await expect(ui.pane(page)).toBeVisible()
}

export async function closeConversation(page: Page): Promise<void> {
  await ui.paneClose(page).click()
  await expect(ui.pane(page)).toBeHidden()
}

// ---- zip sweep progress ----

interface SweepWindow {
  __sweep?: string[]
}

/** Record every progress line the import banner shows from here on. */
export async function recordZipProgress(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as SweepWindow
    w.__sweep = []
    const sample = (): void => {
      const line = document.querySelector('.import-progress')?.textContent
      if (line != null) (w.__sweep ??= []).push(line)
    }
    new MutationObserver(sample).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
}

/** [done, total] pairs of every progress line recorded so far. */
export async function zipProgressSeen(page: Page): Promise<Array<[number, number]>> {
  const seen = await page.evaluate(() => (window as unknown as SweepWindow).__sweep ?? [])
  const pairs: Array<[number, number]> = []
  for (const line of seen) {
    const m = /(\d+)\/(\d+)$/.exec(line)
    if (m) pairs.push([Number(m[1]), Number(m[2])])
  }
  return pairs
}

// ---- timing ----

export async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now()
  const value = await fn()
  return { value, ms: performance.now() - started }
}

/** Record a measurement in the test annotations and the console; fail only past `budget`. */
export function recordTiming(info: TestInfo, label: string, ms: number, budget: number, detail = ''): void {
  const line = `${label}: ${Math.round(ms)} ms (budget ${budget} ms${detail ? `; ${detail}` : ''})`
  info.annotations.push({ type: 'timing', description: line })
  console.log(`timing: ${line}`)
  expect(ms, `${label} took ${Math.round(ms)} ms, over its ${budget} ms budget`).toBeLessThan(budget)
}

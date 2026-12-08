import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { IndexRow } from '../../../src/shared/types'
import type { Deskcurt } from './launch'
import { ui } from './ui'
import { copyFixture, makeChatgptZip, slug, writeCurt } from './fixtures'
import type { CurtMessage, CurtSpec } from './fixtures'

/**
 * Private locators + helpers for the browse / reading-pane / persistence
 * specs. Nothing here is shared with the other spec areas; add to ui.ts
 * instead when a locator proves generally useful.
 */

export const browse = {
  selectedCard: (page: Page) => page.locator('.grid .card.selected'),
  selectedRow: (page: Page) => page.locator('.rows .row.selected'),
  cardStars: (page: Page) => page.locator('.grid .card-star'),
  rowStars: (page: Page) => page.locator('.rows .row-star'),
  starredGlyphs: (page: Page) => page.locator('.card-star.starred, .row-star.starred'),
  /** A list-view column header; the label is a substring of its text ("TITLE ↑"). */
  sortHeader: (page: Page, label: string) => page.locator('.row-head button', { hasText: label }),
  activeSidebarItem: (page: Page) => page.locator('.sidebar .sidebar-item.active'),

  paneSource: (page: Page) => page.locator('.reading-pane .reading-source'),
  paneDate: (page: Page) => page.locator('.reading-pane .reading-date'),
  paneChip: (page: Page) => page.locator('.reading-pane .reading-chip'),
  paneNote: (page: Page) => page.locator('.reading-pane .reading-note'),
  copyBtn: (page: Page) => page.getByRole('button', { name: 'COPY', exact: true }),

  normalRoles: (page: Page) => page.locator('[data-testid="normal-role"]'),
  normalTimes: (page: Page) => page.locator('[data-testid="normal-time"]'),
  liteBody: (page: Page) => page.locator('[data-testid="lite-body"]'),
  liteDays: (page: Page) => page.locator('[data-testid="lite-day"]'),
  liteMessages: (page: Page) => page.locator('[data-testid="lite-msg"]'),
  liteToolRuns: (page: Page) => page.locator('[data-testid="lite-toolrun"]')
}

// ---- fixture conversations ----

/** Noon UTC on a calendar day, as epoch ms — every timezone lands on the same local day. */
export function utcNoon(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day, 12, 0, 0)
}

export const KYOTO: CurtSpec = {
  title: 'Kyoto trip planning',
  createdAt: utcNoon(2026, 1, 5),
  messages: [
    { role: 'user', content: 'flights to kyoto in april, please compare fares' },
    { role: 'assistant', content: 'Osaka is close enough to fly into.' }
  ]
}

export const SOURDOUGH: CurtSpec = {
  title: 'Sourdough starter',
  createdAt: utcNoon(2026, 1, 6),
  messages: [
    { role: 'user', content: 'feeding schedule day 3 smells like acetone' },
    { role: 'assistant', content: 'Feed it more often.' }
  ]
}

export const RUST: CurtSpec = {
  title: 'Rust vs Go',
  createdAt: utcNoon(2026, 1, 7),
  messages: [
    { role: 'user', content: 'error handling ergonomics side by side' },
    { role: 'assistant', content: 'Go keeps it explicit.' }
  ]
}

export const KITE: CurtSpec = {
  title: 'Kite repair',
  createdAt: utcNoon(2026, 1, 8),
  messages: [
    { role: 'user', content: 'fixing a torn leading edge' },
    { role: 'assistant', content: 'Sail tape holds for a season.' }
  ]
}

export const ZEBRA: CurtSpec = {
  title: 'Zebra notes',
  createdAt: utcNoon(2026, 1, 2),
  messages: [{ role: 'user', content: 'stripes are not for hiding' }]
}

/** `count` alternating user/assistant messages — for when only the count matters. */
export function messages(count: number, prefix = 'message'): CurtMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `${prefix} ${i + 1}`
  }))
}

// ---- time formatting, as the renderer computes it (same machine, same zone) ----

/** HH:MM of an epoch-ms instant in local time (NormalBody's message time). */
export function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** "January 5" for an epoch-ms instant in the default locale (LiteBody's day header). */
export function dayLabel(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
}

// ---- getting conversations in ----

/** Dismiss the import-results banner if it is up (it covers the toolbar's right end and top-right cards). */
export async function clearBanner(page: Page): Promise<void> {
  if ((await ui.banner(page).count()) === 0) return
  // Converted entries also auto-dismiss after ~4s; either way the banner must be gone.
  await ui.dismissBanner(page).click({ timeout: 5_000 }).catch(() => undefined)
  await expect(ui.banner(page)).toHaveCount(0, { timeout: 15_000 })
}

/** Import files through the real IMPORT button and wait for `expectedCount` cards. */
export async function importFiles(d: Deskcurt, paths: string[], expectedCount: number): Promise<void> {
  const page = d.page
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
  await chooser.setFiles(paths)
  await expect(ui.cards(page)).toHaveCount(expectedCount)
  await clearBanner(page)
}

/** Write .curt fixtures into the sandbox and import them. */
export async function seed(d: Deskcurt, specs: CurtSpec[]): Promise<void> {
  const drops = d.sandbox.dir('drops')
  await importFiles(d, specs.map(s => writeCurt(drops, s)), specs.length)
}

/** A single-conversation ChatGPT export as a loose .json file (source chatgpt on import). */
export function writeChatgptExport(
  dir: string,
  conv: { title: string; createTime: number; messages: CurtMessage[] }
): string {
  const mapping: Record<string, unknown> = {}
  conv.messages.forEach((m, i) => {
    mapping[`n${i}`] = {
      message: { author: { role: m.role }, content: { parts: [m.content] }, create_time: conv.createTime + i }
    }
  })
  const dest = path.join(dir, `${slug(conv.title)}.json`)
  fs.writeFileSync(dest, JSON.stringify({ title: conv.title, create_time: conv.createTime, mapping }))
  return dest
}

export const PASTED_TITLE = 'Standup notes'
export const PASTED_TEXT = 'You: what is on the standup agenda?\nassistant: shipping the e2e suite'

/**
 * One conversation per import door, for sidebar counts: a ChatGPT zip (two
 * conversations → chatgpt), a .curt (→ curt), a Claude Code .jsonl, a claude.ai
 * export, a WildChat record, and a paste. Leaves seven cards.
 */
export async function seedMixed(d: Deskcurt): Promise<void> {
  const drops = d.sandbox.dir('drops')
  const zip = makeChatgptZip(path.join(drops, 'mixed.zip'), ['Kyoto trip planning', 'Sourdough starter'])
  await importFiles(
    d,
    [
      zip,
      writeCurt(drops, ZEBRA),
      copyFixture('sample.jsonl', drops),
      copyFixture('claudeai-export.json', drops),
      copyFixture('wildchat-record.json', drops)
    ],
    6
  )
  const page = d.page
  await ui.pasteBtn(page).click()
  await ui.pasteTitle(page).fill(PASTED_TITLE)
  await ui.pasteText(page).fill(PASTED_TEXT)
  await ui.pasteSubmit(page).click()
  await expect(ui.cards(page)).toHaveCount(7)
  await clearBanner(page)
}

// ---- index + settings ----

export function titlesOf(rows: IndexRow[]): string[] {
  return rows.map(r => r.title)
}

export function sortedTitlesOf(rows: IndexRow[]): string[] {
  return titlesOf(rows).sort()
}

export function sortedTexts(texts: string[]): string[] {
  return [...texts].sort()
}

/** Case-insensitive path comparison key (Windows temp dirs can differ in case). */
export function pathKey(p: string): string {
  const r = path.resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

// ---- renderer / main health ----

// Unpacked Electron prints its development-only security advice to the console.
const RENDERER_NOISE = [
  /^Electron Security Warning/,
  /This warning will not show up/,
  /electronjs\.org\/docs\/latest\/tutorial\/security/
]

/** renderer console.error + uncaught exceptions, minus Electron's own dev-only noise. */
export function rendererErrorsOf(d: Deskcurt): string[] {
  return d.rendererErrors.filter(e => !RENDERER_NOISE.some(re => re.test(e)))
}

/** Main-process output that means something actually broke (not a logged skip). */
export const CRASH_OUTPUT =
  /FATAL ERROR|UnhandledPromiseRejection|uncaughtException|Error occurred in handler|isn't usable\. Goodbye|crashed/

// ---- debounced search, observed from the DOM ----

/**
 * Record how many cards the grid holds after each library DOM change, so a
 * test can tell one debounced refresh (3 → 1) from per-keystroke flicker
 * (3 → 2 → 0 → 1).
 */
export async function recordCardCounts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __deskcurtCardCounts?: number[] }
    const count = (): number => document.querySelectorAll('.grid .card').length
    const log: number[] = [count()]
    w.__deskcurtCardCounts = log
    new MutationObserver(() => {
      const n = count()
      if (n !== log[log.length - 1]) log.push(n)
    }).observe(document.querySelector('.library') as HTMLElement, { childList: true, subtree: true })
  })
}

export async function cardCounts(page: Page): Promise<number[]> {
  return page.evaluate(() => (window as unknown as { __deskcurtCardCounts?: number[] }).__deskcurtCardCounts ?? [])
}

// ---- CF_HDROP ----

/** File list of a DROPFILES blob (hex) — the Windows "copy file" clipboard format. */
export function dropFiles(hex: string): string[] {
  const buf = Buffer.from(hex, 'hex')
  if (buf.length < 20) return []
  const offset = buf.readUInt32LE(0)
  return buf
    .subarray(offset)
    .toString('utf16le')
    .split('\0')
    .filter(Boolean)
}

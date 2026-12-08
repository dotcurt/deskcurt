import path from 'node:path'
import { test, expect } from './helpers/fixture'
import type { Box } from './helpers/fixture'
import type { Page } from '@playwright/test'
import { rowsOf, settingsOf } from './helpers/launch'
import { libraryCurts, readJson } from './helpers/fixtures'
import type { WatchedSettings } from '../../src/main/settings'
import { ui } from './helpers/ui'
import {
  CRASH_OUTPUT,
  KYOTO,
  RUST,
  SOURDOUGH,
  browse,
  rendererErrorsOf,
  seed,
  sortedTexts,
  titlesOf
} from './helpers/browse'

/**
 * Ship gate section 5 (persistence half): what the app keeps across a full
 * quit + relaunch (library, index, stars, settings.json) and what it treats
 * as session state (view, sort, search, selection).
 */

const TRIO = [KYOTO, SOURDOUGH, RUST]
// The index's own order (newest first).
const TRIO_ORDER = ['Rust vs Go', 'Sourdough starter', 'Kyoto trip planning']
const TITLE_ASC = ['Kyoto trip planning', 'Rust vs Go', 'Sourdough starter']
const STARRED_ORDER = ['Sourdough starter', 'Kyoto trip planning']

function settingsFile(box: Box): string {
  return path.join(box.sandbox.userData, 'settings.json')
}

async function starKyotoAndSourdough(page: Page): Promise<void> {
  await ui.star(page, 'Kyoto trip planning').click()
  await ui.star(page, 'Sourdough starter').click()
  await expect(ui.sidebarCount(page, 'Starred')).toHaveText('2')
}

function starredTitles(rows: Awaited<ReturnType<typeof rowsOf>>): string[] {
  return rows.filter(r => r.starred).map(r => r.title)
}

test.describe('persistence', () => {
  test('library, conversations, stars and the default read mode survive a relaunch', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await starKyotoAndSourdough(page)

    await ui.openSettings(page).click()
    await ui.defaultReadLite(page).click()
    await expect(ui.defaultReadLite(page)).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => readJson<WatchedSettings>(settingsFile(box)).defaultMode).toBe('lite')
    await ui.closeSettings(page).click()
    await expect(ui.lite(page)).toHaveAttribute('aria-pressed', 'true')

    await ui.search(page).fill('sourdough')
    await expect(ui.cardTitles(page)).toHaveText(['Sourdough starter'])
    const filesBefore = libraryCurts(box.sandbox.library)
    expect(filesBefore).toHaveLength(3)

    await d.relaunch()
    const next = d.page

    // library unchanged
    expect((await settingsOf(next)).library).toBe(box.sandbox.library)
    expect(await next.evaluate(() => window.deskcurt.getLibrary())).toBe(box.sandbox.library)
    expect(libraryCurts(box.sandbox.library)).toEqual(filesBefore)

    // every conversation present, stars intact
    const rows = await rowsOf(next)
    expect(rows).toHaveLength(3)
    expect(sortedTexts(titlesOf(rows))).toEqual(sortedTexts(TRIO_ORDER))
    expect(starredTitles(rows)).toEqual(STARRED_ORDER)

    // LITE is the active read mode on boot
    await expect(ui.lite(next)).toHaveAttribute('aria-pressed', 'true')
    await expect(ui.normal(next)).toHaveAttribute('aria-pressed', 'false')
    await ui.card(next, 'Kyoto trip planning').click()
    await expect(browse.liteMessages(next)).toHaveCount(2)
    await expect(ui.paneNormalMessages(next)).toHaveCount(0)

    // the Starred view still lists them
    await ui.view(next, 'Starred').click()
    await expect(ui.cardTitles(next)).toHaveText(STARRED_ORDER)
    await expect(ui.sidebarCount(next, 'Starred')).toHaveText('2')

    // settings.json on disk matches
    expect(readJson<WatchedSettings>(settingsFile(box))).toEqual({
      library: box.sandbox.library,
      defaultMode: 'lite',
      watched: []
    })
  })

  test('view mode, sort, search text and selection are session state and reset on relaunch', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.list(page).click()
    await browse.sortHeader(page, 'TITLE').click()
    await expect(ui.rowTitles(page)).toHaveText(TITLE_ASC)
    await ui.row(page, 'Kyoto trip planning').click()
    await expect(ui.paneTitle(page)).toHaveText('Kyoto trip planning')
    await ui.search(page).fill('starter')
    await expect(ui.search(page)).toHaveValue('starter')
    await expect(ui.rowTitles(page)).toHaveText(['Sourdough starter'])
    await expect(browse.sortHeader(page, 'TITLE')).toHaveText('TITLE ↑')

    await d.relaunch()
    const next = d.page

    await expect(ui.grid(next)).toHaveAttribute('aria-pressed', 'true')
    await expect(ui.list(next)).toHaveAttribute('aria-pressed', 'false')
    await expect(ui.search(next)).toHaveValue('')
    await expect(browse.selectedCard(next)).toHaveCount(0)
    await expect(ui.pane(next)).toHaveCount(0)
    await expect(ui.cardTitles(next)).toHaveText(TRIO_ORDER)
    await ui.list(next).click()
    await expect(browse.sortHeader(next, 'DATE')).toHaveText('DATE ↓')
    await expect(ui.rowTitles(next)).toHaveText(TRIO_ORDER)
  })

  test('a star survives Settings → REBUILD INDEX', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.star(page, 'Kyoto trip planning').click()
    await expect.poll(() => rowsOf(page).then(starredTitles)).toEqual(['Kyoto trip planning'])

    await ui.openSettings(page).click()
    await ui.rebuildIndex(page).click()
    await expect(ui.settingsNote(page)).toHaveText('rebuilt: 3 conversations')
    await ui.closeSettings(page).click()

    const rows = await rowsOf(page)
    expect(rows).toHaveLength(3)
    expect(starredTitles(rows)).toEqual(['Kyoto trip planning'])
    await expect(browse.starredGlyphs(page)).toHaveText(['★'])
    await ui.view(page, 'Starred').click()
    await expect(ui.cardTitles(page)).toHaveText(['Kyoto trip planning'])
  })

  test('starring after REBUILD INDEX stars the conversation that was clicked', async ({ box }) => {
    test.fixme(
      true,
      'BUG (found by reading the code, not executed): REBUILD INDEX reassigns row ids but the renderer keeps its old rows, so a star click lands on a different conversation (index.ts rebuild + App.tsx toggleStar)'
    )
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.openSettings(page).click()
    await ui.rebuildIndex(page).click()
    await expect(ui.settingsNote(page)).toHaveText('rebuilt: 3 conversations')
    await ui.closeSettings(page).click()

    await ui.star(page, 'Sourdough starter').click()
    await expect(ui.star(page, 'Sourdough starter', true)).toBeVisible()
    await expect.poll(() => rowsOf(page).then(starredTitles)).toEqual(['Sourdough starter'])
  })

  test('a relaunch leaves no renderer errors and no main-process crash output', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.paneNormalMessages(page)).toHaveCount(2)
    await ui.star(page, 'Rust vs Go').click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('1')

    await d.relaunch()
    await expect(ui.cardTitles(d.page)).toHaveText(TRIO_ORDER)

    expect(rendererErrorsOf(d)).toEqual([])
    expect(d.mainOutput).not.toMatch(CRASH_OUTPUT)
    expect(d.app.process().exitCode).toBeNull()
    expect(d.app.windows()).toHaveLength(1)
  })
})

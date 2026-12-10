import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import type { Box } from './helpers/fixture'
import { ui } from './helpers/ui'
import { rowsOf, settingsOf } from './helpers/launch'
import type { Deskcurt } from './helpers/launch'
import { libraryCurts, readJson, writeCurt } from './helpers/fixtures'
import { countPicks, dropVirtualFiles, expectClean, importWithToolbar, libraryFiles } from './helpers/first-run-import'

const settingsFile = (box: Box): string => path.join(box.sandbox.userData, 'settings.json')

/**
 * A configured library whose path cannot exist: a file sits where the
 * library's parent folder should be, so nothing can be created there.
 */
async function launchOnDeadLibrary(box: Box): Promise<{ d: Deskcurt; dead: string }> {
  fs.writeFileSync(path.join(box.sandbox.root, 'moved-away'), 'not a folder')
  const dead = path.join(box.sandbox.root, 'moved-away', 'library')
  const d = await box.launch({ settings: { library: dead } })
  return { d, dead }
}

/**
 * CHANGE to an existing folder (the picker is stubbed to answer with it):
 * the read-only state lifts, imports are enabled, and the pick is persisted.
 */
async function changeToGoodLibrary(d: Deskcurt, box: Box, good: string): Promise<void> {
  const page = d.page
  await ui.openSettings(page).click()
  await d.stubDesktop({ pick: good })
  await ui.changeLibrary(page).click()
  await expect(ui.settingsNote(page)).toHaveText('library switched')
  await expect(ui.settingsPath(page)).toHaveText(good)
  expect(readJson<{ library: string }>(settingsFile(box)).library).toBe(good)
  expect(fs.existsSync(path.join(good, '.deskcurt', 'index.db'))).toBe(true)

  await ui.closeSettings(page).click()
  await expect(ui.readOnlyBanner(page)).toHaveCount(0)
  await expect(ui.importBtn(page)).toBeEnabled()
  await expect(ui.pasteBtn(page)).toBeEnabled()
  expect(await settingsOf(page)).toEqual({ library: good, defaultMode: 'normal', writable: true })
}

test.describe('first run', () => {
  test('a true first run shows the empty-library pitch with nothing to browse', async ({ box }) => {
    const d = await box.launch({ settings: undefined })
    const page = d.page

    await expect(ui.emptyTitle(page)).toBeVisible()
    await expect(page.locator('.empty')).toContainText('every conversation becomes a .curt file you own')
    await expect(page.locator('.empty-hint')).toHaveText(/DROP FILES ANYWHERE . OR CLICK TO BROWSE/)
    expect(await rowsOf(page)).toEqual([])
    await expect(ui.sidebarCount(page, 'All')).toHaveText('0')
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('0')
    await expect(ui.sidebar(page).getByText('SOURCES')).toBeVisible()
    await expect(ui.sidebar(page).locator('.sidebar-item')).toHaveCount(2)
    expect(fs.existsSync(settingsFile(box))).toBe(false)
    expect(await settingsOf(page)).toEqual({ library: box.sandbox.library, defaultMode: 'normal', writable: true })
    expectClean(d)
  })

  test('launching with defaultMode lite starts with LITE pressed', async ({ box }) => {
    const d = await box.launch({ settings: { defaultMode: 'lite' } })

    await expect(ui.lite(d.page)).toHaveAttribute('aria-pressed', 'true')
    await expect(ui.normal(d.page)).toHaveAttribute('aria-pressed', 'false')
    await expect(ui.grid(d.page)).toHaveAttribute('aria-pressed', 'true')
    expectClean(d)
  })
})

test.describe('changing the library', () => {
  test('cancelling the CHANGE dialog keeps the current library and settings.json untouched', async ({ box }) => {
    const d = await box.launch({ settings: {} })
    const page = d.page
    const before = fs.readFileSync(settingsFile(box), 'utf8')
    const picks = await countPicks(d)

    await ui.openSettings(page).click()
    await expect(ui.settingsPath(page)).toHaveText(box.sandbox.library)
    await ui.changeLibrary(page).click()
    await expect.poll(() => picks()).toBe(1)

    await expect(ui.settingsPath(page)).toHaveText(box.sandbox.library)
    await expect(ui.settingsNote(page)).toHaveCount(0)
    expect(fs.readFileSync(settingsFile(box), 'utf8')).toBe(before)
    expect(await settingsOf(page)).toEqual({ library: box.sandbox.library, defaultMode: 'normal', writable: true })
    await expect(ui.closeSettings(page)).toBeVisible()
    expectClean(d)
  })

  test('CHANGE switches to the picked folder, persists it and resets the view', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    await importWithToolbar(page, [writeCurt(drops, { title: 'Alpha card' }), writeCurt(drops, { title: 'Beta card' })])
    await expect(ui.cards(page)).toHaveCount(2)

    await ui.search(page).fill('Alpha')
    await ui.source(page, 'curt').click()
    await expect(ui.cards(page)).toHaveCount(1)
    await ui.card(page, 'Alpha card').locator('.card-title').click()
    await expect(ui.pane(page)).toBeVisible()

    const other = box.sandbox.dir('other-library')
    await ui.openSettings(page).click()
    await d.stubDesktop({ pick: other })
    await ui.changeLibrary(page).click()
    await expect(ui.settingsNote(page)).toHaveText('library switched')
    await expect(ui.settingsPath(page)).toHaveText(other)
    expect(readJson<{ library: string }>(settingsFile(box)).library).toBe(other)
    expect(fs.existsSync(path.join(other, '.deskcurt', 'index.db'))).toBe(true)

    await ui.closeSettings(page).click()
    await expect(ui.search(page)).toHaveValue('')
    await expect(ui.emptyTitle(page)).toBeVisible()
    await expect(ui.noMatch(page)).toHaveCount(0)
    await expect(ui.pane(page)).toHaveCount(0)
    await expect(ui.view(page, 'All')).toHaveClass(/active/)
    await expect(ui.sidebar(page).locator('.sidebar-item')).toHaveCount(2)
    expect(await rowsOf(page)).toEqual([])

    // Imports now land in the new library; the old one is left alone.
    await importWithToolbar(page, [path.join(drops, 'alpha-card.curt')])
    await expect(ui.card(page, 'Alpha card')).toBeVisible()
    await expect(ui.cards(page)).toHaveCount(1)
    await expect(ui.sidebarCount(page, 'curt')).toHaveText('1')
    await expect(ui.source(page, 'curt')).not.toHaveClass(/active/)
    expect(libraryCurts(other)).toEqual(['curt/alpha-card.curt'])
    expect(libraryCurts(box.sandbox.library)).toEqual(['curt/alpha-card.curt', 'curt/beta-card.curt'])

    await d.relaunch()
    expect((await settingsOf(d.page)).library).toBe(other)
    await expect(ui.cards(d.page)).toHaveCount(1)
    expectClean(d)
  })

  test('CHANGE to a folder that cannot be opened as a library says so and keeps the current one', async ({ box }) => {
    const d = await box.launch({ settings: {} })
    const page = d.page
    await importWithToolbar(page, [writeCurt(box.sandbox.dir('drops'), { title: 'Still here' })])
    await expect(ui.card(page, 'Still here')).toBeVisible()
    const before = fs.readFileSync(settingsFile(box), 'utf8')

    // A file sits where the folder's .deskcurt index folder would be created.
    const blocked = box.sandbox.dir('blocked')
    fs.writeFileSync(path.join(blocked, '.deskcurt'), 'not a folder')

    await ui.openSettings(page).click()
    await d.stubDesktop({ pick: blocked })
    await ui.changeLibrary(page).click()

    await expect(ui.libraryError(page)).toHaveText('folder could not be opened as a library')
    await expect(ui.settingsPath(page)).toHaveText(box.sandbox.library)
    await expect(ui.settingsNote(page)).toHaveCount(0)
    expect(fs.readFileSync(settingsFile(box), 'utf8')).toBe(before)
    expect(fs.readFileSync(path.join(blocked, '.deskcurt'), 'utf8')).toBe('not a folder')

    await ui.closeSettings(page).click()
    await expect(ui.card(page, 'Still here')).toBeVisible()
    expect(await settingsOf(page)).toEqual({ library: box.sandbox.library, defaultMode: 'normal', writable: true })
    expectClean(d)
  })
})

test.describe('library that cannot be opened', () => {
  test('the app starts in read-only mode: banner, IMPORT and PASTE disabled, configured path kept', async ({ box }) => {
    const { d, dead } = await launchOnDeadLibrary(box)
    const page = d.page
    const before = fs.readFileSync(settingsFile(box), 'utf8')

    await expect(ui.readOnlyBanner(page)).toHaveText(/library is read-only . imports disabled/)
    await expect(ui.importBtn(page)).toBeDisabled()
    await expect(ui.pasteBtn(page)).toBeDisabled()
    await expect(ui.importBtn(page)).toHaveAttribute('title', /library is read-only/)
    expect(await settingsOf(page)).toEqual({ library: dead, defaultMode: 'normal', writable: false })
    expect(fs.readFileSync(settingsFile(box), 'utf8')).toBe(before)
    expect(fs.existsSync(dead)).toBe(false)
    expect(await rowsOf(page)).toEqual([])
    expectClean(d)
  })

  test('the configured path is not replaced on disk by a relaunch', async ({ box }) => {
    const { d, dead } = await launchOnDeadLibrary(box)
    const before = fs.readFileSync(settingsFile(box), 'utf8')

    await d.relaunch()

    expect(fs.readFileSync(settingsFile(box), 'utf8')).toBe(before)
    expect((await settingsOf(d.page)).library).toBe(dead)
    await expect(ui.readOnlyBanner(d.page)).toBeVisible()
    expect(fs.existsSync(dead)).toBe(false)
    expectClean(d)
  })

  test('while read-only the file input and the drop target do nothing', async ({ box }) => {
    const { d, dead } = await launchOnDeadLibrary(box)
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const good = writeCurt(drops, { title: 'Ignored while read-only' })

    await page.locator('input[type="file"]').setInputFiles(good)
    await dropVirtualFiles(page, ['dropped.curt'])
    // Negative check: an unguarded door would have bannered by now.
    await page.waitForTimeout(1000)

    await expect(ui.banner(page)).toHaveCount(0)
    await expect(ui.needsHelp(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expect(fs.existsSync(dead)).toBe(false)
    expectClean(d)
  })

  test('CHANGE to a good folder restores imports', async ({ box }) => {
    const { d, dead } = await launchOnDeadLibrary(box)
    const good = box.sandbox.dir('good-library')

    await ui.openSettings(d.page).click()
    await expect(ui.settingsPath(d.page)).toHaveText(dead)
    await d.stubDesktop({ pick: good })
    await ui.changeLibrary(d.page).click()
    await expect(ui.settingsNote(d.page)).toHaveText('library switched')
    await expect(ui.settingsPath(d.page)).toHaveText(good)
    expect(readJson<{ library: string }>(settingsFile(box)).library).toBe(good)
    expect(fs.existsSync(path.join(good, '.deskcurt', 'index.db'))).toBe(true)

    await ui.closeSettings(d.page).click()
    await expect(ui.readOnlyBanner(d.page)).toHaveCount(0)
    await expect(ui.importBtn(d.page)).toBeEnabled()
    await expect(ui.pasteBtn(d.page)).toBeEnabled()
    expect(await settingsOf(d.page)).toEqual({ library: good, defaultMode: 'normal', writable: true })

    const drops = box.sandbox.dir('drops')
    await importWithToolbar(d.page, [writeCurt(drops, { title: 'Imports again' })])
    await expect(ui.card(d.page, 'Imports again')).toBeVisible()
    expect(libraryCurts(good)).toEqual(['curt/imports-again.curt'])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('a configured library folder that was deleted is not recreated and shows the read-only banner', async ({ box }) => {
    // Point the library at a folder, quit, delete it, launch: launch() writes
    // the settings, so the folder only has to be absent when the app starts.
    const dead = path.join(box.sandbox.root, 'deleted-library')
    const d = await box.launch({ settings: { library: dead } })
    const page = d.page
    const before = fs.readFileSync(settingsFile(box), 'utf8')

    await expect(ui.readOnlyBanner(page)).toHaveText(/library is read-only . imports disabled/)
    await expect(ui.importBtn(page)).toBeDisabled()
    await expect(ui.pasteBtn(page)).toBeDisabled()
    expect(await settingsOf(page)).toEqual({ library: dead, defaultMode: 'normal', writable: false })
    expect(fs.readFileSync(settingsFile(box), 'utf8')).toBe(before)
    expect(fs.existsSync(dead)).toBe(false)
    // The default library is served in-session: empty, no crash.
    expect(fs.existsSync(path.join(box.sandbox.library, '.deskcurt', 'index.db'))).toBe(true)
    expect(await rowsOf(page)).toEqual([])
    await expect(ui.emptyTitle(page)).toBeVisible()
    expectClean(d)

    const good = box.sandbox.dir('good-library')
    await changeToGoodLibrary(d, box, good)
    await importWithToolbar(page, [writeCurt(box.sandbox.dir('drops'), { title: 'Imports again' })])
    await expect(ui.card(page, 'Imports again')).toBeVisible()
    expect(libraryCurts(good)).toEqual(['curt/imports-again.curt'])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expect(fs.existsSync(dead)).toBe(false)
    expectClean(d)
  })

  test('a configured library path that is a regular file shows the read-only banner', async ({ box }) => {
    const blocker = path.join(box.sandbox.root, 'not-a-folder')
    fs.writeFileSync(blocker, 'this is a file, not a library folder')
    const d = await box.launch({ settings: { library: blocker } })
    const page = d.page
    const before = fs.readFileSync(settingsFile(box), 'utf8')

    await expect(ui.readOnlyBanner(page)).toHaveText(/library is read-only . imports disabled/)
    await expect(ui.importBtn(page)).toBeDisabled()
    await expect(ui.pasteBtn(page)).toBeDisabled()
    expect(await settingsOf(page)).toEqual({ library: blocker, defaultMode: 'normal', writable: false })
    expect(fs.readFileSync(settingsFile(box), 'utf8')).toBe(before)
    expect(fs.readFileSync(blocker, 'utf8')).toBe('this is a file, not a library folder')
    // The default library is served, but nothing may land in it: the user
    // never chose it.
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expect(await rowsOf(page)).toEqual([])
    expectClean(d)

    const good = box.sandbox.dir('good-library')
    await changeToGoodLibrary(d, box, good)
    await importWithToolbar(page, [writeCurt(box.sandbox.dir('drops'), { title: 'Imports again' })])
    await expect(ui.card(page, 'Imports again')).toBeVisible()
    expect(libraryCurts(good)).toEqual(['curt/imports-again.curt'])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })
})

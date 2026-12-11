import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import type { Box } from './helpers/fixture'
import { rowsOf } from './helpers/launch'
import { copyFixture, libraryCurts, listFiles, makeChatgptZip, writeCurt } from './helpers/fixtures'
import {
  activeDot,
  addWatchFolder,
  expectStays,
  persistedSettings,
  recreateFolder,
  titlesOf,
  watchList
} from './helpers/watch-rebuild'
import { ui } from './helpers/ui'

/**
 * Watch folders (ship gate 8): a folder added in Settings ingests what a
 * sync client drops into it, survives a relaunch, and follows a library
 * switch. Ingestion is read from the index in most tests; the card itself is
 * asserted in the "shows up as a card" test.
 */

// chokidar waits ~600ms (awaitWriteFinish) before reporting a drop; the
// absence windows run several times longer than any real ingest takes.
const INGEST_TIMEOUT = 8_000

test.describe('watch folders', () => {
  test('adding a folder in Settings lists it with an active dot, persists it, and auto-ingests a dropped .curt', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const watch = box.sandbox.dir('watch')

    await addWatchFolder(page, watch)
    expect(await watchList(page)).toEqual([{ path: watch, active: true }])
    expect(persistedSettings(box.sandbox.userData).watched).toEqual([watch])
    await ui.closeSettings(page).click()

    writeCurt(watch, { title: 'Dropped into the watched folder' }, 'dropped.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Dropped into the watched folder'])
    expect(libraryCurts(box.sandbox.library)).toEqual(['curt/dropped-into-the-watched-folder.curt'])
    expect(listFiles(watch)).toEqual(['dropped.curt'])
  })

  test('a dropped file shows up as a card without any click', async ({ box }) => {
    const d = await box.launch({ settings: { watched: [box.sandbox.dir('watch')] } })
    const page = d.page

    writeCurt(box.sandbox.dir('watch'), { title: 'Watched and visible' }, 'visible.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Watched and visible'])
    await expect(ui.card(page, 'Watched and visible')).toBeVisible()
  })

  test('an empty or blank path does nothing', async ({ box }) => {
    const d = await box.launch({ settings: {} })
    const page = d.page
    await ui.openSettings(page).click()

    await ui.watchAdd(page).click()
    await expect(ui.watchEmpty(page)).toBeVisible()
    await expect(ui.watchError(page)).toHaveCount(0)

    await ui.watchInput(page).fill('   ')
    await ui.watchAdd(page).click()
    await expect(ui.watchInput(page)).toHaveValue('   ')
    await expect(ui.watchError(page)).toHaveCount(0)

    expect(persistedSettings(box.sandbox.userData).watched).toEqual([])
    expect(await watchList(page)).toEqual([])
  })

  const rejections: Array<[string, (box: Box) => string, string]> = [
    ['a relative path', () => 'relative/folder', 'watch folder must be an absolute path'],
    [
      'a folder that does not exist',
      box => path.join(box.sandbox.root, 'no-such-folder'),
      'watch folder does not exist or is not a directory'
    ],
    [
      'a file instead of a folder',
      box => writeCurt(box.sandbox.dir('drops'), { title: 'Not a folder' }, 'blocker.curt'),
      'watch folder does not exist or is not a directory'
    ]
  ]
  for (const [what, inputOf, message] of rejections) {
    test(`adding ${what} is rejected and nothing is persisted`, async ({ box }) => {
      const input = inputOf(box)
      const d = await box.launch({ settings: {} })
      const page = d.page

      await ui.openSettings(page).click()
      await ui.watchInput(page).fill(input)
      await ui.watchAdd(page).click()

      // Exactly the handler's message: Electron's IPC wrapper is stripped.
      await expect(ui.watchError(page)).toHaveText(message)
      await expect(ui.watchInput(page)).toHaveValue(input)
      await expect(ui.watchEmpty(page)).toBeVisible()
      expect(persistedSettings(box.sandbox.userData).watched).toEqual([])
      expect(await watchList(page)).toEqual([])
    })
  }

  test('removing a watch folder drops it from the list and the settings file, and later drops are not ingested', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page
    writeCurt(watch, { title: 'Ingested while watched' }, 'one.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Ingested while watched'])

    await ui.openSettings(page).click()
    await ui.watchRemove(page, watch).click()
    await expect(ui.watchEmpty(page)).toBeVisible()
    expect(await watchList(page)).toEqual([])
    expect(persistedSettings(box.sandbox.userData).watched).toEqual([])
    await ui.closeSettings(page).click()

    writeCurt(watch, { title: 'Dropped after removing the watch' }, 'two.curt')
    await expectStays(() => titlesOf(page), ['Ingested while watched'])
  })

  test('a watched folder survives a relaunch and ingests again', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch()
    await addWatchFolder(d.page, watch)
    await ui.closeSettings(d.page).click()

    await d.relaunch()
    const page = d.page
    expect(await watchList(page)).toEqual([{ path: watch, active: true }])

    writeCurt(watch, { title: 'Dropped after the relaunch' }, 'after-relaunch.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Dropped after the relaunch'])
  })

  test('a folder deleted while the app was closed is listed inactive, and re-adding the recreated folder watches it again', async ({ box }) => {
    const gone = box.sandbox.dir('gone')
    const first = await box.launch({ settings: { watched: [gone] } })
    writeCurt(gone, { title: 'Ingested before the folder vanished' }, 'before.curt')
    await expect.poll(() => titlesOf(first.page), { timeout: INGEST_TIMEOUT }).toEqual([
      'Ingested before the folder vanished'
    ])
    await first.close()
    fs.rmSync(gone, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

    const d = await box.launch()
    const page = d.page
    await ui.openSettings(page).click()
    await expect(ui.watchRowOff(page, gone)).toBeVisible()
    expect(await watchList(page)).toEqual([{ path: gone, active: false }])
    expect(persistedSettings(box.sandbox.userData).watched).toEqual([gone])

    await recreateFolder(gone)
    await ui.watchInput(page).fill(gone)
    await ui.watchAdd(page).click()
    await expect(activeDot(page, gone)).toBeVisible()
    await expect(ui.watchRowOff(page, gone)).toHaveCount(0)
    expect(await watchList(page)).toEqual([{ path: gone, active: true }])
    await ui.closeSettings(page).click()

    writeCurt(gone, { title: 'Dropped after the folder came back' }, 'back.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual([
      'Ingested before the folder vanished',
      'Dropped after the folder came back'
    ])
  })

  test('a folder deleted while the app is running goes inactive, and re-adding the recreated folder revives it', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page

    fs.rmSync(watch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    await expect.poll(() => watchList(page)).toEqual([{ path: watch, active: false }])

    await recreateFolder(watch)
    await ui.openSettings(page).click()
    await expect(ui.watchRowOff(page, watch)).toBeVisible()
    await ui.watchInput(page).fill(watch)
    await ui.watchAdd(page).click()
    await expect(activeDot(page, watch)).toBeVisible()
    await ui.closeSettings(page).click()

    writeCurt(watch, { title: 'Dropped after the folder came back mid-session' }, 'back.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual([
      'Dropped after the folder came back mid-session'
    ])
  })

  test('re-dropping a file that was already ingested does not create a second row', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page
    const dropped = writeCurt(watch, { title: 'Synced twice' }, 'sync.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Synced twice'])
    const [row] = await rowsOf(page)
    const inLibrary = path.join(box.sandbox.library, ...row.relPath.split('/'))
    const writtenAt = fs.statSync(inLibrary).mtimeMs

    fs.rmSync(dropped)
    writeCurt(watch, { title: 'Synced twice' }, 'sync.curt')
    await expectStays(() => titlesOf(page), ['Synced twice'])
    expect(fs.statSync(inLibrary).mtimeMs).toBe(writtenAt)
    expect(libraryCurts(box.sandbox.library)).toEqual(['curt/synced-twice.curt'])
  })

  test('the same conversation dropped under a second file name dedups onto the existing row', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page
    copyFixture('real.curt', watch, 'one.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Basic conversation'])

    copyFixture('real.curt', watch, 'two.curt')
    await expectStays(() => titlesOf(page), ['Basic conversation'])
    expect(libraryCurts(box.sandbox.library)).toEqual(['curt/basic-conversation.curt'])
  })

  test('switching the library re-registers the watchers against the new library', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const other = box.sandbox.dir('other-library')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page

    await d.stubDesktop({ pick: other })
    await ui.openSettings(page).click()
    await ui.changeLibrary(page).click()
    await expect(ui.settingsNote(page)).toHaveText('library switched')
    await expect(ui.settingsPath(page)).toHaveText(other)
    expect(await watchList(page)).toEqual([{ path: watch, active: true }])
    expect(persistedSettings(box.sandbox.userData).library).toBe(other)
    await ui.closeSettings(page).click()

    writeCurt(watch, { title: 'Ingested into the new library' }, 'after-switch.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Ingested into the new library'])
    expect(libraryCurts(other)).toEqual(['curt/ingested-into-the-new-library.curt'])
    expect(libraryCurts(box.sandbox.library)).toEqual([])
  })

  test('a switch that is refused leaves the watchers on the current library', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page
    // A file sits where the picked folder's .deskcurt index folder would be created.
    const blocked = box.sandbox.dir('blocked')
    fs.writeFileSync(path.join(blocked, '.deskcurt'), 'not a folder')

    await d.stubDesktop({ pick: blocked })
    await ui.openSettings(page).click()
    await ui.changeLibrary(page).click()
    await expect(ui.libraryError(page)).toHaveText('folder could not be opened as a library')
    expect(await watchList(page)).toEqual([{ path: watch, active: true }])
    await ui.closeSettings(page).click()

    writeCurt(watch, { title: 'Ingested after a refused switch' }, 'after-refused-switch.curt')
    await expect.poll(() => titlesOf(page), { timeout: INGEST_TIMEOUT }).toEqual(['Ingested after a refused switch'])
    expect(libraryCurts(box.sandbox.library)).toEqual(['curt/ingested-after-a-refused-switch.curt'])
  })

  test('a zip dropped into a watched folder is not ingested, and main says why', async ({ box }) => {
    const watch = box.sandbox.dir('watch')
    const d = await box.launch({ settings: { watched: [watch] } })
    const page = d.page

    makeChatgptZip(path.join(watch, 'export.zip'), ['Kyoto trip planning'])
    await expect.poll(() => d.mainOutput).toContain('ZIPs go through bulk import')
    await expectStays(() => titlesOf(page), [])
    expect(libraryCurts(box.sandbox.library)).toEqual([])
    expect(d.page.isClosed()).toBe(false)
  })
})

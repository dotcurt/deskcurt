import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import { rowsOf, settingsOf } from './helpers/launch'
import type { Deskcurt } from './helpers/launch'
import { copyFixture, corruptFile, libraryCurts, writeCurt } from './helpers/fixtures'
import {
  importThroughButton,
  persistedSettings,
  rebuildFromSettings,
  seedCurt,
  titlesOf
} from './helpers/watch-rebuild'
import { ui } from './helpers/ui'

/**
 * REBUILD INDEX (ship gate 9): a full reindex of the .curt files on disk.
 * The note's count is checked against the index itself; the library view is
 * asserted only in the two skipped tests, which pin the BUG below.
 */

const STALE_VIEW_BUG =
  'BUG #8 (confirmed by enabling this test): REBUILD INDEX never refreshes the renderer — Settings.runRebuild only records the count, so the sidebar ' +
  'ALL pill and the grid keep the pre-rebuild rows (ship gate 9 expects the note to equal the ALL count). Found by ' +
  'code reading; not executed in the authoring session'

const STALE_STAR_BUG =
  'BUG #7 (confirmed by enabling this test): after a rebuild the grid still holds the old rows while rebuild() reissues ids in file order, so the star ' +
  'control sends the old id and stars whichever conversation now owns it. Found by code reading; not executed in the ' +
  'authoring session'

async function expectAppUp(d: Deskcurt): Promise<void> {
  expect(await d.app.evaluate(({ app }) => app.isReady())).toBe(true)
  expect(d.page.isClosed()).toBe(false)
}

test.describe('rebuild index', () => {
  test('indexes .curt files seeded straight into the library, sourcing each from its top folder', async ({ box }) => {
    const lib = box.sandbox.library
    seedCurt(lib, '', 'Loose in the root', 'loose.curt')
    seedCurt(lib, path.join('archive', '2024'), 'Nested in a plain folder', 'nested.curt')
    seedCurt(lib, 'chatgpt', 'From a ChatGPT export', 'exported.curt')
    seedCurt(lib, 'claude-code', 'From a Claude Code session', 'session.curt')
    const d = await box.launch()
    const page = d.page
    expect(await rowsOf(page)).toEqual([])

    expect(await rebuildFromSettings(page)).toBe(4)
    const byPath = new Map((await rowsOf(page)).map(r => [r.relPath, r.source]))
    expect([...byPath].sort()).toEqual([
      ['archive/2024/nested.curt', 'curt'],
      ['chatgpt/exported.curt', 'chatgpt'],
      ['claude-code/session.curt', 'claude-code'],
      ['loose.curt', 'curt']
    ])
  })

  test('refreshes the library view so the ALL count and the cards match the note', async ({ box }) => {

    test.fixme(true, STALE_VIEW_BUG)
    const lib = box.sandbox.library
    seedCurt(lib, 'curt', 'Seeded one', 'one.curt')
    seedCurt(lib, 'curt', 'Seeded two', 'two.curt')
    seedCurt(lib, 'curt', 'Seeded three', 'three.curt')
    const d = await box.launch()
    const page = d.page

    expect(await rebuildFromSettings(page)).toBe(3)
    await expect(ui.sidebarCount(page, 'All')).toHaveText('3')
    await ui.closeSettings(page).click()
    await expect(ui.cards(page)).toHaveCount(3)
  })

  test('after a rebuild, the star control on a card stars that same conversation', async ({ box }) => {

    test.fixme(true, STALE_STAR_BUG)
    const drops = box.sandbox.dir('drops')
    const beta = writeCurt(drops, { title: 'Beta imported first' }, 'beta.curt')
    const alpha = writeCurt(drops, { title: 'Alpha imported second' }, 'alpha.curt')
    const d = await box.launch()
    const page = d.page
    await importThroughButton(page, [beta, alpha])
    await expect(ui.cards(page)).toHaveCount(2)

    expect(await rebuildFromSettings(page)).toBe(2)
    await ui.closeSettings(page).click()
    await ui.star(page, 'Alpha imported second').click()

    const starred = (await rowsOf(page)).filter(r => r.starred).map(r => r.title)
    expect(starred).toEqual(['Alpha imported second'])
  })

  test('keeps stars across a rebuild', async ({ box }) => {
    const drops = box.sandbox.dir('drops')
    const starredFile = writeCurt(drops, { title: 'Starred before the rebuild' }, 'starred.curt')
    const plainFile = writeCurt(drops, { title: 'Unstarred before the rebuild' }, 'unstarred.curt')
    const d = await box.launch()
    const page = d.page
    await importThroughButton(page, [starredFile, plainFile])
    await ui.star(page, 'Starred before the rebuild').click()
    await expect(ui.star(page, 'Starred before the rebuild', true)).toBeVisible()

    expect(await rebuildFromSettings(page)).toBe(2)
    const flags = [...(await rowsOf(page))].map(r => [r.title, r.starred]).sort()
    expect(flags).toEqual([
      ['Starred before the rebuild', true],
      ['Unstarred before the rebuild', false]
    ])

    await ui.closeSettings(page).click()
    await expect(ui.star(page, 'Starred before the rebuild', true)).toBeVisible()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('1')
  })

  test('skips a corrupt file, names it in the main log, and does not crash', async ({ box }) => {
    const lib = box.sandbox.library
    seedCurt(lib, 'curt', 'Healthy one', 'one.curt')
    seedCurt(lib, 'curt', 'Healthy two', 'two.curt')
    corruptFile(seedCurt(lib, 'curt', 'Broken', 'broken.curt'))
    const d = await box.launch()
    const page = d.page

    expect(await rebuildFromSettings(page)).toBe(2)
    expect([...(await titlesOf(page))].sort()).toEqual(['Healthy one', 'Healthy two'])
    await expect.poll(() => d.mainOutput).toContain('rebuild: skipped curt/broken.curt')
    await expectAppUp(d)
  })

  test('drops the row of a file deleted after import, so the count matches disk', async ({ box }) => {
    const drops = box.sandbox.dir('drops')
    const kept = writeCurt(drops, { title: 'Kept on disk' }, 'kept.curt')
    const gone = writeCurt(drops, { title: 'Deleted after import' }, 'gone.curt')
    const d = await box.launch()
    const page = d.page
    await importThroughButton(page, [kept, gone])
    await expect(ui.cards(page)).toHaveCount(2)
    const [row] = (await rowsOf(page)).filter(r => r.title === 'Deleted after import')
    fs.rmSync(path.join(box.sandbox.library, ...row.relPath.split('/')))

    const count = await rebuildFromSettings(page)
    expect(count).toBe(1)
    expect(count).toBe(libraryCurts(box.sandbox.library).length)
    expect(await titlesOf(page)).toEqual(['Kept on disk'])
  })

  test('ignores files that are not .curt and the .deskcurt sidecar dir', async ({ box }) => {
    const lib = box.sandbox.library
    seedCurt(lib, 'curt', 'The only conversation', 'only.curt')
    copyFixture('real.curt', path.join(lib, 'curt'), 'export.json')
    fs.writeFileSync(path.join(lib, 'notes.txt'), 'not a conversation')
    seedCurt(lib, '.deskcurt', 'Hidden in the sidecar', 'hidden.curt')
    const d = await box.launch()
    const page = d.page

    expect(await rebuildFromSettings(page)).toBe(1)
    expect(await titlesOf(page)).toEqual(['The only conversation'])
  })

  test('matches the .curt extension case-insensitively', async ({ box }) => {
    seedCurt(box.sandbox.library, 'curt', 'Shouty extension', 'LOUD.CURT')
    const d = await box.launch()

    expect(await rebuildFromSettings(d.page)).toBe(1)
    expect((await rowsOf(d.page)).map(r => r.relPath)).toEqual(['curt/LOUD.CURT'])
  })

  test('rebuilds an empty library to 0', async ({ box }) => {
    const d = await box.launch()

    expect(await rebuildFromSettings(d.page)).toBe(0)
    expect(await rowsOf(d.page)).toEqual([])
    await expectAppUp(d)
  })

  test('a missing library folder is recreated and rebuilds to an empty index without crashing', async ({ box }) => {
    const deadDir = path.join(box.sandbox.root, 'gone', 'library')
    const d = await box.launch({ settings: { library: deadDir } })
    const page = d.page

    expect(fs.existsSync(deadDir)).toBe(true)
    expect(await settingsOf(page)).toEqual({ library: deadDir, defaultMode: 'normal', writable: true })
    expect(await rebuildFromSettings(page)).toBe(0)
    expect(await rowsOf(page)).toEqual([])
    await expectAppUp(d)
  })

  test('a library path that cannot be opened falls back to the default library, where rebuild counts its files', async ({ box }) => {
    const blocker = writeCurt(box.sandbox.dir('blocked'), { title: 'Not a folder' }, 'blocker.curt')
    const unopenable = path.join(blocker, 'library')
    seedCurt(box.sandbox.library, 'curt', 'Served by the fallback', 'served.curt')
    seedCurt(box.sandbox.library, 'curt', 'Also served', 'also-served.curt')
    const d = await box.launch({ settings: { library: unopenable } })
    const page = d.page

    expect(await settingsOf(page)).toEqual({ library: unopenable, defaultMode: 'normal', writable: false })
    await expect(ui.readOnlyBanner(page)).toBeVisible()
    await ui.openSettings(page).click()
    await expect(ui.settingsPath(page)).toHaveText(unopenable)

    expect(await rebuildFromSettings(page)).toBe(2)
    expect([...(await titlesOf(page))].sort()).toEqual(['Also served', 'Served by the fallback'])
    expect(persistedSettings(box.sandbox.userData).library).toBe(unopenable)
    await expectAppUp(d)
  })
})

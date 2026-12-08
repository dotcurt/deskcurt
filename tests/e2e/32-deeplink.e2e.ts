import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import { rowsOf } from './helpers/launch'
import type { Deskcurt } from './helpers/launch'
import { corruptFile, libraryCurts, listFiles, makeChatgptZip, writeCurt } from './helpers/fixtures'
import { secondInstance } from './helpers/deeplink'
import { titlesOf } from './helpers/watch-rebuild'
import { ui } from './helpers/ui'

/**
 * Deep links (ship gates 6, 7, 11): a .curt path in argv (file association)
 * and curtis:// URLs, on a cold start (argv of the launching process) and on
 * a warm one (a second instance hands its argv to the running app).
 *
 * Both doors end in the same library:changed broadcast: main holds a
 * cold-start import until the renderer signals app:ready, so the selection
 * and the failure banner are asserted through either door.
 */

const queryUrl = (file: string): string => `curtis://open?path=${encodeURIComponent(file)}`
// A URL cannot carry backslashes, so this form rides with forward slashes.
const hostUrl = (file: string): string => `curtis://file//${encodeURI(file.split(path.sep).join('/'))}`
const pathUrl = (file: string): string => `curtis://open/${encodeURIComponent(file)}`

async function expectAppUp(d: Deskcurt): Promise<void> {
  expect(await d.app.evaluate(({ app }) => app.isReady())).toBe(true)
  expect(d.page.isClosed()).toBe(false)
}

/** One conversation in the index, in `curt/`, and its card on screen. */
async function expectImported(d: Deskcurt, title: string, filename: string): Promise<void> {
  await expect(ui.card(d.page, title)).toBeVisible()
  const rows = await rowsOf(d.page)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ relPath: `curt/${filename}`, source: 'curt', title })
}

async function windowCount(d: Deskcurt): Promise<number> {
  return d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
}

test.describe('deep links', () => {
  test('a cold start with a .curt path in argv imports the file into the library', async ({ box }) => {
    const drops = box.sandbox.dir('drops')
    const file = writeCurt(drops, { title: 'Double-clicked conversation' }, 'association.curt')
    const d = await box.launch({ settings: {}, args: [file] })

    await expectImported(d, 'Double-clicked conversation', 'double-clicked-conversation.curt')
    expect(listFiles(drops)).toEqual(['association.curt'])
  })

  test('a cold start with a .curt path opens the imported conversation in the reading pane', async ({ box }) => {
    const file = writeCurt(box.sandbox.dir('drops'), { title: 'Double-clicked conversation' }, 'association.curt')
    const d = await box.launch({ settings: {}, args: [file] })

    await expect(ui.card(d.page, 'Double-clicked conversation')).toBeVisible()
    await expect(ui.paneTitle(d.page)).toHaveText('Double-clicked conversation')
  })

  test('a cold start with two .curt paths imports both and opens the first in the reading pane', async ({ box }) => {
    const drops = box.sandbox.dir('drops')
    const first = writeCurt(drops, { title: 'First target' }, 'first.curt')
    const second = writeCurt(drops, { title: 'Second target' }, 'second.curt')
    const d = await box.launch({ settings: {}, args: [first, second] })

    await expect(ui.cards(d.page)).toHaveCount(2)
    await expect(ui.paneTitle(d.page)).toHaveText('First target')
  })

  const urlShapes: Array<[string, (file: string) => string]> = [
    ['a curtis://open?path= URL', queryUrl],
    ['a curtis://file// URL', hostUrl],
    ['a curtis://open/<encoded path> URL', pathUrl]
  ]
  for (const [shape, toUrl] of urlShapes) {
    test(`a cold start with ${shape} imports the file`, async ({ box }) => {
      const file = writeCurt(box.sandbox.dir('drops'), { title: 'Linked conversation' }, 'linked.curt')
      const d = await box.launch({ settings: {}, args: [toUrl(file)] })

      await expectImported(d, 'Linked conversation', 'linked-conversation.curt')
    })
  }

  test('a cold start with a deep link to a missing file shows the failure banner', async ({ box }) => {
    const ghost = path.join(box.sandbox.dir('drops'), 'ghost.curt')
    const d = await box.launch({ settings: {}, args: [ghost] })

    await expect(ui.bannerItems(d.page, 'failed')).toHaveCount(1)
    await expect(ui.bannerItems(d.page, 'failed')).toContainText('ENOENT: no such file or directory')
    expect(await rowsOf(d.page)).toEqual([])
  })

  test('a cold start with one good and one missing target opens the good one and banners the failure', async ({ box }) => {
    const drops = box.sandbox.dir('drops')
    const good = writeCurt(drops, { title: 'Good target' }, 'good.curt')
    const ghost = path.join(drops, 'ghost.curt')
    const d = await box.launch({ settings: {}, args: [good, ghost] })

    await expectImported(d, 'Good target', 'good-target.curt')
    await expect(ui.paneTitle(d.page)).toHaveText('Good target')
    await expect(ui.bannerItems(d.page, 'failed')).toHaveCount(1)
  })

  // argv is read once, synchronously, before the window exists — so once the
  // app is up nothing can arrive later from a URL that carried no path.
  const noPaths: Array<[string, string]> = [
    ['a bare curtis:// URL', 'curtis://'],
    ['a curtis:// URL with an empty path param', 'curtis://open?path=']
  ]
  for (const [what, arg] of noPaths) {
    test(`${what} is a no-op: the app stays up and nothing is imported`, async ({ box }) => {
      const d = await box.launch({ settings: {}, args: [arg] })

      await expect(ui.emptyTitle(d.page)).toBeVisible()
      expect(await rowsOf(d.page)).toEqual([])
      await expect(ui.banner(d.page)).toHaveCount(0)
      await expectAppUp(d)
    })
  }

  test('a path that does not end in .curt is ignored on launch', async ({ box }) => {
    const notes = path.join(box.sandbox.dir('drops'), 'notes.txt')
    fs.writeFileSync(notes, 'just some notes\n')
    const d = await box.launch({ settings: {}, args: [notes] })

    await expect(ui.emptyTitle(d.page)).toBeVisible()
    expect(await rowsOf(d.page)).toEqual([])
    await expect(ui.banner(d.page)).toHaveCount(0)
    await expectAppUp(d)
  })

  test('a second launch with a .curt path exits without a window; the running app imports and selects the file', async ({ box }) => {
    const d = await box.launch()
    const file = writeCurt(box.sandbox.dir('drops'), { title: 'Forwarded by the second instance' }, 'second.curt')

    const second = await secondInstance(d, file)
    expect(second.signal).toBeNull()
    expect(await windowCount(d)).toBe(1)
    await expectImported(d, 'Forwarded by the second instance', 'forwarded-by-the-second-instance.curt')
    await expect(ui.paneTitle(d.page)).toHaveText('Forwarded by the second instance')
  })

  test('a second launch with a curtis:// URL hands the file to the running app, which imports and selects it', async ({ box }) => {
    const d = await box.launch()
    const file = writeCurt(box.sandbox.dir('drops'), { title: 'Linked while running' }, 'running.curt')

    await secondInstance(d, queryUrl(file))
    expect(await windowCount(d)).toBe(1)
    await expectImported(d, 'Linked while running', 'linked-while-running.curt')
    await expect(ui.paneTitle(d.page)).toHaveText('Linked while running')
  })

  test('a deep link to a missing file shows a failure banner and the app stays up', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await secondInstance(d, path.join(box.sandbox.dir('drops'), 'ghost.curt'))

    await expect(ui.bannerItems(page, 'failed')).toHaveCount(1)
    await expect(ui.bannerItems(page, 'failed')).toContainText('ENOENT: no such file or directory')
    expect(await rowsOf(page)).toEqual([])
    await expectAppUp(d)
  })

  test('dismissing a deep-link failure routes it into NEEDS HELP', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await secondInstance(d, path.join(box.sandbox.dir('drops'), 'ghost.curt'))
    await expect(ui.bannerItems(page, 'failed')).toHaveCount(1)

    await ui.dismissBanner(page).click()
    await expect(ui.banner(page)).toHaveCount(0)
    await expect(ui.needsHelp(page)).toBeVisible()
    await expect(ui.needsHelpBadge(page)).toHaveText('1')

    await ui.needsHelpHead(page).click()
    await expect(ui.needsHelpItems(page)).toHaveCount(1)
    await expect(ui.needsHelpReasons(page)).toContainText('no such file or directory')
  })

  test('a deep link to a corrupt .curt-named file shows a failed banner line', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const broken = path.join(box.sandbox.dir('drops'), 'broken.curt')
    corruptFile(broken)

    await secondInstance(d, broken)

    await expect(ui.bannerItems(page, 'failed')).toHaveText('invalid .curt file')
    expect(await rowsOf(page)).toEqual([])
    expect(libraryCurts(box.sandbox.library)).toEqual([])
    await expectAppUp(d)
  })

  test('a deep link to a plain-text file shows an unsupported banner line', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const notes = path.join(box.sandbox.dir('drops'), 'notes.txt')
    fs.writeFileSync(notes, 'just some notes\n')

    await secondInstance(d, queryUrl(notes))

    await expect(ui.bannerItems(page, 'unsupported')).toHaveText('plain text — use Paste import')
    expect(await rowsOf(page)).toEqual([])
  })

  test('a deep link to a zip shows an unsupported banner line', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const zip = makeChatgptZip(path.join(box.sandbox.dir('drops'), 'export.zip'), ['Kyoto trip planning'])

    await secondInstance(d, queryUrl(zip))

    await expect(ui.bannerItems(page, 'unsupported')).toHaveText('ZIPs go through bulk import')
    expect(await rowsOf(page)).toEqual([])
  })

  test('several targets in one launch are all imported, in argv order', async ({ box }) => {
    const drops = box.sandbox.dir('drops')
    const first = writeCurt(drops, { title: 'First target' }, 'first.curt')
    const second = writeCurt(drops, { title: 'Second target' }, 'second.curt')
    const third = writeCurt(drops, { title: 'Third target' }, 'third.curt')
    const d = await box.launch({ settings: {}, args: [first, second, queryUrl(third)] })

    await expect(ui.cards(d.page)).toHaveCount(3)
    expect(await titlesOf(d.page)).toEqual(['First target', 'Second target', 'Third target'])
  })
})

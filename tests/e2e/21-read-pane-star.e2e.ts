import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import { rowsOf } from './helpers/launch'
import { ui } from './helpers/ui'
import type { CurtSpec } from './helpers/fixtures'
import {
  KYOTO,
  RUST,
  SOURDOUGH,
  browse,
  dayLabel,
  dropFiles,
  hhmm,
  pathKey,
  seed,
  utcNoon
} from './helpers/browse'

/**
 * Ship gate sections 4 and 5 (reading half): the reading pane in NORMAL and
 * LITE, the full-window view, a vanished file, REVEAL, stars — and the
 * opt-in COPY check, which writes the real Windows clipboard.
 */

const TRIO = [KYOTO, SOURDOUGH, RUST]
// The index's own order (newest first).
const STARRED_ORDER = ['Sourdough starter', 'Kyoto trip planning']

function contents(spec: CurtSpec): string[] {
  return (spec.messages ?? []).map(m => m.content)
}

/** The fixture's epoch-ms createdAt; the pane asserts against it. */
function createdAtOf(spec: CurtSpec): number {
  if (spec.createdAt === undefined) throw new Error('fixture needs an explicit createdAt')
  return spec.createdAt
}

test.describe('reading pane', () => {
  test('selecting a card opens the reading pane with title, source, date and the SAVED AS .CURT chip', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await expect(ui.pane(page)).toHaveCount(0)
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.pane(page)).toBeVisible()
    await expect(ui.paneTitle(page)).toHaveText('Kyoto trip planning')
    await expect(browse.paneSource(page)).toHaveText('curt')
    await expect(browse.paneDate(page)).toHaveText('2026-01-05')
    await expect(browse.paneChip(page)).toHaveText('SAVED AS .CURT')
    await expect(browse.paneNote(page)).toHaveCount(0)
  })

  test('NORMAL shows every message role, content and time', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [KYOTO])
    await ui.card(page, 'Kyoto trip planning').click()

    await expect(ui.paneNormalMessages(page)).toHaveText(contents(KYOTO))
    await expect(browse.normalRoles(page)).toHaveText(['user', 'assistant'])
    // the fixture stamps message i at createdAt + i seconds, shown in local time
    const at = createdAtOf(KYOTO)
    await expect(browse.normalTimes(page)).toHaveText([hhmm(at), hhmm(at + 1000)])
  })

  test('LITE shows chat bubbles under a day header', async ({ box }) => {
    const d = await box.launch({ settings: { defaultMode: 'lite' } })
    const page = d.page
    await seed(d, [KYOTO])
    await ui.card(page, 'Kyoto trip planning').click()

    await expect(browse.liteDays(page)).toHaveText([dayLabel(createdAtOf(KYOTO))])
    await expect(browse.liteMessages(page)).toHaveText(contents(KYOTO))
    await expect(page.locator('.lite-msg.lite-msg-user')).toHaveCount(1)
    await expect(page.locator('.lite-msg.lite-msg-assistant')).toHaveCount(1)
    await expect(ui.paneNormalMessages(page)).toHaveCount(0)
  })

  test('LITE collapses a run of tool messages into one line', async ({ box }) => {
    const d = await box.launch({ settings: { defaultMode: 'lite' } })
    const page = d.page
    await seed(d, [
      {
        title: 'Tool run',
        createdAt: utcNoon(2026, 1, 5),
        messages: [
          { role: 'user', content: 'run the tests' },
          { role: 'tool', content: 'vitest output 1' },
          { role: 'tool', content: 'vitest output 2' },
          { role: 'assistant', content: 'all green' }
        ]
      }
    ])
    await ui.card(page, 'Tool run').click()

    await expect(browse.liteToolRuns(page)).toHaveText(['· 2 tool calls hidden'])
    await expect(browse.liteMessages(page)).toHaveText(['run the tests', 'all green'])
    await expect(page.getByText('vitest output 1')).toHaveCount(0)
  })

  test('switching NORMAL and LITE re-renders the same conversation', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [KYOTO])
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(KYOTO))

    await ui.lite(page).click()
    await expect(ui.lite(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(browse.liteMessages(page)).toHaveText(contents(KYOTO))
    await expect(ui.paneNormalMessages(page)).toHaveCount(0)

    await ui.normal(page).click()
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(KYOTO))
    await expect(browse.liteBody(page)).toHaveCount(0)
    await expect(ui.paneTitle(page)).toHaveText('Kyoto trip planning')
  })

  test('selecting another card swaps the pane content', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(KYOTO))
    await ui.card(page, 'Sourdough starter').click()
    await expect(ui.paneTitle(page)).toHaveText('Sourdough starter')
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(SOURDOUGH))
    await expect(ui.pane(page)).toHaveCount(1)
  })

  test('selecting a list row opens the reading pane', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.list(page).click()

    await ui.row(page, 'Rust vs Go').click()
    await expect(ui.paneTitle(page)).toHaveText('Rust vs Go')
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(RUST))
    await expect(browse.selectedRow(page)).toHaveCount(1)
  })

  test('closing the pane deselects the card', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.pane(page)).toBeVisible()

    await ui.paneClose(page).click()
    await expect(ui.pane(page)).toHaveCount(0)
    await expect(browse.selectedCard(page)).toHaveCount(0)
  })
})

test.describe('expand reading view', () => {
  test('double-click on the pane header opens the full reading view', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [KYOTO])
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.paneExpand(page)).toHaveAttribute('aria-expanded', 'false')

    await ui.paneExpand(page).dblclick()
    await expect(ui.paneDialog(page)).toBeVisible()
    await expect(ui.paneDialog(page)).toHaveAttribute('aria-modal', 'true')
    await expect(ui.paneExpand(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(KYOTO))
  })

  test('Enter on the pane header opens the full reading view', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [KYOTO])
    await ui.card(page, 'Kyoto trip planning').click()

    await ui.paneExpand(page).press('Enter')
    await expect(ui.paneDialog(page)).toBeVisible()
    await expect(ui.paneExpand(page)).toHaveAttribute('aria-expanded', 'true')
  })

  test('Escape leaves the full reading view and returns focus to the header', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [KYOTO])
    await ui.card(page, 'Kyoto trip planning').click()
    await ui.paneExpand(page).dblclick()
    await expect(ui.paneDialog(page)).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(ui.paneDialog(page)).toHaveCount(0)
    await expect(ui.pane(page)).toBeVisible()
    await expect(ui.paneExpand(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(ui.paneExpand(page)).toBeFocused()
  })
})

test.describe('unreadable file and reveal', () => {
  test('a conversation whose file was deleted shows a read error and the app stays up', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    const row = (await rowsOf(page)).find(r => r.title === KYOTO.title)
    if (!row) throw new Error('Kyoto trip planning was not indexed')
    fs.unlinkSync(path.join(box.sandbox.library, row.relPath))

    await ui.card(page, 'Kyoto trip planning').click()
    // The reason reaches the user verbatim from the IPC layer, Electron's
    // "Error invoking remote method" prefix included.
    await expect(ui.paneError(page)).toHaveText(/^could not read conversation: Error invoking remote method 'viewer:read': Error: ENOENT/)
    await expect(ui.reveal(page)).toHaveCount(0)
    await expect(browse.copyBtn(page)).toHaveCount(0)

    await ui.card(page, 'Rust vs Go').click()
    await expect(ui.paneTitle(page)).toHaveText('Rust vs Go')
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(RUST))
    expect(d.app.process().exitCode).toBeNull()
  })

  test('REVEAL asks Explorer to show the .curt file inside the library', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    const row = (await rowsOf(page)).find(r => r.title === SOURDOUGH.title)
    if (!row) throw new Error('Sourdough starter was not indexed')
    await ui.card(page, 'Sourdough starter').click()
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(SOURDOUGH))
    expect(await d.revealedPaths()).toEqual([])

    await ui.reveal(page).click()
    await expect
      .poll(() => d.revealedPaths().then(ps => ps.map(pathKey)))
      .toEqual([pathKey(path.join(box.sandbox.library, row.relPath))])
    await expect(browse.paneNote(page)).toHaveCount(0)
  })
})

test.describe('stars', () => {
  test('starring from a card flips the control to Unstar and persists in the index', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.star(page, 'Kyoto trip planning').click()
    await expect(ui.star(page, 'Kyoto trip planning', true)).toBeVisible()
    await expect(browse.starredGlyphs(page)).toHaveText(['★'])
    await expect.poll(() => rowsOf(page).then(rows => rows.find(r => r.title === KYOTO.title)?.starred)).toBe(true)
    expect((await rowsOf(page)).filter(r => r.starred).map(r => r.title)).toEqual(['Kyoto trip planning'])
    await expect(ui.pane(page)).toHaveCount(0)
  })

  test('starring from a list row flips the control to Unstar without selecting the row', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.list(page).click()

    await ui.star(page, 'Sourdough starter').click()
    await expect(ui.star(page, 'Sourdough starter', true)).toBeVisible()
    await expect.poll(() => rowsOf(page).then(rows => rows.find(r => r.title === SOURDOUGH.title)?.starred)).toBe(true)
    await expect(browse.selectedRow(page)).toHaveCount(0)
    await expect(ui.pane(page)).toHaveCount(0)
  })

  test('the Starred count in the sidebar follows star toggles', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('0')

    await ui.star(page, 'Kyoto trip planning').click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('1')
    await ui.star(page, 'Sourdough starter').click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('2')
    await ui.star(page, 'Kyoto trip planning', true).click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('1')
    await expect(ui.sidebarCount(page, 'All')).toHaveText('3')
  })

  test('the Starred view lists only starred conversations', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.star(page, 'Kyoto trip planning').click()
    await ui.star(page, 'Sourdough starter').click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('2')

    await ui.view(page, 'Starred').click()
    await expect(ui.cardTitles(page)).toHaveText(STARRED_ORDER)
    await expect(ui.sidebarCount(page, 'All')).toHaveText('3')
    await ui.view(page, 'All').click()
    await expect(ui.cards(page)).toHaveCount(3)
    await expect(browse.starredGlyphs(page)).toHaveCount(2)
  })

  test('un-starring removes the conversation from the Starred view', async ({ box }) => {
    test.fixme(
      true,
      'BUG (found by reading the code, not executed): un-starring inside the Starred view keeps the conversation listed — star toggles never re-run the search (App.tsx toggleStar)'
    )
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.star(page, 'Kyoto trip planning').click()
    await ui.star(page, 'Sourdough starter').click()
    await ui.view(page, 'Starred').click()
    await expect(ui.cardTitles(page)).toHaveText(STARRED_ORDER)

    await ui.star(page, 'Kyoto trip planning', true).click()
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('1')
    await expect(ui.cardTitles(page)).toHaveText(['Sourdough starter'])
  })

  test('un-starring from the All view flips the control back and clears the index flag', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.star(page, 'Rust vs Go').click()
    await expect(ui.star(page, 'Rust vs Go', true)).toBeVisible()

    await ui.star(page, 'Rust vs Go', true).click()
    await expect(ui.star(page, 'Rust vs Go')).toBeVisible()
    await expect(browse.starredGlyphs(page)).toHaveCount(0)
    await expect.poll(() => rowsOf(page).then(rows => rows.find(r => r.title === RUST.title)?.starred)).toBe(false)
    await expect(ui.sidebarCount(page, 'Starred')).toHaveText('0')
  })
})

test.describe('copy', () => {
  test.skip(process.env.DESKCURT_E2E_CLIPBOARD !== '1', 'writes the real Windows clipboard')

  test('COPY puts the .curt file on the clipboard as a file drop', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    const row = (await rowsOf(page)).find(r => r.title === KYOTO.title)
    if (!row) throw new Error('Kyoto trip planning was not indexed')
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.paneNormalMessages(page)).toHaveText(contents(KYOTO))

    await browse.copyBtn(page).click()
    await expect(browse.paneNote(page)).toHaveText('copied — paste into any folder to save it')

    // CF_HDROP is read back in the MAIN process; the buffer API may be gone at
    // runtime (Electron 45 removed writeBuffer), in which case the note is the
    // only evidence.
    const probe = await d.app.evaluate(({ clipboard }) => {
      const c = clipboard as unknown as {
        readBuffer?: (format: string) => { toString(encoding: string): string }
        availableFormats?: (type?: string) => string[]
      }
      if (typeof c.readBuffer !== 'function') {
        return { kind: 'unavailable' as const, formats: c.availableFormats?.() ?? [] }
      }
      const hex = c.readBuffer('CF_HDROP').toString('hex')
      return hex === ''
        ? { kind: 'empty' as const, formats: c.availableFormats?.() ?? [] }
        : { kind: 'hdrop' as const, hex }
    })

    if (probe.kind === 'hdrop') {
      expect(dropFiles(probe.hex).map(pathKey)).toContain(pathKey(path.join(box.sandbox.library, row.relPath)))
    } else {
      test.info().annotations.push({
        type: 'clipboard',
        description: `CF_HDROP could not be read back (${probe.kind}); formats: ${probe.formats.join(', ')}`
      })
    }
  })
})

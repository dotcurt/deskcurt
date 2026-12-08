import { test, expect } from './helpers/fixture'
import { rowsOf } from './helpers/launch'
import type { Deskcurt } from './helpers/launch'
import { ui } from './helpers/ui'
import { writeCurt } from './helpers/fixtures'
import type { CurtSpec } from './helpers/fixtures'
import {
  KITE,
  KYOTO,
  RUST,
  SOURDOUGH,
  browse,
  cardCounts,
  importFiles,
  messages,
  recordCardCounts,
  rendererErrorsOf,
  seed,
  seedMixed,
  sortedTexts,
  sortedTitlesOf,
  utcNoon,
  writeChatgptExport
} from './helpers/browse'

/**
 * Ship gate sections 4 and 5 (browse half): grid/list views, list sorting,
 * FTS5 search, sidebar source filters and keyboard selection, against the
 * real built app.
 */

const TRIO = [KYOTO, SOURDOUGH, RUST]
// The index's own order (newest first) — what an unsorted view shows.
const TRIO_ORDER = ['Rust vs Go', 'Sourdough starter', 'Kyoto trip planning']

test.describe('grid and list', () => {
  test('GRID and LIST render the same conversations', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await expect(ui.cardTitles(page)).toHaveText(TRIO_ORDER)
    await ui.list(page).click()
    await expect(ui.rowTitles(page)).toHaveText(TRIO_ORDER)
    await expect(ui.list(page)).toHaveAttribute('aria-pressed', 'true')
    await ui.grid(page).click()
    await expect(ui.cardTitles(page)).toHaveText(TRIO_ORDER)
  })

  test('star controls are present in both views', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await expect(browse.cardStars(page)).toHaveCount(3)
    await expect(ui.star(page, 'Kyoto trip planning')).toBeVisible()
    await ui.list(page).click()
    await expect(browse.rowStars(page)).toHaveCount(3)
    await expect(ui.star(page, 'Rust vs Go')).toBeVisible()
  })

  test('the selected conversation stays selected across a view toggle', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)
    await ui.card(page, 'Kyoto trip planning').click()
    await expect(ui.paneTitle(page)).toHaveText('Kyoto trip planning')

    await ui.list(page).click()
    await expect(browse.selectedRow(page)).toHaveCount(1)
    await expect(browse.selectedRow(page).locator('.row-title')).toHaveText('Kyoto trip planning')
    await ui.grid(page).click()
    await expect(browse.selectedCard(page)).toHaveCount(1)
    await expect(browse.selectedCard(page).locator('.card-title')).toHaveText('Kyoto trip planning')
    await expect(ui.pane(page)).toBeVisible()
  })
})

// Four conversations with distinct titles, sources, dates and message counts.
const MANGO: CurtSpec = { title: 'mango recipe', createdAt: utcNoon(2026, 1, 4), messages: messages(3) }
const APPLE: CurtSpec = { title: 'Apple picking', createdAt: utcNoon(2026, 1, 1), messages: messages(2) }
const BANANA: CurtSpec = { title: 'Banana bread', createdAt: utcNoon(2026, 1, 3), messages: messages(4) }

async function seedSortable(d: Deskcurt): Promise<void> {
  const drops = d.sandbox.dir('drops')
  await importFiles(
    d,
    [
      writeCurt(drops, MANGO),
      writeCurt(drops, APPLE),
      writeCurt(drops, BANANA),
      writeChatgptExport(drops, {
        title: 'Zebra notes',
        createTime: utcNoon(2026, 1, 2) / 1000,
        messages: messages(1)
      })
    ],
    4
  )
}

const NEWEST_FIRST = ['mango recipe', 'Banana bread', 'Zebra notes', 'Apple picking']
const TITLE_ASC = ['Apple picking', 'Banana bread', 'mango recipe', 'Zebra notes']
// 'curt' sorts after 'chatgpt' (Z to A on the first click); rows with the
// same source keep their newest-first order (the sort is stable).
const SOURCE_DESC = ['mango recipe', 'Banana bread', 'Apple picking', 'Zebra notes']
const SOURCE_ASC = ['Zebra notes', 'mango recipe', 'Banana bread', 'Apple picking']
const OLDEST_FIRST = ['Apple picking', 'Zebra notes', 'Banana bread', 'mango recipe']
const MOST_MESSAGES_FIRST = ['Banana bread', 'mango recipe', 'Apple picking', 'Zebra notes']

function reversed(list: string[]): string[] {
  return [...list].reverse()
}

test.describe('list sorting', () => {
  test('the list starts newest first with DATE active', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()

    await expect(ui.rowTitles(page)).toHaveText(NEWEST_FIRST)
    await expect(browse.sortHeader(page, 'DATE')).toHaveText('DATE ↓')
  })

  test('TITLE sorts A to Z on the first click and Z to A on the next', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()

    await browse.sortHeader(page, 'TITLE').click()
    await expect(ui.rowTitles(page)).toHaveText(TITLE_ASC)
    await browse.sortHeader(page, 'TITLE').click()
    await expect(ui.rowTitles(page)).toHaveText(reversed(TITLE_ASC))
  })

  test('SOURCE sorts Z to A on the first click and A to Z on the next', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()

    await browse.sortHeader(page, 'SOURCE').click()
    await expect(ui.rowTitles(page)).toHaveText(SOURCE_DESC)
    await browse.sortHeader(page, 'SOURCE').click()
    await expect(ui.rowTitles(page)).toHaveText(SOURCE_ASC)
  })

  test('DATE flips the default newest-first order to oldest-first and back', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()

    await browse.sortHeader(page, 'DATE').click()
    await expect(ui.rowTitles(page)).toHaveText(OLDEST_FIRST)
    await browse.sortHeader(page, 'DATE').click()
    await expect(ui.rowTitles(page)).toHaveText(NEWEST_FIRST)
  })

  test('MSGS sorts by message count, most first, then fewest first', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()

    await browse.sortHeader(page, 'MSGS').click()
    await expect(ui.rowTitles(page)).toHaveText(MOST_MESSAGES_FIRST)
    await browse.sortHeader(page, 'MSGS').click()
    await expect(ui.rowTitles(page)).toHaveText(reversed(MOST_MESSAGES_FIRST))
  })

  test('only the active sort column shows a direction arrow', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()

    await expect(browse.sortHeader(page, 'TITLE')).toHaveText('TITLE')
    await browse.sortHeader(page, 'TITLE').click()
    await expect(browse.sortHeader(page, 'TITLE')).toHaveText('TITLE ↑')
    await expect(browse.sortHeader(page, 'DATE')).toHaveText('DATE')
    await browse.sortHeader(page, 'TITLE').click()
    await expect(browse.sortHeader(page, 'TITLE')).toHaveText('TITLE ↓')
    await expect(browse.sortHeader(page, 'SOURCE')).toHaveText('SOURCE')
  })

  test('the sort survives a view toggle', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedSortable(d)
    await ui.list(page).click()
    await browse.sortHeader(page, 'TITLE').click()
    await expect(ui.rowTitles(page)).toHaveText(TITLE_ASC)

    await ui.grid(page).click()
    await expect(ui.cardTitles(page)).toHaveText(TITLE_ASC)
    await ui.list(page).click()
    await expect(ui.rowTitles(page)).toHaveText(TITLE_ASC)
    await expect(browse.sortHeader(page, 'TITLE')).toHaveText('TITLE ↑')
  })
})

const QU_ONE: CurtSpec = { title: 'qu one', createdAt: utcNoon(2026, 1, 1), messages: messages(2) }
const QU_TWO: CurtSpec = { title: 'qu two', createdAt: utcNoon(2026, 1, 2), messages: messages(2) }

// [query, cards it must leave]. The main process strips double quotes and
// wraps every whitespace-separated token in its own FTS5 phrase, so each of
// these has a result the search index decides the same way every time.
const ODD_QUERIES: Array<[string, number]> = [
  ['"kyoto"', 1],
  ['kyoto"', 1],
  ['"kyoto', 1],
  ["'kyoto'", 1],
  ['(kyoto)', 1],
  ['kyoto-trip', 1],
  ['*kyoto', 1],
  ['\\kyoto', 1],
  ['<kyoto>', 1],
  ['😀kyoto', 1],
  ['AND kyoto', 0],
  ['NEAR(kyoto)', 0],
  ['会議 kyoto', 0],
  ['kyoto; DROP TABLE conversations--', 0],
  // quotes alone strip to nothing, which is no filter at all
  ['"', 4],
  ['""', 4]
]

test.describe('search', () => {
  test('search narrows to a title match', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.search(page).fill('kyoto')
    await expect(ui.cards(page)).toHaveCount(1)
    await expect(ui.cardTitles(page)).toHaveText(['Kyoto trip planning'])
    await expect(ui.search(page)).toHaveValue('kyoto')
  })

  test('search matches the first user message', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.search(page).fill('ergonomics')
    await expect(ui.cardTitles(page)).toHaveText(['Rust vs Go'])
  })

  test('search does not reach words that appear only in a reply', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    // only the title and the first user message are indexed
    await ui.search(page).fill('osaka')
    await expect(ui.noMatch(page)).toHaveText('no conversations match')
  })

  test('a multi-word query needs every word in the same conversation', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    // one word from the title, one from the first user message
    await ui.search(page).fill('kyoto april')
    await expect(ui.cardTitles(page)).toHaveText(['Kyoto trip planning'])
    // words that only appear together across two conversations match nothing
    await ui.search(page).fill('kyoto ergonomics')
    await expect(ui.cards(page)).toHaveCount(0)
    await expect(ui.noMatch(page)).toBeVisible()
  })

  test('a query typed in double quotes still matches', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.search(page).fill('"kyoto trip"')
    await expect(ui.cardTitles(page)).toHaveText(['Kyoto trip planning'])
  })

  test('queries with quotes and odd characters never break search', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [KYOTO, KITE, SOURDOUGH, RUST])

    for (const [query, expected] of ODD_QUERIES) {
      await ui.search(page).fill(query)
      await expect(ui.cards(page), `query ${JSON.stringify(query)}`).toHaveCount(expected)
    }

    expect(rendererErrorsOf(d)).toEqual([])
    expect(d.mainOutput).not.toContain("Error occurred in handler for 'library:search'")
    expect(await rowsOf(page)).toHaveLength(4)
    await expect(ui.importBtn(page)).toBeEnabled()
  })

  test('a query with no hits shows "no conversations match"', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.search(page).fill('zzz')
    await expect(ui.noMatch(page)).toHaveText('no conversations match')
    await expect(ui.emptyTitle(page)).toHaveCount(0)
  })

  test('clearing the search restores every conversation', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.search(page).fill('kyoto')
    await expect(ui.cards(page)).toHaveCount(1)
    await ui.search(page).fill('')
    await expect(ui.cardTitles(page)).toHaveText(TRIO_ORDER)
  })

  test('typing quickly fires one debounced search', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, [QU_ONE, QU_TWO, SOURDOUGH])
    await recordCardCounts(page)

    // "qu" alone would match two cards; only the finished query may ever render
    await ui.search(page).pressSequentially('qu two')
    await expect(ui.cardTitles(page)).toHaveText(['qu two'])
    expect(await cardCounts(page)).toEqual([3, 1])
  })
})

const SOURCE_COUNTS = [
  ['All', '7'],
  ['Starred', '0'],
  ['chatgpt', '2'],
  ['curt', '1'],
  ['claude-code', '1'],
  ['claudeai', '1'],
  ['wildchat', '1'],
  ['pasted', '1']
] as const

test.describe('sidebar source filters', () => {
  test('the sidebar counts every source after a mixed import', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedMixed(d)

    for (const [name, count] of SOURCE_COUNTS) {
      await expect(ui.sidebarCount(page, name), name).toHaveText(count)
    }
    const bySource: Record<string, number> = {}
    for (const r of await rowsOf(page)) bySource[r.source] = (bySource[r.source] ?? 0) + 1
    expect(bySource).toEqual({
      chatgpt: 2,
      curt: 1,
      'claude-code': 1,
      claudeai: 1,
      wildchat: 1,
      pasted: 1
    })
  })

  test('clicking a source narrows the view to that source', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedMixed(d)
    const rows = await rowsOf(page)

    for (const source of ['curt', 'chatgpt', 'claude-code', 'claudeai', 'wildchat', 'pasted']) {
      const expected = sortedTitlesOf(rows.filter(r => r.source === source))
      await ui.source(page, source).click()
      // The filter is an async fetch, so poll: two sources in a row can hold
      // the same number of cards, and a count check alone would pass on the
      // previous source's cards before the new ones land.
      await expect
        .poll(async () => sortedTexts(await ui.cardTitles(page).allTextContents()), source)
        .toEqual(expected)
      // The source item lights up; the "All" view stays lit too (it only
      // goes dark for the Starred view).
      await expect(ui.source(page, source)).toHaveClass(/active/)
      await expect(ui.view(page, 'All')).toHaveClass(/active/)
    }
  })

  test('source counts do not shrink while a search narrows', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedMixed(d)

    await ui.search(page).fill('kyoto')
    await expect(ui.cardTitles(page)).toHaveText(['Kyoto trip planning'])
    for (const [name, count] of SOURCE_COUNTS) {
      await expect(ui.sidebarCount(page, name), name).toHaveText(count)
    }
  })

  test('ALL restores every conversation after a source filter', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seedMixed(d)

    await ui.source(page, 'wildchat').click()
    await expect(ui.cards(page)).toHaveCount(1)
    await ui.source(page, 'curt').click()
    await expect(ui.cards(page)).toHaveCount(1)
    await ui.view(page, 'All').click()
    await expect(ui.cards(page)).toHaveCount(7)
    await expect(ui.view(page, 'All')).toHaveClass(/active/)
  })
})

test.describe('keyboard selection', () => {
  test('Enter on a focused card opens it in the reading pane', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.card(page, 'Kyoto trip planning').focus()
    await page.keyboard.press('Enter')
    await expect(ui.paneTitle(page)).toHaveText('Kyoto trip planning')
    await expect(browse.selectedCard(page)).toHaveCount(1)
  })

  test('Space on a focused card opens it in the reading pane', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.card(page, 'Sourdough starter').focus()
    await page.keyboard.press('Space')
    await expect(ui.paneTitle(page)).toHaveText('Sourdough starter')
  })

  test('Enter on a star control stars the card without opening it', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.star(page, 'Kyoto trip planning').focus()
    await page.keyboard.press('Enter')
    await expect(ui.star(page, 'Kyoto trip planning', true)).toBeVisible()
    await expect(ui.pane(page)).toHaveCount(0)
    await expect(browse.selectedCard(page)).toHaveCount(0)
  })

  test('Space on a star control stars the card without opening it', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    await seed(d, TRIO)

    await ui.star(page, 'Sourdough starter').focus()
    await page.keyboard.press('Space')
    await expect(ui.star(page, 'Sourdough starter', true)).toBeVisible()
    await expect(ui.pane(page)).toHaveCount(0)
  })
})

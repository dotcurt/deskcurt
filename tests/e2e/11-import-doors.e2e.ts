import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from './helpers/fixture'
import type { Page } from '@playwright/test'
import { ui } from './helpers/ui'
import { rowsOf } from './helpers/launch'
import { copyFixture, corruptFile, libraryCurts, listFiles, makeChatgptZip, writeCurt } from './helpers/fixtures'
import {
  bannerTexts,
  expectClean,
  importWithEmptyBox,
  importWithToolbar,
  libraryFiles,
  makeZip,
  rawZipBytes,
  readConversation,
  recordZipProgress
} from './helpers/first-run-import'

/**
 * Every import door of the real app: the toolbar IMPORT button (file chooser),
 * the empty-library box, the zip sweep, and the paste dialog — plus the import
 * banner and the NEEDS HELP tray that failures route into.
 */

const CHATGPT_EXPORT_ZIP = ['Kyoto trip planning', 'Sourdough starter', 'rust vs go']
const CHATGPT_EXPORT_PATHS = CHATGPT_EXPORT_ZIP.map(t => `chatgpt/${t.toLowerCase().replace(/ /g, '-')}.curt`)

const sorted = (xs: string[]): string[] => [...xs].sort()

const gptEntry = (title: string): string =>
  JSON.stringify({
    title,
    create_time: 1730000000,
    mapping: { a: { message: { author: { role: 'user' }, content: { parts: [`hi from ${title}`] } } } }
  })

async function paste(page: Page, title: string, text: string): Promise<void> {
  await ui.pasteBtn(page).click()
  await expect(ui.pasteDialog(page)).toBeVisible()
  await ui.pasteTitle(page).fill(title)
  await ui.pasteText(page).fill(text)
  await ui.pasteSubmit(page).click()
}

interface Rect { x: number; y: number; width: number; height: number }

/** True when two bounding boxes share any area (touching edges do not count). */
function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

test.describe('IMPORT button: single files', () => {
  test('IMPORT picks one .curt and stores it verbatim under curt/', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const src = copyFixture('real.curt', drops)

    await importWithToolbar(page, [src])

    await expect(ui.card(page, 'Basic conversation')).toBeVisible()
    await expect(ui.bannerItems(page)).toHaveText(['curt/basic-conversation.curt'])
    const rows = await rowsOf(page)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      relPath: 'curt/basic-conversation.curt',
      source: 'curt',
      title: 'Basic conversation',
      msgCount: 2
    })
    expect(fs.readFileSync(path.join(box.sandbox.library, 'curt', 'basic-conversation.curt'))).toEqual(
      fs.readFileSync(src)
    )
    expect(libraryFiles(box.sandbox.library)).toEqual(['curt/basic-conversation.curt'])
    expectClean(d)
  })

  test('IMPORT picks several .curt files at once', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [writeCurt(drops, { title: 'Alpha card' }), writeCurt(drops, { title: 'Beta card' })])

    await expect(ui.cards(page)).toHaveCount(2)
    await expect(ui.card(page, 'Alpha card')).toBeVisible()
    await expect(ui.card(page, 'Beta card')).toBeVisible()
    expect(await bannerTexts(page, 'converted')).toEqual(['curt/alpha-card.curt', 'curt/beta-card.curt'])
    expect((await rowsOf(page)).map(r => r.source)).toEqual(['curt', 'curt'])
    expect(libraryFiles(box.sandbox.library)).toEqual(['curt/alpha-card.curt', 'curt/beta-card.curt'])
    expectClean(d)
  })

  test('the empty-library box opens the same file chooser', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithEmptyBox(page, [writeCurt(drops, { title: 'First card' })])

    await expect(ui.card(page, 'First card')).toBeVisible()
    await expect(ui.emptyTitle(page)).toHaveCount(0)
    expect(libraryFiles(box.sandbox.library)).toEqual(['curt/first-card.curt'])
    expectClean(d)
  })

  test('IMPORT converts a claude.ai export JSON under claudeai/', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('claudeai-export.json', drops)])

    await expect(ui.card(page, 'conv')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([{ relPath: 'claudeai/conv.curt', source: 'claudeai', title: 'conv', msgCount: 1 }])
    expect(libraryFiles(box.sandbox.library)).toEqual(['claudeai/conv.curt'])
    expectClean(d)
  })

  test('a BOM-prefixed claude.ai export imports the same as a clean one', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('bom-claudeai.json', drops)])

    await expect(ui.card(page, 'conv')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([{ relPath: 'claudeai/conv.curt', source: 'claudeai', title: 'conv', msgCount: 1 }])
    expectClean(d)
  })

  test('IMPORT converts a Claude Code .jsonl transcript under claude-code/', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('sample.jsonl', drops)])

    await expect(ui.card(page, 'hi')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([{ relPath: 'claude-code/hi.curt', source: 'claude-code', title: 'hi', msgCount: 1 }])
    expect(libraryFiles(box.sandbox.library)).toEqual(['claude-code/hi.curt'])
    expectClean(d)
  })

  test('IMPORT converts a WildChat record under wildchat/', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('wildchat-record.json', drops)])

    await expect(ui.card(page, 'what is the curt format?')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([
      {
        relPath: 'wildchat/what-is-the-curt-format.curt',
        source: 'wildchat',
        title: 'what is the curt format?',
        createdAt: '2024-01-15T10:30:05.000Z',
        msgCount: 2
      }
    ])
    expect(libraryFiles(box.sandbox.library)).toEqual(['wildchat/what-is-the-curt-format.curt'])
    expectClean(d)
  })

  test('IMPORT converts a loose ChatGPT conversations.json (first conversation) under chatgpt/', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('chatgpt-conversations.json', drops)])

    await expect(ui.card(page, 't')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([{ relPath: 'chatgpt/t.curt', source: 'chatgpt', title: 't', msgCount: 1 }])
    expect(libraryFiles(box.sandbox.library)).toEqual(['chatgpt/t.curt'])
    expectClean(d)
  })

  test('plain text is unsupported and points at Paste import', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('plain.txt', drops)])

    await expect(ui.bannerItems(page, 'unsupported')).toHaveText(['plain text — use Paste import'])
    await expect(ui.cards(page)).toHaveCount(0)
    await expect(ui.emptyTitle(page)).toBeVisible()
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('several formats picked together import through one banner', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [
      copyFixture('real.curt', drops),
      copyFixture('claudeai-export.json', drops),
      copyFixture('sample.jsonl', drops),
      copyFixture('wildchat-record.json', drops),
      copyFixture('plain.txt', drops)
    ])

    await expect(ui.cards(page)).toHaveCount(4)
    expect(await bannerTexts(page)).toEqual(
      sorted([
        'curt/basic-conversation.curt',
        'claudeai/conv.curt',
        'claude-code/hi.curt',
        'wildchat/what-is-the-curt-format.curt',
        'plain text — use Paste import'
      ])
    )
    expect((await rowsOf(page)).map(r => r.source).sort()).toEqual(['claude-code', 'claudeai', 'curt', 'wildchat'])
    expect(libraryFiles(box.sandbox.library)).toEqual(
      sorted(['curt/basic-conversation.curt', 'claudeai/conv.curt', 'claude-code/hi.curt', 'wildchat/what-is-the-curt-format.curt'])
    )
    expectClean(d)
  })
})

test.describe('IMPORT button: zip sweep', () => {
  test('a ChatGPT export zip sweeps in with live progress, then one line per conversation', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const zip = makeChatgptZip(path.join(drops, 'smoke.zip'), CHATGPT_EXPORT_ZIP)
    const progress = await recordZipProgress(page)

    await importWithToolbar(page, [zip])

    await expect(ui.cards(page)).toHaveCount(3)
    const seen = await progress()
    expect(seen[0]).toMatch(/^importing zip. 0\/0$/)
    expect(seen.some(p => /^importing zip. \d+\/3$/.test(p))).toBe(true)
    await expect(ui.bannerProgress(page)).toHaveCount(0)
    for (const title of CHATGPT_EXPORT_ZIP) await expect(ui.card(page, title)).toBeVisible()
    await expect(ui.bannerItems(page, 'converted')).toHaveText(CHATGPT_EXPORT_PATHS)
    await expect(ui.bannerItems(page, 'failed')).toHaveCount(0)
    expect((await rowsOf(page)).map(r => r.source)).toEqual(['chatgpt', 'chatgpt', 'chatgpt'])
    expect(libraryFiles(box.sandbox.library)).toEqual(sorted(CHATGPT_EXPORT_PATHS))
    await expect(ui.banner(page)).toHaveCount(0)
    expectClean(d)
  })

  test('a mixed zip converts the good entries and reports each bad one', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const real = copyFixture('real.curt', drops)
    const zip = makeZip(path.join(drops, 'mixed.zip'), {
      'exports/conversations.json': `[${gptEntry('good-one')},{"title":"garbage"}]`,
      'nested/loose.curt': fs.readFileSync(real),
      'notes.txt': 'just some text'
    })

    await importWithToolbar(page, [zip])

    await expect(ui.cards(page)).toHaveCount(2)
    expect(await bannerTexts(page)).toEqual(
      sorted([
        'curt/basic-conversation.curt',
        'chatgpt/good-one.curt',
        'chatgpt export entry is not a conversation object',
        'plain text — use Paste import'
      ])
    )
    await expect(ui.bannerItems(page, 'converted')).toHaveCount(0)
    expect(await bannerTexts(page)).toEqual(
      sorted(['chatgpt export entry is not a conversation object', 'plain text — use Paste import'])
    )
    expect((await rowsOf(page)).map(r => r.source).sort()).toEqual(['chatgpt', 'curt'])
    expect(libraryFiles(box.sandbox.library)).toEqual(['chatgpt/good-one.curt', 'curt/basic-conversation.curt'])
    expect(fs.readFileSync(path.join(box.sandbox.library, 'curt', 'basic-conversation.curt'))).toEqual(
      fs.readFileSync(real)
    )
    expectClean(d)
  })

  test('a malformed export fails with a plain reason, never engine text', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    // A ChatGPT-shaped entry whose mapping is null: the converter used to die
    // inside Object.values and the banner showed the TypeError.
    const malformed = JSON.stringify([{ title: 'broken', mapping: null }])
    const loose = path.join(drops, 'broken.json')
    fs.writeFileSync(loose, malformed)
    const zip = makeZip(path.join(drops, 'malformed.zip'), { 'conversations.json': malformed })

    await importWithToolbar(page, [loose, zip])

    const reason = 'could not be read as a conversation export'
    await expect(ui.bannerItems(page, 'failed')).toHaveText([reason, reason])
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('any.zip holds only a text file, so nothing imports and the banner says why', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [copyFixture('any.zip', drops)])

    await expect(ui.bannerItems(page, 'unsupported')).toHaveText(['plain text — use Paste import'])
    await expect(ui.cards(page)).toHaveCount(0)
    await expect(ui.emptyTitle(page)).toBeVisible()
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('a truncated or corrupt zip fails as one banner line and writes nothing', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const whole = fs.readFileSync(makeChatgptZip(path.join(drops, 'whole.zip'), CHATGPT_EXPORT_ZIP))
    const truncated = path.join(drops, 'truncated.zip')
    fs.writeFileSync(truncated, whole.subarray(0, 40))
    const garbage = path.join(drops, 'garbage.zip')
    fs.writeFileSync(garbage, Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(512, 0xab)]))

    await importWithToolbar(page, [truncated, garbage])

    await expect(ui.bannerItems(page, 'failed')).toHaveText([
      'invalid or corrupt zip archive',
      'invalid or corrupt zip archive'
    ])
    await expect(ui.bannerItems(page, 'converted')).toHaveCount(0)
    await expect(ui.cards(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('a zip with a path-traversal entry is rejected whole and nothing escapes', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const zip = path.join(drops, 'slip.zip')
    fs.writeFileSync(
      zip,
      rawZipBytes([
        { name: '../evil.txt', data: 'pwned' },
        { name: 'conversations.json', data: `[${gptEntry('after-slip')}]` }
      ])
    )

    await importWithToolbar(page, [zip])

    await expect(ui.bannerItems(page, 'failed')).toHaveText(['unsafe zip entry'])
    await expect(ui.cards(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expect(listFiles(drops)).toEqual(['slip.zip'])
    expect(fs.existsSync(path.join(os.tmpdir(), 'evil.txt'))).toBe(false)
    expect(fs.existsSync(path.join(box.sandbox.root, 'evil.txt'))).toBe(false)
    expectClean(d)
  })

  test('a zip and a loose .curt picked together import in one banner', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const zip = makeChatgptZip(path.join(drops, 'smoke.zip'), CHATGPT_EXPORT_ZIP)

    await importWithToolbar(page, [zip, writeCurt(drops, { title: 'Loose card' })])

    await expect(ui.cards(page)).toHaveCount(4)
    expect(await bannerTexts(page, 'converted')).toEqual(sorted([...CHATGPT_EXPORT_PATHS, 'curt/loose-card.curt']))
    expect((await rowsOf(page)).map(r => r.source).sort()).toEqual(['chatgpt', 'chatgpt', 'chatgpt', 'curt'])
    expect(await bannerTexts(page, 'failed')).toEqual([])
    expectClean(d)
  })
})

test.describe('PASTE', () => {
  test('PASTE opens the dialog and Escape closes it without importing', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await ui.pasteBtn(page).click()
    await expect(ui.pasteDialog(page)).toBeVisible()
    await expect(ui.pasteTitle(page)).toHaveValue('')
    await expect(ui.pasteTitle(page)).toHaveAttribute('placeholder', 'conversation title (optional)')
    await ui.pasteText(page).fill('You: hi')
    await page.keyboard.press('Escape')

    await expect(ui.pasteDialog(page)).toHaveCount(0)
    await expect(ui.banner(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('the paste dialog close button dismisses without importing', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await ui.pasteBtn(page).click()
    await ui.pasteText(page).fill('You: hi')
    await ui.pasteClose(page).click()

    await expect(ui.pasteDialog(page)).toHaveCount(0)
    await expect(ui.banner(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('You:/assistant: prefixed text imports as the right number of messages', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await paste(page, 'Support thread', 'You: what time?\nassistant: noon.\nand part two\nUser: thanks')

    await expect(ui.pasteDialog(page)).toHaveCount(0)
    await expect(ui.card(page, 'Support thread')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([
      {
        relPath: 'pasted/support-thread.curt',
        source: 'pasted',
        title: 'Support thread',
        msgCount: 3,
        preview: 'what time?'
      }
    ])
    const conv = await readConversation(page, 'pasted/support-thread.curt')
    expect(conv.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(conv.messages.map(m => m.content)).toEqual(['what time?', 'noon.\nand part two', 'thanks'])
    expect(libraryFiles(box.sandbox.library)).toEqual(['pasted/support-thread.curt'])
    await expect(ui.sidebarCount(page, 'pasted')).toHaveText('1')
    expectClean(d)
  })

  test('text with no speaker prefixes falls back to strict user/assistant alternation', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await paste(page, 'Alternation', 'first line\nsecond line\nthird line')

    await expect(ui.card(page, 'Alternation')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([
      { relPath: 'pasted/alternation.curt', source: 'pasted', title: 'Alternation', msgCount: 3 }
    ])
    const conv = await readConversation(page, 'pasted/alternation.curt')
    expect(conv.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(conv.messages.map(m => m.content)).toEqual(['first line', 'second line', 'third line'])
    expectClean(d)
  })

  test('a paste with no title is filed as "Pasted conversation" and never dedups', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await paste(page, '', 'You: first chat about cats')
    await paste(page, '', 'You: second chat about dogs')

    await expect(ui.cards(page)).toHaveCount(2)
    const rows = await rowsOf(page)
    expect(rows.map(r => r.relPath).sort()).toEqual([
      'pasted/pasted-conversation-2.curt',
      'pasted/pasted-conversation.curt'
    ])
    expect(rows.map(r => r.preview).sort()).toEqual(['first chat about cats', 'second chat about dogs'])
    expect(rows.every(r => r.title === 'Pasted conversation' && r.source === 'pasted')).toBe(true)
    expect(libraryFiles(box.sandbox.library)).toEqual([
      'pasted/pasted-conversation-2.curt',
      'pasted/pasted-conversation.curt'
    ])
    expectClean(d)
  })

  test('pasting the same titled conversation twice reports "updated existing"', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const text = 'You: what time?\nassistant: noon.'

    await paste(page, 'Support thread', text)
    await expect(ui.card(page, 'Support thread')).toBeVisible()
    await paste(page, 'Support thread', text)

    await expect(ui.bannerItems(page)).toHaveText(['updated existing — pasted/support-thread.curt'])
    await expect(ui.cards(page)).toHaveCount(1)
    expect(await rowsOf(page)).toHaveLength(1)
    expect(libraryFiles(box.sandbox.library)).toEqual(['pasted/support-thread.curt'])
    expectClean(d)
  })

  test('an empty paste fails with its own message and writes nothing', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    await paste(page, 'Empty', '   ')

    await expect(ui.pasteDialog(page)).toHaveCount(0)
    await expect(ui.bannerItems(page, 'failed')).toHaveText(['nothing to import — paste is empty'])
    await expect(ui.cards(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })
})

test.describe('import failures', () => {
  test('an unsupported binary file is reported as unsupported and nothing is written', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const bin = path.join(drops, 'photo.png')
    fs.writeFileSync(
      bin,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
    )

    await importWithToolbar(page, [bin])

    await expect(ui.bannerItems(page, 'unsupported')).toHaveText(['plain text — use Paste import'])
    await expect(ui.cards(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('a .curt file with garbage inside fails and nothing is written', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const broken = path.join(drops, 'broken.curt')
    corruptFile(broken)

    await importWithToolbar(page, [broken])

    await expect(ui.bannerItems(page, 'failed')).toHaveText(['invalid .curt file'])
    await expect(ui.cards(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })

  test('a .curt dated outside JavaScript\'s date range names the date limit and nothing is written', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const far = writeCurt(drops, { title: 'Far future', createdAt: 1e17 })

    await importWithToolbar(page, [far])

    await expect(ui.bannerItems(page, 'failed')).toHaveText(['date out of range — deskcurt cannot open this file'])
    await expect(ui.cards(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expect(libraryFiles(box.sandbox.library)).toEqual([])
    expectClean(d)
  })
})

test.describe('import banner and NEEDS HELP tray', () => {
  test('converted lines auto-dismiss after a few seconds while failure lines stay', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const broken = path.join(drops, 'broken.curt')
    corruptFile(broken)

    await importWithToolbar(page, [writeCurt(drops, { title: 'Good one' }), broken])

    await expect(ui.bannerItems(page)).toHaveText(['curt/good-one.curt', 'invalid .curt file'])
    await expect(ui.bannerItems(page, 'converted')).toHaveCount(0)
    await expect(ui.banner(page)).toBeVisible()
    await expect(ui.bannerItems(page, 'failed')).toHaveText(['invalid .curt file'])
    expectClean(d)
  })

  test('dismissing failure lines moves them to the NEEDS HELP tray', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const broken = path.join(drops, 'broken.curt')
    corruptFile(broken)

    await importWithToolbar(page, [broken, copyFixture('plain.txt', drops)])
    await expect(ui.bannerItems(page)).toHaveText(['invalid .curt file', 'plain text — use Paste import'])

    await ui.dismissBanner(page).click()
    await expect(ui.banner(page)).toHaveCount(0)
    await expect(ui.needsHelpBadge(page)).toHaveText('2')
    await expect(ui.needsHelpItems(page)).toHaveCount(0)

    await ui.needsHelpHead(page).click()
    await expect(ui.needsHelpHead(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(ui.needsHelpItems(page)).toHaveCount(2)
    await expect(ui.needsHelpItemTags(page)).toHaveText(['FAILED', 'UNSUPPORTED'])
    await expect(ui.needsHelpReasons(page)).toHaveText(['invalid .curt file', 'plain text — use Paste import'])

    await ui.needsHelp(page).getByRole('button', { name: 'Dismiss item' }).first().click()
    await expect(ui.needsHelpBadge(page)).toHaveText('1')
    await expect(ui.needsHelpReasons(page)).toHaveText(['plain text — use Paste import'])

    await ui.clearAllHelp(page).click()
    await expect(ui.needsHelp(page)).toHaveCount(0)
    expect(await rowsOf(page)).toEqual([])
    expectClean(d)
  })

  test('IMPORT stays clickable while a failure banner is showing', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const broken = path.join(drops, 'broken.curt')
    corruptFile(broken)
    await importWithToolbar(page, [broken])
    await expect(ui.bannerItems(page, 'failed')).toHaveText(['invalid .curt file'])

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
    await chooser.setFiles([writeCurt(drops, { title: 'Second import' })])
    await expect(ui.card(page, 'Second import')).toBeVisible()
  })

  test('a failure banner covers neither the toolbar buttons nor the reading pane controls', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const broken = path.join(drops, 'broken.curt')
    corruptFile(broken)

    await importWithToolbar(page, [writeCurt(drops, { title: 'Readable' })])
    await expect(ui.card(page, 'Readable')).toBeVisible()
    await ui.dismissBanner(page).click()
    await ui.card(page, 'Readable').click()
    await expect(ui.reveal(page)).toBeVisible()

    await importWithToolbar(page, [broken])
    await expect(ui.bannerItems(page, 'failed')).toHaveText(['invalid .curt file'])

    const banner = await ui.banner(page).boundingBox()
    if (banner === null) throw new Error('the import banner is not rendered')
    const controls = {
      IMPORT: ui.importBtn(page),
      PASTE: ui.pasteBtn(page),
      'pane close': ui.paneClose(page),
      'pane expand': ui.paneExpand(page),
      REVEAL: ui.reveal(page),
      // Measured only: COPY writes the real Windows clipboard.
      COPY: page.getByRole('button', { name: 'COPY', exact: true })
    }
    for (const [name, control] of Object.entries(controls)) {
      const rect = await control.boundingBox()
      if (rect === null) throw new Error(`${name} is not rendered`)
      expect(intersects(banner, rect), `${name} sits under the import banner`).toBe(false)
    }

    // Still whole on screen at the default window size (1280x800).
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
    expect(banner.x).toBeGreaterThanOrEqual(0)
    expect(banner.y).toBeGreaterThanOrEqual(0)
    expect(banner.x + banner.width).toBeLessThanOrEqual(viewport.width)
    expect(banner.y + banner.height).toBeLessThanOrEqual(viewport.height)
    expectClean(d)
  })

  test('a second import while a failure banner is still up keeps the earlier failures', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const broken = path.join(drops, 'broken.curt')
    corruptFile(broken)

    await importWithToolbar(page, [broken])
    await expect(ui.bannerItems(page, 'failed')).toHaveText(['invalid .curt file'])

    await importWithToolbar(page, [copyFixture('plain.txt', drops)])
    await expect(ui.bannerItems(page)).toHaveText(['invalid .curt file', 'plain text — use Paste import'])

    await importWithToolbar(page, [writeCurt(drops, { title: 'Good one' })])
    // The banner lists earlier failures first, then the newest batch.
    await expect(ui.bannerItems(page)).toHaveText([
      'invalid .curt file',
      'plain text — use Paste import',
      'curt/good-one.curt'
    ])

    await expect(ui.bannerItems(page, 'converted')).toHaveCount(0)
    await ui.dismissBanner(page).click()
    await expect(ui.needsHelpBadge(page)).toHaveText('2')
    await expect(ui.card(page, 'Good one')).toBeVisible()
    expect(await rowsOf(page)).toHaveLength(1)
    expectClean(d)
  })
})

test.describe('dedup', () => {
  test('importing the identical file twice reports "updated existing" and the library does not grow', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')
    const src = copyFixture('real.curt', drops)

    await importWithToolbar(page, [src])
    await expect(ui.card(page, 'Basic conversation')).toBeVisible()
    await importWithToolbar(page, [src])

    await expect(ui.bannerItems(page)).toHaveText(['updated existing — curt/basic-conversation.curt'])
    await expect(ui.cards(page)).toHaveCount(1)
    expect(await rowsOf(page)).toHaveLength(1)
    expect(libraryFiles(box.sandbox.library)).toEqual(['curt/basic-conversation.curt'])
    expectClean(d)
  })
})

test.describe('path safety', () => {
  test('hostile titles slugify to safe names inside the library', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const drops = box.sandbox.dir('drops')

    await importWithToolbar(page, [
      writeCurt(drops, { title: '..\\..\\evil' }, 'a.curt'),
      writeCurt(drops, { title: 'C:\\Windows\\evil' }, 'b.curt'),
      writeCurt(drops, { title: '../../outside' }, 'c.curt'),
      writeCurt(drops, { title: '会議', createdAt: 1709251200000 }, 'd.curt')
    ])

    await expect(ui.cards(page)).toHaveCount(4)
    const expected = ['curt/c-windows-evil.curt', 'curt/evil.curt', 'curt/outside.curt', 'curt/untitled-20240301.curt']
    expect((await rowsOf(page)).map(r => r.relPath).sort()).toEqual(expected)
    expect(libraryFiles(box.sandbox.library)).toEqual(expected)
    for (const rel of expected) expect(fs.existsSync(path.join(box.sandbox.library, rel))).toBe(true)
    expect(listFiles(drops)).toEqual(['a.curt', 'b.curt', 'c.curt', 'd.curt'])
    expect(fs.existsSync(path.join(box.sandbox.root, 'evil.curt'))).toBe(false)
    expect(fs.existsSync(path.join(box.sandbox.root, 'outside.curt'))).toBe(false)
    expectClean(d)
  })

  test('a .curt nested in a subfolder lands flat under curt/', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const deep = path.join(box.sandbox.dir('drops'), 'nested', 'deep')
    fs.mkdirSync(deep, { recursive: true })

    await importWithToolbar(page, [writeCurt(deep, { title: 'Nested thing' })])

    await expect(ui.card(page, 'Nested thing')).toBeVisible()
    expect(await rowsOf(page)).toMatchObject([{ relPath: 'curt/nested-thing.curt', source: 'curt', title: 'Nested thing' }])
    expect(libraryFiles(box.sandbox.library)).toEqual(['curt/nested-thing.curt'])
    expect(libraryCurts(box.sandbox.library)).toEqual(['curt/nested-thing.curt'])
    expectClean(d)
  })
})

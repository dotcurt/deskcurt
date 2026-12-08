import { test, expect } from './helpers/fixture'
import { ui } from './helpers/ui'
import { rowsOf, settingsOf } from './helpers/launch'
import { makeChatgptZip } from './helpers/fixtures'
import path from 'node:path'

/**
 * Harness smoke test: proves the launcher, the isolation seams and the main
 * import door against the real built app. If this file fails, every other
 * spec's results are noise.
 */
test.describe('harness', () => {
  test('launches inside the sandbox and shows the empty pitch', async ({ box }) => {
    const d = await box.launch()
    const page = d.page

    expect(await d.app.evaluate(({ app }) => app.getPath('userData'))).toBe(box.sandbox.userData)
    expect(await settingsOf(page)).toEqual({ library: box.sandbox.library, defaultMode: 'normal', writable: true })
    await expect(ui.emptyTitle(page)).toBeVisible()
    expect(await rowsOf(page)).toEqual([])
  })

  test('a first run with no settings writes only inside the sandbox', async ({ box }) => {
    const d = await box.launch({ settings: undefined })
    // No settings.json was written → the app falls back to DESKCURT_LIBRARY.
    expect(await settingsOf(d.page)).toMatchObject({ library: box.sandbox.library })
    await expect(ui.emptyTitle(d.page)).toBeVisible()
  })

  test('imports a ChatGPT export zip through the IMPORT button', async ({ box }) => {
    const d = await box.launch()
    const page = d.page
    const zip = makeChatgptZip(path.join(box.sandbox.dir('drops'), 'smoke.zip'), ['Kyoto trip planning', 'Sourdough starter'])

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
    await chooser.setFiles(zip)

    await expect(ui.cards(page)).toHaveCount(2)
    await expect(ui.card(page, 'Kyoto trip planning')).toBeVisible()
    await expect(ui.card(page, 'Sourdough starter')).toBeVisible()
    expect((await rowsOf(page)).map(r => r.source)).toEqual(['chatgpt', 'chatgpt'])
    expect(await d.revealedPaths()).toEqual([])
  })
})

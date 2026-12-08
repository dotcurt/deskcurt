import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { rowsOf } from './launch'
import { readJson, writeCurt } from './fixtures'
import { ui } from './ui'
import type { WatchedSettings } from '../../../src/main/settings'
import type { DeskcurtApi, WatchFolder } from '../../../src/shared/types'

/**
 * Private helpers for the watch-folder and index-rebuild specs (30, 31).
 *
 * Two facts about the app drive what these assert:
 *   - a watched-folder ingest updates the index but never reaches the
 *     renderer (nothing broadcasts library:changed), so ingestion is read
 *     straight from the index through rowsOf;
 *   - the index hands out ids in ingest order, so titles sorted by id show
 *     the order conversations landed.
 */

const watchRow = (page: Page, folder: string) => page.locator('.settings .settings-row', { hasText: folder })

/** The dot on a watch row while its watcher is live (Settings.tsx adds `-off` only to dead ones). */
export const activeDot = (page: Page, folder: string) =>
  watchRow(page, folder).locator('.watch-dot:not(.watch-dot-off)')

export const settingsFile = (userData: string): string => path.join(userData, 'settings.json')

export const persistedSettings = (userData: string): WatchedSettings =>
  readJson<WatchedSettings>(settingsFile(userData))

/** watchList as the Settings screen reads it: `{ path, active }` per persisted folder. */
export const watchList = (page: Page): Promise<WatchFolder[]> =>
  page.evaluate(() => (window as unknown as { deskcurt: DeskcurtApi }).deskcurt.watchList())

/** Index titles in id order — the order the conversations were ingested. */
export async function titlesOf(page: Page): Promise<string[]> {
  return [...(await rowsOf(page))].sort((a, b) => a.id - b.id).map(r => r.title)
}

/** Add `folder` through the Settings screen; resolves once its row shows an active dot. */
export async function addWatchFolder(page: Page, folder: string): Promise<void> {
  await ui.openSettings(page).click()
  await ui.watchInput(page).fill(folder)
  await ui.watchAdd(page).click()
  await expect(activeDot(page, folder)).toBeVisible()
  await expect(ui.watchInput(page)).toHaveValue('')
}

/**
 * Absence check: `read` must keep returning `want` for the whole window.
 * For doors with no completion signal (a removed watcher, a refused drop)
 * staying put for longer than any real ingest takes is the only proof.
 */
export async function expectStays<T>(read: () => Promise<T>, want: T, windowMs = 3000): Promise<void> {
  const until = Date.now() + windowMs
  while (Date.now() < until) {
    assert.deepStrictEqual(await read(), want)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** A .curt written straight into the library under `relDir` (created as needed) — a hand-managed library. */
export function seedCurt(library: string, relDir: string, title: string, filename: string): string {
  const dir = path.join(library, relDir)
  fs.mkdirSync(dir, { recursive: true })
  return writeCurt(dir, { title }, filename)
}

/** The IMPORT button door, as a user picking files would. */
export async function importThroughButton(page: Page, files: string[]): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui.importBtn(page).click()])
  await chooser.setFiles(files)
}

/** Open Settings, press REBUILD INDEX; resolves with the count shown in the note. */
export async function rebuildFromSettings(page: Page): Promise<number> {
  await ui.openSettings(page).click()
  await ui.rebuildIndex(page).click()
  await expect(ui.settingsNote(page)).toHaveText(/^rebuilt: \d+ conversations$/)
  const text = await ui.settingsNote(page).textContent()
  const count = /^rebuilt: (\d+) conversations$/.exec(text ?? '')
  if (!count) throw new Error(`unexpected rebuild note: ${text}`)
  return Number(count[1])
}

/**
 * Re-create a just-deleted watched folder. Windows keeps a deleted directory
 * that still has an open watch handle in "delete pending", so the first
 * mkdir can lose to the old handle letting go.
 */
export async function recreateFolder(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      return
    } catch (e) {
      if (attempt >= 20) throw e
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

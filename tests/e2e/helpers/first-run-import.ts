import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import AdmZip from 'adm-zip'
import zlib from 'node:zlib'
import type { Deskcurt } from './launch'
import { listFiles } from './fixtures'
import { ui } from './ui'
import type { ViewerConversation } from '../../../src/shared/types'

/** Drive the hidden file input through `trigger` and answer the chooser with `paths`. */
export async function pickFiles(page: Page, trigger: () => Promise<void>, paths: string[]): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()])
  await chooser.setFiles(paths)
}

export function importWithToolbar(page: Page, paths: string[]): Promise<void> {
  return pickFiles(page, () => ui.importBtn(page).click(), paths)
}

export function importWithEmptyBox(page: Page, paths: string[]): Promise<void> {
  return pickFiles(page, () => ui.emptyBox(page).click(), paths)
}

/** Everything in a library except the `.deskcurt` index folder (relative, sorted). */
export function libraryFiles(library: string): string[] {
  return listFiles(library).filter(f => !f.startsWith('.deskcurt/'))
}

/**
 * Count the app's directory-picker prompts from now on. stubDesktop replaces
 * the picker but does not record calls, and a cancelled CHANGE has no other
 * visible effect to wait on.
 */
export async function countPicks(d: Deskcurt): Promise<() => Promise<number>> {
  await d.app.evaluate(({ dialog }) => {
    const picker = dialog as unknown as { showOpenDialog: (...args: unknown[]) => Promise<unknown> }
    const state = { picks: 0 }
    ;(globalThis as unknown as { __e2ePicks?: { picks: number } }).__e2ePicks = state
    const previous = picker.showOpenDialog.bind(dialog)
    picker.showOpenDialog = async (...args: unknown[]) => {
      state.picks += 1
      return previous(...args)
    }
  })
  return () =>
    d.app.evaluate(() => (globalThis as unknown as { __e2ePicks?: { picks: number } }).__e2ePicks?.picks ?? 0)
}

/**
 * Record every distinct `.import-progress` text the banner shows, in order.
 * A small zip finishes far too fast to poll, so the spec reads the log once
 * the results are up.
 */
export async function recordZipProgress(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __e2eProgress: string[] }
    w.__e2eProgress = []
    const record = (): void => {
      const el = document.querySelector('.import-progress')
      if (el?.textContent != null && w.__e2eProgress[w.__e2eProgress.length - 1] !== el.textContent) {
        w.__e2eProgress.push(el.textContent)
      }
    }
    new MutationObserver(record).observe(document.querySelector('.app') as Node, {
      childList: true,
      subtree: true,
      characterData: true
    })
  })
  return () => page.evaluate(() => (window as unknown as { __e2eProgress: string[] }).__e2eProgress)
}

/**
 * Drop named files on the app root. The File objects carry no disk path
 * (webUtils returns '' for them), so this only exercises the renderer's drop
 * handler — enough to prove a guarded door stays shut.
 */
export async function dropVirtualFiles(page: Page, names: string[]): Promise<void> {
  await page.evaluate((fileNames: string[]) => {
    const dt = new DataTransfer()
    for (const n of fileNames) dt.items.add(new File(['x'], n))
    document
      .querySelector('.app')
      ?.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  }, names)
}

export function makeZip(outPath: string, files: Record<string, Buffer | string>): string {
  const zip = new AdmZip()
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, typeof content === 'string' ? Buffer.from(content, 'utf8') : content)
  }
  zip.writeZip(outPath)
  return outPath
}

interface RawEntry { name: string; data: string }

/** Stored (uncompressed) zip bytes with unfiltered entry names — adm-zip sanitizes '../' at add time. */
export function rawZipBytes(entries: RawEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const { name: entryName, data: content } of entries) {
    const name = Buffer.from(entryName, 'utf8')
    const data = Buffer.from(content, 'utf8')
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, eocd])
}

/** Sorted banner line texts — order-independent comparison for multi-door batches. */
export async function bannerTexts(page: Page, state?: 'converted' | 'failed' | 'unsupported'): Promise<string[]> {
  return (await ui.bannerItems(page, state).allTextContents()).sort()
}

export function readConversation(page: Page, relPath: string): Promise<ViewerConversation> {
  return page.evaluate(
    rel =>
      (window as unknown as { deskcurt: { readConversation(p: string): Promise<ViewerConversation> } }).deskcurt.readConversation(rel),
    relPath
  )
}

const MAIN_CRASH = /JavaScript error occurred in the main process|UnhandledPromiseRejection|uncaught exception/i

/** No renderer console errors and no main-process crash text for the whole run. */
export function expectClean(d: Deskcurt): void {
  expect(d.rendererErrors).toEqual([])
  expect(d.mainOutput).not.toMatch(MAIN_CRASH)
}

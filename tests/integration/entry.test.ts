import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Entry-point guard: electron-vite's default main-process resolution once
 * picked src/main/index.ts (the DB module) over main.ts, so out/main/ shipped
 * with no BrowserWindow and package.json's "main" pointed at nothing — the app
 * never booted. CI builds before testing; locally this stays hermetic by
 * skipping whenever out/ hasn't been built yet.
 */
const outMain = path.resolve(__dirname, '../../out/main')

describe.skipIf(!fs.existsSync(path.join(outMain, 'main.js')))('built app entry', () => {
  it('emits out/main/main.js containing the BrowserWindow entry', () => {
    const main = fs.readFileSync(path.join(outMain, 'main.js'), 'utf8')
    expect(main).toContain('BrowserWindow')
  })

  it('emits the zip sweep worker next to the main entry', () => {
    expect(fs.existsSync(path.join(outMain, 'convert-worker.js'))).toBe(true)
  })
})

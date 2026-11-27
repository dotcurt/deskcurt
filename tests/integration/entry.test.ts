import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Worker } from 'node:worker_threads'
import AdmZip from 'adm-zip'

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

  it('convert-worker exits after posting done (no leaked thread)', async () => {
    const workerPath = path.join(outMain, 'convert-worker.js')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskcurt-worker-'))
    try {
      const zip = new AdmZip()
      const conv = [{ title: 'exit-probe', create_time: 1730000000, mapping: { a: { message: { author: { role: 'user' }, content: { parts: ['bye'] } } } } }]
      zip.addFile('conversations.json', Buffer.from(JSON.stringify(conv)))
      const zipPath = path.join(tmp, 'probe.zip')
      zip.writeZip(zipPath)
      const worker = new Worker(workerPath)
      const done = new Promise<void>((resolve, reject) => {
        const onMessage = (m: { type: string }): void => {
          if (m.type === 'done') {
            worker.off('message', onMessage)
            resolve()
          } else if (m.type === 'fatal') {
            worker.off('message', onMessage)
            reject(new Error(`worker aborted: unexpected terminal message`))
          }
        }
        worker.on('message', onMessage)
        worker.once('error', reject)
      })
      const exit = new Promise<boolean>((resolve) => worker.once('exit', () => resolve(true)))
      worker.postMessage({ zipPath })
      await done
      // the thread must wind down on its own; a live worker per sweep leaks
      const exited = await Promise.race([exit, new Promise<boolean>((r) => setTimeout(() => r(false), 3000))])
      expect(exited).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

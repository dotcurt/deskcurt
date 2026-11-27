import fs from 'node:fs'
import { parentPort } from 'node:worker_threads'
import { extractUnits, convertUnit, ZipAbort } from '../zip'
import type { WorkerMsg } from '../zip'

/**
 * Conversion-only worker for the bulk zip sweep. It extracts and converts but
 * NEVER touches the SQLite index or the library directory — .curt writes and
 * index upserts stay on the main thread (single db writer). Messages flow one
 * way: start(total) -> one message per unit -> done, or a single fatal.
 */
parentPort?.on('message', (m: { zipPath: string }) => {
  void run(m.zipPath)
})

async function run(zipPath: string): Promise<void> {
  const port = parentPort
  if (!port) return
  try {
    const sweep = await extractUnits(zipPath)
    try {
      const start: WorkerMsg = { type: 'start', total: sweep.units.length }
      port.postMessage(start)
      for (const unit of sweep.units) port.postMessage(convertUnit(unit))
      port.postMessage({ type: 'done' } satisfies WorkerMsg)
      // The parentPort listener pins the event loop — without close() every
      // successful sweep leaks a live worker thread. close() after the final
      // message lets the queued done flush, then the worker exits.
      port.close()
    } finally {
      fs.rmSync(sweep.tempDir, { recursive: true, force: true })
    }
  } catch (e) {
    const reason = e instanceof ZipAbort ? e.message : 'zip sweep failed in worker'
    const fatal: WorkerMsg = { type: 'fatal', reason }
    port.postMessage(fatal)
    port.close()
  }
}

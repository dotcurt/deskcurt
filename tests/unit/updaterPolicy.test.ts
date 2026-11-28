import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '../..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const mainSrc = readFileSync(path.join(root, 'src/main/main.ts'), 'utf8')

/**
 * Updater policy guards. electron-updater RETHROWS after emitting 'error',
 * so an uncaught checkForUpdatesAndNotify() rejects at boot when offline;
 * its default autoInstallOnAppQuit silently installs unsigned exes at quit;
 * and a dot-named NSIS artifact diverges from latest.yml's dash-renamed path
 * (feed 404s on first update). Each guard pins one of those invariants.
 */
describe('updater policy', () => {
  it('NSIS artifact is dash-native: artifactName set with no spaces', () => {
    const name: string | undefined = pkg.build?.win?.artifactName ?? pkg.build?.artifactName
    expect(name).toBe('deskcurt-${version}.${ext}')
    // electron-updater renames spaces to dashes when it writes latest.yml —
    // a space in artifactName guarantees the feed path and the uploaded
    // filename diverge. Guard at the source: no whitespace in the pattern.
    expect(/\s/.test(name ?? '')).toBe(false)
  })

  it('checkForUpdatesAndNotify is caught — no unhandled rejection at offline boot', () => {
    // electron-updater rethrows after emitting 'error'; the promise must be
    // caught, not fired with void.
    expect(mainSrc).toMatch(/checkForUpdatesAndNotify\(\)\s*\n?\s*\.catch\(/)
    expect(mainSrc).not.toMatch(/void autoUpdater\.checkForUpdatesAndNotify\(\)/)
  })

  it('updater is check-only: autoDownload disabled before checking', () => {
    const setPos = mainSrc.indexOf('autoUpdater.autoDownload = false')
    const checkPos = mainSrc.indexOf('checkForUpdatesAndNotify()')
    expect(setPos).toBeGreaterThan(-1)
    expect(checkPos).toBeGreaterThan(setPos)
  })
})

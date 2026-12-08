import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defaultLibrary } from '../../src/main/library'

/**
 * The two seams the Playwright suite (tests/e2e) relies on to run the real
 * app without touching a real library or the user's focus. main.ts cannot be
 * imported under vitest (it touches Electron at module load), so the window
 * seam is asserted on the source and, like tests/integration/entry.test.ts,
 * on the compiled entry when out/ has been built.
 */

const savedLibrary = process.env.DESKCURT_LIBRARY

afterEach(() => {
  if (savedLibrary == null) delete process.env.DESKCURT_LIBRARY
  else process.env.DESKCURT_LIBRARY = savedLibrary
})

describe('defaultLibrary (DESKCURT_LIBRARY seam)', () => {
  it('falls back to ~/deskcurt when the env is unset, empty or relative', () => {
    const home = path.join(os.homedir(), 'deskcurt')
    delete process.env.DESKCURT_LIBRARY
    expect(defaultLibrary()).toBe(home)
    process.env.DESKCURT_LIBRARY = ''
    expect(defaultLibrary()).toBe(home)
    process.env.DESKCURT_LIBRARY = 'relative/lib'
    expect(defaultLibrary()).toBe(home)
  })

  it('returns an absolute override as-is', () => {
    const abs = path.join(os.tmpdir(), 'deskcurt-seam-lib')
    process.env.DESKCURT_LIBRARY = abs
    expect(defaultLibrary()).toBe(abs)
  })
})

const root = path.resolve(__dirname, '../..')
const mainTs = fs.readFileSync(path.join(root, 'src/main/main.ts'), 'utf8')
const compiled = path.join(root, 'out/main/main.js')

// Whitespace- and quote-flexible: the compiled entry uses double quotes.
const SEAM = {
  flag: /const E2E_WINDOW = process\.env\.DESKCURT_E2E === ['"]1['"]/,
  show: /show: !E2E_WINDOW/,
  hidden: /if \(E2E_WINDOW\) \{\s*win\.setOpacity\(0\)\s*win\.showInactive\(\)\s*\}/
}

describe('window seam (DESKCURT_E2E)', () => {
  it('gates the invisible window on DESKCURT_E2E === "1"', () => {
    expect(mainTs).toMatch(SEAM.flag)
    expect(mainTs).toMatch(SEAM.show)
    expect(mainTs).toMatch(SEAM.hidden)
  })

  it('shows a normal window when the env is absent', () => {
    // E2E_WINDOW is false for any other env value, so `show` is true and the
    // setOpacity(0) + showInactive() pair is skipped: it lives inside the
    // `if (E2E_WINDOW)` block alone.
    const e2eBlock = mainTs.match(SEAM.hidden)
    expect(e2eBlock).not.toBeNull()
    const outside = mainTs.replace(SEAM.hidden, '')
    expect(outside).not.toMatch(/setOpacity\(0\)/)
    expect(outside).not.toMatch(/showInactive\(\)/)
  })
})

describe.skipIf(!fs.existsSync(compiled))('built window seam', () => {
  it('out/main/main.js carries the same seam', () => {
    const main = fs.readFileSync(compiled, 'utf8')
    expect(main).toMatch(/E2E_WINDOW = process\.env\.DESKCURT_E2E === ["']1["']/)
    expect(main).toMatch(SEAM.show)
    expect(main).toMatch(/if \(E2E_WINDOW\) \{[\s\S]*?win\.setOpacity\(0\)[\s\S]*?win\.showInactive\(\)[\s\S]*?\}/)
  })
})

import { describe, it, expect } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import { resolveInside } from '../../src/main/containment'

// Security boundary: relPath arrives from the renderer (untrusted). This
// matrix is pinned so refactors cannot quietly open a traversal hole.
describe('resolveInside', () => {
  const lib = path.join(os.tmpdir(), 'deskcurt-containment')

  it('accepts plain relative paths and resolves them inside the library', () => {
    expect(resolveInside(lib, 'ok.curt')).toBe(path.resolve(lib, 'ok.curt'))
    expect(resolveInside(lib, 'chatgpt/sub/x.curt')).toBe(path.resolve(lib, 'chatgpt/sub/x.curt'))
  })

  it('rejects upward traversal and drive/absolute/UNC escapes', () => {
    for (const evil of ['../evil', '/abs', 'C:\\evil', 'C:evil', '//srv/share', 'a/../../b', '..\\evil', '']) {
      expect(() => resolveInside(lib, evil), `should reject ${JSON.stringify(evil)}`).toThrow()
    }
  })

  it('rejects non-string input', () => {
    for (const bad of [null, undefined, 42, {}, []]) {
      // @ts-expect-error deliberately hostile input
      expect(() => resolveInside(lib, bad)).toThrow()
    }
  })

  it('treats the library root itself as valid', () => {
    expect(resolveInside(lib, '.')).toBe(path.resolve(lib))
  })
})

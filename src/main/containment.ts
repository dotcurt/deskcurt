import path from 'node:path'

/**
 * Security boundary: relPath values arrive from the renderer (untrusted).
 * Reject absolute paths, Windows drive prefixes, UNC paths, and '..'
 * traversal — then confirm the resolved path stays inside the library root.
 * Exported standalone with a pinned test matrix (tests/unit/containment.test.ts)
 * so refactors cannot quietly open a traversal hole.
 */
export function resolveInside(library: string, relPath: string): string {
  if (typeof relPath !== 'string' || relPath === '') throw new Error('invalid relPath')
  if (path.isAbsolute(relPath)) throw new Error('relPath must be relative')
  if (/^[a-zA-Z]:/.test(relPath)) throw new Error('relPath must not contain a drive prefix')
  if (relPath.startsWith('//') || relPath.startsWith('\\\\')) throw new Error('relPath must not be a UNC path')
  if (relPath.split(/[\\/]+/).includes('..')) throw new Error('relPath must not traverse upward')
  const root = path.resolve(library)
  const abs = path.resolve(root, relPath)
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('relPath escapes the library')
  return abs
}

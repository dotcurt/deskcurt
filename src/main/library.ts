import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function slugify(title: string, max = 56): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '')
  return slug || 'untitled'
}

export function uniquify(dir: string, filename: string): string {
  const ext = path.extname(filename)
  const base = path.basename(filename, ext)
  let candidate = path.join(dir, filename)
  let n = 1
  while (fs.existsSync(candidate)) {
    n += 1
    candidate = path.join(dir, `${base}-${n}${ext}`)
  }
  return candidate
}

export function sourceDir(library: string, source: string): string {
  // slugify keeps a hostile source string ('../evil', absolute paths) from
  // escaping the library root.
  const dir = path.join(library, slugify(source))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function defaultLibrary(): string {
  // An absolute DESKCURT_LIBRARY (set by the E2E harness) keeps a first run
  // from writing its index into the real ~/deskcurt.
  const override = process.env.DESKCURT_LIBRARY
  if (override != null && override !== '' && path.isAbsolute(override)) return override
  return path.join(os.homedir(), 'deskcurt')
}

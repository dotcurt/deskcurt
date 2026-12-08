import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { defaultLibrary } from './library'
import type { Mode } from '../shared/types'

export interface WatchedSettings { library: string; defaultMode: Mode; watched: string[] }

const MODES: Mode[] = ['normal', 'lite']

/**
 * Validate/merge a parsed settings.json blob onto defaults. Pure — no electron,
 * no fs — so it is unit-testable headless. Wrong-typed keys fall back to the
 * default per-key; a watched array keeps only its string entries.
 */
export function mergeSettings(blob: unknown): WatchedSettings {
  const o: Record<string, unknown> = typeof blob === 'object' && blob !== null && !Array.isArray(blob)
    ? blob as Record<string, unknown>
    : {}
  return {
    library: typeof o.library === 'string' && o.library.trim() !== '' ? o.library : defaultLibrary(),
    defaultMode: MODES.includes(o.defaultMode as Mode) ? o.defaultMode as Mode : 'normal',
    watched: Array.isArray(o.watched) ? o.watched.filter((p): p is string => typeof p === 'string') : []
  }
}

const file = (): string => path.join(app.getPath('userData'), 'settings.json')

/**
 * Degraded read-only probe for the library dir (Task 17): fs.accessSync W_OK
 * in a try/catch, for an EXISTING DIRECTORY only. Pure fs — no electron — so
 * it is unit-testable headless. The directory check comes first because on
 * Windows accessSync W_OK degenerates to an existence check (ACLs are not
 * POSIX bits) and passes for a regular file — a path that is missing or not
 * a folder is a dead library, never a writable one. A read-only DIRECTORY is
 * still invisible to the probe on Windows; that is acceptable — the banner is
 * a convenience signal, and real write failures still surface through IPC
 * rejections.
 */
export function libraryWritable(library: string): boolean {
  try {
    if (!fs.statSync(library).isDirectory()) return false
    fs.accessSync(library, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

export function loadSettings(): WatchedSettings {
  try {
    return mergeSettings(JSON.parse(fs.readFileSync(file(), 'utf8')))
  } catch {
    return mergeSettings(undefined)
  }
}

export function saveSettings(s: WatchedSettings): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), JSON.stringify(s, null, 2))
}

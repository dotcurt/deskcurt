import AdmZip from 'adm-zip'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Test material builders. Everything here derives from the small committed
 * fixtures in tests/fixtures/ (synthetic — no real conversations).
 */

const FIXTURES = path.resolve(__dirname, '../../fixtures')

export function loadFixture<T = unknown>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as T
}

export function copyFixture(name: string, destDir: string, newName = name): string {
  const dest = path.join(destDir, newName)
  fs.copyFileSync(path.join(FIXTURES, name), dest)
  return dest
}

// ---- .curt builder ----

export interface CurtMessage {
  role: string
  content: string
}

export interface CurtSpec {
  title?: string
  id?: string
  /** epoch milliseconds; defaults to the fixture's */
  createdAt?: number
  messages?: CurtMessage[]
}

interface CurtFile {
  curt: string
  version: number
  conversation: {
    id: string
    title: string
    createdAt: number
    updatedAt: number
    messages: Array<{ id: string; role: string; content: string; timestamp: number }>
  }
}

const TEMPLATE = loadFixture<CurtFile>('real.curt')

/** A valid .curt document with the fixture's shape and the given overrides. */
export function curt(spec: CurtSpec = {}): CurtFile {
  const t = TEMPLATE.conversation
  const createdAt = spec.createdAt ?? t.createdAt
  const messages = spec.messages ?? t.messages.map(m => ({ role: m.role, content: m.content }))
  return {
    ...TEMPLATE,
    conversation: {
      ...t,
      id: spec.id ?? t.id,
      title: spec.title ?? t.title,
      createdAt,
      updatedAt: createdAt + 10_000,
      messages: messages.map((m, i) => ({ id: `m${i + 1}`, role: m.role, content: m.content, timestamp: createdAt + i * 1000 }))
    }
  }
}

/** Write a .curt file and return its absolute path. `filename` defaults to a safe slug of the title. */
export function writeCurt(dir: string, spec: CurtSpec = {}, filename?: string): string {
  const doc = curt(spec)
  const name = filename ?? `${slug(doc.conversation.title)}.curt`
  const dest = path.join(dir, name)
  fs.writeFileSync(dest, JSON.stringify(doc, null, 1))
  return dest
}

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'untitled'
  )
}

// ---- other import doors ----

/** A ChatGPT-style export zip (conversations.json) with one conversation per title. */
export function makeChatgptZip(outPath: string, titles: string[]): string {
  // Derived from tests/fixtures/chatgpt-conversations.json, same recipe as
  // the manual ship gate.
  interface Node {
    message: { author: { role: string }; content: { parts: string[] } }
  }
  const base = loadFixture<Array<{ title: string; mapping: Record<string, Node> }>>('chatgpt-conversations.json')[0]
  const mk = (title: string, first: string): typeof base => ({
    ...base,
    title,
    mapping: { ...base.mapping, a: { ...base.mapping.a, message: { ...base.mapping.a.message, content: { parts: [first] } } } }
  })
  const z = new AdmZip()
  z.addFile(
    'conversations.json',
    Buffer.from(
      JSON.stringify(
        titles.map((t, i) => mk(t, `first user message for conversation ${i + 1}: ${t}`))
      )
    )
  )
  z.writeZip(outPath)
  return outPath
}

/** Overwrite a file with bytes that are not JSON — a corrupt conversation. */
export function corruptFile(p: string): void {
  fs.writeFileSync(p, Buffer.from([0x7b, 0xff, 0xfe, 0x00, 0x81, 0x13, 0x37, 0x42]))
}

/** Files in `dir` (recursive, forward-slash relative paths), sorted. */
export function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs)
      else out.push(path.relative(dir, abs).split(path.sep).join('/'))
    }
  }
  walk(dir)
  return out.sort()
}

/** .curt files in a library, relative — what the app could index. */
export function libraryCurts(library: string): string[] {
  return listFiles(library).filter(f => f.toLowerCase().endsWith('.curt'))
}

export function readJson<T = unknown>(p: string): T {
  return JSON.parse(fs.readFileSync(p, 'utf8')) as T
}

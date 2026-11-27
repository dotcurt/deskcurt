import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { convertChatgptConversation } from '../../src/main/converters/chatgpt'
import { writeCurt, parseCurt } from '../../src/main/converters/emit'

interface TestNode {
  message?: { author: { role: string }, content: { parts: unknown[] }, create_time?: number }
  children?: string[]
}
interface TestConversation {
  title: string
  create_time?: number
  mapping: Record<string, TestNode>
}

const conversation: TestConversation = {
  title: 'Trip plan',
  create_time: 1730000000,
  mapping: {
    root: { children: ['a', 'b'] },
    a: { message: { author: { role: 'user' }, content: { parts: ['what about kyoto in march?'] }, create_time: 1730000000 } },
    b: { message: { author: { role: 'assistant' }, content: { parts: ['Kyoto in March is great —', 'mild weather, plum blossom'] }, create_time: 1730000001 } }
  }
}

describe('convertChatgptConversation', () => {
  it('emits a valid .curt document with ordered messages', () => {
    const doc = convertChatgptConversation(conversation)
    expect(doc.title).toBe('Trip plan')
    expect(doc.messages.length).toBe(2)
    expect(doc.messages[0].role).toBe('user')
    expect(doc.messages[1].content).toContain('mild weather')
  })
  it('extracts text from content.parts arrays', () => {
    const doc = convertChatgptConversation(conversation)
    expect(doc.messages[1].content).toBe('Kyoto in March is great —\nmild weather, plum blossom')
  })
  it('skips system/meta nodes', () => {
    const c = structuredClone(conversation)
    c.mapping.sys = { message: { author: { role: 'system' }, content: { parts: ['You are helpful'] } } }
    c.mapping.root.children!.push('sys')
    expect(convertChatgptConversation(c).messages.length).toBe(2)
  })
  it('orders messages by create_time regardless of mapping key order', () => {
    const c = structuredClone(conversation)
    const entries = Object.entries(c.mapping)
    c.mapping = Object.fromEntries(entries.reverse())
    expect(convertChatgptConversation(c).messages[0].role).toBe('user')
  })
  it('handles real-ish export shape from fixtures', () => {
    const raw = JSON.parse(readFileSync(path.join(__dirname, '../fixtures/chatgpt-conversations.json'), 'utf8'))
    const doc = convertChatgptConversation(Array.isArray(raw) ? raw[0] : raw)
    expect(doc.messages.length).toBeGreaterThan(0)
  })
  it('drops nodes with non-curt roles (e.g. function)', () => {
    const c = structuredClone(conversation)
    c.mapping.fn = { message: { author: { role: 'function' }, content: { parts: ['tool output'] }, create_time: 1730000002 } }
    c.mapping.root.children!.push('fn')
    expect(convertChatgptConversation(c).messages.length).toBe(2)
  })
  it('skips nodes with no content (or no parts) without throwing', () => {
    const c = structuredClone(conversation)
    c.mapping.nocontent = { message: { author: { role: 'user' }, content: { parts: [] }, create_time: 1730000003 } }
    c.mapping.noparts = { message: { author: { role: 'user' } } as never }
    expect(convertChatgptConversation(c).messages.length).toBe(2)
  })
})

describe('emit round-trip (writeCurt -> parseCurt)', () => {
  it('produces a spec-valid envelope whose parse matches the doc', () => {
    const doc = convertChatgptConversation(conversation)
    const out = path.join(tmpdir(), `deskcurt-roundtrip-${process.pid}.curt`)
    writeCurt(doc, out)
    const parsed = parseCurt(readFileSync(out))
    expect(parsed).not.toBeNull()
    expect(parsed!.title).toBe(doc.title)
    expect(parsed!.messages).toEqual(doc.messages)
  })
  it('writeCurt throws a clear error on a doc with an invalid role', () => {
    const doc = convertChatgptConversation(conversation)
    const bad = { ...doc, messages: [...doc.messages, { role: 'function', content: 'x' }] } as never
    expect(() => writeCurt(bad, path.join(tmpdir(), `deskcurt-badrole-${process.pid}.curt`)))
      .toThrow(/invalid message role/)
  })
})

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { convertVia } from '../../src/main/converters/suite'

const fx = (f: string): string => path.join(__dirname, '../fixtures', f)
const raw = (f: string): string => readFileSync(fx(f), 'utf8')

describe('convertVia claude-code', () => {
  it('converts a Claude Code JSONL transcript to a CurtDoc', () => {
    const doc = convertVia('claude-code', raw('sample.jsonl'))
    expect(doc.title).toBe('hi')
    expect(doc.messages).toHaveLength(1)
    expect(doc.messages[0].role).toBe('user')
    expect(doc.messages[0].content).toBe('hi')
  })
  it('converts a multi-line JSONL transcript in order (string assistant content is harness noise and dropped)', () => {
    const doc = convertVia('claude-code', raw('multi.jsonl'))
    expect(doc.messages.map((m) => m.content)).toEqual(['a', 'c'])
    expect(doc.messages.map((m) => m.role)).toEqual(['user', 'user'])
  })
  it('emits epoch-second timestamps when the transcript carries time', () => {
    const jsonl = [
      JSON.stringify({ type: 'user', timestamp: '2026-01-15T10:00:00Z', message: { role: 'user', content: 'q' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-01-15T10:00:30Z', message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] } })
    ].join('\n')
    const doc = convertVia('claude-code', jsonl)
    expect(doc.createdAt).toBe('2026-01-15T10:00:00.000Z')
    expect(doc.messages).toHaveLength(2)
    expect(doc.messages[1].role).toBe('assistant')
    expect(doc.messages[1].timestamp).toBe(1768471230) // epoch seconds
  })
})

describe('convertVia claudeai', () => {
  it('converts a claude.ai export to a CurtDoc', () => {
    const doc = convertVia('claudeai', raw('claudeai-export.json'))
    expect(doc.title).toBe('conv')
    expect(doc.messages).toHaveLength(1)
    expect(doc.messages[0].role).toBe('user')
    expect(doc.messages[0].content).toBe('hi')
  })
  it('handles a BOM-prefixed export', () => {
    const doc = convertVia('claudeai', raw('bom-claudeai.json'))
    expect(doc.messages).toHaveLength(1)
  })
  it('throws on an unparseable export', () => {
    expect(() => convertVia('claudeai', 'not json')).toThrow()
  })
})

describe('convertVia wildchat', () => {
  it('converts a WildChat-1M record to a CurtDoc with ISO createdAt', () => {
    const doc = convertVia('wildchat', raw('wildchat-record.json'))
    expect(doc.title).toContain('curt format')
    expect(doc.createdAt).toBe('2024-01-15T10:30:05.000Z')
    expect(doc.messages).toHaveLength(2)
    expect(doc.messages[0].role).toBe('user')
    expect(doc.messages[1].role).toBe('assistant')
    expect(doc.messages[1].timestamp).toBe(1705314605) // epoch seconds
  })
  it('throws on a record without a usable conversation array', () => {
    expect(() => convertVia('wildchat', '{"conversation_hash":"x","conversation":{}}')).toThrow()
  })
})

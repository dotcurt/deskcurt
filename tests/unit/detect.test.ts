import { describe, it, expect } from 'vitest'
import { detectFormat } from '../../src/main/detect'
import path from 'node:path'

const fx = (f: string): string => path.join(__dirname, '../fixtures', f)

describe('detectFormat', () => {
  it('detects .curt by extension + envelope sniff', async () => {
    expect(await detectFormat(fx('real.curt'))).toBe('curt')
  })
  it('detects claude-code JSONL', async () => {
    expect(await detectFormat(fx('sample.jsonl'))).toBe('claude-code')
  })
  it('detects multi-line claude-code JSONL', async () => {
    expect(await detectFormat(fx('multi.jsonl'))).toBe('claude-code')
  })
  it('detects claude.ai export json', async () => {
    expect(await detectFormat(fx('claudeai-export.json'))).toBe('claudeai')
  })
  it('detects chatgpt conversations.json', async () => {
    expect(await detectFormat(fx('chatgpt-conversations.json'))).toBe('chatgpt')
  })
  it('detects large minified chatgpt export (>4KB head, multibyte chars)', async () => {
    expect(await detectFormat(fx('big-chatgpt.json'))).toBe('chatgpt')
  })
  it('detects BOM-prefixed claude.ai export', async () => {
    expect(await detectFormat(fx('bom-claudeai.json'))).toBe('claudeai')
  })
  it('detects jsonl with leading blank line', async () => {
    expect(await detectFormat(fx('multi-blank.jsonl'))).toBe('claude-code')
  })
  it('detects wildchat record', async () => {
    expect(await detectFormat(fx('wildchat-record.json'))).toBe('wildchat')
  })
  it('detects zip', async () => {
    expect(await detectFormat(fx('any.zip'))).toBe('zip')
  })
  it('returns text for unknown plain files, null for missing', async () => {
    expect(await detectFormat(fx('plain.txt'))).toBe('text')
    expect(await detectFormat(fx('missing.bin'))).toBeNull()
  })
})

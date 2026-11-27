import fs from 'node:fs/promises'
import path from 'node:path'

export type DetectedFormat =
  | 'curt'
  | 'claude-code'
  | 'claudeai'
  | 'chatgpt'
  | 'wildchat'
  | 'zip'
  | 'text'

export async function detectFormat(filePath: string): Promise<DetectedFormat | null> {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.curt') return 'curt'
  if (ext === '.zip') return 'zip'
  let head: string
  let bytesRead = 0
  let fh: fs.FileHandle | undefined
  try {
    fh = await fs.open(filePath, 'r')
    const buf = Buffer.alloc(4096)
    ;({ bytesRead } = await fh.read(buf, 0, 4096, 0))
    head = buf.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '')
  } catch {
    return null
  } finally {
    // The fd must close even when the read throws (quality-review fix).
    if (fh) await fh.close().catch(() => {})
  }
  // Zip magic: local file header (PK\x03\x04) or empty archive (PK\x05\x06),
  // for files without a .zip extension.
  if (head.startsWith('PK\x03\x04') || head.startsWith('PK\x05\x06')) return 'zip'
  // NDJSON sniff: first non-empty line parses as JSON AND (≥2 non-empty lines OR .jsonl ext).
  const lines = head.split('\n')
  let jsonl = false
  const firstLine = lines.find((l) => l.trim())?.trim() ?? ''
  if (firstLine.startsWith('{')) {
    try {
      JSON.parse(firstLine)
      jsonl = lines.filter((l) => l.trim()).length >= 2 || ext === '.jsonl'
    } catch {
      /* not jsonl */
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bytesRead === 4096 ? (await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '') : head)
  } catch {
    return jsonl ? 'claude-code' : 'text'
  }
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed)) {
      const first = parsed[0] as Record<string, unknown> | undefined
      if (first && 'chat_messages' in first) return 'claudeai'
      if (first && 'conversation_hash' in first && 'conversation' in first) return 'wildchat'
      if (first && 'title' in first && 'mapping' in first) return 'chatgpt'
    } else {
      const o = parsed as Record<string, unknown>
      if ('curt' in o) return 'curt'
      if ('mapping' in o && 'title' in o) return 'chatgpt'
      if ('conversation_hash' in o && 'conversation' in o) return 'wildchat'
    }
  }
  return jsonl ? 'claude-code' : 'text'
}

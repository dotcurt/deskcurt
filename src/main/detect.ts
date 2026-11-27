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
  try {
    const fh = await fs.open(filePath, 'r')
    const buf = Buffer.alloc(4096)
    const { bytesRead } = await fh.read(buf, 0, 4096, 0)
    await fh.close()
    head = buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  }
  if (head.startsWith('PK')) return 'zip' // zip without .zip extension
  let parsed: unknown
  try {
    parsed = JSON.parse(head.length >= 4096 ? await fs.readFile(filePath, 'utf8') : head)
  } catch {
    return 'text'
  }
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed)) {
      const first = parsed[0] as Record<string, unknown> | undefined
      if (first && 'chat_messages' in first) return 'claudeai'
      if (first && 'conversation_id' in first && 'messages' in first) return 'wildchat'
      if (first && 'title' in first && 'mapping' in first) return 'chatgpt'
    } else {
      const o = parsed as Record<string, unknown>
      if ('curt' in o) return 'curt'
      if ('mapping' in o && 'title' in o) return 'chatgpt'
      if ('conversation_id' in o && 'messages' in o) return 'wildchat'
    }
  }
  if (/\n/.test(head) && head.split('\n')[0].trim().startsWith('{')) {
    try {
      JSON.parse(head.split('\n')[0])
      return 'claude-code'
    } catch {
      /* not jsonl */
    }
  }
  return 'text'
}

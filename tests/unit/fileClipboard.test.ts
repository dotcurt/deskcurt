import { describe, expect, it } from 'vitest'
import { assertFileClipboardSupported, copyFileToClipboard, win32ClipboardScript } from '../../src/main/fileClipboard'
import type { SpawnFn } from '../../src/main/fileClipboard'

const isWin = process.platform === 'win32'

/** Fake child_process.spawn surface that reports a given exit event. */
function fakeSpawn(code: number, ev: 'exit' | 'error'): SpawnFn {
  return () =>
    ({
      on(event: string, cb: (a: unknown) => void): void {
        if (event === ev) queueMicrotask(() => cb(ev === 'exit' ? code : new Error('spawn boom')))
      }
    }) as unknown as ReturnType<SpawnFn>
}

describe('fileClipboard', () => {
  it('windows is supported', () => {
    expect(() => assertFileClipboardSupported('win32')).not.toThrow()
  })

  it('non-windows is an honest rejection, not a silent no-op', () => {
    expect(() => assertFileClipboardSupported('linux')).toThrow(/windows only/i)
    expect(() => assertFileClipboardSupported('darwin')).toThrow(/windows only/i)
  })

  it('script embeds the path as a real CF_HDROP file-drop list', () => {
    const s = win32ClipboardScript('E:/lib/chatgpt/a.curt')
    expect(s).toContain('SetFileDropList')
    expect(s).toContain("[void]$list.Add('E:/lib/chatgpt/a.curt')")
  })

  it('escapes single quotes in the path (no script injection)', () => {
    const s = win32ClipboardScript("E:/weird'o'clock/a.curt")
    expect(s).toContain("Add('E:/weird''o''clock/a.curt')")
    // no un-doubled quote leaked outside the string literal
    expect(s).not.toContain("o'clock")
  })

  // Spawn-path cases run only after the win32 platform guard passes, so they
  // cannot pass on POSIX CI legs — gated like the chmod-555 skipIf in
  // settings.test.ts; the guard test above covers non-win32 platforms.
  it.skipIf(!isWin)('resolves when the clipboard helper exits 0', async () => {
    await expect(copyFileToClipboard('E:/a.curt', fakeSpawn(0, 'exit'))).resolves.toBeUndefined()
  })

  it.skipIf(!isWin)('rejects honestly on non-zero exit and spawn errors', async () => {
    await expect(copyFileToClipboard('E:/a.curt', fakeSpawn(1, 'exit'))).rejects.toThrow(/did not complete/)
    await expect(copyFileToClipboard('E:/a.curt', fakeSpawn(0, 'error'))).rejects.toThrow(/spawn boom/)
  })
})

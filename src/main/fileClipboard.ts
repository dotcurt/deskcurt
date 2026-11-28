import { spawn } from 'node:child_process'


/**
 * Win32 file-clipboard, scoped to exactly what the reading pane needs:
 * putting a single library file on the clipboard so an Explorer paste
 * writes that file to the target folder.
 *
 * Implementation note: Electron's `clipboard.writeBuffer('FileNameW', …)`
 * trick was the original plan, but Electron 45 removed writeBuffer at
 * runtime (verified: "clipboard.writeBuffer is not a function"). The honest
 * equivalent is a REAL CF_HDROP: PowerShell's System.Windows.Forms
 * DataObject.SetFileDropList, spawned as a child of the app so it shares
 * the user's window station and the clipboard survives this process.
 * Scoped to one file per copy — no multi-select, no CFSTR_FILEDESCRIPTOR.
 * Live-clipboard verification is a manual ship-gate step.
 */

/** Windows-supported check, parameterized so the branch is unit-testable. */
export function assertFileClipboardSupported(platform: string = process.platform): void {
  if (platform !== 'win32') {
    throw new Error('copying files to the clipboard works on Windows only in v0')
  }
}

/**
 * The PowerShell one-shot. The path lands in a single-quoted PS string, so
 * the only escaping rule is doubling embedded single quotes (PowerShell has
 * no string interpolation inside single quotes — injection-safe as long as
 * quotes are doubled).
 */
export function win32ClipboardScript(absPath: string): string {
  const escaped = absPath.replace(/'/g, "''")
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$list = New-Object System.Collections.Specialized.StringCollection",
    `[void]$list.Add('${escaped}')`,
    "$data = New-Object System.Windows.Forms.DataObject",
    "$data.SetFileDropList($list)",
    "[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)"
  ].join('; ')
}

/** Minimal spawn surface — the real one is child_process.spawn. */
export interface SpawnFn {
  (cmd: string, args: string[]): {
    on(event: 'exit', cb: (code: number | null) => void): void
    on(event: 'error', cb: (err: Error) => void): void
  }
}

/** Copy a library file reference onto the clipboard for Explorer paste. */
export function copyFileToClipboard(absPath: string, run: SpawnFn = spawn): Promise<void> {
  assertFileClipboardSupported()
  return new Promise((resolve, reject) => {
    const child = run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      win32ClipboardScript(absPath)
    ])
    child.on('exit', code => {
      if (code === 0) resolve()
      else reject(new Error('file copy failed — the clipboard operation did not complete'))
    })
    child.on('error', (e: Error) =>
      reject(new Error(`file copy failed: ${e.message.slice(0, 100)}`))
    )
  })
}

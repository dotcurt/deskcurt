import { describe, it, expect } from 'vitest'
import { failureReason, readFailureReason } from '../../src/main/reasons'
import { ipcErrorMessage } from '../../src/shared/ipcError'

const GENERIC = 'could not be read as a conversation export'

class ZipAbort extends Error {}

const enoent = (): NodeJS.ErrnoException =>
  Object.assign(new Error("ENOENT: no such file or directory, open 'C:\\Users\\someone\\library\\curt\\a.curt'"), { code: 'ENOENT' })

describe('failureReason', () => {
  it('passes through a message the app wrote on purpose', () => {
    expect(failureReason(new Error('invalid .curt file'), GENERIC)).toBe('invalid .curt file')
    expect(failureReason(new ZipAbort('unsafe zip entry'), GENERIC)).toBe('unsafe zip entry')
  })

  it('replaces engine errors with the generic line', () => {
    const v8 = new TypeError("Cannot read properties of undefined (reading 'role')")
    expect(failureReason(v8, GENERIC)).toBe(GENERIC)
    expect(failureReason(new RangeError('Invalid time value'), GENERIC)).toBe(GENERIC)
    expect(failureReason(new SyntaxError('Unexpected token } in JSON at position 4'), GENERIC)).toBe(GENERIC)
  })

  it('names a missing file without its path, and replaces other filesystem errors', () => {
    expect(failureReason(enoent(), GENERIC)).toBe('file is missing')
    const eperm = Object.assign(new Error("EPERM: operation not permitted, open 'C:\\private\\a.curt'"), { code: 'EPERM' })
    expect(failureReason(eperm, GENERIC)).toBe(GENERIC)
  })

  it('replaces anything that is not an Error', () => {
    expect(failureReason('boom', GENERIC)).toBe(GENERIC)
    expect(failureReason(undefined, GENERIC)).toBe(GENERIC)
  })

  it('keeps a long intentional message on one line', () => {
    expect(failureReason(new Error('x'.repeat(400)), GENERIC)).toHaveLength(120)
  })
})

describe('readFailureReason (viewer:read)', () => {
  it('names a missing file without its path', () => {
    expect(readFailureReason(enoent())).toBe('file is missing from the library folder')
  })

  it('names a permission problem', () => {
    const e = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    expect(readFailureReason(e)).toBe('file cannot be read (permission denied)')
  })

  it('passes through the app\'s own reasons and covers anything else', () => {
    expect(readFailureReason(new Error('invalid .curt file'))).toBe('invalid .curt file')
    expect(readFailureReason(new TypeError('x is not a function'))).toBe('file could not be read')
  })
})

describe('ipcErrorMessage', () => {
  it("strips Electron's 'Error invoking remote method' prefix", () => {
    expect(
      ipcErrorMessage('viewer:read', "Error invoking remote method 'viewer:read': Error: file is missing")
    ).toBe('file is missing')
  })

  it('leaves a message that never had the prefix alone', () => {
    expect(ipcErrorMessage('viewer:read', 'invalid .curt file')).toBe('invalid .curt file')
  })

  it("strips only this channel's prefix", () => {
    expect(
      ipcErrorMessage('viewer:read', "Error invoking remote method 'other:call': Error: x")
    ).toBe("Error invoking remote method 'other:call': Error: x")
  })
})

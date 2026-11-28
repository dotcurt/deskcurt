import { describe, it, expect } from 'vitest'
import { extractCurtTargets, curtisUrlFilePath } from '../../src/main/protocol'

describe('extractCurtTargets', () => {
  it('collects .curt paths (case-insensitive extension)', () => {
    expect(extractCurtTargets(['C:\\chats\\trip.curt', '/tmp/x.CURT'])).toEqual({
      curtPaths: ['C:\\chats\\trip.curt', '/tmp/x.CURT'],
      curtisUrls: []
    })
  })

  it('collects curtis:// URLs', () => {
    expect(extractCurtTargets(['curtis://open?path=C%3A%2Fx.curt'])).toEqual({
      curtPaths: [],
      curtisUrls: ['curtis://open?path=C%3A%2Fx.curt']
    })
  })

  it('splits a mixed second-instance argv (exe path, flags, file, URL)', () => {
    const argv = [
      'C:\\Program Files\\deskcurt\\deskcurt.exe',
      '--some-flag',
      'C:\\lib\\real.curt',
      'curtis://open?path=%2Ftmp%2Fa.curt',
      'plain.txt',
      ''
    ]
    expect(extractCurtTargets(argv)).toEqual({
      curtPaths: ['C:\\lib\\real.curt'],
      curtisUrls: ['curtis://open?path=%2Ftmp%2Fa.curt']
    })
  })

  it('ignores dash-prefixed flags even when they end in .curt', () => {
    expect(extractCurtTargets(['--log-file=debug.curt']).curtPaths).toEqual([])
  })

  it('ignores .curt-suffixed URLs (those are curtis URLs, not paths)', () => {
    expect(extractCurtTargets(['https://example.com/export.curt']).curtPaths).toEqual([])
  })

  it('returns empty for a plain launch argv', () => {
    expect(extractCurtTargets(['C:\\electron.exe', '--flag'])).toEqual({ curtPaths: [], curtisUrls: [] })
  })
})

describe('curtisUrlFilePath', () => {
  it('reads the ?path= query param (URI-decoded)', () => {
    expect(curtisUrlFilePath('curtis://open?path=C%3A%5Cchats%5Ctrip.curt')).toBe('C:\\chats\\trip.curt')
  })

  it('falls back to the pathname when it ends in .curt', () => {
    // Leading URL slashes are stripped (they are host separators, not path
    // content) — POSIX-absolute paths must ride the ?path= param instead.
    expect(curtisUrlFilePath('curtis://file//mnt/lib/a.curt')).toBe('mnt/lib/a.curt')
    expect(curtisUrlFilePath('curtis://open/C%3A/chats/a.curt'.replace('%3A', ':'))).toBe('C:/chats/a.curt')
  })

  it('returns null when the URL carries no usable path', () => {
    expect(curtisUrlFilePath('curtis://open')).toBeNull()
    expect(curtisUrlFilePath('curtis://open?path=')).toBeNull()
  })

  it('returns null for non-curtis URLs', () => {
    expect(curtisUrlFilePath('https://example.com/a.curt')).toBeNull()
  })

  it('returns null for malformed URLs', () => {
    expect(curtisUrlFilePath('not a url')).toBeNull()
  })

  it('returns null (no throw) for malformed percent-encoding in the pathname', () => {
    // %zz is not a valid escape — decodeURIComponent would throw URIError,
    // which must not escape into the launch-argv handler and drop the batch.
    expect(() => curtisUrlFilePath('curtis://file//mnt/a%2F%zz.curt')).not.toThrow()
    expect(curtisUrlFilePath('curtis://file//mnt/a%2F%zz.curt')).toBeNull()
  })
})

/**
 * Pure argv/URL parsing for file-association and curtis:// deep links
 * (Task 18). No electron imports — headless-testable.
 *
 * Callers pass launch argv (second-instance event, or process.argv at boot).
 * The helper scans every entry: exe paths and flags simply never match, so
 * callers can hand it raw argv without slicing.
 */

const CURTIS_SCHEME = 'curtis://'

export interface CurtTargets {
  /** Absolute-or-relative filesystem paths to .curt files, argv order. */
  curtPaths: string[]
  /** Raw curtis:// URLs (parse each with curtisUrlFilePath). */
  curtisUrls: string[]
}

function isCurtisUrl(entry: string): boolean {
  return entry.toLowerCase().startsWith(CURTIS_SCHEME)
}

export function extractCurtTargets(argv: string[]): CurtTargets {
  const curtPaths: string[] = []
  const curtisUrls: string[] = []
  for (const entry of argv) {
    if (typeof entry !== 'string' || entry === '') continue
    if (isCurtisUrl(entry)) {
      curtisUrls.push(entry)
      continue
    }
    // Flags never carry a real file (also excludes e.g. --log-file=x.curt);
    // non-curtis URLs are not filesystem paths.
    if (entry.startsWith('-')) continue
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(entry)) continue
    if (entry.toLowerCase().endsWith('.curt')) curtPaths.push(entry)
  }
  return { curtPaths, curtisUrls }
}

/**
 * Extract a file path from a curtis:// URL:
 *   1. the `path` query param (URI-decoded) — curtis://open?path=C%3A%5Cx.curt
 *   2. else the URL pathname when it ends in .curt — curtis://file//mnt/a.curt
 * Returns null when neither is present, or for non-curtis / malformed URLs.
 */
export function curtisUrlFilePath(url: string): string | null {
  if (typeof url !== 'string' || !isCurtisUrl(url)) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const param = parsed.searchParams.get('path')
  if (param != null && param !== '') return param
  // curtis://file//mnt/a.curt parses as host 'file' + pathname '//mnt/a.curt'
  // — strip the leading slashes so the fallback yields a usable path.
  const pathname = parsed.pathname.replace(/^\/+/, '')
  if (pathname.toLowerCase().endsWith('.curt')) {
    // Malformed percent-encoding (%zz) throws URIError, which would escape
    // the caller's try and silently drop the whole launch batch. The
    // contract here is null-on-malformed — swallow into null.
    try {
      return decodeURIComponent(pathname)
    } catch {
      return null
    }
  }
  return null
}

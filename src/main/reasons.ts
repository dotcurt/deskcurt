/**
 * User-facing reasons for a failure. Everything the app shows in the import
 * banner or the reading pane goes through here.
 *
 * A message the app wrote on purpose (`new Error('invalid .curt file')`, a
 * ZipAbort) is passed through. Anything a runtime produced is replaced: a
 * TypeError out of a malformed export, a SyntaxError from bad JSON, an fs
 * error that carries an internal path. Engine text never reaches the user.
 */
const MAX_REASON = 120

/** Errors the JavaScript engine raises. Plain Error subclasses are the app's own. */
const ENGINE_ERRORS = [TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError, AggregateError]

function isEngineError(e: Error): boolean {
  return ENGINE_ERRORS.some((ctor) => e instanceof ctor) || 'code' in e
}

export function failureReason(e: unknown, generic: string): string {
  if (isMissing(e)) return 'file is missing'
  if (e instanceof Error && !isEngineError(e)) return e.message.slice(0, MAX_REASON)
  return generic
}

function isMissing(e: unknown): boolean {
  return e instanceof Error && (e as NodeJS.ErrnoException).code === 'ENOENT'
}

/**
 * viewer:read: a missing or unreadable file is something the user can act on,
 * so it gets named; the path on disk does not need to be.
 */
export function readFailureReason(e: unknown): string {
  if (isMissing(e)) return 'file is missing from the library folder'
  const code = e instanceof Error ? (e as NodeJS.ErrnoException).code : undefined
  if (code === 'EACCES' || code === 'EPERM') return 'file cannot be read (permission denied)'
  return failureReason(e, 'file could not be read')
}

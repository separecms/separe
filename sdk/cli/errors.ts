// The error class of Separe: the uniform error envelope { error: { code, message, details?, hint? } }. The server
// re-exports it from src/lib/errors.ts (with its factories); the client CLI and the helpers in this folder throw it too.
export class SepareError extends Error {
  status: number
  code: string
  details?: unknown
  hint?: string
  /** Extra response headers (e.g. Retry-After on 503); set by the HTTP error handler. */
  headers?: Record<string, string>
  constructor(status: number, code: string, message: string, extra: { details?: unknown; hint?: string; headers?: Record<string, string> } = {}) {
    super(message)
    this.name = 'SepareError'
    this.status = status
    this.code = code
    this.details = extra.details
    this.hint = extra.hint
    if (extra.headers) this.headers = extra.headers
  }
  toJSON() {
    const error: Record<string, unknown> = { code: this.code, message: this.message }
    if (this.details !== undefined) error.details = this.details
    if (this.hint) error.hint = this.hint
    return { error }
  }
}

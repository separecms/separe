// TES-357, TES-679: the one redactor of the logs. The activity log (details and MCP arguments, `redact`) and the
// analytics request log (query strings, actual paths and error text, `redactQuery`, `redactPath`, `redactText`) pass
// every value through here before it is stored, and the analytics query detail shows logged GROQ parameters through
// `redactParam` (TES-687), so all of them hide the same things. Headers and bodies are never stored.
// The rules are deliberately broad: a field named like a secret is replaced by "[redacted]" even when it is harmless
// (`$hasPassword=true`), and secret-looking values (Separe tokens, JWTs, bearer strings, signed-URL parameters) are
// replaced wherever they appear. Names that start with an underscore (`_key`, `_id`, `_type`) are system fields, never
// secrets.

export const REDACTED = '[redacted]'

/** Field and parameter names that hold secrets, compared without case. */
const SECRET_NAME = /^(?:pass(?:word|wd|phrase)?|token|secret|api[-_]?key|access[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|bearer|client[-_]?secret|private[-_]?key|auth|authorization|cookies?|session[-_]?id|csrf(?:[-_]?token)?|otp|totp|recovery[-_]?codes?|signature|sig|ticket|code|code[-_]?verifier|challenge|hash|(?:token|password)[-_]?hash|secret[-_]?access[-_]?key)$/i
// TES-687: also the keys, codes and password confirmations the analytics query detail used to catch on its own.
const SECRET_SUFFIX = /(?:password|passwd|token|secret|api[-_]?key|private[-_]?key|signature|(?:secret|auth|session|signing|encryption|master)[-_]?key|auth[-_]?code|password[-_]?confirm(?:ation)?)$/i

/** True for a field or parameter name that is treated as a secret. Names starting with `_` are system fields. */
export function isSecretName(name: string): boolean {
  if (!name || name.charCodeAt(0) === 95 /* _ */) return false
  return SECRET_NAME.test(name) || SECRET_SUFFIX.test(name)
}

/**
 * Query-string and GROQ parameters that are secrets on top of isSecretName (API keys, session ids, credentials in a
 * URL). In a JSON field these names are identifiers (`key` of a block or a setting, `session` public ids, the
 * `credential` an agent used) and stay readable.
 */
const SECRET_PARAM = /^(?:key|session|credentials?)$/i
/** GROQ parameters arrive as `$name`: the name after the `$` counts. */
export const isSecretParam = (name: string) => { const n = name.charCodeAt(0) === 36 /* $ */ ? name.slice(1) : name; return isSecretName(n) || SECRET_PARAM.test(n) }

/**
 * Secret-looking values anywhere: Separe credentials (tsk_, tsg_, tso_, tsu_, tsc_, tsr_, tss_, tsi_), JWTs (also
 * unsigned ones, TES-687), bearer strings, and well-known third-party keys (Stripe, OpenAI-style sk-, GitHub, Slack).
 */
const SECRET_VALUE = /\bts[a-z]_[A-Za-z0-9_-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*|\b[Bb]earer\s+[A-Za-z0-9._~+/=-]{8,}|\b[spr]k_(?:live|test)_[A-Za-z0-9]{8,}|\bsk-(?=[\w-]*\d)(?=[\w-]*[A-Z])[\w-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}/g
/** A value that is a credential as a whole, however short: a Separe secret or an Authorization header value (Bearer, Basic). */
const CREDENTIAL = /^(?:ts[a-z]_|[Bb]earer\s|Basic\s+[A-Za-z0-9+/]{8,}={0,2}$)/
/**
 * TES-687: a whole value that is an opaque generated secret: 32 or more base64 or base64url characters that mix upper
 * case, lower case and digits. Slugs, hex digests, UUIDs and Separe ids (lower case) stay readable.
 */
const OPAQUE = /^(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}={0,2}$/
/** True for a string that is a credential as a whole (it is replaced, not only the secret-looking part). */
export const isCredentialValue = (s: string) => CREDENTIAL.test(s) || OPAQUE.test(s)
/**
 * `name=value` pairs of secret parameters inside URLs that appear in text, in the query or the fragment (signed asset
 * URLs; invite and reset links, whose ticket is in the fragment: TES-680).
 */
const URL_PARAM = /([?&#](?:token|ticket|sig|signature|secret|key|api_key|apikey|access_token|refresh_token|code|password)=)[^&\s"'#<>\\]+/gi

/** Redact secret-looking values inside free text (paths, user agents, error messages and stack traces). */
export function redactText(s: string): string {
  if (!s) return s
  return s.replace(SECRET_VALUE, REDACTED).replace(URL_PARAM, `$1${REDACTED}`)
}

/** Headers of an outgoing call that hold no credential; any other one can (a gateway's own key header has any name). */
const PLAIN_HEADER = /^(?:accept|content-type|idempotency-key|anthropic-(?:version|beta)|x-amz-(?:date|content-sha256))$/i
/** The credentials in the headers of an outgoing call: each value, the same without its scheme, and the password of a Basic one. */
export function headerCredentials(headers: Record<string, string>): string[] {
  return Object.entries(headers).filter(([name]) => !PLAIN_HEADER.test(name)).flatMap(([, value]) => {
    const [, scheme, bare] = /^(Bearer|Basic)\s+([\s\S]+)$/i.exec(value) ?? []
    if (!bare) return [value]
    return [value, bare, ...(scheme.toLowerCase() === 'basic' ? [Buffer.from(bare, 'base64').toString('utf8').replace(/^[^:]*:/, '')] : [])]
  })
}
/**
 * Text from outside (a provider's answer, a network error) without these credentials, for errors, logs and transcripts.
 * fetch() itself prints a header value it refuses, and a server can repeat the key it was sent. Hide before cutting: a
 * cut credential would not match.
 */
export function hideCredentials(s: string, credentials: readonly (string | null | undefined)[]): string {
  const known = [...new Set(credentials.map((c) => c?.trim() ?? ''))].filter((c) => c.length >= 4).sort((a, b) => b.length - a.length)
  return known.reduce((out, c) => out.replaceAll(c, REDACTED), s)
}

/**
 * A deep copy for the activity log (event details, MCP and automation arguments): fields named like a secret are
 * replaced, strings that are a credential are replaced, secret-looking values inside other strings are replaced
 * (redactText); strings are cut at 500 characters, arrays at 200 items, nesting at 6 levels.
 */
export function redact(v: unknown, depth = 0, whole = false): unknown {
  if (depth > (whole ? 40 : 6)) return '[…]'
  if (typeof v === 'string') {
    if (isCredentialValue(v)) return REDACTED
    if (whole) return redactText(v)
    const s = redactText(v.length > 1000 ? v.slice(0, 1000) : v)
    return s.length > 500 ? s.slice(0, 500) + '…' : s
  }
  if (Array.isArray(v)) return (whole ? v : v.slice(0, 200)).map((x) => redact(x, depth + 1, whole))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = isSecretName(k) ? REDACTED : redact(x, depth + 1, whole)
    return out
  }
  return v
}
/** TES-933: a held call for the person who decides it: secrets replaced, nothing shortened or left out. */
export const redactWhole = (args: Record<string, unknown>) => redact(args, 0, true) as Record<string, unknown>

/**
 * A raw query string (without the leading "?") with secret parameters replaced, encoding otherwise kept as sent.
 * Capped at `max` characters (the GROQ text of a GET query can be long).
 */
export function redactQuery(qs: string, max = 4000): string {
  if (!qs) return ''
  const out: string[] = []
  for (const pair of qs.split('&')) {
    if (!pair) continue
    const i = pair.indexOf('=')
    const rawKey = i < 0 ? pair : pair.slice(0, i)
    let key = rawKey
    try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')) } catch { /* keep raw */ }
    if (i >= 0 && (isSecretParam(key) || isCredentialValue(queryValue(pair.slice(i + 1))))) out.push(`${rawKey}=${REDACTED}`)
    else out.push(i < 0 ? pair : `${rawKey}=${redactText(pair.slice(i + 1))}`)
  }
  const s = out.join('&')
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** A query-string value as the server reads it: decoded, and a GROQ parameter's JSON string unquoted. */
function queryValue(raw: string): string {
  let v = raw
  try { v = decodeURIComponent(raw.replace(/\+/g, ' ')) } catch { return raw }
  if (v.length > 1 && v[0] === '"' && v[v.length - 1] === '"') { try { const s = JSON.parse(v); if (typeof s === 'string') return s } catch { /* not JSON */ } }
  return v
}

/**
 * TES-687: a logged GROQ parameter for display (the analytics query detail): the whole value when the name is a
 * secret (`$token`, `$apiKey`, `$key`), otherwise the value through redact() (secret fields inside an object,
 * credential values, secret-looking parts of text). `redacted` tells whether anything was hidden.
 */
export function redactParam(name: string, value: unknown): { value: unknown; redacted: boolean } {
  if (isSecretParam(name)) return { value: REDACTED, redacted: true }
  const out = redact(value)
  const shown = JSON.stringify(out) ?? ''
  return { value: out, redacted: shown.includes(REDACTED) && shown !== JSON.stringify(value) }
}

/** Route parameters that are secrets by name; `key` only on incoming automation hooks (`…/hooks/:key`). */
const SECRET_PARAM_NAME = /^(?:token|secret|ticket|sig|signature)$/i
/** The actual path with secret route parameters (by the route template) and secret-looking segments replaced. */
export function redactPath(template: string, path: string): string {
  const t = template.split('/')
  const p = path.split('/')
  if (t.length === p.length) {
    for (let i = 0; i < t.length; i++) {
      if (t[i].charCodeAt(0) !== 58 /* : */) continue
      const name = t[i].slice(1).replace(/\{.*$|\?$/, '')
      if (SECRET_PARAM_NAME.test(name) || (name === 'key' && template.includes('/hooks/'))) p[i] = REDACTED
    }
  }
  const s = redactText(p.join('/'))
  return s.length > 1000 ? s.slice(0, 1000) + '…' : s
}

/** The origin of a Referer header (never its path or query), or null. */
export function refererOrigin(referer: string | null | undefined): string | null {
  if (!referer) return null
  try { const u = new URL(referer); return u.origin === 'null' ? null : u.origin } catch { return null }
}

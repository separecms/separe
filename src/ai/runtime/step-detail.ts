// TES-770: what a tool step of the assistant shows when the person opens its card: the call's input and output
// (formatted JSON, capped), a short target (the document it read, the words it searched) and whether it only read.
// The output is the tool result the model read, without Separe's data wrapper and with secret-looking values
// replaced: the person ran the tool with their own access, so it holds nothing they could not read themselves.
import type { Tool } from '../../mcp/registry.ts'
import { isObj } from '../../lib/json.ts'
import { DATA_CLOSE, DATA_OPEN } from '../assistant/prompt.ts'

/** Characters of a step's input and of its output kept for its card (the card shows the start, "Show more" the rest). */
export const STEP_DETAIL_CHARS = 4_000

/**
 * Values that are secrets wherever they appear: Separe tokens, and links that carry a ticket, key or signature (in the
 * query, or in the fragment like invitation, reset and sign-in links: TES-680).
 */
export const SECRET_VALUE = /\bts[a-z]{0,3}_[A-Za-z0-9_-]{16,}|\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@|\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}|[?&#](ticket|key|token|secret|sig|signature|code|x-amz-signature|x-amz-credential|x-goog-signature)=[^\s&"]{6,}/i
const SECRET_VALUE_ALL = new RegExp(SECRET_VALUE.source, 'gi')
/** Text (an error message, a hint, a step's output) with its secret-looking parts replaced. */
export const scrubSecrets = (s: string) => s.replace(SECRET_VALUE_ALL, '(secret)')

const cap = (s: string) => (s.length <= STEP_DETAIL_CHARS ? s : `${s.slice(0, STEP_DETAIL_CHARS)}\n…(cut: ${(s.length - STEP_DETAIL_CHARS).toLocaleString('en')} more characters)`)
/** JSON text pretty-printed, anything else as it is. */
const pretty = (s: string) => { try { return JSON.stringify(JSON.parse(s), null, 2) } catch { return s } }

/** A step's arguments as its card shows them: indented JSON, the tool's sensitive arguments masked. */
export function stepInput(tool: Pick<Tool, 'sensitiveArgs'> | undefined, args: unknown): string {
  const masked = new Set(tool?.sensitiveArgs ?? [])
  const a = isObj(args) ? args : {}
  return cap(scrubSecrets(JSON.stringify(a, (k, v) => (k && masked.has(k) ? '(hidden)' : v), 2) ?? '{}'))
}

/** A step's result as its card shows it: the data inside Separe's wrapper, pretty-printed, secrets replaced. */
export function stepOutput(content: string): string {
  let s = content
  if (s.startsWith(DATA_OPEN)) {
    const start = s.indexOf('>\n')
    const end = s.lastIndexOf(`\n${DATA_CLOSE}`)
    if (start > 0 && end > start) s = s.slice(start + 2, end) + s.slice(end + DATA_CLOSE.length + 1)
  }
  return cap(scrubSecrets(pretty(s.trim())))
}

/** The words a step's card names when no document came back: what it searched, the type, the id or the path. */
export function argsTarget(args: unknown): string | undefined {
  if (!isObj(args)) return undefined
  const short = (v: string) => (v.length > 48 ? `${v.slice(0, 47)}…` : v)
  for (const k of ['q', 'query', 'search']) if (typeof args[k] === 'string' && args[k]) return `“${short((args[k] as string).replace(/\s+/g, ' '))}”`
  for (const k of ['title', 'name', 'path', 'type', 'documentId', 'id', 'slug']) if (typeof args[k] === 'string' && args[k]) return short(args[k] as string)
  for (const k of ['ids', 'documentIds', 'types', 'toolsets', 'names']) {
    const v = args[k]
    if (Array.isArray(v) && v.length) return v.length === 1 && typeof v[0] === 'string' ? short(v[0]) : `${v.length} ${k === 'types' ? 'types' : k === 'toolsets' || k === 'names' ? 'toolsets' : 'items'}`
  }
  return undefined
}

/** The target of a step from the documents it returned (the first title, and how many more), else from its arguments. */
export function stepTarget(cited: string[], args: unknown): string | undefined {
  const titles = [...new Set(cited.filter(Boolean))]
  if (titles.length) return titles.length === 1 ? titles[0] : `${titles[0]} +${titles.length - 1}`
  return argsTarget(args)
}

// TES-551 (M1, design §9.3): structured truncation of tool results. A result over the tool's limit is shortened as
// data, never cut mid-JSON: a long list keeps its first items and says how many there were; long texts inside keep
// their start. The model always gets valid JSON with `truncated` facts and a hint to ask for less.
import { pictureOf } from '../../mcp/picture.ts'

const HINT = 'The result is longer than the tool may return: ask for less (a narrower query, fewer ids, a projection or a slice).'

export interface Shaped { text: string; truncated: boolean; chars: number }

const stringify = (v: unknown) => JSON.stringify(v, null, 1)

/** Strings longer than `n` keep their first `n` characters and say how many were left out. */
function capStrings(v: unknown, n: number): unknown {
  if (typeof v === 'string') return v.length > n ? `${v.slice(0, n)}…(${v.length - n} more characters)` : v
  if (Array.isArray(v)) return v.map((x) => capStrings(x, n))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, capStrings(x, n)]))
  return v
}

/** The longest array of an object's own fields (the list a tool returns: result, pages, items…). */
function mainList(o: Record<string, unknown>): string | null {
  let best: string | null = null
  for (const [k, v] of Object.entries(o)) if (Array.isArray(v) && (!best || (o[best] as unknown[]).length < v.length)) best = k
  return best
}

/** Keep as many leading items as fit `max` characters with `wrap` around them. */
function fit(items: unknown[], max: number, wrap: (kept: unknown[]) => unknown): unknown {
  let lo = 0, hi = items.length
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (stringify(wrap(items.slice(0, mid))).length <= max) lo = mid; else hi = mid - 1 }
  return wrap(items.slice(0, lo))
}

/** A tool result for the model, at most `max` characters (strings: their start; JSON: structured, see above). */
export function shapeResult(raw: unknown, max: number): Shaped {
  const data = pictureOf(raw).result
  if (typeof data === 'string') {
    if (data.length <= max) return { text: data, truncated: false, chars: data.length }
    const tail = `\n…(truncated: ${data.length} characters in all. ${HINT})`
    const room = Math.max(0, max - tail.length)
    const cut = data.lastIndexOf('\n', room)
    const text = `${data.slice(0, cut > room / 2 ? cut : room)}${tail}`
    return { text, truncated: true, chars: data.length }
  }
  const full = stringify(data)
  if (full.length <= max) return { text: full, truncated: false, chars: full.length }
  let shaped: unknown = data
  if (Array.isArray(data)) {
    shaped = fit(data, max, (kept) => ({ items: kept, truncated: true, total: data.length, returned: kept.length, hint: HINT }))
  } else if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    const key = mainList(o)
    if (key) {
      const list = o[key] as unknown[]
      shaped = fit(list, max, (kept) => ({ ...o, [key]: kept, truncated: { field: key, total: list.length, returned: kept.length }, hint: HINT }))
    }
  }
  for (const n of [2000, 500, 200, 80]) {
    const t = stringify(shaped)
    if (t.length <= max) return { text: t, truncated: true, chars: full.length }
    shaped = capStrings(shaped, n)
    if (shaped && typeof shaped === 'object' && !Array.isArray(shaped) && !('truncated' in (shaped as object))) shaped = { ...(shaped as object), truncated: true, hint: HINT }
  }
  const t = stringify(shaped)
  if (t.length <= max) return { text: t, truncated: true, chars: full.length }
  return { text: stringify({ truncated: true, chars: full.length, hint: HINT }), truncated: true, chars: full.length }
}

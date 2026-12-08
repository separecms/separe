// TES-750: a datetime sent without a time zone ("2026-11-06 10:00", "Nov 6 2026 10:00") is read in the server's zone
// and stored as UTC. That is rarely what an import meant, so the write reports it: a `datetime_without_zone` warning at
// the value's path, in dry runs too, next to the `markdown_flattened` ones.
import { parseDate } from '../schema/fields/shared/values.ts'
import { isObj } from '../lib/json.ts'
import type { ValidationIssue } from '../schema/types.ts'

/** Z, ±hh, ±hh:mm, ±hhmm, GMT/UTC/UT (with an offset) or a US zone name at the end: the instant is fixed. */
const ZONE = /(?:z|[+-]\d{2}(?::?\d{2})?|\b(?:gmt|utc|ut)(?:[+-]\d{1,4}(?::?\d{2})?)?|\b[ecmp][sd]t|\([^)]*\))\s*$/i
/** An ISO date without a time ("2026-11-06", "2026-11", "2026") is read as UTC: no zone of the server is involved. */
const ISO_DAY = /^[+-]?\d{4,6}(?:-\d{2}(?:-\d{2})?)?$/
const MAX = 64

export interface ZonelessDate { segs: (string | number)[]; received: string; stored: string }

/** The strings of a document (before normalization) a datetime field would read in the server's zone. */
export function zonelessDates(doc: unknown): ZonelessDate[] {
  const out: ZonelessDate[] = []
  const walk = (v: unknown, segs: (string | number)[], depth: number) => {
    if (depth > 64 || out.length >= 100) return
    if (typeof v === 'string') {
      if (v.length > MAX || !/\d/.test(v) || ZONE.test(v) || ISO_DAY.test(v.trim())) return
      const t = parseDate(v)
      if (!Number.isNaN(t)) out.push({ segs, received: v, stored: new Date(t).toISOString() })
      return
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...segs, i], depth + 1))
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) walk(x, [...segs, k], depth + 1)
  }
  walk(doc, [], 0)
  return out
}

/**
 * The warnings for the candidates the normalization turned into that UTC instant (a datetime field: a string field
 * keeps the text, a date field keeps the day). A plain value of a localized field ends up under a language.
 */
export function zonelessWarnings(doc: unknown, found: ZonelessDate[]): ValidationIssue[] {
  if (!found.length) return []
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const out: ValidationIssue[] = []
  for (const f of found) {
    let cur: unknown = doc
    let path = '', keyed = ''
    for (const s of f.segs) {
      if (typeof s === 'number') {
        if (!Array.isArray(cur)) { cur = undefined; break }
        const item = cur[s]
        const key = isObj(item) && typeof item._key === 'string' ? item._key : undefined
        path += `[${s}]`; keyed += key ? `[_key=="${key}"]` : `[${s}]`
        cur = item
      } else {
        if (!isObj(cur)) { cur = undefined; break }
        path = path ? `${path}.${s}` : s; keyed = keyed ? `${keyed}.${s}` : s
        cur = cur[s]
      }
    }
    if (isObj(cur)) { // a localized field: the value went under a language
      const lang = Object.keys(cur).find((k) => (cur as Record<string, unknown>)[k] === f.stored)
      if (!lang) continue
      path += `.${lang}`; keyed += `.${lang}`
    } else if (cur !== f.stored) continue
    out.push({ path, keyedPath: keyed, code: 'datetime_without_zone', level: 'warning', received: f.received,
      message: `"${f.received}" has no time zone: it was read in the server's zone (${zone}) and stored as ${f.stored}`,
      hint: 'Send the time with an offset or Z, e.g. "2026-11-06T10:00:00+01:00" or "2026-11-06T09:00:00Z"; check the stored value and correct it if the zone was another one' })
  }
  return out
}

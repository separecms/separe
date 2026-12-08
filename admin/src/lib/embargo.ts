// TES-559: the embargo of a document type (`options.embargo` names a datetime field). A document whose value there lies
// in the future cannot be published before that time: the server refuses every publish with 409 embargoed, and a
// schedule at or after that time passes. The Studio shows it in the editor (EmbargoNotice, Publish disabled), on list
// rows (EmbargoBadge) and in the Calendar (an "embargo" entry from the server's calendar).
import { useEffect, useState } from 'react'
import type { FieldDef, TypeDef } from './types'

/** The type's embargo field: `options.embargo` naming a top-level, non-localized datetime field. */
export function embargoFieldOf(t: TypeDef | undefined): FieldDef | undefined {
  const name = t?.options?.embargo
  return typeof name === 'string' && name ? t!.fields.find((f) => f.name === name && f.type === 'datetime' && !f.localized) : undefined
}

/** The embargo time (ISO) when `value` holds one after `now`, else null (empty, unreadable or over). */
export function embargoAhead(value: unknown, now = Date.now()): string | null {
  if (typeof value !== 'string' || !value) return null
  const t = Date.parse(value)
  return Number.isFinite(t) && t > now ? new Date(t).toISOString() : null
}

/** `embargoAhead`, re-rendering when the time passes (a notice or a badge goes away at the embargo time). */
export function useEmbargoAhead(value: unknown): string | null {
  const until = embargoAhead(value)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!until) return
    const ms = Date.parse(until) - Date.now() + 500
    if (ms > 2 ** 31 - 1) return // more than 24 days ahead: a later visit shows it as it is then
    const t = setTimeout(() => tick((n) => n + 1), ms)
    return () => clearTimeout(t)
  }, [until])
  return until
}

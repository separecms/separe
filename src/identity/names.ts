// Names like WordPress's user edit: an account may store its name in parts (first, middle, last,
// nickname) and how it is shown (`display`, one of the combinations the parts offer). The account's `name` stays the
// display name every part of the product reads; it is derived from the parts whenever they are saved. An account with
// only a `name` keeps working: nothing is derived until parts are set (migration 038_user_name_parts.sql).
import { SepareError } from '../lib/errors.ts'

/** How the display name is made from the parts. The middle name is in the two `…Middle…` styles only. */
export const NAME_DISPLAYS = ['firstLast', 'lastFirst', 'firstMiddleLast', 'lastFirstMiddle', 'first', 'last', 'nickname'] as const
export type NameDisplay = typeof NAME_DISPLAYS[number]
export const NAME_PART_KEYS = ['firstName', 'middleName', 'lastName', 'nickname'] as const
export type NamePartKey = typeof NAME_PART_KEYS[number]
/** The stored parts (users.name_parts, JSON): every part optional, `display` always set. */
export interface NameParts { firstName?: string; middleName?: string; lastName?: string; nickname?: string; display: NameDisplay }
/** Each part's maximum length (the whole name is capped at 200 like `name`). */
export const NAME_PART_MAX = 100

const join = (...xs: (string | undefined)[]) => xs.filter(Boolean).join(' ')
/** The display name a style makes from the parts, or null when the parts lack something the style needs. */
export function composeName(p: Omit<NameParts, 'display'>, display: NameDisplay): string | null {
  const { firstName: f, middleName: m, lastName: l, nickname: n } = p
  switch (display) {
    case 'firstLast': return f && l ? join(f, l) : null
    case 'lastFirst': return f && l ? join(l, f) : null
    case 'firstMiddleLast': return f && m && l ? join(f, m, l) : null
    case 'lastFirstMiddle': return f && m && l ? join(l, f, m) : null
    case 'first': return f || null
    case 'last': return l || null
    case 'nickname': return n || null
  }
}
/** The combinations the parts offer, in the order the Studio lists them (each name once). */
export function nameOptions(p: Omit<NameParts, 'display'>): { display: NameDisplay; name: string }[] {
  const seen = new Set<string>()
  const out: { display: NameDisplay; name: string }[] = []
  for (const d of NAME_DISPLAYS) {
    const name = composeName(p, d)
    if (name && !seen.has(name)) { seen.add(name); out.push({ display: d, name }) }
  }
  return out
}
/** The style when none is chosen: first and last, else first, else last, else the nickname. */
export function defaultDisplay(p: Omit<NameParts, 'display'>): NameDisplay | null {
  return p.firstName && p.lastName ? 'firstLast' : p.firstName ? 'first' : p.lastName ? 'last' : p.nickname ? 'nickname' : null
}

const invalid = (message: string, field: string, hint: string, details: Record<string, unknown> = {}) =>
  new SepareError(422, 'invalid_name', message, { details: { field, ...details }, hint })

/**
 * A change of the name parts: `patch` holds any of the part keys (a string, or null / "" to clear it) and `display`.
 * `null` instead of an object drops the parts (the account keeps its `name`). Returns the parts to store and the name
 * they make, or throws 422 invalid_name with the field, the allowed styles and a hint.
 */
export function applyNames(current: NameParts | null, patch: unknown): { parts: NameParts | null; name: string | null } {
  if (patch === null) return { parts: null, name: null }
  if (typeof patch !== 'object' || Array.isArray(patch)) throw invalid('names must be an object with firstName, middleName, lastName, nickname and display', 'names', 'For example { "firstName": "Mira", "lastName": "Novak", "display": "firstLast" }, or null to keep a single name')
  const b = patch as Record<string, unknown>
  const unknown = Object.keys(b).filter((k) => !(NAME_PART_KEYS as readonly string[]).includes(k) && k !== 'display')
  if (unknown.length) throw invalid(`Unknown name field "${unknown[0]}"`, unknown[0], `The fields are ${NAME_PART_KEYS.join(', ')} and display`)
  const next: Omit<NameParts, 'display'> = {}
  for (const k of NAME_PART_KEYS) {
    const v = k in b ? b[k] : current?.[k]
    if (v === undefined || v === null) continue
    if (typeof v !== 'string') throw invalid(`${k} must be text`, k, 'Send a string, or null to clear it')
    const s = v.replace(/\s+/g, ' ').trim()
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f<>]/.test(s)) throw invalid(`${k} has characters a name cannot have`, k, 'Leave out control characters and < >')
    if (s.length > NAME_PART_MAX) throw invalid(`${k} is longer than ${NAME_PART_MAX} characters`, k, `Shorten it to ${NAME_PART_MAX} characters`)
    if (s) next[k] = s
  }
  if (!next.firstName && !next.lastName && !next.nickname) {
    throw invalid('A name needs a first name, a last name or a nickname', 'firstName', 'Set firstName, lastName or nickname; send names: null to keep the single name the account has')
  }
  const options = nameOptions(next)
  const wanted = b.display === undefined || b.display === null ? (current?.display && composeName(next, current.display) ? current.display : defaultDisplay(next)) : b.display
  if (typeof wanted !== 'string' || !(NAME_DISPLAYS as readonly string[]).includes(wanted)) {
    throw invalid(`Unknown display "${String(wanted)}"`, 'display', `One of: ${options.map((o) => `${o.display} ("${o.name}")`).join(', ')}`, { allowed: options })
  }
  const name = composeName(next, wanted as NameDisplay)
  if (!name) throw invalid(`The display "${wanted}" needs a name part that is empty`, 'display', `One of: ${options.map((o) => `${o.display} ("${o.name}")`).join(', ')}`, { allowed: options })
  if (name.length > 200) throw invalid('The display name is longer than 200 characters', 'display', 'Shorten the name parts')
  return { parts: { ...next, display: wanted as NameDisplay }, name }
}

/** Stored JSON → parts (null for an account without parts or a value that is not one). */
export function parseNameParts(v: unknown): NameParts | null {
  if (typeof v !== 'string' || !v) return null
  try {
    const p = JSON.parse(v)
    return p && typeof p === 'object' && (NAME_DISPLAYS as readonly string[]).includes(p.display) ? p as NameParts : null
  } catch { return null }
}

/**
 * The name change of an account update (PATCH /v1/auth/me, PATCH /v1/instance/users/:id): `names` (the parts, or null
 * to drop them) and/or `name` (a single name). With parts stored, `name` alone is refused: the name comes from the parts.
 * Returns what to pass to updateUser (nothing when the body changes no name).
 */
export function nameUpdate(current: { names?: NameParts }, b: { name?: unknown; names?: unknown }): { name?: string; names?: NameParts | null } {
  const single = b.name === undefined || b.name === null ? undefined : String(b.name).trim().slice(0, 200)
  if (b.names === undefined) {
    if (single !== undefined && current.names) throw invalid('This account stores its name in parts: change the parts, or drop them', 'name', 'Send names: { firstName, lastName, nickname, display }, or names: null together with name to keep a single name')
    return single === undefined ? {} : { name: single }
  }
  const r = applyNames(current.names ?? null, b.names)
  if (!r.parts) return { names: null, ...(single !== undefined ? { name: single } : {}) }
  return { names: r.parts, name: r.name! }
}

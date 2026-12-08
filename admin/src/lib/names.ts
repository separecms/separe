// Names in parts, the Studio's copy of src/identity/names.ts: the parts, the display styles, the
// combinations a set of parts offers. The server checks the same rules (422 invalid_name).
export const NAME_DISPLAYS = ['firstLast', 'lastFirst', 'firstMiddleLast', 'lastFirstMiddle', 'first', 'last', 'nickname'] as const
export type NameDisplay = typeof NAME_DISPLAYS[number]
export interface NameParts { firstName?: string; middleName?: string; lastName?: string; nickname?: string; display: NameDisplay }
export type NameDraft = { firstName: string; middleName: string; lastName: string; nickname: string; display: NameDisplay | '' }
export const NAME_PART_MAX = 100

const join = (...xs: (string | undefined)[]) => xs.map((x) => x?.trim()).filter(Boolean).join(' ')
export function composeName(p: Partial<NameDraft>, display: NameDisplay): string | null {
  const f = p.firstName?.trim(), m = p.middleName?.trim(), l = p.lastName?.trim(), n = p.nickname?.trim()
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
export function nameOptions(p: Partial<NameDraft>): { display: NameDisplay; name: string }[] {
  const seen = new Set<string>()
  const out: { display: NameDisplay; name: string }[] = []
  for (const d of NAME_DISPLAYS) {
    const name = composeName(p, d)
    if (name && !seen.has(name)) { seen.add(name); out.push({ display: d, name }) }
  }
  return out
}
export const defaultDisplay = (p: Partial<NameDraft>): NameDisplay | '' =>
  p.firstName?.trim() && p.lastName?.trim() ? 'firstLast' : p.firstName?.trim() ? 'first' : p.lastName?.trim() ? 'last' : p.nickname?.trim() ? 'nickname' : ''

/**
 * The form's starting values: the stored parts, or for an account with a single name a suggestion (the first word as
 * the first name, the rest as the last name). The suggestion is only saved when the person saves the form.
 */
export function nameDraft(name: string, parts?: NameParts | null): { draft: NameDraft; suggested: boolean } {
  if (parts) return { draft: { firstName: parts.firstName ?? '', middleName: parts.middleName ?? '', lastName: parts.lastName ?? '', nickname: parts.nickname ?? '', display: parts.display }, suggested: false }
  const words = name.trim().split(/\s+/).filter(Boolean)
  const draft: NameDraft = { firstName: words[0] ?? '', middleName: '', lastName: words.slice(1).join(' '), nickname: '', display: '' }
  draft.display = defaultDisplay(draft)
  return { draft, suggested: words.length > 0 }
}
/** The parts to send (empty parts as null), and the display style that is valid for them. */
export function namesBody(d: NameDraft): Record<string, string | null> {
  const opts = nameOptions(d)
  const display = d.display && opts.some((o) => o.display === d.display) ? d.display : (defaultDisplay(d) || null)
  return { firstName: d.firstName.trim() || null, middleName: d.middleName.trim() || null, lastName: d.lastName.trim() || null, nickname: d.nickname.trim() || null, display }
}
/** The display name the draft makes (what the account's name becomes on save). */
export const draftName = (d: NameDraft) => { const b = namesBody(d); return b.display ? composeName(d, b.display as NameDisplay) ?? '' : '' }
export const sameDraft = (a: NameDraft, b: NameDraft) => JSON.stringify(namesBody(a)) === JSON.stringify(namesBody(b))

// TES-483: user profiles (the `profiles` module; design in internal/user-profiles.md). The basic fields every account
// has, the audience of each field, and the checks of a profile patch. Custom fields come from the project schema (the
// object type with `profile: true`) and are validated like a document's (./service.ts).
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'

export const PROFILE_AUDIENCES = ['public', 'members', 'private'] as const
/** Who may read a field: the website (`public`), people signed in to the Studio (`members`), or the person and admins (`private`). */
export type Audience = (typeof PROFILE_AUDIENCES)[number]
export const isAudience = (v: unknown): v is Audience => (PROFILE_AUDIENCES as readonly unknown[]).includes(v)

export const BASIC_FIELDS = ['displayName', 'avatar', 'title', 'bio', 'pronouns', 'links', 'phone'] as const
export type BasicField = (typeof BASIC_FIELDS)[number]
export const isBasicField = (v: unknown): v is BasicField => (BASIC_FIELDS as readonly unknown[]).includes(v)

/**
 * The audience of a basic field until the person chooses another: what an author page shows is public, pronouns are
 * for the team, and the phone number is for the person and instance admins.
 */
export const DEFAULT_VISIBILITY: Record<BasicField, Audience> = {
  displayName: 'public', avatar: 'public', title: 'public', bio: 'public', links: 'public',
  pronouns: 'members', phone: 'private',
}
/** Contact details a website never reads: their audience is `members` or `private`, never `public`. */
export const NEVER_PUBLIC: ReadonlySet<BasicField> = new Set<BasicField>(['phone'])

export interface ProfileLink { label: string; url: string }
/** The stored basic fields (the avatar is a file, kept next to them). */
export interface BasicData {
  displayName?: string
  title?: string
  bio?: string
  pronouns?: string
  links?: ProfileLink[]
  /** A phone number as the person writes it (digits, spaces, +, -, (), . and /). */
  phone?: string
}
export type BasicVisibility = Partial<Record<BasicField, Audience>>

/**
 * Who is looking at a profile, from least to most:
 * `public` (a website: anonymous readers and tokens), `members` (a person signed in to the Studio who shares the
 * project or an organization), `admin` (a project admin: the project part in full, basic fields like a member) and
 * `owner` (the person and instance admins: everything).
 */
export type Viewer = 'public' | 'members' | 'admin' | 'owner'

/** May `viewer` read a basic field of this audience? */
export const seesBasic = (audience: Audience, viewer: Viewer): boolean =>
  audience === 'public' || viewer === 'owner' || (audience === 'members' && viewer !== 'public')
/** May `viewer` read a custom field of this audience? (A project admin reads every custom field of the project.) */
export const seesCustom = (audience: Audience, viewer: Viewer): boolean =>
  audience === 'public' || viewer === 'owner' || viewer === 'admin' || (audience === 'members' && viewer === 'members')

export const effectiveVisibility = (v: BasicVisibility): Record<BasicField, Audience> => ({ ...DEFAULT_VISIBILITY, ...v })

export interface ProfileIssue { path: string; code: string; level: 'error'; message: string; hint?: string }

const TEXT_LIMITS = { displayName: 120, title: 120, pronouns: 40, bio: 2000, phone: 40 } as const
/** A phone number: an optional leading +, then digits with spaces, -, (), . or / between them; 3 to 20 digits. */
const PHONE = /^\+?[0-9(][0-9 ()./-]*$/
export const MAX_LINKS = 12
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const MAX_SLUG = 96

/** Control characters (except tab and newline in the bio) never belong in a profile. */
const clean = (s: string, multiline: boolean) => s.replace(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '').trim()

function checkLink(v: unknown, path: string, issues: ProfileIssue[]): ProfileLink | null {
  const raw = typeof v === 'string' ? { url: v } : v
  if (!isObj(raw) || typeof raw.url !== 'string') { issues.push({ path, code: 'type_mismatch', level: 'error', message: 'A link is { "label": "Website", "url": "https://…" }' }); return null }
  let url: URL
  try { url = new URL(raw.url.trim()) } catch { issues.push({ path: `${path}.url`, code: 'invalid_url', level: 'error', message: 'Invalid URL', hint: 'Use a full address such as https://example.com' }); return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') { issues.push({ path: `${path}.url`, code: 'invalid_url', level: 'error', message: 'A profile link must be an http or https address' }); return null }
  if (raw.label !== undefined && raw.label !== null && typeof raw.label !== 'string') { issues.push({ path: `${path}.label`, code: 'type_mismatch', level: 'error', message: 'label must be text' }); return null }
  const label = clean(String(raw.label ?? ''), false) || url.hostname.replace(/^www\./, '')
  if (label.length > 60) { issues.push({ path: `${path}.label`, code: 'max', level: 'error', message: 'A link label has at most 60 characters' }); return null }
  if (url.href.length > 500) { issues.push({ path: `${path}.url`, code: 'max', level: 'error', message: 'A link has at most 500 characters' }); return null }
  return { label, url: url.href }
}

/**
 * Apply a patch of basic fields to the stored ones. `null` or an empty string clears a field. Returns the new data and
 * the names that changed; problems are collected in `issues` (the caller throws validation_failed).
 */
export function patchBasic(current: BasicData, patch: Obj, issues: ProfileIssue[]): { data: BasicData; changed: BasicField[] } {
  const data: BasicData = { ...current }
  const changed: BasicField[] = []
  const set = <K extends keyof BasicData>(k: K, v: BasicData[K] | undefined) => {
    if (JSON.stringify(data[k] ?? null) === JSON.stringify(v ?? null)) return
    if (v === undefined) delete data[k]; else data[k] = v
    changed.push(k)
  }
  for (const k of ['displayName', 'title', 'pronouns', 'bio', 'phone'] as const) {
    if (!(k in patch)) continue
    const v = patch[k]
    if (v === null || v === '') { set(k, undefined); continue }
    if (typeof v !== 'string') { issues.push({ path: k, code: 'type_mismatch', level: 'error', message: `${k} must be text` }); continue }
    const s = clean(v, k === 'bio')
    if (s.length > TEXT_LIMITS[k]) { issues.push({ path: k, code: 'max', level: 'error', message: `${k} has at most ${TEXT_LIMITS[k].toLocaleString('en')} characters`, hint: k === 'bio' ? 'A longer or translated biography belongs in a custom profile field' : undefined }); continue }
    if (k === 'phone' && s) {
      const digits = s.replace(/\D/g, '').length
      if (!PHONE.test(s) || digits < 3 || digits > 20) { issues.push({ path: k, code: 'invalid_phone', level: 'error', message: 'phone must be a phone number: digits with spaces, -, (), . or /, and an optional leading +', hint: 'For example "+421 2 5550 0101"' }); continue }
    }
    set(k, s || undefined)
  }
  if ('links' in patch) {
    const v = patch.links
    if (v === null) set('links', undefined)
    else if (!Array.isArray(v)) issues.push({ path: 'links', code: 'type_mismatch', level: 'error', message: 'links must be an array of { "label", "url" }' })
    else if (v.length > MAX_LINKS) issues.push({ path: 'links', code: 'max', level: 'error', message: `A profile has at most ${MAX_LINKS} links` })
    else {
      const before = issues.length
      const links = v.map((l, i) => checkLink(l, `links[${i}]`, issues)).filter((l): l is ProfileLink => !!l)
      if (issues.length === before) set('links', links.length ? links : undefined)
    }
  }
  return { data, changed }
}

/** Apply a `visibility` patch ({ bio: "members" }; null resets a field to its default). */
export function patchVisibility(current: BasicVisibility, patch: unknown, issues: ProfileIssue[]): { visibility: BasicVisibility; changed: BasicField[] } {
  const visibility: BasicVisibility = { ...current }
  const changed: BasicField[] = []
  if (!isObj(patch)) { issues.push({ path: 'visibility', code: 'type_mismatch', level: 'error', message: 'visibility must be an object such as { "bio": "members" }', hint: `Fields: ${BASIC_FIELDS.join(', ')}; audiences: ${PROFILE_AUDIENCES.join(', ')}` }); return { visibility, changed } }
  for (const [k, v] of Object.entries(patch)) {
    if (!isBasicField(k)) { issues.push({ path: `visibility.${k}`, code: 'unknown_field', level: 'error', message: `"${k}" is not a basic profile field`, hint: `Fields: ${BASIC_FIELDS.join(', ')}. A custom field's audience is set in the schema (audience)` }); continue }
    if (v !== null && !isAudience(v)) { issues.push({ path: `visibility.${k}`, code: 'not_in_list', level: 'error', message: `The audience of ${k} must be one of: ${PROFILE_AUDIENCES.join(', ')}` }); continue }
    if (v === 'public' && NEVER_PUBLIC.has(k)) { issues.push({ path: `visibility.${k}`, code: 'not_in_list', level: 'error', message: `A website never reads the ${k}: its audience is members or private`, hint: '"members" shares it with the team in the Studio; "private" keeps it for the person and instance admins' }); continue }
    const next = v === null || v === DEFAULT_VISIBILITY[k] ? undefined : v
    if ((visibility[k] ?? undefined) === next) continue
    if (next === undefined) delete visibility[k]; else visibility[k] = next
    changed.push(k)
  }
  return { visibility, changed }
}

/** A slug as given by a person or an agent: checked, never rewritten. */
export function checkSlug(v: unknown, issues: ProfileIssue[]): string | null {
  if (typeof v !== 'string' || !SLUG.test(v) || v.length > MAX_SLUG) {
    issues.push({ path: 'slug', code: 'invalid_slug', level: 'error', message: `slug must be lowercase letters, digits and single hyphens (at most ${MAX_SLUG} characters)`, hint: 'For example "ada-lovelace"' })
    return null
  }
  return v
}

export function validationFailed(issues: ProfileIssue[]): SepareError {
  return new SepareError(422, 'validation_failed', `The profile has ${issues.length} error(s)`, {
    details: issues, hint: 'Fix the listed paths and send the change again; dryRun: true checks without saving',
  })
}

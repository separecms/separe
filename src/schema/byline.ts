// TES-569: bylines. Who wrote a document, read one way everywhere.
//   The `byline` field type    an ordered list of people with roles: [{ _key, _type: "bylineCredit", person: reference,
//                              role }] (src/schema/fields/types/byline.ts). Roles: author (the default), photos,
//                              editing, contributor, plus the field's own `options.roles`.
//   options.byline on a type   names the type's authorship field: a byline field, or a single reference (or a list of
//                              references) whose people are all authors. Without it, the type's first byline field;
//                              without one, a top-level reference (or list of references) named `author` or `authors`.
// authorsOf() is the one reader: SEO and GEO (ctx.schema.authorsOf), feeds, the profiles archive and the Studio's lists
// read authorship through it, so a type with a single `author` reference and a type with a byline answer the same way.
// The order is the display order; the first `author` credit is the lead author. Docs: docs/reference/schema/field-types.md#byline.
// TES-688: Studio-safe (no Node imports, types only from the rest of the schema): the type builder's model
// (src/schema/type-editor.ts, alias @separecms/type-editor) and the Studio (admin/src/lib/byline.ts, `@separecms/studio`
// for plugins) import this file, so the Studio's "Automatic" and the server resolve authorship with the same code.
import type { FieldDef, TypeDef } from './types.ts'
import { isObj } from '../lib/json.ts'

/** A meta-validation issue (the shape of MetaIssue in ./fields/registry.ts, which the Studio does not import). */
interface MetaIssue { path: string; message: string; code?: string; hint?: string }

/** The built-in roles, in the order the Studio offers them. */
export const BYLINE_ROLES = [
  { value: 'author', title: 'Author' },
  { value: 'photos', title: 'Photos' },
  { value: 'editing', title: 'Editing' },
  { value: 'contributor', title: 'Contributor' },
] as const
export const DEFAULT_ROLE = 'author'
/** The `_type` of a byline item. */
export const CREDIT_TYPE = 'bylineCredit'
/** Field names that hold the author of a type that names no authorship field (the feeds' convention). */
const AUTHOR_NAMES = ['author', 'authors']
const ROLE_VALUE = /^[a-z][a-zA-Z0-9]{0,31}$/

/** One credit of a document: the referenced person (a published id), the role and the role's title. */
export interface Credit { ref: string; role: string; roleTitle: string }

/** The roles of a byline field: the built-in ones, then `options.roles` (values or `{ title, value }`). */
export function bylineRoles(f: Pick<FieldDef, 'options'> | undefined): { value: string; title: string }[] {
  const out: { value: string; title: string }[] = BYLINE_ROLES.map((r) => ({ ...r }))
  const own = f?.options?.roles
  for (const r of Array.isArray(own) ? own : []) {
    const value = typeof r === 'string' ? r : isObj(r) && typeof r.value === 'string' ? r.value : ''
    if (!value || out.some((x) => x.value === value)) continue
    const title = isObj(r) && typeof r.title === 'string' && r.title.trim() ? r.title.trim() : value.charAt(0).toUpperCase() + value.slice(1)
    out.push({ value, title })
  }
  return out
}

const refTargetsOf = (f: FieldDef): string[] | null => {
  if (f.type === 'reference' || f.type === 'byline') return (f.to ?? []).map((t) => t?.type).filter((t): t is string => typeof t === 'string')
  if (f.type === 'array' && Array.isArray(f.of) && f.of.length && f.of.every((m) => m?.type === 'reference')) return f.of.flatMap((m) => (m.to ?? []).map((t) => t.type))
  return null
}

export type AuthorshipKind = 'byline' | 'reference' | 'references'

/** How a field can hold the authors: a byline, a single reference or a list of references (never one with a value per language). */
const kindOf = (f: FieldDef | undefined): AuthorshipKind | null =>
  !f || f.localized ? null : f.type === 'byline' ? 'byline' : f.type === 'reference' && refTargetsOf(f) ? 'reference' : f.type === 'array' && refTargetsOf(f) ? 'references' : null
const fieldsOf = (t: Pick<TypeDef, 'fields'> | undefined): FieldDef[] => (Array.isArray(t?.fields) ? t!.fields : []).filter((f): f is FieldDef => isObj(f) && typeof f.name === 'string')

/**
 * The authorship field of a type: `options.byline`, else its first byline field, else `fallback` (a plugin's or a
 * feed's own setting: GEO's `authorField`, `options.feed.fields.author`), else a reference named `author` or `authors`.
 * Null when the type has none.
 */
export function authorshipField(t: Pick<TypeDef, 'fields' | 'options'> | undefined, fallback?: string): { field: FieldDef; kind: AuthorshipKind } | null {
  const fields = fieldsOf(t)
  const named = (name: unknown) => { const f = typeof name === 'string' ? fields.find((x) => x.name === name) : undefined; const kind = kindOf(f); return f && kind ? { field: f, kind } : null }
  const opt = isObj(t?.options) ? (t!.options as Record<string, unknown>).byline : undefined
  return named(opt)
    ?? (() => { const f = fields.find((x) => x.type === 'byline' && !x.localized); return f ? { field: f, kind: 'byline' as const } : null })()
    ?? named(fallback)
    ?? AUTHOR_NAMES.map(named).find(Boolean)
    ?? null
}

/**
 * TES-688: the top-level fields `options.byline` may name, in the type's order: byline fields, single references and
 * lists of references (not one with a value per language). The type builder's "Authors" select offers these.
 */
export function authorshipCandidates(t: Pick<TypeDef, 'fields'> | undefined): { name: string; kind: AuthorshipKind }[] {
  return fieldsOf(t).flatMap((f) => { const kind = kindOf(f); return kind ? [{ name: f.name, kind }] : [] })
}

/**
 * TES-688: the field authorshipField resolves to when `options.byline` is not set (the type builder's "Automatic"):
 * the first byline field, else `fallback`, else a reference named `author` or `authors`. Null when there is none.
 */
export function automaticAuthorship(t: Pick<TypeDef, 'fields' | 'options'> | undefined, fallback?: string): { name: string; kind: AuthorshipKind } | null {
  const a = authorshipField({ fields: t?.fields ?? [], options: { ...(isObj(t?.options) ? t!.options : {}), byline: undefined } }, fallback)
  return a ? { name: a.field.name, kind: a.kind } : null
}

/** The byline field of a type (`options.byline`, else its first byline field), or undefined. */
export function bylineField(t: Pick<TypeDef, 'fields' | 'options'> | undefined): FieldDef | undefined {
  const a = authorshipField(t)
  return a?.kind === 'byline' ? a.field : undefined
}

const idOf = (v: unknown): string | null => {
  const ref = isObj(v) ? v._ref : undefined
  return typeof ref === 'string' && ref ? ref.replace(/^drafts\./, '') : null
}

/**
 * The credits of a document, in display order: its byline (each person once per role), or every reference of its
 * single author field as role `author`. `fallback` names the author field of a type that names none (see
 * authorshipField). Never throws: malformed values give no credits.
 */
export function authorsOf(doc: Record<string, unknown> | null | undefined, t: Pick<TypeDef, 'fields' | 'options'> | undefined, opts: { fallback?: string } = {}): Credit[] {
  if (!isObj(doc)) return []
  const a = authorshipField(t, opts.fallback)
  if (!a) return []
  const v = doc[a.field.name]
  const out: Credit[] = []
  const seen = new Set<string>()
  const add = (ref: string | null, role: string, roleTitle: string) => {
    if (!ref || seen.has(`${ref}\u0000${role}`)) return
    seen.add(`${ref}\u0000${role}`)
    out.push({ ref, role, roleTitle })
  }
  if (a.kind === 'byline') {
    const roles = new Map(bylineRoles(a.field).map((r) => [r.value, r.title]))
    for (const c of Array.isArray(v) ? v : []) {
      if (!isObj(c)) continue
      const role = typeof c.role === 'string' && c.role ? c.role : DEFAULT_ROLE
      add(idOf(c.person), role, roles.get(role) ?? role)
    }
  } else {
    for (const x of Array.isArray(v) ? v : [v]) add(idOf(x), DEFAULT_ROLE, 'Author')
  }
  return out
}

/** The ids of a document's authors (role `author`), lead author first. */
export const authorIds = (credits: Credit[]): string[] => credits.filter((c) => c.role === DEFAULT_ROLE).map((c) => c.ref)

/** The document types the authorship field of a type points at (an author feed or archive is of these types). */
export function authorshipTargets(t: Pick<TypeDef, 'fields' | 'options'> | undefined, fallback?: string): string[] {
  const a = authorshipField(t, fallback)
  return a ? [...new Set(refTargetsOf(a.field) ?? [])] : []
}

/**
 * A list's second line for a byline field (`preview.select.subtitle` naming the field): "Ada Lovelace", "Ada Lovelace
 * and 1 other", "Ada Lovelace and 2 others", as a GROQ-lite expression (the Studio's copy: admin/src/lib/byline.ts).
 */
export function bylineSubtitleExpr(name: string): string {
  const authors = `${name}[role == "author"]`
  const person = (i: number) => `${authors}[${i}].person->{"t": coalesce(separe::locale(name, $lang), separe::locale(title, $lang))}.t`
  const n = `count(${authors})`
  return `select(${n} > 2 => ${person(0)} + " and " + string(${n} - 1) + " others", ${n} == 2 => ${person(0)} + " and 1 other", ${person(0)})`
}

/** Meta-validation of `options.byline` on a type (path: `types[i]`): it names a top-level byline or reference field. */
export function checkBylineOption(t: TypeDef, path: string): MetaIssue[] {
  const o = isObj(t.options) ? (t.options as Record<string, unknown>).byline : undefined
  if (o === undefined) return []
  const p = `${path}.options.byline`
  const fields = fieldsOf(t)
  const fits = authorshipCandidates(t).map((f) => f.name)
  const hint = fits.length ? `Fields that can hold the authors: ${fits.join(', ')}` : 'Add a byline field first: { "name": "byline", "type": "byline", "to": [{ "type": "author" }] }'
  if (typeof o !== 'string' || !o) return [{ path: p, code: 'byline_field_unknown', message: 'options.byline must name a field of the type', hint }]
  const f = fields.find((x) => x.name === o)
  if (!f) return [{ path: p, code: 'byline_field_unknown', message: `options.byline names "${o}", which is not a top-level field of this type`, hint }]
  if (f.localized) return [{ path: p, code: 'byline_field_localized', message: `options.byline cannot name a field with a value per language ("${o}")`, hint: 'A byline holds the same people in every language: remove localized from the field' }]
  if (f.type !== 'byline' && refTargetsOf(f) === null) return [{ path: p, code: 'byline_field_type', message: `options.byline must name a byline field or a reference (or a list of references); "${o}" is a ${f.type} field`, hint }]
  return []
}

/** Meta-validation of a byline field's `options.roles`: values or `{ title, value }`, camelCase values, no repeats. */
export function checkBylineRoles(f: FieldDef, path: string): MetaIssue[] {
  const roles = f.options?.roles
  if (roles === undefined) return []
  const p = `${path}.options.roles`
  const hint = 'For example "roles": ["interviews", { "title": "Additional reporting", "value": "reporting" }] (author, photos, editing and contributor are built in)'
  if (!Array.isArray(roles)) return [{ path: p, code: 'byline_roles_invalid', message: 'roles must be an array of role values or { title, value }', hint }]
  const out: MetaIssue[] = []
  const seen = new Set<string>(BYLINE_ROLES.map((r) => r.value))
  roles.forEach((r, i) => {
    const value = typeof r === 'string' ? r : isObj(r) ? r.value : undefined
    if (typeof value !== 'string' || !ROLE_VALUE.test(value)) out.push({ path: `${p}[${i}]`, code: 'byline_roles_invalid', message: 'A role value is a short camelCase word, e.g. "interviews"', hint })
    else if (seen.has(value)) out.push({ path: `${p}[${i}]`, code: 'byline_roles_invalid', message: `The role "${value}" is ${BYLINE_ROLES.some((b) => b.value === value) ? 'built in' : 'listed twice'}`, hint })
    else seen.add(value)
    if (isObj(r) && r.title !== undefined && typeof r.title !== 'string') out.push({ path: `${p}[${i}].title`, code: 'byline_roles_invalid', message: 'title must be a string', hint })
  })
  return out
}

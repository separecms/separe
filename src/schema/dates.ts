// 0.29: per-type publishing options (`options` on a document type).
//   options.dates.published  a date or datetime field the publish action fills with the publish time when it is empty
//                            (never overwritten: back-dated and hand-set dates stay)
//   options.dates.updated    a datetime field the publish action sets on every publish, except minor changes
//   options.dates.planned    TES-501: a date or datetime field that holds when a draft is planned or due (the publishing
//                            calendar shows drafts on that day and moves the value when a card is dragged). Publishing
//                            leaves it alone. Without it a draft's published date field is its planned date.
//   options.schedule         false: no single-document schedules for this type
//   options.feed             0.99 (TES-557): the type's feed: true, false (locked off) or { limit, fullContent, title,
//                            description, fields } (src/feeds/config.ts)
//   options.comments         TES-623: false turns comment threads off for documents of this type. With the comments
//                            module on, every document type except forms has them (built-in separe.* types only with true)
//   options.byline           TES-569: the type's authorship field: a byline field, or a reference (or a list of
//                            references) whose people are all authors (src/schema/byline.ts)
//   options.locked           TES-684: true locks the type: its documents are read-only for everyone (src/content/type-lock.ts;
//                            the type_locks module). Not on form types
//   options.embargo          TES-559: the name of a datetime field: a document whose value there lies in the future
//                            cannot be published before that time (src/content/embargo.ts). Not on form types
// Docs: docs/reference/schema/types.md#type-options, docs/guides/drafts-and-publishing.md#publishing-dates.
import type { FieldDef, TypeDef } from './types.ts'
import type { MetaIssue } from './fields/index.ts'
import { isObj } from '../lib/json.ts'
import { checkFeedOption } from '../feeds/option.ts'
import { checkBylineOption } from './byline.ts' // TES-569
import { checkEmbargoOption } from '../content/embargo.ts' // TES-559

const OPTION_KEYS = new Set(['dates', 'schedule', 'comments', 'feed', 'locked', 'byline', 'embargo'])
const DATE_KEYS = { published: ['date', 'datetime'], updated: ['datetime'], planned: ['date', 'datetime'] } as const
const EXAMPLE_FIELD = { published: 'publishedAt', updated: 'updatedAt', planned: 'plannedFor' } as const

/** Meta-validation of `options` on a type (path: `types[i]`). */
export function checkTypeOptions(t: TypeDef, path: string): MetaIssue[] {
  const o = (t as { options?: unknown }).options
  if (o === undefined) return []
  const p = `${path}.options`
  if (!isObj(o)) return [{ path: p, message: 'options must be an object, e.g. { dates?: { published?, updated?, planned? }, schedule?: boolean, comments?: boolean, feed?: boolean, locked?: boolean, embargo?: "<datetime field>" }' }]
  const out: MetaIssue[] = []
  // Other keys belong to plugins (e.g. options.aiAssist) and are theirs to check.
  for (const k of OPTION_KEYS) if (o[k] !== undefined && t.type !== 'document') out.push({ path: `${p}.${k}`, message: `options.${k} applies to document types only` })
  if (o.schedule !== undefined && typeof o.schedule !== 'boolean') out.push({ path: `${p}.schedule`, message: 'schedule must be true or false (false hides scheduling for this type)' })
  if (o.locked !== undefined && typeof o.locked !== 'boolean') out.push({ path: `${p}.locked`, message: 'locked must be true or false (true makes the documents of this type read-only for everyone; an admin can unlock it in the Studio)' })
  if (o.locked === true && t.type === 'document' && (t as { form?: unknown }).form !== undefined) out.push({ path: `${p}.locked`, message: 'Form types cannot be locked: they collect submissions. Close the form instead (form.enabled: false)' })
  if (o.comments !== undefined && typeof o.comments !== 'boolean') out.push({ path: `${p}.comments`, message: 'comments must be true or false (false turns comment threads off for documents of this type; they are on by default)' })
  if (t.type === 'document') out.push(...checkFeedOption(t, path)) // 0.99 (TES-557): options.feed
  if (t.type === 'document') out.push(...checkBylineOption(t, path)) // TES-569: options.byline
  out.push(...checkEmbargoOption(t, p)) // TES-559: options.embargo
  if (o.comments === true && t.type === 'document' && (t as { form?: unknown }).form !== undefined) out.push({ path: `${p}.comments`, message: 'Form types cannot have comments: submissions have internal notes in Submissions instead' })
  if (o.dates === undefined) return out
  if (!isObj(o.dates)) return [...out, { path: `${p}.dates`, message: 'dates must be an object: { published?: "<date or datetime field>", updated?: "<datetime field>", planned?: "<date or datetime field>" }' }]
  const fields = Array.isArray(t.fields) ? t.fields.filter(isObj) as FieldDef[] : []
  for (const k of Object.keys(o.dates)) {
    if (!(k in DATE_KEYS)) { out.push({ path: `${p}.dates.${k}`, message: `Unknown date "${k}". dates takes published, updated and planned` }); continue }
    const key = k as keyof typeof DATE_KEYS
    const name = o.dates[k]
    const kinds = DATE_KEYS[key] as readonly string[]
    const want = kinds.join(' or ')
    if (typeof name !== 'string' || !name) { out.push({ path: `${p}.dates.${k}`, message: `dates.${k} must name a ${want} field of the type` }); continue }
    const f = fields.find((x) => x.name === name)
    const candidates = fields.filter((x) => kinds.includes(x.type) && !x.localized).map((x) => x.name)
    const hint = candidates.length ? ` (${want} fields of this type: ${candidates.join(', ')})` : ` Add a top-level ${want} field, e.g. { "name": "${EXAMPLE_FIELD[key]}", "type": "${key === 'planned' ? 'date' : 'datetime'}" }`
    if (!f) out.push({ path: `${p}.dates.${k}`, message: `dates.${k} names "${name}", which is not a field of this type.${hint}` })
    else if (!kinds.includes(f.type)) out.push({ path: `${p}.dates.${k}`, message: `dates.${k} must be a ${want} field; "${name}" is a ${f.type} field.${hint}` })
    else if (f.localized) out.push({ path: `${p}.dates.${k}`, message: `dates.${k} cannot be a localized field ("${name}" has one value per locale); use a plain ${want} field` })
  }
  if (typeof o.dates.published === 'string' && o.dates.published === o.dates.updated) out.push({ path: `${p}.dates.updated`, message: 'dates.published and dates.updated must be different fields' })
  if (typeof o.dates.planned === 'string' && (o.dates.planned === o.dates.updated || o.dates.planned === o.dates.published)) {
    out.push({ path: `${p}.dates.planned`, message: o.dates.planned === o.dates.published
      ? 'dates.planned and dates.published must be different fields (without dates.planned, a draft\'s published date already counts as its planned date)'
      : 'dates.planned and dates.updated must be different fields' })
  }
  return out
}

/** The date fields a type maintains on publish (only valid ones: a field that exists with the right type). */
export function publishDates(def: TypeDef | undefined): { published?: FieldDef; updated?: FieldDef; planned?: FieldDef } {
  const d = def?.type === 'document' && isObj(def.options) && isObj(def.options.dates) ? def.options.dates : undefined
  if (!d) return {}
  const pick = (name: unknown, kinds: readonly string[]) => (typeof name === 'string' ? def!.fields.find((f) => f.name === name && kinds.includes(f.type) && !f.localized) : undefined)
  return { published: pick(d.published, DATE_KEYS.published), updated: pick(d.updated, DATE_KEYS.updated), planned: pick(d.planned, DATE_KEYS.planned) }
}

/**
 * TES-501: the field that holds when a draft of this type is planned: `options.dates.planned`, else the published date
 * field (`options.dates.published`: a date set on a draft ahead of publishing). Undefined: the type has no planning date.
 */
export function plannedDateField(def: TypeDef | undefined): FieldDef | undefined {
  const d = publishDates(def)
  return d.planned ?? d.published
}

/**
 * TES-623: true when documents of the type have comment threads: every document type except forms, unless
 * `options.comments: false`. Built-in types (separe.*: media, notes) only with `options.comments: true` (a note's
 * discussion). The comments module decides whether comments exist at all.
 */
export const commentsEnabled = (def: TypeDef | undefined): boolean => {
  if (def?.type !== 'document' || (def as { form?: unknown }).form !== undefined) return false
  const c = isObj(def.options) ? def.options.comments : undefined
  return def.name.startsWith('separe.') ? c === true : c !== false
}

/** false when the type opted out of single-document schedules (`options.schedule: false`). */
export const schedulingEnabled = (def: TypeDef | undefined): boolean => !(isObj(def?.options) && def!.options!.schedule === false)

const empty = (v: unknown) => v === undefined || v === null || v === ''

/**
 * Applied to the published document of a publish (ContentService): fills `published` when empty and sets `updated`
 * unless `minor`. Returns the published date when it lies in the future (the caller warns: the document is live now).
 */
export function applyPublishDates(doc: Record<string, unknown>, def: TypeDef | undefined, now: string, minor: boolean): string | null {
  const { published, updated } = publishDates(def)
  if (published && empty(doc[published.name])) doc[published.name] = published.type === 'date' ? now.slice(0, 10) : now
  if (updated && !minor) doc[updated.name] = now
  if (!published) return null
  const v = doc[published.name]
  const at = typeof v === 'string' ? Date.parse(published.type === 'date' ? `${v}T00:00:00Z` : v) : NaN
  return Number.isFinite(at) && at > Date.parse(now) && typeof v === 'string' ? v : null
}

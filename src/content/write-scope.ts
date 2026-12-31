// TES-583: write scopes applied to documents (the model is in src/auth/write-scope.ts). One question, asked by the write
// pipeline and by every path that changes documents outside it: may this access turn these stored versions into those?
//
//  - The filter must match every stored version, and every version as the write leaves it.
//  - The fields a filter reads are frozen on an existing document: whoever is limited by them cannot change what puts
//    the document inside the limit, not even to a value that matches as well.
//  - With a field list, only those top-level fields may differ. What changes a document as a whole (create, delete,
//    unpublish, …) is refused.
//  - With a list of languages, a document of its own language (types with one document per language) is inside with
//    that language. In every other type only the texts under those languages may differ, so the document as a whole is
//    not the caller's to change either.
//
// Values are compared, not patches: a nested path, a replace that leaves a field out, a restored revision and a publish
// all end in the same comparison. It happens before the server's own changes (defaults, slugs, plugins).
import type { Doc } from '../query/index.ts'
import { accessScope, can, personOf, scopeWrites, type Access } from '../auth/permissions.ts'
import { bindWriteScope, filterParts, filterReads, filterStart, matchesWriteFilter, reportedWriteScopesOf, writableFields, writableLocales, writeScopeNotes, type BoundWriteScope, type FieldPath, type FilterValue, type WriteScope } from '../auth/write-scope.ts'
import { SepareError } from '../lib/errors.ts'
import type { Obj } from '../lib/json.ts'
import { ASSET_TYPES, fieldTitle, type SchemaIndex } from '../schema/builtins.ts'
import { isDocI18n, isSiteScoped } from '../schema/i18n.ts'
import { documentTitle } from '../schema/title.ts'
import { isNoteType } from '../notes/model.ts'
import { getLocaleConfig } from './i18n.ts'
import { localizedAt } from './normalize.ts'
import { privateFieldsOf, readsPrivateFields } from './private-fields.ts'
import type { Project } from '../store/types.ts'
import type { TypeDef } from '../schema/types.ts'
import type { ContentService } from './service.ts'
import { baseOf, draftOf, type Ctx } from './types.ts'
import { changedFields, changesOutsideLocales, holdsLocalized } from './version-changes.ts'

/** The two stored versions of a document. */
export interface Versions { published?: Doc; draft?: Doc }
/** A write scope speaks for documents only: a file or a note under the same id is not a version of one. */
const documentsOf = (v: Versions): Versions => ({ ...(v.published && !outsideWriteScopes(v.published._type) ? { published: v.published } : {}), ...(v.draft && !outsideWriteScopes(v.draft._type) ? { draft: v.draft } : {}) })

/** One document a write changes: as it is stored, and as the write leaves it (undefined: the version is not there). */
export interface DocumentChange { id: string; before: Versions; after: Versions; /** It is published: the fields refused are other people's unfinished changes. */ publish?: boolean
  /** The write deletes a stored version and creates it again: two changes to the whole document, whatever the values. */ recreated?: boolean }

export const hasWriteScope = (a: Pick<Access, 'writeScopes'>): boolean => a.writeScopes.length > 0
/** Files of the media library follow assets:write, notes have their own rules: a write scope says nothing about either. */
export const outsideWriteScopes = (type: unknown): boolean => ASSET_TYPES.has(String(type)) || isNoteType(type)

// ---------------------------------------------------------------- languages
/** The language of a document of its own language, null in every other type. Without `_lang` it is the default language's, as it is stored. */
const languageOf = (ctx: Pick<Ctx, 'project'>, def: TypeDef | undefined, d: Obj): string | null =>
  (isDocI18n(def) ? String(d._lang || getLocaleConfig(ctx.project.settings).defaultLocale) : null)
/** Does the scope leave the document as a whole to others: it names fields, or languages of a type that keeps them in one document? */
const partOnly = (s: BoundWriteScope, def: TypeDef | undefined): boolean => !!s.fields || (!!s.locales && !isDocI18n(def))
/** One scope and one version of a document: inside its filter, and in one of its languages when the document has its own. */
function holds(ctx: Pick<Ctx, 'project'>, s: BoundWriteScope, def: TypeDef | undefined, d: Obj): boolean {
  if (!matchesWriteFilter(s, d)) return false
  const lang = s.locales && languageOf(ctx, def, d)
  return !lang || s.locales!.includes(lang)
}
/** "German and French" (their ids when the project does not have them). */
const languageNames = (ctx: Pick<Ctx, 'project'>, ids: readonly string[]): string => { const { titles } = getLocaleConfig(ctx.project.settings); return and(ids.map((l) => titles[l] ?? l)) }
const or = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} or ${l.at(-1)}`)
const and = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`)

// ---------------------------------------------------------------- errors
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1) // in a sentence; the role keeps its name
const holder = (a: Access) => (a.customRole ? `Your role “${a.customRole.name}”` : a.principal.kind === 'token' ? 'This token' : 'Your access')
const ASK = 'ask a project admin to do it or to extend the limit'

/** `fields` without the names of private fields the caller may not read; those are only counted. */
function named(ctx: Ctx, schema: SchemaIndex, type: string, fields: string[]): { fields: string[]; hiddenFields?: number } {
  const hidden = readsPrivateFields(ctx.access, ctx.ds.name) ? undefined : privateFieldsOf(schema).get(type)
  const shown = hidden ? fields.filter((f) => !hidden.has(f)) : fields
  return { fields: shown, ...(shown.length < fields.length ? { hiddenFields: fields.length - shown.length } : {}) }
}
const listed = (n: { fields: string[]; hiddenFields?: number }) =>
  [...n.fields.map((f) => `"${f}"`), ...(n.hiddenFields ? [`${n.hiddenFields} private field${n.hiddenFields > 1 ? 's' : ''}`] : [])].join(', ')

const outOfScope = (ctx: Ctx, schema: SchemaIndex, id: string, d: Obj, scope: BoundWriteScope, when: 'before' | 'after', isNew: boolean): SepareError => {
  const type = String(d._type), def = schema.get(type)
  const start = (isNew && startValues([scope], def ?? { name: type })) || {}
  const names = Object.keys(start)
  // Inside the filter, so its language is what puts it outside.
  const lang = !scope.unreadable && scope.locales && matchesWriteFilter(scope, d) ? languageOf(ctx, def, d) : null
  if (lang) {
    const mine = scope.locales!.length ? `only documents in ${languageNames(ctx, scope.locales!)}` : 'no document'
    return new SepareError(403, 'document_out_of_scope', isNew ? `${holder(ctx.access)} cannot create this document: ${id} would be in ${languageNames(ctx, [lang])}, and it may change ${mine}`
      : when === 'after' ? `The change would put ${id} into ${languageNames(ctx, [lang])}. ${holder(ctx.access)} may change ${mine}`
      : `${holder(ctx.access)} may not change ${id}: it is in ${languageNames(ctx, [lang])}`, {
      details: { id, type, when, language: lang, writeScope: reportedWriteScopesOf([scope])[0], ...(names.length ? { initial: start } : {}) },
      hint: names.length ? `Start the document with ${JSON.stringify(start)}, or translate a document into ${or(scope.locales!)} (the translate action)` : `It may change ${mine}. Change its translation instead, or ${ASK}`,
    })
  }
  return new SepareError(403, 'document_out_of_scope', scope.unreadable ? `The write limit of ${lower(holder(ctx.access))} cannot be read, so nothing can be changed`
    : isNew ? `${holder(ctx.access)} cannot create this document: ${id} would be outside the documents it may change`
    : when === 'after' ? `The change would take ${id} out of the documents ${lower(holder(ctx.access))} may change`
    : `${holder(ctx.access)} may not change ${id}`, {
    details: { id, type, when, writeScope: reportedWriteScopesOf([scope])[0], ...(names.length ? { initial: start } : {}) },
    hint: scope.unreadable ? 'A project admin sets the limit again (Settings › Members › Roles, or Settings › API › Connections)'
      : names.length ? `Start the document with ${JSON.stringify(start)}` : `Only documents that match ${scope.filter} can be changed. Leave this one out, or ${ASK}`,
  })
}

const fieldsRefused = (ctx: Ctx, schema: SchemaIndex, id: string, type: string, scope: BoundWriteScope, fields: string[], o: { publish?: boolean; frozen?: boolean; /** In which languages, for a scope with languages. */ paths?: string[] }): SepareError => {
  const n = named(ctx, schema, type, fields)
  const paths = o.paths?.filter((p) => n.fields.includes(/^\w+/.exec(p)?.[0] ?? p)).slice(0, 50)
  const details = { id, type, ...n, ...(paths?.length ? { paths } : {}), ...(o.frozen ? { frozen: true } : {}), writeScope: reportedWriteScopesOf([scope])[0] }
  if (o.publish) {
    return new SepareError(403, 'publish_out_of_scope', `Publishing ${id} would also publish changes to ${listed(n)}, which ${lower(holder(ctx.access))} may not change`, {
      details, hint: 'Ask someone who may publish these fields to publish the document, or to discard those changes first',
    })
  }
  if (o.paths && !o.frozen) {
    const mine = scope.locales!, name = languageNames(ctx, mine)
    return new SepareError(403, 'field_not_writable', `${holder(ctx.access)} may change ${mine.length ? `only texts in ${name}` : 'no text'}, not ${paths!.length ? paths!.slice(0, 10).map((p) => `"${p}"`).join(', ') + (paths!.length > 10 ? ', …' : '') : listed(n)} of ${id}`, {
      details, hint: `${mine.length ? `Send only the values under ${or(mine)} of localized fields, for example { "set": { "title.${mine[0]}": "…" } }: a plain value is the default language's. Items of a list keep their number and order. ` : ''}For anything else ${ASK}` })
  }
  return new SepareError(403, 'field_not_writable', o.frozen ? `${listed(n)} of ${id} decide${fields.length > 1 ? '' : 's'} who may change the document, so ${lower(holder(ctx.access))} may not change ${fields.length > 1 ? 'them' : 'it'}`
    : `${holder(ctx.access)} may not change ${listed(n)} of ${id}`, { details, hint: `Leave these fields as they are (a replace must send them unchanged), or ${ASK}` })
}

/** The refusal of a change to a document as a whole for a caller limited to some fields. */
const wholeRefused = (ctx: Ctx, id: string, type: string, scope: BoundWriteScope, action: string): SepareError =>
  new SepareError(403, 'field_not_writable', `${holder(ctx.access)} may change only ${scope.fields ? 'some fields' : `texts in ${languageNames(ctx, scope.locales ?? [])}`}, so it cannot ${action} ${id}`, {
    details: { id, type, fields: [], action, writeScope: reportedWriteScopesOf([scope])[0] },
    hint: scope.fields?.length ? `Change ${scope.fields.join(', ')} of an existing document, or ${ASK}` : !scope.fields && scope.locales?.length ? `Change the texts in ${languageNames(ctx, scope.locales)} of an existing document, or ${ASK}` : `Ask a project admin to do it or to extend the limit`,
  })

// ---------------------------------------------------------------- the checks
const each = (v: Versions): Doc[] => [v.published, v.draft].filter((d): d is Doc => !!d)

/** Every stored version of the document must be inside every filter and, in a type with one document per language, in an allowed one (403 `document_out_of_scope`). */
export function assertInWriteScope(schema: SchemaIndex, ctx: Ctx, id: string, stored: (Doc | undefined)[], o: { when?: 'before' | 'after'; isNew?: boolean } = {}): void {
  for (const s of ctx.access.writeScopes) {
    for (const d of stored) if (d && !outsideWriteScopes(d._type) && !holds(ctx, s, schema.get(d._type), d)) throw outOfScope(ctx, schema, id, d, s, o.when ?? 'before', !!o.isNew)
  }
}

/**
 * May the caller change documents where this one is (every filter and list of languages allows its stored versions)?
 * `null` asks about every document: false as soon as a scope leaves some out. For plugins (ctx.can with an id), whose own records about a
 * document are no content write.
 */
export function documentsInScope(schema: SchemaIndex, ctx: Ctx, stored: readonly (Doc | undefined)[] | null): boolean {
  const scopes = ctx.access.writeScopes, limits = scopes.filter((s) => s.filter !== null || s.locales)
  if (writableFields(scopes)?.length === 0 || writableLocales(scopes)?.length === 0) return false // no change at all, so no document
  if (!limits.length || !stored) return !limits.length
  const docs = stored.filter((d): d is Doc => !!d)
  return docs.length > 0 && docs.every((d) => outsideWriteScopes(d._type) || limits.every((s) => holds(ctx, s, schema.get(d._type), d)))
}

/** A change to a document as a whole (lock, submission status, unpublish at a time …): refused for a caller limited to a part of it. */
export function assertWholeDocument(schema: SchemaIndex, ctx: Ctx, id: string, type: string, action: string): void {
  if (outsideWriteScopes(type)) return
  const s = ctx.access.writeScopes.find((x) => partOnly(x, schema.get(type)))
  if (s) throw s.unreadable ? outOfScope(ctx, schema, id, { _type: type }, s, 'before', false) : wholeRefused(ctx, id, type, s, action)
}

/**
 * The rule for one document, before the server's own changes: the stored versions are inside every filter, frozen fields
 * stay, and with a list of fields or languages only those differ. Whether the result matches the filter is asked after the
 * server's changes (assertInWriteScope, `when: 'after'`), because defaults and plugins can still change it.
 */
export function assertChangeInScope(svc: ContentService, ctx: Ctx, change: DocumentChange): void {
  const { id } = change
  // A file's id that becomes a document is a new document, and the other way round a deleted one.
  const before = documentsOf(change.before), after = documentsOf(change.after)
  const type = (each(before)[0] ?? each(after)[0])?._type
  if (!type) return
  const isNew = !before.published && !before.draft
  const gone = !after.published && !after.draft
  if (isNew && gone) return
  const nctx = svc.normalizeCtx(ctx.project), { schema } = nctx, def = schema.get(type)
  assertInWriteScope(schema, ctx, id, each(before))
  // What each version changes, against what: a new draft starts from the published version. `frozen`: what the fields a
  // filter reads are compared with; a discarded draft changes none of them on what stays.
  const pairs: { from: Obj; frozen?: Obj; to: Doc }[] = []
  if (after.published && after.published !== before.published) pairs.push({ from: before.published ?? {}, frozen: before.published ?? before.draft, to: after.published })
  if (after.draft && after.draft !== before.draft) { const from = before.draft ?? before.published; pairs.push({ from: from ?? {}, frozen: from, to: after.draft }) }
  if (before.draft && !after.draft && after.published) pairs.push({ from: before.draft, to: after.published })
  for (const s of ctx.access.writeScopes) {
    if (partOnly(s, def)) {
      if (isNew) throw s.unreadable ? outOfScope(ctx, schema, id, { _type: type }, s, 'before', false) : wholeRefused(ctx, id, type, s, 'create')
      if (gone || change.recreated || each(after).some((d) => d._type !== type)) throw wholeRefused(ctx, id, type, s, 'delete')
      if (before.published && !after.published) throw wholeRefused(ctx, id, type, s, 'unpublish')
    }
    const frozen = new Set(filterReads(s, type))
    const allowed = s.fields ? new Set(s.fields) : null
    for (const p of pairs) {
      // The type and the creation date are the server's, but a delete and a create in one write can change them.
      const was = p.frozen
      const moved = frozen.size && was ? [...['_type', '_createdAt'].filter((f) => frozen.has(f) && was[f] !== undefined && was[f] !== p.to[f]), ...changedFields(nctx, was, p.to, (f) => frozen.has(f))] : []
      if (moved.length) throw fieldsRefused(ctx, schema, id, type, s, moved, { publish: change.publish, frozen: true })
      const outside = allowed ? changedFields(nctx, p.from, p.to, (f) => !allowed.has(f)) : []
      if (outside.length) throw fieldsRefused(ctx, schema, id, type, s, outside, { publish: change.publish })
      const texts = s.locales && !isDocI18n(def) ? changesOutsideLocales(nctx, def, p.from, p.to, s.locales) : []
      if (texts.length) throw fieldsRefused(ctx, schema, id, type, s, texts.map((t) => t.field), { publish: change.publish, paths: texts.flatMap((t) => t.paths) })
    }
  }
}

/**
 * Documents written outside the write pipeline (Submissions, whatever commits on its own): the same question, asked by
 * ContentService.commit itself unless the caller says it asked. A path that forgets the check is refused what the
 * limit does not allow, it does not get around it.
 */
export function assertCommitInScope(svc: ContentService, ctx: Ctx, upserts: readonly Doc[], deletes: readonly string[]): void {
  if (!hasWriteScope(ctx.access)) return
  const raw = svc.store.load(ctx.ds), schema = svc.schemas.get(ctx.project.id)
  const next = new Map<string, Doc | undefined>([...upserts.map((d) => [d._id, d] as const), ...deletes.map((id) => [id, undefined] as const)])
  const after = (id: string) => (next.has(id) ? next.get(id) : raw.get(id))
  for (const id of new Set([...next.keys()].map(baseOf))) {
    const before = versionsOf(raw, id)
    const now = { published: after(id), draft: after(draftOf(id)) }
    assertChangeInScope(svc, ctx, { id, before, after: now })
    assertInWriteScope(schema, ctx, id, each(now), { when: 'after', isNew: !before.published && !before.draft })
  }
}

/** The stored versions of a document. */
export const versionsOf = (raw: { get(id: string): Doc | undefined }, id: string): Versions => {
  const b = baseOf(id)
  return { published: raw.get(b), draft: raw.get(draftOf(b)) }
}

/**
 * May the caller publish the document as it is stored now (its draft becomes the published version)? For what publishes
 * later or elsewhere: schedules, plans, releases. Throws the reason.
 */
export function assertPublishInScope(svc: ContentService, ctx: Ctx, id: string, version?: Doc): void {
  if (!hasWriteScope(ctx.access)) return
  const before = versionsOf(svc.store.load(ctx.ds), id)
  const next = version ?? before.draft ?? before.published
  if (!next) return
  // A release's version leaves the draft where it is; publishing a draft uses it up.
  assertChangeInScope(svc, ctx, { id: baseOf(id), before, after: { published: next, ...(version ? { draft: before.draft } : {}) }, publish: true })
  assertInWriteScope(svc.schemas.get(ctx.project.id), ctx, baseOf(id), [next], { when: 'after', isNew: !before.published && !before.draft })
}

/** May the caller change these fields (paths) of a stored document? Asked before work that costs something, such as a model call. */
export function assertFieldsInScope(svc: ContentService, ctx: Ctx, id: string, type: string, paths: readonly string[]): void {
  if (!hasWriteScope(ctx.access) || outsideWriteScopes(type)) return
  const schema = svc.schemas.get(ctx.project.id), def = schema.get(type)
  const stored = versionsOf(svc.store.load(ctx.ds), id)
  assertInWriteScope(schema, ctx, baseOf(id), each(stored))
  const top = (p: string) => /^\w+/.exec(p)?.[0] ?? p
  const fields = [...new Set(paths.map(top))]
  for (const s of ctx.access.writeScopes) {
    const reads = filterReads(s, type)
    const frozen = fields.filter((f) => reads.includes(f)), outside = s.fields ? fields.filter((f) => !s.fields!.includes(f)) : []
    if (frozen.length) throw fieldsRefused(ctx, schema, baseOf(id), type, s, frozen, { frozen: true })
    if (outside.length) throw fieldsRefused(ctx, schema, baseOf(id), type, s, outside, {})
    if (!s.locales || !def || isDocI18n(def)) continue
    const nctx = svc.normalizeCtx(ctx.project), doc = stored.draft ?? stored.published ?? {}
    // Surely outside: another language's text, or a path without any. What a whole object holds is compared when it is written.
    const texts = paths.filter((p) => {
      const at = localizedAt(def.fields, doc, p, nctx), f = def.fields.find((x) => x.name === top(p))
      if (!at) return !f || !holdsLocalized(f, schema)
      const lang = at.rest[0]?.kind === 'field' ? at.rest[0].name : null
      return lang !== null && !s.locales!.includes(lang)
    })
    if (texts.length) throw fieldsRefused(ctx, schema, baseOf(id), type, s, [...new Set(texts.map(top))], { paths: texts })
  }
}

/**
 * May the caller write the translation of `source` into `lang`? Asked before the translation is made. `paths`: the
 * texts it writes; `target`: the document that holds them when the type has one per language (null: it is created).
 */
export function assertTranslationInScope(svc: ContentService, ctx: Ctx, o: { source: Doc; lang: string; target?: string | null; paths: readonly string[] }): void {
  if (!hasWriteScope(ctx.access)) return
  const schema = svc.schemas.get(ctx.project.id), type = o.source._type, id = baseOf(o.source._id)
  if (!isDocI18n(schema.get(type))) return assertFieldsInScope(svc, ctx, id, type, o.paths.map((p) => `${p}.${o.lang}`))
  if (o.target) return assertFieldsInScope(svc, ctx, o.target, type, o.paths)
  assertWholeDocument(schema, ctx, id, type, 'translate')
  assertInWriteScope(schema, ctx, id, [{ ...o.source, _lang: o.lang }], { when: 'after', isNew: true })
}

// ---------------------------------------------------------------- versions in releases (they are stored outside the dataset)
/** One version of a release: what publishing the release does to the document. */
export interface PlannedVersion { documentId: string; type: string; action: 'upsert' | 'unpublish'; document: Obj | null }
const versionDoc = (v: PlannedVersion): Doc | undefined => (v.action === 'upsert' && v.document ? { ...v.document, _id: v.documentId, _type: v.type } as Doc : undefined)

/** May the caller publish the document (its draft goes live), or take it offline? For schedules and plans. */
export function assertActionInScope(svc: ContentService, ctx: Ctx, id: string, action: 'publish' | 'unpublish'): void {
  if (action === 'publish') return assertPublishInScope(svc, ctx, id)
  if (!hasWriteScope(ctx.access)) return
  const before = versionsOf(svc.store.load(ctx.ds), id)
  if (before.published) assertChangeInScope(svc, ctx, { id: baseOf(id), before, after: { draft: before.draft ?? before.published } })
}

/** Versions of a document in releases that go or come back with it: inside the filters, as when they are changed on their own. */
export function assertVersionsInFilters(schema: SchemaIndex, ctx: Ctx, versions: readonly PlannedVersion[]): void {
  for (const v of versions) assertInWriteScope(schema, ctx, v.documentId, [versionDoc(v)])
}

/** May the caller put this version live? For publishing, planning and dropping a version of a release. */
export function assertVersionInScope(svc: ContentService, ctx: Ctx, v: PlannedVersion): void {
  if (!hasWriteScope(ctx.access)) return
  if (v.action === 'unpublish') return assertActionInScope(svc, ctx, v.documentId, 'unpublish')
  assertPublishInScope(svc, ctx, v.documentId, versionDoc(v))
}

/**
 * May the caller change a version from `from` (the version there, or what it starts from) to `to`? The document itself
 * is inside the filters too, and so is the result.
 */
export function assertVersionChangeInScope(svc: ContentService, ctx: Ctx, o: { existing: PlannedVersion | null; from: Obj | undefined; to: PlannedVersion }): void {
  if (!hasWriteScope(ctx.access)) return
  const id = o.to.documentId
  const stored = versionsOf(svc.store.load(ctx.ds), id), schema = svc.schemas.get(ctx.project.id)
  const was = o.existing ? versionDoc(o.existing) : undefined
  assertInWriteScope(schema, ctx, id, [stored.published, stored.draft, was])
  // A version that takes the document offline is that decision, whoever changes it to or from anything else.
  if (o.to.action === 'unpublish' || o.existing?.action === 'unpublish') assertActionInScope(svc, ctx, id, 'unpublish')
  if (o.to.action === 'unpublish') return
  const from = was ?? (o.from ? { ...o.from, _id: id, _type: o.to.type } as Doc : stored.draft ?? stored.published)
  const to = versionDoc(o.to)!
  assertChangeInScope(svc, ctx, { id, before: { draft: from }, after: { draft: to } })
  assertInWriteScope(schema, ctx, id, [to], { when: 'after', isNew: !from })
}

// ---------------------------------------------------------------- what an editor is told before writing
/**
 * The values a new document of `type` needs to be inside every scope; null when the limits leave no room for the type.
 * `lang`: the language it would have otherwise (a copy keeps its own when it may).
 */
export function startValues(scopes: readonly BoundWriteScope[], type: Pick<TypeDef, 'name' | 'i18n'>, lang?: unknown): Obj | null {
  const out: Obj = {}
  for (const s of scopes) {
    const start = s.unreadable ? null : filterStart(s, type.name)
    if (!start) return null
    Object.assign(out, start)
  }
  const locales = isDocI18n(type) ? writableLocales(scopes) : null
  if (!locales) return out
  const start = out._lang ?? (typeof lang === 'string' && locales.includes(lang) ? lang : locales[0])
  return typeof start === 'string' && locales.includes(start) ? { ...out, _lang: start } : null
}

/**
 * The document types the caller can create documents of, each with the values a new one starts with; null without a
 * write scope. Nothing with a field list (a new document holds every field), no type that keeps its languages in one
 * document with a list of languages, and no type that lacks a field the start values need.
 */
export function creatableTypes(schema: SchemaIndex, access: Pick<Access, 'writeScopes'>, writes: (type: string) => boolean): Record<string, Obj> | null {
  if (!access.writeScopes.length) return null
  const out: Record<string, Obj> = {}
  for (const t of schema.documentTypes()) {
    if (!writes(t.name) || access.writeScopes.some((s) => partOnly(s, t))) continue
    const start = startValues(access.writeScopes, t)
    if (start && Object.keys(start).every((k) => (k === '_sites' ? isSiteScoped(t) : k === '_lang' ? isDocI18n(t) : k.startsWith('_') || t.fields.some((f) => f.name === k)))) out[t.name] = start
  }
  return out
}

/**
 * The scope of an access as GET /v1/projects/:pid and MCP get_project_context return it. With a write scope, `create`
 * names the types it can create documents of, with their start values.
 */
export function reportedScope(svc: ContentService, project: Project, access: Access) {
  const create = creatableTypes(svc.schemas.get(project.id), access, (t) => scopeWrites(access, t))
  return { ...accessScope(access, (id) => svc.personName?.({ project, access } as Ctx, id)), ...(create ? { create } : {}) }
}

/** What a caller with a write scope may do with one document, for editors and agents: the server decides, they show it. */
export interface DocumentWriteInfo {
  canEdit: boolean
  /** The caller may publish, and publishing now would publish nothing outside the limits. */
  canPublish: boolean
  /** The top-level fields that stay as they are (`_sites` and `_lang` included, where the type has them). */
  readOnlyFields: string[]
  /** Those of them the limit itself reads: whoever changed them would move the document over the limit. */
  frozenFields: string[]
  /** The limit names fields, or languages of a document that holds several: the document as a whole (unpublish, delete, duplicate, sharing) is not the caller's to change. */
  fieldsOnly: boolean
  /** The languages whose texts the caller may change in this document, whose other texts and lists stay as they are; absent: every language, or a document of its own language. */
  locales?: string[]
  /** Fields with changes of others that keep the caller from publishing. */
  publishBlockedBy?: { fields: string[]; hiddenFields?: number; /** In which languages, when that is what keeps them out. */ paths?: string[] }
  /** The limits in words. */
  limit: string
}

/** Absent without a write scope. The caller reads both versions (checked before). */
export function documentWriteInfo(svc: ContentService, ctx: Ctx, id: string, v: Versions): DocumentWriteInfo | undefined {
  const type = (v.draft ?? v.published)?._type
  if (!hasWriteScope(ctx.access) || !type || outsideWriteScopes(type)) return undefined
  const attempt = (f: () => void): SepareError | null => { try { f(); return null } catch (e) { if (e instanceof SepareError) return e; throw e } }
  const scopes = ctx.access.writeScopes
  const schema = svc.schemas.get(ctx.project.id), def = schema.get(type)
  const allowed = writableFields(scopes), locales = isDocI18n(def) ? null : writableLocales(scopes)
  const languages = new Set(locales && def?.fields.filter((f) => holdsLocalized(f, schema)).map((f) => f.name))
  const canEdit = !attempt(() => assertInWriteScope(schema, ctx, id, each(v))) && allowed?.length !== 0 && !(locales && (!locales.length || !languages.size))
  const frozen = new Set(scopes.flatMap((s) => filterReads(s, type)))
  const names = [...(def?.fields ?? []).map((f) => f.name), ...(def && isSiteScoped(def) ? ['_sites'] : []), ...(def && isDocI18n(def) ? ['_lang'] : [])]
  const readOnlyFields = names.filter((f) => !canEdit || frozen.has(f) || (allowed && !allowed.includes(f)) || (locales && !languages.has(f)))
  const refused = canEdit ? attempt(() => assertPublishInScope(svc, ctx, id)) : null
  const d = refused?.code === 'publish_out_of_scope' ? refused.details as NonNullable<DocumentWriteInfo['publishBlockedBy']> : null
  return { canEdit: canEdit && can(ctx.access, 'content:write', ctx.ds.name, type), canPublish: canEdit && !refused && can(ctx.access, 'content:publish', ctx.ds.name, type), readOnlyFields,
    frozenFields: names.filter((f) => frozen.has(f)), fieldsOnly: scopes.some((s) => partOnly(s, def)), ...(locales ? { locales } : {}), ...(d ? { publishBlockedBy: { fields: d.fields, ...(d.hiddenFields ? { hiddenFields: d.hiddenFields } : {}), ...(d.paths ? { paths: d.paths } : {}) } } : {}),
    limit: describeWriteScopes(svc, ctx, scopes, { you: personOf(ctx.access) }) }
}

/**
 * The limits in words, for a sentence that starts with "You can change": `documents where Office is North, only the
 * fields Title and Body`. A filter that is more than plain conditions is shown as it is written.
 */
export function describeWriteScopes(svc: ContentService, ctx: Ctx, scopes: readonly BoundWriteScope[], o: { you?: string | null; /** Ids instead of titles and names, which are content (for a prompt). */ ids?: boolean } = {}): string {
  const schema = svc.schemas.get(ctx.project.id)
  const types = schema.documentTypes()
  const locale = ctx.project.settings.i18n?.defaultLanguage
  const sites = new Map((ctx.project.settings.sites ?? []).map((x) => [x.id, x.name || x.id]))
  const field = (name: string): string => SYSTEM_TITLES[name] ?? ((f) => (f ? fieldTitle(f) : name))(types.flatMap((t) => t.fields).find((f) => f.name === name))
  const raw = svc.store.load(ctx.ds)
  const word = (p: FieldPath, v: FilterValue, identity: string | null): string => {
    if ('identity' in v) return identity && identity === o.you ? 'you' : identity ? o.ids ? identity : svc.personName?.(ctx, identity) ?? 'the person' : 'the person'
    if (typeof v.value === 'boolean') return v.value ? 'yes' : 'no'
    const x = String(v.value ?? 'empty')
    if (o.ids) return p[0] === '_type' ? x : JSON.stringify(x)
    if (p[0] === '_type') return schema.get(x)?.title ?? x
    if (p[0] === '_sites') return sites.get(x) ?? x
    if (p.at(-1) === '_ref') { const d = raw.get(x) ?? raw.get(draftOf(x)); return d && svc.canRead(ctx, d) ? documentTitle(schema.get(d._type), d, locale) || x : x }
    if (p.at(-1) === 'id') return svc.admin.userById(x) ? svc.personName?.(ctx, x) ?? x : x
    return x
  }
  const filterText = (s: BoundWriteScope): string => {
    const alts = filterParts(s.filter!)
    if (!alts.length || alts.some((a) => a.some((p) => p.is === 'other'))) return s.filter!
    return or(alts.map((parts) => and(parts.flatMap((p) => {
      if (p.is === 'other') return []
      const name = field(String(p.path[0]))
      if (p.is === 'count') return p.n === 1 && parts.some((q) => q !== p && q.is !== 'other' && q.path[0] === p.path[0]) ? [] : [`${name} has ${p.n} ${p.n === 1 ? 'entry' : 'entries'}`]
      const only = parts.some((q) => q.is === 'count' && q.n === 1 && q.path[0] === p.path[0]) ? 'only ' : ''
      if (p.is === 'equal') return [`${name} is ${only}${word(p.path, p.to, s.identity)}`]
      if (p.is === 'notEqual') return [`${name} is not ${word(p.path, p.to, s.identity)}`]
      if (p.is === 'includes') return [`${name} includes ${word(p.path, p.to, s.identity)}`]
      if (p.is === 'oneOf') return [`${name} is ${or(p.values.map((v) => word(p.path, v, s.identity)))}`]
      return [`${name} is ${p.is === 'filled' ? 'filled in' : 'empty'}`]
    }))))
  }
  if (scopes.some((s) => s.unreadable)) return 'nothing: the limit cannot be read'
  const filters = [...new Set(scopes.filter((s) => s.filter !== null).map(filterText))]
  const allowed = writableFields(scopes)
  const fields = allowed && (allowed.length ? `only the field${allowed.length > 1 ? 's' : ''} ${and(allowed.map(field))}` : 'no field')
  const locales = writableLocales(scopes)
  const languages = locales && (locales.length ? `only ${filters.length || fields ? 'in' : 'content in'} ${languageNames(ctx, locales)}` : 'no language')
  return [filters.length ? `documents where ${filters.join(', and ')}` : '', fields ?? '', languages ?? ''].filter(Boolean).join(', ')
}
const SYSTEM_TITLES: Record<string, string> = { _type: 'the type', _sites: 'Website', _lang: 'Language', _id: 'the document ID', _translationOf: 'the source document', _template: 'Template', _visibility: 'Visibility', _createdAt: 'the creation date' }

/** What the system prompt of an AI agent (or the assistant of a limited person) says about its limit; null without one. */
export const writeLimitPrompt = (svc: ContentService, ctx: Ctx): string | null => (!hasWriteScope(ctx.access) ? null
  : `What you may change (set by the admins; you still read everything your role reads): ${describeWriteScopes(svc, ctx, ctx.access.writeScopes, { you: personOf(ctx.access), ids: true })}. Any other change is refused, so do not try it: leave it as it is and say what somebody else should change.`)

// ---------------------------------------------------------------- for the people who set a limit
/** `writeLimit`, the limit of a role or a token in words, next to it in a list; `identity()` is "the person". */
export const writeLimitOf = (svc: ContentService, ctx: Ctx, scope: WriteScope | null | undefined): { writeLimit?: string } =>
  (scope ? { writeLimit: describeWriteScopes(svc, ctx, bindWriteScope(scope, null)) } : {})

/** Advice on a limit in one project: what its filter may not mean, fields no document type has and languages the project does not have. Never a refusal. */
export function writeScopeWarnings(schema: SchemaIndex, project: Pick<Project, 'settings'>, scope: WriteScope | null): string[] {
  if (!scope) return []
  const known = new Set(schema.documentTypes().flatMap((t) => t.fields.map((f) => f.name)))
  const unknown = [...new Set([...filterReads(scope).filter((f) => !f.startsWith('_')), ...(scope.fields ?? [])])].filter((f) => !known.has(f))
  const { locales } = getLocaleConfig(project.settings), missing = (scope.locales ?? []).filter((l) => !locales.includes(l))
  return [...writeScopeNotes(scope), ...(unknown.length ? [`No document type has the field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}`] : []),
    ...(missing.length ? [`The project does not have the language${missing.length > 1 ? 's' : ''} ${missing.join(', ')} (it has ${locales.join(', ')})`] : [])]
}

export interface WriteScopeCheck {
  writeScope: WriteScope | null
  /** The limit in words; `identity()` is "the person". */
  limit: string
  warnings: string[]
  /** Documents of the dataset the holder could change, of those the types allow; `identity()` is the caller. */
  matches: { dataset: string; total: number; of: number; byType: { type: string; title: string; matches: number; of: number }[]; examples: { id: string; type: string; title: string }[] }
  /** The types a new document can be created of, with its start values. null: no limit. */
  create: Record<string, Obj> | null
}

/** What a limit would allow in a dataset, before it is saved. `types`: the types the role or token may write (null = every type). */
export function checkWriteScope(svc: ContentService, ctx: Ctx, scope: WriteScope | null, types: string[] | null): WriteScopeCheck {
  const schema = svc.schemas.get(ctx.project.id)
  const you = personOf(ctx.access) ?? ctx.access.author
  const bound: BoundWriteScope[] = scope ? [{ ...scope, identity: you }] : []
  const raw = svc.store.load(ctx.ds)
  const locale = ctx.project.settings.i18n?.defaultLanguage
  const byType: WriteScopeCheck['matches']['byType'] = []
  const examples: WriteScopeCheck['matches']['examples'] = []
  const view = svc.view(ctx.ds, 'raw')
  for (const t of schema.documentTypes()) {
    if (types && !types.includes(t.name)) continue
    const texts = !scope?.locales || isDocI18n(t) || t.fields.some((f) => holdsLocalized(f, schema)) // without a text per language there is nothing to change
    let matches = 0, of = 0
    for (const d of view.byType(t.name)) {
      const base = baseOf(d._id)
      if (d._id !== base && raw.has(base)) continue // counted with its published version
      if (!svc.canRead(ctx, d)) continue
      of++
      const versions = each(versionsOf(raw, base))
      if (!texts || !bound.every((s) => versions.every((v) => holds(ctx, s, t, v)))) continue
      matches++
      if (examples.length < 5) examples.push({ id: base, type: t.name, title: documentTitle(t, versions.at(-1)!, locale) })
    }
    if (of) byType.push({ type: t.name, title: t.title ?? t.name, matches, of })
  }
  const sum = (k: 'matches' | 'of') => byType.reduce((n, x) => n + x[k], 0)
  return { writeScope: scope, limit: writeLimitOf(svc, ctx, scope).writeLimit ?? '', warnings: writeScopeWarnings(schema, ctx.project, scope),
    matches: { dataset: ctx.ds.name, total: sum('matches'), of: sum('of'), byType, examples },
    create: creatableTypes(schema, { writeScopes: bound }, (n) => !types || types.includes(n)) }
}

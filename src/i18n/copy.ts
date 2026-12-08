// WS-K 0.5 (TES-247): agent and API paths for two Studio actions.
//   copyLocaleValues():  field-level i18n "Copy from <locale>" for localized top-level fields (draft edit)
//   setSyncLinks():      unlink / relink fields of a translation from translation sync (`_syncUnlinked`)
// Both write through ContentService.actions (edit), so permissions, validation, history and the review queue apply.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { syncedFields } from './sync.ts'
import { isObj, type Obj } from '../lib/json.ts'

const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).filter((k) => k !== '_type').length) ||
  (isObj(v) && v._type === 'slug' && !v.current)

function current(app: App, ctx: Ctx, id: string) {
  const base = id.replace(/^drafts\./, '')
  const raw = app.content.store.load(ctx.ds)
  const doc = raw.get(`drafts.${base}`) ?? raw.get(base)
  if (!doc || !app.content.canRead(ctx, doc)) throw documentNotFound(base)
  return { base, doc }
}

export function copyLocaleValues(app: App, ctx: Ctx, a: { id: string; from: string; to: string; fields?: string[]; overwrite?: boolean; dryRun?: boolean }) {
  const langs = (ctx.project.settings.i18n?.languages ?? ctx.project.settings.i18n.languages).map((l) => l.id)
  for (const l of [a.from, a.to]) if (!langs.includes(l)) throw new SepareError(422, 'unknown_locale', `Unknown locale "${l}"`, { hint: `Languages: ${langs.join(', ')}` })
  if (a.from === a.to) throw new SepareError(400, 'bad_request', 'from and to must be different languages')
  const { base, doc } = current(app, ctx, a.id)
  const schema = app.schemas.get(ctx.project.id)
  const type = schema.get(doc._type)
  // Localized top-level fields, and (0.44, TES-421) the per-language texts of top-level objects such as `seo`
  // (`seo.metaTitle`). Listing the object (`seo`) copies all of its texts.
  const nested = (f: { type: string; fields?: { name: string; type: string; localized?: boolean }[] }) => (f.fields ?? (schema.get(f.type)?.type === 'object' ? schema.get(f.type)!.fields : []))
  const localized = type?.i18n === 'document' ? [] : (type?.fields ?? []).flatMap((f) => f.localized ? [{ name: f.name, path: [f.name], type: f.type }]
    : nested(f).filter((x) => x.localized).map((x) => ({ name: `${f.name}.${x.name}`, path: [f.name, x.name], type: x.type })))
  if (!localized.length) throw new SepareError(422, 'not_localized', `"${doc._type}" has no localized fields`, { hint: 'Document-level types (i18n: "document") translate whole documents: use the translate action (run_document_actions, separe.action.document.translate)' })
  const listed = (name: string) => !!a.fields?.some((n) => n === name || name.startsWith(`${n}.`))
  const unknown = (a.fields ?? []).filter((n) => !localized.some((f) => f.name === n || f.name.startsWith(`${n}.`)))
  if (unknown.length) throw new SepareError(422, 'unknown_field', `Not localized fields of ${doc._type}: ${unknown.join(', ')}`, { hint: `Localized fields: ${localized.map((f) => f.name).join(', ')}` })
  const def = ctx.project.settings.i18n.defaultLanguage
  const set: Obj = {}
  const copied: string[] = []
  const skipped: { field: string; reason: string }[] = []
  for (const f of localized) {
    if (a.fields ? !listed(f.name) : f.type === 'slug') { if (!a.fields) skipped.push({ field: f.name, reason: 'slug (list it in fields to copy it)' }); continue }
    const v = f.path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), doc)
    // A value stored before the field was localized (one value) is the default language's.
    const map: Obj = isObj(v) && !('_type' in v) ? v : v === undefined || v === null ? {} : { [def]: v }
    const src = map[a.from]
    if (empty(src)) { skipped.push({ field: f.name, reason: `empty in ${a.from}` }); continue }
    if (!a.overwrite && !empty(map[a.to])) { skipped.push({ field: f.name, reason: `already set in ${a.to} (overwrite: true replaces it)` }); continue }
    if (map === v) set[`${f.name}.${a.to}`] = structuredClone(src)
    else set[f.name] = { ...structuredClone(map), [a.to]: structuredClone(src) }
    copied.push(f.name)
  }
  if (!copied.length) return { id: base, from: a.from, to: a.to, copied, skipped, dryRun: !!a.dryRun }
  const r = app.content.actions(ctx, [{ actionType: 'edit', id: base, patch: { set } }], { dryRun: !!a.dryRun })
  return { id: base, from: a.from, to: a.to, copied, skipped, dryRun: r.dryRun, transactionId: r.transactionId }
}

export function setSyncLinks(app: App, ctx: Ctx, a: { id: string; unlink?: string[]; link?: string[]; dryRun?: boolean }) {
  const { base, doc } = current(app, ctx, a.id)
  const schema = app.schemas.get(ctx.project.id)
  const fields = syncedFields(schema.get(doc._type), schema)
  if (!fields.length) throw new SepareError(422, 'not_synced', `"${doc._type}" does not use translation sync`, { hint: 'Set "translationSync": true on a type with "i18n": "document"; fields with options.translate "copy" then follow the source' })
  if (typeof doc._translationOf !== 'string') throw new SepareError(422, 'not_a_translation', `"${base}" is the source document; only translations follow it`, { hint: 'Pass the id of a translation (its _translationOf is this id)' })
  const bad = [...(a.unlink ?? []), ...(a.link ?? [])].filter((f) => !fields.includes(f))
  if (bad.length) throw new SepareError(422, 'unknown_field', `Not synced fields: ${bad.join(', ')}`, { hint: `Synced fields of ${doc._type}: ${fields.join(', ')}` })
  const now = new Set(Array.isArray(doc._syncUnlinked) ? doc._syncUnlinked as string[] : [])
  for (const f of a.unlink ?? []) now.add(f)
  for (const f of a.link ?? []) now.delete(f)
  const list = fields.filter((f) => now.has(f))
  const r = app.content.actions(ctx, [{ actionType: 'edit', id: base, patch: list.length ? { set: { _syncUnlinked: list } } : { unset: ['_syncUnlinked'] } }], { dryRun: !!a.dryRun })
  return { id: base, unlinked: list, linked: fields.filter((f) => !now.has(f)), dryRun: r.dryRun, transactionId: r.transactionId }
}

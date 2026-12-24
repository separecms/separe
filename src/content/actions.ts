// Content service, actions: the document lifecycle (create, edit, publish, unpublish, discard, delete, restore,
// translate, duplicate, setVisibility) planned as mutations of one transaction for the write pipeline (./write.ts).
import { randomUUID } from 'node:crypto'
import type { Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { applyDefaults } from './normalize.ts'
import { SepareError, forbidden, notFound, documentNotFound } from '../lib/errors.ts'
import { isObj, stableStringify, type Obj } from '../lib/json.ts'
import { translatedParent } from '../tree/i18n.ts' // TES-412
import { can, canCreateOnly, isWriteOnly, assertCan } from '../auth/permissions.ts'
import { privacyOf, hasDocumentVisibility, ownVisibility, inheritedVisibility } from './visibility.ts' // TES-455; TES-477
import { isPerSite, perSiteId, siteOfPerSiteId } from '../schema/i18n.ts' // WS-C
import { siteIds, translationAttributes, assertTranslatable } from './i18n.ts'
import { groupRootOf } from '../query/i18n.ts'
import { duplicateAttributes, uniquifySlugs } from './duplicate.ts' // TES-017
import { isTemplate, templatesAllowed, noTemplates, templatePages, resolvePlaceholders, withoutTemplateKeys, MAX_TEMPLATE_DESCRIPTION } from './templates.ts' // TES-482 (N1)
import { parentOf } from '../taxonomy/hierarchy.ts'
import { personOf } from '../auth/permissions.ts'
import type { TypeDef } from '../schema/types.ts'
import { DOC_ID } from '../lib/names.ts'
import { invalidVisibility, writeOnlyId } from './write.ts'
import type { ContentService } from './service.ts'
import { mayDeleteOwnDraft } from './own-draft.ts' // TES-956
import { startValues } from './write-scope.ts' // TES-583
import { stampOf, isPerson, REVIEW_HINT, type AiStamp } from '../ai/provenance.ts' // TES-560
import { correctionsField, correctionsNotEnabled, newCorrection } from '../schema/corrections.ts' // TES-567
import { REVISION_HINT, baseOf, draftOf, type Action, type CopyMutation, type Ctx, type Mutation, type WriteWarning } from './types.ts'

/** What a list of actions asks of the write pipeline. */
export interface ActionPlan {
  mutations: (Mutation | CopyMutation)[]
  /** Documents that must be valid even as drafts. */
  strictIds: Set<string>
  publishIds: Set<string>
  /** 0.29: publishes that keep the updated date. */
  minorIds: Set<string>
  /** TES-482 (N3): documents whose content is copied from a template: the people their text mentions are not notified. */
  copiedIds: Set<string>
  /** Revision kind per document id. */
  kinds: Map<string, string>
  /** TES-412: e.g. a translated page placed at the top level. */
  notes: WriteWarning[]
  /** TES-477: documents named by a visibility action. */
  visibilityIds: Set<string>
  /** A delete action asked to skip the reference checks. */
  force: boolean
  /** Drafts written by edit actions (an edit that changes nothing writes nothing). */
  editIds: Set<string>
  /** TES-528: documents an edit with an empty patch named (left as they are). */
  unchanged: Map<string, Obj>
  /** TES-560: the AI stamp of content a version takes from elsewhere (a revision, the document a copy is made of). */
  aiBase: Map<string, AiStamp | undefined>
  /** TES-560: versions whose write by a person is not a review of AI content (copies made from a template). */
  notReviewIds: Set<string>
  /** 2026-12-02: per publish, the top-level fields where the published version changes (what the draft holds). */
  published: PublishedChange[]
  /** TES-709: the document whose content a new version copies (a revision, a translation's source, a duplicate's source, a template page). */
  contentFrom: Map<string, Obj>
}

/** 2026-12-02: what a publish changes on the website: the fields the draft holds that differ from the published version. */
export interface PublishedChange { id: string; created: boolean; fields: string[] }
const SYSTEM_FIELDS = new Set(['_id', '_rev', '_createdAt', '_updatedAt'])
function changedFields(before: Obj | undefined, after: Obj): string[] {
  if (!before) return []
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].filter((k) => !SYSTEM_FIELDS.has(k) && stableStringify(before[k]) !== stableStringify(after[k])).sort()
}

interface Planner extends ActionPlan {
  svc: ContentService
  ctx: Ctx
  raw: Map<string, Doc>
  schema: SchemaIndex
  /** Ids created or removed earlier in the same request, so actions can be chained (create then publish). */
  pending: Map<string, Obj | null>
  exists: (id: string) => boolean
  current: (id: string) => Obj | undefined
  need: (perm: Parameters<typeof can>[1]) => void
}

type ActionOf<T extends Action['actionType']> = Extract<Action, { actionType: T }>

export function planActions(svc: ContentService, ctx: Ctx, actions: Action[]): ActionPlan {
  if (!Array.isArray(actions) || actions.length === 0) throw new SepareError(400, 'bad_request', 'actions must be a non-empty array')
  const raw = svc.store.load(ctx.ds)
  const pending = new Map<string, Obj | null>()
  // Documents outside the principal's read scope behave as if they did not exist (no type or content leaks).
  const visible = (id: string) => { const d = raw.get(id); return d && svc.canRead(ctx, d) ? d : undefined }
  const p: Planner = {
    svc, ctx, raw, schema: svc.schemas.get(ctx.project.id), pending,
    mutations: [], strictIds: new Set(), publishIds: new Set(), minorIds: new Set(), copiedIds: new Set(), kinds: new Map(), notes: [], visibilityIds: new Set(), force: false, editIds: new Set(), unchanged: new Map(), aiBase: new Map(), notReviewIds: new Set(), published: [], contentFrom: new Map(),
    exists: (id) => (pending.has(id) ? pending.get(id) !== null : !!visible(id)),
    current: (id) => (pending.has(id) ? pending.get(id) ?? undefined : visible(id)),
    need: (perm) => { assertCan(ctx.access, perm, ctx.ds.name) },
  }
  for (const a of actions) {
    const id = 'id' in a && a.id ? baseOf(String(a.id)) : undefined
    switch (a.actionType) {
      case 'create': create(p, a, id); break
      case 'edit': edit(p, a, id); break
      case 'publish': publish(p, a, id); break
      case 'unpublish': unpublish(p, a, id); break
      case 'discard': discard(p, a, id); break
      case 'delete': remove(p, a, id); break
      case 'restore': restore(p, a, id); break
      case 'translate': translate(p, a, id); break
      case 'duplicate': duplicate(p, a, id); break
      case 'setVisibility': setVisibility(p, a, id); break
      case 'useTemplate': useTemplate(p, a); break // TES-482 (N1)
      case 'saveAsTemplate': saveAsTemplate(p, a, id); break
      case 'review': review(p, id, a.draftOnly); break // TES-560
      case 'addCorrection': addCorrection(p, a, id); break // TES-567
      default:
        throw new SepareError(400, 'bad_request', `Unknown actionType "${(a as { actionType: string }).actionType}"`,
          { hint: 'actionType: create | edit | publish | unpublish | discard | delete | restore | translate | duplicate | setVisibility | useTemplate | saveAsTemplate | review | addCorrection' })
    }
  }
  return p
}

/** A new draft (singletons and per-site singletons get their fixed ids). */
function create(p: Planner, a: ActionOf<'create'>, id: string | undefined) {
  const { svc, ctx, schema, mutations, strictIds, pending, exists } = p
  // WS-I: write-only tokens may create their allow-listed private types (server-generated ids only).
  if (!can(ctx.access, 'content:write', ctx.ds.name) && !canCreateOnly(ctx.access, a.type, ctx.ds.name)) throw forbidden('content:write')
  if (isWriteOnly(ctx.access) && id) throw writeOnlyId()
  const type = schema.get(a.type)
  if (!type || type.type !== 'document' || ASSET_TYPES.has(a.type)) {
    throw new SepareError(422, 'unknown_type', `"${a.type}" is not a document type`, { hint: `Document types: ${schema.documentTypes().map((t) => t.name).join(', ')}` })
  }
  if (type.singleton === true && id && id !== a.type) {
    throw new SepareError(422, 'singleton_id', `Singleton ${a.type} must have id "${a.type}"`, { hint: 'Omit id for singletons' })
  }
  let newId = type.singleton === true ? a.type : id ?? randomUUID()
  if (isPerSite(type)) { // WS-C: one document per site, id "<type>--<site>"
    const sites = siteIds(ctx.project.settings)
    const site = a.site ?? (id ? siteOfPerSiteId(a.type, id) : undefined)
    if (!site || !sites.includes(site) || (id && id !== perSiteId(a.type, site))) {
      throw new SepareError(422, 'singleton_id', `Per-site singleton ${a.type} needs a site (one of: ${sites.join(', ') || 'none configured'})`,
        { hint: `Pass "site": "${sites[0] ?? '<site id>'}" (id becomes "${perSiteId(a.type, sites[0] ?? '<site>')}")${sites.length ? '' : '; add sites under Settings › Websites first'}` })
    }
    newId = perSiteId(a.type, site)
  }
  if (exists(newId) || exists(draftOf(newId))) {
    if (a.ifExists === 'ignore') return
    throw new SepareError(409, 'document_exists', `Document ${newId} already exists`, { hint: type.singleton ? 'Singletons exist once; use edit instead' : 'Use edit, or omit id' })
  }
  const doc: Obj = { ...(a.attributes ?? {}), _id: draftOf(newId), _type: a.type }
  applyDefaults(doc, svc.normalizeCtx(ctx.project), { initialValues: true })
  mutations.push({ create: doc })
  strictIds.add(draftOf(newId))
  pending.set(draftOf(newId), doc)
}

/** Patch the draft; it is created from the published version when there is none. */
/**
 * TES-528 (TES-519): a patch without an operation that changes something (`{}`, `{ set: {} }`, `{ unset: [] }`, only
 * `ifRevisionID` or `ifMatch`). An edit with it writes nothing: no draft, revision, `_rev` or `_updatedAt` change, webhook or activity.
 */
export function emptyPatch(patch: unknown): boolean {
  if (!isObj(patch)) return true
  return Object.entries(patch).every(([k, v]) => k === 'id' || k === 'query' || k === 'params' || k === 'ifRevisionID' || k === 'ifMatch' || v === undefined || v === null
    || (Array.isArray(v) ? v.length === 0 : isObj(v) && Object.keys(v).length === 0))
}

function edit(p: Planner, a: ActionOf<'edit'>, id: string | undefined) {
  const { mutations, strictIds, pending, exists, current, need } = p
  need('content:write')
  if (!id) throw new SepareError(400, 'bad_request', 'edit needs id')
  if (emptyPatch(a.patch)) {
    const doc = current(draftOf(id)) ?? current(id)
    if (!doc) throw documentNotFound(id)
    p.unchanged.set(String(doc._id), doc)
    return
  }
  const did = draftOf(id)
  if (!exists(did)) {
    const pub = current(id)
    if (!pub) throw documentNotFound(id)
    mutations.push({ copy: { from: id, to: did, ifMissing: true } })
    pending.set(did, { ...pub, _id: did })
  }
  // TES-450: an edit changes this one draft. A `query` left in the patch won over the id, so the action
  // patched every document the query matched, published versions included, without a publish.
  const { id: _id, query: _query, params: _params, ...ops } = (isObj(a.patch) ? a.patch : {}) as Obj
  mutations.push({ patch: { ...ops, id: did } })
  strictIds.add(did)
  p.editIds.add(did)
}

/**
 * TES-567: a note for readers at the top of the corrections log (newest first), in the draft. The draft is created from
 * the published version when there is none, like an edit; a publish action after it in the same request publishes the
 * note with the document. Types without `options.corrections` answer 422 corrections_not_enabled.
 */
function addCorrection(p: Planner, a: ActionOf<'addCorrection'>, id: string | undefined) {
  p.need('content:write')
  if (!id) throw new SepareError(400, 'bad_request', 'addCorrection needs id')
  const doc = p.current(draftOf(id)) ?? p.current(id)
  if (!doc) throw documentNotFound(id)
  const field = correctionsField(p.schema.get(String(doc._type)))
  if (!field) throw correctionsNotEnabled(String(doc._type))
  // Inserted, never set: two notes in one request (or a note on a draft another write changed) both stay.
  edit(p, { actionType: 'edit', id, patch: { setIfMissing: { [field]: [] }, insert: { before: `${field}[0]`, items: [newCorrection(a)] } } }, id)
}

/** The draft becomes the published version. */
function publish(p: Planner, a: ActionOf<'publish'>, id: string | undefined) {
  const { mutations, strictIds, publishIds, minorIds, kinds, pending, exists, current, need } = p
  need('content:publish')
  if (!id) throw new SepareError(400, 'bad_request', 'publish needs id')
  const did = draftOf(id)
  const draft = current(did)
  if (!draft) {
    if (exists(id)) return // already published, nothing to do
    throw new SepareError(404, 'not_found', `Draft drafts.${id} not found`, { hint: 'No draft and no published document has this id. Find the id with a query or a search; a document you may not read does not exist for you' })
  }
  if (a.ifDraftRevisionId && draft._rev !== a.ifDraftRevisionId) {
    throw new SepareError(409, 'revision_mismatch', `Draft changed since revision ${a.ifDraftRevisionId}`, { details: { current: draft._rev }, hint: REVISION_HINT })
  }
  if (a.ifPublishedRevisionId && current(id)?._rev !== a.ifPublishedRevisionId) {
    throw new SepareError(409, 'revision_mismatch', `Published document changed since revision ${a.ifPublishedRevisionId}`, { details: { current: current(id)?._rev ?? null }, hint: REVISION_HINT })
  }
  const published: Obj = { ...draft, _id: id }
  const before = current(id)
  p.published.push({ id, created: !before, fields: changedFields(before, published) })
  mutations.push({ copy: { from: did, to: id } }, { delete: { id: did } })
  strictIds.add(id); publishIds.add(id)
  if (a.minorChange === true) minorIds.add(id)
  kinds.set(id, 'publish'); kinds.set(did, 'publish')
  pending.set(id, published); pending.set(did, null)
}

/** The published version goes offline; its content stays as a draft. */
function unpublish(p: Planner, a: ActionOf<'unpublish'>, id: string | undefined) {
  const { mutations, kinds, pending, exists, current, need } = p
  need('content:publish')
  if (!id) throw new SepareError(400, 'bad_request', 'unpublish needs id')
  const pub = current(id)
  if (!pub) throw notFound(`Published document ${id}`)
  if (!exists(draftOf(id))) { mutations.push({ copy: { from: id, to: draftOf(id), ifMissing: true } }); kinds.set(draftOf(id), 'unpublish') }
  mutations.push({ delete: { id } })
  kinds.set(id, 'unpublish')
  pending.set(id, null)
}

/** Drop the draft. */
function discard(p: Planner, a: ActionOf<'discard'>, id: string | undefined) {
  const { mutations, kinds, pending, exists, need } = p
  need('content:write')
  if (!id) throw new SepareError(400, 'bad_request', 'discard needs id')
  if (!exists(draftOf(id))) throw new SepareError(404, 'not_found', `Draft drafts.${id} not found`, { hint: exists(id) ? 'The document has no draft: it has no unpublished changes to discard' : 'No draft and no published document has this id. Find the id with a query or a search' })
  mutations.push({ delete: { id: draftOf(id) } })
  kinds.set(draftOf(id), 'discard')
  pending.set(draftOf(id), null)
}

/** Delete every version. */
function remove(p: Planner, a: ActionOf<'delete'>, id: string | undefined) {
  const { mutations, kinds, pending, exists, need } = p
  if (can(p.ctx.access, 'content:publish', p.ctx.ds.name)) need('content:publish')
  else { // TES-956: their own draft that was never published
    need('content:write')
    if (id && !exists(id) && !exists(draftOf(id))) throw documentNotFound(id)
    if (id && (a.force || pending.has(id) || pending.has(draftOf(id)) || !mayDeleteOwnDraft(p.svc, p.ctx, id))) {
      const e = forbidden('content:publish')
      throw new SepareError(403, 'forbidden', e.message, { details: e.details as object, hint: 'Without content:publish a person deletes only a draft they created themselves, that was never published and that no open release or schedule holds. Ask someone who may publish the document' })
    }
  }
  if (!id) throw new SepareError(400, 'bad_request', 'delete needs id')
  if (!exists(id) && !exists(draftOf(id))) throw documentNotFound(id)
  if (exists(id)) { mutations.push({ delete: { id } }); kinds.set(id, 'delete') }
  if (exists(draftOf(id))) { mutations.push({ delete: { id: draftOf(id) } }); kinds.set(draftOf(id), 'delete') }
  pending.set(id, null); pending.set(draftOf(id), null)
  if (a.force) p.force = true
}

/** A stored revision comes back as the draft. */
function restore(p: Planner, a: ActionOf<'restore'>, id: string | undefined) {
  const { svc, ctx, mutations, kinds, pending, need } = p
  need('content:write')
  if (!id) throw new SepareError(400, 'bad_request', 'restore needs id and revision')
  const snap = svc.store.revision(ctx.ds, id, a.revision)
  if (!snap || !svc.canRead(ctx, snap)) throw notFound(`Revision ${a.revision} of ${id}`)
  if (a.fields !== undefined || a.block !== undefined) return restorePart(p, a, id, snap)
  // TES-858: without content:private-fields the revision comes back without its private values (the current ones stay).
  const doc = { ...svc.redact(ctx, snap), _id: draftOf(id) }
  mutations.push({ createOrReplace: doc })
  kinds.set(draftOf(id), 'restore')
  p.aiBase.set(draftOf(id), stampOf(snap._ai)) // TES-560: the revision's content comes back with its stamp
  p.contentFrom.set(draftOf(id), snap) // TES-709
  pending.set(draftOf(id), doc)
}

const PART_HINT = 'Pass "fields": ["<field>", …] (top-level fields) or "block": { "field": "<rich-text field>", "key": "<block _key>" }; get_revision_diff (GET …/history/<dataset>/documents/<id>/diff?from=<rev>) shows what differs'

/**
 * TES-482 (N4): restore part of a revision into the current draft (made from the published version when there is no
 * draft): `fields` (top-level fields: set to the revision's value, or removed when the revision had none) or `block`
 * (one block of a rich-text field, by `_key`: replaced where it is, or put back after the block that preceded it in
 * the revision when the draft no longer has it). The rest of the draft stays as it is.
 */
function restorePart(p: Planner, a: ActionOf<'restore'>, id: string, snap: Obj) {
  const { mutations, kinds, pending, current } = p
  if (a.fields !== undefined && a.block !== undefined) throw new SepareError(400, 'bad_request', 'Restore either fields or one block, not both', { hint: PART_HINT })
  const base = current(draftOf(id)) ?? current(id)
  if (!base) throw new SepareError(404, 'not_found', `Document ${id} has no current version to restore into`, { hint: 'Restore the whole revision (leave out fields and block), or bring the document back from the Trash first' })
  if (base._type !== snap._type) throw new SepareError(409, 'restore_conflict', `Revision ${a.revision} is a ${String(snap._type)}, the document is a ${String(base._type)} now`, { hint: 'Restore the whole revision instead (leave out fields and block)' })
  const doc: Obj = { ...base, _id: draftOf(id) }
  if (a.fields !== undefined) {
    if (!Array.isArray(a.fields) || !a.fields.length || a.fields.some((f) => typeof f !== 'string' || !f || f.startsWith('_') || f.includes('.'))) {
      throw new SepareError(400, 'bad_request', 'fields lists top-level field names (not system fields such as _id)', { hint: PART_HINT })
    }
    for (const f of a.fields) {
      if (snap[f] === undefined) delete doc[f]
      else doc[f] = snap[f]
    }
  } else {
    const b = a.block
    if (!isObj(b) || typeof b.field !== 'string' || !b.field || b.field.startsWith('_') || typeof b.key !== 'string' || !b.key) throw new SepareError(400, 'bad_request', 'block is { field, key }: a rich-text field and the _key of one of its blocks', { hint: PART_HINT })
    const old = snap[b.field]
    if (!Array.isArray(old)) throw new SepareError(404, 'block_missing', `Revision ${a.revision} has no field "${b.field}" with blocks`, { hint: PART_HINT })
    const at = old.findIndex((x) => isObj(x) && x._key === b.key)
    if (at === -1) throw new SepareError(404, 'block_missing', `Revision ${a.revision} has no block "${b.key}" in "${b.field}"`, { hint: PART_HINT })
    const now = Array.isArray(doc[b.field]) ? [...(doc[b.field] as unknown[])] : []
    const here = now.findIndex((x) => isObj(x) && x._key === b.key)
    if (here >= 0) now[here] = old[at]
    else {
      // After the nearest block before it (in the revision) that the draft still has; first when there is none.
      let pos = 0
      for (let k = at - 1; k >= 0; k--) {
        const prev = old[k]
        const i = isObj(prev) ? now.findIndex((x) => isObj(x) && x._key === prev._key) : -1
        if (i >= 0) { pos = i + 1; break }
      }
      now.splice(pos, 0, old[at])
    }
    doc[b.field] = now
  }
  mutations.push({ createOrReplace: doc })
  kinds.set(draftOf(id), 'restore')
  p.contentFrom.set(draftOf(id), snap) // TES-709
  pending.set(draftOf(id), doc)
}

/** WS-C: a linked translation draft (non-translatable fields copied). */
function translate(p: Planner, a: ActionOf<'translate'>, id: string | undefined) {
  const { svc, ctx, schema, raw, mutations, strictIds, kinds, notes, pending, exists, current, need } = p
  need('content:write')
  if (!id || !a.lang) throw new SepareError(400, 'bad_request', 'translate needs id and lang')
  const source = current(draftOf(id)) ?? current(id)
  if (!source) throw documentNotFound(id)
  const type = schema.get(source._type as string)
  assertTranslatable(type, source._type as string)
  const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
  if (!locales.includes(a.lang)) throw new SepareError(422, 'unknown_locale', `Unknown locale "${a.lang}"`, { hint: `Project locales: ${locales.join(', ')}` })
  const root = groupRootOf({ ...source, _id: id })
  const rootDoc = root === id ? source : current(draftOf(root)) ?? current(root)
  if (!rootDoc) throw notFound(`Source document ${root}`)
  const groupLang = (d: Obj) => (d._lang as string | undefined) ?? ctx.project.settings.i18n.defaultLanguage
  if (groupLang(rootDoc) === a.lang) throw new SepareError(409, 'translation_exists', `"${root}" is the ${a.lang} source document`, { details: { id: root } })
  // Existing members: committed docs plus ones created earlier in this request.
  const seenIds = new Set<string>()
  for (const d of [...raw.values(), ...[...pending.values()].filter((x): x is Obj => !!x)]) {
    const base = baseOf(String(d._id))
    if (seenIds.has(base) || d._translationOf !== root || !exists(String(d._id))) continue
    seenIds.add(base)
    const cur = current(draftOf(base)) ?? current(base)
    if (cur && cur._translationOf === root && groupLang(cur) === a.lang) {
      throw new SepareError(409, 'translation_exists', `"${base}" is already the ${a.lang} translation of "${root}"`, { details: { id: base }, hint: 'Edit that document instead' })
    }
  }
  if (a.translationId !== undefined && a.translationId !== null && typeof a.translationId !== 'string') throw new SepareError(400, 'bad_request', 'translationId must be a string', { hint: 'Omit translationId to get "<source id>--<lang>"' })
  let newId = a.translationId ? baseOf(a.translationId) : `${root}--${a.lang}`
  if (!a.translationId && (newId.length > 128 || exists(newId) || exists(draftOf(newId)))) newId = randomUUID()
  if (exists(newId) || exists(draftOf(newId))) throw new SepareError(409, 'document_exists', `Document ${newId} already exists`, { hint: 'Omit translationId to get a generated one' })
  const attrs = translationAttributes(rootDoc, type!, schema, { copyTranslatable: a.copyTranslatable, attributes: a.attributes })
  // TES-412: a translatable page tree has one tree per language. The translation goes under the translation of
  // its source's parent; when that parent is not translated yet it starts at the top level and the result says so.
  if (type!.tree && !(isObj(a.attributes) && 'parent' in a.attributes)) {
    const versions = function* (): Generator<Doc> {
      const seen = new Set<string>()
      for (const d of [...pending.values(), ...raw.values()]) {
        if (!d || d._type !== source._type) continue
        const b = baseOf(String(d._id))
        if (seen.has(b)) continue
        seen.add(b)
        const cur = current(draftOf(b)) ?? current(b)
        if (cur) yield { ...cur, _id: b } as Doc
      }
    }
    const place = translatedParent({ ...source, _id: id }, a.lang, versions(), ctx.project.settings.i18n.defaultLanguage)
    if (place.parent) attrs.parent = { _type: 'reference', _ref: place.parent }
    if (type!.tree.orderable !== false && typeof source.order === 'number' && attrs.order === undefined) attrs.order = source.order
    if (place.untranslated) {
      notes.push({ id: newId, code: 'tree_parent_not_translated', details: { parent: place.untranslated, lang: a.lang },
        message: `The parent page "${place.untranslated}" has no ${a.lang} translation yet, so ${newId} starts at the top level of the ${a.lang} tree`,
        hint: `Translate "${place.untranslated}" into ${a.lang} and move ${newId} under it (or run the structure sync), or keep it at the top level` })
    }
  }
  // TES-455: a translation starts as visible as its source. TES-477: what the source inherits, the translation
  // inherits from its own parent; one that starts without a parent (see above) gets the source's visibility set on it.
  const sourceVisibility = ownVisibility(source) ?? (!attrs.parent && privacyOf(schema).inheriting.has(String(source._type)) ? inheritedVisibility(source) : undefined)
  // TES-482 (N1): the translation of a template is a template in that language.
  const doc: Obj = { ...attrs, _id: draftOf(newId), _type: source._type, _lang: a.lang, _translationOf: root, ...(sourceVisibility ? { _visibility: sourceVisibility } : {}), ...(isTemplate(source) ? { _template: true } : {}) }
  applyDefaults(doc, svc.normalizeCtx(ctx.project), { initialValues: true })
  mutations.push({ create: doc })
  strictIds.add(draftOf(newId))
  kinds.set(draftOf(newId), 'translate')
  p.aiBase.set(draftOf(newId), stampOf(source._ai)) // TES-560: a translation of AI-written content (copied fields included) is AI content
  p.contentFrom.set(draftOf(newId), rootDoc) // TES-709: the fields it copies come from the group's source
  pending.set(draftOf(newId), doc)
}

/** TES-017: a copy as a new draft with unique slugs. */
function duplicate(p: Planner, a: ActionOf<'duplicate'>, id: string | undefined) {
  const { svc, ctx, schema, raw, mutations, strictIds, kinds, pending, exists, current, need } = p
  need('content:write')
  if (!id) throw new SepareError(400, 'bad_request', 'duplicate needs id')
  if (isWriteOnly(ctx.access)) throw forbidden('content:read')
  const source = current(draftOf(id)) ?? current(id)
  if (!source) throw documentNotFound(id)
  const type = schema.get(source._type as string)
  if (!type || type.type !== 'document' || ASSET_TYPES.has(String(source._type))) {
    throw new SepareError(422, 'unknown_type', `"${String(source._type)}" is not a document type`)
  }
  if (type.singleton === true || isPerSite(type)) {
    throw new SepareError(422, 'cannot_duplicate_singleton', `${String(source._type)} is a singleton and exists once${isPerSite(type) ? ' per site' : ''}`,
      { hint: 'Edit the existing document instead, or create a document of a non-singleton type' })
  }
  const newId = a.newId ? baseOf(String(a.newId)) : randomUUID()
  if (a.newId && !DOC_ID.test(newId)) throw new SepareError(400, 'bad_request', `Invalid id "${a.newId}"`, { hint: 'Ids use letters, digits, "_" and "-" (at most 128 characters)' })
  if (exists(newId) || exists(draftOf(newId))) throw new SepareError(409, 'document_exists', `Document ${newId} already exists`, { hint: 'Omit newId to get a generated one' })
  // TES-583: a copy made under a write scope starts inside it, like a new document (another brand's post becomes a post of theirs).
  const doc: Obj = { ...duplicateAttributes(source), ...(startValues(ctx.access.writeScopes, type, source._lang) ?? {}), ...(a.attributes ?? {}), _id: draftOf(newId), _type: source._type }
  applyDefaults(doc, svc.normalizeCtx(ctx.project), { initialValues: true })
  const others = function* (): Generator<Obj> {
    for (const d of raw.values()) if (!pending.has(d._id) && svc.canRead(ctx, d)) yield d // only what the caller can see
    for (const d of pending.values()) if (d) yield d
  }
  uniquifySlugs(doc, schema, others())
  mutations.push({ create: doc })
  strictIds.add(draftOf(newId))
  kinds.set(draftOf(newId), 'duplicate')
  p.aiBase.set(draftOf(newId), stampOf(source._ai)) // TES-560: a copy of AI-written content is AI-written content
  p.contentFrom.set(draftOf(newId), source) // TES-709
  pending.set(draftOf(newId), doc)
}

/**
 * TES-560: a person marks the AI-written content of a document as reviewed (src/ai/provenance.ts): the draft, and the
 * published version when the caller may publish. Only a person signed in to the Studio: agents, tokens, automations
 * and the scheduler can never review. Versions without unreviewed AI content are left as they are.
 */
function review(p: Planner, id: string | undefined, draftOnly = false) {
  const { ctx, mutations, kinds, current, need } = p
  if (!id) throw new SepareError(400, 'bad_request', 'review needs id')
  if (!isPerson(ctx.access)) throw new SepareError(403, 'human_required', 'Only a person signed in to the Studio can mark AI-written content as reviewed', { details: { id }, hint: REVIEW_HINT })
  need('content:write')
  const draft = current(draftOf(id)), published = current(id)
  if (!draft && !published) throw documentNotFound(id)
  let marked = false
  for (const [vid, doc] of [[draftOf(id), draft], [id, draftOnly ? undefined : published]] as const) {
    const s = doc && stampOf(doc._ai)
    if (!s || s.reviewedAt) continue
    if (vid === id && !can(ctx.access, 'content:publish', ctx.ds.name)) continue // the published version needs content:publish
    mutations.push({ patch: { id: vid } })
    kinds.set(vid, 'review')
    marked = true
  }
  if (!marked) p.unchanged.set(id, (draft ?? published)!)
}

/** TES-552: the visibility action would hide the document from the caller itself (it reads no private `type` content). */
function hidesDocument(ctx: Ctx, id: string, type: string) {
  const token = ctx.access.principal.kind !== 'user' // members with a built-in role read everything: a custom role
  return new SepareError(403, 'visibility_hides_document', `Making ${id} private would hide it from this ${token ? 'token' : 'role'}: it does not read private "${type}" documents`, {
    details: { id, type },
    hint: token
      ? `A token reads private documents only of the types its types.read names. Ask a project admin to grant it (types: { read: ["*", "${type}"] }, Settings › API › Tokens), or use an admin token or a member's session`
      : `Your role reads private documents only of the types it names. Ask a project admin to add "${type}" to the role's read scope (Settings › Members › Roles)`,
  })
}

/** TES-455: changes what the website sees, like publishing; every version at once. */
function setVisibility(p: Planner, a: ActionOf<'setVisibility'>, id: string | undefined) {
  const { svc, ctx, schema, mutations, kinds, visibilityIds, pending, current, need } = p
  need('content:publish')
  if (!id) throw new SepareError(400, 'bad_request', 'setVisibility needs id')
  const v = a.visibility
  if (v !== 'public' && v !== 'private' && v !== null) throw invalidVisibility(v)
  const versions = [draftOf(id), id].map((vid) => [vid, current(vid)] as const).filter(([, d]) => !!d)
  // TES-552: the same 404 (and hint) as every other path for documents the caller cannot read, a private document a
  // token was not granted included: it reads private content only of the types its types.read names.
  if (!versions.length) throw documentNotFound(id)
  const type = schema.get(String(versions[0][1]!._type))
  if (!hasDocumentVisibility(type)) {
    throw new SepareError(422, 'visibility_not_per_document', `Documents of type "${String(versions[0][1]!._type)}" have no visibility of their own`, {
      details: { type: versions[0][1]!._type, visibility: type?.visibility === 'private' ? 'private' : 'public' },
      hint: 'Set perDocumentVisibility: true on the type to choose public or private per document; until then the type\'s visibility applies to all of them' })
  }
  visibilityIds.add(id)
  for (const [vid, d] of versions) {
    if ((ownVisibility(d!) ?? null) === v) continue // already so
    const next: Obj = { ...d! }
    if (v) next._visibility = v
    else delete next._visibility
    // TES-552: a credential that does not read the type's private content (a token whose types.read is the default
    // ["*"]) could make the document private but then neither read it nor make it public again: every later call
    // answered 404. Refused up front, with the grant that would allow it.
    if (!svc.canRead(ctx, next as Doc)) throw hidesDocument(ctx, id, String(d!._type))
    mutations.push({ patch: v ? { id: vid, set: { _visibility: v } } : { id: vid, unset: ['_visibility'] } })
    kinds.set(vid, 'visibility')
    pending.set(vid, next)
  }
}

// ------------------------------------------------------------------------------------------------ TES-482 (N1): templates

/** A tree type (its templates carry child pages). */
const isTreeType = (t: TypeDef | undefined) => !!t && typeof t.tree === 'object' && t.tree !== null && !t.taxonomy

/** Top-level slug fields generated from another field: a copy from a template gets them again from its own title. */
const sourcedSlugs = (t: TypeDef) => t.fields.filter((f) => f.type === 'slug' && typeof f.options?.source === 'string').map((f) => f.name)

/**
 * A template or a page with the pages below it (tree types, unless `children` is false), as the editor shows them
 * (draft over published), root first. Only pages of the same kind (templates below a template, pages below a page)
 * that the caller can read.
 */
function pagesOf(p: Planner, root: Obj, type: TypeDef | undefined, children: boolean): Obj[] {
  if (!children || !isTreeType(type)) return [root]
  const view = p.svc.view(p.ctx.ds, 'drafts')
  const found = templatePages(view, { ...root, _id: baseOf(String(root._id)) } as Doc, type, (d) => !!(p.current(draftOf(d._id)) ?? p.current(d._id)))
  return found.map((d, i) => (i === 0 ? root : p.current(draftOf(d._id)) ?? p.current(d._id) ?? d))
}

/** Every document the caller can see of one kind (templates, or pages), for unique slugs. */
function slugPeers(p: Planner, template: boolean) {
  const { raw, pending, svc, ctx } = p
  return function* (): Generator<Obj> {
    for (const d of raw.values()) if (!pending.has(d._id) && isTemplate(d) === template && svc.canRead(ctx, d)) yield d
    for (const d of pending.values()) if (d && isTemplate(d) === template) yield d
  }
}

/** The id of a copy: the one asked for (checked), else a random one. */
function copyId(p: Planner, asked: unknown): string {
  if (asked === undefined || asked === null || asked === '') return randomUUID()
  const id = baseOf(String(asked))
  if (!DOC_ID.test(id)) throw new SepareError(400, 'bad_request', `Invalid id "${String(asked).slice(0, 140)}"`, { hint: 'Ids use letters, digits, "_" and "-" (at most 128 characters)' })
  if (p.exists(id) || p.exists(draftOf(id))) throw new SepareError(409, 'document_exists', `Document ${id} already exists`, { hint: 'Leave the id out to get a generated one' })
  return id
}

/** The `order` after the last page under `parent` (orderable tree types). */
function nextOrder(p: Planner, type: TypeDef, parent: string | null): number {
  let last = 0
  for (const d of p.svc.view(p.ctx.ds, 'drafts').byType(type.name)) {
    if (isTemplate(d) || parentOf(d) !== parent || typeof d.order !== 'number') continue
    last = Math.max(last, d.order)
  }
  for (const d of p.pending.values()) if (d && d._type === type.name && !isTemplate(d) && parentOf(d) === parent && typeof d.order === 'number') last = Math.max(last, d.order)
  return last + 10
}

const LIST_HINT = 'List the templates of a type with list_templates { type } (GET /v1/projects/<project>/datasets/<dataset>/templates?type=<type>)'

/** TES-482 (N1): a new draft from a template, with its child pages, placeholders resolved. */
function useTemplate(p: Planner, a: ActionOf<'useTemplate'>) {
  const { svc, ctx, schema, mutations, pending, current, need } = p
  need('content:write')
  if (isWriteOnly(ctx.access)) throw forbidden('content:read')
  const tid = typeof a.template === 'string' ? baseOf(a.template) : ''
  if (!tid) throw new SepareError(400, 'bad_request', 'useTemplate needs template (the id of a template)', { hint: LIST_HINT })
  const root = current(draftOf(tid)) ?? current(tid)
  if (!root) throw new SepareError(404, 'template_not_found', `Template ${tid} not found`, { hint: LIST_HINT })
  if (!isTemplate(root)) throw new SepareError(422, 'not_a_template', `${tid} is not a template`, { hint: 'Copy a page with the duplicate action, or save it as a template first (create_template { from })' })
  const typeName = String(root._type)
  const type = schema.get(typeName)
  if (a.type !== undefined && a.type !== null && a.type !== typeName) {
    throw new SepareError(422, 'template_type_mismatch', `Template ${tid} is a ${typeName} template, not a ${String(a.type)} one`, {
      details: { template: tid, type: typeName }, hint: `Use a template of "${String(a.type)}" (list_templates { type: "${String(a.type)}" }), or create a ${typeName}` })
  }
  if (!type || !templatesAllowed(type)) throw noTemplates(typeName)
  assertCan(ctx.access, 'content:write', ctx.ds.name, typeName)
  // The page it is created under: the tree parent of a tree type (a page of the type, not a template), and "$parent".
  let parent: string | null = null
  if (a.parent !== undefined && a.parent !== null && a.parent !== '') {
    parent = baseOf(String(a.parent))
    const pd = current(draftOf(parent)) ?? current(parent)
    if (!pd) throw new SepareError(404, 'not_found', `Parent ${parent} not found`, { hint: 'parent is the id of the page the new page goes under (for other types: the document "$parent" in the template stands for)' })
    if (isTemplate(pd)) throw new SepareError(422, 'template_parent', `${parent} is a template; a page cannot sit under it`, { hint: 'Pick a parent page that is not a template' })
    if (isTreeType(type) && pd._type !== typeName) throw new SepareError(422, 'tree_parent_type', `Parent ${parent} is a ${String(pd._type)}, not a ${typeName} page`, { hint: `A ${typeName} page sits under another ${typeName} page` })
  }
  const pages = pagesOf(p, root, type, true)
  const ids = new Map<string, string>()
  pages.forEach((d, i) => ids.set(baseOf(String(d._id)), i === 0 ? copyId(p, a.id) : randomUUID()))
  const env = { me: a.nobody ? null : personOf(ctx.access), now: Date.now(), tz: ctx.project.settings.timeZone || 'UTC', parent }
  const slugs = sourcedSlugs(type)
  const peers = slugPeers(p, false)
  const tree = isTreeType(type)
  const rootId = ids.get(tid)!
  for (const [i, d] of pages.entries()) {
    const newId = ids.get(baseOf(String(d._id)))!
    let attrs = withoutTemplateKeys(duplicateAttributes(d))
    for (const f of slugs) delete attrs[f] // generated again from the new page's own title
    if (tree) {
      if (i === 0) {
        if (parent) attrs.parent = { _type: 'reference', _ref: parent }
        else delete attrs.parent
        if (type.tree!.orderable !== false) attrs.order = nextOrder(p, type, parent)
      } else {
        const up = parentOf(d)
        attrs.parent = { _type: 'reference', _ref: (up && ids.get(up)) ?? rootId }
      }
    }
    if (i === 0 && isObj(a.attributes)) attrs = { ...attrs, ...a.attributes }
    delete attrs._template
    delete attrs._templateDescription
    attrs = resolvePlaceholders(attrs, type, schema, env).doc
    const doc: Obj = { ...attrs, _id: draftOf(newId), _type: typeName }
    applyDefaults(doc, svc.normalizeCtx(ctx.project), { initialValues: true })
    uniquifySlugs(doc, schema, peers())
    mutations.push({ create: doc })
    p.copiedIds.add(draftOf(newId)) // TES-482 (N3): the template's mentions notify nobody
    p.aiBase.set(draftOf(newId), stampOf(d._ai)) // TES-560: a page made from AI-written template content keeps its stamp
    p.contentFrom.set(draftOf(newId), d) // TES-709
    p.notReviewIds.add(draftOf(newId))
    pending.set(draftOf(newId), doc)
  }
}

/** TES-482 (N1): a copy of a page, with its child pages, as a new template. */
function saveAsTemplate(p: Planner, a: ActionOf<'saveAsTemplate'>, id: string | undefined) {
  const { svc, ctx, schema, mutations, kinds, pending, current, need } = p
  need('content:write')
  if (!id) throw new SepareError(400, 'bad_request', 'saveAsTemplate needs id (the page to copy)')
  if (isWriteOnly(ctx.access)) throw forbidden('content:read')
  const source = current(draftOf(id)) ?? current(id)
  if (!source) throw documentNotFound(id)
  const typeName = String(source._type)
  const type = schema.get(typeName)
  if (!type || !templatesAllowed(type)) throw noTemplates(typeName)
  assertCan(ctx.access, 'content:write', ctx.ds.name, typeName)
  if (isTemplate(source)) throw new SepareError(422, 'already_a_template', `${id} is a template already`, { hint: 'Copy a template with the duplicate action (the copy is a template too)' })
  const description = a.description
  if (description !== undefined && description !== null && (typeof description !== 'string' || description.length > MAX_TEMPLATE_DESCRIPTION)) {
    throw new SepareError(400, 'invalid_template', `description must be text of at most ${MAX_TEMPLATE_DESCRIPTION} characters`, { hint: 'One sentence on what the template is for, e.g. "Agenda, notes and action items for a team meeting"' })
  }
  const pages = pagesOf(p, source, type, a.children !== false)
  // TES-850: a template is for everyone who creates documents of the type: a restricted page (or one below a restricted
  // page) would carry its content to them, so it is never saved as a template. A locked page is read by everyone: fine.
  const hidden = svc.sharing?.any(ctx.project.id) ? pages.filter((d) => svc.sharing!.hidesReads(ctx, d as Doc)).map((d) => baseOf(String(d._id))) : []
  if (hidden.length) {
    throw new SepareError(409, 'restricted_document_template', `${hidden[0]} is restricted: a template would show its content to everyone who creates ${typeName} documents`, { details: { id, restricted: hidden },
      hint: hidden.includes(id) ? 'Open the document to every member first (Share › Open to all members, or unshare_document { open: true }), or copy what the template needs into a new page that is not restricted' : 'Save the template without its pages (children: false), or open the restricted pages below it first' })
  }
  const ids = new Map<string, string>()
  pages.forEach((d, i) => ids.set(baseOf(String(d._id)), i === 0 ? copyId(p, a.newId) : randomUUID()))
  const peers = slugPeers(p, true)
  const rootId = ids.get(id)!
  for (const [i, d] of pages.entries()) {
    const newId = ids.get(baseOf(String(d._id)))!
    let attrs = duplicateAttributes(d)
    if (isTreeType(type)) {
      if (i === 0) delete attrs.parent // a template's root page sits at the top
      else {
        const up = parentOf(d)
        attrs.parent = { _type: 'reference', _ref: (up && ids.get(up)) ?? rootId }
      }
    }
    if (i === 0 && isObj(a.attributes)) attrs = { ...attrs, ...a.attributes }
    const doc: Obj = { ...attrs, _id: draftOf(newId), _type: typeName, _template: true }
    delete doc._templateDescription
    if (i === 0 && typeof description === 'string' && description.trim()) doc._templateDescription = description.trim()
    applyDefaults(doc, svc.normalizeCtx(ctx.project), { initialValues: false })
    uniquifySlugs(doc, schema, peers())
    mutations.push({ create: doc })
    kinds.set(draftOf(newId), 'duplicate')
    p.aiBase.set(draftOf(newId), stampOf(d._ai)) // TES-560: a template saved from AI-written pages keeps their stamp
    p.contentFrom.set(draftOf(newId), d) // TES-709
    pending.set(draftOf(newId), doc)
  }
}

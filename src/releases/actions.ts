// 0.17 (WS-B): the public Actions API (`POST /p/:pid/:ver/data/actions/:dataset`) with Sanity's action names and
// shapes. Document actions become ContentService actions (one atomic transaction); release and version actions run
// through the release service, which applies the same permission checks as everywhere else.
import type { App } from '../server/context.ts'
import type { Action, Ctx, WriteResult } from '../content/service.ts'
import type { ReviewOptions } from '../content/types.ts'
import type { VersionInput } from './service.ts'
import { releases } from './service.ts'
import { REVIEW_ACTIONS, type ReviewAction } from '../inbox/document-reviews.ts'
import { SepareError } from '../lib/errors.ts'
import { baseOf } from '../lib/names.ts'

type Obj = Record<string, any>

export const DOCUMENT_ACTIONS = ['create', 'edit', 'publish', 'unpublish', 'discard', 'delete', 'version.create', 'version.discard', 'version.replace', 'version.unpublish'].map((n) => `sanity.action.document.${n}`)
export const RELEASE_ACTIONS = ['create', 'edit', 'publish', 'schedule', 'unschedule', 'archive', 'unarchive', 'delete'].map((n) => `sanity.action.release.${n}`)
export const SEPARE_ACTIONS = ['separe.action.document.duplicate', 'separe.action.document.restore', 'separe.action.document.translate', 'separe.action.document.visibility', 'separe.action.release.revert', 'separe.action.document.correction', 'separe.action.document.requestReview'] // TES-567: correction
/** TES-560: actions only a person may run (not offered to agents: the MCP enum leaves them out). */
export const PEOPLE_ACTIONS = ['separe.action.document.review']
export const ACTION_TYPES = [...DOCUMENT_ACTIONS, ...RELEASE_ACTIONS, ...SEPARE_ACTIONS]

const HINT = `actionType is one of: ${ACTION_TYPES.join(', ')} (docs/reference/mutations-and-actions.md)`
const bad = (i: number, message: string, hint = HINT) => new SepareError(400, 'bad_request', `actions[${i}]: ${message}`, { hint, details: { index: i } })

/** `versions.<release>.<id>` → { release, id }; null for other ids. */
function parseVersionId(id: unknown): { release: string; id: string } | null {
  if (typeof id !== 'string' || !id.startsWith('versions.')) return null
  const rest = id.slice(9)
  const dot = rest.indexOf('.')
  return dot > 0 && dot < rest.length - 1 ? { release: rest.slice(0, dot), id: rest.slice(dot + 1) } : null
}

function str(a: Obj, key: string, i: number, required = true): string | undefined {
  const v = a[key]
  if (v === undefined || v === null || v === '') { if (required) throw bad(i, `${a.actionType} needs ${key}`); return undefined }
  if (typeof v !== 'string') throw bad(i, `${key} must be a string`)
  return v
}
/** The published (base) id of a document action: publishedId, else derived from draftId. */
function publishedIdOf(a: Obj, i: number): string {
  const id = str(a, 'publishedId', i, false) ?? (typeof a.draftId === 'string' ? baseOf(a.draftId) : undefined)
  if (!id) throw bad(i, `${a.actionType} needs publishedId`)
  if (id.startsWith('drafts.') || id.startsWith('versions.')) throw bad(i, `publishedId must be a published id, not "${id}"`, 'Pass the id without the drafts. or versions.<release>. prefix')
  return id
}

type Step =
  | { kind: 'doc'; action: Action }
  | { kind: 'review'; id: string; releaseId?: string; action?: ReviewAction; note?: unknown }
  | { kind: 'version'; release: string; documentId: string; input: VersionInput; discard?: boolean }
  | { kind: 'release'; actionType: string; releaseId: string; a: Obj }

/** Translate one public action. Exported for tests and the MCP tool descriptions. */
function translateAction(raw: unknown, i: number): Step {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad(i, 'each action must be an object')
  const a = raw as Obj
  const t = a.actionType
  if (typeof t !== 'string' || !(ACTION_TYPES.includes(t) || PEOPLE_ACTIONS.includes(t))) throw bad(i, `unknown actionType ${JSON.stringify(t)}`)
  switch (t) {
    case 'sanity.action.document.create': {
      const attrs = a.attributes
      if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) throw bad(i, 'create needs attributes with _type')
      const { _id, _type, ...fields } = attrs as Obj
      if (typeof _type !== 'string' || !_type) throw bad(i, 'create needs attributes._type')
      const version = parseVersionId(_id)
      const pid = a.publishedId ?? (version ? version.id : typeof _id === 'string' ? baseOf(_id) : undefined)
      if (version) return { kind: 'version', release: version.release, documentId: String(pid), input: { document: fields, type: _type } }
      if (pid !== undefined && typeof pid !== 'string') throw bad(i, 'publishedId must be a string')
      if (a.ifExists !== undefined && a.ifExists !== 'fail' && a.ifExists !== 'ignore') throw bad(i, 'ifExists must be "fail" or "ignore"')
      return { kind: 'doc', action: { actionType: 'create', type: _type, id: pid || undefined, attributes: fields, site: a.site, ifExists: a.ifExists } }
    }
    case 'sanity.action.document.edit': {
      const id = publishedIdOf(a, i)
      if (!a.patch || typeof a.patch !== 'object') throw bad(i, 'edit needs patch', 'patch: { set?, unset?, setIfMissing?, inc?, dec?, insert? }')
      const version = parseVersionId(a.versionId)
      if (a.versionId !== undefined && !version) throw bad(i, 'versionId must be versions.<release>.<id>')
      if (version) return { kind: 'version', release: version.release, documentId: id, input: { patch: a.patch, ...(a.ifRevisionId ? { ifRevisionID: String(a.ifRevisionId) } : {}) } }
      // TES-450: the guard was only honoured on release versions; on a draft it was dropped and the edit went through.
      return { kind: 'doc', action: { actionType: 'edit', id, patch: a.ifRevisionId ? { ...a.patch, ifRevisionID: String(a.ifRevisionId) } : a.patch } }
    }
    case 'sanity.action.document.publish':
      if (a.minorChange !== undefined && typeof a.minorChange !== 'boolean') throw bad(i, 'minorChange must be true or false')
      return { kind: 'doc', action: { actionType: 'publish', id: publishedIdOf(a, i), ifDraftRevisionId: a.ifDraftRevisionId, ifPublishedRevisionId: a.ifPublishedRevisionId, ...(a.minorChange ? { minorChange: true } : {}) } }
    case 'sanity.action.document.unpublish':
      return { kind: 'doc', action: { actionType: 'unpublish', id: publishedIdOf(a, i) } }
    case 'sanity.action.document.discard':
      return { kind: 'doc', action: { actionType: 'discard', id: baseOf(str(a, 'draftId', i)!) } }
    case 'sanity.action.document.delete':
      return { kind: 'doc', action: { actionType: 'delete', id: publishedIdOf(a, i), force: a.force === true } }
    case 'sanity.action.document.version.create': {
      const id = publishedIdOf(a, i)
      const version = parseVersionId(a.versionId)
      if (!version) throw bad(i, 'version.create needs versionId versions.<release>.<id>')
      const from = typeof a.baseId === 'string' && a.baseId === id ? 'published' : 'draft'
      const doc = a.document && typeof a.document === 'object' ? (({ _id: _a, _type, ...rest }: Obj) => ({ rest, _type }))(a.document) : null
      return { kind: 'version', release: version.release, documentId: id, input: doc ? { document: doc.rest, type: doc._type } : { from } }
    }
    case 'sanity.action.document.version.discard': {
      const vid = str(a, 'versionId', i)!
      if (vid.startsWith('drafts.')) return { kind: 'doc', action: { actionType: 'discard', id: baseOf(vid) } }
      const version = parseVersionId(vid)
      if (!version) throw bad(i, 'versionId must be drafts.<id> or versions.<release>.<id>')
      return { kind: 'version', release: version.release, documentId: version.id, input: {}, discard: true }
    }
    case 'sanity.action.document.version.replace': {
      const d = a.document
      const version = parseVersionId(d?._id)
      if (!d || typeof d !== 'object' || (!version && !String(d._id ?? '').startsWith('drafts.'))) throw bad(i, 'version.replace needs document with _id versions.<release>.<id> or drafts.<id>')
      const { _id, _type, ...fields } = d as Obj
      if (!version) throw bad(i, 'version.replace takes a release version (versions.<release>.<id>)', 'Change a draft with sanity.action.document.edit (patch set/unset), or discard it and create it again')
      return { kind: 'version', release: version.release, documentId: version.id, input: { document: fields, type: _type } }
    }
    case 'sanity.action.document.version.unpublish': {
      const id = publishedIdOf(a, i)
      const version = parseVersionId(a.versionId)
      if (!version) throw bad(i, 'version.unpublish needs versionId versions.<release>.<id>')
      return { kind: 'version', release: version.release, documentId: id, input: { action: 'unpublish' } }
    }
    case 'separe.action.document.duplicate':
      return { kind: 'doc', action: { actionType: 'duplicate', id: publishedIdOf(a, i), newId: a.newId, attributes: a.attributes } }
    case 'separe.action.document.restore':
      return { kind: 'doc', action: { actionType: 'restore', id: publishedIdOf(a, i), revision: str(a, 'revision', i)!, fields: a.fields, block: a.block } } // TES-482 (N4): fields, block
    case 'separe.action.document.review': // TES-560: a person marks AI-written content as reviewed
      return { kind: 'doc', action: { actionType: 'review', id: publishedIdOf(a, i) } }
    case 'separe.action.document.requestReview': // TES-584: ask for the review a rule wants before it is published (TES-973: or taken down)
      if (a.action !== undefined && !REVIEW_ACTIONS.includes(a.action)) throw bad(i, 'action must be "publish" (the default), "unpublish" or "delete"', '{ "actionType": "separe.action.document.requestReview", "publishedId": "post-1", "action": "unpublish", "note": "The offer ended" }')
      return { kind: 'review', id: publishedIdOf(a, i), releaseId: str(a, 'releaseId', i, false), action: a.action, note: a.note }
    case 'separe.action.document.visibility': // TES-455
      if (!('visibility' in a)) throw bad(i, 'visibility needs "visibility": "public", "private" or null (the type default)')
      return { kind: 'doc', action: { actionType: 'setVisibility', id: publishedIdOf(a, i), visibility: a.visibility } }
    case 'separe.action.document.correction': // TES-567: a note at the top of the document's corrections log, in its draft
      if (a.text !== undefined && typeof a.text !== 'string') throw bad(i, 'text must be a string')
      return { kind: 'doc', action: { actionType: 'addCorrection', id: publishedIdOf(a, i), kind: a.kind, text: a.text, date: a.date } }
    case 'separe.action.document.translate':
      return { kind: 'doc', action: { actionType: 'translate', id: publishedIdOf(a, i), lang: str(a, 'lang', i)!, translationId: a.translationId, attributes: a.attributes, copyTranslatable: a.copyTranslatable } }
    default: { // release actions
      const releaseId = str(a, 'releaseId', i, t !== 'sanity.action.release.create')
      return { kind: 'release', actionType: t, releaseId: releaseId ?? '', a }
    }
  }
}

/** Release metadata (Sanity) → the release service's fields. */
function metadataInput(m: unknown): Obj {
  if (m === undefined || m === null) return {}
  if (typeof m !== 'object' || Array.isArray(m)) throw new SepareError(400, 'bad_request', 'metadata must be an object', { hint: '{ "title": "Spring", "releaseType": "scheduled", "intendedPublishAt": "2026-12-01T09:00:00Z" }' })
  const x = m as Obj
  const out: Obj = {}
  for (const k of ['title', 'description', 'releaseType', 'timezone', 'summary'] as const) if (k in x) out[k] = x[k] // TES-770: summary
  if ('intendedPublishAt' in x) out.publishAt = x.intendedPublishAt
  return out
}
/** `patch: { set: { metadata: {…} } }` or `{ set: { "metadata.title": … } }` → metadata fields. */
function releasePatch(p: unknown): Obj {
  const set = (p as Obj | undefined)?.set
  if (!set || typeof set !== 'object') throw new SepareError(400, 'bad_request', 'release.edit needs patch.set', { hint: '{ "patch": { "set": { "metadata": { "title": "New title" } } } }' })
  const meta: Obj = { ...(set.metadata ?? {}) }
  for (const [k, v] of Object.entries(set as Obj)) if (k.startsWith('metadata.')) meta[k.slice(9)] = v
  return metadataInput(meta)
}

/** Fold a later version input into an earlier one for the same document (patches compose, later values win). */
function mergeVersion(a: Obj, b: VersionInput): Obj {
  const out: Obj = { ...a, ...b }
  if (a.patch && b.patch) {
    const p: Obj = { ...a.patch }
    for (const [k, v] of Object.entries(b.patch)) p[k] = Array.isArray(v) ? [...(p[k] ?? []), ...v] : v && typeof v === 'object' ? { ...(p[k] ?? {}), ...v } : v
    out.patch = p
  }
  if (a.document && b.patch) out.document = a.document
  return out
}

const DRY_RELEASE = new Set(['sanity.action.release.publish'])

interface ActionsResult extends Omit<WriteResult, 'validation'> {
  validation?: WriteResult['validation']
  /** Release and version actions: what each one returned, in order. */
  releases?: unknown[]
  /** TES-584: the requested reviews, in order: { id, review, created }. */
  reviews?: unknown[]
}

/**
 * Run a list of public actions. Document actions alone form one atomic transaction (as before). With release or
 * version actions, the steps run in order: consecutive document actions as one transaction, consecutive version
 * actions on one release as one transaction (`putVersions`), and each release action on its own.
 */
export function runActions(app: App, ctx: Ctx, list: unknown, opts: { dryRun?: boolean; strict?: boolean; returnDocuments?: boolean; /** TES-560: the Studio's write route */ personEdits?: boolean; /** TES-584 */ review?: ReviewOptions } = {}): ActionsResult {
  if (!Array.isArray(list) || !list.length) throw new SepareError(400, 'bad_request', 'actions must be a non-empty array', { hint: '{ "actions": [{ "actionType": "sanity.action.document.publish", "publishedId": "post-1" }] }' })
  // The same bound as mutations: one request, one transaction of a size the pipeline validates in reasonable time.
  if (list.length > 1000) throw new SepareError(413, 'too_large', 'At most 1000 actions per request', { hint: 'Split the actions into several requests' })
  const steps = list.map((a, i) => translateAction(a, i))
  if (steps.every((s) => s.kind === 'doc')) return app.content.actions(ctx, steps.map((s) => (s as { action: Action }).action), opts)
  if (opts.dryRun) {
    const unsupported = steps.find((s) => s.kind === 'release' && !DRY_RELEASE.has(s.actionType)) as { actionType: string } | undefined
    if (unsupported) throw new SepareError(400, 'dry_run_unsupported', `${unsupported.actionType} has no dry run`, { hint: 'Dry runs cover document actions, version actions and sanity.action.release.publish; send the other release actions without dryRun' })
  }
  const svc = releases(app)
  const out: ActionsResult = { transactionId: '', dryRun: !!opts.dryRun, results: [], validation: [], releases: [] }
  for (let i = 0; i < steps.length;) {
    const s = steps[i]
    if (s.kind === 'doc') {
      const group: Action[] = []
      while (i < steps.length && steps[i].kind === 'doc') group.push((steps[i++] as { action: Action }).action)
      const r = app.content.actions(ctx, group, opts)
      out.transactionId = r.transactionId || out.transactionId
      out.results.push(...r.results)
      out.validation!.push(...r.validation)
      if (r.documents) (out.documents ??= []).push(...r.documents)
      if (r.warnings) (out.warnings ??= []).push(...r.warnings) // 0.29
      if (r.published) (out.published ??= []).push(...r.published) // 2026-12-02
      continue
    }
    if (s.kind === 'review') { // several in one call: one after another, each after the changes before it
      ;(out.reviews ??= []).push(app.reviews.request(ctx, s, { dryRun: opts.dryRun }))
      i++
      continue
    }
    if (s.kind === 'version') {
      if (s.discard) {
        if (!opts.dryRun) out.releases!.push(svc.removeVersion(ctx, s.release, s.documentId))
        i++
        continue
      }
      const items: Obj[] = []
      const start = i
      while (i < steps.length && steps[i].kind === 'version' && !(steps[i] as { discard?: boolean }).discard && (steps[i] as { release: string }).release === s.release) {
        const v = steps[i++] as { documentId: string; input: VersionInput }
        // Sanity allows version.create then edit of the same document in one transaction: fold them into one version write.
        const prev = items.find((x) => x.documentId === v.documentId)
        if (prev && !(prev.patch && v.input.document)) Object.assign(prev, mergeVersion(prev, v.input))
        else items.push({ documentId: v.documentId, ...v.input })
      }
      try { out.releases!.push(svc.putVersions(ctx, s.release, items, { dryRun: opts.dryRun, returnDocuments: opts.returnDocuments })) } catch (e) {
        // Name the failing item by its position in the request, not inside the release batch.
        if (e instanceof SepareError && typeof (e.details as Obj | undefined)?.index === 'number') {
          const idx = start + (e.details as Obj).index
          throw new SepareError(e.status, e.code, e.message.replace(/^documents\[\d+\]/, `actions[${idx}]`), { details: { ...(e.details as Obj), index: idx }, hint: e.hint })
        }
        throw e
      }
      continue
    }
    i++
    const a = s.a
    switch (s.actionType) {
      case 'sanity.action.release.create': out.releases!.push(svc.create(ctx, { id: s.releaseId || undefined, ...metadataInput(a.metadata) })); break
      case 'sanity.action.release.edit': out.releases!.push(svc.update(ctx, s.releaseId, releasePatch(a.patch))); break
      case 'sanity.action.release.publish': out.releases!.push(svc.publish(ctx, s.releaseId, { dryRun: opts.dryRun, review: opts.review })); break
      case 'sanity.action.release.schedule': out.releases!.push(svc.schedule(ctx, s.releaseId, { publishAt: a.publishAt, timezone: a.timezone, ...(opts.review?.exception ? { reviewException: opts.review.exception } : {}) })); break
      case 'sanity.action.release.unschedule': out.releases!.push(svc.unschedule(ctx, s.releaseId)); break
      case 'sanity.action.release.archive': out.releases!.push(svc.archive(ctx, s.releaseId)); break
      case 'sanity.action.release.unarchive': out.releases!.push(svc.unarchive(ctx, s.releaseId)); break
      case 'sanity.action.release.delete': out.releases!.push(svc.delete(ctx, s.releaseId)); break
      case 'separe.action.release.revert': out.releases!.push(svc.revert(ctx, s.releaseId, { publish: a.publish === true, title: a.title })); break
    }
    const tx = (out.releases!.at(-1) as Obj | undefined)?.transactionId
    if (typeof tx === 'string' && tx) out.transactionId = tx
  }
  return out
}

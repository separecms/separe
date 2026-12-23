// Content service: perspectives, queries, mutations, lifecycle actions, validation, webhooks fan-out.
// Write pipeline: load → apply mutations in JS → normalize → validate → integrity checks → commit.
//
// The class is assembled from layers, one file each:
//   ./views.ts        reads: views, visibility, `viewFor`, queries and the query cache
//   ./validation.ts   the validator's context, the unique-value index, `validateDocs`, schema change impact
//   ./commit.ts       commits and who hears about them, `systemCommit`, the repair of inherited visibility
//   ./actions.ts      lifecycle actions planned as mutations
//   ./write.ts        the write pipeline in phases
// and this file: the public write entry points and the reads that need the whole service.
import type { Doc } from '../query/index.ts'
import type { ContentStore } from '../store/types.ts'
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import type { SchemaService } from '../schema/service.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { ValidationResult } from '../schema/types.ts'
import { normalizeDocument, applyDefaults } from './normalize.ts'
import { ContentLifecycle } from './lifecycle.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { termResolver } from '../taxonomy/resolve.ts'
import { assertCan, can } from '../auth/permissions.ts'
import { mayDeleteOwnDraft } from './own-draft.ts' // TES-956
import { normalizeSystemFields } from '../schema/i18n.ts' // WS-C
import { isTemplate } from './templates.ts' // TES-482 (N1)
import { isNoteDoc } from '../notes/model.ts' // TES-586
import { siteIds } from './i18n.ts'
import { backlinks, type BacklinksAnswer, type BacklinksOptions } from './backlinks.ts' // TES-482
import { relationGraph, type GraphAnswer, type GraphOptions } from './graph.ts' // TES-911
import { integrityImpact, type IntegrityImpact } from './integrity.ts' // TES-514
import { ContentCommits } from './commit.ts'
import { planActions } from './actions.ts'
import { returnToWebsite, write } from './write.ts'
import { documentWriteInfo } from './write-scope.ts' // TES-583
import { stampOf, provenanceOf, nextStamp, isAiTag, isAiPrincipal, isPerson, approvalFor, writeTag, type AiStamp } from '../ai/provenance.ts' // TES-560
import { nowIso } from '../lib/ids.ts'
import { SYSTEM, baseOf, draftOf, type Action, type CopyMutation, type Ctx, type DocumentVisibility, type Mutation, type WriteOptions, type WriteResult } from './types.ts'

export type { Action, Ctx, DocumentVisibility, FilePlan, Mutation, QueryObservation, VisibilityChange, WriteHooks, WriteOptions, WriteResult } from './types.ts'
export { collectRefs } from './views.ts'
export { hasBlockKey } from './validation.ts'
export { systemCommit } from './commit.ts'
export { applyPatch, MAX_DOCUMENT_DEPTH } from './write.ts'

export class ContentService extends ContentCommits {
  /** TES-560: a person's name as the caller may see it (set by the app: src/content/people.ts). */
  personName?: (ctx: Ctx, userId: string) => string
  /** TES-894: what the features add to the Trash and the retention job. */
  readonly lifecycle = new ContentLifecycle()
  constructor(store: ContentStore, admin: AdminStore, schemas: SchemaService) {
    super(store, admin, schemas)
    schemas.impactOf = (projectId, next, types) => this.impact(projectId, next, types)
    schemas.integrityOf = (projectId, next, types) => this.integrityImpact(projectId, next, types) // TES-514
    schemas.removedFieldData = (projectId, paths) => this.removedFieldData(projectId, paths) // 0.17
    schemas.hooks.changed.add('revalidate', (projectId) => setImmediate(() => this.revalidateProject(projectId)))
    // TES-477: the first read of a dataset (per schema) repairs inherited visibility that no write of this pipeline set.
    store.hooks.afterLoad.add('inherited-visibility', (ds, raw) => this.ensureInherited(ds, raw))
  }

  // ------------------------------------------------------------------ reads
  /**
   * TES-482: the documents that point at `id` (references, mentions and internal links in rich text, relation page
   * properties), with how they do it, read through the caller's own view (src/content/backlinks.ts).
   */
  backlinks(ctx: Ctx, id: string, opts: BacklinksOptions = {}): BacklinksAnswer {
    return backlinks(this, ctx, id, opts)
  }

  /** TES-911: the documents (or types) of a dataset and the relations between them, through the caller's own view (src/content/graph.ts). */
  relationGraph(ctx: Ctx, opts: GraphOptions = {}): GraphAnswer {
    return relationGraph(this, ctx, opts)
  }

  /** Agent/editor friendly view of one document: both versions, status, validation, inbound references. */
  documentInfo(ctx: Ctx, id: string) {
    const raw = this.store.load(ctx.ds)
    const base = baseOf(id)
    const published = raw.get(base) ?? null
    const draft = raw.get(draftOf(base)) ?? null
    if (!published && !draft) throw documentNotFound(base)
    // TES-217: both versions must be readable (a planted draft must not unlock the published document).
    if ((published && !this.canRead(ctx, published)) || (draft && !this.canRead(ctx, draft))) throw documentNotFound(base)
    const status = published && draft ? 'changed' : draft ? 'draft' : 'published'
    const current = (draft ?? published)!
    const validation = this.validateDocs(ctx, [current], { forPublish: true })[0]
    const referencedBy = this.referrers(ctx.ds, base).filter((s) => baseOf(s) !== base && !isNoteDoc(raw.get(s)) && this.canRead(ctx, raw.get(s))) // TES-586: a note's links to documents are not references
    const visibility = this.visibilityInfo(ctx, current)
    // TES-560: AI provenance (who wrote, who reviewed) for signed-in readers; the stamp alone is on the documents.
    // A person's name as this caller may see it (src/content/people.ts: never an email; a token sees public profiles only).
    const ai = provenanceOf({ history: (d, x, n) => this.store.history(d, x, n), userName: (u) => (this.admin.userById(u) ? this.personName?.(ctx, u) ?? 'Member' : null),
      ds: ctx.ds, id: base, draft, published, def: this.schemas.get(ctx.project.id).get(current._type) })
    const review = this.reviews?.info(ctx, base) // TES-584: only where a rule asks for one
    // TES-858: both versions without private fields for readers without content:private-fields.
    const writeScope = documentWriteInfo(this, ctx, base, { published: published ?? undefined, draft: draft ?? undefined }) // TES-583
    return { id: base, status, published: published && this.redact(ctx, published), draft: draft && this.redact(ctx, draft), validation: { valid: validation.valid, errors: validation.errors, warnings: validation.warnings }, referencedBy, ...(ai ? { ai } : {}),
      ...(review ? { review } : {}),
      ...(writeScope ? { writeScope } : {}),
      ...(!published && !can(ctx.access, 'content:publish', ctx.ds.name, current._type) && mayDeleteOwnDraft(this, ctx, base) ? { mayDelete: true } : {}), // TES-956: their own draft
      ...(visibility ? { visibility: visibility.visibility, effectiveVisibility: visibility.effectiveVisibility, visibilitySource: visibility.visibilitySource,
        ...(visibility.inheritedFrom !== undefined ? { inheritedFrom: visibility.inheritedFrom } : {}) } : {}) }
  }

  /** TES-514: stored documents of `types` (all datasets) that hold data `next` does not describe, per kind, next to the same count for the current schema. */
  integrityImpact(projectId: string, next: SchemaIndex, types: Set<string>): IntegrityImpact {
    return integrityImpact(this, projectId, next, types)
  }

  // ------------------------------------------------------------------ writes
  /**
   * `importedAi` (server code only, never a request's): the AI stamp of the content each id receives from an archive
   * (src/dataops/import.ts), without a review: an imported review is never trusted (TES-560).
   */
  mutate(ctx: Ctx, mutations: Mutation[], opts: WriteOptions = {}, importedAi?: Map<string, AiStamp | undefined>): WriteResult {
    if (!Array.isArray(mutations) || mutations.length === 0) throw new SepareError(400, 'bad_request', 'mutations must be a non-empty array')
    const max = opts.maxMutations ?? 1000
    if (mutations.length > max) throw new SepareError(413, 'too_large', `At most ${max} mutations per transaction`)
    // TES-482 (N4): `revisionKind` labels the revisions (an import: kind "import", which notifies nobody of mentions).
    const kinds = new Map<string, string>()
    if (opts.revisionKind) for (const m of mutations) { const d = (m as { createOrReplace?: { _id?: unknown }; create?: { _id?: unknown }; createIfNotExists?: { _id?: unknown } }); const id = (d.createOrReplace ?? d.create ?? d.createIfNotExists)?._id; if (typeof id === 'string') kinds.set(id, opts.revisionKind) }
    return write(this, ctx, mutations, { ...opts, strictIds: new Set(), publishIds: new Set(), kinds, ...(importedAi ? { aiBase: importedAi } : {}) })
  }

  /**
   * TES-514: the write of a data clean-up (src/content/integrity.ts): `mutate` for one stored version, with the revision
   * kind `cleanup`. The store merges an edit into the same author's edit of the minute before; a clean-up is never
   * merged, so the revision that still holds the removed values stays in the history and can be restored.
   */
  cleanUpWrite(ctx: Ctx, id: string, mutation: Mutation, opts: WriteOptions = {}): WriteResult {
    return write(this, ctx, [mutation], { ...opts, strictIds: new Set(), publishIds: new Set(), kinds: new Map([[id, 'cleanup']]), notWorse: true })
  }

  actions(ctx: Ctx, actions: Action[], opts: WriteOptions = {}): WriteResult {
    // TES-482 (review): a retried request (an automation step resumed after it committed) is a replay before anything is
    // planned: a copy with the id it chose the first time (useTemplate, duplicate) would otherwise answer document_exists.
    if (typeof opts.transactionId === 'string' && opts.transactionId && this.store.hasTransaction(ctx.ds, opts.transactionId)) {
      throw new SepareError(409, 'transaction_exists', `Transaction ${opts.transactionId} was already applied`, { hint: 'The earlier request with this transactionId was committed: do not send it again. A new write needs a new transactionId (or none)' })
    }
    const plan = planActions(this, ctx, actions)
    if (plan.force) opts = { ...opts, force: true }
    if (plan.mutations.length === 0) {
      // TES-528: an edit with an empty patch (and nothing else) writes nothing and returns the document as it is.
      const same = [...plan.unchanged.values()] as Doc[]
      const r: WriteResult = { transactionId: '', dryRun: !!opts.dryRun, results: same.map((d) => ({ id: d._id, operation: 'none' as const })), validation: [],
        ...(same.length && (opts.returnDocuments || opts.dryRun) ? { documents: same } : {}) }
      this.#reportVisibility(ctx, r, plan.visibilityIds)
      return r
    }
    const r = write(this, ctx, plan.mutations, { ...opts, strictIds: plan.strictIds, publishIds: plan.publishIds, kinds: plan.kinds, minorIds: plan.minorIds, copiedIds: plan.copiedIds, editIds: plan.editIds, fromActions: true, aiBase: plan.aiBase, notReviewIds: plan.notReviewIds, contentFrom: plan.contentFrom })
    if (!opts.dryRun && r.results.every((x) => x.operation === 'none')) r.transactionId = '' // nothing was written (an edit that changed nothing)
    this.#reportVisibility(ctx, r, plan.visibilityIds)
    if (plan.published.length) r.published = plan.published
    return plan.notes.length ? { ...r, warnings: [...(r.warnings ?? []), ...plan.notes] } : r
  }

  /** TES-477: `visibility` of a write result: the documents a visibility action named, as the write leaves them. */
  #reportVisibility(ctx: Ctx, r: WriteResult, ids: Set<string>) {
    if (!ids.size) return
    const raw = this.store.load(ctx.ds)
    const after = new Map((r.dryRun ? r.documents ?? [] : []).map((d) => [d._id, d]))
    const at = (id: string) => after.get(id) ?? raw.get(id)
    const out: DocumentVisibility[] = []
    for (const id of ids) {
      const d = at(draftOf(id)) ?? at(id)
      const info = d && this.visibilityInfo(ctx, d, (x) => at(draftOf(x)) ?? at(x))
      if (info) out.push(info)
    }
    if (out.length) r.visibility = out
  }

  /**
   * TES-010: publish release versions in one transaction through the write pipeline (normalize, validation of the
   * published result, reference integrity, history with kind "publish", webhooks, cache invalidation). `upsert`
   * replaces the published document; `unpublish` takes it offline (its content moves to a draft unless one exists).
   * With `report` (dry runs only) validation failures come back in `validation` instead of a 422.
   */
  publishVersions(ctx: Ctx, items: { id: string; action: 'upsert' | 'unpublish'; document?: Obj | null }[], opts: WriteOptions & { report?: boolean } = {}): WriteResult {
    if (!items.length) throw new SepareError(422, 'release_empty', 'The release has no documents', { hint: 'Add documents to the release first' })
    assertCan(ctx.access, 'content:publish', ctx.ds.name)
    const raw = this.store.load(ctx.ds)
    const mutations: (Mutation | CopyMutation)[] = []
    const kinds = new Map<string, string>()
    const from = new Map<string, Doc>() // TES-584: the review is of the version
    const aiBase = new Map<string, AiStamp | undefined>() // TES-560: a release version carries its own AI stamp (prepareVersion)
    for (const it of items) {
      const id = baseOf(it.id)
      if (it.action === 'upsert') {
        if (!isObj(it.document)) throw new SepareError(422, 'invalid_version', `Version of ${id} has no content`)
        const existing = raw.get(id)
        if (existing && !this.canRead(ctx, existing)) throw documentNotFound(id)
        mutations.push({ createOrReplace: { ...(it.document as Obj), _id: id } })
        kinds.set(id, 'publish')
        from.set(id, it.document as Doc)
        aiBase.set(id, stampOf((it.document as Obj)._ai))
      } else {
        if (!raw.has(id)) continue // already offline
        if (!raw.has(draftOf(id))) { mutations.push({ copy: { from: id, to: draftOf(id), ifMissing: true } }); kinds.set(draftOf(id), 'unpublish') }
        mutations.push({ delete: { id } })
        kinds.set(id, 'unpublish')
      }
    }
    if (!mutations.length) return { transactionId: '', dryRun: !!opts.dryRun, results: [], validation: [] }
    return write(this, ctx, mutations, { ...opts, report: !!opts.dryRun && !!opts.report, strictIds: new Set(), publishIds: new Set(), kinds, fromActions: true, aiBase, versions: from })
  }

  /**
   * TES-010: a version document as the write pipeline would store it (system fields dropped, defaults, normalization),
   * plus its draft-level validation. Version documents live in the release store, not in the content store.
   */
  prepareVersion(ctx: Ctx, input: Obj, id: string, type: string, ai: { base: AiStamp | undefined; changed: boolean } = { base: undefined, changed: true }): { document: Doc; validation: ValidationResult } {
    const schema = this.schemas.get(ctx.project.id)
    const doc: Obj = clone(input)
    for (const k of SYSTEM) delete doc[k]
    delete doc._ai // TES-560: set below from who writes the version, never from the input
    const d = { ...doc, _id: id, _type: type } as Doc
    const nctx = { ...this.normalizeCtx(ctx.project), resolveTerm: schema.taxonomies().length ? termResolver(() => this.store.load(ctx.ds).values(), ctx.project.settings.i18n.defaultLanguage) : undefined }
    applyDefaults(d, nctx, { initialValues: false })
    normalizeDocument(d, nctx)
    const raw = this.store.load(ctx.ds)
    const live = raw.get(draftOf(baseOf(id))) ?? raw.get(baseOf(id))
    if (live) returnToWebsite(d, schema.get(type), siteIds(ctx.project.settings), raw) // TES-960
    normalizeSystemFields(d, schema.get(type), { defaultLocale: ctx.project.settings.i18n.defaultLanguage, sites: siteIds(ctx.project.settings) })
    // TES-482 (N1): a version is a template exactly when its live document is; what the input says is ignored (warned).
    const template = isTemplate(live)
    const asked = d._template
    if (template) d._template = true
    else { delete d._template; delete d._templateDescription }
    // TES-560: the version's AI stamp: its content's (the version so far, or what it starts from), after this write.
    const tag = writeTag(ctx.access)
    const aiWrite = isAiTag(tag) || isAiPrincipal(ctx.access)
    const approval = aiWrite ? approvalFor(tag) : null
    const stamp = nextStamp(stampOf(ai.base), { ai: aiWrite, person: !aiWrite && isPerson(ctx.access), approved: !!approval, heldAt: approval?.heldAt },
      { kind: ai.changed ? 'edit' : 'sync', created: !live, now: nowIso(), personEdit: true })
    if (stamp) d._ai = stamp
    const validation = this.validateDocs(ctx, [d])[0]
    if (asked !== undefined && asked !== null && (asked === true) !== template) {
      validation.warnings = [...validation.warnings, { path: '_template', keyedPath: '_template', code: 'template_unchanged', level: 'warning' as const,
        message: template ? 'This version stays a template: its document is one' : 'This version is not a template: its document is not one', hint: template ? 'Create a page from the template instead (create_document { template })' : 'Save a copy as a template instead (create_template { from })' }]
    }
    return { document: d, validation }
  }

  /**
   * 0.40 (TES-387): put documents back from the Trash: each version as it was deleted (`createOrReplace`, revision kind
   * "restore"), keeping its creation time. A published version needs content:publish and must be valid (slug and URL
   * uniqueness included); drafts need content:write. Writes the usual events (a published restore is a publish event:
   * webhooks, the route index, caches). 0.43 (TES-389): `also` are further mutations of the same transaction (the
   * child pages a tree page's deletion moved, moved back); they are ordinary edits with the usual permission checks.
   */
  restoreDocuments(ctx: Ctx, docs: Doc[], opts: WriteOptions = {}, also: Mutation[] = []): WriteResult {
    if (!docs.length) throw new SepareError(400, 'bad_request', 'Nothing to restore')
    const kinds = new Map(docs.map((d) => [d._id, 'restore']))
    const aiBase = new Map(docs.map((d) => [d._id, stampOf(d._ai)])) // TES-560: the Trash keeps each version's AI stamp
    return write(this, ctx, [...docs.map((d) => ({ createOrReplace: d as Obj })), ...also], { ...opts, strictIds: new Set(), publishIds: new Set(), kinds, fromActions: true, restoring: true, aiBase })
  }

  /**
   * TES-477: files follow their documents (src/media/follow.ts). One transaction that swaps asset documents (a library
   * asset for its private twin, or back) and rewrites every document that references them, so no reference is ever
   * broken: `assets` are stored as given (their blobs are already in place), `remove` are the asset documents they
   * replace (not to the Trash: the file moved, it was not deleted), `documents` the referencing documents with the new
   * ids (stored through the pipeline: history, webhooks, caches; kind "sync", they are not content edits). A document
   * that was invalid before stays so: the swap must not fail on it. System contexts only.
   */
  swapAssets(ctx: Ctx, o: { assets: Doc[]; remove: string[]; documents: Doc[]; inTransaction?: () => void }): WriteResult {
    assertCan(ctx.access, 'admin', ctx.ds.name)
    const kinds = new Map<string, string>([...o.documents.map((d) => [d._id, 'sync'] as const), ...o.assets.map((d) => [d._id, 'visibility'] as const), ...o.remove.map((id) => [id, 'visibility'] as const)])
    return write(this, ctx, o.documents.map((d) => ({ createOrReplace: d as Obj })), { review: { exempt: true }, strictIds: new Set(), publishIds: new Set(), kinds, fromActions: true, report: true,
      system: { upserts: o.assets, deletes: o.remove }, inTransaction: o.inTransaction })
  }
}

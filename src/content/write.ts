// Content service, the write pipeline: one transaction of mutations, in phases:
//   begin → apply mutations → type locks, write scopes → finalize (defaults, normalization, plugin beforeWrite) → translation sync →
//   inherited visibility → validate → integrity (trees, references, translations, URLs) → commit.
// Every content write goes through `write()`: mutations, actions, release publishes, Trash restores, clean-ups, asset swaps.
import { randomUUID } from 'node:crypto'
import { runQuery, type DatasetView, type Doc } from '../query/index.ts'
import type { PreparedWrite } from '../store/types.ts'
import { SchemaIndex, ASSET_TYPES, ASSET_EDITABLE, ASSET_CLEARABLE, IMAGE_ASSET_ONLY } from '../schema/builtins.ts'
import { normalizeAssetFields } from '../media/fields.ts' // WS-P
import { validateDocument } from '../schema/validate.ts'
import type { TypeDef, ValidationIssue, ValidationResult } from '../schema/types.ts'
import { parsePath, parseLoosePath, storedPath, setPath, unsetPath, getPath, insertAt } from './paths.ts'
import { checkIfMatch } from './field-hash.ts' // TES-434
import { normalizeDocument, applyDefaults, localizedSet } from './normalize.ts'
import { collectMarkdownNotes, type MarkdownNote } from './markdown.ts' // TES-744
import { zonelessDates, zonelessWarnings } from './zoneless-dates.ts' // TES-750
import { SepareError, forbidden, documentNotFound } from '../lib/errors.ts'
import { newTxId, nowIso } from '../lib/ids.ts'
import type { CommitEvent } from './outbox.ts' // TES-147
import { assertContentWritable } from './gate.ts' // TES-878: the one write gate
import { assertTypesUnlocked } from './type-lock.ts' // TES-684
import { assertNotEmbargoed } from './embargo.ts' // TES-559
import { isObj, clone, deeperThan, stableStringify, type Obj } from '../lib/json.ts'
import { termResolver } from '../taxonomy/resolve.ts'
import { isNoteType, NOTE_TYPE } from '../notes/model.ts' // TES-586
import { assertMayOpen, isLibraryFile, opensFile, privateFolders, stampAssets, withOwnVisibility } from '../media/visibility.ts' // TES-982
import { can, scopeWrites, canCreateOnly, isWriteOnly, reportedTypes, assertCan } from '../auth/permissions.ts'
import { privacyOf, isPrivateDoc, isPrivateType, defaultSubmission, hasDocumentVisibility, ownVisibility, inheritedVisibility, readsSubmissions, formSubmissionsForbidden } from './visibility.ts' // WS-I; TES-455; TES-477; TES-865
import { staleInheritedBelow } from '../tree/visibility.ts' // TES-477, TES-509
import { parentOf, termIndex } from '../taxonomy/hierarchy.ts'
import { isPerSite, isSiteScoped, siteOfPerSiteId, normalizeSystemFields } from '../schema/i18n.ts' // WS-C
import { syncTranslations } from '../i18n/sync.ts' // WS-K 0.5 (TES-247)
import { siteIds, translationBlockers } from './i18n.ts'
import { treeBlockers } from '../tree/integrity.ts' // 0.37 (K1): page trees
import { DOC_ID } from '../lib/names.ts'
import { aiCall, assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (M2): the floor of AI agents
import { callScope } from '../activity/scope.ts' // TES-709: a write made by an MCP tool call
import { closestName } from '../schema/fields/check.ts' // TES-709
import { applyPublishDates } from '../schema/dates.ts' // 0.29
import { stampOf, isAiTag, isAiPrincipal, isPerson, approvalFor, nextStamp, requiresHumanReview, humanReviewRequired, untrustedContent, writeTag, isStaleApproval, approvalStale, type AiStamp, type Writer } from '../ai/provenance.ts' // TES-560
import { readTracker } from '../lib/read-tracker.ts'
import { trashEntries } from './trash-entries.ts' // 0.40 (TES-387)
import { collectRefs, queryError } from './views.ts'
import { guardPrivateFields, redactFor, redactIssues } from './private-fields.ts' // TES-858
import { assertChangeInScope, assertInWriteScope, assertVersionsInFilters, assertWholeDocument, hasWriteScope, versionsOf } from './write-scope.ts' // TES-583
import { isTemplate, templatesAllowed, noTemplates, MAX_TEMPLATE_DESCRIPTION } from './templates.ts' // TES-482 (N1)
import type { ContentService } from './service.ts'
import { SYSTEM, TRANSACTION_ID, REVISION_HINT, baseOf, draftOf, isDraftId, takenDown, type CopyMutation, type Ctx, type Mutation, type PatchSpec, type PublishedVersion, type ReviewHook, type VisibilityChange, type WriteOptions, type WriteResult, type WriteWarning } from './types.ts'

/** What the service's own callers add to a write (actions, release publishes, restores, clean-ups, asset swaps). */
export type WriteInternals = WriteOptions & { strictIds: Set<string>; publishIds: Set<string>; kinds: Map<string, string>; minorIds?: Set<string>; /** TES-482 (N3) */ copiedIds?: Set<string>; fromActions?: boolean; /** Drafts only edit actions write: left alone when the edit changes nothing */ editIds?: Set<string>; report?: boolean; /** TES-514: a clean-up may store a published version that was already invalid, when it adds no error at a new path */ notWorse?: boolean; /** TES-387 */ restoring?: boolean
    /** TES-477: asset documents stored and removed as they are, in the same transaction (swapAssets). */ system?: { upserts: Doc[]; deletes: string[] }
    /** TES-560: the AI stamp of the content a version receives when it is not the version's own (a release version, a revision, a copy, the Trash); server data only. */ aiBase?: Map<string, AiStamp | undefined>
    /** TES-560: versions whose write by a person is not a review (copies made from a template). */ notReviewIds?: Set<string>
    /** TES-709: the document whose content a version copies (a duplicate, a translation, a template, a revision): its stored unknown fields are not the caller's. */ contentFrom?: Map<string, Obj>
    /** TES-584: what each published version is made from (a release's versions), for the review gate. */ versions?: Map<string, Doc> }

type Operation = WriteResult['results'][number]['operation']

/** One write in progress: what `begin` loads and the phases fill in. */
interface WriteRun {
  ctx: Ctx
  opts: WriteInternals
  /** The store's documents (live map). */
  raw: Map<string, Doc>
  schema: SchemaIndex
  txId: string
  now: string
  /** Working state overlay: id → the document as the write leaves it, null when it deletes it. */
  ws: Map<string, Doc | null>
  /** A document as the write leaves it. */
  get: (id: string) => Doc | undefined
  results: Map<string, Operation>
  touched: Set<string>
  record: (id: string, op: Operation) => void
  checkPerm: (id: string, type?: string, creating?: boolean) => void
  writeOnly: boolean
  privSet: ReturnType<typeof privacyOf>
  /** Existing documents the principal cannot read are reported as missing. */
  hidden: (d: Doc | undefined) => boolean
  rawView: DatasetView
  /** Every document as the write leaves the dataset. */
  all: () => Generator<Doc>
  /** The same, one type at a time (TES-193). */
  ofTypeAll: (type: string) => Generator<Doc>
  /** The same as the writer may see it: a write-only writer sees the public world plus its own writes (WS-I). */
  ofType: (type: string) => Generator<Doc>
  warnings: WriteWarning[]
  visibilityNotes: WriteWarning[]
  upserts: Doc[]
  deletes: string[]
  /** Translations that follow their source in this write (history kind "sync"). */
  syncIds: Set<string>
  /** Pages whose inherited visibility this write changes (history kind "visibility"). */
  derivedIds: Set<string>
  /** TES-583: stored versions a delete of the caller took away (not the draft a publish uses up). */
  dropped: Set<string>
  /** TES-477: documents whose effective visibility this write changes (the published version decides, else the draft). */
  visChanges: VisibilityChange[]
  validation: Map<string, ValidationResult>
  /** TES-982: what the caller is told instead, for documents that use files it may not see. */
  answers: Map<string, ValidationResult>
  /** TES-560: the person who approved this AI change (stored on the revisions' agent tag as approvedBy). */
  approvedBy?: string
  /** TES-560: documents a patch by query changed (a person's query patch is not a review). */
  queryPatched: Set<string>
  /** TES-560: the writer, as AI provenance sees it (writerOf). */
  writer?: Writer
  /** TES-709: fields the schema does not have are refused (refusesUnknownFields). */
  refuseUnknown: boolean
  /** TES-709: documents as they were before the plugins' beforeWrite (what a plugin adds is not the caller's). */
  preHook?: Map<string, Doc>
  /** TES-744: Markdown the normalization flattened, per document (validation warnings `markdown_flattened`); TES-750: and datetimes without a zone (`datetime_without_zone`). */
  markdownNotes: Map<string, ValidationIssue[]>
  /** TES-584: published versions that are a copy of another version (a publish: of the draft), as it was copied. */
  copiedFrom: Map<string, Doc>
  /** TES-584: the answer of the review gate. */
  review?: ReturnType<ReviewHook['check']>
}

/**
 * TES-551 (M2): deletes that are part of a publish or an unpublish (not deletes of a document). A discard is one only
 * when the document has a published version (security review: discarding the draft of a never-published document
 * deletes the document).
 */
const AI_LIFECYCLE = new Set(['publish', 'unpublish'])

export function write(svc: ContentService, ctx: Ctx, mutations: (Mutation | CopyMutation)[], opts: WriteInternals): WriteResult {
  const w = begin(svc, ctx, opts)
  applyMutations(svc, w, mutations)
  checkTypeLocks(svc, w)
  checkWriteScopes(svc, w)
  finalize(svc, w)
  dropUnchangedEdits(w)
  checkWriteScopeResults(svc, w)
  syncTranslated(svc, w)
  inheritVisibility(svc, w)
  checkInheritedScopes(svc, w)
  followFolders(svc, w)
  checkSharing(svc, w)
  checkEmbargo(w)
  stampProvenance(w)
  validate(svc, w)
  checkIntegrity(svc, w)
  checkReview(svc, w)
  return commit(svc, w, mutations)
}

// ------------------------------------------------------------------ begin
/** Load the dataset and set up the working state: the overlay, the result log, the permission check. */
function begin(svc: ContentService, ctx: Ctx, opts: WriteInternals): WriteRun {
  const { ds, project, access } = ctx
  assertContentWritable(svc.admin, project.id, ds.name) // WS-G (TES-209), TES-536: archived projects and frozen datasets are read-only (dry runs say so too)
  const raw = svc.store.load(ds)
  const schema = svc.schemas.get(project.id)
  // TES-450: a transactionId is the `_rev` of every document it writes. An object reached the database driver (500),
  // and "" was taken as given, so the write got an empty `_rev` and looked like a no-op.
  if (opts.transactionId !== undefined && opts.transactionId !== null && (typeof opts.transactionId !== 'string' || !TRANSACTION_ID.test(opts.transactionId))) {
    throw new SepareError(400, 'invalid_transaction_id', 'transactionId must be a string of 1 to 128 letters, digits, ".", "_", ":" or "-"', { hint: 'Leave transactionId out to get a generated one, or send your own idempotency key, e.g. "import-2026-11-06-01"' })
  }
  const txId = opts.transactionId ?? newTxId()
  if (opts.transactionId && svc.store.hasTransaction(ds, opts.transactionId)) {
    throw new SepareError(409, 'transaction_exists', `Transaction ${opts.transactionId} was already applied`, { hint: 'The earlier request with this transactionId was committed: do not send it again. A new write needs a new transactionId (or none)' })
  }
  const now = nowIso()
  const ws = new Map<string, Doc | null>() // working state overlay
  const get = (id: string): Doc | undefined => (ws.has(id) ? ws.get(id) ?? undefined : raw.get(id))
  const results = new Map<string, WriteResult['results'][number]['operation']>()
  const touched = new Set<string>()
  const record = (id: string, op: 'create' | 'update' | 'delete' | 'none') => {
    const prev = results.get(id)
    results.set(id, prev === 'create' && op === 'update' ? 'create' : op)
    if (op !== 'none') touched.add(id)
  }
  const checkPerm = (id: string, type?: string, creating = false) => {
    if (type && ASSET_TYPES.has(type)) { assertCan(access, 'assets:write', ds.name); return }
    // TES-586: notes and notebooks are written by the notes service only (its own rules: author, visibility, module).
    if (type && isNoteType(type)) {
      if (!opts.notes) throw notesApiOnly(type)
      assertCan(access, 'content:write', ds.name)
      return
    }
    // Lifecycle actions (publish/unpublish/delete) also touch the draft; content:publish covers that side.
    const lifecycle = ['publish', 'unpublish', 'delete'].includes(opts.kinds.get(id) ?? '')
    const perm = isDraftId(id) && !(lifecycle && can(access, 'content:publish', ds.name)) ? 'content:write' : 'content:publish'
    if (can(access, perm, ds.name)) {
      // TES-865: submissions only for writers who may read them (content:private-fields); the intake (content:create) below is unchanged.
      if (type && !readsSubmissions(access, ds.name) && privacyOf(schema).forms.has(type)) throw formSubmissionsForbidden(type, true)
      if (type && !scopeWrites(access, type)) {
        // One type scope for tokens (WS-D allow-list) and custom roles (WS-B `types`).
        if (access.customRole) throw new SepareError(403, 'type_not_allowed', `Your role "${access.customRole.name}" cannot write "${type}" documents`, { details: { type, types: reportedTypes(access) }, hint: 'Ask a project admin to extend the role under Settings › Members › Roles' })
        throw new SepareError(403, 'type_not_allowed', `This token may not write "${type}" documents`, { details: { type, types: reportedTypes(access) }, hint: 'Ask a project admin to extend the token\'s type scope (Settings › API › Tokens, types.write)' })
      }
      return
    }
    // WS-I: `content:create` only creates new documents of the token's private allow-listed types.
    if (creating && type && canCreateOnly(access, type, ds.name)) {
      if (!isPrivateType(schema.get(type))) throw new SepareError(403, 'forbidden', `Write-only tokens can only create documents of private types; "${type}" is public`)
      return
    }
    throw forbidden(perm)
  }
  const writeOnly = isWriteOnly(access)
  const privSet = privacyOf(schema)
  /** Existing documents the principal cannot read are reported as missing. */
  // TES-217: the full read rule (type scope, private types, private assets that follow their documents).
  const hidden = (d: Doc | undefined) => !!d && !svc.canRead(ctx, d)
  const rawView = svc.view(ds, 'raw')
  const all = function* () {
    for (const [id, d] of raw) if (!ws.has(id)) yield d
    for (const d of ws.values()) if (d) yield d
  }
  // TES-193: the same state, one type at a time (the store's type list minus rewritten ids, plus the write set).
  const ofTypeAll = function* (t: string) {
    for (const x of rawView.byType(t)) if (!ws.has(x._id)) yield x
    for (const x of ws.values()) if (x && x._type === t) yield x
  }
  const ofType = function* (t: string) {
    for (const d of rawView.byType(t)) if (!ws.has(d._id) && (!writeOnly || !isPrivateDoc(d, privSet))) yield d
    for (const d of ws.values()) if (d && d._type === t) yield d
  }
  return { ctx, opts, raw, schema, txId, now, ws, get, results, touched, record, checkPerm, writeOnly, privSet, hidden, rawView, all, ofTypeAll, ofType,
    warnings: [], visibilityNotes: [], upserts: [], deletes: [], syncIds: new Set(), derivedIds: new Set(), dropped: new Set(), visChanges: [], validation: new Map(), answers: new Map(), queryPatched: new Set(),
    refuseUnknown: refusesUnknownFields(opts), markdownNotes: new Map(), copiedFrom: new Map() }
}

// ------------------------------------------------------------------ TES-556: restricted documents
/**
 * Every document the write changes, as the write leaves it (the pages that inherit visibility included): the caller
 * edits restricted documents only with `edit`, changes who may read one only with `full`, and a restricted version
 * stays private (src/sharing/service.ts checkWrite). Dry runs too.
 */
function checkSharing(svc: ContentService, w: WriteRun) {
  if (!svc.sharing?.any(w.ctx.project.id)) return
  svc.sharing.checkWrite(w.ctx, w.ws.keys(), (id) => w.raw.get(id), (id) => w.get(id), (d) => isPrivateDoc(d, w.privSet))
}

// ------------------------------------------------------------------ type locks
/**
 * TES-684: every document the write creates, changes or deletes must not be of a locked type, as it was or as the write
 * leaves it. Right after the mutations, before plugins' beforeWrite and validation, and in dry runs too, so the caller
 * learns about the lock first. Translations that follow and pages that inherit visibility are of the same type; the
 * store commit checks the whole write again (src/content/gate.ts).
 */
function checkTypeLocks(svc: ContentService, w: WriteRun) {
  const types = new Set<string>()
  for (const [id, d] of w.ws) {
    if (d?._type) types.add(d._type)
    const was = w.raw.get(id)?._type
    if (was) types.add(was)
  }
  assertTypesUnlocked(svc, w.ctx.project.id, types)
}

// ------------------------------------------------------------------ TES-583: write scopes
/**
 * What the caller's mutations change, before the server's own changes (defaults, slugs, plugins): every stored version
 * of a document is inside the caller's write scopes, and only fields they allow differ (src/content/write-scope.ts).
 */
function checkWriteScopes(svc: ContentService, w: WriteRun) {
  if (!hasWriteScope(w.ctx.access)) return
  const schema = svc.schemas.get(w.ctx.project.id)
  for (const id of new Set([...w.ws.keys()].map(baseOf))) {
    if (w.opts.follows?.has(id)) continue
    const kind = w.opts.kinds.get(id) ?? w.opts.kinds.get(draftOf(id))
    const type = (w.get(id) ?? w.get(draftOf(id)))?._type
    if (kind === 'review' && type) assertWholeDocument(schema, w.ctx, id, type, 'review') // a review speaks for the whole document
    const before = versionsOf(w.raw, id), after = { published: w.get(id), draft: w.get(draftOf(id)) }
    assertChangeInScope(svc, w.ctx, { id, before, after, publish: w.opts.kinds.get(id) === 'publish', recreated: [id, draftOf(id)].some((v) => w.dropped.has(v) && !!w.get(v)) })
    // A deleted document takes its versions out of the open releases (src/releases/service.ts).
    if ((before.published || before.draft) && !after.published && !after.draft) assertVersionsInFilters(schema, w.ctx, svc.releases?.staged(w.ctx.ds, id) ?? [])
  }
}

/** What the write leaves of them, after the server's own changes: inside the filters too. Translations that follow come later and are not the caller's choice. */
function checkWriteScopeResults(svc: ContentService, w: WriteRun) {
  if (!hasWriteScope(w.ctx.access)) return
  const schema = svc.schemas.get(w.ctx.project.id)
  for (const d of w.upserts) {
    if (w.opts.follows?.has(baseOf(d._id))) continue
    const { published, draft } = versionsOf(w.raw, d._id)
    assertInWriteScope(schema, w.ctx, baseOf(d._id), [d], { when: 'after', isNew: !published && !draft })
  }
}

/** Moving a page or changing who may read it does the same to the pages below: those are inside the filters as well. */
function checkInheritedScopes(svc: ContentService, w: WriteRun) {
  if (!hasWriteScope(w.ctx.access)) return
  const schema = svc.schemas.get(w.ctx.project.id)
  for (const id of w.derivedIds) assertInWriteScope(schema, w.ctx, baseOf(id), Object.values(versionsOf(w.raw, id)))
  const seen = new Set<string>()
  for (const id of w.touched) {
    if (w.opts.follows?.has(baseOf(id))) continue
    const was = versionsOf(w.raw, id), now = w.get(id), from = w.raw.get(id) ?? was.published ?? was.draft
    if (!now || !from || now._type !== from._type || parentOf(from) === parentOf(now)) continue
    const children = termIndex(w.rawView, now._type).children // stored ids (either version) by the parent's base id
    const below = [...(children.get(baseOf(id)) ?? [])]
    while (below.length) {
      const b = baseOf(below.pop()!)
      if (seen.has(b)) continue
      seen.add(b)
      assertInWriteScope(schema, w.ctx, b, Object.values(versionsOf(w.raw, b)))
      below.push(...(children.get(b) ?? []))
    }
  }
}

// ------------------------------------------------------------------ apply mutations
const checkId = (id: unknown): string => {
  if (typeof id !== 'string' || !DOC_ID.test(id)) {
    throw new SepareError(400, 'invalid_id', `Invalid document id ${JSON.stringify(id)}`, { hint: 'Ids: letters, digits, "_" and "-", optional "drafts." prefix, max 128 chars' })
  }
  return id
}

/** The operand of a mutation (`{ create: {…} }`): an object, or 400 instead of a TypeError further on. */
const operand = (m: Obj, key: string): Obj => {
  const v = m[key]
  if (!isObj(v)) throw new SepareError(400, 'bad_request', `${key} must be an object`, { hint: key === 'patch' ? '{ "patch": { "id": "<id>", "set": { "title": "New title" } } }' : key === 'delete' ? '{ "delete": { "id": "<id>" } }' : `{ "${key}": { "_type": "<type>", … } }` })
  assertDepth(v, key)
  return v
}

/** Input → the document as the pipeline stores it: id and type rules, permissions, system fields, visibility, creation time. */
function documentPreparer(svc: ContentService, w: WriteRun): (input: Obj, existing?: Doc, creating?: boolean, patched?: boolean, copied?: boolean) => Doc {
  const { ctx, opts, schema, now, get, checkPerm, writeOnly, privSet, hidden, visibilityNotes } = w
  const { ds, project, access } = ctx
  /**
   * TES-455: `_visibility` belongs to the document, not to a version. A new document may bring it (not write-only
   * writers); the visibility action changes it on every version; every other write keeps the current value, and an
   * attempt to change it that way gets a warning.
   */
  const keepVisibility = (doc: Obj, id: string, def: TypeDef | undefined, existing: Doc | undefined, sibling: Doc | undefined) => {
    const asked = doc._visibility
    delete doc._visibility
    if (!hasDocumentVisibility(def)) return
    if (asked !== undefined && asked !== null && asked !== 'public' && asked !== 'private') throw invalidVisibility(asked)
    const known = !!existing || !!sibling
    if (opts.kinds.get(id) === 'visibility' || !known) {
      if (!writeOnly && (asked === 'public' || asked === 'private')) doc._visibility = asked
      return
    }
    const cur = (existing && ownVisibility(existing)) ?? (sibling && ownVisibility(sibling))
    if (cur) doc._visibility = cur
    if (asked !== undefined && (asked ?? undefined) !== cur && !visibilityNotes.some((n) => n.id === baseOf(id) && n.code === 'visibility_unchanged')) {
      visibilityNotes.push({ id: baseOf(id), code: 'visibility_unchanged', details: { visibility: cur ?? null, requested: asked },
        message: `${baseOf(id)} keeps its visibility (${cur ?? 'the type default'}): ordinary writes do not change it`,
        hint: 'Change it with the visibility action: {"actionType": "separe.action.document.visibility", "publishedId": "<id>", "visibility": "private"} on /data/actions (MCP: run_document_actions)' })
    }
  }
  /**
   * TES-482 (N1): `_template` belongs to the document and never changes after it is created: a new document may be a
   * template (not for write-only writers, and only of a type that can have templates); every other write keeps what the
   * document is. `_templateDescription` is kept on templates only (text, at most MAX_TEMPLATE_DESCRIPTION characters).
   */
  const keepTemplate = (doc: Obj, id: string, type: string, def: TypeDef | undefined, existing: Doc | undefined, sibling: Doc | undefined) => {
    const asked = doc._template
    delete doc._template
    const known = existing ?? sibling
    if (asked !== undefined && asked !== null && typeof asked !== 'boolean') throw new SepareError(400, 'invalid_template', `_template must be true or left out (got ${JSON.stringify(asked).slice(0, 40)})`, { hint: 'Make a template with create_template (POST …/templates { "from": "<page id>" }), or create a document with "_template": true' })
    let template: boolean
    if (known) {
      template = isTemplate(known)
      if (asked !== undefined && !!asked !== template && !visibilityNotes.some((n) => n.id === baseOf(id) && n.code === 'template_unchanged')) {
        visibilityNotes.push({ id: baseOf(id), code: 'template_unchanged', details: { template },
          message: `${baseOf(id)} ${template ? 'stays a template' : 'is not a template'}: a document never becomes a template or stops being one`,
          hint: template ? 'Create a page from it instead (create_document { template }), or delete the template' : 'Save a copy as a template instead (create_template { from })' })
      }
    } else {
      template = asked === true
      if (template) {
        if (writeOnly) throw forbidden('content:write')
        if (!templatesAllowed(def)) throw noTemplates(type)
      }
    }
    const description = doc._templateDescription
    delete doc._templateDescription
    if (!template) return
    doc._template = true
    if (description === undefined || description === null || description === '') return
    if (typeof description !== 'string' || description.length > MAX_TEMPLATE_DESCRIPTION) {
      throw new SepareError(400, 'invalid_template', `_templateDescription must be text of at most ${MAX_TEMPLATE_DESCRIPTION} characters`, { hint: 'One sentence on what the template is for, e.g. "Agenda, notes and action items for a team meeting"' })
    }
    doc._templateDescription = description.trim()
  }
  const keepCreatedAt = (!!opts.keepCreatedAt && can(access, 'admin', ds.name)) || !!opts.restoring // 0.29: admins only, silently ignored otherwise; TES-387: Trash restores
  const prepare = (input: Obj, existing?: Doc, creating = false, patched = false, copied = false): Doc => {
    const id = checkId(input._id ?? randomUUID())
    assertDepth(input, id)
    const type = String(input._type ?? existing?._type ?? '')
    if (!type) throw new SepareError(400, 'bad_request', `Document ${id} needs _type`)
    if (hidden(existing)) throw idNotWritable(id)
    if (existing && existing._type !== type) throw new SepareError(409, 'type_change', `Cannot change _type of ${id} from ${existing._type} to ${type}`)
    // TES-217: the other version (published ↔ draft) must have the same type and be readable. Otherwise a scoped
    // writer could plant drafts.<id> of its own type next to a hidden published document and read it back.
    if (!ASSET_TYPES.has(type)) {
      const sibling = get(isDraftId(id) ? baseOf(id) : draftOf(id))
      if (hidden(sibling)) throw idNotWritable(baseOf(id))
      if (sibling && sibling._type !== type) throw new SepareError(409, 'type_change', `Cannot change _type of ${baseOf(id)} from ${sibling._type} to ${type}`)
    }
    const def = schema.get(type)
    if (!def && !ASSET_TYPES.has(type)) {
      throw new SepareError(422, 'unknown_type', `Unknown document type "${type}"`, { hint: `Document types: ${schema.documentTypes().map((t) => t.name).join(', ') || '(none yet; create one with upsert_type)'}` })
    }
    if (def?.type === 'object') throw new SepareError(422, 'unknown_type', `"${type}" is an object type, not a document type`)
    if (def?.singleton === true && baseOf(id) !== type) throw new SepareError(422, 'singleton_id', `Singleton ${type} must have id "${type}" (or "drafts.${type}")`)
    if (isPerSite(def) && !siteIds(project.settings).includes(siteOfPerSiteId(type, id) ?? '')) { // WS-C
      throw new SepareError(422, 'singleton_id', `Per-site singleton ${type} must have id "${type}--<site>"`, { hint: `Sites: ${siteIds(project.settings).join(', ') || '(none configured)'}` })
    }
    checkPerm(id, type, creating && !existing)
    const doc: Obj = { ...clone(input) }
    for (const k of SYSTEM) delete doc[k]
    delete doc._ai // TES-560: the AI stamp is the server's (stampProvenance), never taken from the input
    if (ASSET_TYPES.has(type)) {
      if (!existing) throw new SepareError(422, 'asset_readonly', 'Asset documents are created by uploading files', { hint: 'Upload the file: POST /p/<project>/v1/assets/images/<dataset> (files: /assets/files/<dataset>), client.assets.upload(), or the MCP tool upload_asset' })
      for (const k of Object.keys(doc)) if (!ASSET_EDITABLE.has(k) || (type !== 'separe.imageAsset' && IMAGE_ASSET_ONLY.has(k))) delete doc[k]
      const kept: Obj = { ...existing }
      // TES-230: a write without hotspot/crop clears them. TES-546: the folder is cleared only by a patch's unset (a
      // createOrReplace that leaves it out keeps it, like the other metadata the asset keeps) or an explicit null.
      for (const k of patched ? ASSET_CLEARABLE : IMAGE_ASSET_ONLY) if (!(k in doc)) delete kept[k]
      const out: Obj = { ...kept, ...normalizeAssetFields(doc) } // WS-P: typed, trimmed, bounded
      if ('folder' in doc && (doc.folder == null || doc.folder === '')) delete out.folder
      return opts.media ? withOwnVisibility(out as Doc, input._visibility === 'private' ? 'private' : 'public') : out as Doc // TES-982
    }
    const sibling = get(isDraftId(id) ? baseOf(id) : draftOf(id))
    // TES-826: submissions arrive through their form (the public intake and test submissions commit on their own, a
    // write-only token is the server-side intake). A new document of a form type from anywhere else (the Studio's New,
    // an agent, an import) is for project admins only; the Trash restores what existed.
    if (def?.form && !existing && !sibling && !writeOnly && !opts.restoring && !can(access, 'admin', ds.name)) throw submissionCreateDenied(def)
    // WS-I: documents of form types created through the API get submission metadata too (submission status, filters).
    // Write-only writers can never forge it (status, IP hash, origin…).
    if (creating && !existing && def?.form?.enabled && (writeOnly || !isObj(doc._submission))) doc._submission = defaultSubmission(def, writeOnly ? 'token' : 'api', now)
    // The other version's creation time (a first publish keeps the draft's); 0.29: imports by admins may bring their own.
    keepVisibility(doc, id, def, existing, sibling)
    keepTemplate(doc, id, type, def, existing, sibling) // TES-482 (N1)
    // TES-858: without content:private-fields the stored private values stay (a copy is the server's: publish, unpublish).
    if (!copied) guardPrivateFields(access, ds.name, schema, type, doc, existing ?? sibling, patched)
    // TES-560: the content's AI stamp so far: the version's own (a new version: the other version's, whose content it
    // most likely starts from), or the one the caller's plan names (server data).
    const stamp = opts.aiBase?.has(id) ? stampOf(opts.aiBase.get(id)) : stampOf(existing ? existing._ai : sibling?._ai)
    if (stamp) doc._ai = stamp
    // TES-477: what a page inherits is server-managed: never taken from the input, recomputed below when it can change.
    delete doc._inheritedVisibility
    if (existing && privSet.inheriting.has(type) && inheritedVisibility(existing)) doc._inheritedVisibility = inheritedVisibility(existing)
    return { ...doc, _id: id, _type: type, _createdAt: existing?._createdAt ?? sibling?._createdAt ?? (keepCreatedAt ? importedCreatedAt(input._createdAt) : undefined) ?? now } as Doc
  }
  return prepare
}

/** Apply the mutations in order to the working state. */
function applyMutations(svc: ContentService, w: WriteRun, mutations: (Mutation | CopyMutation)[]) {
  const { ctx, opts, raw, now, ws, get, record, checkPerm, writeOnly, hidden } = w
  const { project } = ctx
  const prepare = documentPreparer(svc, w)
  const queryIds = (query: unknown, params: unknown): string[] => {
    // TES-450: a query that is not a string or does not parse, and params that are not an object, were a 500.
    if (typeof query !== 'string') throw new SepareError(400, 'bad_request', 'query must be a GROQ-lite string', { hint: '{ "patch": { "query": "*[_type == \\"post\\" && !defined(lang)]", "set": { "lang": "en" } } }' })
    if (params !== undefined && params !== null && !isObj(params)) throw new SepareError(400, 'bad_request', 'params must be an object of parameter name → value', { hint: '{ "query": "*[_type == $type]", "params": { "type": "post" } }' })
    let r: unknown
    try { r = runQuery(query, svc.viewFor(ctx, 'raw'), (params ?? {}) as Obj, { defaultLocale: project.settings.i18n.defaultLanguage }) } catch (e) { throw queryError(e, query) }
    const list = Array.isArray(r) ? r : r ? [r] : []
    // TES-217: the raw view has no derived _originalId; a stored one must not redirect the write to another document.
    return list.map((d) => (isObj(d) ? String(d._id) : '')).filter(Boolean)
  }

  for (const d of opts.system?.upserts ?? []) { ws.set(d._id, { ...d, _createdAt: raw.get(d._id)?._createdAt ?? d._createdAt ?? now } as Doc); record(d._id, raw.has(d._id) ? 'update' : 'create') }
  // TES-551 (security review): server-managed deletes (assets) inside an AI run need a person's approval too.
  if (!opts.dryRun && (opts.system?.deletes ?? []).some((id) => raw.has(id))) assertNotAiDestroy('delete files', { ids: (opts.system?.deletes ?? []).slice(0, 20) })
  for (const id of opts.system?.deletes ?? []) if (raw.has(id)) { ws.set(id, null); record(id, 'delete') }
  for (const m of mutations) {
    if (!isObj(m)) throw new SepareError(400, 'bad_request', 'Each mutation must be an object')
    // WS-I: write-only tokens may only `create`. Rejecting everything else up front (before any lookup or query)
    // means the answer never depends on whether a document exists.
    if (writeOnly && !('create' in m) && !('copy' in m && opts.fromActions)) {
      throw new SepareError(403, 'write_only_token', 'Write-only tokens can only create new documents', { details: { required: 'content:write' } })
    }
    if ('copy' in m) {
      if (!opts.fromActions) throw new SepareError(400, 'bad_request', 'Unknown mutation copy')
      const src = get(m.copy.from)
      if (!src) throw documentNotFound(m.copy.from)
      const existing = get(m.copy.to)
      if (existing && m.copy.ifMissing) { record(m.copy.to, 'none'); continue }
      const { _originalId: _o, ...data } = clone(src) as Obj
      // Keep the source revision so a following patch can guard with ifRevisionID (the final _rev is set on commit).
      const copied = { ...prepare({ ...data, _id: m.copy.to }, existing, false, false, true), _rev: src._rev } as Doc
      // TES-560: a copy (publish, unpublish, a draft from the published version) holds the source's content and stamp.
      const stamp = stampOf(src._ai)
      if (stamp) copied._ai = stamp
      else delete copied._ai
      stampVersion(w, copied)
      ws.set(m.copy.to, copied)
      if (!isDraftId(m.copy.to)) w.copiedFrom.set(m.copy.to, clone(src) as Doc)
      record(m.copy.to, existing ? 'update' : 'create')
    } else if ('create' in m) {
      const doc = operand(m, 'create')
      // WS-I: a write-only token must not choose ids (an existing id would answer "exists": an oracle on private data).
      if (writeOnly && doc._id !== undefined && !opts.fromActions) throw writeOnlyId()
      const id = checkId(doc._id ?? randomUUID())
      if (hidden(get(id))) throw idNotWritable(id) // TES-743 (F8)
      if (get(id)) throw new SepareError(409, 'document_exists', `Document ${id} already exists`, { hint: 'Use createOrReplace or patch' })
      ws.set(id, stampVersion(w, prepare({ ...doc, _id: id }, undefined, true), true))
      record(id, 'create')
    } else if ('createOrReplace' in m) {
      const doc = operand(m, 'createOrReplace')
      const id = checkId(doc._id)
      const existing = get(id)
      ws.set(id, stampVersion(w, prepare(doc, existing), isDraftId(id)))
      w.copiedFrom.delete(id)
      record(id, existing ? 'update' : 'create')
    } else if ('createIfNotExists' in m) {
      const doc = operand(m, 'createIfNotExists')
      const id = checkId(doc._id)
      if (hidden(get(id))) throw idNotWritable(id) // TES-743 (F8): "none" would say that the id is taken
      if (get(id)) { record(id, 'none'); continue }
      ws.set(id, stampVersion(w, prepare(doc, undefined, true), true))
      record(id, 'create')
    } else if ('patch' in m) {
      const p = operand(m, 'patch') as PatchSpec
      const ids = p.query ? queryIds(p.query, p.params) : [checkId(p.id)]
      for (const id of ids) {
        const existing = get(id)
        if (!existing || hidden(existing)) throw new SepareError(404, 'not_found', `Document ${id} not found`, { hint: isDraftId(id) ? 'Use the edit action: it creates the draft from the published version' : undefined })
        if (p.ifRevisionID && existing._rev !== p.ifRevisionID) {
          throw new SepareError(409, 'revision_mismatch', `Document ${id} has changed (rev ${existing._rev})`, { details: { current: existing._rev, expected: p.ifRevisionID }, hint: REVISION_HINT })
        }
        checkPerm(id, existing._type)
        checkIfMatch(id, existing, p.ifMatch) // TES-434: per-field preconditions (409 field_conflict, with the current values: after the permission check)
        // 0.44 (TES-421): a path into a localized value stored in its old shape (`seo.metaTitle.sk` while seo.metaTitle
        // is one string, or a document created earlier in this transaction) works on the normalized document.
        let next: Obj
        const ops = localizedSet(p, existing, svc.normalizeCtx(project)) // TES-519: a plain value is the default-locale value
        try { next = applyPatch(clone(existing), ops) } catch (e) {
          if (!(e instanceof SepareError) || e.code !== 'invalid_path') throw e
          next = applyPatch(normalizeDocument(clone(existing) as Obj, svc.normalizeCtx(project)), ops)
        }
        if (p.query) w.queryPatched.add(id) // TES-560
        w.copiedFrom.delete(id)
        ws.set(id, stampVersion(w, prepare({ ...next, _id: id, _type: existing._type }, existing, false, true), true))
        record(id, 'update')
      }
    } else if ('delete' in m) {
      const del = operand(m, 'delete') as { id?: string; query?: string; params?: Obj }
      const ids = del.query ? queryIds(del.query, del.params) : [checkId(del.id)]
      for (const id of ids) {
        const existing = get(id)
        if (!existing) { record(id, 'none'); continue }
        if (hidden(existing)) throw new SepareError(404, 'not_found', `Document ${id} not found`)
        checkPerm(id, existing._type)
        // TES-551 (M2): the fixed floor of AI agents, here as well as in the runtime: inside an AI run's tool call a
        // document (or asset) is deleted only when a person approved that very call. Publishing (the draft goes),
        // unpublishing (the content stays as a draft) and discarding a draft are not deletes of a document.
        const run = aiCall()
        const lifecycle = AI_LIFECYCLE.has(opts.kinds.get(id) ?? '') || (opts.kinds.get(id) === 'discard' && isDraftId(id) && !!get(baseOf(id)))
        if (run && !run.floorApproved && !opts.dryRun && !lifecycle) {
          throw new SepareError(403, 'ai_floor', `An AI agent cannot delete ${id} without a person's approval`, { details: { id, runId: run.runId, floor: 'delete' },
            hint: 'Deleting documents always waits for a person: the run holds the call in the Inbox (kind ai_call) and runs it once someone approves it' })
        }
        if (!lifecycle && raw.has(id)) w.dropped.add(id)
        ws.set(id, null)
        record(id, 'delete')
      }
    } else {
      throw new SepareError(400, 'bad_request', `Unknown mutation ${Object.keys(m)[0]}`, { hint: 'create | createOrReplace | createIfNotExists | patch | delete' })
    }
  }
}

// ------------------------------------------------------------------ finalize
/** Defaults, normalization, system fields, publishing dates and the plugins' beforeWrite for every touched document. */
function finalize(svc: ContentService, w: WriteRun) {
  const { ctx, opts, raw, schema, txId, now, ws, touched, all, warnings, upserts, deletes } = w
  const { project } = ctx
  const nctx = { ...svc.normalizeCtx(project), resolveTerm: schema.taxonomies().length ? termResolver(all, project.settings.i18n.defaultLanguage) : undefined }
  for (const id of touched) {
    let d = ws.get(id)
    if (d === null || d === undefined) {
      if (raw.has(id)) {
        // WS-A: plugins may veto deletes (the return value is ignored).
        if (svc.hooks?.beforeWrite && !ASSET_TYPES.has(raw.get(id)!._type)) svc.hooks.beforeWrite(ctx, { id, operation: 'delete', doc: null, previous: raw.get(id)!, dryRun: !!opts.dryRun })
        deletes.push(id)
      }
      continue
    }
    if (!ASSET_TYPES.has(d._type)) {
      applyDefaults(d, nctx, { initialValues: false })
      const zoneless = zonelessDates(d) // TES-750: before the normalization turns them into UTC
      const { notes } = collectMarkdownNotes(() => normalizeDocument(d!, nctx))
      const notesOf = [...(notes.length ? markdownWarnings(d, notes) : []), ...zonelessWarnings(d, zoneless)]
      if (notesOf.length) w.markdownNotes.set(id, notesOf)
      if (opts.versions?.has(id) || opts.restoring || opts.kinds.get(id) === 'restore') returnToWebsite(d, schema.get(d._type), siteIds(project.settings), raw) // TES-960
      normalizeSystemFields(d, schema.get(d._type), { defaultLocale: project.settings.i18n.defaultLanguage, sites: siteIds(project.settings) }) // WS-C
      // 0.29: the type's publishing dates (options.dates) on the published document of a publish.
      if (!isDraftId(id) && opts.kinds.get(id) === 'publish') {
        const future = applyPublishDates(d, schema.get(d._type), now, !!opts.minorIds?.has(id))
        if (future) warnings.push({ id, code: 'published_date_in_future', message: `${id} is published now, but its published date (${future}) is in the future`,
          hint: 'To publish it at that time, schedule it instead: POST /schedules/<dataset> {"documentId", "at"} or the MCP tool schedule_document' })
      }
      // WS-A: plugin beforeWrite hooks may modify (system fields are restored) or reject the document.
      if (svc.hooks?.beforeWrite) {
        if (w.refuseUnknown) (w.preHook ??= new Map()).set(id, clone(d)) // TES-709
        const vis = d._visibility
        const inh = d._inheritedVisibility
        const tmpl = d._template, tmplDesc = d._templateDescription // TES-482: nor whether it is a template
        const ai = d._ai // TES-560: nor the AI stamp
        const r = svc.hooks.beforeWrite(ctx, { id, operation: raw.has(id) ? 'update' : 'create', doc: d, previous: raw.get(id) ?? null, dryRun: !!opts.dryRun })
        const next = (r ?? d) as Doc
        d = { ...next, _id: id, _type: d._type, _createdAt: d._createdAt } as Doc
        if (vis === undefined) delete d._visibility // TES-455: plugins cannot change who may read a document
        else d._visibility = vis
        if (inh === undefined) delete d._inheritedVisibility
        else d._inheritedVisibility = inh
        if (tmpl === undefined) delete d._template
        else d._template = tmpl
        if (tmplDesc === undefined) delete d._templateDescription
        else d._templateDescription = tmplDesc
        if (ai === undefined) delete d._ai
        else d._ai = ai
        normalizeDocument(d, nctx)
        normalizeSystemFields(d, schema.get(d._type), { defaultLocale: project.settings.i18n.defaultLanguage, sites: siteIds(project.settings) }) // WS-C
      }
    }
    d._rev = txId
    d._updatedAt = now
    ws.set(id, d)
    upserts.push(d)
  }
}

/**
 * TES-960: content stored before the project had sites comes back (a release version, the Trash, an older revision). It
 * names no website: it goes where the document is now, or to the first website, which is where it was. A new document
 * without `_sites` is another matter: it goes to every website (normalizeSystemFields).
 */
export function returnToWebsite(d: Doc, type: TypeDef | undefined, sites: string[], raw: ReadonlyMap<string, Doc>) {
  if (!sites.length || !isSiteScoped(type) || isPerSite(type) || (d._sites !== undefined && d._sites !== null)) return
  const id = baseOf(d._id)
  const now = [raw.get(id), raw.get(draftOf(id))].find((x) => Array.isArray(x?._sites) && x._sites.length)
  d._sites = now ? [...(now._sites as string[])] : [sites[0]]
}

/**
 * TES-744: the warnings of the Markdown a write converted into blocks but could not turn into a block of its own (a
 * table without a table member, an image, raw HTML, …): `markdown_flattened` at the block's path, in dry runs too.
 */
const FLATTENED: Record<string, string> = { 'code block': 'A fenced code block', table: 'A table', image: 'An image', 'horizontal rule': 'A horizontal rule', html: 'Raw HTML',
  footnote: 'A footnote', 'link reference': 'A link reference definition', shortcode: 'A shortcode' }
function markdownWarnings(doc: Doc, notes: MarkdownNote[]): ValidationIssue[] {
  const where = new Map<object, { p: string; k: string }>()
  const walk = (v: unknown, p: string, k: string, depth: number) => {
    if (depth > 64 || !v || typeof v !== 'object') return
    where.set(v as object, { p, k })
    if (Array.isArray(v)) v.forEach((x, i) => { const key = isObj(x) && typeof x._key === 'string' ? x._key : undefined; walk(x, `${p}[${i}]`, key ? `${k}[_key=="${key}"]` : `${k}[${i}]`, depth + 1) })
    else for (const [name, x] of Object.entries(v)) if (!name.startsWith('_')) walk(x, p ? `${p}.${name}` : name, k ? `${k}.${name}` : name, depth + 1)
  }
  walk(doc, '', '', 0)
  return notes.flatMap((n) => {
    const at = where.get(n.block)
    if (!at) return []
    return [{ path: at.p, keyedPath: at.k, code: 'markdown_flattened', level: 'warning' as const,
      message: `${FLATTENED[n.construct] ?? n.construct} in the Markdown was stored as text in this block`,
      hint: n.hint, received: n.construct }]
  })
}

// ------------------------------------------------------------------ unchanged edits
/**
 * 2026-12-02: an edit that leaves the document as it was (a field set to the value it holds) writes nothing: no draft
 * copied from the published version, no revision, no webhook; the result says operation "none". Compared after
 * normalization, without the system fields and the AI stamp.
 */
const NOT_CONTENT = new Set(['_id', '_rev', '_createdAt', '_updatedAt', '_originalId', '_ai'])
const content = (d: Obj) => stableStringify(Object.fromEntries(Object.entries(d).filter(([k]) => !NOT_CONTENT.has(k))))
function dropUnchangedEdits(w: WriteRun) {
  const ids = w.opts.editIds
  if (!ids?.size) return
  for (let i = w.upserts.length - 1; i >= 0; i--) {
    const d = w.upserts[i]
    if (!ids.has(d._id) || w.opts.kinds.has(d._id)) continue
    const before = w.raw.get(d._id) ?? w.raw.get(baseOf(d._id))
    if (!before || content(before) !== content(d)) continue
    w.upserts.splice(i, 1)
    w.ws.delete(d._id)
    w.touched.delete(d._id)
    w.results.delete(d._id) // as an empty patch answers (TES-528): the document as it is, operation "none"
    w.results.set(String(before._id), 'none')
  }
}

// ------------------------------------------------------------------ translation sync
/** WS-K 0.5 (TES-247): translation sync (copy fields of `translationSync` types follow the source document). */
function syncTranslated(svc: ContentService, w: WriteRun) {
  const { schema, txId, now, ws, get, record, checkPerm, ofTypeAll, upserts, syncIds } = w
  for (const d of syncTranslations({ schema, upserts, get, ofType: ofTypeAll })) {
    checkPerm(d._id, d._type)
    d._rev = txId
    d._updatedAt = now
    ws.set(d._id, d)
    upserts.push(d)
    record(d._id, 'update')
    syncIds.add(d._id)
  }
}

// ------------------------------------------------------------------ inherited visibility
/**
 * TES-477: visibility inherited down page trees. When this write creates, deletes or moves a page of a tree type
 * with per-document visibility, or changes a page's own visibility, the pages whose inherited visibility is now
 * different are written in the same transaction (every version; history kind "visibility"; the usual events). They
 * are not edits: no validation, no plugin hooks, `_updatedAt` stays. Also notes the documents whose effective
 * visibility the write changes.
 */
function inheritVisibility(svc: ContentService, w: WriteRun) {
  const { raw, txId, ws, get, record, touched, privSet, rawView, upserts, derivedIds, visChanges } = w
  if (privSet.inheriting.size) {
    // TES-509: the pages a create, delete or move (or a page's own switch) can change are that page and the pages
    // below it, in the tree as the write leaves it: those are resolved, not the whole type.
    const roots = new Map<string, Set<string>>()
    const root = (t: string, id: string) => {
      let set = roots.get(t)
      if (!set) roots.set(t, (set = new Set()))
      set.add(baseOf(id))
    }
    for (const id of touched) {
      const before = raw.get(id), after = ws.get(id) ?? undefined
      // Security (review of 0.80): the type before and the type after count apart. A page deleted and its id created
      // again as another type in the same write was judged by the new type only, so its children kept what they had
      // inherited from it (a private type's children stayed public).
      const was = before && privSet.inheriting.has(before._type) ? before._type : undefined
      const is = after && privSet.inheriting.has(after._type) ? after._type : undefined
      if (was && was !== is) root(was, id) // the page left this tree: it is gone from it
      if (!is) continue
      if (was !== is || parentOf(before!) !== parentOf(after!) || ownVisibility(before!) !== ownVisibility(after!) || inheritedVisibility(before!) !== inheritedVisibility(after!)) root(is, id)
    }
    for (const [t, set] of roots) {
      const ofType = (id: string) => { const d = get(id); return d && d._type === t ? d : undefined }
      // Children by parent: the stored tree (one index per store generation), with this write's versions instead.
      const stored = termIndex(rawView, t).children
      const written = new Map<string, string[]>()
      for (const [id, d] of ws) {
        const p = d && d._type === t ? parentOf(d) : null
        if (p) { const l = written.get(p); if (l) l.push(id); else written.set(p, [id]) }
      }
      const children = (b: string) => [...(stored.get(b) ?? []).filter((id) => !ws.has(id)), ...(written.get(b) ?? [])]
      for (const next of staleInheritedBelow(set, ofType, children, privSet.perDocument.get(t)!)) {
        const mine = ws.get(next._id)
        if (mine && touched.has(next._id)) { // already part of this write: the stored object is the one in `upserts`
          if (inheritedVisibility(next)) mine._inheritedVisibility = inheritedVisibility(next)
          else delete mine._inheritedVisibility
          continue
        }
        next._rev = txId
        ws.set(next._id, next)
        upserts.push(next)
        record(next._id, 'update')
        derivedIds.add(next._id)
      }
    }
  }
  if (privSet.perDocument.size) {
    const seen = new Set<string>()
    const isPrivateAt = (at: (id: string) => Doc | undefined, b: string) => { const d = at(b) ?? at(draftOf(b)); return d ? isPrivateDoc(d, privSet) : undefined }
    for (const id of touched) {
      const b = baseOf(id)
      if (seen.has(b)) continue
      seen.add(b)
      const t = (get(id) ?? raw.get(id))?._type
      if (!t || !privSet.perDocument.has(t)) continue
      const was = isPrivateAt((x) => raw.get(x), b), now = isPrivateAt(get, b)
      if (was !== undefined && now !== undefined && was !== now) visChanges.push({ id: b, to: now ? 'private' : 'public' })
    }
  }
}

// ------------------------------------------------------------------ TES-982: files follow their folders
/**
 * The assets of this write with what their folder says (the commit stamps them again), so dry runs show it. Making a
 * private file public needs content:publish; a write that did not come from the media library is refused outright.
 */
function followFolders(svc: ContentService, w: WriteRun) {
  if (!w.upserts.some((d) => isLibraryFile(d))) return
  stampAssets(w.upserts, () => privateFolders(svc.admin.db, w.ctx.ds.id), (id) => w.raw.get(id))
  const opened: string[] = []
  for (const d of w.upserts) {
    if (!isLibraryFile(d)) continue
    w.ws.set(d._id, d)
    if (opensFile(w.raw.get(d._id), d)) opened.push(d._id)
  }
  assertMayOpen(w.ctx, opened)
  if (opened.length && !w.opts.media) {
    throw new SepareError(409, 'media_visibility_api_only', `This change would make ${opened.length === 1 ? 'a private file' : `${opened.length} private files`} public`, {
      details: { files: opened.slice(0, 20), count: opened.length },
      hint: 'Move files out of a private folder in the media library: POST /assets/<dataset>/bulk { "action": "update", "ids": [...], "folder": "root" }, or the MCP tool update_assets. A dry run says what becomes public',
    })
  }
}

// ------------------------------------------------------------------ embargo
/**
 * TES-559: no published version this write stores may hold an embargo time in the future (options.embargo, 409
 * embargoed). After the write's own changes (translations that follow, pages that inherit visibility, normalized
 * values), before validation, and in dry runs too: a dry run of a release or a schedule is checked as of its publish
 * time (opts.embargoAt). The store commit checks again (src/content/gate.ts).
 */
function checkEmbargo(w: WriteRun) {
  const at = w.opts.dryRun && w.opts.embargoAt ? Date.parse(w.opts.embargoAt) : Date.now()
  assertNotEmbargoed((t) => w.schema.get(t), w.upserts, (id) => w.raw.get(id), Number.isFinite(at) ? at : Date.now())
}

// ------------------------------------------------------------------ AI provenance
/** TES-560: who this write is, as far as AI provenance goes (src/ai/provenance.ts); once per write. */
function writerOf(w: WriteRun): Writer {
  if (w.writer) return w.writer
  const { ctx, opts } = w
  const tag = writeTag(ctx.access, opts.agent)
  const ai = isAiTag(tag) || isAiPrincipal(ctx.access)
  const approval = ai ? approvalFor(tag) : null
  if (approval) w.approvedBy = approval.userId
  // TES-551 (M3, security review 3): an AI write of a tainted run (or of a call that read untrusted input itself) marks
  // the content untrusted until a person reviews it. TES-935: one that read private content of the project's members
  // marks it internal: it may go live, and a run that reads it still sends nothing out without a person.
  const read = readTracker()
  const untrusted = ai && (aiCall()?.taint === 'outside' || !!read?.touched)
  const internal = ai && !untrusted && (aiCall()?.taint === 'team' || !!read?.team.size)
  return (w.writer = { ai, person: !ai && isPerson(ctx.access), approved: !!approval, heldAt: approval?.heldAt, untrusted, internal })
}

/**
 * TES-560: the AI stamp of one version as a mutation leaves it, from what the write is (an AI agent, a person, someone
 * else; a change a person approved) and what the mutation does (a content change, a publish, a review). Stamped at
 * each mutation, so a copy later in the same write (an edit and a publish in one transaction) carries the stamp of
 * the content it copies.
 */
function stampVersion(w: WriteRun, d: Doc, content = false): Doc {
  if (ASSET_TYPES.has(d._type)) return d
  const { opts, raw, now } = w
  const writer = writerOf(w)
  const b = baseOf(d._id)
  // A published version that comes back from the Trash is published again (a person's restore reviews it). `content`:
  // the mutation writes content (a create, a patch, a draft replaced), even when its id's revision kind is a publish (an
  // edit and a publish of the same draft in one request): it is an edit as far as the stamp goes.
  let kind = opts.restoring && !isDraftId(d._id) ? 'publish' : opts.kinds.get(d._id) ?? 'edit'
  if (content && (kind === 'publish' || kind === 'unpublish')) kind = 'edit'
  const base = stampOf(d._ai)
  if (isStaleApproval(base, writer, kind)) throw approvalStale(b, base!, writer.heldAt!)
  const next = nextStamp(base, writer, { kind, created: !raw.has(b) && !raw.has(draftOf(b)), now, restoring: !!opts.restoring,
    personEdit: !!opts.personEdits && !w.queryPatched.has(d._id) && !opts.notReview && !opts.notReviewIds?.has(d._id) })
  if (next) d._ai = next
  else delete d._ai
  return d
}

/**
 * TES-560: the type rule `ai.requireHumanReview`: no published version may newly hold AI-written content that no person
 * reviewed. Every publish path (actions, mutations of published ids, releases, schedules, automations, bulk actions,
 * MCP, agent runs) writes through here, so they all meet the same check.
 */
function stampProvenance(w: WriteRun) {
  const { raw, schema, upserts } = w
  for (const d of upserts) {
    if (isDraftId(d._id) || ASSET_TYPES.has(d._type)) continue
    const s = stampOf(d._ai)
    if (!s || s.reviewedAt) continue
    // TES-551 (M3): untrusted AI content (a tainted run wrote it) is never published unreviewed, whatever the type says.
    if (s.untrusted) {
      const was = stampOf(raw.get(d._id)?._ai)
      if (!(was?.untrusted && !was.reviewedAt && was.writtenAt === s.writtenAt)) throw untrustedContent(d._id, d._type, s)
      continue
    }
    if (!requiresHumanReview(schema.get(d._type))) continue
    // What was published already is not published again: a write that leaves the same unreviewed AI content in place
    // (a field an automation sets, a page that inherits visibility) passes; the rule may be newer than the content.
    const before = stampOf(raw.get(d._id)?._ai)
    if (before && !before.reviewedAt && before.writtenAt === s.writtenAt) continue
    throw humanReviewRequired(d._id, d._type, s)
  }
}

// ------------------------------------------------------------------ validate
/** Validate what the write stores: drafts save even when invalid unless strict, published documents must be valid. */
function validate(svc: ContentService, w: WriteRun) {
  const { ctx, opts, raw, schema, ws, get, writeOnly, privSet, rawView, all, ofType, upserts, derivedIds, validation } = w
  const { ds, project } = ctx
  // TES-482 (N1): the pages of a template stay among templates, and a page never sits under a template (it would be
  // listed under a parent nobody sees, and a copy of the template would not take it along).
  for (const d of upserts) {
    if (ASSET_TYPES.has(d._type) || !isObj(schema.get(d._type)?.tree)) continue
    const p = parentOf(d)
    const parent = p ? get(draftOf(p)) ?? get(p) : undefined
    if (parent && isTemplate(parent) !== isTemplate(d)) {
      throw new SepareError(422, 'template_parent', isTemplate(d) ? `Template ${baseOf(d._id)} cannot sit under the page ${p}` : `Page ${baseOf(d._id)} cannot sit under the template ${p}`, {
        details: { id: baseOf(d._id), parent: p, template: isTemplate(d) },
        hint: isTemplate(d) ? 'A template\'s pages sit under the template; its root page has no parent' : 'Pick a parent page that is not a template, or create the page from the template instead (create_document { template })' })
    }
  }

  const failures: { id: string; result: ValidationResult }[] = []
  // WS-I: a write-only writer validates against the public world plus its own writes, so reference/unique
  // checks cannot be used to probe for private documents.
  const lookupFor = writeOnly ? (id: string) => { const d = get(id); return d && (ws.has(id) || !isPrivateDoc(d, privSet)) ? d : undefined } : get
  const allFor = writeOnly ? function* () { for (const d of all()) if (ws.has(d._id) || !isPrivateDoc(d, privSet)) yield d } : all
  // WS-X: committed documents with the value from the maintained index, minus rewritten ids, plus the write set.
  const candidates = (type: string, path: string, value: unknown): Iterable<Doc> | null => {
    const committed = svc.uniqueCandidates(ds, rawView, type, path, value)
    if (!committed) return null
    return (function* () {
      for (const d of committed) if (!ws.has(d._id) && (!writeOnly || !isPrivateDoc(d, privSet))) yield d
      for (const d of ws.values()) if (d && d._type === type) yield d
    })()
  }
  const viewsOf = writeOnly ? undefined : ds // TES-522: linked views name a saved view of the dataset
  const vctxs = { pub: svc.validationContext(project, schema, lookupFor, allFor, true, ofType, candidates, viewsOf), draft: svc.validationContext(project, schema, lookupFor, allFor, false, ofType, candidates, viewsOf) }
  if (w.refuseUnknown) { vctxs.pub.expectedFields = true; vctxs.draft.expectedFields = true } // TES-709: the field names for the hint
  const refused: RefusedField[] = []
  for (const d of upserts) {
    if (ASSET_TYPES.has(d._type) || derivedIds.has(d._id)) continue
    const forPublish = !isDraftId(d._id)
    const vctx = forPublish ? vctxs.pub : vctxs.draft
    // TES-482 (N1): a template is validated with its placeholders ("@today", "@me", "$parent") as sample values.
    let r = validateDocument(d, schema, vctx) // TES-482: a template's placeholders count as filled in (validateDocument), whoever writes it
    const flattened = w.markdownNotes.get(d._id) // TES-744
    if (flattened) r.warnings.push(...flattened)
    validation.set(d._id, r)
    // TES-982: a private file the caller may not see counts as missing for it, in the answer and for what blocks the
    // write; the stored result says how the document is.
    const unseen = svc.unseenFiles(ctx, d)?.missing
    if (unseen?.size) w.answers.set(d._id, (r = validateDocument(d, schema, { ...vctx, lookup: (id) => (unseen.has(id) ? undefined : vctx.lookup(id)) })))
    if (w.refuseUnknown && !w.syncIds.has(d._id)) { // TES-709: a translation that follows its source is not the caller's write
      const own = refuseUnknownFields(w, d, r, vctx)
      if (opts.strict || forPublish) refused.push(...own)
    }
    // Drafts save even when invalid (editors save partial work) unless strict; published docs must always be valid.
    if (!r.valid && (opts.strict || forPublish)) {
      // TES-514: a clean-up only removes or resets values. A published version that was invalid before (a field made
      // required after it was published, say) may still be cleaned, as long as no error appears at a path that had
      // none: the error that was there stays, or one error replaces another (a reset wrong-type value of a required
      // field becomes "required"). The document is not worse, and the stray data is gone.
      const prev = opts.notWorse ? raw.get(d._id) : undefined
      if (prev) {
        const had = new Set(validateDocument(prev, schema, vctx).errors.map((e) => e.keyedPath))
        if (r.errors.every((e) => had.has(e.keyedPath))) continue
      }
      failures.push({ id: d._id, result: r })
    }
  }
  if (refused.length && !opts.report) throw fieldNotInSchema(refused)
  if (failures.length && !opts.report) {
    const f = failures[0]
    throw new SepareError(422, 'validation_failed', `${f.id} has ${f.result.errors.length} error(s)` + (failures.length > 1 ? ` (+${failures.length - 1} more documents)` : ''), {
      details: failures.flatMap((x) => x.result.errors.map((e) => ({ documentId: x.id, ...e }))),
      hint: failures.some((x) => !isDraftId(x.id)) ? 'Published documents must be valid. Fix the draft, then publish.' : 'Fix the listed paths (keyedPath works in patch set/unset).',
    })
  }
}

// ------------------------------------------------------------------ integrity
/** What the write must not break: page trees, references to published documents, translation groups, published URLs. */
function checkIntegrity(svc: ContentService, w: WriteRun) {
  const { ctx, opts, raw, schema, get, all, ofType, upserts, deletes } = w
  const { ds } = ctx
  // Reference integrity for published documents.
  if (!opts.force) {
    // 0.37 (K1): deleting a tree page would orphan its child pages.
    const parents = treeBlockers(schema, deletes, (x) => raw.get(x), (x) => !!get(x), ofType)
    if (parents.length) {
      const p = parents[0]
      const shown = p.children.filter((c) => svc.canRead(ctx, get(c) ?? get(draftOf(c))))
      const hidden = p.children.length - shown.length
      throw new SepareError(409, 'page_has_children', `${p.id} has ${p.children.length} child page(s): ${[...shown.slice(0, 5), ...(hidden ? [`${hidden} outside your role`] : [])].join(', ')}`, {
        details: { id: p.id, type: p.type, children: shown, ...(hidden ? { hiddenChildren: hidden } : {}) },
        hint: `Move the child pages first (move_page, or POST /p/<project>/v1/tree/${ds.name}/${p.type}/move), delete them in the same request, or delete with the children moved up one level: POST /p/<project>/v1/tree/${ds.name}/${p.type}/delete {"id": "${p.id}", "children": "reparent"}`,
      })
    }
    for (const id of deletes) {
      if (isDraftId(id)) continue
      const blockers = [...new Set([...svc.referrers(ds, id), ...upserts.filter((u) => collectRefs(u).some((r) => r.id === id && !r.weak)).map((u) => u._id)])]
        .filter((src) => !isDraftId(src) && !deletes.includes(src) && baseOf(src) !== id)
        .filter((src) => { const d = get(src); return d ? collectRefs(d).some((r) => r.id === id && !r.weak) : false })
      if (blockers.length) {
        // Scoped principals only learn ids they may read; the rest is a count.
        const shown = blockers.filter((src) => svc.canRead(ctx, get(src)))
        const others = blockers.length - shown.length
        throw new SepareError(409, 'reference_integrity', `${id} is referenced by published document(s): ${[...shown.slice(0, 5), ...(others ? [`${others} document(s) outside your role`] : [])].join(', ')}`, {
          details: { referencedBy: shown, ...(others ? { hiddenReferrers: others } : {}) }, hint: 'Remove the references first, unpublish the referencing documents in the same request, or pass force',
        })
      }
    }
    // WS-C: deleting a source document would orphan its translations.
    const orphans = translationBlockers(deletes, (x) => !!get(x), all())
    if (orphans.length) {
      throw new SepareError(409, 'translation_integrity', `${orphans[0].id} has translations: ${orphans[0].translations.slice(0, 5).join(', ')}`, {
        details: { translations: orphans }, hint: 'Delete the translations in the same request, re-point their _translationOf, or pass force',
      })
    }
  }

  svc.routes?.checkWrite(ctx, { upserts, deletes }) // WS-K: 409 path_conflict when a published URL is taken
}

// ------------------------------------------------------------------ review
/**
 * TES-584: what a review rule covers goes live only with an approval of exactly that content (409 review_required). After
 * validation, so what is broken is said first, and in dry runs too; a report lists it with each document's errors. Pages
 * that inherit visibility and translations that follow their source change with what was approved. TES-973: a published
 * version the write removes is checked the same way, by what is left of the document: a draft (unpublished) or nothing.
 */
function checkReview(svc: ContentService, w: WriteRun) {
  if (!svc.reviews) return
  const { ctx, opts, raw } = w
  const versions: PublishedVersion[] = w.upserts.filter((d) => !isDraftId(d._id) && !ASSET_TYPES.has(d._type) && !w.derivedIds.has(d._id) && !w.syncIds.has(d._id)).map((d) => {
    const from = w.copiedFrom.get(d._id)
    const version = opts.versions?.get(d._id)
    return { id: d._id, type: d._type, before: raw.get(d._id), after: d, source: from ?? version ?? d, draft: !!from, direct: !from && !version }
  })
  for (const id of w.deletes) {
    const was = isDraftId(id) ? undefined : raw.get(id)
    if (was && !ASSET_TYPES.has(was._type)) versions.push(takenDown(was, w.get(draftOf(id)) ? 'unpublish' : 'delete'))
  }
  // An id deleted and created again as another type: the document that was published is gone.
  for (const d of w.upserts) { const was = isDraftId(d._id) ? undefined : raw.get(d._id); if (was && was._type !== d._type && !ASSET_TYPES.has(was._type)) versions.push(takenDown(was, 'delete')) }
  const r = (w.review = svc.reviews.check(ctx, versions, { review: opts.notWorse ? { exempt: true } : opts.review, restoring: opts.restoring, dryRun: opts.dryRun, agent: opts.agent }))
  if (!r.error) return
  if (!opts.report) throw r.error
  for (const m of r.missing) {
    const v = w.validation.get(m.id) ?? { valid: true, errors: [], warnings: [] }
    w.validation.set(m.id, { ...v, valid: false, errors: [...v.errors, { path: '', keyedPath: '', code: r.error.code, level: 'error', message: m.action ? `${m.id} is ${m.action === 'delete' ? 'deleted' : 'unpublished'} only after a review` : `${m.id} is published only after a review`, hint: r.error.hint }] } as ValidationResult)
  }
}

// ------------------------------------------------------------------ commit
/** Store the write with its history, Trash entries and events, and answer the caller. */
function commit(svc: ContentService, w: WriteRun, mutations: (Mutation | CopyMutation)[]): WriteResult {
  const { ctx, opts, raw, schema, txId, ws, get, results, touched, writeOnly, privSet, hidden, warnings, visibilityNotes, upserts, deletes, syncIds, derivedIds, visChanges, validation } = w
  const { project, access } = ctx
  const kinds = new Map(opts.kinds)
  for (const id of syncIds) if (!kinds.has(id)) kinds.set(id, 'sync') // not a content edit: keeps "outdated" honest
  for (const id of derivedIds) if (!kinds.has(id)) kinds.set(id, 'visibility') // TES-477
  const visibilityChanges = visChanges.length ? {
    toPrivate: visChanges.filter((c) => c.to === 'private').length, toPublic: visChanges.filter((c) => c.to === 'public').length,
    ids: visChanges.slice(0, 200).map((c) => c.id), ...(svc.files ? { files: svc.files.plan(ctx, visChanges, get) } : {}),
  } : undefined
  for (const id of touched) if (!kinds.has(id)) kinds.set(id, ws.get(id) === null ? 'delete' : 'edit')
  const tag = writeTag(access, opts.agent) // TES-560: the assistant's route calls record their agent too
  const write: PreparedWrite = { reviewed: { sources: w.review?.sources, record: w.review?.record }, transactionId: txId, author: access.author, upserts, deletes, validation, mutations, kinds, schemaVersion: schema.version, agent: tag && w.approvedBy ? { ...tag, approvedBy: w.approvedBy } : tag, // TES-560
    ...(opts.copiedIds?.size ? { copied: opts.copiedIds } : {}), ...(opts.quietEmails ? { quietEmails: true } : {}), ...(opts.mentionsBy ? { mentionsBy: opts.mentionsBy } : {}) } // TES-482 (N3)
  if (!opts.dryRun && (upserts.length || deletes.length)) {
    // 0.40 (TES-387): documents this write deletes completely go to the Trash (with their last versions).
    if (deletes.length && !opts.system) {
      const trash = trashEntries({ schema, locale: project.settings.i18n.defaultLanguage, deletes, before: (x) => raw.get(x), exists: (x) => !!get(x), upserts })
      if (trash.length) write.trash = trash
    }
    const before = new Map(deletes.map((id) => [id, raw.get(id)]))
    write.previous = new Map([...upserts.map((d) => [d._id, raw.get(d._id) ?? null] as const), ...deletes.map((id) => [id, raw.get(id) ?? null] as const)]) // WS-A: for commit listeners
    // Lifecycle events are known before the commit, so the webhooks listener can run inside its transaction (TES-147).
    const deleted = new Set(deletes)
    const draftAfter = (id: string) => upserts.some((d) => d._id === draftOf(id)) || (raw.has(draftOf(id)) && !deleted.has(draftOf(id)))
    const events: CommitEvent[] = []
    for (const d of upserts) if (!isDraftId(d._id) && !ASSET_TYPES.has(d._type)) events.push({ op: 'published', doc: d, transactionId: txId, before: raw.get(d._id) ?? null })
    for (const id of deletes) {
      if (isDraftId(id)) continue
      const prev = before.get(id) ?? ({ _id: id, _type: 'unknown' } as Doc)
      if (ASSET_TYPES.has(prev._type)) continue // TES-450: asset documents never fire webhooks (like uploads and the media routes)
      events.push({ op: draftAfter(id) ? 'unpublished' : 'deleted', doc: prev, transactionId: txId, before: before.get(id) ?? null })
    }
    // WS-I: commits that only touch private documents do not change what anonymous readers see, so they keep the
    // public ETag (no cache churn, and no side channel revealing that a form was submitted).
    // TES-455: a published document that changes visibility is a public change in both directions.
    const isPublic = (d: Doc | undefined) => !d || !isPrivateDoc(d, privSet)
    const wasPublic = (id: string) => { const prev = write.previous?.get(id); return !!prev && !isPrivateDoc(prev, privSet) }
    const publicChange = upserts.some((d) => !isDraftId(d._id) && (isPublic(d) || wasPublic(d._id))) || deletes.some((id) => !isDraftId(id) && isPublic(before.get(id)))
    // TES-477: files follow a visibility change, as a durable job of the same transaction.
    // TES-556: copies of a restricted document (duplicates, translations, pages from a template) stay restricted.
    const copies = svc.sharing?.any(ctx.project.id) && opts.contentFrom
      ? [...opts.contentFrom].filter(([id]) => isDraftId(id) && !raw.has(id) && !raw.has(baseOf(id)) && upserts.some((d) => d._id === id)).map(([id, from]) => ({ to: baseOf(id), from: from as Doc, doc: upserts.find((d) => d._id === id) }))
      : []
    const inTransaction = copies.length ? () => { opts.inTransaction?.(); svc.sharing!.copy(ctx, copies) } : opts.inTransaction
    svc.commit(ctx, write, { events, visibility: visChanges, inTransaction, publicChange, writeScope: 'checked' })
    w.review?.afterCommit?.()
  }
  // TES-858: what comes back is what the caller may read: no private field values without content:private-fields.
  const redact = <T extends object>(d: T): T => redactFor(ctx.access, ctx.ds.name, w.schema, d)
  const typeOf = new Map(upserts.map((d) => [d._id, d._type]))
  const issues = (id: string, list: ValidationIssue[]) => redactIssues(ctx.access, ctx.ds.name, w.schema, typeOf.get(id), list)
  return {
    transactionId: txId,
    dryRun: !!opts.dryRun,
    results: [...results].map(([id, operation]) => ({ id, operation })),
    validation: [...validation].map(([id, stored]) => [id, w.answers.get(id) ?? stored] as const).map(([id, r]) => ({ id, valid: r.valid, errors: issues(id, r.errors), warnings: issues(id, r.warnings) })),
    // WS-I: write-only never gets bodies back. TES-450: documents the write changed on its own (translations that
    // follow their source, pages that inherit visibility) come back only when the caller may read them.
    documents: (opts.returnDocuments || opts.dryRun) && !writeOnly ? upserts.filter((d) => !(syncIds.has(d._id) || derivedIds.has(d._id)) || !hidden(d)).map(redact) : undefined,
    ...(warnings.length || visibilityNotes.length ? { warnings: [...warnings, ...visibilityNotes] } : {}),
    ...(visibilityChanges ? { visibilityChanges } : {}),
  }
}

/** TES-455: a `_visibility` that is neither "public", "private" nor null. */
/** TES-586: a note or notebook written through the document routes. */
function notesApiOnly(type: string): SepareError {
  return new SepareError(403, 'notes_api_only', `${type === NOTE_TYPE ? 'Notes' : 'Notebooks'} are written through the notes API only`, { details: { type },
    hint: 'Use the notes routes (POST /p/<project>/v1/notes/<dataset>, PATCH …/notes/<dataset>/<id>) or the MCP tools write_note, update_note, delete_note (toolset collaboration); notebooks: call_api POST /p/<project>/v1/notes/<dataset>/notebooks' })
}

export function invalidVisibility(v: unknown): SepareError {
  return new SepareError(400, 'invalid_visibility', `Invalid visibility ${JSON.stringify(v)}`, { hint: 'Use "public", "private", or null for the type default' })
}

/** 0.29: an imported `_createdAt` (a valid date, not in the future), normalized to ISO; undefined otherwise. */
function importedCreatedAt(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = Date.parse(v)
  return Number.isFinite(t) && t <= Date.now() ? new Date(t).toISOString() : undefined
}

/**
 * TES-743 (F8): a write that names the id of a document the caller cannot read (a type outside its scope, a private
 * document it was not granted). The answer is the refusal of a write the credential may not do: it never says that the
 * id is taken (409 document_exists, or createIfNotExists answering "none" would), and the document stays as it is.
 */
export const idNotWritable = (id: string) => new SepareError(403, 'forbidden', `This credential may not write document ${id}`, {
  details: { id },
  hint: 'Leave _id out to get a generated id, or choose another one. Ids of documents outside the credential\'s type scope, and of private documents it was not granted, cannot be written with it (MCP: get_project_context shows its scope).',
})
/** TES-826: a new document of a form type outside its form, by someone who is not a project admin. */
export const submissionCreateDenied = (t: TypeDef) => new SepareError(403, 'submission_create_denied', `Only project admins add ${t.title ?? t.name} submissions by hand; submissions arrive through the form`, {
  details: { type: t.name },
  hint: `Send it through the form: POST /p/<project>/v1/forms/<dataset>/${t.name} (MCP: send_test_submission sends a test). A project admin can add one by hand (in the Studio when the form has form.studioCreate: true).`,
})
export const writeOnlyId = () => new SepareError(400, 'id_not_allowed', 'Write-only tokens cannot choose document ids (and cannot use createIfNotExists)',
  { hint: 'Omit _id: the server generates one. Use transactionId (or the forms Idempotency-Key header) for safe retries.' })

/**
 * The deepest nesting a stored document may have (objects and arrays below the document, which is level 0). Real
 * content is nowhere near it (Portable Text inside a page builder inside columns is about 12 levels). Normalization
 * strips stega down to this depth (WS-Y), so nothing deeper may be stored.
 */
export const MAX_DOCUMENT_DEPTH = 64
function assertDepth(v: unknown, what: string) {
  if (deeperThan(v, MAX_DOCUMENT_DEPTH)) throw new SepareError(400, 'document_too_deep', `${what} is nested more than ${MAX_DOCUMENT_DEPTH} levels deep`, { details: { maxDepth: MAX_DOCUMENT_DEPTH }, hint: 'Flatten the value: documents hold at most 64 levels of objects and arrays' })
}

export function applyPatch(doc: Obj, p: Omit<PatchSpec, 'id' | 'query'>): Obj {
  const guard = (path: string) => {
    if (/^_(id|type|rev|createdAt|updatedAt)\b/.test(path)) throw new SepareError(400, 'invalid_patch', `Cannot patch system field ${path}`)
    return storedPath(doc, path) // TES-719: a stored key that is no field name (a space) is reached by its exact spelling
  }
  // The shape of each operation is checked before anything is applied: `unset: "title"` used to be read as the paths
  // "t", "i", "t", "l", "e", and `inc: { n: "x" }` stored NaN.
  const map = (op: 'set' | 'setIfMissing' | 'inc' | 'dec'): [string, unknown][] => {
    const v = p[op]
    if (v === undefined || v === null) return []
    if (!isObj(v)) throw new SepareError(400, 'invalid_patch', `${op} must be an object of path → value`, { hint: `{ "${op}": { "${op === 'inc' || op === 'dec' ? 'views": 1' : 'title": "New title"'} } }` })
    return Object.entries(v)
  }
  if (p.unset !== undefined && p.unset !== null && (!Array.isArray(p.unset) || p.unset.some((x) => typeof x !== 'string'))) {
    throw new SepareError(400, 'invalid_patch', 'unset must be an array of paths', { hint: '{ "unset": ["subtitle", "tags[0]"] }' })
  }
  for (const [path, v] of map('setIfMissing')) {
    const segs = guard(path)
    if (getPath(doc, segs) === undefined) setPath(doc, segs, clone(v))
  }
  for (const [path, v] of map('set')) setPath(doc, guard(path), clone(v))
  for (const path of p.unset ?? []) unsetPath(doc, guard(path))
  for (const [op, sign] of [['inc', 1], ['dec', -1]] as const) {
    for (const [path, n] of map(op)) {
      const segs = guard(path)
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new SepareError(400, 'invalid_patch', `${op} needs a number at ${path}`, { hint: `{ "${op}": { "${path}": 1 } }` })
      const cur = getPath(doc, segs)
      if (cur !== undefined && typeof cur !== 'number') throw new SepareError(400, 'invalid_patch', `${op} on non-number at ${path}`)
      setPath(doc, segs, ((cur as number | undefined) ?? 0) + sign * n)
    }
  }
  if (p.insert) insertAt(doc, { ...p.insert, items: clone(p.insert.items) })
  return doc
}

// ------------------------------------------------------------------ unknown fields (TES-709)
/** A write made by an agent: inside an MCP tool call (in-process call_api dispatches included) or a tool call of an AI run. */
export const agentWrite = (): boolean => !!(callScope() || aiCall())

/**
 * TES-709: an agent's strict write refuses a field the schema does not have (a mistyped name would
 * stay in the document as `unknown_field` data). HTTP writes of websites and the Studio, and non-strict writes, keep
 * such values with a warning (removing a field from the schema keeps its data).
 */
export const refusesUnknownFields = (opts: WriteOptions): boolean => opts.refuseUnknownFields ?? (!!opts.strict && agentWrite())

interface RefusedField { documentId: string; type: string; issue: ValidationIssue; name: string; didYouMean?: string }
const UNKNOWN_ONLY: ReadonlySet<string> = new Set(['unknown_field'])

/**
 * The `unknown_field` values of `d` that this write puts there, turned into `field_not_in_schema` errors of its
 * validation result. A value the document already held at the same path (in the version written, its draft or published
 * twin, or the document a copy is made of) is the stored data of a field that left the schema: it stays a warning, so a
 * document that holds one can still be edited, and an `unset` removes it. Keys starting with `_` are system keys, never
 * schema fields: they stay warnings. A value a plugin's beforeWrite added is not the caller's either.
 */
function refuseUnknownFields(w: WriteRun, d: Doc, r: ValidationResult, vctx: Parameters<typeof validateDocument>[2]): RefusedField[] {
  let issues = r.warnings.filter((i) => i.code === 'unknown_field')
  // Past the issue limit some may be missing: collect them alone.
  if (r.truncated) issues = validateDocument(d, w.schema, { ...vctx, onlyCodes: UNKNOWN_ONLY, maxIssues: 1000 }).warnings
  const out: RefusedField[] = []
  if (issues.length) {
    const sibling = isDraftId(d._id) ? baseOf(d._id) : draftOf(d._id)
    const from = w.opts.contentFrom
    const bases = [w.raw.get(d._id), w.raw.get(sibling), from?.get(d._id), from?.get(sibling)].filter((x): x is Obj => !!x)
    const pre = w.preHook?.get(d._id)
    const refusedPaths = new Set<string>()
    for (const i of issues) {
      let segs: ReturnType<typeof parsePath> | null = null
      try { segs = parsePath(i.keyedPath) } catch { segs = parseLoosePath(i.keyedPath) } // TES-719: a stored key that is no field name (a space) is compared too
      const last = segs?.[segs.length - 1]
      const name = last?.kind === 'field' ? last.name : i.keyedPath.slice(i.keyedPath.lastIndexOf('.') + 1)
      if (name.startsWith('_')) continue
      if (segs) {
        const at = segs
        const value = stableStringify(getPath(d, at))
        if (pre && stableStringify(getPath(pre, at)) !== value) continue // a plugin's beforeWrite put it there
        if (bases.some((b) => stableStringify(getPath(b, at)) === value)) continue // stored before: kept
      }
      refusedPaths.add(i.keyedPath)
      out.push({ documentId: d._id, type: d._type, issue: i, name, didYouMean: i.expected ? closestName(name, i.expected) : undefined })
    }
    if (out.length) {
      r.warnings = r.warnings.filter((i) => !(i.code === 'unknown_field' && refusedPaths.has(i.keyedPath)))
      r.errors = [...out.map((x) => fieldIssue(x)), ...r.errors]
      r.valid = false
    }
  }
  for (const i of r.warnings) delete i.expected // the field lists are for the hint only
  return out
}

function fieldIssue(x: RefusedField): ValidationIssue {
  return { path: x.issue.path, keyedPath: x.issue.keyedPath, code: 'field_not_in_schema', level: 'error',
    message: `"${x.name}" is not a field here: the schema of ${x.type} does not have it`, hint: fieldHint(x) }
}

function fieldHint(x: RefusedField): string {
  const near = x.didYouMean ? `Did you mean "${x.didYouMean}"? ` : x.issue.expected?.length ? `Fields here: ${x.issue.expected.slice(0, 20).join(', ')}${x.issue.expected.length > 20 ? ', …' : ''}. ` : ''
  return `${near}get_schema { type: "${x.type}" } lists the fields and the value shape of each`
}

/** TES-709: 422 field_not_in_schema, every refused path in `details` (nothing is written; a dry run answers the same). */
function fieldNotInSchema(list: RefusedField[]): SepareError {
  const first = list[0]
  const paths = [...new Set(list.map((x) => x.issue.path))]
  const message = list.length === 1 ? `${first.type} has no field "${first.issue.path}"` : `${list.length} values are not fields of the schema: ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ', …' : ''}`
  const near = list.filter((x) => x.didYouMean).slice(0, 5).map((x) => `"${x.issue.path}" → "${x.didYouMean}"`)
  const types = [...new Set(list.map((x) => x.type))]
  return new SepareError(422, 'field_not_in_schema', message, {
    details: list.slice(0, 100).map((x) => ({ documentId: x.documentId, type: x.type, path: x.issue.path, keyedPath: x.issue.keyedPath,
      ...(x.didYouMean ? { didYouMean: x.didYouMean } : {}), ...(x.issue.expected ? { fields: x.issue.expected.slice(0, 60) } : {}) })),
    hint: `${near.length ? `Did you mean ${near.join(', ')}? ` : list.length === 1 && first.issue.expected?.length ? `Fields here: ${first.issue.expected.slice(0, 20).join(', ')}. ` : ''}`
      + `get_schema { type: "${types[0]}" } lists the fields of the type and the value shape of each. Nothing was written. A value stored before its field left the schema is kept and can be removed with unset`,
  })
}

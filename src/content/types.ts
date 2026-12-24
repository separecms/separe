// The content service's contracts: mutations and actions, write options and results, the context of a call, and the
// hooks other areas plug into it (plugins, routes, releases, files). `./service.ts` re-exports the public ones.
import type { Doc } from '../query/index.ts'
import type { QueryPayload } from '../cache/query-cache.ts' // TES-195
import type { AgentTag, Dataset, Project, Perspective } from '../store/types.ts'
import type { ValidationContext } from '../schema/validate.ts'
import type { ValidationIssue } from '../schema/types.ts'
import type { Obj } from '../lib/json.ts'
import type { Access } from '../auth/permissions.ts'
import type { PlannedVersion } from './write-scope.ts' // TES-583
import type { VisibilitySource } from './visibility.ts' // TES-477
import type { Visibility } from '../forms/types.ts'
import type { SepareError } from '../lib/errors.ts'

export type Mutation =
  | { create: Obj }
  | { createOrReplace: Obj }
  | { createIfNotExists: Obj }
  | { patch: PatchSpec }
  | { delete: { id?: string; query?: string; params?: Obj } }

/** Internal (actions only): copy a document's state at execution time, e.g. draft → published. */
export type CopyMutation = { copy: { from: string; to: string; ifMissing?: boolean } }

export interface PatchSpec {
  id?: string
  query?: string
  params?: Obj
  ifRevisionID?: string
  /** TES-434: path → fieldHash of the value the writer read; any mismatch refuses the write (409 field_conflict). */
  ifMatch?: Record<string, string>
  set?: Obj
  setIfMissing?: Obj
  unset?: string[]
  inc?: Record<string, number>
  dec?: Record<string, number>
  insert?: { before?: string; after?: string; replace?: string; items: unknown[] }
}

export type Action =
  | { actionType: 'create'; type: string; id?: string; attributes?: Obj; /** WS-C: per-site singletons */ site?: string; /** 0.17: Sanity's ifExists ("ignore" skips an existing document) */ ifExists?: 'fail' | 'ignore' }
  | { actionType: 'edit'; id: string; patch: Omit<PatchSpec, 'id' | 'query'> }
  | { actionType: 'publish'; id: string; ifDraftRevisionId?: string; ifPublishedRevisionId?: string; /** 0.29: keep the type's `options.dates.updated` field as it is */ minorChange?: boolean }
  | { actionType: 'unpublish'; id: string }
  | { actionType: 'discard'; id: string }
  | { actionType: 'delete'; id: string; force?: boolean }
  /** TES-482 (N4): `fields` restores only those top-level fields, `block` only one block of a rich-text field, into the current draft. */
  | { actionType: 'restore'; id: string; revision: string; fields?: string[]; block?: { field: string; key: string } }
  /** WS-C: create a linked translation draft of a document-level i18n document. */
  | { actionType: 'translate'; id: string; lang: string; translationId?: string; attributes?: Obj; copyTranslatable?: boolean }
  /** TES-017: copy a document (its draft, else the published version) into a new draft with unique slugs. */
  | { actionType: 'duplicate'; id: string; newId?: string; attributes?: Obj }
  /** TES-455: who may read a document of a type with per-document visibility; every version at once. null: the type default. */
  | { actionType: 'setVisibility'; id: string; visibility: 'public' | 'private' | null }
  /**
   * TES-482 (N1): a new draft from a template (with its child pages for tree types), placeholders resolved. `parent`:
   * the page it is created under (the tree parent of a tree type; "$parent" in the template). `attributes` are set on
   * the new page (its title, say). `type`, when given, must be the template's.
   */
  | { actionType: 'useTemplate'; template: string; id?: string; parent?: string | null; attributes?: Obj; type?: string; /** an automation: "@me" is nobody (left empty), whoever runs it */ nobody?: boolean }
  /** TES-482 (N1): a copy of a page (with its child pages unless children: false) as a new template. */
  | { actionType: 'saveAsTemplate'; id: string; newId?: string; attributes?: Obj; description?: string | null; children?: boolean }
  /** TES-560: a person marks the AI-written content of a document as reviewed (people only; src/ai/provenance.ts). */
  | { actionType: 'review'; id: string; /** TES-931: mark the draft only, never the published version */ draftOnly?: boolean }
  /** TES-567: add an item to the corrections log of the document's draft (created from the published version when needed). */
  | { actionType: 'addCorrection'; id: string; kind?: string; text: string; date?: string }

export interface WriteOptions { dryRun?: boolean; strict?: boolean; transactionId?: string; returnDocuments?: boolean; force?: boolean; /** WS-D: overrides the principal's agent tag */ agent?: AgentTag
  /** TES-010: runs inside the commit transaction after the in-transaction commit listeners. A throw rolls the write back. */
  inTransaction?: () => void
  /** TES-482 (N3): people newly mentioned in page text get the in-app notification only, no email (the demo seed). */
  quietEmails?: boolean
  /** TES-482 (N4): the revision kind of every document a `mutate` creates or replaces (the Notion import: "import"). */
  revisionKind?: string
  /** TES-482 (N3): a system write (the scheduler) attributes the people it newly mentions to this user id, who scheduled it; they are notified as by that person. */
  mentionsBy?: string
  /** 0.29: new documents keep the `_createdAt` they are sent with (imports). Honoured for project admins only; ignored otherwise. */
  keepCreatedAt?: boolean
  /** TES-586: set by the notes service (src/notes/service.ts) alone: every other write of a note or notebook is refused (403 notes_api_only). */
  notes?: boolean
  /** TES-560: a change made to many documents at once (bulk actions): a person's write here is not a review of AI content. */
  notReview?: boolean
  /**
   * TES-982: set by the media library alone (src/media/library.ts): the write may set `_visibility` of assets and make a
   * private file public by moving it. Any other write of an asset keeps its visibility, and is refused when a changed
   * `folder` would open the file: that is decided, with its permission and its approval, in the library.
   */
  media?: boolean
  /** TES-622: set by the archive import alone (src/dataops/import.ts): one transaction of up to this many mutations (default 1000). */
  maxMutations?: number
  /**
   * TES-560: set only by the write routes the Studio's editor uses (POST /data/actions, /data/mutate): a person's edit of
   * a document sent there is a review of its AI content. Server features that write in a person's session (tree moves,
   * taxonomy merges, the calendar, reverts) never set it, so they review nothing.
   */
  personEdits?: boolean
  /**
   * TES-559: a dry run checks embargoes as of this time (ISO) instead of now: a release or a schedule checked against
   * its publish time. Set by the server only; a write that commits is always checked at the moment it commits.
   */
  embargoAt?: string
  /**
   * TES-709: refuse fields the schema does not have (422 field_not_in_schema; the validation of a non-strict dry run
   * reports them as errors). Unset: refused in strict writes made by an agent (an MCP tool call or an AI run), kept with
   * an `unknown_field` warning otherwise. Set by server code only, never from a request.
   */
  refuseUnknownFields?: boolean
  /**
   * TES-583: translations (base ids) whose place in the page tree follows a page the caller moves (`translationSync`):
   * like the fields that follow, not the caller's own change, so a write limit does not ask about them. Server code only.
   */
  follows?: ReadonlySet<string>
  /** TES-584: how this write stands to the review before publishing. Set by server code only, never from a request as it came. */
  review?: ReviewOptions }

/** 0.29: something the caller should know about a write that succeeded (e.g. a publish whose published date is in the future). */
export interface WriteWarning { id: string; code: string; message: string; hint?: string; details?: Obj }

export interface WriteResult {
  transactionId: string
  dryRun: boolean
  results: { id: string; operation: 'create' | 'update' | 'delete' | 'none' }[]
  validation: { id: string; valid: boolean; errors: unknown[]; warnings: unknown[] }[]
  documents?: Doc[]
  /** 0.29: present when there is something to report (see WriteWarning). */
  warnings?: WriteWarning[]
  /** TES-477: the visibility of the documents a visibility action named, after the write (or as the dry run leaves it). */
  visibility?: DocumentVisibility[]
  /**
   * TES-477: present when the write changes who may read documents: how many became private and public (the named
   * documents and the pages that inherit from them), and what happens to their files (src/media/follow.ts).
   */
  visibilityChanges?: { toPrivate: number; toPublic: number; ids: string[]; files?: FilePlan }
  /**
   * 2026-12-02: one entry per publish action: `created` for a first publish, otherwise `fields`, the top-level fields
   * where the published version changes. A draft can hold other people's edits; a dry run shows them before they go live.
   */
  published?: { id: string; created: boolean; fields: string[] }[]
}

/** TES-477: a document's visibility as the API reports it. */
export interface DocumentVisibility {
  id: string
  /** Set on this document (`_visibility`), or null: it inherits or follows the type. */
  visibility: Visibility | null
  effectiveVisibility: Visibility
  visibilitySource: VisibilitySource
  /** With `visibilitySource: "inherited"`: the ancestor page whose visibility applies (null: not readable, or a pending move). */
  inheritedFrom?: string | null
}

/** TES-477: a document whose effective visibility a write changed (base id). */
export interface VisibilityChange { id: string; to: Visibility }

/** TES-477: what a visibility change does to files (counts for the confirmation dialog and the result). */
export interface FilePlan {
  /** Private files of documents that become public: they move to the media library. */
  toPublic: number
  /** Library files used only by private documents after the change: they move to private storage. */
  toPrivate: number
  /** Library files of documents that become private that stay public, because something public still uses them. */
  stayPublic: number
}

/** TES-477: files follow the visibility of their documents (set by src/media/follow.ts). */
export interface FileHooks {
  plan(ctx: Ctx, changes: VisibilityChange[], get: (id: string) => Doc | undefined): FilePlan | undefined
  /** Runs inside the commit transaction: the durable job. */
  enqueue(ctx: Ctx, changes: VisibilityChange[], transactionId: string): void
  /** After the commit: start working on the dataset's jobs. */
  kick(ctx: Ctx): void
}

export interface Ctx { project: Project; ds: Dataset; access: Access }

/**
 * TES-556: the read rule of restricted documents (src/sharing/service.ts), as the content views ask it. `any`: the
 * project has a restricted document (else nothing below is asked); `hidden`: the base ids of the dataset the caller
 * may not read; `allows`: may the caller read (or act on, at `need`) this version of a document?
 */
export interface SharingRule {
  any(projectId: string): boolean
  hidden(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>): ReadonlySet<string>
  /**
   * The copies a write makes (a duplicate, a translation, a page from a template: new base id → the document it copies)
   * keep the restriction of what they copy: written in the write's own transaction, so a copy is never readable by
   * more people than its source, not even for a moment.
   */
  copy(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>, copies: { to: string; from: Doc; /** TES-850: the copy as written (a page copied with the page above it inherits from that copy) */ doc?: Doc }[]): void
  /** TES-850: does this document hide reads from people not on its list (restricted, own or inherited)? */
  hidesReads(ctx: Pick<Ctx, 'ds'>, doc: Doc): boolean
  allows(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>, doc: Doc, need?: 'view' | 'comment' | 'edit' | 'full'): boolean
  /**
   * The write pipeline's check (src/content/write.ts): every document a write changes, as it was (`before`) and as the
   * write leaves it (`after`, stored id → version). Throws when the caller may not edit a restricted document, when
   * the write would change who may read one without `full` (moving a page out of a restricted section, making a page
   * below one public), or when a restricted version would not be private.
   */
  checkWrite(ctx: Ctx, ids: Iterable<string>, before: (id: string) => Doc | undefined, after: (id: string) => Doc | undefined, isPrivate: (d: Doc) => boolean): void
}

/** TES-584: what a write says about the review of what it publishes (src/inbox/document-reviews.ts). */
export interface ReviewOptions {
  /** A project administrator publishes without the approval; the reason is checked by the gate. */
  exception?: { reason: unknown }
  /** The people whose decision in the Inbox this write is (user ids). */
  approvedBy?: string[]
  /** With `approvedBy`, dry runs only: more approvals may still be missing (the Inbox checks who may give one). */
  pending?: boolean
  /** Brings back content that was live before (a revert): an administrator's needs no review. */
  restore?: boolean
  /** TES-973: the release this write publishes: an approval given for its versions counts for it only. */
  releaseId?: string
  /** Not a change of content: a data clean-up, a fresh snapshot of an embed. */
  exempt?: boolean
}
/** A published version a write stores. `source`: what it was made from (the draft of a publish, a release version, else itself). */
export interface PublishedVersion { id: string; type: string; before?: Doc; after: Doc; source: Doc; /** `source` is the document's draft */ draft: boolean; /** The content came with the write itself: no draft, release version or other dataset */ direct?: boolean
  /** TES-973: not stored but taken down: before, after and source are the published version. `unpublish`: a draft stays; `delete`: nothing does. */ takedown?: Takedown }
export type Takedown = 'unpublish' | 'delete'
export const takenDown = (d: Doc, how: Takedown): PublishedVersion => ({ id: d._id, type: d._type, before: d, after: d, source: d, draft: false, takedown: how })
export interface ReviewHook {
  /**
   * `missing`: the versions that need an approval they do not have, with the `error` that says so. `sources`: the key of
   * what each version was made from. `record` stores what the write approves, in its
   * transaction; `afterCommit` writes it to Activity.
   */
  check(ctx: Ctx, versions: PublishedVersion[], o: { review?: ReviewOptions; restoring?: boolean; dryRun?: boolean; agent?: AgentTag }): { missing: { id: string; type: string; action?: Takedown }[]; error?: SepareError; sources?: Map<string, string>; record?: () => void; afterCommit?: () => void }
  assertChecked(projectId: string, dataset: string, published: Doc[], before: (id: string) => Doc | null | undefined, removed?: { doc: Doc; how: Takedown }[]): void
  /** The review state of a document's draft for the caller; null when no rule covers it. */
  info(ctx: Ctx, documentId: string): unknown
}

/** TES-010: release versions for release perspectives (implemented by src/releases/service.ts). */
export interface ReleaseHooks {
  /** Changes whenever versions or release states of the dataset change (release views are cached by it). */
  generation(ds: Dataset): number
  /** Per release id (in order): base id → version document, or null when the release unpublishes it. Throws for unknown releases. */
  overrides(ds: Dataset, ids: string[]): Map<string, Doc | null>[]
  /** TES-956: is the document in a release that is still open, or does a schedule wait for it? */
  holds(ds: Dataset, documentId: string): boolean
  /** TES-583: the versions of the document in releases that are still open; they go with it when it is deleted. */
  staged(ds: Dataset, documentId: string): PlannedVersion[]
}
/** TES-357: `marks` are performance.now() stamps for analytics' timing waterfall: start, parsed, evaluated, serialized (a hit: start, parsed). */
export type CachedQueryResult = { payload: QueryPayload; status: 'HIT' | 'MISS' | 'BYPASS'; ms: number; result?: unknown; marks?: number[] }
/**
 * TES-601: `beforeEvaluate` runs on a cache miss just before the evaluation and may throw (the anonymous query budget);
 * `anonymous`: the caller reads through the public view without a dataset read grant; its misses are cached in the
 * anonymous segment (src/cache/query-cache.ts). `keepsResponse`: the caller keeps its response with the payload, about
 * as long as the result, so the cache counts it.
 */
export type QueryCacheOpts = { beforeEvaluate?: () => void; anonymous?: boolean; maxLength?: number; keepsResponse?: boolean }
/** WS-N: one evaluated read query, as reported to ContentService.queryObserver. */
export interface QueryObservation {
  query: string; params: Obj; perspective: Perspective; status: 'HIT' | 'MISS' | 'BYPASS' | 'ERROR'; ms: number; bytes: number; error?: string
  /** TES-358: a failed query's HTTP status, message and hint (SepareErrors only; internal errors keep a generic message). */
  failure?: { status: number; message: string; hint?: string }
  /** TES-357: performance.now() stamps (start, parsed, evaluated, serialized; a cache hit: start, parsed, answered). */
  marks?: number[]
}

/** WS-A plugins: write-pipeline extension points (implemented by src/plugins/runtime.ts). */
export interface WriteHooks {
  /** Per touched document, after normalization and before validation. Returns a replacement doc or throws to reject. */
  beforeWrite?(ctx: Ctx, w: { id: string; operation: 'create' | 'update' | 'delete'; doc: Doc | null; previous: Doc | null; dryRun: boolean }): Doc | void
  /** Plugin validator runner for a project. */
  pluginRules?(project: Project): ValidationContext['runPluginRule']
}

/** WS-K: implemented by RouteService (src/i18n/routeIndex.ts). */
export interface RouteHooks {
  checkWrite(ctx: Ctx, w: { upserts: Doc[]; deletes: string[] }): void
  issues(ctx: Ctx, doc: Doc): ValidationIssue[]
  uniqueExempt(project: Project, type: string, path: string): boolean
  urlOf(project: Project, ds: Dataset, perspective: string, access?: Access): (ref: unknown, lang: unknown, site?: unknown) => string | null
}

/** TES-450: a caller's transactionId (an idempotency key that becomes `_rev`). */
export const TRANSACTION_ID = /^[A-Za-z0-9._:-]{1,128}$/
export const SYSTEM = ['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId'] // WS-S TES-217: _originalId is derived, never stored
export const REVISION_HINT = 'Someone else changed it meanwhile: read the document again, apply your change to that version and send it with the new _rev (details.current)'
export { isDraftId, baseOf, draftOf } from '../lib/names.ts'

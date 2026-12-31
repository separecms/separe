// Content service, reads: the views of a dataset (perspectives, release overlays), who may see what (read scopes,
// private types and documents, `viewFor`), queries and the query result cache.
import { noteDoc, noteDocs, noteUntrusted, readTracker } from '../lib/read-tracker.ts' // TES-551 (M3)
import { createHash } from 'node:crypto'
import { runQuery, filterView, perspectiveViews, cacheTagsFor, prepareQuery, queryBudget, assertResultSize, maxResultBytes, QueryError, type DatasetView, type Doc } from '../query/index.ts'
import { evaluate, evaluateIn } from '../query/evaluate.ts'
import { sourceMapFor } from '../query/sourcemap.ts'
import { QueryCache, etagOf, type QueryPayload } from '../cache/query-cache.ts' // TES-195
import { advanceView, carryViewCaches, onViewCarry, IncrementalMiss, type PerspectiveViews, type ViewStep } from '../query/views.ts'
import { carryIndexes } from '../query/evaluate.ts' // TES-735
import type { ContentStore, Dataset, Project, Perspective } from '../store/types.ts'
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import type { SchemaService } from '../schema/service.ts'
import { ASSET_TYPES, type SchemaIndex } from '../schema/builtins.ts'
import { SepareError, documentNotFound, forbidden, unauthorized } from '../lib/errors.ts'
import { eachRef, stableStringify, type Obj } from '../lib/json.ts'
import { privateFolders } from '../media/visibility.ts' // TES-982
import { PRIVATE_MEDIA, scopeReads, limitsTypes, limitsReads, isSystemType, namedTypes, typesKey, isWriteOnly, type Access } from '../auth/permissions.ts'
import { publicView, publicValuesView, canReadPrivate, canReadTypeIn, scopeReadsIn, hidesForms, readsSubmissions, privacyOf, isPrivateDoc, isPrivateAsset, isPrivateLibraryFile, hasDocumentVisibility, ownVisibility, visibilityOf, withoutTemplates, type Privacy } from './visibility.ts' // WS-I; TES-455; TES-477
import { isTemplate } from './templates.ts' // TES-482 (N1)
import { privateFieldFreeView, readsPrivateFields, redactFor } from './private-fields.ts' // TES-858
import { NOTE_TYPE, NOTE_TYPES, isNoteDoc, isNoteType } from '../notes/model.ts' // TES-586
import { can } from '../auth/permissions.ts'
import { inReadLimit } from '../auth/read-limit.ts' // TES-1012
import { privateRefs, revisionFiles } from '../notes/files.ts' // security review (notes-pages): files the notes' Trash and history hold
import { inheritedFrom, versionInherited } from '../tree/visibility.ts' // TES-477
import { isReleasePerspective, releaseStack, overlayView } from '../releases/perspective.ts' // TES-010
import { baseOf, draftOf, isDraftId, type CachedQueryResult, type QueryCacheOpts, type Ctx, type DocumentVisibility, type QueryObservation, type ReleaseHooks, type ReviewHook, type RouteHooks, type SharingRule } from './types.ts'

/**
 * TES-450: the refusals of reads that need a credential, each with how to get one. Shared by every delivery path
 * (query, documents, profiles) so a website or an agent learns the same next step everywhere.
 */
/** TES-816: a caller that sent a credential is refused for the permission it lacks (403), not asked to send one (401). */
const signedIn = (a?: Pick<Access, 'principal'> | null) => !!a && a.principal.kind !== 'anonymous'

export const readRefusal = {
  drafts: (a?: Pick<Access, 'principal'> | null) => signedIn(a) ? forbidden('content:read') : unauthorized('drafts, raw and release perspectives need a token with content:read',
    'Send Authorization: Bearer <token> with content:read (Settings › API › Tokens; a website keeps it on the server, e.g. SEPARE_READ_TOKEN), or read perspective=published'),
  privateDataset: (name: string, a?: Pick<Access, 'principal'> | null) => signedIn(a) ? forbidden('content:read') : unauthorized(`Dataset "${name}" is private; send a token`,
    `Send Authorization: Bearer <token> with content:read on "${name}" (Settings › API › Tokens), or read a public dataset without a token`),
  /** TES-1012: a custom MCP server of published content. */
  publishedOnly: () => new SepareError(403, 'published_only', 'This connection reads published content only', { hint: 'Leave perspective out, or send perspective "published"' }),
  writeOnly: () => new SepareError(403, 'write_only_token', 'This token can only create documents; it cannot read content', {
    hint: 'A write-only token (form submissions) never reads. Read with a token that has content:read (Settings › API › Tokens)' }),
}

interface ViewCache { gen: number; views: Partial<Record<Perspective, DatasetView>>; persp?: PerspectiveViews; referrers?: Map<string, Set<string>>; scoped?: Map<string, DatasetView>; publicView?: { schema: unknown; view: DatasetView }
  /** TES-482: the types that have templates in this generation (with how many), and the views without them (by perspective key). */
  templateTypes?: Set<string>; templateCounts?: Map<string, number>; noTemplates?: Map<string, DatasetView>
  /** TES-010: release perspective views, keyed by perspective + release generation; TES-757: the schema they were made with. */
  releases?: Map<string, DatasetView>; releasesSchema?: SchemaIndex
  /** TES-586: private files only notes use (noteOnlyAssets) and the notes outside the live store that hold them. */
  noteAssets?: Set<string>; noteAssetsTrash?: Map<string, Doc[]> }

/** TES-735: how often the views followed a new generation, and how often they were built again (tests read it). */
export const viewAdvances = { advanced: 0, rebuilt: 0 }

/** TES-982: how many library files hold each content hash, by who may open them. A file in the Trash is not here: its bytes moved aside. */
export interface MediaFiles { gen: number; open: Map<string, number>; closed: Map<string, number> }
const shaOf = (d: Doc | undefined): string | undefined => (d && ASSET_TYPES.has(d._type) && d.private !== true ? (typeof d.assetId === 'string' && d.assetId) || d._id.split('-')[1] : undefined)
function countFile(c: MediaFiles, d: Doc | undefined, n: number) {
  const sha = shaOf(d)
  if (!sha) return
  const m = isPrivateLibraryFile(d!) ? c.closed : c.open
  const v = (m.get(sha) ?? 0) + n
  if (v > 0) m.set(sha, v); else m.delete(sha)
}

export class ContentViews {
  store: ContentStore
  admin: AdminStore
  schemas: SchemaService
  #views = new Map<string, ViewCache>()
  /** WS-K: route index hooks (src/i18n/routeIndex.ts): path conflicts, URL issues, slug uniqueness, separe::url. */
  routes?: RouteHooks
  /**
   * TES-483: the profiles module (src/profiles/service.ts). `resolver` gives `->` on a user reference its public
   * profile (undefined while the module is off for the project); `stamp` changes with every profile write and is
   * part of the query cache key.
   */
  profiles?: { resolver(project: Project): ((userId: string) => Doc | null) | undefined; stamp(project: Project): string }
  /** TES-195: in-process query result cache (bounded LRU, keyed by view; see src/cache/query-cache.ts). */
  queryCache = new QueryCache()
  /** WS-N: analytics observer for the read routes' queries (src/analytics/). Must not throw or do I/O. */
  queryObserver?: (ctx: Ctx, e: QueryObservation) => void
  /** TES-010: release versions for `release:` perspectives (set by the release service). */
  releases?: ReleaseHooks
  /**
   * TES-586: the notes part (src/notes/access.ts). Notes and notebooks are in no view (GROQ never returns them) and
   * a single note reads by its own rule: the module on, personal notes for their author only. Unset: nobody reads them.
   */
  notes?: { canRead(ctx: Ctx, doc: Doc): boolean; enabled?(projectId: string): boolean }
  /**
   * TES-556: restricted documents (src/sharing/service.ts). A restricted document is private (isPrivateDoc), so the
   * public view never has it; among readers of private content, canRead and viewFor leave out the documents the
   * caller is not invited to. Unset: no document is restricted.
   */
  sharing?: SharingRule
  /** TES-584: the review before publishing (src/inbox/document-reviews.ts), asked by the write pipeline and the store guard. */
  reviews?: ReviewHook
  /** TES-477: the schema a dataset's inherited visibility was last checked against (see ContentCommits.ensureInherited). */
  protected inheritedFor = new Map<string, SchemaIndex>()
  /** When a repair that failed is tried again (by dataset id). */
  protected inheritedRetry = new Map<string, number>()

  constructor(store: ContentStore, admin: AdminStore, schemas: SchemaService) {
    this.store = store
    this.admin = admin
    this.schemas = schemas
  }

  // ------------------------------------------------------------------ reads
  #cache(ds: Dataset): ViewCache {
    const gen = this.store.generation(ds)
    let c = this.#views.get(ds.id)
    if (c && c.gen !== gen) {
      // TES-735: the views follow the writes since their generation instead of being built again.
      const next = this.#advance(ds, c, gen)
      if (next) viewAdvances.advanced++
      else if (c.persp) viewAdvances.rebuilt++
      c = next
    }
    if (!c || c.gen !== gen) c = { gen, views: {} }
    if (this.#views.get(ds.id) !== c) this.#views.set(ds.id, c)
    return c
  }

  #advancing = false
  /**
   * TES-735: the views of generation `gen` made from those of `c` and the writes the store applied in between: the
   * perspective views and every view built on them that can follow a change (the public view, the views without
   * templates or notes) are patched, with the query indexes they built, the reverse references and the template types.
   * Views that depend on more than the documents they hold (type scopes, files of notes, releases) are dropped and
   * built again when read. Undefined when the change cannot be followed exactly: everything is built again.
   */
  #advance(ds: Dataset, c: ViewCache, gen: number): ViewCache | undefined {
    if (!c.persp || this.#advancing) return undefined
    const changes = this.store.changesSince(ds, c.gen)
    if (!changes || this.store.load(ds) !== c.persp.source || this.store.generation(ds) !== gen) return undefined
    this.#advancing = true
    try {
      const a = c.persp.advance(changes)
      if (!a) return undefined
      const next: ViewCache = { gen, views: {}, persp: a.views }
      const carry = (from: DatasetView, step: ViewStep | null) => {
        if (step) { const order = step.order ?? a.step.order; carryIndexes(from, step.view, step.delta, order); carryViewCaches(from, step.view, step.delta, order) }
        return step?.view
      }
      // TES-757: release views follow a change of documents the release leaves alone (the overlay refuses the others),
      // made with the same schema, when no document with its own visibility changed (a version's visibility is the
      // live document's, or inherited along live parent pages: releaseVersionDoc).
      const schema = this.schemas.get(ds.projectId)
      const per = privacyOf(schema).perDocument
      a.step.overlays = !!c.releasesSchema && c.releasesSchema === schema && ![...a.changed.values()].some(({ before, after }) => (before && per.has(before._type)) || (after && per.has(after._type)))
      for (const p of ['raw', 'published', 'drafts'] as const) if (c.views[p]) next.views[p] = carry(c.views[p]!, a.step[p])
      // Template types: a type gains or loses its first template rarely; the views that depend on the set are then built again.
      let templatesChanged = false
      if (c.templateTypes && c.templateCounts) {
        const counts = new Map(c.templateCounts)
        const bump = (d: Doc | undefined, n: number) => { if (d && isTemplate(d)) counts.set(d._type, (counts.get(d._type) ?? 0) + n) }
        for (const { before, after } of a.changed.values()) { bump(before, -1); bump(after, 1) }
        for (const [t, n] of counts) if (!n) counts.delete(t)
        templatesChanged = counts.size !== c.templateTypes.size || [...counts.keys()].some((t) => !c.templateTypes!.has(t))
        next.templateCounts = counts
        next.templateTypes = templatesChanged ? new Set(counts.keys()) : c.templateTypes
      }
      // TES-757: views that list the template types they hide cannot follow, nor anything built on them.
      if (templatesChanged) {
        if (c.publicView) a.step.done.set(c.publicView.view, null)
        for (const v of c.noTemplates?.values() ?? []) a.step.done.set(v, null)
      }
      if (!templatesChanged) {
        if (c.publicView) {
          const v = carry(c.publicView.view, advanceView(c.publicView.view, a.step))
          if (v) next.publicView = { schema: c.publicView.schema, view: v }
        }
        if (c.noTemplates) {
          next.noTemplates = new Map()
          for (const [k, from] of c.noTemplates) { const v = carry(from, advanceView(from, a.step)); if (v) next.noTemplates.set(k, v) }
        }
      }
      if (c.referrers) next.referrers = advanceReferrers(c.referrers, a.changed)
      // Files of notes: only notes, private files and references to private files change them.
      const files = [...a.changed.values()].some(({ before, after }) => touchesNoteFiles(before) || touchesNoteFiles(after))
      if (c.noteAssets && !files) {
        next.noteAssets = c.noteAssets
        next.noteAssetsTrash = c.noteAssetsTrash
      }
      if (c.releases && a.step.overlays) {
        next.releases = new Map()
        next.releasesSchema = c.releasesSchema
        for (const [k, from] of c.releases) { const v = carry(from, advanceView(from, a.step)); if (v) next.releases.set(k, v) }
      }
      // TES-757: views of readers with a type scope and the views without the files of notes. Their filter (canRead)
      // reads the document alone, except for private files, which follow the documents that use them: they are carried
      // when no change touches notes or private files (as noteAssets above), else built again when read.
      if (c.scoped && !files) {
        next.scoped = new Map()
        for (const [k, from] of c.scoped) { const v = carry(from, advanceView(from, a.step)); if (v) next.scoped.set(k, v) }
      }
      return next
    } catch (e) {
      if (e instanceof IncrementalMiss) return undefined
      throw e
    } finally {
      this.#advancing = false
    }
  }

  view(ds: Dataset, perspective: Perspective): DatasetView {
    // TES-477: a schema change can turn inheritance on or off while the views are cached: loading the dataset repairs it.
    if (this.inheritedFor.get(ds.id) !== this.schemas.get(ds.projectId)) this.store.load(ds)
    if (isReleasePerspective(perspective)) return this.#releaseView(ds, perspective)
    const c = this.#cache(ds)
    const hit = c.views[perspective]
    if (hit) return hit
    // TES-192: lazy views over the store's live map (valid for this generation); per-type lists are built on demand.
    c.persp ??= perspectiveViews(this.store.load(ds))
    const v = c.persp[perspective]
    c.views[perspective] = v
    return v
  }

  /**
   * TES-010: release versions over published (or over drafts over published). Cached per content generation and
   * release generation; the top release of the stack wins.
   */
  #releaseView(ds: Dataset, perspective: `release:${string}`): DatasetView {
    const c = this.#cache(ds)
    const key = this.#perspectiveKey(ds, perspective)
    c.releases ??= new Map()
    const hit = c.releases.get(key)
    if (hit) return hit
    const { ids, drafts } = releaseStack(perspective)
    if (!this.releases) throw new SepareError(404, 'release_not_found', `Release ${ids[0]} not found`)
    const schema = this.schemas.get(ds.projectId)
    if (c.releasesSchema !== schema) { c.releases.clear(); c.releasesSchema = schema }
    const merged = new Map<string, Doc | null>()
    for (const layer of this.releases.overrides(ds, ids)) for (const [id, d] of layer) if (!merged.has(id)) merged.set(id, d)
    // TES-455: visibility belongs to the document, not to a version: a version shows the live document's `_visibility`.
    // TES-477: and what the page inherits, in the tree as the release leaves it (releaseVersionDoc).
    for (const [id, d] of merged) if (d) merged.set(id, this.releaseVersionDoc(ds, d, (b) => merged.get(b)))
    const v = overlayView(this.view(ds, drafts ? 'drafts' : 'published'), merged)
    if (c.releases.size > 32) c.releases.clear()
    c.releases.set(key, v)
    return v
  }

  /**
   * A release version as readers are judged on it (TES-455, TES-477; 0.63 review). Its `_visibility` is the live
   * document's (visibility belongs to the document, not to a version; a version of a new document keeps its own). What
   * a page inherits is resolved here, never taken from the stored version: along the parent pages as the release
   * leaves them (`peer`: base id → the release's version of that page), then the live tree. A version of a page that
   * is private today stays private (like a draft that moves out of a private section). Without this a page that only
   * exists in a release, under a private page, was readable in the release perspective without the grant.
   */
  releaseVersionDoc(ds: Dataset, version: Doc, peer?: (id: string) => Doc | null | undefined): Doc {
    const p = privacyOf(this.schemas.get(ds.projectId))
    const raw = this.store.load(ds)
    const base = baseOf(version._id)
    const lives = [raw.get(draftOf(base)), raw.get(base)].filter((x): x is Doc => !!x && x._type === version._type)
    // TES-482 (N1): whether it is a template belongs to the document too: a version is one exactly when its live
    // document is (a version of a new document never is), whatever the version says.
    const tmpl = lives.some((l) => isTemplate(l))
    let d = version
    if (isTemplate(version) !== tmpl || ('_template' in version && !tmpl)) {
      d = { ...version }
      if (tmpl) d._template = true
      else { delete d._template; delete d._templateDescription }
    }
    if (!p.perDocument.has(d._type)) return d
    const next: Doc = { ...d }
    if (lives.length) {
      if (ownVisibility(lives[0])) next._visibility = ownVisibility(lives[0])
      else delete next._visibility
    }
    delete next._inheritedVisibility
    if (!p.inheriting.has(d._type) || ownVisibility(next)) return next
    // An ancestor: its place in the tree from the release when the release has a version of it, its switch from the live page.
    const at = (id: string): Doc | undefined => {
      const live = raw.get(id) ?? raw.get(draftOf(id))
      const v = peer?.(id)
      if (!v) return live
      if (!live || live._type !== v._type || ownVisibility(live) === ownVisibility(v)) return v
      const copy: Doc = { ...v }
      if (ownVisibility(live)) copy._visibility = ownVisibility(live)
      else delete copy._visibility
      return copy
    }
    let v = versionInherited(next, at)
    if ((v ?? p.perDocument.get(d._type)) !== 'private' && lives.some((l) => isPrivateDoc(l, p))) v = 'private'
    if (v) next._inheritedVisibility = v
    return next
  }

  /** Cache key of a perspective: release perspectives also depend on the release generation. */
  #perspectiveKey(ds: Dataset, perspective: Perspective): string {
    return isReleasePerspective(perspective) ? `${perspective}@${this.releases?.generation(ds) ?? 0}` : perspective
  }

  /** TES-192 + TES-217: documents per type as this principal sees them (memoized per view). */
  typeCountsFor(ctx: Ctx, perspective: Perspective): Record<string, number> {
    const v = this.viewFor(ctx, perspective)
    if (v === this.view(ctx.ds, perspective) && !isReleasePerspective(perspective)) return this.typeCounts(ctx.ds, perspective)
    let c = scopedCounts.get(v)
    if (!c) {
      const n: Record<string, number> = {}
      for (const d of v.all()) n[d._type] = (n[d._type] ?? 0) + 1
      scopedCounts.set(v, (c = byName(n)))
    }
    return c
  }

  /** TES-192: documents per type in a perspective (memoized per generation; no view is built). */
  typeCounts(ds: Dataset, perspective: Perspective): Record<string, number> {
    if (isReleasePerspective(perspective)) {
      const out: Record<string, number> = {}
      for (const d of this.view(ds, perspective).all()) out[d._type] = (out[d._type] ?? 0) + 1
      return out
    }
    const c = this.#cache(ds)
    c.persp ??= perspectiveViews(this.store.load(ds))
    return c.persp.counts(perspective)
  }

  // ------------------------------------------------------------------ C15: the read rule
  // One rule for every reader (queries, documents by id, history, activity, the Trash, live, releases, exports, MCP):
  //  1. Without content:read in the dataset (anonymous callers, write-only and other-dataset tokens): never private
  //     content (WS-I), and drafts, raw and private datasets not at all (viewFor refuses them).
  //  2. The type scope (src/auth/permissions.ts TypeScope): a type outside `read` is hidden; private content (a
  //     document of a private type, a private document, a page under a private page, TES-455/TES-477) only when its
  //     type is named. Published reads of public datasets stay public: a type scope hides only private content there.
  //  3. Private assets follow the documents that use them: readable when one of those is.
  /**
   * C15: may the principal read this document? `perspective` matters for published reads of public datasets (there
   * a type scope hides only private content); every other perspective reads like `raw`.
   */
  canRead(ctx: Ctx, doc: Doc | null | undefined, perspective: Perspective = 'raw'): boolean {
    const ok = this.#canRead(ctx, doc, perspective)
    // TES-551 (M3, security review): inside an AI tool call, a document of a fully private type the caller may read
    // taints the run (src/lib/read-tracker.ts), whatever the tool's output looks like.
    if (ok && doc) noteDoc(doc, ctx.ds)
    return ok
  }
  /**
   * TES-483: `->` on a user reference resolves the person's public profile. TES-551 (M3, security review 2): a profile
   * is what a person wrote about themselves (list_profiles is untrusted output): inside an AI tool call, resolving one
   * taints the run.
   */
  #profileResolver(ctx: Ctx): ((userId: string) => Doc | null) | undefined {
    if (ctx.access.readLimit) return undefined // TES-1012: people are not part of what a custom MCP server shows
    const resolve = this.profiles?.resolver(ctx.project)
    if (!resolve || !readTracker()) return resolve
    return (userId) => { const p = resolve(userId); if (p) noteUntrusted('a user profile'); return p }
  }
  /** canRead without restricted documents (TES-556): the type-scoped views, shared by readers of one type scope, use it. */
  #canReadTyped(ctx: Ctx, doc: Doc, perspective: Perspective): boolean {
    const ok = this.#canRead(ctx, doc, perspective, false)
    if (ok) noteDoc(doc, ctx.ds)
    return ok
  }
  #canRead(ctx: Ctx, doc: Doc | null | undefined, perspective: Perspective = 'raw', sharing = true): boolean {
    if (!doc) return false
    // TES-1012: before every other rule and fast path: what a custom MCP server leaves out is not there for its callers.
    if (ctx.access.readLimit && !this.#inReadLimit(ctx, doc, perspective, sharing)) return false
    if (isNoteType(doc._type)) return !!this.notes?.canRead(ctx, doc) // TES-586: the notes rule, for every principal
    const priv = privacyOf(this.schemas.get(ctx.project.id))
    if (!canReadPrivate(ctx.access, ctx.ds.name)) return !isPrivateDoc(doc, priv)
    // TES-556: a restricted document only for its people and project admins (every version, revision and Trash item).
    if (sharing && this.sharing && !this.sharing.allows(ctx, doc)) return false
    // TES-482 (N1): templates are for the people and agents who create documents with them (content:write on the type),
    // never for a read token. Beyond that a template reads like the page it is: a template of a private type, or one
    // set private, needs the grant for the type's private content, as that page would.
    if (isTemplate(doc)) return this.readsTemplates(ctx, doc._type) && this.#canRead(ctx, { ...doc, _template: undefined }, perspective, sharing)
    // TES-586: a file a note uses is readable by who may read one of the documents that use it, the notes by their own
    // rule (a personal note's files by its author alone, admins included): before the fast path of unrestricted readers.
    if (isPrivateAsset(doc)) {
      const raw = this.store.load(ctx.ds)
      const users = [...this.referrers(ctx.ds, doc._id).map((src) => raw.get(src)), ...this.#trashedNoteUsers(ctx.ds, doc._id)]
      if (users.some((d) => isNoteDoc(d))) return users.some((d) => (isNoteDoc(d) ? this.canRead(ctx, d) : !!d && !(sharing && this.hiddenIn(ctx).has(baseOf(d._id))) && (this.readsEverything(ctx) || this.#inScope(ctx, d, priv))))
    }
    if (this.readsEverything(ctx)) return true
    // TES-556: a private file follows the documents that use it, restricted ones included.
    if (isPrivateAsset(doc)) {
      const hidden = sharing ? this.hiddenIn(ctx) : NO_IDS
      return this.referrers(ctx.ds, doc._id).some((src) => !hidden.has(baseOf(src)) && this.#inScope(ctx, this.store.load(ctx.ds).get(src), priv))
    }
    if (perspective === 'published' && ctx.ds.visibility === 'public' && !isPrivateDoc(doc, priv)) return true
    return this.#inScope(ctx, doc, priv)
  }

  /**
   * TES-1012: the read limit of a custom MCP server for one version of a document. Files have no type of their own to
   * name: they follow the documents that use them, or the server's whole library. A server of published content knows
   * the live published versions only, so a revision, a release version or a Trash item is never one of its documents.
   * `live` is false for the documents of a view: they are the live ones already, and a view that is carried over a
   * write asks about the version that left it too, so the answer may depend on nothing but the document.
   */
  #inReadLimit(ctx: Ctx, doc: Doc, perspective: Perspective, live: boolean): boolean {
    const l = ctx.access.readLimit!
    const priv = privacyOf(this.schemas.get(ctx.project.id))
    const raw = this.store.load(ctx.ds)
    if (l.published && live && raw.get(doc._id)?._rev !== doc._rev) return false
    if (ASSET_TYPES.has(doc._type)) {
      if (l.media === 'none' || isPrivateAsset(doc) || isPrivateLibraryFile(doc)) return false
      return l.media === 'library' || this.referrers(ctx.ds, doc._id).some((id) => { const d = raw.get(id); return !!d && !ASSET_TYPES.has(d._type) && this.#canRead(ctx, d, perspective) })
    }
    return inReadLimit(l, doc, isPrivateDoc(doc, priv))
  }

  /** TES-1012: the documents a read limit leaves out, by dataset and limit, for one content generation and schema. */
  #limited = new Map<string, Limited>()
  /**
   * TES-1012: the base ids outside the caller's read limit, for readers that filter by a list. A document is judged as a
   * whole: published content by its published version, else every stored version has to be inside. Files are not in it.
   */
  #outsideLimit(ctx: Pick<Ctx, 'access' | 'project' | 'ds'>): Limited {
    const l = ctx.access.readLimit!
    const raw = this.store.load(ctx.ds), gen = this.store.generation(ctx.ds), schema = this.schemas.get(ctx.project.id)
    const key = `${ctx.ds.id}|${l.key}`
    const hit = this.#limited.get(key)
    if (hit && hit.gen === gen && hit.schema === schema) return hit
    const priv = privacyOf(schema)
    const outside = (id: string): boolean => {
      const versions = l.published ? [raw.get(id)] : [raw.get(id), raw.get(draftOf(id))].filter((d) => !!d)
      return !versions.length || versions.some((d) => !d || (!ASSET_TYPES.has(d._type) && !inReadLimit(l, d, isPrivateDoc(d, priv))))
    }
    // After a write only the documents it changed are asked again.
    const changes = hit && hit.schema === schema ? this.store.changesSince(ctx.ds, hit.gen) : undefined
    const ids = new Set<string>(changes ? hit!.ids : undefined), named = new Set<string>(changes ? hit!.named : undefined)
    const check = (id: string) => {
      const d = raw.get(id) ?? raw.get(draftOf(id))
      const out = !!d && outside(id)
      if (out) ids.add(id); else ids.delete(id)
      if (out && [raw.get(id), raw.get(draftOf(id))].some((x) => x && l.types.has(x._type))) named.add(id); else named.delete(id)
    }
    if (changes) for (const m of changes) for (const id of m.keys()) check(baseOf(id))
    else for (const id of raw.keys()) check(baseOf(id))
    this.#limited.delete(key)
    const entry: Limited = { gen, schema, ids, named }
    this.#limited.set(key, entry)
    while (this.#limited.size > LIMITED_ENTRIES) this.#limited.delete(this.#limited.keys().next().value as string)
    return entry
  }
  /**
   * TES-1012: of hiddenIn under a read limit, the documents of the types the limit names, in order: a reader that names
   * the types it wants (search) has to leave out only these, which are none for a server without conditions.
   */
  hiddenOfNamedTypes(ctx: Pick<Ctx, 'access' | 'project' | 'ds'>): readonly string[] {
    const e = this.#outsideLimit(ctx), restricted = this.#restrictedIn(ctx)
    const own = e.sorted ??= [...e.named].sort()
    return restricted.size ? [...new Set([...own, ...restricted])].sort() : own
  }

  /**
   * C15: the type-level form of canRead: may the principal read documents of `type` at all (`content: 'any'`, the
   * default: some of its documents), or its private content (`'private'`)? Without `ds`, content:read anywhere in the
   * project counts (project-wide lists: the activity log, MCP orientation).
   */
  canReadType(ctx: Pick<Ctx, 'access' | 'project'> & { ds?: Dataset }, type: string, content: 'any' | 'private' = 'any'): boolean {
    const named = ctx.access.readLimit?.types.get(type) // TES-1012
    if (ctx.access.readLimit && !isSystemType(type) && (!named || (content === 'private' && !named.private))) return false
    return canReadTypeIn(ctx.access, privacyOf(this.schemas.get(ctx.project.id)), type, ctx.ds?.name, content)
  }

  /**
   * C15: does the principal read every document of the dataset (no type scope that hides anything in this schema)?
   * The fast path of every reader: its views and query results are then shared with every unrestricted reader.
   */
  readsEverything(ctx: Pick<Ctx, 'access' | 'project'> & { ds?: Dataset }): boolean {
    if (!this.readsEveryType(ctx)) return false
    // TES-556: restricted documents the caller is not invited to (in this dataset; without one, in any of the project's).
    return !this.sharing?.any(ctx.project.id) || (ctx.ds ? !this.hiddenIn(ctx as Ctx).size : can(ctx.access, 'admin'))
  }

  /**
   * TES-556: the base ids of the dataset the caller may not read because they are restricted to other people (empty
   * for project admins, for callers who read no private content, and where nothing is restricted). Readers that filter
   * by a list (SQL filters of the search index, the activity log, the Trash, exports) leave these ids out.
   */
  hiddenIn(ctx: Pick<Ctx, 'access' | 'project' | 'ds'>): ReadonlySet<string> {
    const restricted = this.#restrictedIn(ctx)
    if (!ctx.access.readLimit) return restricted
    const outside = this.#outsideLimit(ctx).ids // TES-1012
    return restricted.size ? new Set([...outside, ...restricted]) : outside
  }
  /** hiddenIn without the read limit, which the views apply to each version by itself (#typeView). */
  #restrictedIn(ctx: Pick<Ctx, 'access' | 'project' | 'ds'>): ReadonlySet<string> {
    return this.sharing && canReadPrivate(ctx.access, ctx.ds.name) ? this.sharing.hidden(ctx) : NO_IDS
  }

  /**
   * TES-556: hiddenIn for every dataset of the project the caller reads, by dataset name (project-wide lists: the
   * activity log, run logs). TES-982: with the private files and folders of the media library, for a caller without the
   * grant: an entry from before a file or a folder became private still has its name.
   */
  hiddenByDataset(ctx: Pick<Ctx, 'access' | 'project'>): Map<string, ReadonlySet<string>> {
    const out = new Map<string, ReadonlySet<string>>()
    const restricted = !!ctx.access.readLimit || !!this.sharing?.any(ctx.project.id), media = !scopeReads(ctx.access, PRIVATE_MEDIA, true)
    if (!restricted && !media) return out
    for (const ds of this.admin.datasets(ctx.project.id)) {
      const h = new Set(restricted ? this.hiddenIn({ ...ctx, ds }) : NO_IDS)
      if (media) {
        for (const id of privateFolders(this.admin.db, ds.id)) h.add(id)
        if (this.mediaFiles(ds).closed.size) for (const d of this.store.load(ds).values()) if (isPrivateLibraryFile(d)) h.add(d._id)
      }
      if (h.size) out.set(ds.name, h)
    }
    return out
  }

  /**
   * C15: readsEverything without restricted documents (TES-556): the type scope alone hides nothing. TES-865: nor the
   * form rule (form types without content:private-fields; without `ds`, the permission anywhere in the project counts).
   */
  readsEveryType(ctx: Pick<Ctx, 'access' | 'project'> & { ds?: Dataset }): boolean {
    if (ctx.access.readLimit || limitsTypes(ctx.access)) return false // TES-1012
    const priv = privacyOf(this.schemas.get(ctx.project.id))
    if (hidesForms(ctx.access, priv, ctx.ds?.name)) return false
    if (!limitsReads(ctx.access)) return true
    for (const t of priv.any) if (!scopeReads(ctx.access, t, true)) return false
    // TES-982: private files of the media library, for a scope that does not name them.
    return scopeReads(ctx.access, PRIVATE_MEDIA, true) || !(ctx.ds ? [ctx.ds] : this.admin.datasets(ctx.project.id)).some((ds) => this.mediaFiles(ds).closed.size > 0)
  }

  #mediaFiles = new Map<string, MediaFiles>()
  /**
   * TES-982: the library files of a dataset by content hash, private ones apart: what the asset routes and the fast path
   * of readers ask on every request. Follows the writes of the dataset instead of being read again.
   */
  mediaFiles(ds: Dataset): MediaFiles {
    const raw = this.store.load(ds)
    const gen = this.store.generation(ds)
    const c = this.#mediaFiles.get(ds.id)
    if (c?.gen === gen) return c
    const changes = c && this.store.changesSince(ds, c.gen)
    let next: MediaFiles
    if (c && changes) {
      const was = new Map<string, Doc | undefined>()
      for (const m of changes) for (const [id, d] of m) if (!was.has(id)) was.set(id, d)
      next = c
      for (const [id, before] of was) { countFile(next, before, -1); countFile(next, raw.get(id), 1) }
      next.gen = gen
    } else {
      next = { gen, open: new Map(), closed: new Map() }
      for (const d of raw.values()) countFile(next, d, 1)
    }
    this.#mediaFiles.set(ds.id, next)
    return next
  }

  /**
   * C15: the types canReadType allows, for readers that filter by a list (SQL filters of the activity log and the
   * Trash, exports): null when the scope reads every type (a read list with "*", or none). Includes named types the
   * schema no longer has (their old activity and Trash rows).
   */
  readableTypes(ctx: Pick<Ctx, 'access' | 'project'> & { ds?: Dataset }): string[] | null {
    if (!limitsTypes(ctx.access)) return null
    const names = new Set([...this.schemas.get(ctx.project.id).documentTypes().map((t) => t.name), ...namedTypes(ctx.access)])
    return [...names].filter((t) => !isSystemType(t) && this.canReadType(ctx, t)).sort()
  }

  /** True when reads in this perspective are filtered by type (a read list without "*"), not only by private content. */
  isScoped(ctx: Ctx, perspective: Perspective): boolean {
    return limitsTypes(ctx.access) && !(perspective === 'published' && ctx.ds.visibility === 'public')
  }

  /** The type scope applied to one document (rule 2 of canRead, without the published-public exception; TES-865: form types). */
  #inScope(ctx: Ctx, doc: Doc | undefined, priv: Privacy): boolean {
    if (!doc) return false
    if (isPrivateAsset(doc)) return true
    return scopeReadsIn(ctx.access, priv, doc._type, isPrivateDoc(doc, priv), ctx.ds.name)
  }

  /** TES-482 (N1): may the principal see templates (of `type`)? Only who may write content: never a read token. */
  readsTemplates(ctx: Pick<Ctx, 'access' | 'ds'>, type?: string): boolean {
    return canReadPrivate(ctx.access, ctx.ds.name) && can(ctx.access, 'content:write', ctx.ds.name, type)
  }

  /** TES-482 (N1): the document types that have at least one template in the dataset (one pass per content generation). */
  templateTypes(ds: Dataset): Set<string> {
    const c = this.#cache(ds)
    if (!c.templateTypes) {
      const counts = new Map<string, number>()
      for (const d of this.store.load(ds).values()) if (isTemplate(d)) counts.set(d._type, (counts.get(d._type) ?? 0) + 1)
      c.templateCounts = counts
      c.templateTypes = new Set(counts.keys())
    }
    return c.templateTypes
  }

  /**
   * The view a principal may read; every query path (`*`, `->`, references(), count(), sub-queries) goes through it.
   * WS-I: principals without content:read get the published view minus private documents.
   * C15: principals with a type scope get the perspective filtered by canRead (cached per scope + schema version).
   * TES-482 (N1): templates are in no view unless the caller asks (`templates: true`, the templates routes and tools),
   * and then only for principals who may write content (readsTemplates).
   */
  viewFor(ctx: Ctx, perspective: Perspective, opts: { templates?: boolean } = {}): DatasetView {
    const v = this.#viewFor(ctx, perspective, opts)
    // TES-551 (M3, security review): inside an AI tool call, the view reports the fully private types a query reads
    // (by id, by type, or a scan of everything that holds one): the run is tainted from what it read.
    return readTracker() ? trackedView(v, ctx.ds) : v
  }
  #viewFor(ctx: Ctx, perspective: Perspective, opts: { templates?: boolean } = {}): DatasetView {
    const v = this.#documentView(ctx, perspective, opts)
    // TES-858: readers of private content without content:private-fields read every document without its private
    // fields (the public view already leaves them out). One view per view it maps, so readers share it and its indexes.
    if (!canReadPrivate(ctx.access, ctx.ds.name) || readsPrivateFields(ctx.access, ctx.ds.name)) return v
    // TES-1012: published content through a custom MCP server has the values a website's visitor gets.
    if (ctx.access.readLimit?.published) return publicValuesView(v, this.schemas.get(ctx.project.id))
    return privateFieldFreeView(v, this.schemas.get(ctx.project.id))
  }
  /** The documents a principal may read (viewFor before private fields). */
  #documentView(ctx: Ctx, perspective: Perspective, opts: { templates?: boolean } = {}): DatasetView {
    const v = this.#typeView(ctx, perspective, opts)
    // TES-556: restricted documents the caller is not invited to, and private files only they use, are not in the view.
    // One view per set of hidden documents (readers with the same set share it, its indexes and its query cache).
    const hidden = this.#restrictedIn(ctx)
    if (!hidden.size) return v
    const c = this.#cache(ctx.ds)
    c.scoped ??= new Map()
    const key = `${viewId(v)}|restricted|${hiddenSig(hidden)}`
    let w = c.scoped.get(key)
    if (!w) {
      const raw = this.store.load(ctx.ds)
      const types = new Set<string>(ASSET_TYPES)
      for (const id of hidden) for (const d of [raw.get(id), raw.get(draftOf(id))]) if (d) types.add(d._type)
      c.scoped.set(key, (w = filterView(v, (d) => !hidden.has(baseOf(d._id)) && (!isPrivateAsset(d) || this.canRead(ctx, d, perspective)), (t) => types.has(t))))
    }
    return w
  }

  /** viewFor without restricted documents: the public view, or the perspective as the type scope sees it. */
  #typeView(ctx: Ctx, perspective: Perspective, opts: { templates?: boolean } = {}): DatasetView {
    if (!canReadPrivate(ctx.access, ctx.ds.name)) {
      if (isWriteOnly(ctx.access)) throw readRefusal.writeOnly()
      if (perspective !== 'published') throw readRefusal.drafts(ctx.access)
      if (ctx.ds.visibility !== 'public') throw readRefusal.privateDataset(ctx.ds.name, ctx.access)
      return this.publicView(ctx.ds, ctx.project.id)
    }
    if (ctx.access.readLimit?.published && perspective !== 'published') throw readRefusal.publishedOnly() // TES-1012
    const templates = this.templateTypes(ctx.ds)
    const withTemplates = !!opts.templates && templates.size > 0 && this.readsTemplates(ctx)
    const notes = this.hasNotes(ctx.ds) // TES-586: notes and notebooks are in no view
    if (this.readsEveryType(ctx)) {
      const base = this.view(ctx.ds, perspective)
      if ((withTemplates || !templates.size) && !notes && !this.noteOnlyAssets(ctx.ds).size) return base
      const c = this.#cache(ctx.ds)
      const key = `${this.#perspectiveKey(ctx.ds, perspective)}${withTemplates ? '|templates' : ''}`
      c.noTemplates ??= new Map()
      let v = c.noTemplates.get(key)
      if (!v) c.noTemplates.set(key, (v = !notes ? withoutTemplates(base, templates)
        : filterView(base, (d) => !isNoteType(d._type) && (withTemplates || !isTemplate(d)), (t) => NOTE_TYPES.has(t) || (!withTemplates && templates.has(t)), { pure: true })))
      // TES-586 (security review): files only notes use are readable by who may read one of those notes, also for
      // callers who read everything else: a personal note's files are its author's alone. One view per kind of reader
      // (the notes rule depends only on the person, see-as and whether notes are open to them).
      const owned = this.noteOnlyAssets(ctx.ds)
      if (!owned?.size) return v
      const who = `${this.notesReaderKey(ctx)}`
      c.scoped ??= new Map()
      const okey = `${key}|note-files|${who}`
      let w = c.scoped.get(okey)
      // TES-757: pure while the files of notes stay as they are (#advance carries it only then).
      if (!w) c.scoped.set(okey, (w = filterView(v, (d) => !owned.has(d._id) || this.canRead(ctx, d, perspective), (t) => ASSET_TYPES.has(t), { pure: true })))
      return w
    }
    const c = this.#cache(ctx.ds)
    // TES-865: and whether the reader reads form submissions (a scope alone does not say it).
    const key = `${this.#perspectiveKey(ctx.ds, perspective)}|${typesKey(ctx.access)}|${readsSubmissions(ctx.access, ctx.ds.name) ? 'forms' : 'no-forms'}|${this.schemas.get(ctx.project.id).version}|${ctx.ds.visibility}${withTemplates ? '|templates' : ''}${ctx.access.readLimit ? `|limit:${ctx.access.readLimit.key}` : ''}`
    c.scoped ??= new Map()
    const hit = c.scoped.get(key)
    if (hit) return hit
    // TES-192: filtered lazily per type. TES-757: canRead reads the document alone (and the scope, schema and dataset
    // visibility of the key) except for private files; #advance carries the view only over changes that leave those alone.
    // TES-556: without the restriction (the view is shared by every reader of this type scope; viewFor narrows it per reader).
    const keep = (d: Doc) => !isNoteType(d._type) && (withTemplates || !isTemplate(d)) && this.#canReadTyped(ctx, d, perspective)
    if (!ctx.access.readLimit) {
      const v = filterView(this.view(ctx.ds, perspective), keep, undefined, { pure: true })
      c.scoped.set(key, v)
      return v
    }
    // TES-1012: the files of a limited reader follow the documents that use them, so they are in a view of their own
    // that is built again after a write; the documents below it are carried over the write like any scoped view.
    const dkey = `${key}|documents`
    let docs = c.scoped.get(dkey)
    if (!docs) c.scoped.set(dkey, (docs = filterView(this.view(ctx.ds, perspective), (d) => ASSET_TYPES.has(d._type) || keep(d), undefined, { pure: true })))
    const v = filterView(docs, (d) => !ASSET_TYPES.has(d._type) || this.#canReadTyped(ctx, d, perspective), (t) => ASSET_TYPES.has(t))
    c.scoped.set(key, v)
    return v
  }

  /** WS-I: published documents of a dataset minus private types and private assets (cached per content generation + schema). */
  publicView(ds: Dataset, projectId: string): DatasetView {
    const c = this.#cache(ds)
    const schema = this.schemas.get(projectId)
    if (c.publicView?.schema !== schema) c.publicView = { schema, view: publicView(this.view(ds, 'published'), schema, this.templateTypes(ds)) }
    return c.publicView.view
  }

  /**
   * What an anonymous visitor may read of what this caller may read: published documents without private types, documents,
   * fields and person ids, also in a private dataset and for a caller who reads all of them. For what a website publishes
   * of an answer it gets with its own token (query's `visibility: "public"`).
   */
  publicViewFor(ctx: Ctx): DatasetView {
    const v = this.viewFor(ctx, 'published')
    if (!canReadPrivate(ctx.access, ctx.ds.name)) return v // the public view already
    const schema = this.schemas.get(ctx.project.id)
    const hit = publicOf.get(v)
    if (hit?.schema === schema) return hit.view
    const view = publicView(v, schema, this.templateTypes(ctx.ds))
    publicOf.set(v, { schema, view })
    return view
  }

  /** WS-I: documents by id as visible to this principal (`/data/doc`, SDK getDocuments). */
  documentsFor(ctx: Ctx, ids: string[]): (Doc | null)[] {
    if (canReadPrivate(ctx.access, ctx.ds.name)) return this.getDocuments(ctx, ids)
    const v = this.viewFor(ctx, 'published')
    return ids.map((id) => v.byId(id) ?? null)
  }

  /**
   * TES-586: private files whose every live user is a note (personal or shared), by id; cached per generation. Their
   * readers are the readers of those notes, whatever else the caller may read (viewFor, canRead).
   */
  noteOnlyAssets(ds: Dataset): Set<string> {
    const c = this.#cache(ds)
    if (c.noteAssets) return c.noteAssets
    const raw = this.store.load(ds)
    const out = new Set<string>()
    for (const t of NOTE_TYPES) for (const d of this.view(ds, 'raw').byType(t)) for (const r of collectRefs(d)) {
      if (out.has(r.id) || !r.id.startsWith('private-')) continue
      const a = raw.get(r.id)
      if (!a || !isPrivateAsset(a)) continue
      if (this.referrers(ds, r.id).every((src) => src === r.id || isNoteDoc(raw.get(src)))) out.add(r.id)
    }
    // Files held outside the live store by notes: the Trash (they stay their note's: a restore brings them back) and,
    // security review (notes-pages), the history (a replaced cover, a removed picture: readers are the note's current
    // readers; a note gone from the live store and the Trash leaves them to nobody). A Trash holder counts while every
    // live user is a note; a history holder only while nothing live uses the file (its live users decide otherwise).
    const trashed = new Map<string, Doc[]>()
    for (const [id, holders] of this.#noteHeld(ds)) {
      const a = raw.get(id)
      if (!a || !isPrivateAsset(a)) continue
      const live = this.referrers(ds, id).filter((src) => src !== id)
      const notesOnly = live.every((src) => isNoteDoc(raw.get(src)))
      const kept = holders.filter((x) => (x.kind === 'trash' ? notesOnly : !live.length)).map((x) => x.doc)
      if (!kept.length) continue
      out.add(id)
      trashed.set(id, kept)
    }
    c.noteAssets = out
    c.noteAssetsTrash = trashed
    return out
  }

  /** Notes' files outside the live store, by dataset: recomputed only when a note or the notes' Trash changed. */
  #noteHeldCache = new Map<string, { sig: string; held: Map<string, { kind: 'trash' | 'history'; doc: Doc }[]> }>()

  /**
   * The private files the notes' Trash and the notes' history reference (real references: src/notes/files.ts), with
   * the note that holds each. The history query reads the revisions of the dataset's notes by id (indexed).
   */
  #noteHeld(ds: Dataset): Map<string, { kind: 'trash' | 'history'; doc: Doc }[]> {
    const live = [...this.view(ds, 'raw').byType(NOTE_TYPE)]
    let trashIds: string[] = []
    try { trashIds = this.store.trashList(ds, { types: [NOTE_TYPE], limit: 10_000, offset: 0 } as never).rows.map((r) => r.id) } catch { /* a store without the Trash */ }
    const sig = `${live.map((d) => `${d._id}:${String(d._rev ?? '')}`).join(',')}|${trashIds.join(',')}`
    const hit = this.#noteHeldCache.get(ds.id)
    if (hit && hit.sig === sig) return hit.held
    const held = new Map<string, { kind: 'trash' | 'history'; doc: Doc }[]>()
    const add = (id: string, h: { kind: 'trash' | 'history'; doc: Doc }) => {
      const l = held.get(id) ?? []
      if (!l.some((x) => x.kind === h.kind && x.doc._id === h.doc._id)) l.push(h)
      held.set(id, l)
    }
    const docs = new Map<string, Doc>(live.map((d) => [d._id, d]))
    for (const id of trashIds) {
      const row = this.store.trashItem(ds, id) // the list has no document bodies
      const d = (row?.published ?? row?.draft) as Doc | null
      if (!d) continue
      const doc = { ...d, _id: id }
      docs.set(id, doc)
      for (const f of privateRefs(d)) add(f, { kind: 'trash', doc })
    }
    try {
      for (const [docId, files] of revisionFiles(this.admin.db, ds.id, [...docs.keys()])) {
        const doc = docs.get(docId) ?? { _id: docId, _type: NOTE_TYPE } // gone: no author, nobody reads it
        for (const f of files) add(f, { kind: 'history', doc })
      }
    } catch { /* a store without revisions */ }
    this.#noteHeldCache.set(ds.id, { sig, held })
    return held
  }

  /** After the notes' Trash or history changed outside a content write (a purge, an erase): forget what was known. */
  forgetNoteFiles(ds: Dataset): void {
    this.#noteHeldCache.delete(ds.id)
    this.#views.delete(ds.id) // every view of the dataset is built again
  }

  /** TES-586: notes in the Trash or the history of notes that hold this private file (see noteOnlyAssets). */
  #trashedNoteUsers(ds: Dataset, id: string): Doc[] {
    if (!id.startsWith('private-')) return []
    this.noteOnlyAssets(ds)
    return this.#cache(ds).noteAssetsTrash?.get(id) ?? []
  }

  /** TES-586: what the notes rule depends on for a caller (src/notes/access.ts): the person, see-as, and the access kind. */
  notesReaderKey(ctx: Ctx): string {
    const p = ctx.access.principal
    const person = p.kind === 'user' || p.kind === 'personal' ? p.user.id : p.kind === 'token' ? (p.token.userId ?? `tok:${p.token.id}`) : p.kind
    return `${person}|${p.kind === 'user' && p.seeAs ? 'seeas' : ''}|${can(ctx.access, 'content:write', ctx.ds.name) ? 'w' : 'r'}|${this.notes?.enabled?.(ctx.project.id) === false ? 'off' : 'on'}`
  }

  /** TES-586: does the dataset hold notes or notebooks (raw, this generation)? */
  hasNotes(ds: Dataset): boolean {
    const counts = this.typeCounts(ds, 'raw')
    for (const t of NOTE_TYPES) if (counts[t]) return true
    return false
  }

  /** 404 unless the document (any version, or its latest revision) is inside the principal's read scope. */
  assertReadable(ctx: Ctx, id: string) {
    const raw = this.store.load(ctx.ds)
    const base = baseOf(id)
    // TES-586: before every fast path: a note (live, or as last stored) reads by the notes rule alone.
    {
      const live = [raw.get(draftOf(base)), raw.get(base)].filter((d): d is Doc => !!d)
      const last = live.length ? undefined : (() => { const r = this.store.history(ctx.ds, id, 5).find((x) => !x.deleted) ?? this.store.history(ctx.ds, id, 1)[0]; return r ? this.store.revision(ctx.ds, id, r.rev) : null })()
      const versions = last ? [last] : live
      if (versions.some((d) => isNoteDoc(d))) {
        if (!versions.every((d) => this.canRead(ctx, d))) throw documentNotFound(base)
        return
      }
    }
    // TES-482 (N1): before the fast path: a template (live, or as last stored) is only for who may list templates.
    if (canReadPrivate(ctx.access, ctx.ds.name) && !this.readsTemplates(ctx)) {
      const live = [raw.get(draftOf(base)), raw.get(base)].filter((d): d is Doc => !!d)
      const last = live.length ? undefined : (() => { const r = this.store.history(ctx.ds, id, 5).find((x) => !x.deleted) ?? this.store.history(ctx.ds, id, 1)[0]; return r ? this.store.revision(ctx.ds, id, r.rev) : null })()
      if ([...live, last].some((d) => isTemplate(d))) throw documentNotFound(base)
    }
    if (this.readsEverything(ctx)) return
    // TES-217: every existing version must be readable.
    const versions = [raw.get(draftOf(base)), raw.get(base)].filter((d): d is Doc => !!d)
    if (versions.some((d) => !this.canRead(ctx, d))) throw documentNotFound(base)
    let doc: Doc | null | undefined = raw.get(id) ?? raw.get(draftOf(base)) ?? raw.get(base)
    if (!doc) {
      const last = this.store.history(ctx.ds, id, 5).find((r) => !r.deleted) ?? this.store.history(ctx.ds, id, 1)[0]
      doc = last ? this.store.revision(ctx.ds, id, last.rev) : null
    }
    if (!doc || !this.canRead(ctx, doc)) throw documentNotFound(base)
  }

  /** Reverse reference index: target id → source ids (raw). */
  referrers(ds: Dataset, targetId: string): string[] {
    const c = this.#cache(ds)
    if (!c.referrers) {
      const idx = new Map<string, Set<string>>()
      for (const d of this.store.load(ds).values()) {
        for (const ref of collectRefs(d)) {
          let s = idx.get(ref.id)
          if (!s) idx.set(ref.id, (s = new Set()))
          s.add(d._id)
        }
      }
      c.referrers = idx
    }
    return [...(c.referrers.get(baseOf(targetId)) ?? [])]
  }

  /** separe::url for the caller. TES-1012: under a read limit, only of documents in its view: an address says a document is there. */
  #urlOf(ctx: Ctx, perspective: Perspective): ((ref: unknown, lang: unknown, site?: unknown) => string | null) | undefined {
    const urls = this.routes?.urlOf(ctx.project, ctx.ds, perspective, ctx.access)
    if (!urls || !ctx.access.readLimit) return urls
    const view = this.#viewFor(ctx, perspective)
    return (ref, lang, site) => {
      const id = typeof ref === 'string' ? ref : (ref as { _ref?: unknown } | null)?._ref ?? (ref as { _id?: unknown } | null)?._id
      return typeof id === 'string' && view.byId(baseOf(id)) ? urls(ref, lang, site) : null
    }
  }

  /** `opts.maxLength`: a longer query text for the server's own queries (database views with computed columns). */
  query(ctx: Ctx, query: string, params: Obj, perspective: Perspective, opts: { maxLength?: number; visibility?: 'public' } = {}) {
    const t0 = performance.now()
    let result: unknown
    checkParams(params)
    try {
      const open = opts.visibility === 'public'
      result = runQuery(query, open ? this.publicViewFor(ctx) : this.viewFor(ctx, perspective), params, { defaultLocale: ctx.project.settings.i18n.defaultLanguage, fallbacks: ctx.project.settings.i18n.fallbacks,
        urlOf: this.#urlOf(ctx, perspective), identity: open ? null : identityOf(ctx.access), userProfile: this.#profileResolver(ctx), maxLength: opts.maxLength, timeZone: ctx.project.settings.timeZone }) // WS-K: separe::url; TES-021: $identity
    } catch (e) {
      throw queryError(e, query)
    }
    const ms = Math.round((performance.now() - t0) * 100) / 100
    return { query, result: result ?? null, ms, cacheTags: cacheTagsFor(ctx.project.id, query, result, params) }
  }

  /**
   * TES-432: evaluate one GROQ-lite expression (a filter, or a projection written `@{…}`) on each document, with the
   * caller's view as the dataset (`->`, `*` and sub-queries read what the caller may read), the project's locales,
   * `separe::url` and `$identity`, as a query would. The evaluation budget covers all documents together.
   */
  evaluateEach(ctx: Ctx, perspective: Perspective, expr: string, params: Obj, docs: Doc[], budget?: { left: number; limit: number }, view?: DatasetView): unknown[] {
    checkParams(params)
    let prepared
    try { prepared = prepareQuery(expr) } catch (e) { throw queryError(e, expr) }
    const limit = queryBudget()
    // TES-432: a caller that evaluates several times for one request (search's steps) passes one budget for all of them,
    // and may narrow what the expression reads (search's `visibility: "public"`): references, `*[…]` and
    // separe::url then reach only the documents of that view.
    const data = view ?? this.viewFor(ctx, perspective)
    const urls = this.#urlOf(ctx, perspective)
    const refId = (ref: unknown): string | null => (typeof ref === 'string' ? ref : ref && typeof ref === 'object' ? String((ref as { _ref?: unknown; _id?: unknown })._ref ?? (ref as { _id?: unknown })._id ?? '') || null : null)
    const urlOf = urls && view ? (ref: unknown, lang: unknown, site?: unknown) => { const id = refId(ref); return id && view.byId(id.replace(/^drafts\./, '')) ? urls(ref, lang, site) : null } : urls
    const env = { data, params, now: new Date().toISOString(), timeZone: ctx.project.settings.timeZone, defaultLocale: ctx.project.settings.i18n.defaultLanguage, fallbacks: ctx.project.settings.i18n.fallbacks,
      urlOf, budget: budget ?? (limit > 0 ? { left: limit, limit } : undefined), identity: identityOf(ctx.access), userProfile: this.#profileResolver(ctx) }
    try {
      const out = docs.map((d) => evaluateIn(prepared.ast, env, d) ?? null)
      if (limit > 0) assertResultSize(out, maxResultBytes())
      return out
    } catch (e) { throw queryError(e, expr) }
  }

  /**
   * TES-195: `query` for the read routes (HTTP query endpoint, MCP query tool), through the query result cache.
   * Access is checked by viewFor() before any lookup. The key starts with the id of the view the principal reads
   * (dataset + generation + perspective + read scope), then everything else the evaluation depends on: the read
   * scope again (separe::url filters by it), schema version, locale and routing settings, query text and params.
   * TES-601, `opts`: `beforeEvaluate` runs on a cache miss, just before the evaluation, and may throw to refuse it (the
   * anonymous query budget); a hit never calls it. `anonymous`: the miss is stored in the cache's anonymous segment
   * (src/cache/query-cache.ts). `maxLength`: a longer text for a query the server wrote (a GraphQL operation as GROQ).
   */
  queryCached(ctx: Ctx, query: string, params: Obj, perspective: Perspective, opts: QueryCacheOpts = {}): CachedQueryResult {
    const observe = this.queryObserver
    if (!observe) return this.#queryCached(ctx, query, params, perspective, opts)
    const t0 = performance.now()
    try {
      const r = this.#queryCached(ctx, query, params, perspective, opts)
      if (r.marks && r.status === 'HIT') r.marks.push(performance.now())
      observe(ctx, { query, params, perspective, status: r.status, ms: r.ms, bytes: r.payload.resultJson.length, marks: r.marks })
      return r
    } catch (e) {
      observe(ctx, { query, params, perspective, status: 'ERROR', ms: performance.now() - t0, bytes: 0, error: e instanceof SepareError ? e.code : 'internal_error',
        failure: e instanceof SepareError ? { status: e.status, message: e.message, hint: e.hint } : { status: 500, message: 'Internal server error', hint: 'The server log has the details for this errorId' } })
      throw e
    }
  }

  /**
   * WS-X (TES-009): the content source map of a query, cached next to its result (same key plus a suffix, same
   * invalidation). `compute` returns the map; the cached value is its JSON. Uncached: computed on every call.
   */
  sourceMapCached(ctx: Ctx, query: string, params: Obj, perspective: Perspective, compute: () => unknown, anonymous = false): string {
    const qc = this.queryCache
    if (!qc.options.enabled || ctx.project.settings.cache?.query === false || readTracker()) return JSON.stringify(compute()) ?? 'null'
    let prepared
    try { prepared = prepareQuery(query) } catch (e) { throw queryError(e, query) }
    const view = this.viewFor(ctx, perspective)
    const gen = this.store.generation(ctx.ds)
    const key = `${this.#cacheKey(ctx, view, query, params, prepared.usesIdentity)}\u0001sourcemap`
    const hit = qc.get(key, ctx.project.id, ctx.ds.id, gen)
    if (hit) return hit.resultJson
    const t0 = performance.now()
    const json = JSON.stringify(compute()) ?? 'null'
    const ttl = Math.min(ctx.project.settings.cache?.ttl !== undefined ? ctx.project.settings.cache.ttl * 1000 : qc.options.ttlMs, qc.options.ttlMs, prepared.timeDependent ? qc.options.timeTtlMs : Infinity)
    qc.set(key, ctx.project.id, ctx.ds.id, gen, { resultJson: json, tagsJson: '[]', cacheTags: [], etag: '', ms: Math.round((performance.now() - t0) * 100) / 100 }, ttl, anonymous)
    return json
  }

  /**
   * The result source map of a query as JSON, cached with the result; "null" when it exceeds the query budget (the
   * query itself stands). `opts` as for queryCached: `beforeEvaluate` is called (and may throw) only when the map is computed.
   */
  sourceMapJson(ctx: Ctx, query: string, params: Obj, perspective: Perspective, opts: QueryCacheOpts = {}): string {
    const { beforeEvaluate } = opts
    const s = ctx.project.settings
    return this.sourceMapCached(ctx, query, params, perspective, () => {
      beforeEvaluate?.()
      try {
        return sourceMapFor(query, this.viewFor(ctx, perspective), params, { defaultLocale: s.i18n.defaultLanguage, fallbacks: s.i18n.fallbacks, timeZone: s.timeZone, urlOf: this.#urlOf(ctx, perspective) })
      } catch { return null }
    }, opts.anonymous)
  }

  #cacheKey(ctx: Ctx, view: DatasetView, query: string, params: Obj, usesIdentity: boolean): string {
    const stamp = settingsStamp(ctx.project.settings)
    // The type scope (C15) and, TES-865, whether it reads form submissions; the view id already separates public / full / scoped.
    const scope = `${typesKey(ctx.access)}${ctx.access.readLimit?.key ?? ''}${readsSubmissions(ctx.access, ctx.ds.name) ? '' : '|no-forms'}`
    // TES-483: public profiles read with `->` on user references change without a dataset write.
    const profiles = this.profiles?.stamp(ctx.project) ?? ''
    let key = `${viewId(view)}\u0001${scope}\u0001${this.schemas.get(ctx.project.id).version}\u0001${stamp}\u0001${profiles}\u0001${query}\u0001${stableStringify(params)}`
    // TES-021: a query that reads $identity is cached per principal, so one reader never gets another's result.
    if (usesIdentity) key += `\u0001${identityOf(ctx.access) ?? ''}`
    return key
  }

  #queryCached(ctx: Ctx, query: string, params: Obj, perspective: Perspective, { beforeEvaluate, anonymous, maxLength, keepsResponse }: QueryCacheOpts = {}): CachedQueryResult {
    const t0 = performance.now()
    const view = this.viewFor(ctx, perspective)
    const gen = this.store.generation(ctx.ds)
    let prepared
    try { prepared = prepareQuery(query, maxLength) } catch (e) { throw queryError(e, query) }
    const tParsed = performance.now() // TES-357
    checkParams(params)
    const qc = this.queryCache
    // TES-551 (M3): an AI tool call evaluates (no cache hit), so the read tracker sees what the query reads.
    const enabled = qc.options.enabled && ctx.project.settings.cache?.query !== false && !readTracker()
    const elapsed = () => Math.round((performance.now() - t0) * 100) / 100
    let key = ''
    if (enabled) {
      key = this.#cacheKey(ctx, view, query, params, prepared.usesIdentity)
      const hit = qc.get(key, ctx.project.id, ctx.ds.id, gen)
      if (hit) return { payload: hit, status: 'HIT', ms: elapsed(), marks: [t0, tParsed] }
    }
    beforeEvaluate?.()
    let result: unknown
    try {
      // WS-S (TES-216): the evaluation budget and the result size limit apply to every miss.
      const limit = queryBudget()
      result = evaluate(prepared.ast, { data: view, params, now: new Date().toISOString(), timeZone: ctx.project.settings.timeZone, defaultLocale: ctx.project.settings.i18n.defaultLanguage, fallbacks: ctx.project.settings.i18n.fallbacks,
        urlOf: this.#urlOf(ctx, perspective), budget: limit > 0 ? { left: limit, limit } : undefined, identity: identityOf(ctx.access), userProfile: this.#profileResolver(ctx) }) ?? null
      if (limit > 0) assertResultSize(result, maxResultBytes())
    } catch (e) { throw queryError(e, query) }
    const ms = elapsed()
    const tEvaluated = performance.now()
    const cacheTags = cacheTagsFor(ctx.project.id, query, result, params)
    const resultJson = JSON.stringify(result) ?? 'null'
    const tagsJson = JSON.stringify(cacheTags)
    // The schema version is part of the ETag (security audit 0.3: a visibility change alters anonymous results).
    const payload: QueryPayload = { resultJson, tagsJson, cacheTags, etag: etagOf(`${this.schemas.get(ctx.project.id).version}\0${query}`, resultJson, tagsJson), ms, ...(keepsResponse ? { kept: resultJson.length } : {}) }
    if (enabled) {
      const ttlCap = ctx.project.settings.cache?.ttl
      const ttl = Math.min(ttlCap !== undefined ? ttlCap * 1000 : qc.options.ttlMs, qc.options.ttlMs, prepared.timeDependent ? qc.options.timeTtlMs : Infinity)
      qc.set(key, ctx.project.id, ctx.ds.id, gen, payload, ttl, anonymous)
    } else qc.bypass(ctx.project.id)
    return { payload, status: enabled ? 'MISS' : 'BYPASS', ms, result, marks: [t0, tParsed, tEvaluated, performance.now()] }
  }

  /**
   * TES-757: a value computed from what the caller reads in `perspective`, kept with the caller's view of the dataset
   * (so never shared between readers who see different documents). Until the next write a call returns it as it is.
   * After writes, `compute` gets the previous value and the `_id`s (as the view names them) of the documents that
   * changed, were added or left since, to update it; it gets nothing when there is no previous value (the first read,
   * a change too large to follow, the views built again). Inside an AI tool call it always computes (the read tracker
   * sees what it reads). `compute` may update `prev.value` in place (when it throws, the next call passes the same
   * value and ids again), so hand out copies of what callers keep.
   */
  memo<T>(ctx: Ctx, perspective: Perspective, key: string, compute: (prev?: { value: T; changed: string[] }) => T): T {
    if (readTracker()) return compute()
    const view = this.#viewFor(ctx, perspective)
    let m = memos.get(view)
    if (!m) memos.set(view, (m = new Map()))
    const hit = m.get(key)
    if (hit && !hit.changed) { m.delete(key); m.set(key, hit); return hit.value as T }
    const value = compute(hit ? { value: hit.value as T, changed: [...hit.changed!] } : undefined)
    // The view of this generation may have changed meanwhile (compute wrote): keep the value only with the view it read.
    if (this.#viewFor(ctx, perspective) === view) {
      m.delete(key)
      m.set(key, { value })
      while (m.size > MEMO_ENTRIES) m.delete(m.keys().next().value as string)
    }
    return value
  }

  /**
   * Raw documents by id. Pass a Ctx to apply the principal's read scope (hidden documents come back as null) and, TES-858,
   * its access to private fields (left out without content:private-fields).
   */
  getDocuments(target: Dataset | Ctx, ids: string[]): (Doc | null)[] {
    const ctx = 'ds' in target ? target : null
    const raw = this.store.load(ctx ? ctx.ds : (target as Dataset))
    const schema = ctx ? this.schemas.get(ctx.project.id) : undefined
    return ids.map((id) => {
      const d = raw.get(id) ?? null
      if (!d || !ctx) return d
      if (!this.canRead(ctx, d, isDraftId(id) ? 'raw' : 'published')) return null // C15: type scopes + WS-I private content
      return redactFor(ctx.access, ctx.ds.name, schema!, d) // TES-858: without private fields unless the caller reads them
    })
  }

  /** TES-858: a document (a revision, a release version, a Trash entry) as the caller may read it: without private fields unless it holds content:private-fields. */
  redact<T extends object>(ctx: Pick<Ctx, 'access' | 'ds' | 'project'>, d: T): T {
    return redactFor(ctx.access, ctx.ds.name, this.schemas.get(ctx.project.id), d)
  }

  /**
   * TES-477: a document's visibility as the API reports it: what is set on it, what applies, and where that comes from
   * (`explicit`: its own switch; `inherited`: an ancestor page; `type`: the type's default). undefined for documents
   * of types without per-document visibility. `get` looks ancestors up by base id (default: the caller's drafts view,
   * so an ancestor the caller cannot read is not named).
   */
  visibilityInfo(ctx: Ctx, doc: Doc, get?: (id: string) => Doc | undefined): DocumentVisibility | undefined {
    const t = this.schemas.get(ctx.project.id).get(doc._type)
    if (!hasDocumentVisibility(t)) return undefined
    const v = visibilityOf(doc, t)
    let lookup = get
    if (!lookup && v.visibilitySource === 'inherited') {
      const view = this.viewFor(ctx, 'drafts')
      lookup = (id) => view.byId(id) ?? undefined
    }
    return { id: baseOf(doc._id), visibility: ownVisibility(doc) ?? null, ...v, ...(v.visibilitySource === 'inherited' ? { inheritedFrom: inheritedFrom(doc, lookup!) } : {}) }
  }

  /** Test hook (TES-735): `f` reads views built from scratch; the views held before are kept as they were. */
  withFreshViews<T>(ds: Dataset, f: () => T): T {
    const held = this.#views.get(ds.id)
    this.#views.delete(ds.id)
    try { return f() } finally { if (held) this.#views.set(ds.id, held); else this.#views.delete(ds.id) }
  }

  /** TES-477: forget that a project's datasets were checked, so the next read checks them again (tests: data written before 0.63). */
  recheckInherited(projectId: string) { for (const ds of this.admin.datasets(projectId)) { this.inheritedFor.delete(ds.id); this.inheritedRetry.delete(ds.id) } }
}

/** TES-021: the value of `$identity`: the principal's id (user id, or token id), null for anonymous readers. */
function identityOf(access: Access): string | null {
  return access.principal.kind === 'anonymous' || access.author === 'anonymous' ? null : access.author
}

/** TES-011: each parameter is limited to 64 KB of JSON. */
function checkParams(params: Obj) {
  // TES-021: $identity is bound by the server; a client value would only be ignored, so refuse it.
  if (Object.hasOwn(params, 'identity')) throw new SepareError(400, 'param_reserved', '$identity is set by the server to the id of the caller and cannot be passed as a parameter',
    { hint: 'Remove "identity" from params (or rename your parameter). $identity is your user or token id, null without a token.' })
  for (const [k, v] of Object.entries(params)) {
    const n = JSON.stringify(v)?.length ?? 0
    if (n > 65_536) throw new SepareError(400, 'param_too_large', `Parameter $${k} is ${n} bytes; the limit is 64 KB`, { hint: 'Pass ids or slugs instead of whole documents; split very long lists into several queries.' })
  }
}

/**
 * TES-470: the hint names the setting behind the limit that was hit. The depth limits are fixed (64 levels of
 * nesting, 1,024 operators in a chain); no setting raises them, so the hint says how to write the query instead.
 */
const QUERY_LIMIT_HINTS: Record<string, string> = {
  query_too_expensive: 'SEPARE_QUERY_BUDGET sets the limit (evaluation steps per query), SEPARE_QUERY_MAX_RESULT_MB the result size',
  query_too_deep: 'The nesting limits are fixed (64 levels, 1,024 operators in one chain): split the query, or pass long lists as a parameter (_id in $ids) instead of chaining || terms',
}

/** Query errors: 400 query_parse_error with an example; budget and size overruns (WS-S codes) as 422. */
export function queryError(e: unknown, query: string): unknown {
  if (e instanceof QueryError && e.code) return new SepareError(422, e.code, e.message, { details: { query }, hint: QUERY_LIMIT_HINTS[e.code] ?? QUERY_LIMIT_HINTS.query_too_expensive })
  if (!(e instanceof QueryError)) return e
  // TES-747: the same code (a query that cannot run), with a hint for the case and details.reason.
  const r = e.reason
  const hint = r?.kind === 'missing_param'
    ? `The query uses $${r.name}: pass it in params ({ "${r.name}": … }; the GET query route: &$${r.name}=<JSON value>, e.g. &$${r.name}="hello")`
    : r?.kind === 'unknown_function'
      ? `GROQ-lite has no function ${r.name}(): the functions are listed at https://separe.dev/docs/reference/groq-lite#functions (MCP: read_docs { path: "reference/groq-lite.md" })`
      : 'GROQ-lite example: *[_type == "post" && slug.current == $slug][0]{title, author->{name}}'
  return new SepareError(400, 'query_parse_error', e.message, { details: { query, pos: e.pos, ...(r ? { reason: r.kind, name: r.name } : {}) }, hint })
}

/**
 * The locale and routing settings a query result depends on, as a short hash. Memoized per settings object: a settings
 * change replaces the project's object (the admin store's cache), so every read of a cached query hashed the same
 * settings again (about half of the time of a cache hit).
 */
const stamps = new WeakMap<object, string>()
function settingsStamp(s: Project['settings']): string {
  let stamp = stamps.get(s)
  if (stamp === undefined) stamps.set(s, (stamp = createHash('sha1').update(JSON.stringify([s.i18n ?? null, s.sites ?? null])).digest('base64url')))
  return stamp
}

const NO_IDS: ReadonlySet<string> = new Set()
/** TES-556: a short signature of a set of hidden ids (memoized per set object). */
const hiddenSigs = new WeakMap<ReadonlySet<string>, string>()
export function hiddenSig(ids: ReadonlySet<string>): string {
  let s = hiddenSigs.get(ids)
  if (s === undefined) hiddenSigs.set(ids, (s = createHash('sha1').update([...ids].sort().join('\n')).digest('base64url')))
  return s
}

// TES-195: stable ids for view objects (a view lives for one generation, so its id never comes back).
const viewIds = new WeakMap<DatasetView, number>()
const scopedCounts = new WeakMap<DatasetView, Record<string, number>>()
let nextViewId = 0
function viewId(v: DatasetView): number {
  let id = viewIds.get(v)
  if (id === undefined) viewIds.set(v, (id = ++nextViewId))
  return id
}

// TES-757: the counts per type of a scoped reader's view follow it over a write: what left the view and what came.
onViewCarry((from, to, delta) => {
  const c = scopedCounts.get(from)
  if (!c) return
  scopedCounts.delete(from)
  const next = { ...c }
  for (const d of delta.removed) next[d._type] = (next[d._type] ?? 0) - 1
  for (const d of delta.added) next[d._type] = (next[d._type] ?? 0) + 1
  for (const [t, n] of Object.entries(next)) {
    if (n < 0) throw new IncrementalMiss(t) // a change the counts cannot follow: built again
    if (!n) delete next[t]
  }
  scopedCounts.set(to, byName(next))
})

/** Counts with their types in name order (the same object however they were reached). */
function byName(c: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of Object.keys(c).sort()) out[t] = c[t]
  return out
}

/**
 * TES-757: values derived from a reader's view (ContentViews.memo, plugins' ctx.content.memo), kept with the view. Over
 * a write an entry moves to the next view with the ids that changed in it, and the next read updates it from them.
 */
interface Memo { value: unknown; changed?: Set<string> }
/** publicViewFor: the public view of a caller's view. */
const publicOf = new WeakMap<DatasetView, { schema: SchemaIndex; view: DatasetView }>()
const memos = new WeakMap<DatasetView, Map<string, Memo>>()
/** Past this many changed ids an entry is computed again from scratch. */
const MEMO_CHANGES = 2_000
/** Entries per view (least recently used first out). */
const MEMO_ENTRIES = 64
/** TES-1012: what a read limit leaves out: every document, and the ones of the types it names. */
interface Limited { gen: number; schema: SchemaIndex; ids: ReadonlySet<string>; named: ReadonlySet<string>; sorted?: readonly string[] }
/** TES-1012: read limits whose left-out ids are kept (one per dataset and limit). */
const LIMITED_ENTRIES = 200
onViewCarry((from, to, delta) => {
  const m = memos.get(from)
  if (!m) return
  memos.delete(from)
  const ids = new Set<string>()
  for (const d of delta.removed) ids.add(d._id)
  for (const d of delta.added) ids.add(d._id)
  const next = new Map<string, Memo>()
  for (const [k, e] of m) {
    const changed = new Set(e.changed)
    for (const id of ids) changed.add(id)
    if (changed.size <= MEMO_CHANGES) next.set(k, { value: e.value, changed: changed.size ? changed : undefined })
  }
  if (next.size) memos.set(to, next)
})

/**
 * TES-735: the reverse reference index after a change (in place: the old generation's cache is discarded, and
 * referrers() hands out copies): each changed document's references out of it and back in.
 */
function advanceReferrers(idx: Map<string, Set<string>>, changed: ReadonlyMap<string, { before: Doc | undefined; after: Doc | undefined }>): Map<string, Set<string>> {
  for (const [id, { before, after }] of changed) {
    const was = new Set(before ? collectRefs(before).map((r) => r.id) : [])
    const now = new Set(after ? collectRefs(after).map((r) => r.id) : [])
    for (const t of was) if (!now.has(t)) { const s = idx.get(t); s?.delete(id); if (s && !s.size) idx.delete(t) }
    for (const t of now) if (!was.has(t)) { let s = idx.get(t); if (!s) idx.set(t, (s = new Set())); s.add(id) }
  }
  return idx
}

/** TES-586 / TES-735: a document whose change can change which private files only notes use. */
function touchesNoteFiles(d: Doc | undefined): boolean {
  if (!d) return false
  if (isNoteType(d._type) || isPrivateAsset(d) || d._id.startsWith('private-')) return true
  return collectRefs(d).some((r) => r.id.startsWith('private-'))
}

/** Every {_ref} in a document (strong/weak), in document order; a target named twice is listed twice. */
export function collectRefs(v: unknown, out: { id: string; weak: boolean }[] = []): { id: string; weak: boolean }[] {
  eachRef(v, (r) => { out.push({ id: r._ref, weak: r._weak === true }) })
  return out
}

/** TES-551 (M3): a view that reports fully private types it hands out to the active read tracker. */
function trackedView(v: DatasetView, ds: Dataset): DatasetView {
  if (!readTracker()) return v
  return {
    all: () => { const all = v.all(); noteDocs(all, ds); return all },
    byType: (type) => { const docs = v.byType(type); noteDocs(docs, ds); return docs },
    byId: (id) => { const d = v.byId(id); noteDoc(d, ds); return d },
  }
}

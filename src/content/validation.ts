// Content service, validation: the validator's context over a dataset state (references, unique values, taxonomy terms,
// translations), the maintained unique-value index, validation of documents as a caller sees them, and what a schema
// change would do to stored documents.
import { redactIssues } from './private-fields.ts' // TES-858
import { syncedRefs } from '../schema/fields/types/synced-block.ts' // TES-482 (N4)
import { isTemplate } from './templates.ts' // TES-482 (N1)
import { type DatasetView, type Doc } from '../query/index.ts'
import type { Dataset, PreparedWrite, Project } from '../store/types.ts'
import { SchemaIndex, ASSET_TYPES } from '../schema/builtins.ts'
import { altTextPolicy } from '../media/settings.ts' // QQ
import { validateDocument, type ValidationContext } from '../schema/validate.ts'
import type { TypeDef, ValidationResult } from '../schema/types.ts'
import { normalizeDocument, type NormalizeCtx } from './normalize.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { canReadPrivate, isPrivateLibraryFile } from './visibility.ts' // WS-I; TES-982
import { can, PRIVATE_MEDIA, scopeReads, type Access } from '../auth/permissions.ts' // TES-482 (N3); TES-982
import { sameUniquenessScope } from '../schema/i18n.ts' // WS-C
import { siteIds, siteLocales } from './i18n.ts'
import { ContentViews, collectRefs } from './views.ts'
import { SavedViewStore, datasetScope } from '../views/store.ts' // TES-522: linked views name a saved view
import { baseOf, draftOf, isDraftId, type Ctx, type WriteHooks } from './types.ts'

/** TES-541: a validation pass runs in chunks of about this many milliseconds, with the event loop running between them. */
const PASS_CHUNK_MS = 30
/** TES-541: a project of at most this many documents is validated in the call (complete when it returns). */
const PASS_INLINE_DOCS = 500
/** TES-541: instance setting, the projects whose validation pass has not finished (redone at server start). */
const PENDING_KEY = 'content.validation.pending'

interface ValidationPass {
  promise: Promise<void>; again: boolean; inline: boolean; done: number; total: number; started: number; longestChunkMs: number; restarts: number
  /** By dataset id: the progress of each dataset the pass has not finished yet. */
  datasets: Map<string, { done: number; total: number }>
}

/** TES-514: validator warnings that mean stored data the schema does not describe (the store's issues query matches them too). */
const STRAY_WARNING_CODES: ReadonlySet<string> = new Set(['unknown_field', 'unknown_locale', 'duplicate_key'])

/**
 * Are two documents of a type in one uniqueness scope: both templates or both pages (TES-482 N1: a template never blocks
 * a page's value), and of one language and a shared site where the type has them (WS-C)? The one test behind the unique
 * rule (isUnique) and the upsert match (TES-669).
 */
export function sameUniqueScope(def: TypeDef | undefined, a: Obj, b: Obj, defaultLocale: string): boolean {
  return isTemplate(a) === isTemplate(b) && sameUniquenessScope(def, a, b, defaultLocale)
}

/** What the validator reads of a referenced document (ValidationContext.lookup). */
const targetOf = (d: Doc): NonNullable<ReturnType<ValidationContext['lookup']>> => ({
  _type: d._type, mimeType: d.mimeType as string | undefined, size: typeof d.size === 'number' ? d.size : undefined, ...(isPrivateLibraryFile(d) ? { privateFile: true } : {}),
  ...(d._type === 'separe.imageAsset' ? { altText: d.altText as string | undefined, altTextI18n: d.altTextI18n as Record<string, string> | undefined } : {}), // OO: alt inheritance
  ...(d._type === 'separe.fileAsset' && typeof (d.metadata as { duration?: unknown } | undefined)?.duration === 'number' ? { duration: (d.metadata as { duration: number }).duration } : {}), // audio-field: maxDuration
})

export class ContentValidation extends ContentViews {
  /** WS-A plugins (set by the plugin runtime). */
  hooks?: WriteHooks
  /** WS-L: project membership for `user` fields (set by the app; unset = not checked). */
  members?: (projectId: string, userId: string) => { role: string } | undefined
  /** TES-482 (N3): a person's access to a project, for person mentions (set by the app; null: no access, or no such active user). */
  personAccess?: (projectId: string, userId: string) => Access | null

  // ------------------------------------------------------------------ validation
  normalizeCtx(project: Project): NormalizeCtx {
    return { schema: this.schemas.get(project.id), locales: project.settings.i18n.languages.map((l) => l.id), defaultLocale: project.settings.i18n.defaultLanguage }
  }

  /**
   * WS-X: value → documents per (type, path) of the store's state, for uniqueness checks. Every single-document write
   * used to scan its whole type (27,500 posts at 50k: about 5 ms per write). Built on first use for a store generation
   * and carried to the next generation by advanceUnique() after each commit; a generation it did not see (imports,
   * restores, file edits) drops it. Only primitive values are indexed (objects never equal another document's value).
   */
  #unique = new Map<string, { gen: number; byKey: Map<string, { segs: string[]; type: string; values: Map<unknown, Set<Doc>> }> }>()
  uniqueCandidates(ds: Dataset, rawView: DatasetView, type: string, path: string, value: unknown): Iterable<Doc> | null {
    if (value !== null && typeof value === 'object') return null
    const gen = this.store.generation(ds)
    let entry = this.#unique.get(ds.id)
    if (!entry || entry.gen !== gen) this.#unique.set(ds.id, (entry = { gen, byKey: new Map() }))
    const key = `${type}\0${path}`
    let ix = entry.byKey.get(key)
    if (!ix) {
      ix = { segs: path.split('.'), type, values: new Map() }
      for (const d of rawView.byType(type)) uniqueAdd(ix, d)
      entry.byKey.set(key, ix)
    }
    return ix.values.get(value) ?? []
  }
  /**
   * TES-669: the stored documents (drafts and published versions) of `type` whose `path` holds the primitive `value` and
   * that the unique rule would call a duplicate of `self` (sameUniqueScope: its language, its sites, template or page).
   * Upsert matches with it, so "the same document" there is what uniqueness means here.
   */
  uniqueMatches(project: Project, ds: Dataset, type: string, path: string, value: string | number, self: Obj): Doc[] {
    const def = this.schemas.get(project.id).get(type)
    const segs = path.split('.')
    const out: Doc[] = []
    for (const d of this.uniqueCandidates(ds, this.view(ds, 'raw'), type, path, value) ?? []) {
      if (d._type !== type) continue
      let cur: unknown = d
      for (const s of segs) cur = isObj(cur) ? cur[s] : undefined
      if (cur === value && sameUniqueScope(def, self, d, project.settings.i18n.defaultLanguage)) out.push(d)
    }
    return out
  }
  advanceUnique(ds: Dataset, w: PreparedWrite, genBefore: number) {
    const entry = this.#unique.get(ds.id)
    if (!entry) return
    if (entry.gen !== genBefore || !w.previous) { this.#unique.delete(ds.id); return }
    const now = this.store.load(ds)
    for (const ix of entry.byKey.values()) {
      for (const [id, prev] of w.previous) {
        if (prev && prev._type === ix.type) uniqueRemove(ix, prev)
        const cur = now.get(id)
        if (cur && cur._type === ix.type) uniqueAdd(ix, cur)
      }
    }
    entry.gen = this.store.generation(ds)
  }

  /**
   * @param ofType TES-193: the documents of one type in the same state as `all` (any order). Uniqueness checks and
   * taxonomy terms then visit one type instead of the whole dataset.
   */
  validationContext(project: Project, schema: SchemaIndex, state: (id: string) => Doc | undefined, all: () => Iterable<Doc>, forPublish: boolean,
    ofType: (type: string) => Iterable<Doc> = function* (t) { for (const d of all()) if (d._type === t) yield d },
    /** WS-X: documents of `type` whose `path` equals a primitive `value` in the validated state (a superset is fine), or null to scan. */
    candidates?: (type: string, path: string, value: unknown) => Iterable<Doc> | null,
    /** TES-522: the dataset whose saved views linked views name (unset: not checked, e.g. for a caller with a read scope). */
    ds?: Dataset): ValidationContext {
    // WS-H: terms per taxonomy in the validated perspective (published, or drafts overlaid), memoized per context.
    const termsByTax = new Map<string, Obj[]>()
    const uniqueIdx = new Map<string, Map<unknown, Doc[]> | 0>()
    const terms = (tax: string): Obj[] => {
      let list = termsByTax.get(tax)
      if (list) return list
      const byBase = new Map<string, Obj>()
      for (const d of ofType(tax)) {
        if (d._type !== tax) continue
        const draft = isDraftId(d._id)
        if (draft && forPublish) continue
        const base = baseOf(d._id)
        if (draft || !byBase.has(base)) byBase.set(base, { ...d, _id: base })
      }
      termsByTax.set(tax, (list = [...byBase.values()]))
      return list
    }
    // WS-C: lazily built translation index (root base id → current versions of its translations).
    let groups: Map<string, Obj[]> | undefined
    const translationsOf = (root: string) => {
      if (!groups) {
        groups = new Map()
        const seen = new Set<string>()
        for (const d of all()) {
          const base = baseOf(d._id)
          const cur = isDraftId(d._id) ? d : state(draftOf(base)) ?? d // draft overlay
          if (seen.has(base) || typeof cur._translationOf !== 'string') continue
          seen.add(base)
          let l = groups.get(cur._translationOf)
          if (!l) groups.set(cur._translationOf, (l = []))
          l.push({ ...cur, _id: base })
        }
      }
      return groups.get(root) ?? []
    }
    const defaultLocale = project.settings.i18n.defaultLanguage
    return {
      terms,
      locales: project.settings.i18n.languages.map((l) => l.id),
      defaultLocale,
      forPublish,
      runPluginRule: this.hooks?.pluginRules?.(project), // WS-A
      member: this.members ? (id: string) => this.members!(project.id, id) : undefined, // WS-L
      altText: altTextPolicy(project.settings.media), // QQ (resolved with OO's resolver through lookup)
      fallbacks: project.settings.i18n.fallbacks,
      sites: siteIds(project.settings),
      siteLocales: siteLocales(project.settings),
      docByBase: (base) => state(draftOf(base)) ?? state(base),
      translationsOf,
      // TES-482: `block` of a mention or an internal link names a block of the target (its draft counts too: the link may be written before the target is published).
      // TES-482 (N3): a person mention names someone who may read the document (warnings user_missing, mention_no_access).
      ...(ds && this.personAccess ? { mentionable: (userId: string, doc: Obj) => {
        const access = this.personAccess!(project.id, userId)
        if (!access) return 'missing' as const
        return can(access, 'content:read', ds.name) && this.canRead({ project, ds, access }, doc as Doc) ? 'ok' as const : 'no_access' as const
      } } : {}),
      ...(ds ? { savedView: (id: string) => {
        const v = new SavedViewStore(this.admin.db).get('documents', datasetScope(ds.id), id)
        return v ? { type: v.type ?? '', personal: !!v.owner } : undefined
      } } : {}),
      // TES-482 (N4): the synced blocks of a document's current version (the cycle check of synced blocks).
      // Review: the draft and the published version, so a cycle a publish would close is found too.
      syncedRefs: (id) => { const d = state(draftOf(id)), p = state(id); return d || p ? [...new Set([...(d ? syncedRefs(d) : []), ...(p ? syncedRefs(p) : [])])] : undefined },
      blockExists: (id, key) => {
        const d = state(draftOf(id)) ?? state(id)
        return d ? hasBlockKey(d, key) : undefined
      },
      lookup: (id) => {
        const d = state(id) ?? (forPublish ? undefined : state(draftOf(id)))
        return d ? targetOf(d) : undefined
      },
      isUnique: (type, path, value, selfBase, self) => {
        if (this.routes?.uniqueExempt(project, type, path)) return true // WS-K: routed types are unique by resolved URL instead
        if (value !== value) return true // NaN equals nothing
        // TES-193: one pass per (type, path) builds value → documents; each check then looks at its own bucket only
        // (validating N documents of a type was O(N²) over the whole dataset).
        const key = `${type}\0${path}`
        let idx = uniqueIdx.get(key)
        const def = schema.get(type)
        const segs = path.split('.')
        // TES-482 (N1): templates are unique among templates, pages among pages (a template never blocks a page's slug).
        const clash = (d: Doc) => baseOf(d._id) !== selfBase && (self ? sameUniqueScope(def, self, d, defaultLocale) : !isTemplate(d)) // WS-C: per language / per site
        // WS-X: the maintained value index of the store (O(bucket) instead of a scan of the type on every write).
        const cand = candidates?.(type, path, value)
        if (cand) {
          for (const d of cand) {
            if (d._type !== type) continue
            let cur: unknown = d
            for (const s of segs) cur = isObj(cur) ? cur[s] : undefined
            if (cur === value && clash(d)) return false
          }
          return true
        }
        if (idx === undefined) {
          // First check of this field in this context (a single-document write): one scan, no index.
          uniqueIdx.set(key, 0)
          for (const d of ofType(type)) {
            if (d._type !== type) continue
            let cur: unknown = d
            for (const s of segs) cur = isObj(cur) ? cur[s] : undefined
            if (cur === value && clash(d)) return false
          }
          return true
        }
        if (idx === 0) {
          idx = new Map()
          for (const d of ofType(type)) {
            if (d._type !== type) continue
            let cur: unknown = d
            for (const s of segs) cur = isObj(cur) ? cur[s] : undefined
            let l = idx.get(cur)
            if (!l) idx.set(cur, (l = []))
            l.push(d)
          }
          uniqueIdx.set(key, idx)
        }
        for (const d of idx.get(value) ?? []) if (clash(d)) return false
        return true
      },
    }
  }

  /**
   * TES-982: the private library files a document uses that the caller may not see (a token without the grant), or null
   * when there are none. `held`: the published version uses them already, so the caller's change does not put them there;
   * the others count as missing for this caller, whether they exist or not.
   */
  unseenFiles(ctx: Ctx, d: Doc): { held: Set<string>; missing: Set<string> } | null {
    if (scopeReads(ctx.access, PRIVATE_MEDIA, true) || !this.mediaFiles(ctx.ds).closed.size) return null
    const raw = this.store.load(ctx.ds)
    const used = collectRefs(d).map((r) => r.id).filter((id) => { const f = raw.get(id); return !!f && isPrivateLibraryFile(f) })
    if (!used.length) return null
    const live = typeof d._id === 'string' ? raw.get(baseOf(d._id)) : undefined
    const before = new Set(live && this.canRead(ctx, live) ? collectRefs(live).map((r) => r.id) : [])
    return { held: new Set(used.filter((id) => before.has(id))), missing: new Set(used.filter((id) => !before.has(id))) }
  }

  validateDocs(ctx: Ctx, docs: Obj[], opts: { forPublish?: boolean; schema?: SchemaIndex } = {}): (ValidationResult & { id: string })[] {
    const schema = opts.schema ?? this.schemas.get(ctx.project.id)
    const raw = this.store.load(ctx.ds)
    // WS-S (TES-238, audit R-02): for principals with a read scope (or without private reads), reference, uniqueness,
    // term and translation lookups only see what they may read, and documents of types they cannot read are not
    // validated: otherwise a crafted document could confirm values or ids in hidden documents.
    const scoped = !canReadPrivate(ctx.access, ctx.ds.name) || !this.readsEverything(ctx)
    const vis = (d: Doc | undefined): d is Doc => !!d && (!scoped || this.canRead(ctx, d, isDraftId(d._id) ? 'raw' : 'published'))
    const rawView = this.view(ctx.ds, 'raw')
    const vctx = scoped
      ? this.validationContext(ctx.project, schema, (id) => { const d = raw.get(id); return vis(d) ? d : undefined }, function* () { for (const d of raw.values()) if (vis(d)) yield d }, !!opts.forPublish, (t) => rawView.byType(t).filter(vis))
      : this.validationContext(ctx.project, schema, (id) => raw.get(id), () => raw.values(), !!opts.forPublish, (t) => rawView.byType(t), undefined, ctx.ds)
    return docs.map((d) => {
      const files = this.unseenFiles(ctx, d as Doc)
      if (scoped && typeof d._type === 'string' && schema.get(d._type) && !ASSET_TYPES.has(d._type) && !this.canRead(ctx, d as Doc)) {
        return { id: String(d._id ?? ''), valid: false, warnings: [], errors: [{ path: '_type', keyedPath: '_type', code: 'type_not_readable', level: 'error' as const,
          message: `Documents of type "${d._type}" are outside your read scope and are not validated`, hint: 'Validate only types your role or token can read (get_schema lists them)' }] }
      }
      const copy = clone(d)
      normalizeDocument(copy, this.normalizeCtx(ctx.project))
      const r = validateDocument(copy, schema, files?.held.size ? { ...vctx, lookup: (id) => (files.held.has(id) ? targetOf(raw.get(id)!) : vctx.lookup(id)) } : vctx)
      // WS-K: URL conflicts / broken parent chains of routed types (drafts are checked by lookup; publish gets a 409).
      const extra = this.routes && typeof copy._type === 'string' ? this.routes.issues(ctx, copy as Doc) : []
      // TES-858: an issue on a private field carries no `received` value for readers without content:private-fields.
      const type = typeof copy._type === 'string' ? copy._type : undefined
      const errors = redactIssues(ctx.access, ctx.ds.name, schema, type, extra.length ? [...r.errors, ...extra] : r.errors)
      const warnings = redactIssues(ctx.access, ctx.ds.name, schema, type, r.warnings)
      return { id: String(d._id ?? ''), ...r, ...(extra.length ? { valid: false } : {}), errors, warnings }
    })
  }

  impact(projectId: string, next: SchemaIndex, types: Set<string>) {
    const project = this.admin.project(projectId)
    const out: Record<string, { documents: number; wouldFail: number; sample: string[] }> = {}
    if (!project) return out
    for (const ds of this.admin.datasets(projectId)) {
      const raw = this.store.load(ds)
      const vctx = this.validationContext(project, next, (id) => raw.get(id), () => raw.values(), false, (t) => this.view(ds, 'raw').byType(t))
      // TES-945: a draft and its published version are one document; it fails when either does.
      const seen = new Set<string>(), failed = new Set<string>()
      for (const d of raw.values()) {
        if (!types.has(d._type) || ASSET_TYPES.has(d._type)) continue
        const r = (out[d._type] ??= { documents: 0, wouldFail: 0, sample: [] })
        const base = baseOf(d._id)
        if (!seen.has(base)) { seen.add(base); r.documents++ }
        if (!failed.has(base) && !validateDocument(d, next, vctx).valid) {
          failed.add(base)
          r.wouldFail++
          if (r.sample.length < 5) r.sample.push(ds.name === project.settings.defaultDataset ? d._id : `${ds.name}:${d._id}`)
        }
      }
    }
    return out
  }

  /**
   * TES-514: what the data integrity check (src/content/integrity.ts) reads a dataset through as this caller: the raw
   * view (every stored version the caller may read; 401 or 403 without content:read), a validator context whose
   * lookups see the same documents, and `filtered`: the caller does not see every document, so a reference to a hidden
   * one cannot be told from a missing one (reference checks are skipped for it).
   */
  integrityEnv(ctx: Ctx, schema: SchemaIndex = this.schemas.get(ctx.project.id)): { schema: SchemaIndex; view: DatasetView; vctx: ValidationContext; filtered: boolean } {
    const view = this.viewFor(ctx, 'raw')
    const filtered = !this.readsEverything(ctx)
    return { schema, view, filtered, vctx: this.validationContext(ctx.project, schema, (id) => view.byId(id), () => view.all(), false, (t) => view.byType(t)) }
  }

  /** TES-514: the same for a whole dataset as the system (the schema save review, Health and `separe doctor`). */
  integrityEnvOf(project: Project, ds: Dataset, schema: SchemaIndex = this.schemas.get(project.id)): { schema: SchemaIndex; view: DatasetView; vctx: ValidationContext; filtered: boolean } {
    const view = this.view(ds, 'raw')
    return { schema, view, filtered: false, vctx: this.validationContext(project, schema, (id) => view.byId(id), () => view.all(), false, (t) => view.byType(t), undefined, ds) }
  }

  /**
   * 0.17: how many stored documents (all datasets, drafts included) still hold a value at each removed field path
   * ("post.subtitle", "post.seo.title"; paths into array members are skipped). Only paths with data are returned.
   */
  removedFieldData(projectId: string, paths: string[]): Record<string, number> {
    const out: Record<string, number> = {}
    const plain = paths.filter((p) => !p.includes('['))
    if (!plain.length) return out
    for (const ds of this.admin.datasets(projectId)) {
      const seen = new Set<string>() // TES-945: a draft and its published version are one document
      for (const d of this.store.load(ds).values()) {
        for (const p of plain) {
          const [type, ...keys] = p.split('.')
          if (d._type !== type) continue
          let v: unknown = d
          for (const k of keys) v = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined
          const key = `${p} ${baseOf(d._id)}`
          if (v !== undefined && v !== null && !seen.has(key)) { seen.add(key); out[p] = (out[p] ?? 0) + 1 }
        }
      }
    }
    return out
  }

  /** The last finished pass in this process (the bench reads it). */
  lastPass?: { projectId: string; documents: number; ms: number; longestChunkMs: number; restarts: number }
  #passes = new Map<string, ValidationPass>()

  /**
   * Background re-validation after schema changes and bulk writes (imports, restores, promotions); the results feed the
   * issues report. TES-541: the pass validates in chunks of about PASS_CHUNK_MS, each stored in one batch (one round trip
   * on Postgres), with the event loop running between them. Before, one call validated and stored every document of the
   * project at once: 16 s without an answer to any request after a 50,000-document import on Postgres.
   *  - A project of at most PASS_INLINE_DOCS documents is validated in the call, so it is complete when it returns.
   *  - Every chunk validates the documents as they are stored when it runs and stores the results in the same turn, so
   *    a write between two chunks is never overwritten with an older result.
   *  - A call while the project's pass runs (a second import, another schema change) starts the pass over at its next
   *    chunk, with the documents and the schema of that moment; the promise of the running pass is returned.
   *  - A pass that goes on in the background is recorded (`resumeValidation()` at server start redoes it after a crash).
   * Resolves when the project's results are complete; never rejects (a failure is logged and the pass redone at start).
   */
  revalidateProject(projectId: string): Promise<void> {
    const running = this.#passes.get(projectId)
    if (running) { running.again = true; return running.promise }
    const pass: ValidationPass = { promise: Promise.resolve(), again: false, inline: true, done: 0, total: 0, started: performance.now(), longestChunkMs: 0, restarts: 0, datasets: new Map() }
    const steps = this.#passSteps(projectId, pass)
    const end = (ok: boolean) => {
      this.#passes.delete(projectId)
      this.lastPass = { projectId, documents: pass.total, ms: Math.round(performance.now() - pass.started), longestChunkMs: Math.round(pass.longestChunkMs), restarts: pass.restarts }
      if (ok) this.#pending(projectId, false)
    }
    const fail = (e: unknown) => { console.warn(`[separe] revalidation of project ${projectId} failed: ${(e as Error)?.message ?? e}`); end(false) }
    try {
      if (steps.next().done) { end(true); return pass.promise }
    } catch (e) { fail(e); return pass.promise }
    pass.inline = false
    this.#passes.set(projectId, pass)
    this.#pending(projectId, true)
    pass.promise = (async () => {
      try {
        for (;;) {
          await new Promise<void>((r) => setImmediate(r))
          if (steps.next().done) break
        }
        end(true)
      } catch (e) { fail(e) }
    })()
    return pass.promise
  }

  /**
   * TES-541: the progress of the running validation pass of a project, or of one of its datasets (undefined: none
   * runs, or it has finished that dataset). The issues report says the dataset is not complete yet.
   */
  validationProgress(projectId: string, datasetId?: string): { done: number; total: number } | undefined {
    const p = this.#passes.get(projectId)
    if (!p) return undefined
    const d = datasetId === undefined ? p : p.datasets.get(datasetId)
    return d ? { done: Math.min(d.done, d.total), total: d.total } : undefined
  }

  /** Resolves when no validation pass runs (one project, or all): tests, the bench and the CLI. */
  async validationIdle(projectId?: string): Promise<void> {
    for (;;) {
      const list = projectId ? [this.#passes.get(projectId)].filter((p) => !!p) : [...this.#passes.values()]
      if (!list.length) return
      await Promise.all(list.map((p) => p.promise))
    }
  }

  /** TES-541, at server start: redo the passes a previous process left unfinished (it stopped or crashed meanwhile). */
  resumeValidation(): string[] {
    const ids = this.#pendingIds().filter((id) => this.admin.project(id))
    for (const id of ids) void this.revalidateProject(id)
    const gone = this.#pendingIds().filter((id) => !ids.includes(id))
    for (const id of gone) this.#pending(id, false)
    return ids
  }

  /**
   * One chunk per step. A project of at most PASS_INLINE_DOCS documents is validated in one step, in the call; a larger
   * one yields after the plan and then validates chunks that aim at PASS_CHUNK_MS (the size at most doubles or quarters
   * from one chunk to the next). A call of revalidateProject meanwhile, or a new schema, starts over.
   */
  *#passSteps(projectId: string, pass: ValidationPass): Generator<void, void, void> {
    let size = 100
    restart: for (;;) {
      pass.again = false
      const project = this.admin.project(projectId)
      if (!project) return
      const schema = this.schemas.get(projectId)
      const plan = this.admin.datasets(projectId).map((ds) => ({ ds, ids: [...this.store.load(ds).values()].filter((d) => !ASSET_TYPES.has(d._type)).map((d) => d._id) }))
      pass.total = plan.reduce((n, p) => n + p.ids.length, 0)
      pass.done = 0
      pass.datasets = new Map(plan.map((p) => [p.ds.id, { done: 0, total: p.ids.length }]))
      if (pass.inline && pass.total > PASS_INLINE_DOCS) yield // the rest runs in the background
      for (const { ds, ids } of plan) {
        const progress = pass.datasets.get(ds.id)!
        let gen = -1
        let vctx: ValidationContext | undefined
        for (let i = 0; i < ids.length;) {
          if (!pass.inline && (pass.done > 0 || i > 0)) yield
          if (pass.again || this.schemas.get(projectId) !== schema) { pass.restarts++; continue restart }
          if (this.admin.dataset(projectId, ds.name)?.id !== ds.id) break // deleted meanwhile
          const t0 = performance.now()
          const raw = this.store.load(ds)
          const g = this.store.generation(ds)
          if (g !== gen || !vctx) {
            // A write since the last chunk: lookups (references, unique values, terms) see the dataset as it is now.
            const rawView = this.view(ds, 'raw')
            vctx = this.validationContext(project, schema, (id) => raw.get(id), () => raw.values(), false, (t) => rawView.byType(t),
              (type, path, value) => this.uniqueCandidates(ds, rawView, type, path, value), ds)
            gen = g
          }
          const part = ids.slice(i, i + size)
          i += part.length
          const rows: { id: string; schemaVersion: number; result: ValidationResult }[] = []
          for (const id of part) {
            const d = raw.get(id)
            if (d && !ASSET_TYPES.has(d._type)) rows.push({ id, schemaVersion: schema.version, result: validateDocument(d, schema, vctx) })
          }
          if (rows.length) this.store.setValidation(ds, rows)
          pass.done += part.length
          progress.done += part.length
          const ms = performance.now() - t0
          pass.longestChunkMs = Math.max(pass.longestChunkMs, ms)
          size = Math.max(20, Math.min(5000, Math.round(part.length * Math.max(0.25, Math.min(2, PASS_CHUNK_MS / Math.max(ms, 1))))))
        }
        pass.datasets.delete(ds.id) // complete (or deleted meanwhile)
      }
      if (pass.again || this.schemas.get(projectId) !== schema) { pass.restarts++; continue }
      return
    }
  }

  /** The projects whose pass went on in the background and has not finished (instance settings). */
  #pendingIds(): string[] {
    try { const v = this.admin.settings.get<unknown>(PENDING_KEY); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
  }
  #pending(projectId: string, on: boolean) {
    try {
      const ids = this.#pendingIds()
      if (on === ids.includes(projectId)) return
      const next = on ? [...ids, projectId] : ids.filter((x) => x !== projectId)
      this.admin.settings.set(PENDING_KEY, next.length ? next : null)
    } catch { /* a read-only database: a restart then does not redo the pass */ }
  }

  issues(ctx: Ctx) {
    const stored = this.store.issues(ctx.ds)
    // TES-450: judged per document. By type alone, a private document of a type with per-document visibility was
    // listed (id and what is wrong with it) to tokens without the private grant.
    const raw = this.store.load(ctx.ds)
    const all = !this.readsEverything(ctx) ? stored.filter((d) => { const doc = raw.get(d.id); return !!doc && this.canRead(ctx, doc) }) : stored
    // TES-514: documents whose only problems are warnings about stray data (a field the schema does not have, say) are
    // listed apart, with that count, so the desk list can mark them; `documents` stays the invalid ones.
    const integrity = all.flatMap((d) => {
      const n = (Array.isArray(d.issues) ? d.issues : []).filter((i) => i?.level === 'warning' && STRAY_WARNING_CODES.has(i.code)).length
      return n ? [{ id: d.id, type: d.type, count: n }] : []
    })
    // TES-541: while a validation pass runs over this dataset, documents it has not reached yet keep their previous
    // result. The counts only to a caller who reads the whole dataset (they count documents it may not see), as
    // search's `indexing`; anybody else learns only that the report is not complete.
    const progress = this.validationProgress(ctx.project.id, ctx.ds.id)
    const validating = progress && (canReadPrivate(ctx.access, ctx.ds.name) && this.readsEverything(ctx) ? progress : true)
    return { schemaVersion: this.schemas.get(ctx.project.id).version, documents: all.filter((d) => d.errors > 0), integrity, ...(validating ? { validating } : {}) }
  }
}

/** TES-482: does the document hold an array item with this `_key` (a block of its rich text; localized fields included)? */
export function hasBlockKey(doc: Obj, key: string): boolean {
  const inList = (v: unknown): boolean => Array.isArray(v) && v.some((x) => isObj(x) && x._key === key)
  for (const [k, v] of Object.entries(doc)) {
    if (k.startsWith('_')) continue
    if (inList(v)) return true
    if (isObj(v) && !('_type' in v) && Object.values(v).some(inList)) return true // a localized rich text field
  }
  return false
}

type UniqueIndex = { segs: string[]; type: string; values: Map<unknown, Set<Doc>> }
const uniqueValue = (ix: UniqueIndex, d: Doc): unknown => { let cur: unknown = d; for (const s of ix.segs) cur = isObj(cur) ? cur[s] : undefined; return cur }
/** WS-X: index one document (primitive values only; undefined and NaN are never unique-checked). */
function uniqueAdd(ix: UniqueIndex, d: Doc) {
  const v = uniqueValue(ix, d)
  if (v === undefined || (v !== null && typeof v === 'object') || v !== v) return
  let set = ix.values.get(v)
  if (!set) ix.values.set(v, (set = new Set()))
  set.add(d)
}
function uniqueRemove(ix: UniqueIndex, d: Doc) {
  const v = uniqueValue(ix, d)
  const set = ix.values.get(v)
  if (set) { set.delete(d); if (!set.size) ix.values.delete(v) }
}

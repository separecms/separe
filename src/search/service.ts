// TES-432: built-in full-text search (docs/guides/search.md). One service over the two engines:
//
//   index   every committed write (drafts and published, also quiet imports and restores) updates the rows of the
//           documents it touched inside the commit transaction, from what the index holds for them (the stored rows,
//           whose words leave the vocabulary). A write of more than BULK_WRITE documents updates the rows' facts
//           (privacy, type, sites) at once and leaves the text to a catch-up in the background. Paths that change a
//           dataset without a commit (a copied dataset, a schema change, another
//           process's rebuild) are caught before the next search: the store generation, the index's generation and
//           its signature are compared, and the index is brought up to date (a diff by revision, or a rebuild that
//           replaces rows in place, in chunks of about CHUNK_MS with the event loop running between them).
//   query   words (the last one a prefix, English stems or the language's stemmer on Postgres, accents folded) → when
//           nothing matches, the same words with typos corrected → when nothing matches still, words inside words
//           (trigrams). Access is part of every statement (./engine.ts AccessFilter), so totals and facets count only
//           what the caller may read; every hit is read once more through the caller's view before it is returned.
//   words   search_terms counts, for each word, the rows that hold it and the published, public ones among them. Typo
//           candidates of a caller who does not read everything come from public words only, and whether a word
//           needs correcting is a match with the caller's filters, so the vocabulary tells nobody what exists. A word
//           whose last row goes leaves the table (an erasure leaves no word behind; SQLite's text index is merged after
//           it, so no deleted word stays in its pages either).
import { noteDoc } from '../lib/read-tracker.ts' // TES-551 (M3)
import type { App } from '../server/context.ts'
import { filterView, type DatasetView, type Doc } from '../query/index.ts'
import type { Dataset, PreparedWrite, Project } from '../store/types.ts'
import type { Ctx } from '../content/service.ts'
import type { PgDatabase } from '../store/postgres/db.ts'
import type { DatabaseSync } from 'node:sqlite'
import { tx, runQueued } from '../store/sqlite/db.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj, stableStringify, type Obj } from '../lib/json.ts'
import { readPaging, pageInfo, type PageInfo } from '../lib/paging.ts'
import { canReadPrivate, isPrivateDoc, privacyOf, scopeReadsIn } from '../content/visibility.ts'
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import { isSystemType } from '../auth/permissions.ts'
import { documentTitle } from '../schema/title.ts'
import { queryBudget } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { extractRows, factsOf, indexedTypes, indexSignature, isIndexedType, rowWords, LEVELS, type ExtractContext, type IndexRow, type RowFacts } from './extract.ts'
import { distance, fold, snippet, stem, stemsEnglish, typoBudget, words, type WordMatcher } from './text.ts'
import { FACETS, STALE_REV, isPub, readsAllRows, type AccessFilter, type Candidate, type EngineQuery, type FacetName, type Filters, type Hit, type IndexWrite, type QueryToken, type SearchEngine, type StoredRow } from './engine.ts'
import { SqliteSearchEngine } from './sqlite.ts'
import { passages } from '../knowledge/passages.ts' // TES-763
import { PostgresSearchEngine } from './postgres.ts'

/**
 * A dataset of at most this many documents is rebuilt during the search that finds its index built for another schema
 * (a few milliseconds; on Postgres a few round trips), so a small site never answers `indexing` after a schema change.
 * Larger datasets are rebuilt in the background.
 */
export const SYNC_REBUILD_LIMIT = 200
/** A diff of at most this many documents is applied during the search that finds it; larger ones catch up in the background. */
const INLINE_DIFF = 100
/** Background work runs in chunks of about this many milliseconds, with the event loop running between them. */
const CHUNK_MS = 30
/**
 * A write of more documents than this (an import, a restore, a promotion) updates the rows' facts inside its
 * transaction and leaves the text to a catch-up right after it: a 50,000-document import stays one quick transaction.
 */
export const BULK_WRITE = 500
/** A GROQ filter is evaluated on at most this many of the best matches. */
export const FILTER_CANDIDATES = 1000
/** The desk's search (views): the best matches it orders by relevance, and the matches a view with its own sort orders. */
export const RANK_CAP = 1000
export const RANK_CAP_SORTED = 5000
/** Anonymous callers: totals count up to this many matches (`capped` beyond), and at most this many facets per request. */
export const ANONYMOUS_TOTAL_CAP = 1000
export const ANONYMOUS_FACETS = 2
/** Pages reach the first this many matches (page × pageSize). */
export const MAX_REACH = 10_000
/**
 * TES-738: callers with a token or a session count totals up to this many matches (`capped` beyond): as far as pages
 * reach. Counting every match of a word that most documents have was a third of such a search.
 */
export const TOTAL_CAP = MAX_REACH
export const MAX_QUERY_CHARS = 200
/** Characters of a GROQ filter or projection. */
export const MAX_EXPRESSION_CHARS = 4000
const MAX_TOKENS = 10
const MAX_ALTS = 5
const MAX_HIGHLIGHTS = 3
/** After a catch-up or rebuild of more documents than this, Postgres gets fresh planner statistics. */
const ANALYZE_AFTER = 1000
/**
 * SQLite merges the segments of its text index in the background after this many small writes (each adds a segment),
 * or when writes pause for MERGE_QUIET_MS. Merging many small segments at once rewrites each row fewer times than a
 * merge after every write, and no level gathers the 64 segments (FTS5's crisismerge) that would merge inside a write.
 */
export const MERGE_AFTER_WRITES = 32
export const MERGE_QUIET_MS = 500
const BACKOFF_FIRST_MS = 30_000
const BACKOFF_MAX_MS = 10 * 60_000
export const SORTS = ['relevance', 'updatedAt', 'title'] as const
type Sort = typeof SORTS[number]

export interface SearchInput {
  q: string
  types?: string[]
  languages?: string[]
  site?: string
  terms?: string[]
  perspective?: 'published' | 'drafts'
  /** public: public documents only, whatever the caller may read (a website searching with a server token). */
  visibility?: 'public'
  facets?: FacetName[]
  /** GROQ-lite filter evaluated on each match (with `params`), e.g. `publishedAt > "2026-01-01"`. */
  filter?: string
  /** GROQ-lite projection of each hit's document, e.g. `{_id, title, "slug": slug.current}`. */
  projection?: string
  params?: Obj
  /** false: no typo corrections. */
  typos?: boolean
  /** TES-763: each hit with the passage that matched best (src/knowledge/passages.ts), for citations. */
  passages?: boolean
  /**
   * TES-664: documents last changed in this range (`updatedFrom` inclusive, `updatedTo` inclusive: a date covers its
   * whole UTC day), and documents whose `dateField` (a date or datetime field, e.g. publishedAt or _createdAt) is in
   * `dateFrom`…`dateTo` (the same rules). Read by readSearchInput into exclusive upper bounds (DateRange).
   */
  updated?: DateRange
  date?: DateRange & { field: string }
  page?: unknown
  pageSize?: unknown
  sort?: unknown
  order?: unknown
}

/** TES-664: a time range, as ISO instants: `from` inclusive, `before` exclusive (either may be missing). */
export interface DateRange { from?: string; before?: string }

export interface SearchHit {
  id: string
  type: string
  lang: string
  title: string
  score: number
  updatedAt: string | null
  highlights: { path: string; snippet: string }[]
  /** TES-763 (`passages: true`): the passage that matched best, with where it is: cite it with the document id, rev and key. */
  passage?: HitPassage
  document?: unknown
}

/** TES-763: a search hit's passage: its stable key, the field path, the heading trail, offsets and text, and the document revision. */
export interface HitPassage { key: string; path: string; heading: string; lang: string; start: number; end: number; rev: string; snippet: string; text: string }

/** A facet value and its count; \`capped\`: the count is a lower bound (callers whose totals are capped count up to the cap). */
export interface FacetAnswer { value: string; count: number; title?: string; capped?: boolean }

/** The index is being built or caught up: results may be incomplete, and say how far it is. */
export interface Indexing { done: number; total: number }

export interface SearchAnswer extends PageInfo {
  query: string
  perspective: 'published' | 'drafts'
  /** How the hits matched: words, words with typos corrected, words inside words, or nothing. */
  matched: 'words' | 'typos' | 'substring' | 'none'
  /** Typos corrected in the hits: the word as typed and the words of the hits it matched. */
  corrections?: { word: string; matches: string[] }[]
  /**
   * `total` is a lower bound: there are more matches than it counts (anonymous callers count up to
   * ANONYMOUS_TOTAL_CAP; a GROQ filter and a search while the index is built look at the best FILTER_CANDIDATES).
   */
  capped?: boolean
  hits: SearchHit[]
  facets?: Partial<Record<FacetName, FacetAnswer[]>>
  /** `{ done, total }` for callers who read everything; `true` for others (the numbers count documents they may not read). */
  indexing?: Indexing | true
  ms: number
}

export interface ReindexResult { dataset: string; documents: number; rows: number; ms: number }

type Task = { kind: 'rebuild' | 'catchup'; promise: Promise<unknown>; done: number; total: number; started: number; longestChunkMs: number }

/** The last finished rebuild or catch-up of a dataset in this process (the benchmark reads it). */
export interface TaskRun { kind: 'rebuild' | 'catchup'; documents: number; ms: number; longestChunkMs: number }

const services = new WeakMap<App, SearchService>()

/** The search service of an app (created by installSearch at start). */
export function search(app: App): SearchService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new SearchService(app)))
  return s
}

const signatures = new WeakMap<SchemaIndex, Map<string, string>>()
const tick = () => new Promise<void>((r) => setImmediate(r))


const sameFacts = (o: StoredRow, r: IndexRow) => o.private === r.private && o.draft === r.draft && o.type === r.type && o.pub === isPub(r) && o.title === r.title && o.rev === r.rev
  && o.updatedAt === r.updatedAt && o.sites === (r.sites ? JSON.stringify(r.sites) : null) && o.terms === (r.terms.length ? JSON.stringify(r.terms) : null) && !o.gone

/** The stored rows hold the same text as these rows (the same languages and fields): their text index stays. */
const sameText = (old: StoredRow[], rows: IndexRow[]) => old.length === rows.length && rows.every((r) => old.some((o) => o.lang === r.lang && o.fields === JSON.stringify(r.fields)))

/** What a search found before its hits are read (TES-738: kept in the query cache). */
interface CachedMatches { matched: SearchAnswer['matched']; hits: Hit[]; total: number; capped: boolean; used: Pick<EngineQuery, 'tokens' | 'mode'> | null }

export class SearchService {
  app: App
  engine: SearchEngine
  /** Store generation each dataset's index was last known to match (in this process). */
  #synced = new Map<string, number>()
  /** The index generation (search_state) that #synced is about: another value means another process wrote rows. */
  #trusted = new Map<string, number>()
  #tasks = new Map<string, Task>()
  #failures = new Map<string, { until: number; delay: number; error: string }>()
  /** Datasets whose state this process checked before its first write (a fresh dataset gets the current signature). */
  #adopted = new Set<string>()
  /** The text index's upkeep (SQLite): the running loop, whether to run it again, and what it has to do. */
  #upkeep: Promise<void> | null = null
  #upkeepAgain = false
  #erasure = false
  /** Small writes since the last merge, and the timer that merges after a pause in writes. */
  #unmerged = 0
  #quiet: ReturnType<typeof setTimeout> | null = null
  /** The store generation before a commit, per write (set by the store.commit wrapper of installSearch). */
  before = new WeakMap<PreparedWrite, number>()

  constructor(app: App) {
    this.app = app
    const db = app.admin.db as unknown as { dialect?: string }
    this.engine = db.dialect === 'postgres' ? new PostgresSearchEngine(app.admin.db as unknown as PgDatabase) : new SqliteSearchEngine(app.admin.db as DatabaseSync)
  }

  #db() { return this.app.admin.db as DatabaseSync }

  /** At the server's start: Postgres creates pg_trgm and its indexes (once; a process that searches first does it then). */
  start() { this.#prepare() }
  /** Once per process (the engine remembers it; outside a transaction, as DDL must run). */
  #prepare() { this.engine.prepare() }

  context(project: Project): ExtractContext {
    return { schema: this.app.schemas.get(project.id), languages: project.settings.i18n.languages.map((l) => l.id), defaultLanguage: project.settings.i18n.defaultLanguage }
  }

  signature(project: Project): string {
    const cx = this.context(project)
    let byLang = signatures.get(cx.schema)
    if (!byLang) signatures.set(cx.schema, (byLang = new Map()))
    const k = `${this.engine.kind}\u0000${cx.defaultLanguage}\u0000${cx.languages.join(',')}`
    let sig = byLang.get(k)
    if (!sig) byLang.set(k, (sig = indexSignature(cx, this.engine.kind)))
    return sig
  }

  /** The revision an index row records: `_rev`. */
  revOf(d: Doc): string {
    return String(d._rev ?? '')
  }

  /** The rows of one document version with the revision the index records. */
  #rowsFor(cx: ExtractContext, d: Doc): IndexRow[] {
    const rows = extractRows(cx, d) ?? []
    const rev = this.revOf(d)
    for (const r of rows) { r.rev = rev; r.words = rowWords(r.fields) }
    return rows
  }

  // ---------------------------------------------------------------------------------------------- the write path

  /**
   * Replace the index rows of these stored ids with the rows of their documents (null: the document is gone), from
   * what the index holds for them now: inside the caller's transaction. `force` rewrites rows whose text is the same
   * (a rebuild for a new extraction).
   */
  #index(project: Project, ds: Dataset, targets: Map<string, Doc | null>, force = false) {
    const cx = this.context(project)
    this.engine.lock(ds.id)
    const stored = new Map<string, StoredRow[]>()
    for (const r of this.engine.stored(ds.id, [...targets.keys()])) (stored.get(r.id) ?? stored.set(r.id, []).get(r.id)!).push(r)
    const rows = new Map<string, IndexRow[]>()
    for (const [id, d] of targets) rows.set(id, d ? this.#rowsFor(cx, d) : [])
    const w: IndexWrite = { remove: [], insert: [], update: [], terms: [] }
    const delta = new Map<string, [number, number]>()
    const count = (list: string[], total: number, pub: number) => {
      if (!total && !pub) return
      for (const t of list) { const c = delta.get(t) ?? [0, 0]; c[0] += total; c[1] += pub; delta.set(t, c) }
    }
    const drop = (id: string) => { const old = stored.get(id); if (!old?.length) return; w.remove.push(id); for (const o of old) count(JSON.parse(o.words) as string[], -1, o.pub ? -1 : 0) }
    const facts = (from: string, old: StoredRow[], next: IndexRow[]) => {
      for (const r of next) {
        const o = old.find((x) => x.lang === r.lang)!
        if (from !== r.id || !sameFacts(o, r)) w.update.push({ from, row: r })
        if (o.pub !== isPub(r)) count(r.words!, 0, isPub(r) ? 1 : -1)
      }
    }
    const moved = new Set<string>()
    // A publish of an unchanged draft: the draft's rows become the published version's (its text index stays).
    if (!force) for (const [id, next] of rows) {
      const draftId = `drafts.${id}`
      if (id.startsWith('drafts.') || !next.length || rows.get(draftId)?.length !== 0) continue
      const draft = stored.get(draftId) ?? []
      if (!draft.length || !sameText(draft, next) || sameText(stored.get(id) ?? [], next)) continue
      drop(id)
      facts(draftId, draft, next)
      moved.add(draftId).add(id)
    }
    for (const [id, next] of rows) {
      if (moved.has(id)) continue
      const old = stored.get(id) ?? []
      if (!next.length) { drop(id); continue }
      if (!force && old.length && sameText(old, next)) { facts(id, old, next); continue }
      drop(id)
      for (const r of next) { w.insert.push(r); count(r.words!, 1, isPub(r) ? 1 : 0) }
    }
    w.terms = [...delta].filter(([, c]) => c[0] || c[1]).map(([term, c]) => ({ term, total: c[0], public: c[1] })).sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0))
    if (w.remove.length || w.insert.length || w.update.length || w.terms.length) this.engine.write(ds.id, w)
  }

  /**
   * The index part of a content commit on Postgres: the rows of these ids replaced by their documents' rows, without
   * reading them first (the write rides with the commit's own statements, so a commit waits for no round trip of
   * its own). Background work and SQLite use #index, which reads the stored rows and keeps rows whose text did not change.
   */
  #replace(project: Project, ds: Dataset, targets: Map<string, Doc | null>) {
    const cx = this.context(project)
    this.engine.lock(ds.id)
    const rows: IndexRow[] = []
    for (const d of targets.values()) if (d) rows.push(...this.#rowsFor(cx, d))
    const delta = new Map<string, [number, number]>()
    for (const r of rows) for (const t of r.words!) { const c = delta.get(t) ?? [0, 0]; c[0]++; if (isPub(r)) c[1]++; delta.set(t, c) }
    const terms = [...delta].map(([term, c]) => ({ term, total: c[0], public: c[1] })).sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0))
    this.engine.replace(ds.id, [...targets.keys()], rows, terms)
  }

  /**
   * The index part of a content write, guarded: a failure rolls the index back to before it (a savepoint), marks the
   * documents stale and is logged; the content write commits. The catch-up repairs the index.
   */
  #guarded(ds: Dataset, ids: string[], fn: () => void) {
    const db = this.#db()
    const failed = (e: unknown) => {
      console.error(`[separe] search: indexing ${ids.length} document(s) of dataset ${ds.name} failed; the next search catches up`, e)
      try { this.engine.markStale(ds.id, ids) } catch { /* the next diff finds them by revision */ }
      this.#synced.delete(ds.id)
    }
    // Outside a transaction (a listener that runs after the commit): the index write is a transaction of its own.
    if (!db.isTransaction) { try { tx(db, fn) } catch (e) { failed(e) } return }
    // On Postgres the savepoint rides with the next round trip; a statement of the content write that fails there
    // fails the rollback below too, and that error is the write's own.
    runQueued(db, [['SAVEPOINT search_index', []]])
    try {
      fn()
      runQueued(db, [['RELEASE SAVEPOINT search_index', []]])
    } catch (e) {
      try { db.exec('ROLLBACK TO SAVEPOINT search_index'); db.exec('RELEASE SAVEPOINT search_index') } catch { throw e }
      failed(e)
    }
  }

  /** The commit listener: the documents of the write, inside its transaction. */
  onCommit(ctx: Ctx, w: PreparedWrite) {
    const ds = ctx.ds
    const before = this.before.get(w)
    // The index held every document as the store had it before this write.
    const current = before !== undefined && this.#synced.get(ds.id) === before
    const targets = new Map<string, Doc | null>()
    for (const d of w.upserts) targets.set(d._id, d)
    for (const id of w.deletes) if (!targets.has(id)) targets.set(id, null)
    if (w.erasure) this.#erased()
    // Versions of types the index does not hold (assets, forms), before and after the write: nothing to do. (A type
    // the schema dropped keeps its rows until the next diff, which finds them.)
    const schema = this.app.schemas.get(ctx.project.id)
    const held = (d: Doc | null | undefined) => !!d && !isSystemType(d._type) && !isTemplate(d) && isIndexedType(schema.get(d._type)) // TES-482: templates are not indexed
    if (w.previous) for (const [id, d] of targets) if (!held(d) && w.previous.has(id) && !held(w.previous.get(id))) targets.delete(id)
    if (!targets.size) return
    this.#adopt(ctx.project, ds)
    const ids = [...targets.keys()]
    if (targets.size > BULK_WRITE) {
      this.#guarded(ds, ids, () => this.#bulk(ctx.project, ds, targets))
      return
    }
    // SQLite reads in process (no round trips): the write that reads the stored rows keeps rows whose text did not
    // change (a publish, a visibility change). Postgres writes without reading, with the commit's own statements.
    this.#guarded(ds, ids, () => (this.engine.kind === 'sqlite' ? this.#index(ctx.project, ds, targets) : this.#replace(ctx.project, ds, targets)))
    this.#wrote()
    // The index matches the store after the write when it did before it. The store already holds the write here (SQLite
    // and Postgres apply it to the mirror before the in-transaction listeners); a
    // rollback afterwards moves the generation on again, and the next search compares the two.
    if (current && this.#synced.has(ds.id)) this.#synced.set(ds.id, this.app.store.generation(ds))
  }

  /**
   * A large write: the facts of the rows (privacy, type, sites, terms) change inside the transaction, so no count or
   * facet ever includes a document the caller may no longer read; the rows are marked stale (their text is behind:
   * no highlights from it) and deleted documents hidden; the catch-up replaces them right after the commit.
   */
  #bulk(project: Project, ds: Dataset, targets: Map<string, Doc | null>) {
    const cx = this.context(project)
    this.engine.lock(ds.id)
    const facts: RowFacts[] = []
    const gone: string[] = []
    for (const [id, d] of targets) { const f = d ? factsOf(cx, d) : null; if (f) facts.push(f); else gone.push(id) }
    this.engine.setFacts(ds.id, facts, true)
    this.engine.markGone(ds.id, gone)
    this.#synced.delete(ds.id)
    void this.catchUp(project, ds, targets.size)
  }

  /** Before the first write of a fresh dataset in this process: an empty index holds any signature (no rebuild later). */
  #adopt(project: Project, ds: Dataset) {
    if (this.#adopted.has(ds.id)) return
    this.#adopted.add(ds.id)
    this.engine.adopt(ds.id, this.signature(project))
  }

  /** A dataset was dropped: its rows go (the database cascade does it too when the dataset row is deleted). */
  forget(ds: Dataset) {
    this.#synced.delete(ds.id)
    this.#trusted.delete(ds.id)
    this.#adopted.delete(ds.id)
    this.#failures.delete(ds.id)
    tx(this.#db(), () => this.engine.clear(ds.id))
    this.#erased()
  }

  /** Documents were erased or purged for good: SQLite's text index is merged until no deleted word is left in its pages. */
  #erased() {
    this.#erasure = true
    this.#maintain()
  }

  /** The store purged documents' history (the Trash's delete for good, an erasure): their words leave the text index too. */
  purged() { this.#erased() }

  /** A small write added a segment to SQLite's text index: they are merged after MERGE_AFTER_WRITES, or a pause. */
  #wrote() {
    if (this.engine.kind !== 'sqlite') return
    if (++this.#unmerged >= MERGE_AFTER_WRITES) { this.#maintain(); return }
    if (this.#quiet) this.#quiet.refresh()
    else { this.#quiet = setTimeout(() => this.#maintain(), MERGE_QUIET_MS); this.#quiet.unref?.() }
  }

  /**
   * The text index's upkeep, in the background in steps of a few milliseconds (writes never merge: a merge of large
   * segments took a second inside one write). After an erasure every segment is merged, so no deleted word stays in the
   * pages; otherwise the levels that hold several segments. One loop at a time; a call meanwhile runs it again.
   */
  #maintain() {
    if (this.#quiet) { clearTimeout(this.#quiet); this.#quiet = null }
    if (this.#upkeep) { this.#upkeepAgain = true; return }
    this.#upkeep = (async () => {
      try {
        do {
          this.#upkeepAgain = false
          this.#unmerged = 0
          const erasure = this.#erasure
          this.#erasure = false
          for (let i = 0; i < 100_000; i++) { await tick(); if (!(erasure ? this.engine.optimizeStep() : this.engine.mergeStep())) break }
        } while (this.#upkeepAgain)
      } catch (e) { console.error('[separe] search: merging the text index failed', e) } finally { this.#upkeep = null }
    })()
  }

  // ---------------------------------------------------------------------------------------------- consistency

  #progress(ds: Dataset): Indexing | undefined {
    const t = this.#tasks.get(ds.id)
    return t ? { done: t.done, total: t.total } : undefined
  }

  /**
   * The index of the dataset is current (synchronously), or work runs in the background: its progress. Starts what
   * is needed: a rebuild when the index was built for another schema, a catch-up when documents changed around it.
   */
  ensureReady(project: Project, ds: Dataset): Indexing | undefined {
    this.#prepare()
    const running = this.#progress(ds)
    if (running) return running
    const st = this.engine.state(ds.id)
    // Another process (a CLI rebuild) or a restart wrote rows: what this process remembers of the index is not trusted.
    if ((st?.generation ?? 0) !== (this.#trusted.get(ds.id) ?? -1)) this.#synced.delete(ds.id)
    const sig = this.signature(project)
    if (!st?.signature && this.engine.size(ds.id).rows === 0) {
      this.engine.setState(ds.id, { signature: sig, documents: 0, builtAt: new Date().toISOString() })
    } else if (st?.signature !== sig) {
      const size = this.app.store.load(ds).size
      if (size <= SYNC_REBUILD_LIMIT && !this.#backingOff(ds)) {
        try { this.#rebuildNow(project, ds); return undefined } catch (e) { this.failed(ds, e) }
      }
      if (!this.#backingOff(ds)) {
        // Visibility first, before this search answers: no row of a type the schema made private is counted meanwhile.
        try { tx(this.#db(), () => { this.engine.lock(ds.id); this.#refreshFacts(project, ds) }) } catch (e) { console.error('[separe] search: updating the index facts failed', e) }
        this.reindex(project, ds).catch((e) => this.failed(ds, e))
      }
      return this.#progress(ds) ?? { done: 0, total: size }
    }
    if (this.#synced.get(ds.id) === this.app.store.generation(ds)) return undefined
    const d = this.#diff(project, ds)
    if (this.#backingOff(ds)) return { done: 0, total: d.ids.length }
    if (d.ids.length <= INLINE_DIFF) {
      // A failure here must not fail the search: it answers from the index as it is, and the next try waits.
      try {
        if (d.ids.length) this.#own(ds, () => tx(this.#db(), () => this.#index(project, ds, this.#targets(ds, d.ids))), d.gen)
        else { this.#trusted.set(ds.id, st?.generation ?? 0); this.#synced.set(ds.id, d.gen) } // nothing written: no other process needs to look again
        return undefined
      } catch (e) { this.failed(ds, e); return { done: 0, total: d.ids.length } }
    }
    void this.catchUp(project, ds, d.ids.length)
    return this.#progress(ds)
  }

  #backingOff(ds: Dataset): boolean { const f = this.#failures.get(ds.id); return !!f && Date.now() < f.until }

  /** A rebuild or catch-up failed: the next try waits (30 s, doubling up to 10 min), so searches do not restart it each time. */
  failed(ds: Dataset, e: unknown) {
    const prev = this.#failures.get(ds.id)
    const delay = prev ? Math.min(prev.delay * 2, BACKOFF_MAX_MS) : BACKOFF_FIRST_MS
    this.#failures.set(ds.id, { until: Date.now() + delay, delay, error: (e as Error)?.message ?? String(e) })
    console.error(`[separe] search index of dataset ${ds.name} could not be built (next try in ${Math.round(delay / 1000)} s)`, e)
  }

  /** Forget a failure (an admin asked for a rebuild). */
  resetBackoff(ds: Dataset) { this.#failures.delete(ds.id) }

  /**
   * Writes of this process outside the commit path, between two moves of the index generation (other processes then
   * compare their stores with the index once): when no other process moved it meanwhile, this process trusts the
   * index to match the store of `gen` afterwards.
   */
  #own(ds: Dataset, fn: () => void, gen?: number) {
    const g0 = this.engine.bump(ds.id)
    fn()
    const g1 = this.engine.bump(ds.id)
    if (g1 === g0 + 1 && gen !== undefined) { this.#trusted.set(ds.id, g1); this.#synced.set(ds.id, gen) }
  }

  /** What the index lacks against the store: ids of documents whose revision differs or that are missing, and extra rows. */
  #diff(project: Project, ds: Dataset): { gen: number; ids: string[] } {
    const gen = this.app.store.generation(ds)
    const raw = this.app.store.load(ds)
    const indexed = this.engine.indexed(ds.id)
    const schema = this.app.schemas.get(project.id)
    const ids: string[] = []
    for (const [id, d] of raw) {
      if (!isIndexedType(schema.get(d._type)) || isSystemType(d._type) || isTemplate(d)) { if (indexed.has(id)) ids.push(id); continue }
      if (indexed.get(id) !== this.revOf(d)) ids.push(id)
    }
    for (const id of indexed.keys()) if (!raw.has(id)) ids.push(id)
    return { gen, ids }
  }

  #targets(ds: Dataset, ids: string[]): Map<string, Doc | null> {
    const raw = this.app.store.load(ds)
    return new Map(ids.map((id) => [id, raw.get(id) ?? null]))
  }

  /** Index these ids in chunks of about CHUNK_MS, each its own transaction, with the event loop running between them. */
  async #chunks(project: Project, ds: Dataset, ids: string[], task: Task, force: boolean) {
    let size = 20
    for (let i = 0; i < ids.length;) {
      await tick()
      const part = ids.slice(i, i + size)
      i += part.length
      const t0 = performance.now()
      tx(this.#db(), () => this.#index(project, ds, this.#targets(ds, part), force))
      const ms = performance.now() - t0
      task.longestChunkMs = Math.max(task.longestChunkMs, ms)
      // The next chunk aims at CHUNK_MS (it at most doubles: a chunk that took longer than its size suggests stays bounded).
      size = Math.max(5, Math.min(2000, Math.round(size * Math.max(0.25, Math.min(2, CHUNK_MS / Math.max(ms, 1))))))
      task.done = Math.min(task.total, task.done + part.length)
      // Merge as much as was written, in its own steps: back-to-back chunks leave the background loop few turns, and
      // segments that pile up end in a large merge inside a write.
      await tick()
      const m0 = performance.now()
      while (performance.now() - m0 < CHUNK_MS && this.engine.mergeStep()) { /* a few milliseconds each */ }
      task.longestChunkMs = Math.max(task.longestChunkMs, performance.now() - m0)
    }
    this.#maintain()
  }

  /** Bring the dataset's index in line with the store now: documents whose revision differs, missing or extra rows. */
  sync(project: Project, ds: Dataset): { updated: number; removed: number } {
    const d = this.#diff(project, ds)
    const raw = this.app.store.load(ds)
    const removed = d.ids.filter((id) => !raw.has(id) || !isIndexedType(this.app.schemas.get(project.id).get(raw.get(id)!._type))).length
    if (!d.ids.length) return { updated: 0, removed: 0 }
    this.#own(ds, () => { for (let i = 0; i < d.ids.length; i += 500) tx(this.#db(), () => this.#index(project, ds, this.#targets(ds, d.ids.slice(i, i + 500)))) }, d.gen)
    return { updated: d.ids.length - removed, removed }
  }

  /**
   * Catch up in the background (after a large write, or a search that found many documents changed around the index):
   * the diff in chunks. Writes meanwhile index themselves; a last diff, small by then, settles the rest. One task per
   * dataset at a time (a rebuild does it all).
   */
  catchUp(project: Project, ds: Dataset, estimate = 0): Promise<unknown> {
    const running = this.#tasks.get(ds.id)
    if (running) return running.promise
    const task: Task = { kind: 'catchup', promise: Promise.resolve(), done: 0, total: estimate, started: performance.now(), longestChunkMs: 0 }
    task.promise = (async () => {
      try {
        await tick()
        this.#prepare()
        const g0 = this.engine.bump(ds.id)
        const st = this.engine.state(ds.id)
        // An empty index (a fresh dataset, an import into it) is built for the current schema by this catch-up.
        if (!st?.signature && this.engine.size(ds.id).rows === 0) this.engine.setState(ds.id, { signature: this.signature(project), documents: 0, builtAt: new Date().toISOString() })
        let written = 0
        let gen = this.app.store.generation(ds)
        for (let round = 0; round < 10; round++) {
          const d = this.#diff(project, ds)
          gen = d.gen
          if (!d.ids.length) break
          task.total = task.done + d.ids.length
          await this.#chunks(project, ds, d.ids, task, false)
          written += d.ids.length
        }
        if (written > ANALYZE_AFTER) this.engine.analyze()
        const g1 = this.engine.bump(ds.id)
        if (g1 === g0 + 1) { this.#trusted.set(ds.id, g1); this.#synced.set(ds.id, gen) }
        this.#failures.delete(ds.id)
      } catch (e) { this.failed(ds, e) } finally { this.#finished(ds, task) }
    })()
    this.#tasks.set(ds.id, task)
    return task.promise
  }

  /** A small dataset: rebuilt now (facts, rows and state in one transaction). */
  #rebuildNow(project: Project, ds: Dataset) {
    const sig = this.signature(project)
    const gen = this.app.store.generation(ds)
    this.#own(ds, () => tx(this.#db(), () => {
      this.#refreshFacts(project, ds)
      const raw = this.app.store.load(ds)
      const ids = [...new Set([...raw.keys(), ...this.engine.indexed(ds.id).keys()])]
      this.#index(project, ds, this.#targets(ds, ids), true)
      this.engine.setState(ds.id, { signature: sig, documents: this.engine.size(ds.id).documents, builtAt: new Date().toISOString() })
    }), gen)
  }

  /**
   * Before a rebuild rewrites any text: every row gets the privacy and type its document has under the current schema,
   * and rows of documents that are no longer indexed are hidden, so nothing the schema made private is counted meanwhile.
   */
  #refreshFacts(project: Project, ds: Dataset) {
    const cx = this.context(project)
    const stored = this.engine.facts(ds.id)
    if (!stored.size) return
    const raw = this.app.store.load(ds)
    const changed: RowFacts[] = []
    const gone: string[] = []
    for (const [id, s] of stored) {
      const d = raw.get(id)
      const f = d ? factsOf(cx, d) : null
      if (!f) { if (!s.gone) gone.push(id); continue }
      if (f.private !== s.private || f.type !== s.type) changed.push(f)
    }
    this.engine.setFacts(ds.id, changed, false)
    this.engine.markGone(ds.id, gone)
  }

  /**
   * Rebuild a dataset's index from its documents (a schema change, `separe-server database rebuild-search`, the admin route,
   * MCP refresh_search_index), in place: the facts of every row first, then the rows of each document replaced in
   * chunks of about CHUNK_MS (searches meanwhile find every document, and say `indexing`), then the rows of documents
   * that are gone. Writes during the rebuild index themselves. One task per dataset at a time: a second call waits
   * for the running one.
   */
  reindex(project: Project, ds: Dataset): Promise<ReindexResult> {
    const running = this.#tasks.get(ds.id)
    if (running?.kind === 'rebuild') return running.promise as Promise<ReindexResult>
    const task: Task = { kind: 'rebuild', promise: Promise.resolve(), done: 0, total: this.app.store.load(ds).size, started: performance.now(), longestChunkMs: 0 }
    const wait = running?.promise ?? Promise.resolve()
    task.promise = (async (): Promise<ReindexResult> => {
      try {
        await wait.catch(() => undefined)
        await tick()
        this.#prepare()
        const t0 = performance.now()
        const sig = this.signature(project)
        const g0 = this.engine.bump(ds.id)
        tx(this.#db(), () => { this.engine.lock(ds.id); this.#refreshFacts(project, ds) })
        const ids = [...this.app.store.load(ds).keys()]
        task.total = ids.length
        await this.#chunks(project, ds, ids, task, true)
        const raw = this.app.store.load(ds)
        const left = [...this.engine.indexed(ds.id).keys()].filter((id) => !raw.has(id))
        if (left.length) { task.total += left.length; await this.#chunks(project, ds, left, task, true) }
        const size = this.engine.size(ds.id)
        tx(this.#db(), () => this.engine.setState(ds.id, { signature: sig, documents: size.documents, builtAt: new Date().toISOString() }))
        if (ids.length > ANALYZE_AFTER) this.engine.analyze()
        const g1 = this.engine.bump(ds.id)
        // Writes of other processes during the rebuild are found by the next diff (it runs when the generation moved).
        if (g1 === g0 + 1) this.#trusted.set(ds.id, g1)
        this.#synced.delete(ds.id)
        this.#failures.delete(ds.id)
        return { dataset: ds.name, documents: size.documents, rows: size.rows, ms: Math.round(performance.now() - t0) }
      } finally { this.#finished(ds, task) }
    })()
    this.#tasks.set(ds.id, task)
    return task.promise as Promise<ReindexResult>
  }

  /** The last finished rebuild or catch-up of each dataset (in this process). */
  runs = new Map<string, TaskRun>()
  #finished(ds: Dataset, task: Task) {
    if (this.#tasks.get(ds.id) === task) this.#tasks.delete(ds.id)
    this.runs.set(ds.id, { kind: task.kind, documents: task.done, ms: Math.round(performance.now() - task.started), longestChunkMs: Math.round(task.longestChunkMs) })
  }

  /**
   * Resolves when no rebuild, catch-up or merge runs for the dataset (or for any dataset); tests and the CLI wait with
   * it. Merges that wait for a pause in writes start now.
   */
  async idle(ds?: Dataset): Promise<void> {
    for (let i = 0; i < 1000; i++) {
      if (this.#quiet) this.#maintain()
      const tasks = ds ? [this.#tasks.get(ds.id)].filter((t): t is Task => !!t) : [...this.#tasks.values()]
      const work = [...tasks.map((t) => t.promise), ...(this.#upkeep ? [this.#upkeep] : [])]
      if (!work.length) {
        await tick()
        if (!(ds ? this.#tasks.has(ds.id) : this.#tasks.size) && !this.#upkeep && !this.#quiet) return
        continue
      }
      await Promise.allSettled(work)
    }
  }

  /**
   * The index of a project's datasets (GET /v1/projects/:pid/search/status; MCP refresh_search_index answers with it). `datasets`: the names the
   * caller may see; `counts(name)`: whether the caller may see the dataset's numbers; `errors`: database messages (admins).
   */
  status(project: Project, o: { datasets?: string[]; counts?: (dataset: string) => boolean; errors?: boolean } = {}) {
    const sig = this.signature(project)
    const features = this.engine.features()
    return {
      engine: this.engine.kind,
      features: { stemming: features.stemming, fuzzy: features.fuzzy, substring: features.substring, ...(o.errors !== false && features.degraded ? { degraded: features.degraded } : {}) },
      datasets: this.app.admin.datasets(project.id).filter((ds) => !o.datasets || o.datasets.includes(ds.name)).map((ds) => {
        const st = this.engine.state(ds.id)
        const t = this.#tasks.get(ds.id)
        const failure = this.#failures.get(ds.id)
        const state = t ? (t.kind === 'rebuild' ? 'building' : 'indexing') : !st?.signature ? 'not_built' : st.signature !== sig ? (failure ? 'failed' : 'stale') : 'ready'
        const counts = !o.counts || o.counts(ds.name)
        const size = counts ? this.engine.size(ds.id) : null
        return { dataset: ds.name, state, builtAt: st?.builtAt ?? null, ...(size ? { documents: size.documents, rows: size.rows } : {}),
          ...(t && counts ? { progress: { done: t.done, total: t.total } } : {}), ...(failure && o.errors !== false ? { error: failure.error } : {}) }
      }),
    }
  }

  // ---------------------------------------------------------------------------------------------- queries

  /** Which rows the caller may read: ContentService.canRead as an SQL filter. */
  accessFilter(ctx: Ctx, perspective: 'published' | 'drafts'): AccessFilter {
    if (!canReadPrivate(ctx.access, ctx.ds.name)) return { kind: 'public' }
    // TES-556: restricted documents the caller is not invited to are left out of every statement (hits, totals,
    // facets, typo checks), and so are part of the match cache's key.
    const hidden = this.app.content.hiddenIn(ctx)
    const ex = hidden.size ? { hidden: [...hidden].sort() } : {}
    if (this.app.content.readsEveryType(ctx)) return { kind: 'all', ...ex }
    const names = indexedTypes(this.app.schemas.get(ctx.project.id)).map((t) => t.name)
    const limit = ctx.access.readLimit
    if (limit) { // TES-1012: the types it names, without the documents of them that it leaves out (every other type needs no list)
      const raw = this.app.store.load(ctx.ds)
      const mine = [...hidden].filter((id) => limit.types.has(String((raw.get(id) ?? raw.get(`drafts.${id}`))?._type))).sort()
      const named = names.filter((t) => this.app.content.canReadType(ctx, t))
      return { kind: 'scoped', anyContent: named, privateContent: named.filter((t) => this.app.content.canReadType(ctx, t, 'private')), ...(mine.length ? { hidden: mine } : {}) }
    }
    const publishedPublic = perspective === 'published' && ctx.ds.visibility === 'public'
    // TES-865: form types only for readers of submissions (scopeReadsIn).
    const priv = privacyOf(this.app.schemas.get(ctx.project.id))
    const reads = (t: string, privateContent: boolean) => scopeReadsIn(ctx.access, priv, t, privateContent, ctx.ds.name)
    return { kind: 'scoped', anyContent: publishedPublic ? null : names.filter((t) => reads(t, false)), privateContent: names.filter((t) => reads(t, true)), ...ex }
  }

  /**
   * The cached matches of a search (TES-738), in the query cache of the content service (src/cache/query-cache.ts):
   * dropped with the dataset's other entries when its store generation moves, bounded by the cache's size and
   * lifetime, off where the project or instance turns the query cache off. The key holds the index generation this
   * process trusts (another process's rebuild moves it) and the schema version (visibility and indexed fields).
   */
  #matchCache(ctx: Ctx, key: Record<string, unknown>): { get(): CachedMatches | undefined; set(v: CachedMatches): void } | null {
    const qc = this.app.content.queryCache
    if (!qc.options.enabled || ctx.project.settings.cache?.query === false) return null
    const gen = this.app.store.generation(ctx.ds)
    const k = `search\u0001${ctx.ds.id}\u0001${gen}\u0001${this.#trusted.get(ctx.ds.id) ?? -1}\u0001${this.app.schemas.get(ctx.project.id).version}\u0001${stableStringify(key)}`
    const anonymous = key.anonymous === true
    return {
      get: () => { const hit = qc.get(k, ctx.project.id, ctx.ds.id, gen); return hit ? JSON.parse(hit.resultJson) as CachedMatches : undefined },
      set: (v) => {
        const ttl = Math.min(ctx.project.settings.cache?.ttl !== undefined ? ctx.project.settings.cache.ttl * 1000 : qc.options.ttlMs, qc.options.ttlMs)
        qc.set(k, ctx.project.id, ctx.ds.id, gen, { resultJson: JSON.stringify(v), tagsJson: '[]', cacheTags: [], etag: '', ms: 0 }, ttl, anonymous)
      },
    }
  }

  /**
   * The words of a query: folded, with the English stem and as typed. The last word is a prefix (as it is being
   * typed) when it has two letters or more; the others match whole words and their stems.
   */
  tokens(q: string): QueryToken[] {
    const out: QueryToken[] = []
    for (const m of q.slice(0, MAX_QUERY_CHARS).matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      const raw = m[0].toLowerCase()
      // A folded word can hold punctuation ("⑴" → "(1)"): its words are the tokens.
      const parts = words(m[0])
      for (const text of parts) {
        if (out.some((t) => t.text === text)) continue
        const s = stem(text)
        out.push({ text, raw: parts.length === 1 ? raw : text, stem: s !== text ? s : null, alts: [], prefix: false })
        if (out.length >= MAX_TOKENS) break
      }
      if (out.length >= MAX_TOKENS) break
    }
    const last = out[out.length - 1]
    if (last && [...last.text].length >= 2) last.prefix = true
    return out
  }

  /**
   * Typo alternatives for the words that match nothing the caller may read (each word alone, with the caller's
   * filters); null when there is nothing to try. Candidates come from the words of published, public documents when
   * the caller does not read everything.
   */
  #withTypos(q: EngineQuery): QueryToken[] | null {
    let any = false
    const publicOnly = !readsAllRows(q.filters.access) || q.filters.publicOnly
    const out = q.tokens.map((t) => {
      const budget = typoBudget([...t.text].length)
      if (!budget || this.engine.exists({ ...q, tokens: [t] })) return t
      const alts = this.engine.similar(q.filters.datasetId, t.text, publicOnly)
        .map((w) => ({ w, d: distance(t.text, w, budget) }))
        .filter((x) => x.d > 0 && x.d <= budget)
        .sort((a, b) => a.d - b.d || Math.abs(a.w.length - t.text.length) - Math.abs(b.w.length - t.text.length) || (a.w < b.w ? -1 : 1))
        .slice(0, MAX_ALTS).map((x) => x.w)
      if (alts.length) any = true
      return { ...t, alts }
    })
    return any ? out : null
  }

  search(ctx: Ctx, input: SearchInput): SearchAnswer {
    const t0 = performance.now()
    const perspective = input.perspective ?? 'published'
    if (input.visibility === 'public' && perspective !== 'published') {
      throw badRequest('visibility "public" searches the published perspective', { perspective, visibility: input.visibility }, 'Leave perspective out (or pass published) with visibility=public')
    }
    const project = ctx.project
    const privacy = privacyOf(this.app.schemas.get(project.id))
    // Refuses what a query would refuse (anonymous drafts, private datasets, write-only tokens) before anything is read.
    // With visibility "public" every read of the search (hits, filter, projection, term titles) uses the caller's view
    // narrowed to public documents: a reference or `*[…]` reaches nothing private, whatever the token may read.
    const callerView = this.app.content.viewFor(ctx, perspective)
    const view = input.visibility === 'public' ? filterView(callerView, (d) => !isPrivateDoc(d, privacy)) : callerView
    const paging = readPaging(input as unknown as Record<string, unknown>, { sorts: SORTS, defaultSort: 'relevance', defaultPageSize: 20, maxPageSize: 100 })
    if (paging.offset + paging.pageSize > MAX_REACH) {
      throw badRequest(`Search pages reach the first ${MAX_REACH} matches (page ${paging.page} of ${paging.pageSize} is beyond them)`, { page: paging.page, pageSize: paging.pageSize, max: MAX_REACH },
        'Narrow the search instead (more words, types, a language, a filter), or sort by updatedAt or title')
    }
    const sort = paging.sort as Sort
    const languages = project.settings.i18n.languages.map((l) => l.id)
    for (const l of input.languages ?? []) if (!languages.includes(l)) throw badRequest(`Unknown language "${l}"`, { language: l, languages }, `Languages of this project: ${languages.join(', ')}`)
    const sites = (project.settings.sites ?? []).map((s) => s.id)
    if (input.site !== undefined && !sites.includes(input.site)) throw badRequest(`Unknown site "${input.site}"`, { site: input.site, sites }, sites.length ? `Sites of this project: ${sites.join(', ')}` : 'This project has no sites; leave site out')
    const anonymous = ctx.access.principal?.kind === 'anonymous'
    if (anonymous && (input.facets?.length ?? 0) > ANONYMOUS_FACETS) {
      throw badRequest(`Without a token a search counts at most ${ANONYMOUS_FACETS} facets`, { facets: input.facets }, `Ask for up to ${ANONYMOUS_FACETS} of: ${FACETS.join(', ')} (or search with a read token)`)
    }
    const indexing = this.ensureReady(project, ctx.ds)
    const filters: Filters = {
      datasetId: ctx.ds.id, perspective, types: input.types ?? null, langs: input.languages?.length ? input.languages : null,
      sites: input.site ? [input.site] : null, terms: input.terms?.length ? input.terms : null, access: this.accessFilter(ctx, perspective), publicOnly: input.visibility === 'public',
      updatedFrom: input.updated?.from ?? null, updatedBefore: input.updated?.before ?? null,
    }
    // TES-664: a range on a field of the documents is a GROQ condition next to the caller's filter (dateTime() reads a
    // date and a datetime alike); the bounds travel as parameters of their own.
    const ranged = dateFilter(input)
    if (ranged) input = { ...input, filter: input.filter ? `(${input.filter}) && (${ranged.expr})` : ranged.expr, params: { ...input.params, ...ranged.params } }
    // While the index is built, rows may lag their documents: a caller who does not read everything gets totals and
    // facets of the matches its view confirms, and no typo corrections (the vocabulary may lag too).
    const recheck = !!indexing && (!readsAllRows(filters.access) || filters.publicOnly)
    const readable = (id: string): Doc | null => view.byId(id) ?? null
    const base: Omit<EngineQuery, 'tokens' | 'mode'> = { filters, sort, order: paging.order, languages }
    const tokens = this.tokens(input.q)
    const limit = queryBudget()
    const budget = limit > 0 ? { left: limit, limit } : undefined
    // TES-738: the matches of a search without a GROQ filter are kept in the query cache until the dataset changes
    // (the store generation), keyed by everything they depend on: the words, the filters with the caller's access,
    // the page, the schema and the index's own generation. Not while the index is built.
    const cache = !input.filter && !recheck && !indexing ? this.#matchCache(ctx, { tokens, base, page: [paging.offset, paging.pageSize], typos: input.typos !== false, anonymous }) : null
    const known = cache?.get()
    return this.engine.read(() => {
      const attempts: { matched: SearchAnswer['matched']; q: EngineQuery }[] = []
      if (tokens.length) {
        attempts.push({ matched: 'words', q: { ...base, tokens, mode: 'words' } })
        attempts.push({ matched: 'typos', q: { ...base, tokens, mode: 'words' } }) // tokens with alternatives, decided when it is tried
        if (this.engine.features().substring) attempts.push({ matched: 'substring', q: { ...base, tokens, mode: 'substring' } })
      }
      let matched: SearchAnswer['matched'] = 'none'
      let hits: Hit[] = []
      let total = 0
      let capped = false
      let used: EngineQuery | null = null
      let candidates: Candidate[] | null = null
      if (known) {
        ({ matched, hits, total, capped } = known)
        used = known.used ? { ...base, ...known.used } : null
      }
      for (const a of known ? [] : attempts) {
        if (a.matched === 'typos') {
          if (input.typos === false || recheck) continue
          const typoTokens = this.#withTypos(a.q)
          if (!typoTokens) continue
          a.q = { ...a.q, tokens: typoTokens }
        }
        if (input.filter || recheck) {
          const all = this.engine.candidates(a.q, FILTER_CANDIDATES + 1)
          const more = all.length > FILTER_CANDIDATES
          const list = all.slice(0, FILTER_CANDIDATES)
          const docs = list.map((c) => readable(c.base))
          const pass = new Set<string>()
          if (input.filter) {
            const present = docs.filter((d): d is Doc => !!d)
            const keep = this.app.content.evaluateEach(ctx, perspective, input.filter, input.params ?? {}, present, budget, view)
            present.forEach((d, i) => { if (keep[i] === true) pass.add(String(d._id).replace(/^drafts\./, '')) })
          } else for (const d of docs) if (d) pass.add(String(d._id).replace(/^drafts\./, ''))
          const kept = list.filter((c) => pass.has(c.base))
          if (!kept.length && !more) continue
          candidates = kept
          capped = more
          total = kept.length
          hits = kept.slice(paging.offset, paging.offset + paging.pageSize)
        } else {
          hits = this.engine.hits(a.q, paging.pageSize, paging.offset)
          if (!hits.length && paging.offset === 0) continue
          if (paging.offset === 0 && hits.length < paging.pageSize) total = hits.length
          else {
            const cap = anonymous ? ANONYMOUS_TOTAL_CAP : TOTAL_CAP
            total = this.engine.count(a.q, cap)
            if (total > cap) { total = cap; capped = true }
          }
          if (!total) continue
        }
        matched = a.matched
        used = a.q
        break
      }
      if (cache && !known) cache.set({ matched, hits, total, capped, used: used && { tokens: used.tokens, mode: used.mode } })
      const answerHits = used ? this.#hits(ctx, readable, perspective, used, hits, input, matched, budget, view) : { hits: [], corrections: [] }
      // Anonymous callers: facets count the first ANONYMOUS_TOTAL_CAP matching documents only (bounded work, no bucket above the cap).
      const facets = input.facets?.length ? this.#facets(ctx, view, used, candidates, input.facets, anonymous ? ANONYMOUS_TOTAL_CAP : undefined, capped) : undefined
      return {
        query: input.q, perspective, matched, ...(answerHits.corrections.length ? { corrections: answerHits.corrections } : {}), ...(capped ? { capped: true } : {}),
        hits: answerHits.hits, ...pageInfo(paging, total), ...(facets ? { facets } : {}), ...(indexing ? { indexing: readsAllRows(filters.access) ? indexing : true } : {}), ms: Math.round((performance.now() - t0) * 100) / 100,
      }
    })
  }

  /**
   * The matches of a list's search (the Studio's desk and database views, src/views/service.ts): base ids, best first,
   * at most `cap` (`truncated` when there were more), the highlights of the ids a page shows, and `indexing` while the
   * index is built. The same words, typo and substring steps as search().
   */
  rank(ctx: Ctx, o: { q: string; types: string[]; perspective: 'published' | 'drafts'; languages?: string[]; cap?: number }): { ids: string[]; truncated: boolean; indexing?: Indexing | true; highlights: (ids: string[]) => Map<string, SearchHit['highlights']> } {
    const view = this.app.content.viewFor(ctx, o.perspective)
    const languages = ctx.project.settings.i18n.languages.map((l) => l.id)
    const ready = this.ensureReady(ctx.project, ctx.ds)
    const langs = o.languages?.filter((l) => languages.includes(l)) ?? []
    const filters: Filters = { datasetId: ctx.ds.id, perspective: o.perspective, types: o.types, langs: langs.length ? langs : null, sites: null, terms: null, access: this.accessFilter(ctx, o.perspective), publicOnly: false }
    const recheck = !!ready && !readsAllRows(filters.access)
    // The numbers of the work count every document: only callers who read everything see them.
    const indexing: Indexing | true | undefined = ready ? (readsAllRows(filters.access) ? ready : true) : undefined
    const tokens = this.tokens(o.q)
    const cap = o.cap ?? RANK_CAP
    const base: Omit<EngineQuery, 'tokens' | 'mode'> = { filters, sort: 'relevance', order: 'desc', languages }
    const readable = (id: string) => view.byId(id) ?? null
    const none = { ids: [], truncated: false, ...(indexing ? { indexing } : {}), highlights: () => new Map() }
    if (!tokens.length) return none
    return this.engine.read(() => {
      const tries: [SearchAnswer['matched'], () => EngineQuery | null][] = [
        ['words', () => ({ ...base, tokens, mode: 'words' })],
        ['typos', () => { if (recheck) return null; const t = this.#withTypos({ ...base, tokens, mode: 'words' }); return t ? { ...base, tokens: t, mode: 'words' } : null }],
        ['substring', () => (this.engine.features().substring ? { ...base, tokens, mode: 'substring' } : null)],
      ]
      for (const [matched, make] of tries) {
        const q = make()
        if (!q) continue
        let found = this.engine.candidates(q, cap + 1)
        if (recheck) found = found.filter((c) => readable(c.base))
        if (!found.length) continue
        return {
          ids: found.slice(0, cap).map((c) => c.base), truncated: found.length > cap, ...(indexing ? { indexing } : {}),
          highlights: (ids: string[]) => this.engine.read(() => new Map(this.#hits(ctx, readable, o.perspective, q, ids.map((id) => ({ base: id, score: 0 })), { q: o.q }, matched).hits.map((h) => [h.id, h.highlights]))),
        }
      }
      return none
    })
  }

  /**
   * Hits with titles, highlights and (with a projection) the documents, read through the caller's view. A row whose
   * revision is not its document's (its text is being reindexed) gives no highlight: they never show old text.
   */
  #hits(ctx: Ctx, readable: (id: string) => Doc | null, perspective: 'published' | 'drafts', q: EngineQuery, hits: Hit[], input: SearchInput, matched: SearchAnswer['matched'], budget?: { left: number; limit: number }, view?: DatasetView) {
    const raw = this.app.store.load(ctx.ds)
    const rows = new Map<string, { id: string; lang: string; title: string; rev: string; fields: string }[]>()
    for (const r of this.engine.rows(ctx.ds.id, hits.map((h) => h.base), perspective)) {
      const d = raw.get(r.id)
      if (!d || r.rev === STALE_REV || r.rev !== this.revOf(d)) continue
      ;(rows.get(r.base) ?? rows.set(r.base, []).get(r.base)!).push(r)
    }
    const lexemes = matched === 'substring' ? null : this.engine.lexemes([...new Set([...rows.values()].flat().map((r) => r.lang))].flatMap((lang) => q.tokens.map((t) => ({ lang, word: t.raw }))))
    const seen = new Map<string, Set<string>>()
    const out: SearchHit[] = []
    const docs: Doc[] = []
    const schema = this.app.schemas.get(ctx.project.id)
    for (const h of hits) {
      const doc = readable(h.base)
      if (!doc) continue // the index is ahead of the view, or the caller may not read it: never returned
      noteDoc(doc, ctx.ds) // TES-551 (M3): a hit of a fully private type taints an AI run (src/lib/read-tracker.ts)
      let best: { lang: string; title: string; highlights: { path: string; snippet: string }[]; marks: number } | null = null
      for (const r of rows.get(h.base) ?? []) {
        if (q.filters.langs && !q.filters.langs.includes(r.lang)) continue
        const matcher = this.#matcher(q, r.lang, matched, seen, lexemes)
        const fields = (JSON.parse(r.fields) as { path: string; level: number; text: string }[]).sort((a, b) => a.level - b.level)
        const highlights: { path: string; snippet: string }[] = []
        let marks = 0
        for (const f of fields) {
          const s = snippet(f.text, matcher)
          if (!s) continue
          marks += (s.match(/<mark>/g)?.length ?? 0) * (LEVELS[f.level as 0] ?? 1)
          if (highlights.length < MAX_HIGHLIGHTS && !highlights.some((x) => x.path === f.path)) highlights.push({ path: f.path, snippet: s })
        }
        if (!best || marks > best.marks || (marks === best.marks && r.lang === ctx.project.settings.i18n.defaultLanguage)) best = { lang: r.lang, title: r.title, highlights, marks }
      }
      const t = schema.get(doc._type)
      const lang = best?.lang ?? (typeof doc._lang === 'string' ? doc._lang : ctx.project.settings.i18n.defaultLanguage)
      const hit: SearchHit = { id: h.base, type: doc._type, lang, title: best?.title || documentTitle(t, doc, lang) || h.base, score: Math.round(h.score * 1e6) / 1e6,
        updatedAt: typeof doc._updatedAt === 'string' ? doc._updatedAt : null, highlights: best?.highlights ?? [] }
      // TES-763: the passage that matched, from the stored version the caller reads (cut again when it changed).
      if (input.passages) {
        const stored = raw.get(String(doc._id)) ?? doc
        const p = passages(this.app).best(passages(this.app).ensure(ctx.project, ctx.ds, stored), this.#matcher(q, lang, matched, seen, lexemes), lang)
        if (p) hit.passage = { key: p.passage.key, path: p.passage.path, heading: p.passage.heading, lang: p.passage.lang, start: p.passage.start, end: p.passage.end, rev: p.passage.rev, snippet: p.snippet, text: p.passage.text }
      }
      out.push(hit)
      docs.push(doc)
    }
    if (input.projection) {
      const projected = this.app.content.evaluateEach(ctx, perspective, `@${input.projection.trim()}`, input.params ?? {}, docs, budget, view)
      out.forEach((h, i) => { h.document = projected[i] })
    }
    const corrections = [...seen.entries()].filter(([, m]) => m.size).map(([word, m]) => ({ word, matches: [...m].sort() }))
    return { hits: out, corrections }
  }

  /**
   * Does a word of a row match the query (for highlights)? As the engines match: the word or (the last word) a word
   * that starts with it; the English stem as a word in any row, and as the stem of a word in English rows; on
   * Postgres, words that start with the lexeme the row's language makes of the query word; typo alternatives (which
   * it records). Words inside words for the substring step.
   */
  #matcher(q: EngineQuery, lang: string, matched: SearchAnswer['matched'], seen: Map<string, Set<string>>, lexemes: Map<string, string[]> | null): WordMatcher {
    const english = stemsEnglish(lang)
    return (w) => q.tokens.some((t) => {
      if (matched === 'substring') return [...t.text].length >= 3 && w.includes(t.text)
      if (t.prefix ? w.startsWith(t.text) : w === t.text) return true
      if (t.stem && (w === t.stem || (english && stem(w) === t.stem))) return true
      const lex = lexemes?.get(`${lang}\u0000${t.raw}`)
      if (lex?.some((l) => [...l].length >= 3 && w.startsWith(l))) return true
      if (t.alts.includes(w)) { (seen.get(t.raw) ?? seen.set(t.raw, new Set()).get(t.raw)!).add(w); return true }
      return false
    })
  }

  #facets(ctx: Ctx, view: DatasetView, q: EngineQuery | null, candidates: Candidate[] | null, names: FacetName[], cap?: number, candidatesCapped = false): Partial<Record<FacetName, FacetAnswer[]>> {
    const out: Partial<Record<FacetName, FacetAnswer[]>> = {}
    const settings = ctx.project.settings
    const schema = this.app.schemas.get(ctx.project.id)
    const lang = settings.i18n.defaultLanguage
    for (const name of names) {
      let values: { value: string; count: number; capped?: boolean }[] = []
      let list: { type: string; langs: string[]; sites: string[] | null; terms: string[] }[] | null = null
      let lowerBound = false
      if (q && candidates) {
        // A GROQ filter, or a search while the index is built: counted over the matches kept (the facet's own filter included).
        list = candidates
        lowerBound = candidatesCapped
      } else if (q && cap !== undefined) {
        // Capped callers: the first cap + 1 matching documents (rows unranked, the facet's own filter left out), no more.
        const byBase = new Map<string, { type: string; langs: string[]; sites: string[] | null; terms: string[] }>()
        for (const r of this.engine.sample(q, (cap + 1) * Math.max(1, q.languages.length), name)) {
          const c = byBase.get(r.base)
          if (c) { if (!c.langs.includes(r.lang)) c.langs.push(r.lang); continue }
          if (byBase.size > cap) { lowerBound = true; break }
          byBase.set(r.base, { type: r.type, langs: [r.lang], sites: r.sites, terms: r.terms })
        }
        if (byBase.size > cap) { lowerBound = true; byBase.delete([...byBase.keys()].at(-1)!) }
        list = [...byBase.values()]
      }
      if (q && list) {
        const counts = new Map<string, number>()
        const add = (v: string) => counts.set(v, (counts.get(v) ?? 0) + 1)
        for (const c of list) {
          if (name === 'type') add(c.type)
          else if (name === 'language') for (const l of new Set(c.langs)) add(l)
          else if (name === 'site') for (const s of c.sites ?? (settings.sites ?? []).map((x) => x.id)) add(s)
          else for (const t of c.terms) add(t)
        }
        values = [...counts].map(([value, count]) => ({ value, count, ...(lowerBound ? { capped: true } : {}) })).sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1)).slice(0, 50)
      } else if (q) {
        values = this.engine.facet(q, name, 50)
        if (name === 'site') {
          const shared = this.engine.sharedCount(q)
          const scoped = new Map(values.map((v) => [v.value, v.count]))
          values = (settings.sites ?? []).map((s) => ({ value: s.id, count: (scoped.get(s.id) ?? 0) + shared })).filter((v) => v.count > 0).sort((a, b) => b.count - a.count)
        }
      }
      out[name] = values.map((v) => {
        let title: string | undefined
        if (name === 'type') title = schema.get(v.value)?.title ?? v.value
        else if (name === 'language') title = settings.i18n.languages.find((l) => l.id === v.value)?.title
        else if (name === 'site') title = settings.sites?.find((s) => s.id === v.value)?.name
        else {
          // A term's title only when the caller may read the term.
          const term = view.byId(v.value)
          title = term ? documentTitle(schema.get(term._type), term, lang) || undefined : undefined
        }
        return { ...v, ...(title ? { title } : {}) }
      })
    }
    return out
  }
}

// ------------------------------------------------------------------------------------------------ input

const list = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null
  if (!arr || !arr.every((x) => typeof x === 'string')) throw badRequest(`${name} must be a list of strings (or comma-separated)`, { [name]: v })
  const out = arr.map((x) => x.trim()).filter(Boolean)
  return out.length ? out.slice(0, 100) : undefined
}

/** A search request from query parameters (strings, comma lists) or a JSON body (arrays). */
export function readSearchInput(raw: Record<string, unknown>): SearchInput {
  const q = raw.q ?? raw.query
  if (typeof q !== 'string') throw new SepareError(400, 'bad_request', 'q is required: the text to search for', { hint: 'Example: GET /p/<project>/v1/search/production?q=hello+world' })
  if (q.length > MAX_QUERY_CHARS) throw badRequest(`q is longer than ${MAX_QUERY_CHARS} characters`, { length: q.length, max: MAX_QUERY_CHARS }, 'Search for a few words; use filter for conditions')
  const perspective = raw.perspective === undefined || raw.perspective === '' ? undefined : raw.perspective
  if (perspective !== undefined && perspective !== 'published' && perspective !== 'drafts') {
    throw new SepareError(400, 'bad_request', `Search reads the published or the drafts perspective, not "${String(perspective)}"`, { hint: 'Pass perspective=published (the default) or perspective=drafts (needs a token with content:read)' })
  }
  const visibility = raw.visibility === undefined || raw.visibility === '' ? undefined : raw.visibility
  if (visibility !== undefined && visibility !== 'public') throw badRequest(`visibility must be "public" (or left out), not "${String(visibility)}"`, { visibility }, 'visibility=public searches public documents only, whatever the token may read')
  const facets = list(raw.facets, 'facets') as FacetName[] | undefined
  for (const f of facets ?? []) if (!FACETS.includes(f)) throw badRequest(`Unknown facet "${f}"`, { facet: f, facets: FACETS }, `Facets: ${FACETS.join(', ')}`)
  const str = (v: unknown, name: string) => {
    if (v === undefined || v === null || v === '') return undefined
    if (typeof v !== 'string') throw badRequest(`${name} must be a string`, { [name]: v })
    return v
  }
  const expr = (v: unknown, name: string) => {
    const s = str(v, name)
    if (s !== undefined && s.length > MAX_EXPRESSION_CHARS) throw badRequest(`${name} is longer than ${MAX_EXPRESSION_CHARS} characters`, { length: s.length, max: MAX_EXPRESSION_CHARS }, 'Pass long lists as params ($name) instead of writing them into the expression')
    return s
  }
  let params = raw.params
  if (typeof params === 'string') { try { params = JSON.parse(params) } catch { throw badRequest('params must be a JSON object', { params }) } }
  if (params !== undefined && !isObj(params)) throw badRequest('params must be an object of GROQ parameters', { params })
  const typos = raw.typos === undefined || raw.typos === '' ? undefined : raw.typos === true || raw.typos === 'true' || raw.typos === '1' ? true : raw.typos === false || raw.typos === 'false' || raw.typos === '0' ? false : (() => { throw badRequest('typos must be true or false', { typos: raw.typos }) })()
  const passagesFlag = raw.passages === undefined || raw.passages === '' ? undefined : raw.passages === true || raw.passages === 'true' || raw.passages === '1' ? true : raw.passages === false || raw.passages === 'false' || raw.passages === '0' ? false : (() => { throw badRequest('passages must be true or false', { passages: raw.passages }) })()
  const projection = expr(raw.projection, 'projection')
  if (projection !== undefined && !projection.trim().startsWith('{')) throw badRequest('projection must be a GROQ projection in braces', { projection }, 'Example: {_id, title, "slug": slug.current}')
  return {
    q, types: list(raw.types ?? raw.type, 'types'), languages: list(raw.languages ?? raw.language, 'languages'), site: str(raw.site, 'site'), terms: list(raw.terms, 'terms'),
    perspective: perspective as SearchInput['perspective'], visibility: visibility as SearchInput['visibility'], facets, filter: expr(raw.filter, 'filter'), projection, params: params as Obj | undefined, typos,
    ...(passagesFlag ? { passages: true } : {}),
    ...readDateInput(raw),
    page: raw.page, pageSize: raw.pageSize, sort: raw.sort, order: raw.order,
  }
}

/**
 * Wire the index to the app (App constructor): the commit listener (every write, quiet ones included, inside the
 * transaction), the store generation before each commit (so the listener knows the index was current), purged
 * history (its words leave the text index) and dropped datasets.
 */
export function installSearch(app: App) {
  const svc = search(app)
  app.store.hooks.beforeCommit.add('search', (ds, w) => { svc.before.set(w, app.store.generation(ds)) })
  app.content.listen({ name: 'search', drafts: true, quiet: true, inTransaction: true, run: (ctx, w) => svc.onCommit(ctx, w) })
  app.store.hooks.afterPurge.add('search', () => svc.purged())
  app.store.hooks.afterDrop.add('search', (ds) => { try { svc.forget(ds) } catch (e) { console.error('[separe] search index cleanup failed', e) } })
}

export { fold }

/** TES-664: the GROQ condition and parameters of `date` (a range on one field), or null. */
export function dateFilter(input: SearchInput): { expr: string; params: Obj } | null {
  const d = input.date
  if (!d || (!d.from && !d.before)) return null
  const parts: string[] = [`defined(${d.field})`], params: Obj = {}
  if (d.from) { parts.push(`dateTime(${d.field}) >= $separeDateFrom`); params.separeDateFrom = d.from }
  if (d.before) { parts.push(`dateTime(${d.field}) < $separeDateBefore`); params.separeDateBefore = d.before }
  return { expr: parts.join(' && '), params }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/
/** A field path a date range may name: `publishedAt`, `_createdAt`, `event.start`. */
const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/

/**
 * TES-664: one bound of a range as an ISO instant. A date (2026-01-31) is its UTC midnight as a start, and the next
 * day's midnight as an end (the day counts in full); a datetime with a zone is itself as a start, and the next
 * millisecond as an end (inclusive). Anything else is a 400 with an example.
 */
export function readBound(v: unknown, name: string, end: boolean): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const bad = () => badRequest(`${name} must be a date (2026-01-31) or a datetime with a zone (2026-01-31T09:00:00Z)`, { [name]: v }, `Example: ${name}=2026-01-31`)
  if (typeof v !== 'string') throw bad()
  const s = v.trim()
  if (DAY.test(s)) {
    const t = Date.parse(`${s}T00:00:00.000Z`)
    if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw bad()
    return new Date(end ? t + 86_400_000 : t).toISOString()
  }
  if (!INSTANT.test(s)) throw bad()
  const t = Date.parse(s)
  if (Number.isNaN(t)) throw bad()
  return new Date(end ? t + 1 : t).toISOString()
}

/** TES-664: `<prefix>From` and `<prefix>To` of a request as a range (null when neither is set); a range that ends before it starts is a 400. */
export function readRange(raw: Record<string, unknown>, prefix: string): DateRange | null {
  const from = readBound(raw[`${prefix}From`], `${prefix}From`, false), before = readBound(raw[`${prefix}To`], `${prefix}To`, true)
  if (!from && !before) return null
  if (from && before && before <= from) throw badRequest(`${prefix}To is before ${prefix}From`, { [`${prefix}From`]: raw[`${prefix}From`], [`${prefix}To`]: raw[`${prefix}To`] }, `Swap the two values, or leave one out for an open range`)
  return { ...(from ? { from } : {}), ...(before ? { before } : {}) }
}

/** TES-664: the date range of a request: `dateField` with `dateFrom`/`dateTo`; _updatedAt goes to the index's own column. */
export function readDateInput(raw: Record<string, unknown>): Pick<SearchInput, 'updated' | 'date'> {
  const updated = readRange(raw, 'updated')
  const range = readRange(raw, 'date')
  const field = raw.dateField === undefined || raw.dateField === '' ? undefined : raw.dateField
  if (field !== undefined && (typeof field !== 'string' || !FIELD_PATH.test(field))) {
    throw badRequest('dateField must be a field path such as publishedAt, _createdAt or event.start', { dateField: field }, 'Name a date or datetime field of the documents')
  }
  if (range && !field) throw badRequest('dateFrom and dateTo need dateField: the field the range applies to', { dateFrom: raw.dateFrom, dateTo: raw.dateTo }, 'Add dateField=publishedAt (or another date field), or use updatedFrom/updatedTo for the last change')
  if (field && !range) throw badRequest('dateField needs dateFrom, dateTo or both', { dateField: field }, `Example: dateField=${field}&dateFrom=2026-01-01&dateTo=2026-01-31`)
  if (field === '_updatedAt' && range) {
    if (updated) throw badRequest('Pass the range of _updatedAt once: updatedFrom/updatedTo, or dateField=_updatedAt', {}, 'Use updatedFrom and updatedTo')
    return { updated: range }
  }
  return { ...(updated ? { updated } : {}), ...(range && field ? { date: { ...range, field } } : {}) }
}

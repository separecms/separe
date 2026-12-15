// TES-432: the Postgres search engine. search_docs (000_baseline.sql) keeps, per document version and language, a
// weighted tsvector built with the language's text search configuration (stemming, stop words) plus a `simple` vector
// of the folded words (prefixes and words without accents), and in `grams` the folded text of the weighted fields
// (levels A–C, not rich text) for pg_trgm (words inside words).
//
// pg_trgm is optional: the server creates it at start when it may (CREATE EXTENSION … SCHEMA public) and adds trigram
// indexes on search_docs.grams and search_terms.term (prepare). Without it, typo tolerance finds candidates by their
// first letters and length, words inside words are not found, and `separe doctor` warns (check "search").
//
// Rows go in with one INSERT … SELECT FROM jsonb_to_recordset per chunk: Postgres builds each tsvector once, and a
// chunk is one statement instead of one per row.
import { rowWords, type IndexRow, type RowFacts } from './extract.ts'
import type { PgDatabase } from '../store/postgres/db.ts'
import { baseLanguage, fold } from './text.ts'
import { runBatch, runQueued } from '../store/sqlite/db.ts'
import type { DatabaseSync } from 'node:sqlite'
import { SepareError } from '../lib/errors.ts'
import { quoteIdent } from '../store/sql.ts'
import { ADOPT, UPDATE, updateParams, filterSql, likeWord, orderSql, storedSql, storedRow, factsJson, isPub, candidateSql, LIKE_ESCAPE, STALE_REV,
  type Candidate, type EngineFeatures, type EngineQuery, type FacetName, type FacetValue, type Hit, type IndexState, type IndexWrite, type SearchEngine, type StoredRow, type TermDelta } from './engine.ts'

/** Postgres text search configurations by primary language subtag (those the server has are used; others: simple). */
const CONFIGS: Record<string, string> = {
  ar: 'arabic', hy: 'armenian', eu: 'basque', ca: 'catalan', da: 'danish', nl: 'dutch', en: 'english', fi: 'finnish', fr: 'french', de: 'german',
  el: 'greek', hi: 'hindi', hu: 'hungarian', id: 'indonesian', ga: 'irish', it: 'italian', lt: 'lithuanian', ne: 'nepali', no: 'norwegian', nb: 'norwegian',
  nn: 'norwegian', pt: 'portuguese', ro: 'romanian', ru: 'russian', sr: 'serbian', es: 'spanish', sv: 'swedish', ta: 'tamil', tr: 'turkish', yi: 'yiddish',
}
/** ts_rank weights of the levels D, C, B, A (the same 1 : 2 : 5 : 10 as SQLite's bm25 column weights). */
const RANK_WEIGHTS = "'{0.1, 0.2, 0.5, 1.0}'"
const LEVEL_LETTERS = ['A', 'B', 'C', 'D']
const IN_CHUNK = 200
/** Characters of row text per INSERT statement (a chunk of a catch-up is a few of them). */
const STATEMENT_CHARS = 2_000_000
/**
 * Characters of a row's text that go into its tsvector: Postgres refuses a tsvector over 1 MB, and a long text of
 * words that each appear once (an inventory, a log) comes close. The rest of the text is still stored and highlighted.
 */
const VECTOR_CHARS = 120_000
const contains = (col: string, ph: string) => `EXISTS (SELECT 1 FROM jsonb_array_elements_text(${col}::jsonb) AS j(value) WHERE j.value IN (${ph}))`
/** A quoted tsquery lexeme: the parser reads it as one word, whatever characters it has. */
const lexeme = (w: string, prefix: boolean) => `'${w.replace(/'/g, "''")}'${prefix ? ':*' : ''}`

/** Numbered placeholders (?1, ?2 …), so one value can be used twice in a statement (the dialect turns them into $n). */
class Params {
  values: unknown[] = []
  add(v: unknown): string { this.values.push(v); return `?${this.values.length}` }
  /** SQL with plain `?` placeholders and their values, renumbered into this list. */
  inline(sql: string, params: unknown[]): string { let i = 0; return sql.replace(/\?(?!\d)/g, () => this.add(params[i++])) }
}

const INSERT_DOCS = `INSERT INTO search_docs (dataset_id, id, lang, base_id, is_draft, type, private, pub, sites, terms, title, rev, updated_at, config, grams, tsv)
  SELECT ?, r.id, r.lang, r.base, r.draft, r.type, r.private, r.pub, r.sites, r.terms, r.title, r.rev, r.updated, r.config,
    concat_ws(chr(10), NULLIF(COALESCE(r.fa, r.a), ''), NULLIF(COALESCE(r.fb, r.b), ''), NULLIF(COALESCE(r.fc, r.c), '')),
    ${LEVEL_LETTERS.map((l) => { const c = l.toLowerCase(); return `setweight(to_tsvector(r.config::regconfig, COALESCE(r.v${c}, r.${c}, '')), '${l}') || setweight(to_tsvector('simple', COALESCE(r.f${c}, r.v${c}, r.${c}, '')), '${l}')` }).join(' || ')}
  FROM jsonb_to_recordset(?::jsonb) AS r(id text, lang text, base text, draft bigint, type text, private bigint, pub bigint, sites text, terms text, title text, rev text, updated text,
    config text, a text, b text, c text, d text, fa text, fb text, fc text, fd text, va text, vb text, vc text, vd text)`
const INSERT_TEXT = 'INSERT INTO search_text (dataset_id, id, lang, fields, words) SELECT ?, r.id, r.lang, r.fields, r.words FROM jsonb_to_recordset(?::jsonb) AS r(id text, lang text, fields text, words text)'

export class PostgresSearchEngine implements SearchEngine {
  readonly kind = 'postgres' as const
  db: PgDatabase
  /** The text search configurations the server has. */
  #configs = new Set<string>(['simple'])
  /** The schema of pg_trgm, or null without it. */
  #trgm: string | null = null
  #degraded: string | null = null
  #prepared = false
  #reading = false

  constructor(db: PgDatabase) {
    this.db = db
    // Reads only: what the server has. Creating pg_trgm and its indexes is prepare()'s (once, at start).
    try { for (const r of this.db.prepare('SELECT cfgname AS name FROM pg_ts_config').all() as { name: string }[]) this.#configs.add(r.name) } catch { /* keep simple */ }
    try {
      this.#trgm = this.#installed()
      if (!this.#trgm) this.#degraded = 'pg_trgm is not installed yet (the server creates it at start when its role may)'
    } catch (e) { this.#degraded = `pg_trgm could not be checked: ${(e as Error).message}` }
  }

  #installed(): string | null {
    return (this.db.prepare("SELECT n.nspname AS ns FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm'").get() as { ns?: string } | undefined)?.ns ?? null
  }

  /**
   * Outside any transaction (DDL), once per process: pg_trgm (created when allowed) and its indexes, built
   * CONCURRENTLY so writers of other processes are not blocked; an index a failed build left invalid is built again.
   */
  prepare() {
    if (this.#prepared || this.db.isTransaction) return
    this.#prepared = true
    try {
      let ns = this.#installed()
      if (!ns) {
        const available = !!this.db.prepare("SELECT 1 AS one FROM pg_available_extensions WHERE name = 'pg_trgm'").get()
        const publicSchema = !!this.db.prepare("SELECT 1 AS one FROM pg_namespace WHERE nspname = 'public'").get()
        if (!available) this.#degraded = 'The pg_trgm extension is not installed on the Postgres server (it ships with Postgres as a contrib module)'
        else if (!publicSchema) this.#degraded = 'pg_trgm is not installed and the database has no public schema to create it in'
        else {
          try { this.db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public') } catch (e) {
            // Another process may have created it at the same moment; otherwise the role may not.
            ns = this.#installed()
            if (!ns) this.#degraded = `pg_trgm could not be created: ${(e as Error).message}`
          }
          ns ??= this.#installed()
        }
      }
      if (!ns) return
      this.#trgm = ns
      this.#degraded = null
      for (const [name, table, col] of [['search_docs_grams', 'search_docs', 'grams'], ['search_terms_trgm', 'search_terms', 'term']]) {
        try {
          const st = this.db.prepare('SELECT i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = ? AND c.relnamespace = current_schema()::regnamespace').get(name) as { valid?: boolean } | undefined
          if (st && st.valid) continue
          if (st) this.db.exec(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`)
          this.db.exec(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON ${table} USING gin (${col} ${quoteIdent(ns)}.gin_trgm_ops)`)
        } catch (e) { console.warn(`[separe] search: the trigram index ${name} could not be built: ${(e as Error).message}`) }
      }
    } catch (e) { this.#degraded = `pg_trgm could not be checked: ${(e as Error).message}` }
  }

  features(): EngineFeatures { return { stemming: 'per-language', fuzzy: this.#trgm ? 'trigram' : 'basic', substring: !!this.#trgm, degraded: this.#degraded } }

  /** The text search configuration of a language (simple when Postgres has none for it). */
  configOf(lang: string): string {
    const c = CONFIGS[baseLanguage(lang)]
    return c && this.#configs.has(c) ? c : 'simple'
  }

  /** Index writers of one dataset take turns (a user's save and a rebuild chunk of another process never collide). */
  lock(datasetId: string) {
    runQueued(this.db as unknown as DatabaseSync, [['SELECT pg_advisory_xact_lock(hashtext(?))', [`separe.search:${datasetId}`]]])
  }

  stored(datasetId: string, ids: string[]): StoredRow[] {
    const out: StoredRow[] = []
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const part = ids.slice(i, i + IN_CHUNK)
      for (const r of this.db.prepare(storedSql(part.length)).all(datasetId, ...part) as Record<string, unknown>[]) out.push(storedRow(r))
    }
    return out
  }

  write(datasetId: string, w: IndexWrite) { this.#send(this.#items(datasetId, w)) }

  /**
   * A commit's write, sent with the commit's own statements in one round trip: the stored rows' words leave
   * search_terms in SQL (a word at 0 is removed), then the rows are replaced and the new rows' words counted.
   */
  replace(datasetId: string, ids: string[], rows: IndexRow[], _terms: TermDelta[]) {
    // One call of separe_search_replace (000_baseline.sql) per part of about STATEMENT_CHARS, the rows of an id in the
    // part of the id. It catches its own errors (the rows stay stale, the generation moves on), so it can be queued.
    const byId = new Map<string, IndexRow[]>()
    for (const r of rows) (byId.get(r.id) ?? byId.set(r.id, []).get(r.id)!).push(r)
    const items: [string, unknown[]][] = []
    let part: { ids: string[]; docs: unknown[]; text: unknown[]; terms: Map<string, TermDelta> } = { ids: [], docs: [], text: [], terms: new Map() }
    let chars = 0
    const flush = () => {
      if (!part.ids.length) return
      items.push(['SELECT separe_search_replace(?, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb)', [datasetId, JSON.stringify(part.ids), JSON.stringify(part.docs), JSON.stringify(part.text), JSON.stringify([...part.terms.values()].sort((a, b) => (a.term < b.term ? -1 : 1)))]])
      part = { ids: [], docs: [], text: [], terms: new Map() }
      chars = 0
    }
    for (const id of ids) {
      part.ids.push(id)
      for (const r of byId.get(id) ?? []) {
        const row = this.#row(r)
        part.docs.push(row.doc)
        part.text.push({ id: r.id, lang: r.lang, fields: JSON.stringify(r.fields), words: JSON.stringify(r.words ?? rowWords(r.fields)) })
        chars += row.chars
        for (const t of r.words ?? rowWords(r.fields)) { const c = part.terms.get(t) ?? { term: t, total: 0, public: 0 }; c.total++; if (isPub(r)) c.public++; part.terms.set(t, c) }
      }
      if (chars >= STATEMENT_CHARS) flush()
    }
    flush()
    runQueued(this.db as unknown as DatabaseSync, items)
  }

  // Sent now, not with the commit: a failure is the caller's to catch (the content write must not fail with it).
  #send(items: [string, unknown[]][]) { if (items.length) runBatch(this.db as unknown as DatabaseSync, items) }

  #items(datasetId: string, w: IndexWrite): [string, unknown[]][] {
    const items: [string, unknown[]][] = []
    for (let i = 0; i < w.remove.length; i += IN_CHUNK) {
      const part = w.remove.slice(i, i + IN_CHUNK)
      items.push([`DELETE FROM search_docs WHERE dataset_id = ? AND id IN (${part.map(() => '?').join(',')})`, [datasetId, ...part]])
    }
    for (const u of w.update) items.push([UPDATE, updateParams(datasetId, u.from, u.row)])
    let docs: unknown[] = [], text: unknown[] = [], chars = 0
    const flush = () => {
      if (!docs.length) return
      items.push([INSERT_DOCS, [datasetId, JSON.stringify(docs)]], [INSERT_TEXT, [datasetId, JSON.stringify(text)]])
      docs = []; text = []; chars = 0
    }
    for (const r of w.insert) {
      const row = this.#row(r)
      docs.push(row.doc)
      text.push({ id: r.id, lang: r.lang, fields: JSON.stringify(r.fields), words: JSON.stringify(r.words ?? rowWords(r.fields)) })
      chars += row.chars
      if (chars >= STATEMENT_CHARS) flush()
    }
    flush()
    if (w.terms.length) {
      const json = JSON.stringify(w.terms)
      items.push([`INSERT INTO search_terms (dataset_id, term, total, public) SELECT ?, j.term, j.total, j.public FROM jsonb_to_recordset(?::jsonb) AS j(term text, total bigint, public bigint)
        ON CONFLICT (dataset_id, term) DO UPDATE SET total = search_terms.total + excluded.total, public = search_terms.public + excluded.public`, [datasetId, json]])
      // Only words whose count went down can reach 0 (a catch-up of new documents only adds).
      const down = w.terms.filter((t) => t.total < 0).map((t) => ({ term: t.term }))
      if (down.length) items.push(['DELETE FROM search_terms WHERE dataset_id = ? AND total <= 0 AND term IN (SELECT j.term FROM jsonb_to_recordset(?::jsonb) AS j(term text))', [datasetId, JSON.stringify(down)]])
    }
    return items
  }

  /** One row of INSERT_DOCS: the text by level, folded where folding changes it, cut to VECTOR_CHARS for the tsvector. */
  #row(r: IndexRow): { doc: Record<string, unknown>; chars: number } {
    const level = ['', '', '', '']
    for (const f of r.fields) level[f.level] += (level[f.level] ? '\n' : '') + f.text
    const doc: Record<string, unknown> = { id: r.id, lang: r.lang, base: r.base, draft: r.draft ? 1 : 0, type: r.type, private: r.private ? 1 : 0, pub: isPub(r) ? 1 : 0,
      sites: r.sites ? JSON.stringify(r.sites) : null, terms: r.terms.length ? JSON.stringify(r.terms) : null, title: r.title, rev: r.rev, updated: r.updatedAt, config: this.configOf(r.lang) }
    let left = VECTOR_CHARS
    let chars = 0
    level.forEach((text, i) => {
      const c = 'abcd'[i]
      const f = fold(text)
      doc[c] = text
      if (f !== text) doc[`f${c}`] = f
      chars += text.length + (f !== text ? f.length : 0)
      // The tsvector gets the first VECTOR_CHARS characters of the row (the weighted levels first).
      if (text.length > left) { doc[`v${c}`] = text.slice(0, Math.max(0, left)); if (f !== text) doc[`f${c}`] = f.slice(0, Math.max(0, left)) }
      left -= text.length
    })
    return { doc, chars }
  }

  setFacts(datasetId: string, facts: RowFacts[], stale: boolean) {
    if (!facts.length) return
    runBatch(this.db as unknown as DatabaseSync, [[`UPDATE search_docs SET private = j.private, type = j.type, sites = j.sites, terms = j.terms${stale ? `, rev = '${STALE_REV}'` : ''}
      FROM jsonb_to_recordset(?::jsonb) AS j(id text, private bigint, type text, sites text, terms text) WHERE search_docs.dataset_id = ? AND search_docs.id = j.id`, [JSON.stringify(facts.map(factsJson)), datasetId]]])
  }

  markGone(datasetId: string, ids: string[]) {
    if (ids.length) runBatch(this.db as unknown as DatabaseSync, [[`UPDATE search_docs SET gone = 1, rev = '${STALE_REV}' WHERE dataset_id = ? AND id IN (SELECT jsonb_array_elements_text(?::jsonb))`, [datasetId, JSON.stringify(ids)]]])
  }

  markStale(datasetId: string, ids: string[]) {
    if (ids.length) runBatch(this.db as unknown as DatabaseSync, [[`UPDATE search_docs SET rev = '${STALE_REV}' WHERE dataset_id = ? AND id IN (SELECT jsonb_array_elements_text(?::jsonb))`, [datasetId, JSON.stringify(ids)]]])
  }

  facts(datasetId: string) {
    return new Map((this.db.prepare('SELECT id, MAX(private) AS private, MIN(type) AS type, MAX(gone) AS gone FROM search_docs WHERE dataset_id = ? GROUP BY id').all(datasetId) as { id: string; private: number; type: string; gone: number }[])
      .map((r) => [r.id, { private: Number(r.private) === 1, type: r.type, gone: Number(r.gone) === 1 }]))
  }

  analyze() {
    try { this.db.exec('ANALYZE search_docs, search_text, search_terms') } catch (e) { console.warn(`[separe] ANALYZE of the search tables failed: ${(e as Error).message}`) }
  }

  /** Postgres removes deleted rows with (auto)vacuum; nothing to merge here. */
  optimizeStep() { return false }
  mergeStep() { return false }

  clear(datasetId: string) { runQueued(this.db as unknown as DatabaseSync, ['search_text', 'search_docs', 'search_terms', 'search_state'].map((t) => [`DELETE FROM ${t} WHERE dataset_id = ?`, [datasetId]] as [string, unknown[]])) }

  indexed(datasetId: string): Map<string, string> {
    return new Map((this.db.prepare('SELECT id, MIN(rev) AS rev FROM search_docs WHERE dataset_id = ? GROUP BY id').all(datasetId) as { id: string; rev: string }[]).map((r) => [r.id, r.rev]))
  }

  state(datasetId: string): IndexState | null {
    const r = this.db.prepare('SELECT signature, documents, built_at, generation FROM search_state WHERE dataset_id = ?').get(datasetId) as { signature: string | null; documents: number | null; built_at: string | null; generation: number } | undefined
    return r ? { signature: r.signature ?? null, documents: r.documents === null ? null : Number(r.documents), builtAt: r.built_at ?? null, generation: Number(r.generation) } : null
  }

  setState(datasetId: string, s: { signature: string; documents: number; builtAt: string }) {
    runBatch(this.db as unknown as DatabaseSync, [[`INSERT INTO search_state (dataset_id, signature, documents, built_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (dataset_id) DO UPDATE SET signature = excluded.signature, documents = excluded.documents, built_at = excluded.built_at`, [datasetId, s.signature, s.documents, s.builtAt]]])
  }

  adopt(datasetId: string, signature: string) { runQueued(this.db as unknown as DatabaseSync, [[ADOPT, [datasetId, signature, new Date().toISOString(), datasetId]]]) }

  bump(datasetId: string): number {
    const r = this.db.prepare('INSERT INTO search_state (dataset_id, generation) VALUES (?, 1) ON CONFLICT (dataset_id) DO UPDATE SET generation = search_state.generation + 1 RETURNING generation').get(datasetId) as { generation: number }
    return Number(r.generation)
  }

  rows(datasetId: string, bases: string[], perspective: 'published' | 'drafts') {
    const out: { base: string; id: string; lang: string; title: string; rev: string; fields: string }[] = []
    for (let i = 0; i < bases.length; i += IN_CHUNK) {
      const part = bases.slice(i, i + IN_CHUNK)
      const ids = perspective === 'published' ? part : [...part, ...part.map((b) => `drafts.${b}`)]
      const rows = this.db.prepare(`SELECT d.base_id AS base, d.id, d.is_draft AS draft, d.lang, d.title, d.rev, t.fields FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang WHERE d.dataset_id = ? AND d.gone = 0 AND d.id IN (${ids.map(() => '?').join(',')})`)
        .all(datasetId, ...ids) as { base: string; id: string; draft: number; lang: string; title: string; rev: string; fields: string }[]
      out.push(...rows.filter((r, _, all) => perspective === 'published' || Number(r.draft) === 1 || !all.some((x) => x.base === r.base && Number(x.draft) === 1)))
    }
    return out
  }

  /**
   * The reads of one search in one transaction, with the text index preferred over a scan of the table: the planner
   * prices a prefix query on the GIN index high and a sequential scan low (it does not count reading every row's
   * tsvector out of TOAST), and picked the scan, 20 to 30 times slower. `enable_seqscan = off` is local to this
   * transaction. A query Postgres cannot parse (a safety net: the words are quoted lexemes) is a 400, not a 500.
   */
  read<T>(fn: () => T): T {
    if (this.#reading || this.db.isTransaction) return fn()
    this.db.exec('BEGIN')
    this.#reading = true
    try {
      runQueued(this.db as unknown as DatabaseSync, [['SET LOCAL enable_seqscan = off', []]])
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      try { this.db.exec('ROLLBACK') } catch { /* connection lost */ }
      if ((e as { code?: string }).code === '42601' || (e as { code?: string }).code === '22P02') {
        throw new SepareError(400, 'bad_request', 'The search words could not be read', { hint: 'Search for words (letters and digits); punctuation is ignored' })
      }
      throw e
    } finally { this.#reading = false }
  }

  #all(s: { sql: string; params: unknown[] }) { return this.read(() => this.db.prepare(s.sql).all(...(s.params as never[]))) as Record<string, unknown>[] }

  /** The configurations the rows of the query can have: those of its languages (a language filter narrows them). */
  #configsFor(q: EngineQuery): string[] { return [...new Set((q.filters.langs ?? q.languages).map((l) => this.configOf(l)))] }

  /**
   * The match condition and the score expression (higher is better), with their parameters in `p`. The score is a
   * function: a statement that does not rank (a count) must not hold parameters it never uses.
   */
  #match(q: EngineQuery, p: Params): { from?: string; where: string; score: () => string } | null {
    if (q.mode === 'substring') {
      const grams = q.tokens.filter((t) => [...t.text].length >= 3)
      if (!grams.length || !this.#trgm) return null
      const where = grams.map((t) => `d.grams LIKE ${p.add(likeWord(t.text))} ${LIKE_ESCAPE}`).join(' AND ')
      const ns = quoteIdent(this.#trgm)
      return { where, score: () => `${ns}.word_similarity(${p.add(grams.map((t) => t.text).join(' '))}, d.grams)` }
    }
    if (!q.tokens.length || !(q.filters.langs ?? q.languages).length) return null
    const queries = this.#configsFor(q).map((c) => {
      // The configuration twice: as a regconfig for to_tsquery and as text to compare with d.config.
      const cfg = p.add(c)
      const name = p.add(c)
      const terms = q.tokens.map((t) => {
        const parts = [`to_tsquery(${cfg}::regconfig, ${p.add(lexeme(t.raw, t.prefix))})`, `to_tsquery('simple', ${p.add(lexeme(t.text, t.prefix))})`]
        for (const a of t.alts) parts.push(`to_tsquery('simple', ${p.add(lexeme(a, false))})`)
        return `(${parts.join(' || ')})`
      })
      return { name, query: terms.join(' && ') }
    })
    const match = (x: { name: string; query: string }) => `d.config = ${x.name}::text AND d.tsv @@ (${x.query})`
    const score = () => `CASE d.config ${queries.map((x) => `WHEN ${x.name}::text THEN ts_rank(${RANK_WEIGHTS}, d.tsv, ${x.query}, 1)`).join(' ')} ELSE 0 END`
    if (queries.length === 1) return { where: match(queries[0]), score }
    // TES-738: several configurations are one branch each. As `(config = a AND tsv @@ qa) OR (config = b AND tsv @@ qb)`
    // the index scans were exact, but the heap scan matched every row's tsvector against the query again: most of a
    // count's time for a word that most rows have.
    return { from: `(${queries.map((x) => `SELECT * FROM search_docs d WHERE ${match(x)}`).join(' UNION ALL ')}) AS d`, where: 'TRUE', score }
  }

  #select(q: EngineQuery, cols: (score: () => string) => string, tail: (p: Params) => string, skip?: FacetName, extraFrom = ''): { sql: string; params: unknown[]; p: Params } | null {
    const p = new Params()
    const m = this.#match(q, p)
    if (!m) return null
    const f = filterSql(q.filters, contains, skip, (c) => `${c} NOT IN (SELECT jsonb_array_elements_text(?::jsonb))`)
    const select = cols(m.score)
    const where = `${m.where} AND ${p.inline(f.sql, f.params)}`
    return { sql: `SELECT ${select} FROM ${m.from ?? 'search_docs d'}${extraFrom} WHERE ${where} ${tail(p)}`, params: p.values, p }
  }

  /**
   * A select over the matches ranked one by one before they are grouped (TES-738): `d` has the columns the grouping
   * reads and `d.score`. Ranked inside the grouping, every match's tsvector went through the sort by document (and
   * spilled to disk for a word that most rows have); OFFSET 0 keeps Postgres from folding the subquery back in.
   */
  #ranked(q: EngineQuery, cols: string, tail: (p: Params) => string): { sql: string; params: unknown[] } | null {
    const s = this.#select(q, (score) => `d.base_id, d.updated_at, d.title, d.type, d.lang, d.sites, d.terms, ${score()} AS score`, () => 'OFFSET 0')
    return s && { sql: `SELECT ${cols} FROM (${s.sql}) AS d ${tail(s.p)}`, params: s.p.values }
  }

  hits(q: EngineQuery, limit: number, offset: number): Hit[] {
    const s = this.#ranked(q, 'd.base_id, MAX(d.score) AS score, MAX(d.updated_at) AS updated, lower(MIN(d.title)) AS title_key',
      (p) => `GROUP BY d.base_id ${orderSql(q)} LIMIT ${p.add(limit)} OFFSET ${p.add(offset)}`)
    if (!s) return []
    return this.#all(s).map((r) => ({ base: String(r.base_id), score: Number(r.score) }))
  }

  count(q: EngineQuery, cap?: number): number {
    const s = this.#select(q, () => 'DISTINCT d.base_id', (p) => (cap === undefined ? '' : `LIMIT ${p.add(cap + 1)}`))
    return s ? Number(this.#all({ sql: `SELECT COUNT(*) AS n FROM (${s.sql}) AS c`, params: s.params })[0]?.n ?? 0) : 0
  }

  exists(q: EngineQuery): boolean {
    const s = this.#select(q, () => '1 AS one', () => 'LIMIT 1')
    return !!s && this.#all(s).length > 0
  }

  facet(q: EngineQuery, name: FacetName, limit: number): FacetValue[] {
    const col = name === 'type' ? 'd.type' : name === 'language' ? 'd.lang' : 'j.value'
    const from = name === 'site' ? ', jsonb_array_elements_text(d.sites::jsonb) AS j(value)' : name === 'terms' ? ', jsonb_array_elements_text(d.terms::jsonb) AS j(value)' : ''
    const s = this.#select(q, () => `${col} AS value, COUNT(DISTINCT d.base_id) AS n`, (p) => `GROUP BY ${col} ORDER BY n DESC, value ASC LIMIT ${p.add(limit)}`, name, from)
    if (!s) return []
    return this.#all(s).map((r) => ({ value: String(r.value), count: Number(r.n) }))
  }

  sharedCount(q: EngineQuery): number {
    const s = this.#select(q, () => 'COUNT(DISTINCT d.base_id) AS n', () => 'AND d.sites IS NULL', 'site')
    return s ? Number(this.#all(s)[0]?.n ?? 0) : 0
  }

  sample(q: EngineQuery, rows: number, skip?: FacetName) {
    const s = this.#select(q, () => 'd.base_id, d.type, d.lang, d.sites, d.terms', (p) => `LIMIT ${p.add(rows)}`, skip)
    if (!s) return []
    return this.#all(s).map((r) => ({ base: String(r.base_id), type: String(r.type), lang: String(r.lang), sites: r.sites ? JSON.parse(String(r.sites)) : null, terms: r.terms ? JSON.parse(String(r.terms)) : [] }))
  }

  candidates(q: EngineQuery, max: number): Candidate[] {
    const s = this.#ranked(q, `d.base_id, MAX(d.score) AS score, MAX(d.updated_at) AS updated, lower(MIN(d.title)) AS title_key, MIN(d.type) AS type,
      string_agg(d.lang, ' ') AS langs, MIN(d.sites) AS sites, MIN(d.terms) AS terms`, (p) => `GROUP BY d.base_id ${orderSql(q)} LIMIT ${p.add(max)}`)
    if (!s) return []
    return this.#all(s).map((r) => ({ base: String(r.base_id), score: Number(r.score), type: String(r.type), langs: String(r.langs ?? '').split(' ').filter(Boolean),
      sites: r.sites ? JSON.parse(String(r.sites)) : null, terms: r.terms ? JSON.parse(String(r.terms)) : [] }))
  }

  similar(datasetId: string, word: string, publicOnly: boolean): string[] {
    const c = candidateSql(word)
    const pub = publicOnly ? ' AND public > 0' : ''
    const out = new Set(this.#all({ sql: `SELECT term FROM search_terms WHERE dataset_id = ? AND ${c.sql}${pub} LIMIT 5000`, params: [datasetId, ...c.params] }).map((r) => String(r.term)))
    if (this.#trgm) {
      const ns = quoteIdent(this.#trgm)
      for (const r of this.#all({ sql: `SELECT term FROM search_terms WHERE dataset_id = ? AND term OPERATOR(${ns}.%) ?${pub} ORDER BY ${ns}.similarity(term, ?) DESC LIMIT 50`, params: [datasetId, word, word] })) out.add(String(r.term))
    }
    return [...out]
  }

  /** The lexemes of words in their languages' configurations (to_tsvector), keyed `lang\0word`. */
  lexemes(pairs: { lang: string; word: string }[]): Map<string, string[]> {
    const out = new Map<string, string[]>()
    const todo = pairs.filter((x) => this.configOf(x.lang) !== 'simple')
    if (!todo.length) return out
    const rows = this.#all({ sql: 'SELECT j.lang, j.word, to_tsvector(j.config::regconfig, j.word)::text AS v FROM jsonb_to_recordset(?::jsonb) AS j(lang text, word text, config text)',
      params: [JSON.stringify(todo.map((x) => ({ ...x, config: this.configOf(x.lang) })))] })
    for (const r of rows) out.set(`${r.lang}\u0000${r.word}`, [...String(r.v ?? '').matchAll(/'((?:[^']|'')*)'/g)].map((m) => fold(m[1].replace(/''/g, "'"))))
    return out
  }

  size(datasetId: string) {
    const r = this.db.prepare('SELECT COUNT(*) AS rows, COUNT(DISTINCT id) AS documents FROM search_docs WHERE dataset_id = ? AND gone = 0').get(datasetId) as { rows: number; documents: number } | undefined
    return { rows: Number(r?.rows ?? 0), documents: Number(r?.documents ?? 0) }
  }
}

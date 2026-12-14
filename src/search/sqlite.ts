// TES-432: the SQLite search engine. search_docs holds a row per document version and language (000_baseline.sql);
// two contentless FTS5 tables share its rowid: search_fts (folded words, bm25 over the weight levels a–d, the English
// stems in s and the dataset's token in k) and search_grams (trigrams of the weighted fields, for words inside words).
// A word MATCH starts with the dataset's token, so a search reads, ranks and counts the rows of its own dataset only.
// The trigram table has no token (as trigrams it would be fifteen phrases that every row of the dataset matches): the
// join narrows its matches to the dataset. Triggers delete the FTS rows with the search_docs row, also when a dataset is
// deleted (ON DELETE CASCADE).
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { rowWords, type IndexRow, type RowFacts } from './extract.ts'
import { fold, stem, stemsEnglish, words } from './text.ts'
import { stmt } from '../store/sqlite/db.ts'
import { ADOPT, UPDATE, updateParams, filterSql, orderSql, storedSql, storedRow, factsJson, isPub, candidateSql, STALE_REV,
  type Candidate, type EngineFeatures, type EngineQuery, type FacetName, type FacetValue, type Hit, type IndexState, type IndexWrite, type SearchEngine, type StoredRow, type TermDelta } from './engine.ts'

/** bm25 weights of search_fts's columns a, b, c, d (the weight levels), s (English stems) and k (the dataset token); also its `rank` (000_baseline.sql). */
const BM25 = 'bm25(search_fts, 10, 5, 2, 1, 1, 0)'
const contains = (col: string, ph: string) => `EXISTS (SELECT 1 FROM json_each(${col}) AS j WHERE j.value IN (${ph}))`
const quote = (w: string) => `"${w.replace(/"/g, '""')}"`
const IN_CHUNK = 200
/** Rows per multi-row INSERT (13 parameters each, far below SQLite's limit). */
const ROW_CHUNK = 200

export class SqliteSearchEngine implements SearchEngine {
  readonly kind = 'sqlite' as const
  db: DatabaseSync
  #tokens = new Map<string, string>()
  constructor(db: DatabaseSync) { this.db = db }

  features(): EngineFeatures { return { stemming: 'english', fuzzy: 'basic', substring: true, degraded: null } }
  prepare() { /* the baseline has everything */ }

  /** A word no text has: "d" and 16 hex digits of the dataset id's hash (one token for both tokenizers). */
  datasetToken(datasetId: string): string {
    let t = this.#tokens.get(datasetId)
    if (!t) this.#tokens.set(datasetId, (t = `d${createHash('sha1').update(datasetId).digest('hex').slice(0, 16)}`))
    return t
  }

  lock() { /* one writer at a time: BEGIN IMMEDIATE */ }

  #run(sql: string, ...p: unknown[]) { return stmt(this.db, sql).run(...(p as SQLInputValue[])) }
  #all<T>(sql: string, ...p: unknown[]): T[] { return stmt(this.db, sql).all(...(p as SQLInputValue[])) as T[] }

  stored(datasetId: string, ids: string[]): StoredRow[] {
    const out: StoredRow[] = []
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const part = ids.slice(i, i + IN_CHUNK)
      for (const r of this.db.prepare(storedSql(part.length)).all(datasetId, ...part) as Record<string, unknown>[]) out.push(storedRow(r))
    }
    return out
  }

  write(datasetId: string, w: IndexWrite) {
    for (let i = 0; i < w.remove.length; i += IN_CHUNK) {
      const part = w.remove.slice(i, i + IN_CHUNK)
      this.db.prepare(`DELETE FROM search_docs WHERE dataset_id = ? AND id IN (${part.map(() => '?').join(',')})`).run(datasetId, ...part)
    }
    for (const u of w.update) this.#run(UPDATE, ...updateParams(datasetId, u.from, u.row))
    if (w.insert.length) this.#insert(datasetId, w.insert)
    this.#terms(datasetId, w.terms)
  }

  /** Add word counts (deltas; a word at 0 leaves the table). */
  #terms(datasetId: string, terms: TermDelta[]) {
    if (terms.length) {
      const w = { terms }
      const json = JSON.stringify(w.terms.map((t) => [t.term, t.total, t.public]))
      this.#run(`INSERT INTO search_terms (dataset_id, term, total, public) SELECT ?, value ->> 0, value ->> 1, value ->> 2 FROM json_each(?) WHERE true
        ON CONFLICT (dataset_id, term) DO UPDATE SET total = total + excluded.total, public = public + excluded.public`, datasetId, json)
      // Only words whose count went down can reach 0 (a catch-up of new documents only adds).
      const down = w.terms.filter((t) => t.total < 0).map((t) => t.term)
      if (down.length) this.#run('DELETE FROM search_terms WHERE dataset_id = ? AND total <= 0 AND term IN (SELECT value FROM json_each(?))', datasetId, JSON.stringify(down))
    }
  }

  /**
   * Rows in multi-row statements (a write is a few statements, however many documents it has): the rowids are given,
   * after the largest one in use (inside the write transaction, so no other writer takes them; the trigger removes
   * the FTS rows of deleted rows, so a rowid that comes back is clean).
   */
  #insert(datasetId: string, rows: IndexRow[]) {
    const k = this.datasetToken(datasetId)
    let next = Number((this.#all<{ n: number | null }>('SELECT MAX(rowid) AS n FROM search_docs')[0]?.n) ?? 0) + 1
    for (let i = 0; i < rows.length; i += ROW_CHUNK) {
      const part = rows.slice(i, i + ROW_CHUNK)
      const docs: unknown[] = [], text: unknown[] = [], fts: unknown[] = [], grams: unknown[] = []
      for (const r of part) {
        const rowid = next++
        const level = ['', '', '', '']
        for (const f of r.fields) level[f.level] += (level[f.level] ? '\n' : '') + f.text
        const folded = level.map(fold)
        // English stems that differ from their word, once each (a query looks for its stem as a word too).
        const stems = stemsEnglish(r.lang) ? [...new Set(words(level.join('\n')).map((w) => { const x = stem(w); return x === w ? '' : x }).filter(Boolean))].join(' ') : ''
        docs.push(rowid, datasetId, r.id, r.lang, r.base, r.draft ? 1 : 0, r.type, r.private ? 1 : 0, isPub(r) ? 1 : 0, r.sites ? JSON.stringify(r.sites) : null,
          r.terms.length ? JSON.stringify(r.terms) : null, r.title, r.rev, r.updatedAt)
        text.push(datasetId, r.id, r.lang, JSON.stringify(r.fields), JSON.stringify(r.words ?? rowWords(r.fields)))
        fts.push(rowid, folded[0], folded[1], folded[2], folded[3], stems, k)
        // Words inside words: the text of the weighted fields (levels A–C: titles, strings, short texts), not rich text.
        grams.push(rowid, folded.slice(0, 3).filter(Boolean).join('\n'))
      }
      const values = (n: number) => part.map(() => `(${Array.from({ length: n }, () => '?').join(', ')})`).join(', ')
      this.db.prepare(`INSERT INTO search_docs (rowid, dataset_id, id, lang, base_id, is_draft, type, private, pub, sites, terms, title, rev, updated_at) VALUES ${values(14)}`).run(...(docs as SQLInputValue[]))
      this.db.prepare(`INSERT INTO search_text (dataset_id, id, lang, fields, words) VALUES ${values(5)}`).run(...(text as SQLInputValue[]))
      this.db.prepare(`INSERT INTO search_fts (rowid, a, b, c, d, s, k) VALUES ${values(7)}`).run(...(fts as SQLInputValue[]))
      this.db.prepare(`INSERT INTO search_grams (rowid, t) VALUES ${values(2)}`).run(...(grams as SQLInputValue[]))
    }
  }

  /**
   * A commit's write without reading the rows first: their words leave search_terms in SQL (from search_text.words),
   * a word at 0 is removed, then the rows are replaced and the new rows' words counted.
   */
  replace(datasetId: string, ids: string[], rows: IndexRow[], terms: TermDelta[]) {
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const part = JSON.stringify(ids.slice(i, i + IN_CHUNK))
      const old = `FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang, json_each(t.words) AS j
        WHERE d.dataset_id = ? AND d.id IN (SELECT value FROM json_each(?))`
      this.#run(`INSERT INTO search_terms (dataset_id, term, total, public) SELECT ?, j.value, -COUNT(*), -SUM(d.pub) ${old} GROUP BY j.value
        ON CONFLICT (dataset_id, term) DO UPDATE SET total = total + excluded.total, public = public + excluded.public`, datasetId, datasetId, part)
      this.#run(`DELETE FROM search_terms WHERE dataset_id = ? AND total <= 0 AND term IN (SELECT j.value ${old})`, datasetId, datasetId, part)
    }
    this.write(datasetId, { remove: ids, insert: rows, update: [], terms })
  }

  setFacts(datasetId: string, facts: RowFacts[], stale: boolean) {
    if (!facts.length) return
    this.#run(`UPDATE search_docs SET private = j.value ->> 'private', type = j.value ->> 'type', sites = j.value ->> 'sites', terms = j.value ->> 'terms'${stale ? `, rev = '${STALE_REV}'` : ''}
      FROM json_each(?) AS j WHERE search_docs.dataset_id = ? AND search_docs.id = j.value ->> 'id'`, JSON.stringify(facts.map(factsJson)), datasetId)
  }

  markGone(datasetId: string, ids: string[]) {
    if (ids.length) this.#run(`UPDATE search_docs SET gone = 1, rev = '${STALE_REV}' WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?))`, datasetId, JSON.stringify(ids))
  }

  markStale(datasetId: string, ids: string[]) {
    if (ids.length) this.#run(`UPDATE search_docs SET rev = '${STALE_REV}' WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?))`, datasetId, JSON.stringify(ids))
  }

  facts(datasetId: string) {
    return new Map(this.#all<{ id: string; private: number; type: string; gone: number }>('SELECT id, MAX(private) AS private, MIN(type) AS type, MAX(gone) AS gone FROM search_docs WHERE dataset_id = ? GROUP BY id', datasetId)
      .map((r) => [r.id, { private: Number(r.private) === 1, type: r.type, gone: Number(r.gone) === 1 }]))
  }

  analyze() { /* the statements force their join order (CROSS JOIN); SQLite needs no statistics here */ }

  /** One FTS5 'merge' command on both tables (up to `pages` pages each, a few milliseconds); true when it did work. */
  #merge(pages: number): boolean {
    if (!this.db.isOpen) return false // closed meanwhile (a merge after a pause in writes, a test that closed its app)
    let work = false
    for (const t of ['search_fts', 'search_grams']) {
      const before = Number((stmt(this.db, 'SELECT total_changes() AS c').get() as { c: number }).c)
      stmt(this.db, `INSERT INTO ${t} (${t}, rank) VALUES ('merge', ?)`).run(pages)
      if (Number((stmt(this.db, 'SELECT total_changes() AS c').get() as { c: number }).c) - before > 1) work = true
    }
    return work
  }

  /** Background upkeep: merge segments where a level has several, 4 or more (automerge is off, so writes never merge). */
  mergeStep(): boolean { return this.#merge(32) }

  /** After an erasure: merge every segment, so the deleted rows' words leave the shadow tables. */
  optimizeStep(): boolean { return this.#merge(-64) }

  clear(datasetId: string) {
    for (const t of ['search_text', 'search_docs', 'search_terms', 'search_state']) this.#run(`DELETE FROM ${t} WHERE dataset_id = ?`, datasetId)
  }

  indexed(datasetId: string): Map<string, string> {
    return new Map(this.#all<{ id: string; rev: string }>('SELECT id, MIN(rev) AS rev FROM search_docs WHERE dataset_id = ? GROUP BY id', datasetId).map((r) => [r.id, r.rev]))
  }

  state(datasetId: string): IndexState | null {
    const r = this.#all<{ signature: string | null; documents: number | null; built_at: string | null; generation: number }>('SELECT signature, documents, built_at, generation FROM search_state WHERE dataset_id = ?', datasetId)[0]
    return r ? { signature: r.signature ?? null, documents: r.documents === null ? null : Number(r.documents), builtAt: r.built_at ?? null, generation: Number(r.generation) } : null
  }

  setState(datasetId: string, s: { signature: string; documents: number; builtAt: string }) {
    this.#run(`INSERT INTO search_state (dataset_id, signature, documents, built_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (dataset_id) DO UPDATE SET signature = excluded.signature, documents = excluded.documents, built_at = excluded.built_at`, datasetId, s.signature, s.documents, s.builtAt)
  }

  adopt(datasetId: string, signature: string) { this.#run(ADOPT, datasetId, signature, new Date().toISOString(), datasetId) }

  bump(datasetId: string): number {
    const r = this.db.prepare(`INSERT INTO search_state (dataset_id, generation) VALUES (?, 1) ON CONFLICT (dataset_id) DO UPDATE SET generation = search_state.generation + 1 RETURNING generation`).get(datasetId) as { generation: number }
    return Number(r.generation)
  }

  rows(datasetId: string, bases: string[], perspective: 'published' | 'drafts') {
    const out: { base: string; id: string; lang: string; title: string; rev: string; fields: string }[] = []
    for (let i = 0; i < bases.length; i += IN_CHUNK) {
      const part = bases.slice(i, i + IN_CHUNK)
      const ids = perspective === 'published' ? part : [...part, ...part.map((b) => `drafts.${b}`)]
      out.push(...(this.db.prepare(`SELECT d.base_id AS base, d.id, d.is_draft AS draft, d.lang, d.title, d.rev, t.fields FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang WHERE d.dataset_id = ? AND d.gone = 0 AND d.id IN (${ids.map(() => '?').join(',')})`)
        .all(datasetId, ...ids) as { base: string; id: string; draft: number; lang: string; title: string; rev: string; fields: string }[])
        // drafts: the draft's rows win over the published version's
        .filter((r, _, all) => perspective === 'published' || Number(r.draft) === 1 || !all.some((x) => x.base === r.base && Number(x.draft) === 1)))
    }
    return out
  }

  read<T>(fn: () => T): T { return fn() }

  /** The FTS table and MATCH expression of a query (null when it has nothing to match), always within the dataset. */
  #expr(q: EngineQuery): { table: 'search_fts' | 'search_grams'; expr: string } | null {
    const k = `k : ${quote(this.datasetToken(q.filters.datasetId))}`
    if (q.mode === 'substring') {
      const grams = q.tokens.filter((t) => [...t.text].length >= 3)
      return grams.length ? { table: 'search_grams', expr: grams.map((t) => quote(t.text)).join(' AND ') } : null
    }
    if (!q.tokens.length) return null
    const parts = q.tokens.map((t) => {
      const alts = [`{a b c d} : (${quote(t.text)}${t.prefix ? ` OR ${quote(t.text)}*` : ''}${t.stem ? ` OR ${quote(t.stem)}` : ''})`]
      if (t.stem) alts.push(`s : ${quote(t.stem)}`)
      for (const x of t.alts) alts.push(`{a b c d} : ${quote(x)}`)
      return `(${alts.join(' OR ')})`
    })
    return { table: 'search_fts', expr: `${k} AND ${parts.join(' AND ')}` }
  }

  /**
   * The matches as a CTE `m` (rowid `r`, `score`: higher is better). `score: false` (counts, facets) skips the
   * ranking, which is most of the cost of a word that many documents have. A ranked CTE is materialized (bm25 cannot
   * be read from a flattened subquery); an unranked one streams, so a LIMIT (a capped count, `exists`) stops reading
   * the matches early (TES-738).
   */
  #match(q: EngineQuery, score = true): { cte: string; params: unknown[] } | null {
    const e = this.#expr(q)
    if (!e) return null
    const s = !score ? '0' : e.table === 'search_fts' ? `-${BM25}` : '-bm25(search_grams)'
    return { cte: `WITH m AS ${score ? 'MATERIALIZED ' : ''}(SELECT rowid AS r, ${s} AS score FROM ${e.table} WHERE ${e.table} MATCH ?)`, params: [e.expr] }
  }

  #select(q: EngineQuery, cols: string, tail: string, skip?: FacetName, extraFrom = '', score = true): { sql: string; params: unknown[] } | null {
    const m = this.#match(q, score)
    if (!m) return null
    const f = filterSql(q.filters, contains, skip)
    // CROSS JOIN keeps the matches as the outer loop (SQLite would rather scan the dataset's rows and probe the matches).
    return { sql: `${m.cte} SELECT ${cols} FROM m CROSS JOIN search_docs d ON d.rowid = m.r${extraFrom} WHERE ${f.sql} ${tail}`, params: [...m.params, ...f.params] }
  }

  hits(q: EngineQuery, limit: number, offset: number): Hit[] {
    if (q.sort === 'relevance' && q.order === 'desc') return this.#topHits(q, limit, offset)
    const s = this.#select(q, 'd.base_id, MAX(m.score) AS score, MAX(d.updated_at) AS updated, lower(MIN(d.title)) AS title_key', `GROUP BY d.base_id ${orderSql(q)} LIMIT ? OFFSET ?`)
    if (!s) return []
    return this.#all<{ base_id: string; score: number }>(s.sql, ...s.params, limit, offset).map((r) => ({ base: r.base_id, score: Number(r.score) }))
  }

  /**
   * The best hits without ranking every match against the filters: the best `k` rows by bm25, then the filters and
   * the grouping by document on those; `k` grows until the page is full or the matches run out. bm25 is a column
   * ordered by SQLite's sorter, which keeps only the best `k` rows (TES-738): FTS5's own `ORDER BY rank` sorts every
   * match first, a third slower for a word that most rows have. The scores are the same.
   */
  #topHits(q: EngineQuery, limit: number, offset: number): Hit[] {
    const e = this.#expr(q)
    if (!e) return []
    const f = filterSql(q.filters, contains)
    const rank = e.table === 'search_fts' ? BM25 : 'bm25(search_grams)'
    for (let k = Math.max(200, (offset + limit) * 4); ; k *= 4) {
      const top = this.#all<{ r: number; score: number }>(`SELECT rowid AS r, -${rank} AS score FROM ${e.table} WHERE ${e.table} MATCH ? ORDER BY score DESC, rowid LIMIT ?`, e.expr, k)
      const rows = this.#all<{ base_id: string; score: number }>(`WITH m AS MATERIALIZED (SELECT json_extract(value, '$[0]') AS r, json_extract(value, '$[1]') AS score FROM json_each(?))
        SELECT d.base_id, MAX(m.score) AS score, MAX(d.updated_at) AS updated FROM m CROSS JOIN search_docs d ON d.rowid = m.r WHERE ${f.sql}
        GROUP BY d.base_id ORDER BY score DESC, updated DESC, d.base_id ASC LIMIT ? OFFSET ?`, JSON.stringify(top.map((x) => [x.r, x.score])), ...f.params, limit, offset)
      if (rows.length >= limit || top.length < k) return rows.map((r) => ({ base: r.base_id, score: Number(r.score) }))
    }
  }

  count(q: EngineQuery, cap?: number): number {
    const s = this.#select(q, 'DISTINCT d.base_id', cap === undefined ? '' : 'LIMIT ?', undefined, '', false)
    if (!s) return 0
    return Number(this.#all<{ n: number }>(`SELECT COUNT(*) AS n FROM (${s.sql})`, ...s.params, ...(cap === undefined ? [] : [cap + 1]))[0]?.n ?? 0)
  }

  exists(q: EngineQuery): boolean {
    const s = this.#select(q, '1 AS one', 'LIMIT 1', undefined, '', false)
    return !!s && this.#all(s.sql, ...s.params).length > 0
  }

  facet(q: EngineQuery, name: FacetName, limit: number): FacetValue[] {
    const col = name === 'type' ? 'd.type' : name === 'language' ? 'd.lang' : 'j.value'
    const from = name === 'site' ? ', json_each(d.sites) AS j' : name === 'terms' ? ', json_each(d.terms) AS j' : ''
    const s = this.#select(q, `${col} AS value, COUNT(DISTINCT d.base_id) AS n`, `GROUP BY ${col} ORDER BY n DESC, value ASC LIMIT ?`, name, from, false)
    if (!s) return []
    return this.#all<{ value: string; n: number }>(s.sql, ...s.params, limit).map((r) => ({ value: String(r.value), count: Number(r.n) }))
  }

  /** Documents of every site (not site scoped) that match, for the site facet. */
  sharedCount(q: EngineQuery): number {
    const s = this.#select(q, 'COUNT(DISTINCT d.base_id) AS n', 'AND d.sites IS NULL', 'site', '', false)
    return s ? Number(this.#all<{ n: number }>(s.sql, ...s.params)[0]?.n ?? 0) : 0
  }

  sample(q: EngineQuery, rows: number, skip?: FacetName) {
    const s = this.#select(q, 'd.base_id, d.type, d.lang, d.sites, d.terms', 'LIMIT ?', skip, '', false)
    if (!s) return []
    return this.#all<{ base_id: string; type: string; lang: string; sites: string | null; terms: string | null }>(s.sql, ...s.params, rows)
      .map((r) => ({ base: r.base_id, type: r.type, lang: r.lang, sites: r.sites ? JSON.parse(r.sites) : null, terms: r.terms ? JSON.parse(r.terms) : [] }))
  }

  candidates(q: EngineQuery, max: number): Candidate[] {
    const s = this.#select(q, `d.base_id, MAX(m.score) AS score, MAX(d.updated_at) AS updated, lower(MIN(d.title)) AS title_key, MIN(d.type) AS type,
      json_group_array(d.lang) AS langs, MIN(d.sites) AS sites, MIN(d.terms) AS terms`, `GROUP BY d.base_id ${orderSql(q)} LIMIT ?`)
    if (!s) return []
    return this.#all<{ base_id: string; score: number; type: string; langs: string; sites: string | null; terms: string | null }>(s.sql, ...s.params, max)
      .map((r) => ({ base: r.base_id, score: Number(r.score), type: r.type, langs: JSON.parse(r.langs), sites: r.sites ? JSON.parse(r.sites) : null, terms: r.terms ? JSON.parse(r.terms) : [] }))
  }

  similar(datasetId: string, word: string, publicOnly: boolean): string[] {
    const c = candidateSql(word)
    return this.#all<{ term: string }>(`SELECT term FROM search_terms WHERE dataset_id = ? AND ${c.sql}${publicOnly ? ' AND public > 0' : ''} LIMIT 5000`, datasetId, ...c.params).map((r) => r.term)
  }

  lexemes() { return null }

  size(datasetId: string) {
    const r = this.#all<{ rows: number; documents: number }>('SELECT COUNT(*) AS rows, COUNT(DISTINCT id) AS documents FROM search_docs WHERE dataset_id = ? AND gone = 0', datasetId)[0]
    return { rows: Number(r?.rows ?? 0), documents: Number(r?.documents ?? 0) }
  }
}

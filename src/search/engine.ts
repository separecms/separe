// TES-432: the one interface of the two search engines (./sqlite.ts: FTS5 with bm25 and a trigram table; ./postgres.ts:
// tsvector per language with pg_trgm when the server has it). The service (./service.ts) decides what to ask; an engine
// stores rows and answers matches, counts and facets in SQL, so totals and facets only ever count rows the caller
// may read (the access filter is part of every statement).
import type { IndexRow, RowFacts } from './extract.ts'
import { likeEscape, LIKE_ESCAPE } from '../store/like.ts'

/** One word of the query. */
export interface QueryToken {
  /** Folded (lower case, no accents). */
  text: string
  /** Lower case as typed (Postgres stems it with the language's configuration). */
  raw: string
  /** The English stem (SQLite's stem column); null when it is the word itself. */
  stem: string | null
  /** Words of the dataset within the typo budget, tried as exact words (typo tolerance). */
  alts: string[]
  /** Match words that start with it: the last word of the query, when it has two letters or more. */
  prefix: boolean
}

/**
 * Which rows the caller may read (ContentService.canRead in SQL): every row; public rows only (anonymous callers,
 * tokens without content:read in the dataset); or a type scope: public rows of `anyContent` (null: every type) and
 * private rows of `privateContent`.
 */
/** TES-556: `hidden`: base ids of restricted documents the caller is not invited to (left out of every statement). */
export type AccessFilter = { kind: 'all'; hidden?: string[] } | { kind: 'public' } | { kind: 'scoped'; anyContent: string[] | null; privateContent: string[]; hidden?: string[] }
/** Does the filter let every row through (no type scope, nothing restricted hidden)? Only such callers see index-wide numbers. */
export const readsAllRows = (a: AccessFilter): boolean => a.kind === 'all' && !a.hidden?.length

export interface Filters {
  datasetId: string
  perspective: 'published' | 'drafts'
  types: string[] | null
  langs: string[] | null
  /** A site's documents: the site-scoped documents of these sites and every document that is not site scoped. */
  sites: string[] | null
  /** Documents that reference every one of these terms. */
  terms: string[] | null
  access: AccessFilter
  /** Public documents only, whatever the caller may read (`visibility: "public"`: a website that searches with a token). */
  publicOnly: boolean
  /** TES-664: documents last changed at or after this ISO instant, and before this one (exclusive). */
  updatedFrom?: string | null
  updatedBefore?: string | null
}

export type FacetName = 'type' | 'language' | 'site' | 'terms'
export const FACETS: FacetName[] = ['type', 'language', 'site', 'terms']

export interface EngineQuery {
  filters: Filters
  tokens: QueryToken[]
  /** words: the word index (prefix, stems, typo alternatives). substring: the trigram index (words inside words). */
  mode: 'words' | 'substring'
  sort: 'relevance' | 'updatedAt' | 'title'
  order: 'asc' | 'desc'
  /** The project's languages (every row is in one of them). */
  languages: string[]
}

/** A matched document (its base id), with a score where higher is better. */
export interface Hit { base: string; score: number }

/** A matched document with what the facets count (the in-memory path of a GROQ filter). */
export interface Candidate extends Hit { type: string; langs: string[]; sites: string[] | null; terms: string[] }

export interface FacetValue { value: string; count: number }

export interface EngineFeatures {
  /** How words are stemmed: "english" (SQLite: Porter for English text) or "per-language" (Postgres configurations). */
  stemming: 'english' | 'per-language'
  /** Typo candidates: by trigram similarity (pg_trgm) or by their first letters and length. */
  fuzzy: 'trigram' | 'basic'
  /** Words inside words ("script" finds "JavaScript"). */
  substring: boolean
  /** Postgres: why pg_trgm is not used (null when it is, or on SQLite). */
  degraded: string | null
}

/**
 * A dataset's index: the signature the rows were built with (null: not built yet), its size then, and a generation
 * that every process that writes rows outside the commit path (a rebuild, a catch-up) moves on, so other processes
 * stop trusting what they remember of the index.
 */
export interface IndexState { signature: string | null; documents: number | null; builtAt: string | null; generation: number }

/** A stored row as the write path reads it before replacing it (its words leave the vocabulary). */
export interface StoredRow { id: string; lang: string; draft: boolean; private: boolean; pub: boolean; gone: boolean; type: string; sites: string | null; terms: string | null; title: string; rev: string; updatedAt: string; fields: string
  /** The row's vocabulary words, a JSON array. */
  words: string }

/** Rows of a dataset that hold a word (all of them, and those whose words count as public): deltas, sorted by term. */
export interface TermDelta { term: string; total: number; public: number }

/** One write to a dataset's index (inside the caller's transaction): rows out, rows in, facts of rows whose text stays. */
export interface IndexWrite {
  remove: string[]
  insert: IndexRow[]
  /** A row whose text stays gets new facts; `from` is its stored id (a publish moves the draft's rows). */
  update: { from: string; row: IndexRow }[]
  terms: TermDelta[]
}

/** The revision a row records when its text is behind its document (a large write): the next diff replaces it. */
export const STALE_REV = '~stale'

export interface SearchEngine {
  readonly kind: 'sqlite' | 'postgres'
  features(): EngineFeatures
  /** Once per process before the first search (the server's start): Postgres creates pg_trgm and its indexes. */
  prepare(): void
  /** The token of a dataset in the SQLite text index (its MATCH reads that dataset's rows only). */
  datasetToken?(datasetId: string): string
  /** Serialize the index writers of a dataset until the transaction ends (Postgres; SQLite has one writer). */
  lock(datasetId: string): void
  /** The stored rows of these ids, to replace them (inside the caller's transaction, after lock). */
  stored(datasetId: string, ids: string[]): StoredRow[]
  /** Apply a write (inside the caller's transaction). Errors are thrown here, not at the commit. */
  write(datasetId: string, w: IndexWrite): void
  /**
   * The write of a content commit: the rows of these ids are replaced by \`rows\` without reading them first (their
   * words leave search_terms in SQL, from search_text.words; \`terms\` adds the new rows' words). On Postgres it is
   * one round trip with the commit's own statements. Errors are thrown here.
   */
  replace(datasetId: string, ids: string[], rows: IndexRow[], terms: TermDelta[]): void
  /** New facts for the rows of these documents (a large write, a visibility rule); `stale`: their text is behind. */
  setFacts(datasetId: string, facts: RowFacts[], stale: boolean): void
  /** The rows of these ids are hidden until the catch-up removes them (a large write deleted them). */
  markGone(datasetId: string, ids: string[]): void
  /** The rows of these ids are replaced by the next diff (an index write failed). */
  markStale(datasetId: string, ids: string[]): void
  /** Facts of every row of the dataset, by id (the rows of one id share them). */
  facts(datasetId: string): Map<string, { private: boolean; type: string; gone: boolean }>
  /** After a large rebuild or catch-up: fresh planner statistics (Postgres), so the text index is used. */
  analyze(): void
  /** One step of merging the text index after an erasure (SQLite: deleted words leave the shadow tables); false when done. */
  optimizeStep(): boolean
  /** One step of the text index's upkeep in the background (SQLite merges its segments; writes never do); false when there is nothing to do. */
  mergeStep(): boolean
  /** Remove every row, word and the state of a dataset's index. */
  clear(datasetId: string): void
  /** Every stored id of the dataset's index with its revision. */
  indexed(datasetId: string): Map<string, string>
  state(datasetId: string): IndexState | null
  /** The signature and size of a built index (the generation stays). */
  setState(datasetId: string, s: { signature: string; documents: number; builtAt: string }): void
  /** A dataset whose index is empty and was never built gets this signature (inside the caller's transaction, without a round trip of its own). */
  adopt(datasetId: string, signature: string): void
  /** Move the dataset's generation on; the new value. */
  bump(datasetId: string): number
  /** Rows of the index for these base ids (snippets, the language a result matched in). */
  rows(datasetId: string, bases: string[], perspective: 'published' | 'drafts'): { base: string; id: string; lang: string; title: string; rev: string; fields: string }[]
  /** Run the reads of one search together (Postgres: one transaction that prefers the text index over a table scan). */
  read<T>(fn: () => T): T
  hits(q: EngineQuery, limit: number, offset: number): Hit[]
  /** Matching documents; with `cap`, counting stops after cap + 1. */
  count(q: EngineQuery, cap?: number): number
  facet(q: EngineQuery, name: FacetName, limit: number): FacetValue[]
  /** Matching documents that belong to every site (not site scoped): the site facet adds them to each site. */
  sharedCount(q: EngineQuery): number
  /**
   * Up to \`rows\` matching rows with their facet values, unranked and in no order (bounded facet counts of callers whose
   * totals are capped); \`skip\` leaves that facet's own filter out.
   */
  sample(q: EngineQuery, rows: number, skip?: FacetName): { base: string; type: string; lang: string; sites: string[] | null; terms: string[] }[]
  /** Matches with their facet values, best first, at most `max`. */
  candidates(q: EngineQuery, max: number): Candidate[]
  /** A document the query's filters allow matches it. */
  exists(q: EngineQuery): boolean
  /** Words of the dataset that may be `word` with a typo (a superset: the caller checks the distance); `publicOnly`: words of published, public rows. */
  similar(datasetId: string, word: string, publicOnly: boolean): string[]
  /** Postgres: the lexemes each language's configuration makes of each word (`lang\0word` → lexemes), for highlights of stemmed matches. */
  lexemes(pairs: { lang: string; word: string }[]): Map<string, string[]> | null
  /** The number of rows and documents of a dataset's index. */
  size(datasetId: string): { rows: number; documents: number }
}

/** SearchEngine.adopt: the signature for an empty index that has none (parameters: dataset, signature, time, dataset). */
export const ADOPT = `INSERT INTO search_state (dataset_id, signature, documents, built_at) SELECT ?, ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM search_docs WHERE dataset_id = ?)
  ON CONFLICT (dataset_id) DO UPDATE SET signature = excluded.signature, documents = 0, built_at = excluded.built_at WHERE search_state.signature IS NULL`

/** A row's words count as public in search_terms: a published version that is not private. */
export const isPub = (r: { draft: boolean; private: boolean }): boolean => !r.draft && !r.private

/** The facts of a row whose text stays; the text table follows by ON UPDATE CASCADE. */
export const UPDATE = 'UPDATE search_docs SET id = ?, base_id = ?, is_draft = ?, type = ?, private = ?, pub = ?, gone = 0, sites = ?, terms = ?, title = ?, rev = ?, updated_at = ? WHERE dataset_id = ? AND id = ? AND lang = ?'
export const updateParams = (datasetId: string, from: string, r: IndexRow): unknown[] => [r.id, r.base, r.draft ? 1 : 0, r.type, r.private ? 1 : 0, isPub(r) ? 1 : 0,
  r.sites ? JSON.stringify(r.sites) : null, r.terms.length ? JSON.stringify(r.terms) : null, r.title, r.rev, r.updatedAt, datasetId, from, r.lang]

/** The stored rows of ids (SearchEngine.stored); parameters: the dataset, then the ids. */
export const storedSql = (n: number) => `SELECT d.id, d.lang, d.is_draft, d.private, d.pub, d.gone, d.type, d.sites, d.terms, d.title, d.rev, d.updated_at, t.fields, t.words
  FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang WHERE d.dataset_id = ? AND d.id IN (${Array.from({ length: n }, () => '?').join(', ')})`
export const storedRow = (r: Record<string, unknown>): StoredRow => ({ id: String(r.id), lang: String(r.lang), draft: Number(r.is_draft) === 1, private: Number(r.private) === 1, pub: Number(r.pub) === 1, gone: Number(r.gone) === 1,
  type: String(r.type), sites: (r.sites as string | null) ?? null, terms: (r.terms as string | null) ?? null, title: String(r.title), rev: String(r.rev), updatedAt: String(r.updated_at), fields: String(r.fields), words: String(r.words) })

/** The facts of a document as one JSON object of SearchEngine.setFacts. */
export const factsJson = (f: RowFacts) => ({ id: f.id, private: f.private ? 1 : 0, type: f.type, sites: f.sites ? JSON.stringify(f.sites) : null, terms: f.terms.length ? JSON.stringify(f.terms) : null })

/** Upper bound of a prefix range over text in code point order: `term >= p AND term < p + MAX_CHAR`. */
export const MAX_CHAR = '\u{10FFFF}'

/** How an engine tests "the JSON array in this column contains one of these values". */
export type ArrayContains = (column: string, placeholders: string) => string

/**
 * The WHERE conditions on `search_docs d` for the filters (the match itself is the engine's), with their parameters.
 * `skip` leaves one filter out: facet counts are disjunctive (a facet counts its values as if it were not filtered).
 */
export function filterSql(f: Filters, contains: ArrayContains, skip?: FacetName, notInJson: (column: string) => string = (c) => `${c} NOT IN (SELECT value FROM json_each(?))`): { sql: string; params: unknown[] } {
  const w: string[] = ['d.dataset_id = ?', 'd.gone = 0']
  const p: unknown[] = [f.datasetId]
  const list = (n: number) => Array.from({ length: n }, () => '?').join(', ')
  if (f.perspective === 'published') w.push('d.is_draft = 0')
  // drafts: the draft where there is one, else the published version (Sanity's drafts perspective).
  else w.push("(d.is_draft = 1 OR NOT EXISTS (SELECT 1 FROM search_docs x WHERE x.dataset_id = d.dataset_id AND x.id = 'drafts.' || d.id AND x.gone = 0))")
  const a = f.access
  if (a.kind === 'public' || f.publicOnly) w.push('d.private = 0')
  if (a.kind === 'scoped') {
    const pub = a.anyContent === null ? 'd.private = 0' : a.anyContent.length ? `(d.private = 0 AND d.type IN (${list(a.anyContent.length)}))` : '1 = 0'
    if (a.anyContent) p.push(...a.anyContent)
    const priv = a.privateContent.length ? `(d.private = 1 AND d.type IN (${list(a.privateContent.length)}))` : '1 = 0'
    p.push(...a.privateContent)
    w.push(`(${pub} OR ${priv})`)
  }
  // TES-850: the hidden ids as one JSON parameter (a `?` each hit SQLite's parameter cap at a few thousand).
  if (a.kind !== 'public' && a.hidden?.length) { w.push(notInJson('d.base_id')); p.push(JSON.stringify(a.hidden)) }
  if (f.types && skip !== 'type') { w.push(f.types.length ? `d.type IN (${list(f.types.length)})` : '1 = 0'); p.push(...f.types) }
  if (f.langs && skip !== 'language') { w.push(f.langs.length ? `d.lang IN (${list(f.langs.length)})` : '1 = 0'); p.push(...f.langs) }
  if (f.sites && skip !== 'site') {
    w.push(f.sites.length ? `(d.sites IS NULL OR ${contains('d.sites', list(f.sites.length))})` : 'd.sites IS NULL')
    p.push(...f.sites)
  }
  if (f.terms && skip !== 'terms') for (const t of f.terms) { w.push(contains('d.terms', '?')); p.push(t) }
  // TES-664: updated_at holds the document's _updatedAt (ISO, UTC), so the text order is the time order.
  if (f.updatedFrom) { w.push('d.updated_at >= ?'); p.push(f.updatedFrom) }
  if (f.updatedBefore) { w.push('d.updated_at < ?'); p.push(f.updatedBefore) }
  return { sql: w.join(' AND '), params: p }
}

/** `%word%` for a LIKE over folded text (the dialect makes it ILIKE on Postgres). */
export const likeWord = (w: string): string => `%${likeEscape(w)}%`
export { LIKE_ESCAPE }

/** The ORDER BY of a page of hits (the score column is `score`, higher is better). */
export function orderSql(q: EngineQuery): string {
  const dir = q.order === 'asc' ? 'ASC' : 'DESC'
  if (q.sort === 'updatedAt') return `ORDER BY updated ${dir}, base_id ASC`
  if (q.sort === 'title') return `ORDER BY title_key ${dir}, base_id ASC`
  return `ORDER BY score ${dir}, updated DESC, base_id ASC`
}

/**
 * Typo candidates share the first letter of the word, and its second letter or (a typo in the second letter) the
 * third: substitutions, deletions, insertions and swaps there. SQL over search_terms: `term >= ? AND term < ?` is
 * the first letter's range; parameters after the dataset, in order.
 */
export function candidateSql(word: string): { sql: string; params: unknown[] } {
  const w = [...word]
  const first = w[0]
  const n = w.length
  const second = w[1] ?? ''
  const third = w[2] ?? ''
  return {
    sql: 'term >= ? AND term < ? AND length(term) BETWEEN ? AND ? AND (substr(term, 2, 1) IN (?, ?) OR substr(term, 3, 1) IN (?, ?))',
    params: [first, first + MAX_CHAR, n - 2, n + 2, second, third, second, third],
  }
}

// SQLite-backed content store. Each dataset is mirrored in memory (small-site CMS: thousands of docs, not millions),
// so the GROQ-lite engine runs identically on SQLite and Postgres. Writes go to SQLite first, then to the mirror.
//
// 2026-12-02: the mirror follows writes by other processes (the CLI in local mode, a second server): once per
// event-loop turn the store asks ../document-changes.ts which datasets another process changed, drops their mirrors
// (reloaded on the next read) and moves their generations. A commit checks, under the database's write lock, that the
// documents it writes (and their draft or published counterparts) are still what the mirror held when the write was
// prepared; if another process changed one in between, nothing is written and the write fails with
// `revision_mismatch`, as an `ifRevisionID` mismatch does.
import type { DatabaseSync } from 'node:sqlite'
import type { Doc } from '../../query/index.ts'
import type { ContentStore, Dataset, DatasetStoreStats, PreparedWrite, RetentionCandidate, RevisionMeta, TrashQuery, TrashRow, TrashReleaseVersion, WriteLogEntry } from '../types.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'
import type { ValidationResult } from '../../schema/types.ts'
import { tx, stmt, runQueued, inJson } from './db.ts'
import { nowIso, newTxId } from '../../lib/ids.ts'
import { SepareError } from '../../lib/errors.ts'
import { documentChangeFeed, type DocumentChangeFeed, type ForeignChanges } from '../document-changes.ts'
import { likeEscape, LIKE_ESCAPE } from '../like.ts'
import { baseOf } from '../../lib/names.ts'
import { StoreHooks } from '../hooks.ts' // TES-878

const COALESCE_MS = 60_000
/** TES-935: rows of the write log one look at who wrote a document reads. */
const MAX_LOG_ROWS = 200_000
/** TES-290: rows per page of the Postgres mirror load (a few MB per round trip at typical document sizes). */
const MIRROR_PAGE = 2000
const UPSERT = `INSERT INTO documents (dataset_id,id,base_id,is_draft,type,rev,created_at,updated_at,doc,schema_version,error_count,warning_count,issues)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT (dataset_id,id) DO UPDATE SET type=excluded.type, rev=excluded.rev, updated_at=excluded.updated_at, doc=excluded.doc,
    schema_version=excluded.schema_version, error_count=excluded.error_count, warning_count=excluded.warning_count, issues=excluded.issues`
const REV = 'INSERT OR REPLACE INTO revisions (dataset_id,document_id,rev,transaction_id,author,kind,snapshot,created_at,agent) VALUES (?,?,?,?,?,?,?,?,?)'
const DROP_REV = 'DELETE FROM revisions WHERE dataset_id = ? AND document_id = ? AND rev = ?'
const SET_VALIDATION = 'UPDATE documents SET schema_version = ?, error_count = ?, warning_count = ?, issues = ? WHERE dataset_id = ? AND id = ?'
/**
 * TES-739: the issues report. The documents with errors (index documents_invalid) and, apart, those with only warnings
 * whose issues name stray data (documents_warned), as two arms of a UNION: one WHERE with an OR of both made SQLite and
 * Postgres read every document row of the dataset, 10 ms at 50,000 documents even when none had an issue.
 */
const ISSUE_COLS = 'id, type, error_count, warning_count, issues, updated_at'
const STRAY_ISSUES = `(issues LIKE '%"code":"unknown_field"%' OR issues LIKE '%"code":"unknown_locale"%' OR issues LIKE '%"code":"duplicate_key"%')`
export const ISSUES_SQL = `SELECT id, type, error_count, warning_count, issues FROM (
  SELECT ${ISSUE_COLS} FROM documents WHERE dataset_id = ? AND error_count > 0
  UNION ALL
  SELECT ${ISSUE_COLS} FROM documents WHERE dataset_id = ? AND warning_count > 0 AND error_count <= 0 AND ${STRAY_ISSUES}
) AS u ORDER BY updated_at DESC LIMIT 500`
const DELETE_DOC = 'DELETE FROM documents WHERE dataset_id = ? AND id = ?'
const TX_INSERT = 'INSERT INTO transactions (id,dataset_id,author,mutations,document_ids,created_at,agent) VALUES (?,?,?,?,?,?,?)'
/**
 * 2026-12-02: Postgres checks the revisions a write expects inside the commit's own round trip (queued, sent with
 * COMMIT): the function (032_mirror_foreign_writes.sql) raises SQLSTATE SP409 on the first document that differs.
 */
const ASSERT_REVISIONS = 'SELECT separe_assert_revisions(?, ?)'
const STALE_CODE = 'PG_SP409'
// 0.40 (TES-387): the Trash (000_baseline.sql).
const TRASH_PUT = 'INSERT OR REPLACE INTO trash (dataset_id,document_id,type,title,published,draft,transaction_id,deleted_by,agent,deleted_at,children) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
const TRASH_COLS = 'document_id, type, title, deleted_at, deleted_by, agent, transaction_id, published IS NOT NULL AS has_published, draft IS NOT NULL AS has_draft'
/**
 * TES-509: ids per IN list of the revision coalescing query (SQLite allows 32,766 parameters; tests lower it).
 * TES-570: statements a commit builds before it hands them on (SQLite runs them, Postgres queues them; tests lower it).
 * A commit held every statement until it ran, so a restore of 200,000 articles held each document's JSON for its row
 * and its revision at once (2.3 GB on top of the documents themselves).
 */
export const STORE_LIMITS = { coalesceIds: 5000, commitStatements: 256 }
/** TES-735: the writes (and the ids in them) the mirror remembers for changesSince. */
const LOG_WRITES = 32
const LOG_IDS = 4096
interface AppliedWrite { from: number; to: number; prev: Map<string, Doc | undefined> }
/** Ids per IN list (well below SQLite's and Postgres' parameter limits). */
const IN_CHUNK = 200

export class SqliteContentStore implements ContentStore {
  db: DatabaseSync
  /** TES-878: the guards and hooks of commits, loads, history purges and dropped datasets (../hooks.ts). */
  readonly hooks = new StoreHooks()
  #cache = new Map<string, Map<string, Doc>>()
  #gen = new Map<string, number>()
  #applied = new Map<string, { from: number; to: number }>()
  /** TES-735: the last writes applied to each mirror, oldest first (changesSince). */
  #log = new Map<string, AppliedWrite[]>()
  #counter = 0
  #pg: boolean
  /** 2026-12-02: which datasets other processes changed (../document-changes.ts). */
  #feed: DocumentChangeFeed
  /** The feed was asked in this event-loop turn: one snapshot per turn, as the read cache does. */
  #checked = false
  constructor(db: DatabaseSync) {
    this.db = db
    this.#pg = (db as unknown as { dialect?: string }).dialect === 'postgres'
    this.#feed = documentChangeFeed(db)
  }

  /**
   * 2026-12-02: drop the mirrors of the datasets another process changed (once per event-loop turn; on the normal path
   * one `PRAGMA data_version` on SQLite and one shared-memory read on Postgres, no round trip). Every read of the mirror
   * and of a generation comes through here first, so a request sees the change from its first read on, and a write
   * starts from a mirror that holds every change seen so far.
   */
  #sync() {
    if (this.#checked) return
    this.#checked = true
    setImmediate(() => { this.#checked = false })
    const c = this.#feed.poll()
    if (c) this.#forget(c)
  }

  #forget(c: ForeignChanges) {
    const ids = c.all ? new Set([...this.#cache.keys(), ...this.#gen.keys()]) : c.datasets
    for (const id of ids) this.#drop(id)
  }

  /** Forget a dataset's mirror (reloaded on the next read) and move its generation (views and query caches follow). */
  #drop(id: string) {
    this.#cache.delete(id)
    this.#log.delete(id)
    this.#gen.set(id, ++this.#counter)
  }

  /**
   * TES-570: the generations the last write applied to the mirror moved the dataset from and to. Indexes derived from
   * the mirror (the route index) follow a write when they were built at `from`; any other change (a write by another
   * process, a write rolled back) leaves them at an older generation, and they are rebuilt.
   */
  lastApplied(ds: Dataset): { from: number; to: number } | undefined { return this.#applied.get(ds.id) }

  /**
   * TES-735: what the writes applied to the mirror since generation `gen` changed, oldest first: per write, each id it
   * wrote with the document it had before (undefined: absent), in the order the write set them. Undefined when the
   * mirror moved from `gen` to now in any other way too (another process, a reload, a write rolled back, a large
   * write), or when `gen` is too old: derived views are then built again.
   */
  changesSince(ds: Dataset, gen: number): ReadonlyMap<string, Doc | undefined>[] | undefined {
    const log = this.#log.get(ds.id)
    const i = log ? log.findIndex((e) => e.from === gen) : -1
    if (i < 0) return undefined
    for (let j = i + 1; j < log!.length; j++) if (log![j].from !== log![j - 1].to) return undefined
    if (log![log!.length - 1].to !== this.#gen.get(ds.id)) return undefined
    return log!.slice(i).map((e) => e.prev)
  }

  generation(ds: Dataset): number {
    this.#sync()
    let g = this.#gen.get(ds.id)
    if (g === undefined) this.#gen.set(ds.id, (g = ++this.#counter))
    return g
  }

  isLoaded(ds: Dataset): boolean { return this.#cache.has(ds.id) }

  load(ds: Dataset): Map<string, Doc> {
    const m = this.#load(ds)
    this.hooks.afterLoad.run(ds, m)
    return m
  }

  #load(ds: Dataset): Map<string, Doc> {
    this.#sync()
    let m = this.#cache.get(ds.id)
    if (!m) {
      m = new Map()
      if (this.#pg) this.#loadPages(ds, m)
      else for (const r of this.db.prepare('SELECT id, doc FROM documents WHERE dataset_id = ?').iterate(ds.id) as Iterable<{ id: string; doc: string }>) m.set(r.id, JSON.parse(r.doc))
      this.#cache.set(ds.id, m)
    }
    return m
  }

  /**
   * TES-290: on Postgres the mirror is read in keyset pages instead of one result: every row crossed the worker bridge
   * in one structured clone, so the whole dataset was in memory twice (plus the parsed documents) for a moment. The
   * pages run in one read-only snapshot, so a write by another process between two pages cannot be half seen.
   */
  #loadPages(ds: Dataset, m: Map<string, Doc>) {
    const own = !this.db.isTransaction
    if (own) this.db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    try {
      const page = this.db.prepare(`SELECT id, doc FROM documents WHERE dataset_id = ? AND id > ? ORDER BY id LIMIT ${MIRROR_PAGE}`)
      for (let after = '';;) {
        const rows = page.all(ds.id, after) as { id: string; doc: string }[]
        for (const r of rows) m.set(r.id, JSON.parse(r.doc))
        if (rows.length < MIRROR_PAGE) break
        after = rows[rows.length - 1].id
      }
      if (own) this.db.exec('COMMIT')
    } catch (e) {
      if (own) { try { this.db.exec('ROLLBACK') } catch { /* connection lost */ } }
      throw e
    }
  }

  commit(ds: Dataset, w: PreparedWrite): void {
    this.hooks.commit(ds, w, () => this.#commit(ds, w))
  }

  #commit(ds: Dataset, w: PreparedWrite): void {
    const now = nowIso()
    const expected = this.#expected(ds, w)
    let undo: (() => void) | null = null
    let row = 0
    try { tx(this.db, () => {
      // 2026-12-02: under the write lock, before anything is written: the documents are still what the write expects.
      // SQLite asks in process; Postgres runs the check first in the batch of writes (no round trip of its own).
      if (!this.#pg) { const stale = this.#stale(ds, expected); if (stale.length) throw new StaleMirror(stale) }
      const agent = w.agent ? JSON.stringify(w.agent) : null
      // WS-X: the coalescing check reads first (one query), then every write goes in one batch: one round trip on
      // Postgres instead of two or three per document (a 200-document release publish was 400-600 round trips).
      // TES-570: the writes are handed on as they are built, STORE_LIMITS.commitStatements at a time: SQLite runs them
      // inside the transaction, Postgres queues them and sends a large queue in parts inside the same transaction
      // (../postgres/db.ts queue). Readers still see all of the commit or nothing of it, and a failure rolls it all back.
      const drop = this.#coalesced(ds, w)
      let part: [string, unknown[]][] = this.#pg ? [[ASSERT_REVISIONS, [ds.id, JSON.stringify(Object.fromEntries(expected))]]] : []
      const put = (sql: string, params: unknown[]) => {
        part.push([sql, params])
        if (part.length >= STORE_LIMITS.commitStatements) { runQueued(this.db, part); part = [] }
      }
      for (const [id, rev] of drop) put(DROP_REV, [ds.id, id, rev])
      for (const d of w.upserts) {
        const v = w.validation.get(d._id)
        const isDraft = d._id.startsWith('drafts.')
        const issues = v ? [...v.errors, ...v.warnings].slice(0, 50) : []
        const json = JSON.stringify(d) // the row and its revision hold the same text
        put(UPSERT, [ds.id, d._id, isDraft ? d._id.slice(7) : d._id, isDraft ? 1 : 0, d._type, String(d._rev), String(d._createdAt), String(d._updatedAt),
          json, w.schemaVersion, v?.errors.length ?? 0, v?.warnings.length ?? 0, issues.length ? JSON.stringify(issues) : null])
        put(REV, [ds.id, d._id, String(d._rev), w.transactionId, w.author, w.kinds.get(d._id) ?? 'edit', json, now, agent])
      }
      for (const id of w.deletes) {
        put(DELETE_DOC, [ds.id, id])
        put(REV, [ds.id, id, w.transactionId, w.transactionId, w.author, w.kinds.get(id) ?? 'delete', null, now, agent])
      }
      // 0.40 (TES-387): a write that creates an id again takes it out of the Trash; deleted documents go in.
      const back = [...new Set(w.upserts.filter((d) => !w.previous?.get(d._id)).map((d) => baseOf(d._id)))]
      for (let i = 0; i < back.length; i += IN_CHUNK) {
        const ids = back.slice(i, i + IN_CHUNK)
        put(`DELETE FROM trash WHERE dataset_id = ? AND document_id IN (${ids.map(() => '?').join(',')})`, [ds.id, ...ids])
      }
      for (const t of w.trash ?? []) {
        put(TRASH_PUT, [ds.id, t.id, t.type, t.title, t.published ? JSON.stringify(t.published) : null, t.draft ? JSON.stringify(t.draft) : null,
          w.transactionId, w.author, agent, now, t.children?.length ? JSON.stringify(t.children) : null])
      }
      const txRow = [w.transactionId, ds.id, w.author, JSON.stringify(w.mutations), JSON.stringify([...w.upserts.map((d) => d._id), ...w.deletes]), now, agent]
      // TES-285: queued, not sent: on Postgres the writes ride with COMMIT (or the outbox's first read), so a commit
      // is one round trip when nothing inside it needs an answer from the database.
      if (this.#pg) part.push([TX_INSERT, txRow])
      runQueued(this.db, part)
      // SQLite: the transaction row last, on its own, for its rowid (the change feed tells this process's rows apart).
      if (!this.#pg) row = Number(stmt(this.db, TX_INSERT).run(...txRow).lastInsertRowid)
      // TES-147: the outbox (webhook deliveries, route index) runs inside the transaction and sees the write in
      // memory; if it throws, the rows roll back and the in-memory state is restored.
      if (w.inTransaction) {
        undo = this.#apply(ds, w)
        w.inTransaction()
      }
    }) } catch (e) {
      // The outbox failed, or (Postgres) a queued write or COMMIT itself: nothing was written, so restore memory.
      ;(undo as (() => void) | null)?.()
      const stale = staleIds(e)
      if (!stale) throw e
      // Another process changed what this write was built from: reload the dataset, and let the caller read again.
      this.#drop(ds.id)
      throw changedElsewhere(stale)
    }
    if (row) this.#feed.committed(row, w.transactionId)
    if (!undo) this.#apply(ds, w)
  }

  /**
   * 2026-12-02: the revision each written document had when the write was prepared (null: absent), with its draft or
   * published counterpart (a draft is made from the published version, a publish from the draft): from `w.previous`
   * when it has the id (taken from the mirror while preparing), else from the mirror now.
   */
  #expected(ds: Dataset, w: PreparedWrite): Map<string, string | null> {
    const m = this.load(ds)
    const out = new Map<string, string | null>()
    const add = (id: string) => {
      if (out.has(id)) return
      const d = w.previous?.has(id) ? w.previous.get(id) : m.get(id)
      out.set(id, d ? String(d._rev) : null)
    }
    for (const id of [...w.upserts.map((d) => d._id), ...w.deletes]) { add(id); add(id.startsWith('drafts.') ? id.slice(7) : `drafts.${id}`) }
    return out
  }

  /** SQLite: the ids whose stored revision is not the expected one (an absent row counts as null). */
  #stale(ds: Dataset, expected: Map<string, string | null>): string[] {
    const ids = [...expected.keys()]
    const stored = new Map<string, string>()
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const part = ids.slice(i, i + IN_CHUNK)
      for (const r of stmt(this.db, `SELECT id, rev FROM documents WHERE dataset_id = ? AND id IN (${part.map(() => '?').join(',')})`).all(ds.id, ...part) as { id: string; rev: string }[]) stored.set(r.id, r.rev)
    }
    return ids.filter((id) => (stored.get(id) ?? null) !== expected.get(id))
  }

  /**
   * Edits by the same author within a minute replace the previous edit revision instead of adding one (agent-tagged
   * revisions are never coalesced, WS-D: neither the new one nor the one before it; TES-771: a reviewer's own edit right
   * after the AI change they approved keeps both revisions). Returns the revisions to drop: [documentId, rev].
   */
  #coalesced(ds: Dataset, w: PreparedWrite): [string, string][] {
    if (w.agent) return []
    const ids = [...new Set(w.upserts.filter((d) => (w.kinds.get(d._id) ?? 'edit') === 'edit').map((d) => d._id))]
    if (!ids.length) return []
    // `rowid`: writes of the same millisecond, in the order they were made. The wrong one here is a lost revision.
    type Last = { document_id: string; rev: string; author: string; kind: string; created_at: string; agent: string | null }
    const rows: Last[] = []
    if (ids.length === 1) rows.push(...(stmt(this.db, `SELECT document_id, rev, author, kind, created_at, agent FROM ${this.#revisionsByDocument} WHERE dataset_id = ? AND document_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).all(ds.id, ids[0]) as Last[]))
    else {
      // TES-509: in parts. One IN list with every id failed a commit of more than 32,766 edits on SQLite ("too many SQL variables").
      for (let i = 0; i < ids.length; i += STORE_LIMITS.coalesceIds) {
        const part = ids.slice(i, i + STORE_LIMITS.coalesceIds)
        for (const r of this.db.prepare(`SELECT document_id, rev, author, kind, created_at, agent FROM (
          SELECT document_id, rev, author, kind, created_at, agent, ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY created_at DESC, rowid DESC) AS n
          FROM revisions WHERE dataset_id = ? AND document_id IN (${part.map(() => '?').join(',')})) AS latest WHERE n = 1`).all(ds.id, ...part) as Last[]) rows.push(r)
      }
    }
    const out: [string, string][] = []
    for (const prev of rows) {
      if (prev.kind === 'edit' && !prev.agent && prev.author === w.author && Date.now() - Date.parse(prev.created_at) < COALESCE_MS) out.push([prev.document_id, prev.rev])
    }
    return out
  }

  /** Apply a write to the in-memory snapshot; returns a function that restores the previous state. */
  #apply(ds: Dataset, w: PreparedWrite): () => void {
    const m = this.load(ds)
    const from = this.#gen.get(ds.id)
    const prev = new Map<string, Doc | undefined>()
    for (const d of w.upserts) if (!prev.has(d._id)) prev.set(d._id, m.get(d._id))
    for (const id of w.deletes) if (!prev.has(id)) prev.set(id, m.get(id))
    for (const d of w.upserts) m.set(d._id, d)
    for (const id of w.deletes) m.delete(id)
    this.#gen.set(ds.id, ++this.#counter)
    if (from !== undefined) this.#applied.set(ds.id, { from, to: this.#counter })
    // TES-735: kept for changesSince (a few writes, and none that changes many documents: their prev documents stay alive).
    let log = this.#log.get(ds.id)
    if (from === undefined || prev.size > LOG_IDS) this.#log.delete(ds.id)
    else {
      if (!log) this.#log.set(ds.id, (log = []))
      log.push({ from, to: this.#counter, prev })
      let ids = 0
      for (const e of log) ids += e.prev.size
      while (log.length > LOG_WRITES || ids > LOG_IDS) ids -= log.shift()!.prev.size
    }
    return () => {
      for (const [id, d] of prev) { if (d) m.set(id, d); else m.delete(id) }
      this.#gen.set(ds.id, ++this.#counter)
    }
  }

  hasTransaction(ds: Dataset, id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM transactions WHERE dataset_id = ? AND id = ?').get(ds.id, id)
  }

  /**
   * The revisions of one document, newest first, by their index. Without statistics (the default) SQLite otherwise reads
   * the dataset's revisions backwards in time until it has enough of the document's, because that order needs no sort:
   * all of them for an old document. Postgres keeps statistics and has no such clause.
   */
  get #revisionsByDocument(): string { return this.#pg ? 'revisions' : 'revisions INDEXED BY revisions_doc_time' }

  history(ds: Dataset, id: string, limit: number): RevisionMeta[] {
    // One index range per id (revisions_doc_time: dataset, document, newest first), merged. `document_id IN (?, ?)
    // ORDER BY created_at` made SQLite walk every revision of the dataset by time instead (it keeps no statistics):
    // 70 ms per call at 200,000 revisions, growing with the dataset. At the same time: the published document before its
    // draft (a publish writes both), then the later write first.
    const one = `SELECT rev, transaction_id, author, kind, created_at, snapshot IS NULL AS deleted, agent, document_id, rowid AS seq FROM ${this.#revisionsByDocument} WHERE dataset_id = ? AND document_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`
    const draft = `drafts.${id.replace(/^drafts\./, '')}`
    const rows = (id === draft
      ? stmt(this.db, one).all(ds.id, id, limit)
      : stmt(this.db, `SELECT rev, transaction_id, author, kind, created_at, deleted, agent, document_id FROM (SELECT * FROM (${one}) AS a UNION ALL SELECT * FROM (${one}) AS b) AS u ORDER BY created_at DESC, CASE WHEN document_id LIKE 'drafts.%' THEN 1 ELSE 0 END, seq DESC LIMIT ?`)
        .all(ds.id, id, limit, ds.id, draft, limit, limit)) as any[]
    return rows.map((r) => ({ rev: r.rev, transactionId: r.transaction_id, author: r.author, kind: r.kind, createdAt: r.created_at, deleted: !!r.deleted, agent: r.agent ? JSON.parse(r.agent) : null,
      version: String(r.document_id).startsWith('drafts.') ? 'draft' as const : 'published' as const }))
  }

  lastRevisionOf(ds: Dataset, ids: readonly string[], kinds: readonly string[], limit: number): Map<string, string> {
    const out = new Map<string, string>()
    const bases = [...new Set(ids)]
    for (let i = 0; i < bases.length; i += 500) {
      const part = bases.slice(i, i + 500)
      const found = new Map<string, { n: number; at: string | null }>()
      const rows = stmt(this.db, `SELECT document_id, COUNT(*) AS n, MAX(CASE WHEN snapshot IS NOT NULL AND kind IN (${kinds.map(() => '?').join(',')}) THEN created_at END) AS at
        FROM revisions WHERE dataset_id = ? AND ${inJson(this.db, 'document_id')} GROUP BY document_id`)
        .all(...kinds, ds.id, JSON.stringify(part.flatMap((id) => [id, `drafts.${id}`]))) as { document_id: string; n: number; at: string | null }[]
      for (const r of rows) {
        const base = baseOf(r.document_id), f = found.get(base)
        found.set(base, { n: (f?.n ?? 0) + Number(r.n), at: f?.at && (!r.at || f.at > r.at) ? f.at : r.at })
      }
      for (const [id, f] of found) {
        // With more revisions than the limit, the newest of these kinds may be older than the ones that count.
        const at = f.n <= limit ? f.at : this.history(ds, id, limit).find((r) => kinds.includes(r.kind) && !r.deleted)?.createdAt
        if (at) out.set(id, at)
      }
    }
    return out
  }

  writesTo(ds: Dataset, ids: readonly string[], from: string): Map<string, WriteLogEntry[]> | null {
    // One index range (transactions_dataset: dataset, time). A few ids are matched in SQL first; the ids of each write
    // are compared exactly.
    const few = ids.length <= 20
    const rows = this.db.prepare(`SELECT id, author, agent, created_at, document_ids FROM transactions WHERE dataset_id = ? AND created_at >= ?${few ? ` AND (${ids.map(() => `document_ids LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})` : ''} ORDER BY created_at LIMIT ?`)
      .all(ds.id, from, ...(few ? ids.map((id) => `%${likeEscape(id)}"%`) : []), MAX_LOG_ROWS + 1) as { id: string; author: string; agent: string | null; created_at: string; document_ids: string }[]
    if (rows.length > MAX_LOG_ROWS) return null
    const out = new Map<string, WriteLogEntry[]>(ids.map((id) => [id, []]))
    for (const r of rows) {
      const written = JSON.parse(r.document_ids) as string[]
      const entry: WriteLogEntry = { transactionId: r.id, author: r.author, agent: r.agent ? JSON.parse(r.agent) : null, createdAt: r.created_at, published: new Set(written.filter((id) => baseOf(id) === id)) }
      for (const id of new Set(written.map(baseOf))) out.get(id)?.push(entry)
    }
    return out
  }

  revision(ds: Dataset, id: string, rev: string): Doc | null {
    const base = id.replace(/^drafts\./, '')
    const r = this.db.prepare('SELECT snapshot FROM revisions WHERE dataset_id = ? AND document_id IN (?, ?) AND rev = ? ORDER BY snapshot IS NULL LIMIT 1').get(ds.id, base, `drafts.${base}`, rev) as { snapshot: string | null } | undefined
    return r?.snapshot ? JSON.parse(r.snapshot) : null
  }

  issues(ds: Dataset) {
    return (stmt(this.db, ISSUES_SQL).all(ds.id, ds.id) as any[])
      .map((r) => ({ id: r.id, type: r.type, errors: r.error_count, warnings: r.warning_count, issues: r.issues ? JSON.parse(r.issues) : [] }))
  }

  /** TES-541: one batch per call (queued, so on Postgres the rows ride with COMMIT: one round trip). */
  setValidation(ds: Dataset, rows: { id: string; schemaVersion: number; result: ValidationResult }[]) {
    if (!rows.length) return
    tx(this.db, () => runQueued(this.db, rows.map((r) => {
      const issues = [...r.result.errors, ...r.result.warnings].slice(0, 50)
      return [SET_VALIDATION, [r.schemaVersion, r.result.errors.length, r.result.warnings.length, issues.length ? JSON.stringify(issues) : null, ds.id, r.id]] as [string, unknown[]]
    })))
  }

  /**
   * WS-I: erase revisions of these documents and redact the payloads of transactions that touched them.
   * TES-469: transactions have no index by document. A few ids are matched in SQL (one LIKE per id, one pass over the
   * dataset's transactions); more ids are matched in one pass that reads the dataset's transaction id lists in key
   * order, 5000 at a time, and checks them against a set (before: one pass per id). Revisions and Trash rows go by IN
   * lists on their keys.
   */
  purgeHistory(ds: Dataset, ids: string[]) {
    this.#purgeHistory(ds, ids)
    this.hooks.afterPurge.run(ds, ids)
  }

  #purgeHistory(ds: Dataset, ids: string[]) {
    const unique = [...new Set(ids)]
    if (!unique.length) return
    const inList = (n: number) => Array.from({ length: n }, () => '?').join(',')
    const REDACT = `UPDATE transactions SET mutations = '[{"redacted":"erased"}]' WHERE dataset_id = ? AND`
    tx(this.db, () => {
      for (let i = 0; i < unique.length; i += 500) {
        const part = unique.slice(i, i + 500)
        this.db.prepare(`DELETE FROM revisions WHERE dataset_id = ? AND document_id IN (${inList(part.length)})`).run(ds.id, ...part)
      }
      const wanted = new Set(unique)
      const touches = (list: string) => { try { return (JSON.parse(list) as unknown[]).some((d) => typeof d === 'string' && wanted.has(d)) } catch { return false } }
      const redact = (hit: string[]) => {
        for (let i = 0; i < hit.length; i += 500) {
          const part = hit.slice(i, i + 500)
          this.db.prepare(`${REDACT} id IN (${inList(part.length)})`).run(ds.id, ...part)
        }
      }
      if (unique.length <= 20) {
        // The id as it stands in the JSON list, quotes included ("a" never matches "ab"). LIKE wildcards in it are
        // escaped, not removed: "_" is a legal id character, and without it the pattern matched nothing.
        // TES-617: LIKE ignores case (SQLite for ASCII, ILIKE on Postgres) and ids do not, so the hits are a superset:
        // only the transactions whose id list holds the exact id are redacted ("Promo" is not "promo").
        const rows = this.db.prepare(`SELECT id, document_ids FROM transactions WHERE dataset_id = ? AND (${unique.map(() => `document_ids LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`)
          .all(ds.id, ...unique.map((id) => `%${likeEscape(JSON.stringify(id))}%`)) as { id: string; document_ids: string }[]
        redact(rows.filter((r) => touches(r.document_ids)).map((r) => r.id))
      } else {
        const read = this.db.prepare('SELECT id, document_ids FROM transactions WHERE dataset_id = ? AND id > ? ORDER BY id LIMIT 5000')
        for (let after = ''; ;) {
          const rows = read.all(ds.id, after) as { id: string; document_ids: string }[]
          redact(rows.filter((r) => touches(r.document_ids)).map((r) => r.id))
          if (rows.length < 5000) break
          after = rows[rows.length - 1].id
        }
      }
      // 0.40 (TES-387): an erased document leaves the Trash too
      const bases = [...new Set(unique.map(baseOf))]
      for (let i = 0; i < bases.length; i += 500) {
        const part = bases.slice(i, i + 500)
        this.db.prepare(`DELETE FROM trash WHERE dataset_id = ? AND document_id IN (${inList(part.length)})`).run(ds.id, ...part)
      }
    })
  }

  // ------------------------------------------------------------ 0.40 (TES-387): the Trash
  #trashWhere(ds: Dataset, q: Partial<TrashQuery>): { where: string; params: unknown[] } {
    const w = ['dataset_id = ?']
    const p: unknown[] = [ds.id]
    const list = (col: string, ids: string[], not = false) => {
      if (!ids.length) { if (!not) w.push('1 = 0'); return }
      w.push(`${col} ${not ? 'NOT IN' : 'IN'} (${ids.map(() => '?').join(',')})`); p.push(...ids)
    }
    if (q.allow) list('type', q.allow)
    if (q.deny?.length) list('type', q.deny, true)
    if (q.exclude?.length) { w.push(inJson(this.db, 'document_id', true)); p.push(JSON.stringify(q.exclude)) } // TES-556; TES-850: one JSON parameter, any number of ids
    if (q.types?.length) list('type', q.types)
    if (q.deletedBy) { w.push('deleted_by = ?'); p.push(q.deletedBy) }
    if (q.from) { w.push('deleted_at >= ?'); p.push(q.from) }
    if (q.to) { w.push('deleted_at < ?'); p.push(q.to) }
    if (q.q) {
      const like = `%${likeEscape(q.q)}%`
      w.push(`(COALESCE(title, '') LIKE ? ${LIKE_ESCAPE} OR document_id LIKE ? ${LIKE_ESCAPE})`); p.push(like, like)
    }
    return { where: w.join(' AND '), params: p }
  }

  #trashRow(r: any, full: boolean): TrashRow {
    const row: TrashRow = { id: r.document_id, type: r.type, title: r.title ?? null, deletedAt: r.deleted_at, deletedBy: r.deleted_by, agent: r.agent ? JSON.parse(r.agent) : null,
      transactionId: r.transaction_id, hasPublished: full ? r.published !== null : !!Number(r.has_published), hasDraft: full ? r.draft !== null : !!Number(r.has_draft) }
    if (full) { row.published = r.published ? JSON.parse(r.published) : null; row.draft = r.draft ? JSON.parse(r.draft) : null; row.children = r.children ? JSON.parse(r.children) : null; row.releaseVersions = r.release_versions ? JSON.parse(r.release_versions) : null }
    return row
  }

  trashList(ds: Dataset, q: TrashQuery): { rows: TrashRow[]; total: number } {
    const { where, params } = this.#trashWhere(ds, q)
    const dir = q.order === 'asc' ? 'ASC' : 'DESC'
    const order = q.sort === 'title' ? `CASE WHEN title IS NULL THEN 1 ELSE 0 END, lower(title) ${dir}, deleted_at DESC`
      : q.sort === 'type' ? `type ${dir}, deleted_at DESC` : `deleted_at ${dir}, document_id`
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM trash WHERE ${where}`).get(...(params as any[])) as { n: number }).n)
    const rows = this.db.prepare(`SELECT ${TRASH_COLS} FROM trash WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...(params as any[]), Math.max(1, Math.floor(q.limit)), Math.max(0, Math.floor(q.offset))) as any[]
    return { rows: rows.map((r) => this.#trashRow(r, false)), total }
  }

  trashFacets(ds: Dataset, scope: Pick<TrashQuery, 'allow' | 'deny' | 'exclude'>) {
    const { where, params } = this.#trashWhere(ds, scope)
    const types = (this.db.prepare(`SELECT type, COUNT(*) AS n FROM trash WHERE ${where} GROUP BY type ORDER BY type`).all(...(params as any[])) as any[]).map((r) => ({ type: r.type as string, count: Number(r.n) }))
    const deletedBy = (this.db.prepare(`SELECT deleted_by, COUNT(*) AS n FROM trash WHERE ${where} GROUP BY deleted_by ORDER BY n DESC`).all(...(params as any[])) as any[]).map((r) => ({ id: r.deleted_by as string, count: Number(r.n) }))
    return { types, deletedBy }
  }

  trashItem(ds: Dataset, id: string): TrashRow | null {
    const r = this.db.prepare('SELECT * FROM trash WHERE dataset_id = ? AND document_id = ?').get(ds.id, baseOf(id)) as any
    return r ? this.#trashRow(r, true) : null
  }

  trashOfTypes(ds: Dataset, types: string[]): TrashRow[] {
    if (!types.length) return []
    return (this.db.prepare(`SELECT * FROM trash WHERE dataset_id = ? AND ${inJson(this.db, 'type')}`).all(ds.id, JSON.stringify([...new Set(types)].sort())) as any[]).map((r) => this.#trashRow(r, true))
  }

  trashIds(ds: Dataset): string[] {
    return (this.db.prepare('SELECT document_id FROM trash WHERE dataset_id = ?').all(ds.id) as { document_id: string }[]).map((r) => r.document_id)
  }

  trashExpired(ds: Dataset, before: string, limit: number): TrashRow[] {
    return (this.db.prepare('SELECT * FROM trash WHERE dataset_id = ? AND deleted_at < ? ORDER BY deleted_at LIMIT ?').all(ds.id, before, Math.max(1, Math.floor(limit))) as any[]).map((r) => this.#trashRow(r, true))
  }

  trashAttachVersions(ds: Dataset, id: string, versions: TrashReleaseVersion[]): void {
    this.db.prepare('UPDATE trash SET release_versions = ? WHERE dataset_id = ? AND document_id = ?').run(versions.length ? JSON.stringify(versions) : null, ds.id, baseOf(id))
  }

  trashRemove(ds: Dataset, ids: string[]): number {
    let n = 0
    const bases = [...new Set(ids.map(baseOf))]
    tx(this.db, () => {
      for (let i = 0; i < bases.length; i += IN_CHUNK) {
        const chunk = bases.slice(i, i + IN_CHUNK)
        n += Number(this.db.prepare(`DELETE FROM trash WHERE dataset_id = ? AND document_id IN (${chunk.map(() => '?').join(',')})`).run(ds.id, ...chunk).changes)
      }
    })
    return n
  }

  /**
   * TES-014: revisions past both retention limits (age and per-document count); see ContentStore.retentionCandidates.
   * TES-469: one page of documents at a time (keyset on document_id over the primary key), so the caller can let the
   * event loop run between pages; the whole dataset in one window query blocked it for 0.3 s (SQLite) to 0.8 s
   * (Postgres) per 200,000 revisions.
   */
  retentionCandidates(ds: Dataset, opts: { before: string; keepLast: number; after?: string; revisions?: number }): { candidates: RetentionCandidate[]; next: string | null } {
    // A page is about `revisions` rows of the (dataset_id, document_id, rev) key: the documents they belong to, the
    // last one dropped when it may continue past the page (it starts the next page). A document with more revisions
    // than that is a page of its own.
    const limit = Math.max(10, Math.min(opts.revisions ?? 5000, 100_000))
    const keys = (this.db.prepare('SELECT document_id AS id FROM revisions WHERE dataset_id = ? AND document_id > ? ORDER BY document_id LIMIT ?')
      .all(ds.id, opts.after ?? '', limit) as { id: string }[]).map((r) => r.id)
    if (!keys.length) return { candidates: [], next: null }
    const full = keys.length < limit
    let ids = [...new Set(keys)]
    if (!full && ids.length > 1) ids = ids.slice(0, -1)
    const next = full && ids.length === new Set(keys).size ? null : ids[ids.length - 1]
    // Draft and published revisions count together. "drafts.x" sorts away from "x", so a draft id whose published id
    // has revisions of its own is left to the page that holds the published id (each document is counted once).
    const onPage = new Set(ids)
    const draftBases = ids.filter((id) => id.startsWith('drafts.') && !onPage.has(id.slice(7))).map((id) => id.slice(7))
    const published = new Set<string>()
    for (let i = 0; i < draftBases.length; i += 500) {
      const part = draftBases.slice(i, i + 500)
      for (const r of this.db.prepare(`SELECT DISTINCT document_id AS id FROM revisions WHERE dataset_id = ? AND document_id IN (${part.map(() => '?').join(',')})`).all(ds.id, ...part) as { id: string }[]) published.add(r.id)
    }
    const bases = [...new Set(ids.map((id) => (id.startsWith('drafts.') ? id.slice(7) : id)))].filter((b) => onPage.has(b) || !published.has(b))
    if (!bases.length) return { candidates: [], next }
    const members = bases.flatMap((b) => [b, `drafts.${b}`])
    const rows = this.db.prepare(`SELECT document_id, rev, kind, created_at FROM (
        SELECT document_id, rev, kind, created_at, ROW_NUMBER() OVER (
          PARTITION BY CASE WHEN document_id LIKE 'drafts.%' THEN substr(document_id, 8) ELSE document_id END
          ORDER BY created_at DESC, rowid DESC) AS n
        FROM revisions WHERE dataset_id = ? AND document_id IN (${members.map(() => '?').join(',')})) ranked
      WHERE n > ? AND created_at < ? ORDER BY document_id, created_at`).all(ds.id, ...members, Math.max(0, Math.floor(opts.keepLast)), opts.before) as any[]
    return { candidates: rows.map((r) => ({ documentId: r.document_id, rev: r.rev, kind: r.kind, createdAt: r.created_at })), next }
  }

  /** TES-014: delete revision rows (one transaction). */
  deleteRevisions(ds: Dataset, rows: { documentId: string; rev: string }[]): number {
    if (!rows.length) return 0
    let n = 0
    tx(this.db, () => {
      const del = this.db.prepare('DELETE FROM revisions WHERE dataset_id = ? AND document_id = ? AND rev = ?')
      for (const r of rows) n += Number(del.run(ds.id, r.documentId, r.rev).changes)
    })
    return n
  }

  /**
   * Dataset detail: GROUP BY over the dataset's documents by primary key (type and is_draft come before `doc` in the
   * row, so no document body is read) and COUNT over the revision and transaction indexes.
   * Only the asset documents' `size` is read from bodies, and only when the mirror is not loaded.
   */
  stats(ds: Dataset): DatasetStoreStats {
    const types = new Map<string, { type: string; published: number; drafts: number }>()
    for (const r of this.db.prepare('SELECT type, is_draft, COUNT(*) AS n FROM documents WHERE dataset_id = ? GROUP BY type, is_draft').all(ds.id) as { type: string; is_draft: number; n: number }[]) {
      const t = types.get(r.type) ?? { type: r.type, published: 0, drafts: 0 }
      if (Number(r.is_draft)) t.drafts += Number(r.n); else t.published += Number(r.n)
      types.set(r.type, t)
    }
    const assetBytes: Record<string, number> = {}
    const addAsset = (type: string, size: unknown) => { assetBytes[type] = (assetBytes[type] ?? 0) + (typeof size === 'number' && Number.isFinite(size) ? size : 0) }
    this.#sync()
    const cached = this.#cache.get(ds.id)
    if (cached) { for (const d of cached.values()) if (ASSET_TYPES.has(d._type) && !d._id.startsWith('drafts.')) addAsset(d._type, d.size) }
    else {
      const names = [...ASSET_TYPES]
      for (const r of this.db.prepare(`SELECT type, doc FROM documents WHERE dataset_id = ? AND is_draft = 0 AND type IN (${names.map(() => '?').join(',')})`).iterate(ds.id, ...names) as Iterable<{ type: string; doc: string }>) {
        try { addAsset(r.type, (JSON.parse(r.doc) as Doc).size) } catch { addAsset(r.type, 0) }
      }
    }
    const rev = this.db.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM revisions WHERE dataset_id = ?').get(ds.id) as { n: number; oldest: string | null } | undefined
    const txs = this.db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE dataset_id = ?').get(ds.id) as { n: number } | undefined
    const last = this.db.prepare('SELECT id, author, created_at FROM transactions WHERE dataset_id = ? ORDER BY created_at DESC LIMIT 1').get(ds.id) as { id: string; author: string; created_at: string } | undefined
    return {
      types: [...types.values()], assetBytes,
      history: { revisions: Number(rev?.n ?? 0), oldestRevision: rev?.oldest ?? null, transactions: Number(txs?.n ?? 0) },
      lastWrite: last ? { at: last.created_at, author: last.author, transactionId: last.id } : null,
    }
  }

  dropDataset(ds: Dataset) {
    this.#dropDataset(ds)
    this.hooks.afterDrop.run(ds)
  }

  #dropDataset(ds: Dataset) {
    tx(this.db, () => { // TES-469: both or neither
      this.db.prepare('DELETE FROM revisions WHERE dataset_id = ?').run(ds.id)
      this.db.prepare('DELETE FROM trash WHERE dataset_id = ?').run(ds.id) // 0.40 (TES-387)
    })
    this.#cache.delete(ds.id)
    this.#log.delete(ds.id)
  }

  copyDataset(from: Dataset, to: Dataset) {
    const id = newTxId()
    let row = 0
    tx(this.db, () => {
      this.db.prepare(`INSERT INTO documents (dataset_id,id,base_id,is_draft,type,rev,created_at,updated_at,doc,schema_version,error_count,warning_count,issues)
        SELECT ?, id, base_id, is_draft, type, rev, created_at, updated_at, doc, schema_version, error_count, warning_count, issues FROM documents WHERE dataset_id = ?`).run(to.id, from.id)
      // 2026-12-02: a transaction row like every content commit's, so other processes' mirrors of the dataset follow.
      row = Number(stmt(this.db, TX_INSERT).run(id, to.id, 'system', JSON.stringify([{ system: 'copy', from: from.name }]), '[]', nowIso(), null).lastInsertRowid)
    })
    if (row && !this.#pg) this.#feed.committed(row, id)
    this.#drop(to.id)
  }
}

/** SQLite: documents another process changed between preparing a write and committing it. */
class StaleMirror extends Error {
  ids: string[]
  constructor(ids: string[]) { super(`separe_stale_document ${ids[0]}`); this.ids = ids }
}

/** The documents a failed commit found changed by another process (SQLite: all; Postgres: the first), or null. */
function staleIds(e: unknown): string[] | null {
  if (e instanceof StaleMirror) return e.ids
  const err = e as { code?: unknown; message?: unknown } | null
  if (err?.code !== STALE_CODE) return null
  const m = /separe_stale_document (\S+)/.exec(String(err.message ?? ''))
  return m ? [m[1]] : []
}

function changedElsewhere(ids: string[]): SepareError {
  const what = ids.length === 1 ? `Document ${ids[0]}` : ids.length ? `${ids.length} documents` : 'A document of this write'
  return new SepareError(409, 'revision_mismatch', `${what} changed in another process (the CLI, another server) while this write was prepared; nothing was written`, {
    details: { reason: 'changed_elsewhere', documents: ids.slice(0, 20) },
    hint: 'Read the document again and retry: the server has reloaded the dataset',
  })
}

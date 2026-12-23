// TES-010: SQL for releases, version documents, single-document schedules and scheduler leases (admin database).
// Postgres (WS-P) implements the same class shape after merging.
import type { DatabaseSync } from 'node:sqlite'
import { stmt, tx, runBatch, runQueued } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import type { Doc } from '../query/index.ts'
import { LIKE_ESCAPE, likeEscape } from '../store/like.ts'
import { acquireLease as takeLease, releaseLease as giveUpLease, readLease } from '../store/leases.ts' // the scheduler leases
import { parentNotInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export type ReleaseType = 'asap' | 'scheduled' | 'undecided'
export type ReleaseState = 'active' | 'scheduled' | 'published' | 'archived'
export interface ReleaseError { code: string; message: string; at: string; details?: unknown }

/**
 * TES-981: who is responsible for a plan: the author id that planned it last (a person, a token, a connection), the
 * automation it came from (its own credential is replaced whenever it is enabled again) and who started the AI run.
 */
export interface Planner { id: string; automation?: string; /** An AI agent whose run the automation started: both need the right. */ agent?: true; starter?: { kind: 'user' | 'token' | 'personal'; id: string } }
/** Why planned publishing waits for a person (src/releases/planner.ts words them). */
export type WaitingCode = 'planner_removed' | 'planner_disabled' | 'planner_not_allowed' | 'credential_revoked' | 'agent_off' | 'automation_off'
export interface Waiting { since: string; code: WaitingCode }

export interface Release {
  id: string
  projectId: string
  datasetId: string
  title: string
  description: string
  releaseType: ReleaseType
  state: ReleaseState
  publishAt: string | null
  timezone: string | null
  reverts: string | null
  publishedAt: string | null
  publishedBy: string | null
  transactionId: string | null
  archivedAt: string | null
  error: ReleaseError | null
  createdBy: string
  /** TES-530: who scheduled it last (null until scheduled, and for rows from before) */
  scheduledBy: string | null
  /** TES-981: held back at its time, because whoever scheduled it may not publish it; it waits for a person. The state stays `scheduled`. */
  waiting: Waiting | null
  /** TES-770: what the release adds, changes and removes, in words (drafted by the AI or written by hand); null: none. */
  summary: ReleaseSummary | null
  createdAt: string
  updatedAt: string
}

/** TES-770: a release's stored summary. */
export interface ReleaseSummary {
  text: string
  /** Versions the summary could not read when it was drafted (the drafter's access, or a version that failed to load). */
  unreadable: number
  /** When the AI drafted it, who asked and with which model (null: written by hand). */
  draftedAt: string | null; draftedBy: string | null; model: string | null
  updatedAt: string; updatedBy: string
}

export interface ReleaseVersion {
  releaseId: string
  documentId: string
  action: 'upsert' | 'unpublish'
  type: string
  /** The version's content (`_id` is the base id); null for unpublish. */
  document: Doc | null
  rev: string
  baseRev: string | null
  previousRev: string | null
  publishedRev: string | null
  createdBy: string
  /** TES-584: who wrote what the version holds (the draft it started from included); they do not approve it. */
  editors?: string[] | null
  createdAt: string
  updatedAt: string
}

export interface DocumentSchedule {
  id: string
  projectId: string
  datasetId: string
  documentId: string
  action: 'publish' | 'unpublish'
  runAt: string
  timezone: string | null
  state: 'scheduled' | 'done' | 'failed' | 'cancelled'
  error: ReleaseError | null
  transactionId: string | null
  createdBy: string
  /** TES-981: who planned it last (who made it, moved it or took it over): it runs with their right to publish. */
  plannedBy: string
  /** TES-981: held back at its time, because whoever planned it may not publish the document; it waits for a person. */
  waiting: Waiting | null
  createdAt: string
  updatedAt: string
}

type Row = Record<string, any>
const json = <T>(s: string | null): T | null => (s ? JSON.parse(s) as T : null)
const toRelease = (r: Row): Release => ({
  id: r.id, projectId: r.project_id, datasetId: r.dataset_id, title: r.title, description: r.description, releaseType: r.release_type, state: r.state,
  publishAt: r.publish_at ?? null, timezone: r.timezone ?? null, reverts: r.reverts ?? null, publishedAt: r.published_at ?? null, publishedBy: r.published_by ?? null,
  transactionId: r.transaction_id ?? null, archivedAt: r.archived_at ?? null, error: json(r.error), createdBy: r.created_by, scheduledBy: r.scheduled_by ?? null, waiting: json(r.waiting ?? null), summary: json(r.summary ?? null), createdAt: r.created_at, updatedAt: r.updated_at,
})
const toVersion = (r: Row): ReleaseVersion => ({
  releaseId: r.release_id, documentId: r.document_id, action: r.action, type: r.doc_type, document: json(r.doc), rev: r.rev, baseRev: r.base_rev ?? null,
  previousRev: r.previous_rev ?? null, publishedRev: r.published_rev ?? null, createdBy: r.created_by, editors: json(r.editors ?? null), createdAt: r.created_at, updatedAt: r.updated_at,
})
const toSchedule = (r: Row): DocumentSchedule => ({
  id: r.id, projectId: r.project_id, datasetId: r.dataset_id, documentId: r.document_id, action: r.action, runAt: r.run_at, timezone: r.timezone ?? null,
  state: r.state, error: json(r.error), transactionId: r.transaction_id ?? null, createdBy: r.created_by,
  plannedBy: json<Planner>(r.planner ?? null)?.id ?? r.created_by, waiting: json(r.waiting ?? null), createdAt: r.created_at, updatedAt: r.updated_at,
})

const LIVE = parentNotInTrash('dataset_id', 'datasets')

export class ReleaseStore {
  db: DatabaseSync
  /** Bumped on every change of a dataset's versions or release states: release perspective views are cached by it. */
  #gen = new Map<string, number>()
  #counter = 0
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return stmt(this.db, sql).run(...p) }
  #bump(datasetId: string) { this.#gen.set(datasetId, ++this.#counter) }

  generation(datasetId: string): number {
    let g = this.#gen.get(datasetId)
    if (g === undefined) this.#gen.set(datasetId, (g = ++this.#counter))
    return g
  }

  /** Run fn in one SQLite transaction (nested calls join the outer one). */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    return tx(this.db, fn)
  }

  // ------------------------------------------------------------------ releases
  release(datasetId: string, id: string): Release | undefined {
    const r = this.#get('SELECT * FROM releases WHERE dataset_id = ? AND id = ?', datasetId, id)
    return r ? toRelease(r) : undefined
  }

  list(datasetId: string, states?: ReleaseState[]): Release[] {
    const rows = states?.length
      ? this.#all(`SELECT * FROM releases WHERE dataset_id = ? AND state IN (${states.map(() => '?').join(',')}) ORDER BY COALESCE(publish_at, '9999') ASC, created_at DESC`, datasetId, ...states)
      : this.#all("SELECT * FROM releases WHERE dataset_id = ? ORDER BY CASE state WHEN 'scheduled' THEN 0 WHEN 'active' THEN 1 WHEN 'published' THEN 2 ELSE 3 END, COALESCE(published_at, publish_at, created_at) DESC", datasetId)
    return rows.map(toRelease)
  }

  counts(datasetIds: string[]): Map<string, number> {
    const out = new Map<string, number>()
    if (!datasetIds.length) return out
    for (const r of this.#all(`SELECT release_id, COUNT(*) AS n FROM release_documents WHERE dataset_id IN (${datasetIds.map(() => '?').join(',')}) GROUP BY dataset_id, release_id`, ...datasetIds)) out.set(r.release_id, r.n)
    return out
  }

  create(r: Omit<Release, 'scheduledBy' | 'waiting' | 'summary' | 'publishedAt' | 'publishedBy' | 'transactionId' | 'archivedAt' | 'error' | 'createdAt' | 'updatedAt'>): Release {
    const now = nowIso()
    this.#run(`INSERT INTO releases (dataset_id,id,project_id,title,description,release_type,state,publish_at,timezone,reverts,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, r.datasetId, r.id, r.projectId, r.title, r.description, r.releaseType, r.state, r.publishAt, r.timezone, r.reverts, r.createdBy, now, now)
    this.#bump(r.datasetId)
    return this.release(r.datasetId, r.id)!
  }

  update(datasetId: string, id: string, patch: Partial<Pick<Release, 'title' | 'description' | 'releaseType' | 'state' | 'publishAt' | 'timezone' | 'publishedAt' | 'publishedBy' | 'transactionId' | 'archivedAt' | 'error' | 'scheduledBy' | 'summary'>> & { planner?: Planner },
    expect?: ReleaseState[]): boolean {
    const cols: Record<string, string> = { title: 'title', description: 'description', releaseType: 'release_type', state: 'state', publishAt: 'publish_at', timezone: 'timezone',
      publishedAt: 'published_at', publishedBy: 'published_by', transactionId: 'transaction_id', archivedAt: 'archived_at', error: 'error', scheduledBy: 'scheduled_by', summary: 'summary', planner: 'planner' }
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || !cols[k]) continue
      sets.push(`${cols[k]} = ?`)
      vals.push(k === 'error' || k === 'summary' || k === 'planner' ? (v ? JSON.stringify(v) : null) : v)
    }
    if (patch.state !== undefined || patch.publishAt !== undefined) sets.push('waiting = NULL') // TES-981: a person decided it
    sets.push('updated_at = ?')
    vals.push(nowIso())
    const guard = expect?.length ? ` AND state IN (${expect.map(() => '?').join(',')})` : ''
    const r = this.db.prepare(`UPDATE releases SET ${sets.join(', ')} WHERE dataset_id = ? AND id = ?${guard}`).run(...(vals as any[]), datasetId, id, ...(expect ?? []))
    if (r.changes) this.#bump(datasetId)
    return r.changes > 0
  }

  delete(datasetId: string, id: string) {
    this.#run('DELETE FROM releases WHERE dataset_id = ? AND id = ?', datasetId, id)
    this.#bump(datasetId)
  }

  /** TES-981: hold a due release back for a person. False when it waits already, or was published or unscheduled meanwhile. */
  holdRelease(datasetId: string, id: string, waiting: Waiting): boolean {
    const r = this.#run("UPDATE releases SET waiting = ?, updated_at = ? WHERE dataset_id = ? AND id = ? AND state = 'scheduled' AND waiting IS NULL", JSON.stringify(waiting), nowIso(), datasetId, id)
    if (r.changes) this.#bump(datasetId)
    return r.changes > 0
  }
  /** TES-981: who is responsible for a scheduled release: who scheduled it (its creator for rows from before that was kept). */
  releasePlanner(r: Release): Planner {
    return json<Planner>(this.#get('SELECT planner FROM releases WHERE dataset_id = ? AND id = ?', r.datasetId, r.id)?.planner ?? null) ?? { id: r.scheduledBy ?? r.createdBy }
  }
  /** TES-985: give a scheduled release to another planner; false when it is not planned any more, or waits for a person. */
  handOverRelease(datasetId: string, id: string, planner: Planner): boolean {
    const r = this.#run("UPDATE releases SET planner = ?, scheduled_by = ?, updated_at = ? WHERE dataset_id = ? AND id = ? AND state = 'scheduled' AND waiting IS NULL", JSON.stringify(planner), planner.id, nowIso(), datasetId, id)
    if (r.changes) this.#bump(datasetId)
    return r.changes > 0
  }

  /** Scheduled releases due at `now`, oldest first (the ones that wait for a person are not). */
  dueReleases(now: string): Release[] {
    return this.#all(`SELECT * FROM releases WHERE state = 'scheduled' AND waiting IS NULL AND publish_at <= ? AND ${LIVE} ORDER BY publish_at`, now).map(toRelease)
  }
  /** Earliest pending publish time (releases and single-document schedules), for the scheduler's precise timer. */
  nextDue(): string | null {
    const a = this.#get(`SELECT MIN(publish_at) AS t FROM releases WHERE state = 'scheduled' AND waiting IS NULL AND ${LIVE}`)?.t ?? null
    const b = this.#get(`SELECT MIN(run_at) AS t FROM document_schedules WHERE state = 'scheduled' AND waiting IS NULL AND ${LIVE}`)?.t ?? null
    return a && b ? (a < b ? a : b) : a ?? b
  }

  // ------------------------------------------------------------------ versions
  versions(datasetId: string, releaseId: string): ReleaseVersion[] {
    return this.#all('SELECT * FROM release_documents WHERE dataset_id = ? AND release_id = ? ORDER BY created_at, document_id', datasetId, releaseId).map(toVersion)
  }
  version(datasetId: string, releaseId: string, documentId: string): ReleaseVersion | undefined {
    const r = this.#get('SELECT * FROM release_documents WHERE dataset_id = ? AND release_id = ? AND document_id = ?', datasetId, releaseId, documentId)
    return r ? toVersion(r) : undefined
  }
  /** Releases (any state) that hold a version of this document. */
  versionsOf(datasetId: string, documentId: string): ReleaseVersion[] {
    return this.#all('SELECT * FROM release_documents WHERE dataset_id = ? AND document_id = ? ORDER BY created_at', datasetId, documentId).map(toVersion)
  }
  /** Document ids per open (active or scheduled) release of a dataset: badges in document lists. */
  openMembership(datasetId: string): { documentId: string; releaseId: string; action: 'upsert' | 'unpublish'; type: string }[] {
    return this.#all(`SELECT d.document_id, d.release_id, d.action, d.doc_type FROM release_documents d JOIN releases r ON r.dataset_id = d.dataset_id AND r.id = d.release_id
      WHERE d.dataset_id = ? AND r.state IN ('active','scheduled')`, datasetId).map((r) => ({ documentId: r.document_id, releaseId: r.release_id, action: r.action, type: r.doc_type }))
  }

  putVersion(datasetId: string, v: Omit<ReleaseVersion, 'createdAt' | 'updatedAt' | 'previousRev' | 'publishedRev'>) {
    const now = nowIso()
    this.#run(`INSERT INTO release_documents (dataset_id,release_id,document_id,action,doc_type,doc,rev,base_rev,created_by,editors,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (dataset_id,release_id,document_id) DO UPDATE SET action=excluded.action, doc_type=excluded.doc_type, doc=excluded.doc, rev=excluded.rev, editors=excluded.editors, updated_at=excluded.updated_at`,
    datasetId, v.releaseId, v.documentId, v.action, v.type, v.document ? JSON.stringify(v.document) : null, v.rev, v.baseRev, v.createdBy, v.editors ? JSON.stringify(v.editors) : null, now, now)
    this.#run('UPDATE releases SET updated_at = ? WHERE dataset_id = ? AND id = ?', now, datasetId, v.releaseId)
    this.#bump(datasetId)
  }

  /** TES-291: many versions of one release in one batch (one round trip on Postgres; call inside transaction()). */
  putVersions(datasetId: string, releaseId: string, list: Omit<ReleaseVersion, 'createdAt' | 'updatedAt' | 'previousRev' | 'publishedRev'>[]) {
    if (!list.length) return
    const now = nowIso()
    const items: [string, unknown[]][] = list.map((v) => [`INSERT INTO release_documents (dataset_id,release_id,document_id,action,doc_type,doc,rev,base_rev,created_by,editors,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (dataset_id,release_id,document_id) DO UPDATE SET action=excluded.action, doc_type=excluded.doc_type, doc=excluded.doc, rev=excluded.rev, editors=excluded.editors, updated_at=excluded.updated_at`,
    [datasetId, releaseId, v.documentId, v.action, v.type, v.document ? JSON.stringify(v.document) : null, v.rev, v.baseRev, v.createdBy, v.editors ? JSON.stringify(v.editors) : null, now, now]])
    items.push(['UPDATE releases SET updated_at = ? WHERE dataset_id = ? AND id = ?', [now, datasetId, releaseId]])
    runQueued(this.db, items)
    this.#bump(datasetId)
  }

  /**
   * TES-477 (0.63 review): files follow their documents and get a new asset id; the versions of releases that are not
   * published yet (active, scheduled, archived) must name the new one. `ids` are the old asset ids, `fn` returns the
   * document with its references rewritten (the same object when nothing changed). The version's `rev` stays: this is
   * not an edit. Call inside the transaction that swaps the asset documents. Returns how many versions changed.
   */
  rewriteWaitingVersions(datasetId: string, ids: string[], fn: (doc: Doc) => Doc): number {
    const rows = new Map<string, Row>()
    for (const id of ids) {
      for (const r of this.#all(`SELECT d.release_id, d.document_id, d.doc FROM release_documents d JOIN releases r ON r.dataset_id = d.dataset_id AND r.id = d.release_id
        WHERE d.dataset_id = ? AND r.state <> 'published' AND d.doc LIKE ? ${LIKE_ESCAPE}`, datasetId, `%"${likeEscape(id)}"%`)) rows.set(`${r.release_id}\u0000${r.document_id}`, r)
    }
    let n = 0
    for (const r of rows.values()) {
      const doc = json<Doc>(r.doc)
      const next = doc && fn(doc)
      if (!doc || next === doc) continue
      this.#run('UPDATE release_documents SET doc = ? WHERE dataset_id = ? AND release_id = ? AND document_id = ?', JSON.stringify(next), datasetId, r.release_id, r.document_id)
      n++
    }
    if (n) this.#bump(datasetId)
    return n
  }

  removeVersion(datasetId: string, releaseId: string, documentId: string): boolean {
    const r = this.#run('DELETE FROM release_documents WHERE dataset_id = ? AND release_id = ? AND document_id = ?', datasetId, releaseId, documentId)
    this.#bump(datasetId)
    return r.changes > 0
  }

  /** At publish: remember what each document looked like before and the revision the release wrote. */
  markPublished(datasetId: string, releaseId: string, revs: { documentId: string; previousRev: string | null; publishedRev: string | null }[]) {
    // WS-X: one round trip on Postgres for the whole release (was one per document).
    runBatch(this.db, revs.map((r) => ['UPDATE release_documents SET previous_rev = ?, published_rev = ? WHERE dataset_id = ? AND release_id = ? AND document_id = ?', [r.previousRev, r.publishedRev, datasetId, releaseId, r.documentId]]))
    this.#bump(datasetId)
  }

  /** Every version of open releases, per release (for perspective views). */
  openVersions(datasetId: string, releaseIds: string[]): Map<string, ReleaseVersion[]> {
    const out = new Map<string, ReleaseVersion[]>(releaseIds.map((id) => [id, []]))
    if (!releaseIds.length) return out
    for (const r of this.#all(`SELECT * FROM release_documents WHERE dataset_id = ? AND release_id IN (${releaseIds.map(() => '?').join(',')})`, datasetId, ...releaseIds)) out.get(r.release_id)?.push(toVersion(r))
    return out
  }

  // ------------------------------------------------------------------ retention contract (WS-R)
  /**
   * Revisions releases still need, so the retention job (WS-R) never deletes them:
   *  - the published revision each version of an open (active or scheduled) release was based on (diffs);
   *  - for releases that published (published or archived later): the revision before and the one they wrote (revert).
   */
  pinnedRevisions(datasetId: string, documentId?: string): { documentId: string; rev: string }[] {
    const rows = this.#all(`SELECT d.document_id, d.base_rev, d.previous_rev, d.published_rev, r.state, r.published_at FROM release_documents d
      JOIN releases r ON r.dataset_id = d.dataset_id AND r.id = d.release_id WHERE d.dataset_id = ?${documentId ? ' AND d.document_id = ?' : ''}`, ...(documentId ? [datasetId, documentId] : [datasetId]))
    const out = new Map<string, { documentId: string; rev: string }>()
    const add = (documentId: string, rev: string | null) => { if (rev) out.set(`${documentId}\0${rev}`, { documentId, rev }) }
    for (const r of rows) {
      if (r.state === 'active' || r.state === 'scheduled') add(r.document_id, r.base_rev)
      if (r.published_at) { add(r.document_id, r.previous_rev); add(r.document_id, r.published_rev) }
    }
    return [...out.values()]
  }

  /** WS-R: true when a release still needs this revision of the document (base id or drafts. id). */
  isRevisionPinned(datasetId: string, documentId: string, rev: string): boolean {
    const base = documentId.replace(/^drafts\./, '')
    return this.pinnedRevisions(datasetId, base).some((p) => p.rev === rev)
  }

  // ------------------------------------------------------------------ single-document schedules
  schedule(id: string): DocumentSchedule | undefined {
    const r = this.#get('SELECT * FROM document_schedules WHERE id = ?', id)
    return r ? toSchedule(r) : undefined
  }
  schedules(datasetId: string, opts: { documentId?: string; states?: DocumentSchedule['state'][] } = {}): DocumentSchedule[] {
    const where = ['dataset_id = ?']
    const args: unknown[] = [datasetId]
    if (opts.documentId) { where.push('document_id = ?'); args.push(opts.documentId) }
    if (opts.states?.length) { where.push(`state IN (${opts.states.map(() => '?').join(',')})`); args.push(...opts.states) }
    return this.db.prepare(`SELECT * FROM document_schedules WHERE ${where.join(' AND ')} ORDER BY run_at`).all(...(args as any[])).map((r) => toSchedule(r as Row))
  }
  createSchedule(s: Omit<DocumentSchedule, 'error' | 'transactionId' | 'createdAt' | 'updatedAt' | 'state' | 'plannedBy' | 'waiting'>, planner: Planner = { id: s.createdBy }): DocumentSchedule {
    const now = nowIso()
    this.#run(`INSERT INTO document_schedules (id,dataset_id,project_id,document_id,action,run_at,timezone,state,created_by,planner,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'scheduled',?,?,?,?)`,
      s.id, s.datasetId, s.projectId, s.documentId, s.action, s.runAt, s.timezone, s.createdBy, JSON.stringify(planner), now, now)
    return this.schedule(s.id)!
  }
  updateSchedule(id: string, patch: { state: DocumentSchedule['state']; error?: ReleaseError | null; transactionId?: string | null }, expect: DocumentSchedule['state'][] = ['scheduled']): boolean {
    const r = this.db.prepare(`UPDATE document_schedules SET state = ?, waiting = NULL, error = ?, transaction_id = COALESCE(?, transaction_id), updated_at = ? WHERE id = ? AND state IN (${expect.map(() => '?').join(',')})`)
      .run(patch.state, patch.error ? JSON.stringify(patch.error) : null, patch.transactionId ?? null, nowIso(), id, ...expect)
    return r.changes > 0
  }
  /** TES-501: move a pending (or failed) schedule to another time; a failed or waiting one is pending again. TES-981: who moves it is its planner. */
  moveSchedule(id: string, runAt: string, timezone: string | null, planner: Planner): boolean {
    const r = this.db.prepare("UPDATE document_schedules SET run_at = ?, timezone = ?, planner = ?, state = 'scheduled', waiting = NULL, error = NULL, updated_at = ? WHERE id = ? AND state IN ('scheduled','failed')")
      .run(runAt, timezone, JSON.stringify(planner), nowIso(), id)
    return r.changes > 0
  }
  /** TES-981: hold a due schedule back for a person. False when it waits already, or ran or was cancelled meanwhile. */
  holdSchedule(id: string, waiting: Waiting): boolean {
    return this.#run("UPDATE document_schedules SET waiting = ?, updated_at = ? WHERE id = ? AND state = 'scheduled' AND waiting IS NULL", JSON.stringify(waiting), nowIso(), id).changes > 0
  }
  schedulePlanner(s: DocumentSchedule): Planner {
    return json<Planner>(this.#get('SELECT planner FROM document_schedules WHERE id = ?', s.id)?.planner ?? null) ?? { id: s.createdBy }
  }
  /** TES-985: give a pending schedule to another planner; false when it is not pending any more, or waits for a person. */
  handOverSchedule(id: string, planner: Planner): boolean {
    return this.#run("UPDATE document_schedules SET planner = ?, updated_at = ? WHERE id = ? AND state = 'scheduled' AND waiting IS NULL", JSON.stringify(planner), nowIso(), id).changes > 0
  }
  dueSchedules(now: string): DocumentSchedule[] {
    return this.#all(`SELECT * FROM document_schedules WHERE state = 'scheduled' AND waiting IS NULL AND run_at <= ? AND ${LIVE} ORDER BY run_at`, now).map(toSchedule)
  }

  // ------------------------------------------------------------------ leases
  /**
   * Take or renew the named lease for `ttlMs`. Returns true when this holder owns it afterwards. Several processes
   * sharing the database therefore never run the same job at once; a crashed holder's lease expires.
   */
  acquireLease(name: string, holder: string, ttlMs: number, now = Date.now()): boolean { return takeLease(this.db, name, holder, ttlMs, now) }
  releaseLease(name: string, holder: string) { giveUpLease(this.db, name, holder) }
  lease(name: string): { holder: string; expiresAt: number } | undefined {
    const r = readLease(this.db, name)
    return r ? { holder: r.holder, expiresAt: r.expires_at } : undefined
  }
}

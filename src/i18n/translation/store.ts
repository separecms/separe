// WS-T (TES-246): SQLite persistence for the translation workflow (000_baseline.sql): glossary, provider settings and
// bulk jobs. Lives in the admin database.
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso } from '../../lib/ids.ts'
import { readCache } from '../../store/read-cache.ts' // WS-X


type Row = Record<string, any>

export interface GlossaryEntry {
  id: string
  sourceLocale: string
  term: string
  /** Target locale → preferred translation. */
  translations: Record<string, string>
  doNotTranslate: boolean
  caseSensitive: boolean
  note: string | null
  createdAt: string
  updatedAt: string
}

export type JobStatus = 'queued' | 'running' | 'waiting' | 'review' | 'done' | 'cancelled' | 'failed'
export type ItemStatus = 'pending' | 'waiting' | 'translated' | 'accepted' | 'rejected' | 'skipped' | 'failed' | 'cancelled'

export interface Job {
  id: string
  projectId: string
  datasetId: string
  dataset: string
  status: JobStatus
  provider: string
  sourceLocale: string
  targetLocales: string[]
  selection: { type?: string; ids?: string[]; scope?: string }
  options: Record<string, unknown>
  total: number
  error: string | null
  createdBy: string
  createdByLabel: string
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface IssueOut { code: string; message: string; segment?: string; term?: string }

export interface JobItem {
  jobId: string
  seq: number
  documentId: string
  type: string
  title: string
  targetLocale: string
  targetId: string | null
  status: ItemStatus
  segments: number
  characters: number
  /** Agent provider: the segments waiting for a translation (source text, format). */
  work: unknown
  issues: IssueOut[]
  error: string | null
  updatedAt: string
}

const toGlossary = (r: Row): GlossaryEntry => ({
  id: r.id, sourceLocale: r.source_locale, term: r.term, translations: JSON.parse(r.translations), doNotTranslate: !!r.do_not_translate,
  caseSensitive: !!r.case_sensitive, note: r.note ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
})
const toJob = (r: Row): Job => ({
  id: r.id, projectId: r.project_id, datasetId: r.dataset_id, dataset: r.dataset, status: r.status, provider: r.provider,
  sourceLocale: r.source_locale, targetLocales: JSON.parse(r.target_locales), selection: JSON.parse(r.selection), options: JSON.parse(r.options),
  total: r.total, error: r.error ?? null, createdBy: r.created_by, createdByLabel: r.created_by_label, createdAt: r.created_at, updatedAt: r.updated_at,
  finishedAt: r.finished_at ?? null,
})
const toItem = (r: Row): JobItem => ({
  jobId: r.job_id, seq: r.seq, documentId: r.document_id, type: r.doc_type, title: r.title, targetLocale: r.target_locale, targetId: r.target_id ?? null,
  status: r.status, segments: r.segments, characters: r.characters, work: r.work ? JSON.parse(r.work) : null,
  issues: r.issues ? JSON.parse(r.issues) : [], error: r.error ?? null, updatedAt: r.updated_at,
})

export interface JobCounts { pending: number; waiting: number; translated: number; accepted: number; rejected: number; skipped: number; failed: number; cancelled: number }
const emptyCounts = (): JobCounts => ({ pending: 0, waiting: 0, translated: 0, accepted: 0, rejected: 0, skipped: 0, failed: 0, cancelled: 0 })

export class TranslationStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  // ---------------------------------------------------------------- glossary
  glossary(projectId: string, sourceLocale?: string): GlossaryEntry[] {
    const rows = sourceLocale
      ? this.db.prepare('SELECT * FROM translation_glossary WHERE project_id = ? AND source_locale = ? ORDER BY lower(term)').all(projectId, sourceLocale)
      : this.db.prepare('SELECT * FROM translation_glossary WHERE project_id = ? ORDER BY source_locale, lower(term)').all(projectId)
    return (rows as Row[]).map(toGlossary)
  }

  glossaryGet(projectId: string, id: string): GlossaryEntry | undefined {
    const r = this.db.prepare('SELECT * FROM translation_glossary WHERE project_id = ? AND id = ?').get(projectId, id) as Row | undefined
    return r ? toGlossary(r) : undefined
  }

  glossaryByTerm(projectId: string, sourceLocale: string, term: string): GlossaryEntry | undefined {
    const r = this.db.prepare('SELECT * FROM translation_glossary WHERE project_id = ? AND source_locale = ? AND term = ?').get(projectId, sourceLocale, term) as Row | undefined
    return r ? toGlossary(r) : undefined
  }

  glossaryPut(projectId: string, e: Omit<GlossaryEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): GlossaryEntry {
    const now = nowIso()
    const id = e.id ?? newId('gl')
    this.db.prepare(`INSERT INTO translation_glossary (id, project_id, source_locale, term, translations, do_not_translate, case_sensitive, note, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (id) DO UPDATE SET source_locale = excluded.source_locale, term = excluded.term, translations = excluded.translations,
        do_not_translate = excluded.do_not_translate, case_sensitive = excluded.case_sensitive, note = excluded.note, updated_at = excluded.updated_at`)
      .run(id, projectId, e.sourceLocale, e.term, JSON.stringify(e.translations), e.doNotTranslate ? 1 : 0, e.caseSensitive ? 1 : 0, e.note ?? null, now, now)
    return this.glossaryGet(projectId, id)!
  }

  glossaryDelete(projectId: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM translation_glossary WHERE project_id = ? AND id = ?').run(projectId, id).changes) > 0
  }

  // ---------------------------------------------------------------- settings
  settings(projectId: string): { defaultProvider: string | null; updatedAt: string | null } {
    // WS-X: the row is cached, the result is built per call.
    const r = readCache(this.db).get(`translationSettings:${projectId}`, () => this.db.prepare('SELECT * FROM translation_settings WHERE project_id = ?').get(projectId) as Row | undefined)
    return { defaultProvider: r?.default_provider ?? null, updatedAt: r?.updated_at ?? null }
  }

  /** TES-520: the row holds the default provider only. */
  saveSettings(projectId: string, patch: { defaultProvider: string | null }) {
    this.db.prepare(`INSERT INTO translation_settings (project_id, default_provider, updated_at) VALUES (?,?,?)
      ON CONFLICT (project_id) DO UPDATE SET default_provider = excluded.default_provider, updated_at = excluded.updated_at`)
      .run(projectId, patch.defaultProvider, nowIso())
  }

  // ---------------------------------------------------------------- jobs
  createJob(j: Omit<Job, 'id' | 'createdAt' | 'updatedAt' | 'finishedAt' | 'error' | 'total'>, items: Omit<JobItem, 'jobId' | 'seq' | 'updatedAt' | 'work' | 'issues' | 'error' | 'segments' | 'characters'>[]): Job {
    const id = newId('tj')
    const now = nowIso()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`INSERT INTO translation_jobs (id, project_id, dataset_id, dataset, status, provider, source_locale, target_locales, selection, options, total, created_by, created_by_label, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, j.projectId, j.datasetId, j.dataset, j.status, j.provider, j.sourceLocale, JSON.stringify(j.targetLocales), JSON.stringify(j.selection), JSON.stringify(j.options), items.length, j.createdBy, j.createdByLabel, now, now)
      const st = this.db.prepare(`INSERT INTO translation_job_items (job_id, seq, dataset_id, document_id, doc_type, title, target_locale, target_id, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      items.forEach((it, i) => st.run(id, i, j.datasetId, it.documentId, it.type, it.title.slice(0, 300), it.targetLocale, it.targetId ?? null, it.status, now))
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    return this.job(j.projectId, id)!
  }

  job(projectId: string, id: string): Job | undefined {
    const r = this.db.prepare('SELECT * FROM translation_jobs WHERE project_id = ? AND id = ?').get(projectId, id) as Row | undefined
    return r ? toJob(r) : undefined
  }

  jobById(id: string): Job | undefined {
    const r = this.db.prepare('SELECT * FROM translation_jobs WHERE id = ?').get(id) as Row | undefined
    return r ? toJob(r) : undefined
  }

  jobs(projectId: string, opts: { datasetId?: string; status?: string; limit?: number } = {}): Job[] {
    const where = ['project_id = ?']
    const params: (string | number)[] = [projectId]
    if (opts.datasetId) { where.push('dataset_id = ?'); params.push(opts.datasetId) }
    if (opts.status) { where.push('status = ?'); params.push(opts.status) }
    params.push(Math.min(Math.max(opts.limit ?? 50, 1), 200))
    return (this.db.prepare(`SELECT * FROM translation_jobs WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params) as Row[]).map(toJob)
  }

  /** Jobs that were running when the process stopped. */
  unfinishedJobs(): Job[] {
    return (this.db.prepare("SELECT * FROM translation_jobs WHERE status IN ('queued', 'running')").all() as Row[]).map(toJob)
  }

  setJob(id: string, patch: { status?: JobStatus; error?: string | null; finished?: boolean }) {
    const now = nowIso()
    const r = this.db.prepare('SELECT * FROM translation_jobs WHERE id = ?').get(id) as Row | undefined
    if (!r) return
    this.db.prepare('UPDATE translation_jobs SET status = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?')
      .run(patch.status ?? r.status, patch.error === undefined ? r.error : patch.error, now, patch.finished ? now : patch.finished === false ? null : r.finished_at, id)
  }

  counts(jobId: string): JobCounts {
    const out = emptyCounts()
    for (const r of this.db.prepare('SELECT status, COUNT(*) AS n FROM translation_job_items WHERE job_id = ? GROUP BY status').all(jobId) as Row[]) out[r.status as ItemStatus] = r.n
    return out
  }

  items(jobId: string, opts: { status?: ItemStatus[]; limit?: number } = {}): JobItem[] {
    const where = ['job_id = ?']
    const params: (string | number)[] = [jobId]
    if (opts.status?.length) { where.push(`status IN (${opts.status.map(() => '?').join(',')})`); params.push(...opts.status) }
    params.push(Math.min(Math.max(opts.limit ?? 1000, 1), 5000))
    return (this.db.prepare(`SELECT * FROM translation_job_items WHERE ${where.join(' AND ')} ORDER BY seq LIMIT ?`).all(...params) as Row[]).map(toItem)
  }

  item(jobId: string, documentId: string, locale: string): JobItem | undefined {
    const r = this.db.prepare('SELECT * FROM translation_job_items WHERE job_id = ? AND document_id = ? AND target_locale = ?').get(jobId, documentId, locale) as Row | undefined
    return r ? toItem(r) : undefined
  }

  nextPending(jobId: string): JobItem | undefined {
    const r = this.db.prepare("SELECT * FROM translation_job_items WHERE job_id = ? AND status = 'pending' ORDER BY seq LIMIT 1").get(jobId) as Row | undefined
    return r ? toItem(r) : undefined
  }

  setItem(jobId: string, documentId: string, locale: string, patch: Partial<Pick<JobItem, 'status' | 'targetId' | 'segments' | 'characters' | 'work' | 'issues' | 'error' | 'title'>>) {
    const sets: string[] = ['updated_at = ?']
    const params: (string | number | null)[] = [nowIso()]
    const col: Record<string, string> = { status: 'status', targetId: 'target_id', segments: 'segments', characters: 'characters', work: 'work', issues: 'issues', error: 'error', title: 'title' }
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue
      sets.push(`${col[k]} = ?`)
      params.push(k === 'work' || k === 'issues' ? (v == null ? null : JSON.stringify(v)) : (v as string | number | null))
    }
    this.db.prepare(`UPDATE translation_job_items SET ${sets.join(', ')} WHERE job_id = ? AND document_id = ? AND target_locale = ?`).run(...params, jobId, documentId, locale)
  }

  /** Open items of a job → cancelled. */
  cancelItems(jobId: string): number {
    return Number(this.db.prepare("UPDATE translation_job_items SET status = 'cancelled', work = NULL, updated_at = ? WHERE job_id = ? AND status IN ('pending', 'waiting')").run(nowIso(), jobId).changes)
  }

  /** Items whose result waits for an editor (status translated), newest first. */
  reviewItems(projectId: string, datasetId: string, limit = 200): (JobItem & { job: Pick<Job, 'id' | 'provider' | 'sourceLocale' | 'createdByLabel'> })[] {
    const rows = this.db.prepare(`SELECT i.*, j.provider AS j_provider, j.source_locale AS j_source, j.created_by_label AS j_by
      FROM translation_job_items i JOIN translation_jobs j ON j.id = i.job_id
      WHERE j.project_id = ? AND i.dataset_id = ? AND i.status = 'translated' ORDER BY i.updated_at DESC LIMIT ?`).all(projectId, datasetId, Math.min(limit, 1000)) as Row[]
    return rows.map((r) => ({ ...toItem(r), job: { id: r.job_id, provider: r.j_provider, sourceLocale: r.j_source, createdByLabel: r.j_by } }))
  }

  /** Items in review whose target draft is `targetId` (any job). */
  itemsByTarget(datasetId: string, targetId: string): JobItem[] {
    return (this.db.prepare("SELECT * FROM translation_job_items WHERE dataset_id = ? AND target_id = ? AND status = 'translated'").all(datasetId, targetId) as Row[]).map(toItem)
  }

  /** Waiting items (agent provider) of a project, oldest first. */
  waitingItems(projectId: string, datasetId: string | null, limit: number): (JobItem & { job: Job })[] {
    const rows = this.db.prepare(`SELECT i.*, j.id AS jid FROM translation_job_items i JOIN translation_jobs j ON j.id = i.job_id
      WHERE j.project_id = ? ${datasetId ? 'AND i.dataset_id = ?' : ''} AND i.status = 'waiting' AND j.status IN ('running', 'waiting') ORDER BY j.created_at, i.seq LIMIT ?`)
      .all(...(datasetId ? [projectId, datasetId, limit] : [projectId, limit])) as Row[]
    const jobs = new Map<string, Job>()
    return rows.map((r) => {
      let j = jobs.get(r.jid)
      if (!j) jobs.set(r.jid, (j = this.jobById(r.jid)!))
      return { ...toItem(r), job: j }
    })
  }
}

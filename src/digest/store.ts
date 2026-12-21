// TES-819: the digests module's SQL (migration 090_digests.sql, both engines): definitions, runs, deliveries and
// people's subscriptions. One SQL text in the SQLite dialect; the Postgres adapter runs it unchanged. A project digest
// has its project_id, an organization digest its organization_id only, and the server's own digest (instance admins)
// neither.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'
import { newId, nowIso } from '../lib/ids.ts'
import type { DigestDefinition, DigestLevel, DigestOwner } from './definition.ts'
import { notInTrash, parentNotInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>
const json = <T>(s: unknown, fallback: T): T => { if (typeof s !== 'string' || !s) return fallback; try { return JSON.parse(s) as T } catch { return fallback } }

export interface StoredDigest extends DigestOwner {
  id: string
  definition: DigestDefinition
  revision: number
  nextRunAt: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
}
export const DELIVERY_STATUSES = ['sent', 'skipped_empty', 'opted_out', 'unreachable', 'failed'] as const
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]
export interface DigestRun { id: string; digestId: string; cutoff: string; kind: 'scheduled' | 'manual'; startedBy: string | null; startedAt: string; finishedAt: string | null; recipients: number; sent: number; skipped: number; failed: number
  /** TES-819 (4): the AI summary's model calls in this run and their cost (migration 100). */
  aiCalls: number; aiUsd: number }
export interface DigestDelivery { id: string; runId: string; digestId: string; userId: string; periodFrom: string | null; periodTo: string; status: DeliveryStatus; emailMessageId: string | null; error: string | null; createdAt: string
  /** TES-819 (5): a target's copy (its key, also in userId), null for a person's (migration 100). */
  target?: string | null
  /** TES-819 (4): null (no summary asked), `written`, or the plain line the copy carried instead (migration 100). */
  summary?: string | null }

const levelOf = (r: Row): DigestLevel => (r.project_id ? 'project' : r.organization_id ? 'organization' : 'instance')
const toDigest = (r: Row): StoredDigest => {
  const definition = json<DigestDefinition>(r.definition, {} as DigestDefinition)
  return {
    id: r.id, level: levelOf(r), projectId: r.project_id ?? null, organizationId: r.organization_id ?? null,
    definition: { ...definition, name: r.name, enabled: !!Number(r.enabled) }, revision: Number(r.revision ?? 1), nextRunAt: r.next_run_at ?? null,
    createdBy: r.created_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
  }
}
const toRun = (r: Row): DigestRun => ({
  id: r.id, digestId: r.digest_id, cutoff: r.cutoff, kind: r.kind, startedBy: r.started_by ?? null, startedAt: r.started_at, finishedAt: r.finished_at ?? null,
  recipients: Number(r.recipients ?? 0), sent: Number(r.sent ?? 0), skipped: Number(r.skipped ?? 0), failed: Number(r.failed ?? 0),
  aiCalls: Number(r.ai_calls ?? 0), aiUsd: Number(r.ai_usd ?? 0),
})
const toDelivery = (r: Row): DigestDelivery => ({
  id: r.id, runId: r.run_id, digestId: r.digest_id, userId: r.user_id, periodFrom: r.period_from ?? null, periodTo: r.period_to, status: r.status,
  emailMessageId: r.email_message_id ?? null, error: r.error ?? null, createdAt: r.created_at, target: r.target ?? null, summary: r.summary ?? null,
})
const ownerSql = (o: Pick<DigestOwner, 'projectId' | 'organizationId'>): { sql: string; args: unknown[] } => (o.projectId ? { sql: 'project_id = ?', args: [o.projectId] }
  : o.organizationId ? { sql: 'project_id IS NULL AND organization_id = ?', args: [o.organizationId] } : { sql: 'project_id IS NULL AND organization_id IS NULL', args: [] })

export class DigestStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #get(sql: string, ...p: unknown[]): Row | undefined { return stmt(this.db, sql).get(...(p as never[])) as Row | undefined }
  #all(sql: string, ...p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }
  #run(sql: string, ...p: unknown[]): number { return Number(stmt(this.db, sql).run(...(p as never[])).changes) }

  // ------------------------------------------------------------------------------------------------ definitions
  list(o: Pick<DigestOwner, 'projectId' | 'organizationId'>): StoredDigest[] {
    const w = ownerSql(o)
    return this.#all(`SELECT * FROM digests WHERE ${w.sql} ORDER BY LOWER(name), id`, ...w.args).map(toDigest)
  }
  count(o: Pick<DigestOwner, 'projectId' | 'organizationId'>): number { const w = ownerSql(o); return Number(this.#get(`SELECT COUNT(*) AS n FROM digests WHERE ${w.sql}`, ...w.args)?.n ?? 0) }
  get(id: string): StoredDigest | null { const r = this.#get('SELECT * FROM digests WHERE id = ?', id); return r ? toDigest(r) : null }
  /** Every enabled digest of these projects and organizations (a person's own list). */
  forPlaces(projectIds: string[], organizationIds: string[]): StoredDigest[] {
    const out: Row[] = []
    for (let i = 0; i < projectIds.length; i += 200) { const ids = projectIds.slice(i, i + 200); out.push(...this.#all(`SELECT * FROM digests WHERE enabled = 1 AND project_id IN (${ids.map(() => '?').join(',')})`, ...ids)) }
    for (let i = 0; i < organizationIds.length; i += 200) { const ids = organizationIds.slice(i, i + 200); out.push(...this.#all(`SELECT * FROM digests WHERE enabled = 1 AND project_id IS NULL AND organization_id IN (${ids.map(() => '?').join(',')})`, ...ids)) }
    return out.map(toDigest).sort((a, b) => a.definition.name.localeCompare(b.definition.name))
  }
  /** Every enabled digest of the server itself (an instance admin's own list). */
  instanceDigests(): StoredDigest[] {
    return this.#all('SELECT * FROM digests WHERE enabled = 1 AND project_id IS NULL AND organization_id IS NULL ORDER BY LOWER(name), id').map(toDigest)
  }
  insert(o: DigestOwner, d: DigestDefinition, nextRunAt: string | null, by: string | null): string {
    const id = newId('dig'), now = nowIso()
    this.#run('INSERT INTO digests (id, organization_id, project_id, name, definition, enabled, revision, next_run_at, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?,?,?)',
      id, o.level === 'organization' ? o.organizationId : null, o.projectId, d.name, JSON.stringify(d), d.enabled ? 1 : 0, nextRunAt, by, now, now)
    return id
  }
  update(id: string, d: DigestDefinition, nextRunAt: string | null) {
    this.#run('UPDATE digests SET name = ?, definition = ?, enabled = ?, revision = revision + 1, next_run_at = ?, updated_at = ? WHERE id = ?',
      d.name, JSON.stringify(d), d.enabled ? 1 : 0, nextRunAt, nowIso(), id)
  }
  delete(id: string): boolean { return this.#run('DELETE FROM digests WHERE id = ?', id) > 0 }

  // ------------------------------------------------------------------------------------------------ the scheduler
  /** Enabled digests due at `now` and not held by another process. */
  due(now: string, nowMs: number, limit = 50): StoredDigest[] {
    return this.#all(`SELECT * FROM digests WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND (lease_until IS NULL OR lease_until < ?) AND ${notInTrash()} ORDER BY next_run_at LIMIT ?`, now, nowMs, limit).map(toDigest)
  }
  /** Hold a due digest while this process runs it: true when this process got it. */
  lease(id: string, nowMs: number, untilMs: number): boolean {
    return this.#run('UPDATE digests SET lease_until = ? WHERE id = ? AND (lease_until IS NULL OR lease_until < ?)', untilMs, id, nowMs) === 1
  }
  /** After a run (or a skipped one): the next due time, and the lease released. */
  scheduled(id: string, nextRunAt: string | null) { this.#run('UPDATE digests SET next_run_at = ?, lease_until = NULL WHERE id = ?', nextRunAt, id) }

  // ------------------------------------------------------------------------------------------------ runs and deliveries
  /** Start a run: null when this digest already has a run for this cut-off (another process sent it, or is sending it). */
  startRun(digestId: string, cutoff: string, kind: DigestRun['kind'], startedBy: string | null): DigestRun | null {
    const id = newId('drn')
    const n = this.#run('INSERT INTO digest_runs (id, digest_id, cutoff, kind, started_by, started_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING', id, digestId, cutoff, kind, startedBy, nowIso())
    return n ? this.run(id) : null
  }
  run(id: string): DigestRun | null { const r = this.#get('SELECT * FROM digest_runs WHERE id = ?', id); return r ? toRun(r) : null }
  finishRun(id: string, c: { recipients: number; sent: number; skipped: number; failed: number; aiCalls?: number; aiUsd?: number }) {
    this.#run('UPDATE digest_runs SET finished_at = ?, recipients = ?, sent = ?, skipped = ?, failed = ?, ai_calls = ?, ai_usd = ? WHERE id = ?', nowIso(), c.recipients, c.sent, c.skipped, c.failed, c.aiCalls ?? 0, c.aiUsd ?? 0, id)
  }
  runs(digestId: string, limit: number, offset = 0): { runs: DigestRun[]; total: number } {
    return {
      runs: this.#all('SELECT * FROM digest_runs WHERE digest_id = ? ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?', digestId, limit, offset).map(toRun),
      total: Number(this.#get('SELECT COUNT(*) AS n FROM digest_runs WHERE digest_id = ?', digestId)?.n ?? 0),
    }
  }
  lastRun(digestId: string): DigestRun | null { const r = this.#get('SELECT * FROM digest_runs WHERE digest_id = ? ORDER BY started_at DESC, id DESC LIMIT 1', digestId); return r ? toRun(r) : null }
  addDelivery(d: Omit<DigestDelivery, 'id' | 'createdAt'>): string {
    const id = newId('ddl')
    this.#run('INSERT INTO digest_deliveries (id, run_id, digest_id, user_id, period_from, period_to, status, email_message_id, error, created_at, target, summary) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      id, d.runId, d.digestId, d.userId, d.periodFrom, d.periodTo, d.status, d.emailMessageId, d.error, nowIso(), d.target ?? null, d.summary ?? null)
    return id
  }
  deliveries(runIds: string[]): DigestDelivery[] {
    if (!runIds.length) return []
    return this.#all(`SELECT * FROM digest_deliveries WHERE run_id IN (${runIds.map(() => '?').join(',')}) ORDER BY created_at, id`, ...runIds).map(toDelivery)
  }
  /** The end of a person's last sent digest of this definition (their next period starts there). */
  lastSent(digestId: string, userId: string): string | null {
    return (this.#get("SELECT MAX(period_to) AS t FROM digest_deliveries WHERE digest_id = ? AND user_id = ? AND status = 'sent'", digestId, userId)?.t as string | null) ?? null
  }
  /** Retention: runs (and their deliveries) older than `before`. */
  prune(before: string): number { return this.#run(`DELETE FROM digest_runs WHERE started_at < ? AND ${parentNotInTrash('digest_id', 'digests')}`, before) }

  // ------------------------------------------------------------------------------------------------ subscriptions
  subscriptions(digestId: string): Map<string, 'subscribed' | 'unsubscribed'> {
    return new Map(this.#all('SELECT user_id, state FROM digest_subscriptions WHERE digest_id = ?', digestId).map((r) => [r.user_id as string, r.state]))
  }
  subscriptionsOf(userId: string): Map<string, 'subscribed' | 'unsubscribed'> {
    return new Map(this.#all('SELECT digest_id, state FROM digest_subscriptions WHERE user_id = ?', userId).map((r) => [r.digest_id as string, r.state]))
  }
  setSubscription(digestId: string, userId: string, state: 'subscribed' | 'unsubscribed'): boolean {
    const prev = this.#get('SELECT state FROM digest_subscriptions WHERE digest_id = ? AND user_id = ?', digestId, userId)?.state
    if (prev === state) return false
    this.#run('INSERT INTO digest_subscriptions (digest_id, user_id, state, at) VALUES (?,?,?,?) ON CONFLICT (digest_id, user_id) DO UPDATE SET state = excluded.state, at = excluded.at', digestId, userId, state, nowIso())
    return true
  }
}

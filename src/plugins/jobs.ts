// TES-534: ctx.jobs, durable background jobs for plugins. A plugin declares its job handlers on the definition
// (`jobs: { push: { run, retries, backoffMs, permission } }`) and schedules them from any context:
//
//   ctx.jobs.schedule('push', { id }, { delayMs: 60_000, key: `push:${id}` })   // once, retried with backoff
//   ctx.jobs.every('refresh', 24 * 3600_000)                                   // every N, until cancelled
//   ctx.jobs.cancel(`push:${id}`)
//
// Rows live in plugin_jobs (000_baseline.sql) and are run by one worker per server process (app.jobs 'plugin-jobs',
// src/main.ts), claimed with a lease through the shared DurableQueue (src/lib/queue.ts), so several processes on one
// database never run a job twice at once and a crashed process's job is taken over when its lease runs out.
//
// Namespaced: a job belongs to one plugin and one project; ctx.jobs only sees and changes its own plugin's jobs in its
// project, and names must be handlers that plugin declares. Permissions: a job remembers who scheduled it (a user, a
// project token or agent credential, the server itself, or the anonymous intake of a form) and what that context
// could do (its permissions, datasets and document types: a read-only plugin tool schedules read-only jobs). It runs
// with the principal's access as it is when the job runs, never more than that snapshot: a revoked token, a removed
// member or a lost permission ends the job instead of running it with stale rights. A job scheduled by the anonymous
// intake (an onPublish hook of a form submission) gets only its declared `permission` in its dataset. Credentials that
// cannot be resolved again later (organization and instance tokens, "see as" sessions) and anonymous routes cannot
// schedule.
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { Access, TypeScope } from '../auth/permissions.ts'
import { joinWriteScopes, NO_WRITE_SCOPES, type BoundWriteScope } from '../auth/write-scope.ts' // TES-583
import { can, expand, intersectScope } from '../auth/permissions.ts'
import { activeFreeze } from '../content/freeze.ts'
import { assertWritable } from '../content/archive.ts'
import type { Dataset, Permission, Project } from '../store/types.ts'
import { PERMISSIONS } from '../store/types.ts'
import { DurableQueue } from '../lib/queue.ts'
import { stmt } from '../store/sqlite/db.ts'
import { SepareError } from '../lib/errors.ts'
import { newId } from '../lib/ids.ts'
import { isObj } from '../lib/json.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const JOB_LIMITS = {
  /** Pending jobs per plugin and project. */
  maxPending: 1000,
  /** Size of a job's payload (JSON). */
  maxPayloadBytes: 64 * 1024,
  /** Shortest interval of `every`. */
  minIntervalMs: MINUTE,
  /** Longest interval and the furthest a job can be scheduled ahead. */
  maxDelayMs: 366 * DAY,
  maxRetries: 10,
  defaultRetries: 3,
  defaultBackoffMs: [30 * SECOND, 5 * MINUTE, 30 * MINUTE] as readonly number[],
  maxBackoffMs: DAY,
  defaultTimeoutMs: 5 * MINUTE,
  maxTimeoutMs: 15 * MINUTE,
  /** The claim: longer than the longest run, so a live run never loses its row. */
  leaseMs: 20 * MINUTE,
  /** While the plugin is off (instance or project), its due jobs wait this long before they are looked at again. */
  pausedRecheckMs: HOUR,
  /** Finished, failed and cancelled jobs are deleted after this long. */
  keepFinishedMs: 7 * DAY,
  /** Jobs a worker tick takes. */
  batch: 10,
  /** Jobs of one process that run at once. */
  concurrency: 8,
  /** A frozen dataset postpones its jobs this long (freezes are mostly short operations). */
  frozenRecheckMs: MINUTE,
  tickMs: 5 * SECOND,
} as const

const NAME_RE = /^[a-z][a-zA-Z0-9_-]{0,63}$/
const KEY_MAX = 200

/** A job handler as the definition declares it (a function is short for `{ run }`). */
export interface JobDefinition {
  run: (event: JobRunEvent) => unknown
  permission?: Permission
  retries: number
  backoffMs: number[]
  timeoutMs: number
}

export interface JobRunEvent {
  ctx: unknown
  /** Aborted when the run is over its time budget: stop work and return (the run counts as timed out). */
  signal: AbortSignal
  payload: unknown
  /** 1 on the first try. */
  attempt: number
  job: { id: string; name: string; key: string | null; recurring: boolean; runs: number; createdAt: string }
}

/** What the scheduling context could do: a job never gets more (permissions, datasets, document types). */
export interface JobScope { perms: string[]; datasets: string[] | null; types: TypeScope[]; /** TES-583; absent on jobs of an older version, whose callers had none */ writeScopes?: readonly BoundWriteScope[] }
export type RunAs = ({ kind: 'user' | 'token' | 'personal'; id: string } | { kind: 'system' } | { kind: 'intake' }) & { scope: JobScope }

export interface JobView {
  id: string
  plugin: string
  name: string
  key: string | null
  dataset: string | null
  status: 'pending' | 'done' | 'failed' | 'cancelled'
  /** Whether a worker holds it right now. */
  running: boolean
  recurring: boolean
  intervalMs: number | null
  attempts: number
  maxAttempts: number
  runs: number
  nextRunAt: string | null
  lastRunAt: string | null
  lastError: { code: string; message: string } | null
  runAs: { kind: RunAs['kind']; id: string | null; perms: string[] }
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

type Row = Record<string, any>

// ------------------------------------------------------------------------------------------------- definitions

const jobErr = (message: string, hint: string, details?: unknown) => new SepareError(400, 'bad_request', message, { hint, ...(details !== undefined ? { details } : {}) })

/** Validate and normalize `definePlugin({ jobs })`. Returns the handlers, or the first problem (the plugin is refused). */
export function normalizeJobDefs(v: unknown): { defs: Map<string, JobDefinition> } | { error: string } {
  const defs = new Map<string, JobDefinition>()
  if (v === undefined || v === null) return { defs }
  if (!isObj(v)) return { error: 'jobs must be an object { <name>: { run(event) { … } } }' }
  for (const [name, raw] of Object.entries(v)) {
    if (!NAME_RE.test(name)) return { error: `job name "${name}" must match ${NAME_RE}` }
    const d = typeof raw === 'function' ? { run: raw } : raw
    if (!isObj(d) || typeof d.run !== 'function') return { error: `jobs.${name} needs a run(event) function` }
    const known = new Set(['run', 'permission', 'retries', 'backoffMs', 'timeoutMs', 'description'])
    const unknown = Object.keys(d).filter((k) => !known.has(k))
    if (unknown.length) return { error: `jobs.${name}: unknown key(s) ${unknown.join(', ')} (known: ${[...known].join(', ')})` }
    if (d.permission !== undefined && !PERMISSIONS.includes(d.permission as Permission)) return { error: `jobs.${name}.permission: unknown permission ${String(d.permission)}` }
    const retries = d.retries === undefined ? JOB_LIMITS.defaultRetries : d.retries
    if (!Number.isInteger(retries) || (retries as number) < 0 || (retries as number) > JOB_LIMITS.maxRetries) return { error: `jobs.${name}.retries must be an integer from 0 to ${JOB_LIMITS.maxRetries}` }
    const backoff = d.backoffMs === undefined ? null : d.backoffMs
    if (backoff !== null && (!Array.isArray(backoff) || !backoff.length || backoff.some((x) => !Number.isFinite(x) || x < SECOND || x > JOB_LIMITS.maxBackoffMs))) {
      return { error: `jobs.${name}.backoffMs must be a non-empty list of delays from 1000 to ${JOB_LIMITS.maxBackoffMs} ms` }
    }
    const timeout = d.timeoutMs === undefined ? JOB_LIMITS.defaultTimeoutMs : d.timeoutMs
    if (!Number.isFinite(timeout) || (timeout as number) < SECOND || (timeout as number) > JOB_LIMITS.maxTimeoutMs) return { error: `jobs.${name}.timeoutMs must be from 1000 to ${JOB_LIMITS.maxTimeoutMs} ms` }
    defs.set(name, { run: d.run as JobDefinition['run'], ...(d.permission ? { permission: d.permission as Permission } : {}), retries: retries as number,
      backoffMs: backoffFor(retries as number, backoff as number[] | null), timeoutMs: timeout as number })
  }
  return { defs }
}

/** One delay per retry: the list given (its last delay repeats), or the default. */
function backoffFor(retries: number, list: number[] | null): number[] {
  const base = list ?? [...JOB_LIMITS.defaultBackoffMs]
  return Array.from({ length: retries }, (_, i) => Math.round(base[Math.min(i, base.length - 1)]))
}

// ------------------------------------------------------------------------------------------------- run-as

const scopeOf = (a: Access): JobScope => ({ perms: [...a.perms].sort(), datasets: a.datasets ? [...a.datasets] : null, types: [a.types, ...(a.userTypes ? [a.userTypes] : []), ...(a.extraTypes ?? [])], ...(a.writeScopes.length ? { writeScopes: a.writeScopes } : {}) })

/** The narrower of two scopes (a keyed reschedule keeps what both callers could do). */
export function narrowScope(a: JobScope, b: JobScope): JobScope {
  return { perms: a.perms.filter((p) => b.perms.includes(p)), datasets: intersectScope(a.datasets, b.datasets), types: [...a.types, ...b.types.filter((t) => !a.types.some((x) => JSON.stringify(x) === JSON.stringify(t)))],
    ...(a.writeScopes?.length || b.writeScopes?.length ? { writeScopes: joinWriteScopes(a.writeScopes ?? NO_WRITE_SCOPES, b.writeScopes ?? NO_WRITE_SCOPES) } : {}) }
}

/** An access capped to a scope: the permissions both have, the datasets both reach, every type scope of both. */
export function capAccess(a: Access, scope: JobScope): Access {
  return { ...a, perms: new Set([...a.perms].filter((p) => scope.perms.includes(p))), datasets: intersectScope(a.datasets, scope.datasets), extraTypes: [...(a.extraTypes ?? []), ...scope.types],
    writeScopes: joinWriteScopes(a.writeScopes, scope.writeScopes ?? NO_WRITE_SCOPES) }
}

/**
 * Who a job runs as, and what the scheduling context could do. Throws for callers that cannot schedule. `hook`: the
 * context of an onPublish hook, where the anonymous intake of a form may schedule (`permission` and `dataset` limit it).
 */
export function runAsOf(app: App, access: Access | null, o: { hook?: boolean; permission?: string; dataset?: string | null }): RunAs {
  const refuse = (why: string) => new SepareError(403, 'plugin_job_principal', `This caller cannot schedule background jobs: ${why}`, {
    hint: 'Schedule jobs from a signed-in user, a project API token or an agent credential (a route or tool with a permission, or a hook of their write)' })
  const anonymous = () => new SepareError(401, 'unauthorized', 'Anonymous callers cannot schedule background jobs', { hint: 'Schedule jobs from a route or tool that needs a permission (api.context(c, { permission })), or from an onPublish hook' })
  if (!access) throw anonymous()
  const p = access.principal
  if (p.kind === 'anonymous') {
    // Server-internal contexts (scheduled publishes, migrations) carry permissions on a principal-less access: the job
    // gets those, not more.
    if (access.perms.size) return { kind: 'system', scope: scopeOf(access) }
    // The anonymous intake of a website form: an onPublish hook of its write may schedule, with the job's declared
    // permission in its dataset and nothing else (no permission declared: no rights at all).
    // TES-865: form submissions are read with content:private-fields; a job that declares it reads them (and content).
    const declared = o.permission ? [o.permission, ...(o.permission === 'content:private-fields' ? ['content:read'] : [])] : []
    if (o.hook) return { kind: 'intake', scope: { perms: [...expand(declared as never)].sort(), datasets: o.dataset ? [o.dataset] : [], types: [] } }
    throw anonymous()
  }
  if (p.kind === 'user') {
    if (p.seeAs || p.agent || p.organizationScope || p.projectScope || p.organizationExcluded || p.organizationReadOnly || p.organizationProjects) throw refuse('a "see as" session or a scoped agent login')
    if (!access.perms.size) throw refuse('no access to this project')
    return { kind: 'user', id: p.user.id, scope: scopeOf(access) }
  }
  if (p.kind === 'token') {
    const t = p.token
    if (t.credential === 'personal') return { kind: 'personal', id: t.id, scope: scopeOf(access) }
    if (t.credential === 'organization' || t.credential === 'instance' || t.organizationId) throw refuse('an organization or instance token')
    if (!app.admin.tokens(access.projectId).some((x) => x.id === t.id)) throw refuse('the token is not a token of this project')
    return { kind: 'token', id: t.id, scope: scopeOf(access) }
  }
  throw refuse(`a ${p.kind} credential`)
}

/** The principal's access now, without the cap; null when it is gone (revoked, disabled, removed, expired). */
async function principalAccess(app: App, runAs: RunAs, projectId: string): Promise<Access | null> {
  if (runAs.kind === 'system' || runAs.kind === 'intake') {
    const { systemAccess } = await import('../dataops/core.ts')
    return systemAccess(projectId, runAs.kind === 'intake' ? 'system:intake' : 'system')
  }
  if (runAs.kind === 'user') {
    const user = app.admin.userById(runAs.id)
    if (!user || user.status !== 'active') return null
    return app.identity.userAccess(projectId, user)
  }
  const { credentialFromRef } = await import('../mcp/credential.ts')
  if (runAs.kind === 'token') {
    const row = app.admin.db.prepare('SELECT expires_at FROM api_tokens WHERE id = ? AND project_id = ?').get(runAs.id, projectId) as { expires_at: string | null } | undefined
    if (!row || (row.expires_at && row.expires_at <= new Date().toISOString())) return null
  }
  const cred = credentialFromRef(app, { kind: runAs.kind, id: runAs.id }, projectId)
  const a = cred?.access(projectId) ?? null
  return a && a.perms.size ? a : null
}

/** The access a job runs with now: the principal's, capped to what the scheduling context could do; null when gone. */
export async function accessOfRunAs(app: App, runAs: RunAs, projectId: string): Promise<Access | null> {
  const a = await principalAccess(app, runAs, projectId)
  if (!a) return null
  return capAccess(a, runAs.scope ?? { perms: [], datasets: [], types: [] })
}

// ------------------------------------------------------------------------------------------------- the store

const viewOf = (r: Row, nowMs: number): JobView => {
  const runAs = JSON.parse(r.run_as) as RunAs
  let lastError: JobView['lastError'] = null
  if (r.last_error) { try { lastError = JSON.parse(r.last_error) } catch { lastError = { code: 'error', message: String(r.last_error) } } }
  return {
    id: r.id, plugin: r.plugin, name: r.name, key: r.job_key ?? null, dataset: r.dataset ?? null, status: r.status,
    running: r.status === 'pending' && r.lease_until !== null && Number(r.lease_until) > nowMs,
    recurring: r.interval_ms !== null && r.interval_ms !== undefined, intervalMs: r.interval_ms === null || r.interval_ms === undefined ? null : Number(r.interval_ms),
    attempts: Number(r.attempts), maxAttempts: Number(r.max_attempts), runs: Number(r.runs),
    nextRunAt: r.status === 'pending' ? r.next_attempt_at ?? null : null, lastRunAt: r.last_run_at ?? null, lastError,
    runAs: { kind: runAs.kind, id: 'id' in runAs ? runAs.id : null, perms: runAs.scope?.perms ?? [] },
    createdAt: r.created_at, updatedAt: r.updated_at, finishedAt: r.finished_at ?? null,
  }
}

export class PluginJobStore {
  #db: () => DatabaseSync
  readonly queue: DurableQueue
  /** The runs of this process that have not settled yet (a timed-out handler included), by job id. */
  readonly running = new Map<string, Promise<void>>()
  constructor(db: () => DatabaseSync) {
    this.#db = db
    // Backoff lives on each row (its own retries); the queue only claims and prunes.
    this.queue = new DurableQueue(db, { table: 'plugin_jobs', waiting: "status = 'pending'", backoffMs: [], leaseMs: JOB_LIMITS.leaseMs, live: (a) => notInTrash(`${a}project_id`),
      finished: { where: "status IN ('done','failed','cancelled')", at: 'finished_at' } })
  }
  #sql(sql: string) { return stmt(this.#db(), sql) }

  get(id: string): Row | undefined { return this.#sql('SELECT * FROM plugin_jobs WHERE id = ?').get(id) as Row | undefined }
  byKey(projectId: string, plugin: string, key: string): Row | undefined {
    return this.#sql('SELECT * FROM plugin_jobs WHERE project_id = ? AND plugin = ? AND job_key = ?').get(projectId, plugin, key) as Row | undefined
  }
  pendingCount(projectId: string, plugin: string): number {
    return Number((this.#sql("SELECT COUNT(*) AS n FROM plugin_jobs WHERE project_id = ? AND plugin = ? AND status = 'pending'").get(projectId, plugin) as Row).n)
  }
  list(projectId: string, plugin: string | null, o: { status?: string; name?: string; limit?: number } = {}): Row[] {
    const where = ['project_id = ?']
    const params: unknown[] = [projectId]
    if (plugin) { where.push('plugin = ?'); params.push(plugin) }
    if (o.status) { where.push('status = ?'); params.push(o.status) }
    if (o.name) { where.push('name = ?'); params.push(o.name) }
    return this.#sql(`SELECT * FROM plugin_jobs WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id LIMIT ?`).all(...(params as never[]), Math.min(500, o.limit ?? 100)) as Row[]
  }
  insert(r: { id: string; projectId: string; plugin: string; name: string; key: string | null; dataset: string | null; payload: string; runAs: RunAs
    maxAttempts: number; backoffMs: number[]; intervalMs: number | null; nextAttemptAt: string; now: string }): boolean {
    // ON CONFLICT DO NOTHING: a key another process took meanwhile is no error (on Postgres an error would end the
    // surrounding transaction); the caller replaces that job instead.
    return Number(this.#sql(`INSERT INTO plugin_jobs (id, project_id, plugin, name, job_key, dataset, payload, run_as, status, attempts, max_attempts, backoff_ms, interval_ms, runs,
      next_attempt_at, lease_until, last_run_at, last_error, created_at, updated_at, finished_at) VALUES (?,?,?,?,?,?,?,?,'pending',0,?,?,?,0,?,NULL,NULL,NULL,?,?,NULL) ON CONFLICT DO NOTHING`)
      .run(r.id, r.projectId, r.plugin, r.name, r.key, r.dataset, r.payload, JSON.stringify(r.runAs), r.maxAttempts, JSON.stringify(r.backoffMs), r.intervalMs, r.nextAttemptAt, r.now, r.now).changes) === 1
  }
  /** Replace a keyed job in place (a new schedule): pending again from attempt 0, its history kept. */
  replace(id: string, r: { name: string; dataset: string | null; payload: string; runAs: RunAs; maxAttempts: number; backoffMs: number[]; intervalMs: number | null; nextAttemptAt: string; now: string }) {
    this.#sql(`UPDATE plugin_jobs SET name = ?, dataset = ?, payload = ?, run_as = ?, status = 'pending', attempts = 0, max_attempts = ?, backoff_ms = ?, interval_ms = ?,
      next_attempt_at = ?, last_error = NULL, updated_at = ?, finished_at = NULL WHERE id = ?`)
      .run(r.name, r.dataset, r.payload, JSON.stringify(r.runAs), r.maxAttempts, JSON.stringify(r.backoffMs), r.intervalMs, r.nextAttemptAt, r.now, id)
  }
  /** Cancel every pending job of a plugin (it was uninstalled); returns how many. */
  cancelPlugin(plugin: string, now: string): number {
    return Number(this.#sql("UPDATE plugin_jobs SET status = 'cancelled', finished_at = ?, updated_at = ?, next_attempt_at = NULL WHERE plugin = ? AND status = 'pending'").run(now, now, plugin).changes)
  }
  /** Extend this worker's claim while its run goes on; the new lease, or null when the claim is gone. */
  renew(id: string, lease: number, until: number): number | null {
    return Number(this.#sql('UPDATE plugin_jobs SET lease_until = ? WHERE id = ? AND lease_until = ?').run(until, id, lease).changes) === 1 ? until : null
  }
  cancel(id: string, now: string): boolean {
    return Number(this.#sql("UPDATE plugin_jobs SET status = 'cancelled', finished_at = ?, updated_at = ?, next_attempt_at = NULL WHERE id = ? AND status = 'pending'").run(now, now, id).changes) === 1
  }
  /**
   * A run's outcome; only while the row is still pending, this worker's and not scheduled again during the run (a
   * cancel or a new schedule of its key wins). Otherwise only the claim is let go, so the new schedule runs next.
   */
  finish(id: string, lease: number, version: string, set: { status: 'pending' | 'done' | 'failed'; attempts: number; runs: number; nextAttemptAt: string | null; lastRunAt: string | null; lastError: string | null; now: string }): boolean {
    const done = Number(this.#sql(`UPDATE plugin_jobs SET status = ?, attempts = ?, runs = ?, next_attempt_at = ?, last_run_at = COALESCE(?, last_run_at), last_error = ?, lease_until = NULL,
      updated_at = ?, finished_at = ? WHERE id = ? AND status = 'pending' AND lease_until = ? AND updated_at = ?`)
      .run(set.status, set.attempts, set.runs, set.nextAttemptAt, set.lastRunAt, set.lastError, set.now, set.status === 'pending' ? null : set.now, id, lease, version).changes) === 1
    if (!done) this.#sql('UPDATE plugin_jobs SET lease_until = NULL WHERE id = ? AND lease_until = ?').run(id, lease)
    return done
  }
  /** Put a due job back without counting an attempt (its plugin is off): looked at again at `nextAttemptAt`. */
  postpone(id: string, nextAttemptAt: string, now: string) {
    this.#sql('UPDATE plugin_jobs SET lease_until = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ?').run(nextAttemptAt, now, id)
  }
  /** The row as it is right after this worker claimed it (the run uses its current payload), with its lease and version. */
  claimed(id: string): { row: Row; lease: number; version: string } | null {
    const r = this.get(id)
    return r && r.status === 'pending' && r.lease_until !== null ? { row: r, lease: Number(r.lease_until), version: String(r.updated_at) } : null
  }
}

// ------------------------------------------------------------------------------------------------- ctx.jobs

export interface JobsHost {
  app: App
  store: PluginJobStore
  defs(plugin: string): Map<string, JobDefinition> | null
}

type ScheduleOpts = { delayMs?: number; at?: string | Date; key?: string; dataset?: string | null }
type EveryOpts = { key?: string; payload?: unknown; firstRunAt?: string | Date; firstDelayMs?: number; dataset?: string | null }

const when = (o: { delayMs?: number; at?: string | Date }, nowMs: number, what: string): number => {
  if (o.at !== undefined && o.delayMs !== undefined) throw jobErr(`${what}: pass at or delayMs, not both`, 'at is a date or ISO time; delayMs a number of milliseconds')
  let t = nowMs
  if (o.delayMs !== undefined) {
    if (typeof o.delayMs !== 'number' || !Number.isFinite(o.delayMs) || o.delayMs < 0) throw jobErr(`${what}: delayMs must be a number of milliseconds, 0 or more`, 'For example delayMs: 60_000 (a minute)')
    t = nowMs + o.delayMs
  } else if (o.at !== undefined) {
    const ms = o.at instanceof Date ? o.at.getTime() : typeof o.at === 'string' ? Date.parse(o.at) : NaN
    if (!Number.isFinite(ms)) throw jobErr(`${what}: at must be a Date or an ISO time`, 'For example at: "2026-12-01T09:00:00Z"')
    t = Math.max(nowMs, ms)
  }
  if (t - nowMs > JOB_LIMITS.maxDelayMs) throw jobErr(`${what}: at most ${JOB_LIMITS.maxDelayMs / DAY} days ahead`, 'Schedule closer, or use every() for repeating work')
  return t
}

/** The `ctx.jobs` of one plugin context (its plugin, project, dataset and caller). */
export function jobsApi(host: JobsHost, plugin: string, project: Project, ds: Dataset | null, access: Access | null, o: { /** an onPublish hook's context */ hook?: boolean } = {}, now: () => number = Date.now) {
  const { store } = host
  const pid = project.id
  const defOf = (name: unknown): JobDefinition => {
    const defs = host.defs(plugin)
    const d = typeof name === 'string' ? defs?.get(name) : undefined
    if (!d) {
      throw new SepareError(400, 'plugin_job_unknown', `Plugin ${plugin} declares no job "${String(name)}"`, {
        hint: defs?.size ? `Declared jobs: ${[...defs.keys()].join(', ')}` : 'Declare the handler first: definePlugin({ jobs: { <name>: { run(event) { … } } } })' })
    }
    return d
  }
  const keyOf = (key: unknown): string | null => {
    if (key === undefined || key === null) return null
    if (typeof key !== 'string' || !key || key.length > KEY_MAX) throw jobErr(`key must be a string of 1 to ${KEY_MAX} characters`, 'For example key: `push:${doc._id}`')
    return key
  }
  const payloadOf = (payload: unknown): string => {
    let json: string
    try { json = JSON.stringify(payload === undefined ? null : payload) } catch { throw jobErr('The job payload must be JSON', 'Pass plain data (ids, not documents or functions)') }
    if (json === undefined) throw jobErr('The job payload must be JSON', 'Pass plain data (ids, not documents or functions)')
    if (Buffer.byteLength(json) > JOB_LIMITS.maxPayloadBytes) {
      throw new SepareError(413, 'too_large', `The job payload is over ${JOB_LIMITS.maxPayloadBytes / 1024} KB`, { hint: 'Pass ids and read the data when the job runs' })
    }
    return json
  }
  const datasetOf = (v: unknown): string | null => {
    if (v === undefined) return ds?.name ?? null
    if (v === null) return null
    if (typeof v !== 'string' || !host.app.admin.datasets(pid).some((d) => d.name === v)) throw jobErr(`Unknown dataset "${String(v)}"`, 'Pass the name of a dataset of this project, or null for none')
    return v
  }
  const put = (name: string, payload: unknown, nextMs: number, opt: { key?: unknown; dataset?: unknown; intervalMs: number | null; /** every(): keep a running series' next run */ keepSchedule?: boolean }) => {
    const d = defOf(name)
    const dataset = datasetOf(opt.dataset)
    const runAs = runAsOf(host.app, access, { hook: o.hook, permission: d.permission, dataset })
    // The job's permission is checked now (no scheduling what the caller may not do) and again on every run. The
    // anonymous intake has no permission of its own: the declared one is its whole grant.
    if (d.permission && access && runAs.kind !== 'intake' && !can(access, d.permission, dataset ?? undefined)) {
      throw new SepareError(403, 'forbidden', `Missing permission: ${d.permission}`, { details: { required: d.permission }, hint: `The job ${name} needs ${d.permission}${dataset ? ` in ${dataset}` : ''}` })
    }
    const key = keyOf(opt.key)
    const json = payloadOf(payload)
    const nowIso = new Date(now()).toISOString()
    const fields = { name, dataset, payload: json, runAs, maxAttempts: d.retries + 1, backoffMs: d.backoffMs, intervalMs: opt.intervalMs,
      nextAttemptAt: new Date(nextMs).toISOString(), now: nowIso }
    /** Replace a keyed job. A pending one keeps its principal and gets the narrower of both scopes: a wider caller never widens it. */
    const replace = (existing: Row) => {
      if (existing.status === 'pending') {
        const old = JSON.parse(existing.run_as) as RunAs
        fields.runAs = { ...old, scope: narrowScope(old.scope ?? { perms: [], datasets: [], types: [] }, runAs.scope) }
      }
      // every() called again for the same series (a plugin may call it on every request): its next run stays, so
      // calling it more often than the interval never starves the series.
      if (opt.keepSchedule && existing.status === 'pending' && existing.name === name && Number(existing.interval_ms) === opt.intervalMs && existing.next_attempt_at) {
        // Nothing else changed: leave the row alone (a run in progress keeps its outcome).
        if (existing.payload === json && (existing.dataset ?? null) === dataset && existing.run_as === JSON.stringify(fields.runAs)) return viewOf(existing, now())
        fields.nextAttemptAt = existing.next_attempt_at
      }
      store.replace(existing.id, fields)
      return viewOf(store.get(existing.id)!, now())
    }
    const existing = key ? store.byKey(pid, plugin, key) : undefined
    if (existing) return replace(existing)
    if (store.pendingCount(pid, plugin) >= JOB_LIMITS.maxPending) {
      throw new SepareError(429, 'plugin_jobs_limit', `Plugin ${plugin} has ${JOB_LIMITS.maxPending} pending jobs in this project`, { hint: 'Use a key so a job replaces the earlier one, or batch the work into fewer jobs' })
    }
    const id = newId('job')
    if (store.insert({ id, projectId: pid, plugin, key, ...fields })) return viewOf(store.get(id)!, now())
    // Another process inserted the same key between the lookup and the insert: replace that one instead.
    const again = key ? store.byKey(pid, plugin, key) : undefined
    if (!again) throw new SepareError(409, 'conflict', `The job ${name} could not be stored`, { hint: 'Schedule it again' })
    return replace(again)
  }
  const own = (idOrKey: unknown): Row | undefined => {
    if (typeof idOrKey !== 'string' || !idOrKey) return undefined
    const byId = store.get(idOrKey)
    if (byId && byId.project_id === pid && byId.plugin === plugin) return byId
    return store.byKey(pid, plugin, idOrKey)
  }
  return {
    /** Run `name` once, now or later (delayMs, at), retried with the handler's backoff. With a key, an earlier job of that key is replaced. */
    schedule(name: string, payload?: unknown, opts: ScheduleOpts = {}) {
      if (!isObj(opts)) throw jobErr('schedule(name, payload, opts): opts must be an object', '{ delayMs?, at?, key?, dataset? }')
      return put(name, payload, when(opts, now(), 'schedule'), { key: opts.key, dataset: opts.dataset, intervalMs: null })
    },
    /** Run `name` every `intervalMs` (at least a minute) until cancelled. The key defaults to the name: one series per name. */
    every(name: string, intervalMs: number, opts: EveryOpts = {}) {
      if (!isObj(opts)) throw jobErr('every(name, intervalMs, opts): opts must be an object', '{ key?, payload?, firstDelayMs?, firstRunAt?, dataset? }')
      if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs < JOB_LIMITS.minIntervalMs || intervalMs > JOB_LIMITS.maxDelayMs) {
        throw jobErr(`every: intervalMs must be from ${JOB_LIMITS.minIntervalMs} (a minute) to ${JOB_LIMITS.maxDelayMs} ms`, 'For example every("refresh", 24 * 3600_000) for once a day')
      }
      const explicit = opts.firstDelayMs !== undefined || opts.firstRunAt !== undefined
      const first = explicit ? when({ delayMs: opts.firstDelayMs, at: opts.firstRunAt }, now(), 'every') : now() + intervalMs
      return put(name, opts.payload, first, { key: opts.key ?? name, dataset: opts.dataset, intervalMs: Math.round(intervalMs), keepSchedule: !explicit })
    },
    /** Cancel a pending job of this plugin in this project, by id or key. False when there is none (or it already finished). */
    cancel(idOrKey: string): boolean {
      const r = own(idOrKey)
      return r ? store.cancel(r.id, new Date(now()).toISOString()) : false
    },
    /** One job of this plugin in this project, by id or key, or null. */
    get(idOrKey: string): JobView | null {
      const r = own(idOrKey)
      return r ? viewOf(r, now()) : null
    },
    /** This plugin's jobs in this project, newest first (at most 500). */
    list(opts: { status?: JobView['status']; name?: string; limit?: number } = {}): JobView[] {
      return store.list(pid, plugin, isObj(opts) ? opts : {}).map((r) => viewOf(r, now()))
    },
  }
}

/** Jobs of a project for admins (GET /v1/projects/:pid/plugins/:name/jobs). */
export function listProjectJobs(store: PluginJobStore, projectId: string, plugin: string | null, o: { status?: string; name?: string; limit?: number } = {}, nowMs = Date.now()): JobView[] {
  return store.list(projectId, plugin, o).map((r) => viewOf(r, nowMs))
}
export const jobView = viewOf

// ------------------------------------------------------------------------------------------------- the worker

export interface WorkerHost {
  app: App
  store: PluginJobStore
  /** The loaded plugin's handlers, or null when the plugin is not loaded. */
  defs(plugin: string): Map<string, JobDefinition> | null
  /** Is the plugin on in this project (instance, organization and project switches)? */
  enabled(project: Project, plugin: string): boolean
  /** The plugin context a run gets. */
  context(plugin: string, project: Project, ds: Dataset | null, access: Access): unknown
  /** A failure that is not an expected PluginError: the plugin's health. */
  failed(plugin: string, projectId: string, err: unknown): void
  isPluginError(err: unknown): boolean
}

const errorOf = (e: unknown): { code: string; message: string } => {
  const x = e as { code?: unknown; message?: unknown }
  return { code: typeof x?.code === 'string' && x.code ? x.code : 'error', message: (typeof x?.message === 'string' ? x.message : String(e)).slice(0, 1000) }
}

/**
 * One worker tick: claim the due jobs and start them, at most JOB_LIMITS.concurrency of this process at once. With
 * `wait` (tests, the default) it resolves when the started runs have settled; the server's worker does not wait, so
 * one slow job never holds up the others. Prunes old finished rows. Returns what happened to the runs it waited for.
 */
export async function runDueJobs(host: WorkerHost, nowMs = Date.now(), opts: { wait?: boolean } = {}): Promise<{ started: number; ran: number; failed: number; postponed: number }> {
  const { store } = host
  const out = { started: 0, ran: 0, failed: 0, postponed: 0 }
  store.queue.prune(new Date(nowMs - JOB_LIMITS.keepFinishedMs).toISOString())
  const free = JOB_LIMITS.concurrency - store.running.size
  if (free <= 0) return out
  // A run of this process that has not settled (a timed-out handler) keeps its job: it is never started twice here.
  const due = store.queue.dueRows<Row>(nowMs, { limit: Math.min(JOB_LIMITS.batch, free) + store.running.size }).filter((r) => !store.running.has(r.id)).slice(0, free)
  const started: Promise<void>[] = []
  for (const r of due) {
    if (!store.queue.claim(r.id, nowMs)) continue
    const claim = store.claimed(r.id)
    if (!claim) continue
    out.started++
    const p = runOne(host, claim.row, claim.lease, claim.version, nowMs, out).catch((e) => host.failed(r.plugin, r.project_id, e)).finally(() => store.running.delete(r.id))
    store.running.set(r.id, p)
    started.push(p)
  }
  if (opts.wait !== false) await Promise.all(started)
  return out
}

/** Wait for every run this process started (shutdown, tests). */
export async function jobsIdle(store: PluginJobStore): Promise<void> {
  while (store.running.size) await Promise.allSettled([...store.running.values()])
}

async function runOne(host: WorkerHost, row: Row, lease0: number, version: string, nowMs: number, out: { ran: number; failed: number; postponed: number }): Promise<void> {
  const { store, app } = host
  // The worker's clock: `nowMs` (tests pass a later time) moving with real time while the job runs.
  const skew = nowMs - Date.now()
  const clock = () => Date.now() + skew
  const iso = (ms: number) => new Date(ms).toISOString()
  let lease = lease0
  const finish = (set: Parameters<PluginJobStore['finish']>[3]) => store.finish(row.id, lease, version, set)
  const giveUp = (err: { code: string; message: string }) => {
    finish({ status: 'failed', attempts: Number(row.attempts) + 1, runs: Number(row.runs), nextAttemptAt: null, lastRunAt: null, lastError: JSON.stringify(err), now: iso(clock()) })
    out.failed++
  }
  const postpone = (ms: number) => { store.postpone(row.id, iso(nowMs + ms), iso(nowMs)); out.postponed++ }
  let project: Project
  try { project = app.project(row.project_id) } catch { giveUp({ code: 'not_found', message: `Project ${row.project_id} no longer exists` }); return }
  const defs = host.defs(row.plugin)
  if (!defs || !host.enabled(project, row.plugin)) { postpone(JOB_LIMITS.pausedRecheckMs); return }
  // An archived project or a suspended organization is read-only, a frozen dataset too: the job waits, no attempt counts.
  try { assertWritable(app.admin, project.id) } catch { postpone(JOB_LIMITS.pausedRecheckMs); return }
  if (row.dataset && activeFreeze(app.admin.dataset(project.id, row.dataset))) { postpone(JOB_LIMITS.frozenRecheckMs); return }
  const def = defs.get(row.name)
  if (!def) { giveUp({ code: 'plugin_job_unknown', message: `Plugin ${row.plugin} no longer declares the job "${row.name}"` }); return }
  const runAs = JSON.parse(row.run_as) as RunAs
  let access: Access | null
  try { access = await accessOfRunAs(app, runAs, project.id) } catch { access = null }
  if (!access) {
    giveUp({ code: 'plugin_job_run_as_missing', message: `The ${runAs.kind} that scheduled this job can no longer act in the project (revoked, expired, disabled or removed)` })
    return
  }
  if (def.permission && !can(access, def.permission, row.dataset ?? undefined)) { giveUp({ code: 'forbidden', message: `Missing permission: ${def.permission}` }); return }
  let ds: Dataset | null = null
  if (row.dataset) {
    try { ds = app.dataset(project, row.dataset) } catch { giveUp({ code: 'not_found', message: `Dataset ${row.dataset} no longer exists` }); return }
  }
  const attempt = Number(row.attempts) + 1
  const recurring = row.interval_ms !== null && row.interval_ms !== undefined
  const started = clock()
  const abort = new AbortController()
  let timedOut = false
  // Over its budget the handler is told to stop (the signal); its claim is kept, and renewed, until it settles, so the
  // retry never overlaps it. A handler that ignores the signal holds its job in this process until it returns.
  const timer = setTimeout(() => { timedOut = true; abort.abort(Object.assign(new Error(`timed out after ${def.timeoutMs} ms`), { code: 'plugin_job_timeout' })) }, def.timeoutMs)
  timer.unref?.()
  const renew = setInterval(() => { try { const next = store.renew(row.id, lease, clock() + JOB_LIMITS.leaseMs); if (next) lease = next } catch { /* closed */ } }, Math.max(1000, JOB_LIMITS.leaseMs / 4))
  renew.unref?.()
  let error: unknown = null
  try {
    const ctx = host.context(row.plugin, project, ds, access)
    const event: JobRunEvent = { ctx, signal: abort.signal, payload: JSON.parse(row.payload), attempt,
      job: { id: row.id, name: row.name, key: row.job_key ?? null, recurring, runs: Number(row.runs), createdAt: row.created_at } }
    await def.run(event)
  } catch (e) { error = e } finally { clearTimeout(timer); clearInterval(renew) }
  if (timedOut) error = abort.signal.reason
  const end = clock()
  if (error === null) {
    finish(recurring
      ? { status: 'pending', attempts: 0, runs: Number(row.runs) + 1, nextAttemptAt: iso(Math.max(end, started + Number(row.interval_ms))), lastRunAt: iso(started), lastError: null, now: iso(end) }
      : { status: 'done', attempts: attempt, runs: Number(row.runs) + 1, nextAttemptAt: null, lastRunAt: iso(started), lastError: null, now: iso(end) })
    out.ran++
    return
  }
  // TES-549: a handler that waits for capacity (a rate limit, a daily cap) throws with `defer` (ms): the job runs again
  // then, and no attempt counts.
  const defer = (error as { defer?: unknown })?.defer
  if (!timedOut && typeof defer === 'number' && Number.isFinite(defer) && defer > 0) {
    store.postpone(row.id, iso(Math.max(end, nowMs) + Math.min(Math.max(defer, SECOND), JOB_LIMITS.maxDelayMs)), iso(end))
    out.postponed++
    return
  }
  if (!host.isPluginError(error)) host.failed(row.plugin, project.id, error)
  const err = errorOf(error)
  const backoff = JSON.parse(row.backoff_ms) as number[]
  const permanent = (error as { retry?: unknown })?.retry === false
  const exhausted = permanent || attempt > backoff.length
  if (!exhausted) {
    finish({ status: 'pending', attempts: attempt, runs: Number(row.runs), nextAttemptAt: iso(end + backoff[attempt - 1]), lastRunAt: iso(started), lastError: JSON.stringify(err), now: iso(end) })
  } else if (recurring && !permanent) {
    // A series keeps going: this run gave up, the next one is due one interval after it started.
    finish({ status: 'pending', attempts: 0, runs: Number(row.runs) + 1, nextAttemptAt: iso(Math.max(end, started + Number(row.interval_ms))), lastRunAt: iso(started), lastError: JSON.stringify(err), now: iso(end) })
  } else {
    finish({ status: 'failed', attempts: attempt, runs: Number(row.runs) + 1, nextAttemptAt: null, lastRunAt: iso(started), lastError: JSON.stringify(err), now: iso(end) })
  }
  out.failed++
}

// TES-281: SQL for automations, versions, runs, step states, secrets and per-document trigger state (admin database,
// so hosted mode keeps them in the content transaction; 000_baseline.sql, Postgres counterpart too).
import type { AutomationCondition } from './definition/values.ts' // TES-857
import type { DatabaseSync } from 'node:sqlite'
import { inJson, stmt, tx } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { readCache } from '../store/read-cache.ts'
import { acquireLease as takeLease, releaseLease as giveUpLease } from '../store/leases.ts' // the scheduler leases
import type { AutomationDefinition, AutomationTask, RunStatus, StepStatus } from './definition/types.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>
const json = <T>(s: unknown): T | null => (typeof s === 'string' && s ? JSON.parse(s) as T : null)
const str = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v))

export interface AutomationRow {
  projectId: string
  id: string
  title: string
  enabled: boolean
  draftVersion: number
  activeVersion: number | null
  triggerType: string | null
  runAs: string | null
  runAsOwned: boolean
  hookKeyHash: string | null
  /** TES-589: the incoming hook's signing secret, encrypted (src/automations/signature.ts); null when none is set. */
  hookSigningSecret: string | null
  approval: ApprovalState | null
  nextFireAt: string | null
  /** schedule trigger: when it last fired ($trigger.previousAt of the next run). */
  lastFireAt: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  /** TES-450: the person whose permissions bound the run-as credential (who enabled it); null for older rows. */
  enabledBy: string | null
  /** TES-450: why the automation was paused (it is disabled until an admin enables it again), else null. */
  paused: PausedState | null
}
export interface PausedState { code: string; message: string; at: string; userId: string | null }
interface ApprovalState { state: 'pending' | 'approved' | 'rejected'; requestedBy: string; at: string; approvalId: string; version: number }

export interface RunRow {
  id: string
  projectId: string
  automationId: string
  version: number
  dataset: string
  status: RunStatus
  dryRun: boolean
  triggerType: string
  triggerSummary: string
  documentId: string | null
  scope: unknown
  state: RunState | null
  error: { code: string; message: string; stepId?: string; hint?: string } | null
  waiting: RunWaiting | null
  depth: number
  perform: string[]
  dueAt: string | null
  leaseHolder: string | null
  leaseUntil: number | null
  dedupeKey: string | null
  startedBy: string | null
  startedAt: string
  finishedAt: string | null
  updatedAt: string
}

/** What a waiting run waits for (Run.waiting). */
export interface RunWaiting { stepId: string; until?: string; reason: string; kind?: 'delay' | 'approval' | 'event'; taskId?: string; /** waitFor: the wait row (internal). */ waitId?: string }

/** The interpreter state of a run (persisted after every step). */
export interface Frame {
  /** List key: "root", "<stepId>.then", "<stepId>.else", "<stepId>.cases.<key>", "<stepId>.default", "<stepId>.body", "<stepId>.branches.<n>". */
  list: string
  index: number
  /** A sequential forEach (concurrency 1): the body runs once per item in this frame. */
  loop?: { stepId: string; items: unknown[]; i: number; results: Record<string, unknown>[] }
  /** 0.10: a parallel step or a concurrent forEach: its branches run as threads, each with its own frames. */
  fork?: Fork
}
/** One branch of a fork (a parallel branch, or one item of a concurrent forEach). */
export interface Thread {
  frames: Frame[]
  status: 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'stopped'
  error?: { code: string; message: string; hint?: string; stepId?: string } | null
  /** forEach item index. */
  item?: number
  /** forEach: outputs of this item's body steps ($steps.<bodyStep> inside the item, results[item] afterwards). */
  local?: Record<string, unknown>
  /** While waiting: what for. */
  wait?: RunWaiting | null
}
export interface Fork {
  stepId: string
  kind: 'parallel' | 'forEach'
  threads: Thread[]
  /** Cancel the other branches when one fails (parallel; default true). */
  failFast: boolean
  /** forEach: the items, how many run at a time, and the next item to start. */
  items?: unknown[]
  concurrency?: number
  next?: number
  /** A branch failed or stopped the run: the others are being cancelled. */
  cancelling?: 'failed' | 'stopped' | null
}
export interface RunState {
  frames: Frame[]
  steps: Record<string, unknown>
  vars: Record<string, unknown>
  /** Attempt per step key (stepId@iteration). */
  attempts: Record<string, number>
  /** Completed passes per step key (a next/goto loop runs a step again: a new idempotency key per pass). */
  passes?: Record<string, number>
  seq: number
  executed: number
  /** Time spent executing (waits excluded), for the run timeout. */
  activeMs: number
  done?: boolean
  /** TES-774: a dry run that runs its AI steps on the model (DryRunInput.ai). */
  ai?: boolean
}

export interface StepRow {
  runId: string
  stepId: string
  iteration: string
  seq: number
  type: string
  status: StepStatus
  attempt: number
  input: unknown
  output: unknown
  error: { code: string; message: string; hint?: string; details?: unknown } | null
  dryRun: 'ran' | 'simulated' | 'skipped' | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  /** TES-774: earlier attempts, a scheduled retry and the fallback that handled a failure (null: none). */
  detail?: StepDetail | null
}
/** TES-774: one earlier attempt of a retried step. */
export interface StepAttempt { attempt: number; error: { code: string; message: string; hint?: string } | null; startedAt: string | null; finishedAt: string | null; durationMs: number | null }
/** TES-774: what a step shows besides its status (automation_steps.detail). */
export interface StepDetail {
  /** The earlier attempts of a retried step, oldest first. */
  attempts?: StepAttempt[]
  /** A failed attempt waits for its retry: when the next attempt starts, and how many attempts the step has. */
  retry?: { at: string; next: number; of: number }
  /** The step failed and its onError handled it: the run continued (continue) or jumped to a step (goto). */
  fallback?: { onError: 'continue' | 'goto'; to?: string }
}
/** TES-774: events of a waitFor step's type whose filter was false (automation_waits.misses). */
export interface WaitMisses { count: number; last: { at: string; summary: string | null; explain?: unknown } | null }

const toAutomation = (r: Row): AutomationRow => ({
  projectId: r.project_id, id: r.id, title: r.title, enabled: !!r.enabled, draftVersion: Number(r.draft_version), activeVersion: r.active_version === null || r.active_version === undefined ? null : Number(r.active_version),
  triggerType: r.trigger_type ?? null, runAs: r.run_as ?? null, runAsOwned: !!r.run_as_owned, hookKeyHash: r.hook_key_hash ?? null, hookSigningSecret: r.hook_signing_secret ?? null, approval: json(r.approval),
  nextFireAt: r.next_fire_at ?? null, lastFireAt: r.last_fire_at ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
  enabledBy: r.enabled_by ?? null, paused: json(r.paused),
})
/** TES-364: sort keys of the run list. */
export const RUN_SORTS = ['time', 'status', 'automation', 'finished'] as const
export type RunSort = typeof RUN_SORTS[number]
const RUN_SORT_SQL: Record<RunSort, string> = { time: 'started_at', status: 'status', automation: 'automation_id', finished: 'finished_at' }
interface RunListFilter { projectId: string; automationId?: string; status?: RunStatus[]; documentId?: string }
function runWhere(f: RunListFilter): { where: string[]; p: unknown[] } {
  const where = ['project_id = ?']
  const p: unknown[] = [f.projectId]
  if (f.automationId) { where.push('automation_id = ?'); p.push(f.automationId) }
  if (f.status?.length) { where.push(`status IN (${f.status.map(() => '?').join(',')})`); p.push(...f.status) }
  if (f.documentId) { where.push('document_id = ?'); p.push(f.documentId) }
  return { where, p }
}

const toRun = (r: Row): RunRow => ({
  id: r.id, projectId: r.project_id, automationId: r.automation_id, version: Number(r.version), dataset: r.dataset, status: r.status, dryRun: !!r.dry_run,
  triggerType: r.trigger_type, triggerSummary: r.trigger_summary, documentId: r.document_id ?? null, scope: json(r.scope), state: json(r.state), error: json(r.error),
  waiting: json(r.waiting), depth: Number(r.depth ?? 0), perform: json<string[]>(r.perform) ?? [], dueAt: r.due_at ?? null, leaseHolder: r.lease_holder ?? null,
  leaseUntil: r.lease_until === null || r.lease_until === undefined ? null : Number(r.lease_until), dedupeKey: r.dedupe_key ?? null, startedBy: r.started_by ?? null,
  startedAt: r.started_at, finishedAt: r.finished_at ?? null, updatedAt: r.updated_at,
})
/** A task row as stored (AutomationTask plus the fields deciding needs). */
export interface TaskRow extends AutomationTask { iteration: string; allowAgents: boolean; updatedAt: string }
const toTask = (r: Row): TaskRow => ({
  id: r.id, projectId: r.project_id, automationId: r.automation_id, runId: r.run_id, stepId: r.step_id, iteration: r.iteration ?? '', title: r.title,
  ...(r.description ? { description: r.description } : {}), assignees: json(r.assignees) ?? {}, allowAgents: !!r.allow_agents, ...(r.form ? { form: json(r.form)! } : {}),
  ...(r.document_id ? { documentId: r.document_id } : {}), status: r.status, dueAt: r.due_at ?? null, decidedBy: r.decided_by ?? null, decidedAt: r.decided_at ?? null,
  comment: r.comment ?? null, input: json(r.input) ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
})

/** A waitFor step waiting for an event. */
export interface WaitRow {
  id: string
  projectId: string
  automationId: string
  runId: string
  stepId: string
  dataset: string
  eventType: string
  spec: { event: Record<string, unknown>; filter?: string | AutomationCondition | null }
  scope: Record<string, unknown> | null
  until: string
  event: unknown
  matchedAt: string | null
  createdAt: string
  /** TES-774: events of its type whose filter was false (the why of a wait that goes on). */
  misses?: WaitMisses | null
}
const toWait = (r: Row): WaitRow => ({
  id: r.id, projectId: r.project_id, automationId: r.automation_id, runId: r.run_id, stepId: r.step_id, dataset: r.dataset, eventType: r.event_type,
  spec: json(r.spec) ?? { event: {} }, scope: json(r.scope), until: r.until, event: json(r.event), matchedAt: r.matched_at ?? null, createdAt: r.created_at,
  ...(r.misses !== undefined ? { misses: json<WaitMisses>(r.misses) } : {}),
})

const toStep = (r: Row): StepRow => ({
  runId: r.run_id, stepId: r.step_id, iteration: r.iteration ?? '', seq: Number(r.seq), type: r.type, status: r.status, attempt: Number(r.attempt), input: json(r.input),
  output: json(r.output), error: json(r.error), dryRun: r.dry_run ?? null, startedAt: r.started_at ?? null, finishedAt: r.finished_at ?? null,
  durationMs: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms), detail: json<StepDetail>(r.detail),
})

/** A saved version of an automation. */
export interface VersionRow { version: number; savedBy: string; savedAt: string; definition: AutomationDefinition; note?: string }
const toVersion = (r: Row): VersionRow => ({ version: Number(r.version), savedBy: r.saved_by, savedAt: r.saved_at, definition: JSON.parse(r.definition), ...(r.note ? { note: r.note } : {}) })

export const ACTIVE: RunStatus[] = ['queued', 'running', 'waiting']
export const TERMINAL: RunStatus[] = ['succeeded', 'failed', 'cancelled', 'timed_out']

/** The condition of a run a worker may claim (params: now ISO, now ms): due, not leased, live project. Dry runs execute inline only. */
const DUE_RUN = `r.status IN ('queued','running','waiting') AND r.due_at IS NOT NULL AND r.due_at <= ? AND r.dry_run = 0
        AND (r.lease_until IS NULL OR r.lease_until < ?) AND p.archived_at IS NULL AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = p.organization_id AND so.suspended_at IS NOT NULL)`

export class AutomationStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: unknown[]): Row | undefined { return stmt(this.db, sql).get(...(p as never[])) as Row | undefined }
  #all(sql: string, ...p: unknown[]): Row[] { return stmt(this.db, sql).all(...(p as never[])) as Row[] }
  #run(sql: string, ...p: unknown[]): number { return Number(stmt(this.db, sql).run(...(p as never[])).changes) }

  /** BEGIN IMMEDIATE (a cross-process write lock, also on Postgres), or the caller's transaction when already in one. */
  transaction<T>(fn: () => T): T { return this.db.isTransaction ? fn() : tx(this.db, fn) }

  // ---------------------------------------------------------------- automations
  automation(projectId: string, id: string): AutomationRow | undefined {
    const r = this.#get('SELECT * FROM automations WHERE project_id = ? AND id = ?', projectId, id)
    return r && toAutomation(r)
  }
  automations(projectId: string): AutomationRow[] {
    return this.#all('SELECT * FROM automations WHERE project_id = ? ORDER BY title, id', projectId).map(toAutomation)
  }
  /** TES-450: enabled automations with a run-as credential, in every project (the periodic run-as check). */
  enabledWithRunAs(): AutomationRow[] {
    return this.#all(`SELECT * FROM automations WHERE enabled = 1 AND run_as IS NOT NULL AND ${notInTrash()} ORDER BY project_id, id`).map(toAutomation)
  }
  /**
   * Enabled automations of a project whose trigger is one of `types` (event matching in every commit). TES-292: read
   * through the read cache, so a commit makes no query while no automation was enabled, disabled or changed version.
   * Only id, enabled, activeVersion, triggerType and createdAt are current in these rows (the cache ignores updates of
   * the other columns); the rows are frozen.
   */
  enabledByTrigger(projectId: string, types: string[]): AutomationRow[] {
    return readCache(this.db).get(`automations:enabled:${projectId}`, () => this.#all('SELECT * FROM automations WHERE project_id = ? AND enabled = 1', projectId).map(toAutomation))
      .filter((a) => a.triggerType && types.includes(a.triggerType))
  }
  insertAutomation(a: { projectId: string; id: string; title: string; createdBy: string }) {
    const now = nowIso()
    this.#run('INSERT INTO automations (project_id, id, title, enabled, draft_version, created_by, created_at, updated_at) VALUES (?,?,?,0,0,?,?,?)', a.projectId, a.id, a.title, a.createdBy, now, now)
  }
  updateAutomation(projectId: string, id: string, patch: Partial<Pick<AutomationRow, 'title' | 'enabled' | 'draftVersion' | 'activeVersion' | 'triggerType' | 'runAs' | 'runAsOwned' | 'hookKeyHash' | 'hookSigningSecret' | 'approval' | 'nextFireAt' | 'lastFireAt' | 'enabledBy' | 'paused'>>) {
    const cols: string[] = []
    const vals: unknown[] = []
    const set = (c: string, v: unknown) => { cols.push(`${c} = ?`); vals.push(v) }
    if (patch.title !== undefined) set('title', patch.title)
    if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0)
    if (patch.draftVersion !== undefined) set('draft_version', patch.draftVersion)
    if (patch.activeVersion !== undefined) set('active_version', patch.activeVersion)
    if (patch.triggerType !== undefined) set('trigger_type', patch.triggerType)
    if (patch.runAs !== undefined) set('run_as', patch.runAs)
    if (patch.runAsOwned !== undefined) set('run_as_owned', patch.runAsOwned ? 1 : 0)
    if (patch.hookKeyHash !== undefined) set('hook_key_hash', patch.hookKeyHash)
    if (patch.hookSigningSecret !== undefined) set('hook_signing_secret', patch.hookSigningSecret)
    if (patch.approval !== undefined) set('approval', str(patch.approval))
    if (patch.nextFireAt !== undefined) set('next_fire_at', patch.nextFireAt)
    if (patch.lastFireAt !== undefined) set('last_fire_at', patch.lastFireAt)
    if (patch.enabledBy !== undefined) set('enabled_by', patch.enabledBy)
    if (patch.paused !== undefined) set('paused', str(patch.paused))
    set('updated_at', nowIso())
    this.#run(`UPDATE automations SET ${cols.join(', ')} WHERE project_id = ? AND id = ?`, ...vals, projectId, id)
  }
  deleteAutomation(projectId: string, id: string) {
    this.#run('DELETE FROM automation_match_state WHERE project_id = ? AND automation_id = ?', projectId, id)
    this.#run('DELETE FROM automation_hook_seen WHERE project_id = ? AND automation_id = ?', projectId, id) // TES-589
    this.#run('DELETE FROM automation_versions WHERE project_id = ? AND automation_id = ?', projectId, id)
    this.#run('DELETE FROM automations WHERE project_id = ? AND id = ?', projectId, id)
  }
  /** Schedule triggers that are due (enabled, project not archived). */
  dueSchedules(now: string, limit = 50): AutomationRow[] {
    return this.#all(`SELECT a.* FROM automations a JOIN projects p ON p.id = a.project_id
      WHERE a.enabled = 1 AND a.next_fire_at IS NOT NULL AND a.next_fire_at <= ? AND p.archived_at IS NULL AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = p.organization_id AND so.suspended_at IS NOT NULL) ORDER BY a.next_fire_at LIMIT ?`, now, limit).map(toAutomation)
  }
  nextScheduleAt(): string | null {
    return (this.#get(`SELECT MIN(a.next_fire_at) AS t FROM automations a JOIN projects p ON p.id = a.project_id WHERE a.enabled = 1 AND a.next_fire_at IS NOT NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = p.organization_id AND so.suspended_at IS NOT NULL)`)?.t as string | null) ?? null
  }

  // ---------------------------------------------------------------- versions
  /** TES-774: `note` says where the version came from ("Restored from version 3", a template). */
  insertVersion(projectId: string, id: string, version: number, def: AutomationDefinition, savedBy: string, note: string | null = null) {
    this.#run('INSERT INTO automation_versions (project_id, automation_id, version, definition, saved_by, saved_at, note) VALUES (?,?,?,?,?,?,?)', projectId, id, version, JSON.stringify(def), savedBy, nowIso(), note)
  }
  version(projectId: string, id: string, version: number): VersionRow | undefined {
    const r = this.#get('SELECT * FROM automation_versions WHERE project_id = ? AND automation_id = ? AND version = ?', projectId, id, version)
    return r && toVersion(r)
  }
  versions(projectId: string, id: string): VersionRow[] {
    return this.#all('SELECT * FROM automation_versions WHERE project_id = ? AND automation_id = ? ORDER BY version DESC', projectId, id).map(toVersion)
  }

  // ---------------------------------------------------------------- runs
  insertRun(r: Omit<RunRow, 'updatedAt' | 'finishedAt' | 'leaseHolder' | 'leaseUntil'> & { finishedAt?: string | null }): boolean {
    const n = this.#run(`INSERT INTO automation_runs (id, project_id, automation_id, version, dataset, status, dry_run, trigger_type, trigger_summary, document_id, scope, state, error, waiting, depth, perform, due_at, dedupe_key, started_by, started_at, finished_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
    r.id, r.projectId, r.automationId, r.version, r.dataset, r.status, r.dryRun ? 1 : 0, r.triggerType, r.triggerSummary.slice(0, 300), r.documentId, str(r.scope), str(r.state),
    str(r.error), str(r.waiting), r.depth, r.perform.length ? JSON.stringify(r.perform) : null, r.dueAt, r.dedupeKey, r.startedBy, r.startedAt, r.finishedAt ?? null, nowIso())
    return n > 0
  }
  run(id: string): RunRow | undefined {
    const r = this.#get('SELECT * FROM automation_runs WHERE id = ?', id)
    return r && toRun(r)
  }
  /** The dataset of each of these runs, in one query (the tasks of a list name it). */
  runDatasets(ids: readonly string[]): Map<string, string> {
    if (!ids.length) return new Map()
    return new Map(this.#all(`SELECT id, dataset FROM automation_runs WHERE ${inJson(this.db, 'id')}`, JSON.stringify([...new Set(ids)])).map((r) => [r.id, r.dataset]))
  }
  /** Save interpreter progress (and extend the lease) — only while this holder owns the run. */
  saveRun(id: string, holder: string | null, patch: { status?: RunStatus; state?: RunState | null; error?: RunRow['error']; waiting?: RunRow['waiting']; dueAt?: string | null; finishedAt?: string | null; leaseUntil?: number | null; leaseHolder?: string | null }): boolean {
    const cols: string[] = []
    const vals: unknown[] = []
    const set = (c: string, v: unknown) => { cols.push(`${c} = ?`); vals.push(v) }
    if (patch.status !== undefined) set('status', patch.status)
    if (patch.state !== undefined) set('state', str(patch.state))
    if (patch.error !== undefined) set('error', str(patch.error))
    if (patch.waiting !== undefined) set('waiting', str(patch.waiting))
    if (patch.dueAt !== undefined) set('due_at', patch.dueAt)
    if (patch.finishedAt !== undefined) set('finished_at', patch.finishedAt)
    if (patch.leaseUntil !== undefined) set('lease_until', patch.leaseUntil)
    if (patch.leaseHolder !== undefined) set('lease_holder', patch.leaseHolder)
    set('updated_at', nowIso())
    if (holder === null) return this.#run(`UPDATE automation_runs SET ${cols.join(', ')} WHERE id = ?`, ...vals, id) > 0
    return this.#run(`UPDATE automation_runs SET ${cols.join(', ')} WHERE id = ? AND lease_holder = ?`, ...vals, id, holder) > 0
  }
  /**
   * Runs a worker may claim now: due, not leased (or lease expired), project not archived. Dry runs execute inline only.
   * `onlyProjects`: limit to these projects (TES-608: the worker passes a few projects where the module is on).
   */
  dueRuns(now: string, nowMs: number, limit: number, onlyProjects?: readonly string[]): { id: string; projectId: string; automationId: string }[] {
    if (onlyProjects && !onlyProjects.length) return []
    const only = onlyProjects ? ` AND r.project_id IN (${onlyProjects.map(() => '?').join(',')})` : ''
    return this.#all(`SELECT r.id, r.project_id, r.automation_id FROM automation_runs r JOIN projects p ON p.id = r.project_id
      WHERE ${DUE_RUN}${only} ORDER BY r.due_at LIMIT ?`, now, nowMs, ...(onlyProjects ?? []), limit)
      .map((r) => ({ id: r.id, projectId: r.project_id, automationId: r.automation_id }))
  }
  /**
   * TES-608: the projects with runs a worker may claim now (as dueRuns), one row each, the earliest due first, with
   * how many and the module switches stored on the project and its organization. The worker decides from these rows
   * whether the module is on, without a look-up per project, so switched-off projects cost one row each.
   */
  dueRunProjects(now: string, nowMs: number): { projectId: string; count: number; projectModules: unknown; organizationModules: unknown }[] {
    const modules = (s: unknown) => { try { return (json<{ modules?: unknown }>(s))?.modules ?? null } catch { return null } }
    return this.#all(`SELECT r.project_id, COUNT(*) AS n, MIN(r.due_at) AS first_due, p.settings AS project_settings, o.settings AS org_settings
      FROM automation_runs r JOIN projects p ON p.id = r.project_id LEFT JOIN organizations o ON o.id = p.organization_id
      WHERE ${DUE_RUN} GROUP BY r.project_id, p.settings, o.settings ORDER BY first_due, r.project_id`, now, nowMs)
      .map((r) => ({ projectId: r.project_id as string, count: Number(r.n), projectModules: modules(r.project_settings), organizationModules: modules(r.org_settings) }))
  }
  nextRunDueAt(nowMs: number): string | null {
    return (this.#get(`SELECT MIN(r.due_at) AS t FROM automation_runs r JOIN projects p ON p.id = r.project_id
      WHERE r.status IN ('queued','running','waiting') AND r.dry_run = 0 AND (r.lease_until IS NULL OR r.lease_until < ?) AND p.archived_at IS NULL AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = p.organization_id AND so.suspended_at IS NOT NULL)`, nowMs)?.t as string | null) ?? null
  }
  /**
   * Claim a run for `holder` (one transaction, so two processes never both win): it must be unleased (or the lease
   * expired, or ours), not terminal, and — when it starts — below the automation's concurrency limit.
   */
  claim(id: string, holder: string, nowMs: number, leaseMs: number, concurrency: number): RunRow | null {
    return this.transaction(() => {
      const r = this.run(id)
      if (!r || TERMINAL.includes(r.status)) return null
      if (r.leaseHolder && r.leaseHolder !== holder && (r.leaseUntil ?? 0) >= nowMs) return null
      if (r.status === 'queued' && !r.dryRun) {
        const running = Number(this.#get(`SELECT COUNT(*) AS n FROM automation_runs WHERE project_id = ? AND automation_id = ? AND status = 'running' AND dry_run = 0 AND id <> ?
          AND lease_until IS NOT NULL AND lease_until >= ?`, r.projectId, r.automationId, id, nowMs)?.n ?? 0)
        if (running >= concurrency) return null
      }
      this.#run(`UPDATE automation_runs SET lease_holder = ?, lease_until = ?, status = 'running', waiting = NULL, updated_at = ? WHERE id = ?`, holder, nowMs + leaseMs, nowIso(), id)
      return this.run(id)!
    })
  }
  extendLease(id: string, holder: string, until: number): boolean {
    return this.#run('UPDATE automation_runs SET lease_until = ? WHERE id = ? AND lease_holder = ?', until, id, holder) > 0
  }
  runs(f: RunListFilter & { limit: number; before?: { startedAt: string; id: string }; page?: { offset: number; sort: RunSort; order: 'asc' | 'desc' } }): RunRow[] {
    const { where, p } = runWhere(f)
    if (f.page) { // TES-364: page mode
      const dir = f.page.order === 'asc' ? 'ASC' : 'DESC'
      return this.#all(`SELECT * FROM automation_runs WHERE ${where.join(' AND ')} ORDER BY ${RUN_SORT_SQL[f.page.sort]} ${dir}, started_at ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...p, f.limit, f.page.offset).map(toRun)
    }
    if (f.before) { where.push('(started_at < ? OR (started_at = ? AND id < ?))'); p.push(f.before.startedAt, f.before.startedAt, f.before.id) }
    p.push(f.limit)
    return this.#all(`SELECT * FROM automation_runs WHERE ${where.join(' AND ')} ORDER BY started_at DESC, id DESC LIMIT ?`, ...p).map(toRun)
  }
  /** TES-364: runs matching the filter (the paged list's total). */
  countRuns(f: RunListFilter): number {
    const { where, p } = runWhere(f)
    return Number(this.#get(`SELECT COUNT(*) AS n FROM automation_runs WHERE ${where.join(' AND ')}`, ...p)?.n ?? 0)
  }
  // ---------------------------------------------------------------- signed incoming requests seen (TES-589 review)
  /** Record a signed request's digest; false when it was seen before (a replay). Atomic under concurrency. */
  markHookSeen(projectId: string, automationId: string, digest: string, at: string): boolean {
    return this.#run('INSERT INTO automation_hook_seen (project_id, automation_id, digest, run_id, seen_at) VALUES (?,?,?,NULL,?) ON CONFLICT DO NOTHING', projectId, automationId, digest, at) > 0
  }
  /** The run a seen request started (null when it started none: filtered, or only woke waiting runs). */
  hookSeenRun(projectId: string, automationId: string, digest: string): string | null {
    const r = this.#get('SELECT run_id FROM automation_hook_seen WHERE project_id = ? AND automation_id = ? AND digest = ?', projectId, automationId, digest)
    return r?.run_id ? String(r.run_id) : null
  }
  setHookSeenRun(projectId: string, automationId: string, digest: string, runId: string) {
    this.#run('UPDATE automation_hook_seen SET run_id = ? WHERE project_id = ? AND automation_id = ? AND digest = ?', runId, projectId, automationId, digest)
  }
  forgetHookSeen(projectId: string, automationId: string, digest: string) {
    this.#run('DELETE FROM automation_hook_seen WHERE project_id = ? AND automation_id = ? AND digest = ?', projectId, automationId, digest)
  }
  pruneHookSeen(projectId: string, automationId: string, before: string) {
    this.#run('DELETE FROM automation_hook_seen WHERE project_id = ? AND automation_id = ? AND seen_at < ?', projectId, automationId, before)
  }
  clearHookSeen(projectId: string, automationId: string) {
    this.#run('DELETE FROM automation_hook_seen WHERE project_id = ? AND automation_id = ?', projectId, automationId)
  }
  /** TES-589: the id of the run that a dedupe key already started (a signed hook's replay), else null. */
  runByDedupe(projectId: string, automationId: string, dedupeKey: string): string | null {
    const r = this.#get('SELECT id FROM automation_runs WHERE project_id = ? AND automation_id = ? AND dedupe_key = ?', projectId, automationId, dedupeKey)
    return r ? String(r.id) : null
  }
  lastRun(projectId: string, automationId: string): RunRow | undefined {
    const r = this.#get('SELECT * FROM automation_runs WHERE project_id = ? AND automation_id = ? AND dry_run = 0 ORDER BY started_at DESC, id DESC LIMIT 1', projectId, automationId)
    return r && toRun(r)
  }
  stats(projectId: string, automationId: string, since: string): { runs: number; failed: number } {
    const r = this.#get(`SELECT COUNT(*) AS n, SUM(CASE WHEN status IN ('failed','timed_out') THEN 1 ELSE 0 END) AS f FROM automation_runs
      WHERE project_id = ? AND automation_id = ? AND dry_run = 0 AND started_at >= ?`, projectId, automationId, since)
    return { runs: Number(r?.n ?? 0), failed: Number(r?.f ?? 0) }
  }
  /** Runs created for an automation since a time (rate limit) and its runs still queued (queue cap). */
  recentCount(projectId: string, automationId: string, since: string): number {
    return Number(this.#get('SELECT COUNT(*) AS n FROM automation_runs WHERE project_id = ? AND automation_id = ? AND dry_run = 0 AND started_at >= ?', projectId, automationId, since)?.n ?? 0)
  }
  queuedCount(projectId: string, automationId: string): number {
    return Number(this.#get(`SELECT COUNT(*) AS n FROM automation_runs WHERE project_id = ? AND automation_id = ? AND status = 'queued'`, projectId, automationId)?.n ?? 0)
  }
  /** Active (not finished) runs of an automation, optionally for one document. */
  activeRuns(projectId: string, automationId: string, documentId?: string): RunRow[] {
    return (documentId
      ? this.#all(`SELECT * FROM automation_runs WHERE project_id = ? AND automation_id = ? AND document_id = ? AND status IN ('queued','running','waiting')`, projectId, automationId, documentId)
      : this.#all(`SELECT * FROM automation_runs WHERE project_id = ? AND automation_id = ? AND status IN ('queued','running','waiting')`, projectId, automationId)).map(toRun)
  }
  /** Finish a non-terminal run (cancel, fail) regardless of its lease; its open tasks are cancelled and its waits dropped. */
  finishRun(id: string, status: RunStatus, error: RunRow['error'] = null): boolean {
    const now = nowIso()
    return this.transaction(() => {
      const ok = this.#run(`UPDATE automation_runs SET status = ?, error = COALESCE(?, error), waiting = NULL, due_at = NULL, finished_at = ?, updated_at = ?, lease_holder = NULL, lease_until = NULL
        WHERE id = ? AND status IN ('queued','running','waiting')`, status, str(error), now, now, id) > 0
      if (ok) this.closeRun(id)
      return ok
    })
  }
  /** A run ended: cancel its open approval tasks and drop its event waits. */
  closeRun(runId: string) {
    this.#run(`UPDATE automation_tasks SET status = 'cancelled', updated_at = ? WHERE run_id = ? AND status = 'open'`, nowIso(), runId)
    this.#run('DELETE FROM automation_waits WHERE run_id = ?', runId)
  }
  /** Wake a waiting run now (a task was decided, an event arrived). */
  wake(runId: string, at: string): boolean {
    return this.#run(`UPDATE automation_runs SET due_at = ?, updated_at = ? WHERE id = ? AND status = 'waiting'`, at, nowIso(), runId) > 0
  }
  /** Retention: delete finished runs older than `before` of one automation (or of automations that no longer exist). */
  pruneRuns(projectId: string, automationId: string, before: string, limit = 500): number {
    const ids = this.#all(`SELECT id FROM automation_runs WHERE project_id = ? AND automation_id = ? AND status IN ('succeeded','failed','cancelled','timed_out') AND COALESCE(finished_at, started_at) < ? LIMIT ?`,
      projectId, automationId, before, limit).map((r) => r.id as string)
    for (const id of ids) this.#deleteRun(id)
    return ids.length
  }
  #deleteRun(id: string) {
    this.#run('DELETE FROM automation_steps WHERE run_id = ?', id)
    this.#run('DELETE FROM automation_tasks WHERE run_id = ?', id)
    this.#run('DELETE FROM automation_waits WHERE run_id = ?', id)
    this.#run('DELETE FROM automation_runs WHERE id = ?', id)
  }
  /** Dry runs: kept for a shorter time; one left running by a process that died is ended. */
  pruneDryRuns(before: string, staleBefore: string, limit = 500): number {
    this.#run(`UPDATE automation_runs SET status = 'failed', error = ?, finished_at = ?, updated_at = ?, lease_holder = NULL, lease_until = NULL
      WHERE dry_run = 1 AND status IN ('queued','running','waiting') AND started_at < ? AND ${notInTrash()}`, JSON.stringify({ code: 'abandoned', message: 'The dry run did not finish (the server restarted)' }), nowIso(), nowIso(), staleBefore)
    const ids = this.#all(`SELECT id FROM automation_runs WHERE dry_run = 1 AND status IN ('succeeded','failed','cancelled','timed_out') AND COALESCE(finished_at, started_at) < ? AND ${notInTrash()} LIMIT ?`, before, limit).map((r) => r.id as string)
    for (const id of ids) this.#deleteRun(id)
    return ids.length
  }
  runAutomationIds(): { projectId: string; automationId: string }[] {
    return this.#all(`SELECT DISTINCT project_id, automation_id FROM automation_runs WHERE ${notInTrash()}`).map((r) => ({ projectId: r.project_id, automationId: r.automation_id }))
  }

  // ---------------------------------------------------------------- steps
  steps(runId: string): StepRow[] {
    return this.#all('SELECT * FROM automation_steps WHERE run_id = ? ORDER BY seq', runId).map(toStep)
  }
  step(runId: string, stepId: string, iteration: string): StepRow | undefined {
    const r = this.#get('SELECT * FROM automation_steps WHERE run_id = ? AND step_id = ? AND iteration = ?', runId, stepId, iteration)
    return r && toStep(r)
  }
  putStep(s: StepRow) {
    const detail = s.detail && Object.keys(s.detail).length ? JSON.stringify(s.detail) : null
    this.#run(`INSERT INTO automation_steps (run_id, step_id, iteration, seq, type, status, attempt, input, output, error, dry_run, started_at, finished_at, duration_ms, detail)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (run_id, step_id, iteration) DO UPDATE SET seq = excluded.seq, type = excluded.type, status = excluded.status, attempt = excluded.attempt,
      input = excluded.input, output = excluded.output, error = excluded.error, dry_run = excluded.dry_run, started_at = excluded.started_at, finished_at = excluded.finished_at, duration_ms = excluded.duration_ms,
      detail = excluded.detail`,
    s.runId, s.stepId, s.iteration, s.seq, s.type, s.status, s.attempt, str(s.input), str(s.output), str(s.error), s.dryRun, s.startedAt, s.finishedAt, s.durationMs, detail)
  }
  copySteps(fromRun: string, toRun: string, stepIds: Set<string>) {
    for (const s of this.steps(fromRun)) if (stepIds.has(s.stepId)) this.putStep({ ...s, runId: toRun })
  }

  // ---------------------------------------------------------------- approval tasks (0.10)
  /** Insert a task; false when it exists (a resumed attempt). */
  insertTask(t: Omit<TaskRow, 'status' | 'decidedBy' | 'decidedAt' | 'comment' | 'input' | 'createdAt' | 'updatedAt'> & { createdAt: string }): boolean {
    return this.#run(`INSERT INTO automation_tasks (id, project_id, automation_id, run_id, step_id, iteration, title, description, assignees, allow_agents, form, document_id, status, due_at, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?) ON CONFLICT DO NOTHING`, t.id, t.projectId, t.automationId, t.runId, t.stepId, t.iteration, t.title, t.description ?? null,
    JSON.stringify(t.assignees), t.allowAgents ? 1 : 0, str(t.form), t.documentId ?? null, t.dueAt ?? null, t.createdAt, t.createdAt) > 0
  }
  task(id: string): TaskRow | undefined {
    const r = this.#get('SELECT * FROM automation_tasks WHERE id = ?', id)
    return r && toTask(r)
  }
  /** Tasks of a project, newest first (keyset page before `before`). */
  tasks(f: { projectId: string; status?: string[]; runId?: string; documentId?: string; limit: number; before?: { createdAt: string; id: string } }): TaskRow[] {
    const where = ['project_id = ?']
    const p: unknown[] = [f.projectId]
    if (f.status?.length) { where.push(`status IN (${f.status.map(() => '?').join(',')})`); p.push(...f.status) }
    if (f.runId) { where.push('run_id = ?'); p.push(f.runId) }
    if (f.documentId) { where.push('document_id = ?'); p.push(f.documentId) } // TES-301
    if (f.before) { where.push('(created_at < ? OR (created_at = ? AND id < ?))'); p.push(f.before.createdAt, f.before.createdAt, f.before.id) }
    p.push(f.limit)
    return this.#all(`SELECT * FROM automation_tasks WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`, ...p).map(toTask)
  }
  /** Record a decision (or expiry) of an open task; false when it is no longer open. */
  closeTask(id: string, patch: { status: TaskRow['status']; decidedBy?: string | null; decidedAt?: string | null; comment?: string | null; input?: unknown }): boolean {
    return this.#run(`UPDATE automation_tasks SET status = ?, decided_by = ?, decided_at = ?, comment = ?, input = ?, updated_at = ? WHERE id = ? AND status = 'open'`,
      patch.status, patch.decidedBy ?? null, patch.decidedAt ?? null, patch.comment ?? null, str(patch.input), nowIso(), id) > 0
  }

  // ---------------------------------------------------------------- event waits (0.10)
  insertWait(w: Omit<WaitRow, 'event' | 'matchedAt'>): boolean {
    return this.#run(`INSERT INTO automation_waits (id, project_id, automation_id, run_id, step_id, dataset, event_type, spec, scope, until, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      w.id, w.projectId, w.automationId, w.runId, w.stepId, w.dataset, w.eventType, JSON.stringify(w.spec), str(w.scope), w.until, w.createdAt) > 0
  }
  wait(id: string): WaitRow | undefined {
    const r = this.#get('SELECT * FROM automation_waits WHERE id = ?', id)
    return r && toWait(r)
  }
  /**
   * The waits of a project without their scope, for matching events in every commit. TES-292: read through the read
   * cache (inserts and deletes drop it), so a commit makes no query while nothing waits. Frozen rows; `event` and
   * `matchedAt` may be stale (read the row with wait() before trusting them).
   */
  waitsOf(projectId: string): Omit<WaitRow, 'scope'>[] {
    return readCache(this.db).get(`automations:waits:${projectId}`, () => this.#all('SELECT id, project_id, automation_id, run_id, step_id, dataset, event_type, spec, until, created_at FROM automation_waits WHERE project_id = ?', projectId).map(toWait))
  }
  /** Store the first matching event of a wait; false when one is already stored. */
  matchWait(id: string, event: unknown): boolean {
    return this.#run('UPDATE automation_waits SET event = ?, matched_at = ? WHERE id = ? AND event IS NULL', JSON.stringify(event ?? null), nowIso(), id) > 0
  }
  /** TES-774: count an event of the wait's type whose filter was false (still waiting only). */
  missWait(id: string, misses: WaitMisses): boolean {
    return this.#run('UPDATE automation_waits SET misses = ? WHERE id = ? AND event IS NULL', JSON.stringify(misses), id) > 0
  }
  deleteWait(id: string) { this.#run('DELETE FROM automation_waits WHERE id = ?', id) }

  // ---------------------------------------------------------------- secrets
  secrets(projectId: string): { name: string; hint: string | null; hosts: string[]; createdBy: string; createdAt: string; updatedAt: string }[] {
    return this.#all('SELECT name, hint, hosts, created_by, created_at, updated_at FROM automation_secrets WHERE project_id = ? ORDER BY name', projectId)
      .map((r) => ({ name: r.name, hint: r.hint ?? null, hosts: json<string[]>(r.hosts) ?? [], createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at }))
  }
  /** TES-450: the hosts a secret may be sent to (none set: []); undefined when the secret does not exist. */
  secretHosts(projectId: string, name: string): string[] | undefined {
    const r = this.#get('SELECT hosts FROM automation_secrets WHERE project_id = ? AND name = ?', projectId, name)
    return r ? json<string[]>(r.hosts) ?? [] : undefined
  }
  setSecretHosts(projectId: string, name: string, hosts: string[]): boolean {
    return this.#run('UPDATE automation_secrets SET hosts = ?, updated_at = ? WHERE project_id = ? AND name = ?', JSON.stringify(hosts), nowIso(), projectId, name) > 0
  }
  secretValue(projectId: string, name: string): string | undefined {
    return this.#get('SELECT value FROM automation_secrets WHERE project_id = ? AND name = ?', projectId, name)?.value as string | undefined
  }
  putSecret(projectId: string, name: string, value: string, hint: string | null, by: string): 'created' | 'updated' {
    const now = nowIso()
    const existed = !!this.#get('SELECT 1 AS one FROM automation_secrets WHERE project_id = ? AND name = ?', projectId, name)
    this.#run(`INSERT INTO automation_secrets (project_id, name, value, hint, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (project_id, name) DO UPDATE SET value = excluded.value, hint = excluded.hint, updated_at = excluded.updated_at`, projectId, name, value, hint, by, now, now)
    return existed ? 'updated' : 'created'
  }
  deleteSecret(projectId: string, name: string): boolean {
    return this.#run('DELETE FROM automation_secrets WHERE project_id = ? AND name = ?', projectId, name) > 0
  }

  // ---------------------------------------------------------------- per-document trigger state
  matchState(projectId: string, automationId: string, datasetId: string, documentId: string): { matched: boolean; fireAt: string | null; firedAt: string | null } | undefined {
    const r = this.#get('SELECT matched, fire_at, fired_at FROM automation_match_state WHERE project_id = ? AND automation_id = ? AND dataset_id = ? AND document_id = ?', projectId, automationId, datasetId, documentId)
    return r && { matched: !!r.matched, fireAt: r.fire_at ?? null, firedAt: r.fired_at ?? null }
  }
  putMatchState(projectId: string, automationId: string, datasetId: string, documentId: string, s: { matched: boolean; fireAt: string | null; firedAt: string | null }) {
    this.#run(`INSERT INTO automation_match_state (project_id, automation_id, dataset_id, document_id, matched, fire_at, fired_at, updated_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (project_id, automation_id, dataset_id, document_id) DO UPDATE SET matched = excluded.matched, fire_at = excluded.fire_at, fired_at = excluded.fired_at, updated_at = excluded.updated_at`,
    projectId, automationId, datasetId, documentId, s.matched ? 1 : 0, s.fireAt, s.firedAt, nowIso())
  }
  deleteMatchState(projectId: string, automationId: string, datasetId: string, documentId: string) {
    this.#run('DELETE FROM automation_match_state WHERE project_id = ? AND automation_id = ? AND dataset_id = ? AND document_id = ?', projectId, automationId, datasetId, documentId)
  }
  clearMatchState(projectId: string, automationId: string) {
    this.#run('DELETE FROM automation_match_state WHERE project_id = ? AND automation_id = ?', projectId, automationId)
  }
  /** date.relative timers that are due (enabled automations of projects that are not archived). */
  dueTimers(now: string, limit = 200): { projectId: string; automationId: string; datasetId: string; documentId: string; fireAt: string }[] {
    return this.#all(`SELECT m.project_id, m.automation_id, m.dataset_id, m.document_id, m.fire_at FROM automation_match_state m
      JOIN automations a ON a.project_id = m.project_id AND a.id = m.automation_id JOIN projects p ON p.id = m.project_id
      WHERE m.fire_at IS NOT NULL AND m.fired_at IS NULL AND m.fire_at <= ? AND a.enabled = 1 AND p.archived_at IS NULL AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = p.organization_id AND so.suspended_at IS NOT NULL) ORDER BY m.fire_at LIMIT ?`, now, limit)
      .map((r) => ({ projectId: r.project_id, automationId: r.automation_id, datasetId: r.dataset_id, documentId: r.document_id, fireAt: r.fire_at }))
  }
  markFired(projectId: string, automationId: string, datasetId: string, documentId: string, fireAt: string): boolean {
    return this.#run('UPDATE automation_match_state SET fired_at = ?, updated_at = ? WHERE project_id = ? AND automation_id = ? AND dataset_id = ? AND document_id = ? AND fire_at = ? AND fired_at IS NULL',
      nowIso(), nowIso(), projectId, automationId, datasetId, documentId, fireAt) > 0
  }
  nextTimerAt(): string | null {
    return (this.#get(`SELECT MIN(m.fire_at) AS t FROM automation_match_state m JOIN automations a ON a.project_id = m.project_id AND a.id = m.automation_id
      WHERE m.fire_at IS NOT NULL AND m.fired_at IS NULL AND a.enabled = 1 AND ${notInTrash('m.project_id')}`)?.t as string | null) ?? null
  }

  // ---------------------------------------------------------------- leases (scheduler_leases, shared with the release scheduler)
  acquireLease(name: string, holder: string, ttlMs: number, now: number): boolean { return takeLease(this.db, name, holder, ttlMs, now) }
  releaseLease(name: string, holder: string) { giveUpLease(this.db, name, holder) }
}

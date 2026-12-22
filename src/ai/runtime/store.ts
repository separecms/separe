// TES-551 (M1): the run tables (ai_runs, ai_run_steps in 000_baseline.sql). A run is one agent working on one task:
// in M1 an assistant turn (trigger studio). Each model call and each tool call is a step, saved before the next one
// starts; a step's idempotency key ("<run>:<seq>") lets a resumed step find what it already did. A run holds a lease
// while it works; a run whose lease ran out while running belongs to a process that died and is marked failed.
import type { CallCheck } from '../../agent/call-check.ts'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { newId, nowIso } from '../../lib/ids.ts'
import { stmt } from '../../store/sqlite/db.ts'
import type { Autonomy } from '../autonomy.ts'
import type { TaintLevel, TaintSource } from './taint.ts'
import { parseJsonColumn, str as s, num as n } from '../../lib/json.ts'
import { LIKE_ESCAPE, likeEscape } from '../../store/like.ts' // TES-772: runs on a document
import { notInTrash } from '../../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export const RUN_TRIGGERS = ['studio', 'mcp', 'api', 'automation', 'schedule', 'chat'] as const // TES-833: chat (a turn asked from a team chat)
/** TES-779: the sorts of the runs list: newest first, or by what a run cost. */
export const RUN_SORTS = ['time', 'cost'] as const
export type RunTrigger = (typeof RUN_TRIGGERS)[number]
export const RUN_STATUSES = ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled', 'timed_out'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]
export type StepKind = 'model' | 'tool' | 'approval' | 'proposal' | 'compaction' | 'note'
export type StepStatus = 'running' | 'ok' | 'error' | 'skipped' | 'held'

export interface Run {
  /** TES-781: '' for a run of the instance-scope assistant (project_id NULL: no project). */
  id: string; projectId: string; dataset: string | null; agentId: string | null; agentVersion: number | null; threadId: string | null; parentRunId: string | null
  trigger: RunTrigger; automationRunId: string | null; starter: string; userId: string | null; identity: 'delegated' | 'own'
  task: string; input: unknown; autonomy: Autonomy; dryRun: boolean; status: RunStatus
  /** What a waiting run waits for: an approval, a delegated run, or (TES-844) `paused` by a person (`by`, `at`); a running run with `paused` parks at its next step. */
  waiting: { kind: string; id: string; by?: string; at?: string } | null
  /** It read text from outside (a form submission, a web page, an email, …): publishing and sending data out wait for a person. */
  tainted: boolean
  /** TES-935: the strictest content it read: `outside`, `team` (private content of project members: only sending data out waits), or null. */
  taint: TaintLevel | null
  steps: number; toolCalls: number; tokensIn: number; tokensOut: number; tokensCached: number; costUsd: number; budgetUsd: number | null; prefixVersion: string | null
  leaseHolder: string | null; leaseUntil: string | null; attempts: number; result: unknown; error: { code: string; message: string; hint?: string; details?: unknown } | null
  createdAt: string; startedAt: string | null; finishedAt: string | null; updatedAt: string
  /** TES-551 (M2): background runs. Who started it (checked before every step), the budget it holds while active, its content writes, its working time. */
  starterAs: StarterRef | null; reservedUsd: number; writes: number; activeMs: number; dueAt: string | null
  /** True for a background run (it has a resumable loop state); false for an interactive assistant turn. */
  background: boolean
  /** TES-551 (M6): a delegated run: the run at the top of its tree (null for a top-level run), its depth, the parent's call. */
  rootRunId: string | null; depth: number; delegationKey: string | null
  /** TES-772: the documents it was handed as context (base ids of its dataset; "Delegate to an agent…"), or []. */
  documents: string[]
  /** TES-772: the run this one replays (POST …/runs/:id/replay), or null. */
  replayOf: string | null
  /** TES-932: the run this one goes on with (POST …/runs/:id/continue), or null. */
  continues: string | null
  /** TES-772, TES-773: what started it besides a person or a trigger (a replay, a standing goal's fixes), or null. */
  origin: RunOrigin | null
}
/** TES-772: how a replay works: a dry run (the default), proposals only, or live (as the run it replays). */
export const REPLAY_MODES = ['dry_run', 'proposals', 'live'] as const
export type ReplayMode = (typeof REPLAY_MODES)[number]
/** TES-772, TES-773: what started a run besides a person or a trigger. */
export type RunOrigin =
  | { kind: 'replay'; runId: string; mode: ReplayMode; model?: { provider: string; model: string } | null; instructions?: string | null; dropped?: string[] }
  | { kind: 'goal'; goalId: string; reportId: string; mode: 'propose' | 'act' }
  /** TES-932: goes on with a run that stopped at a limit (./continue.ts); `from` is what started that one, whose rules still hold. */
  | { kind: 'continue'; runId: string; from?: StartOrigin | null }
type StartOrigin = Exclude<RunOrigin, { kind: 'continue' }>
/** What started the work of a run: for a continued run, what started the run it goes on with. */
export const startOrigin = (o: RunOrigin | null): StartOrigin | null => (o?.kind === 'continue' ? o.from ?? null : o)
/** TES-772: a document one step (tool call) of a run wrote, with its state before that step. */
export interface StepWrite {
  runId: string; seq: number; dataset: string; documentId: string; type: string | null; before: Record<string, unknown> | null; rev: string | null; tx: string; createdAt: string; revertedAt: string | null
}
/** TES-551 (M2): who started a background run (a person, a project token or a personal agent credential). */
export interface StarterRef { kind: 'user' | 'token' | 'personal'; id: string }
/** TES-551 (M2): a document a background run wrote, with its state before the run's first write to it. */
export interface RunWrite {
  runId: string; dataset: string; documentId: string; type: string | null; before: Record<string, unknown> | null
  lastRev: string | null; firstTx: string; lastTx: string; writes: number; createdAt: string; updatedAt: string
}
export interface RunStep {
  runId: string; seq: number; kind: StepKind; name: string; status: StepStatus; idempotencyKey: string; callId: string | null
  argsSummary: string | null; resultRef: string | null; resultChars: number | null; error: string | null; startedAt: string; finishedAt: string | null
  /** TES-772 (the run timeline): the one-line result, what it worked on, whether it only read, the run a delegation started. */
  summary: string | null; target: string | null; read: boolean; childRunId: string | null
  /** TES-935: a `tainted` note: how strict it made the run. */
  taint?: TaintLevel
}
/** TES-772: what a step's end may add for the run timeline (saved as JSON in ai_run_steps.detail). TES-933: `check` is the dry run of a held call (heldCheck); it is not part of RunStep, because its messages are for readers of the documents only. */
export interface StepDetail { summary?: string | null; target?: string | null; read?: boolean; childRunId?: string | null; check?: CallCheck | null; /** TES-935: what tainted the run (a `tainted` note), for taintSource; not part of RunStep: it names a document. */ taint?: TaintSource | null }

/** TES-844: a paused run's `waiting` (`{"kind":"paused",…}`, JSON.stringify keeps that order). */
const PAUSED = `COALESCE(waiting, '') LIKE '{"kind":"paused"%'`
/** TES-844: is the run paused (or asked to pause while it works)? */
export const isPaused = (r: Pick<Run, 'waiting'>) => r.waiting?.kind === 'paused'

/** This process: the holder of the leases it takes. */
export const PROCESS_ID = `proc_${randomUUID().slice(0, 8)}`
/** How long a lease lasts without a new step (a turn's model call may take a while). */
export const LEASE_MS = 10 * 60_000

type Row = Record<string, unknown>
/** The run a run is linked to: the one it replays or (TES-932) goes on with. The column replay_of holds it, for the lookups. */
const linkOf = (origin: RunOrigin | null): Pick<Run, 'replayOf' | 'continues' | 'origin'> =>
  ({ replayOf: origin?.kind === 'replay' ? origin.runId : null, continues: origin?.kind === 'continue' ? origin.runId : null, origin })
/** ai_runs.tainted and ai_threads.tainted: 0 nothing, 1 text from outside, 2 private content of project members (TES-935). */
const levelOf = (v: unknown): TaintLevel | null => (n(v) === 1 ? 'outside' : n(v) === 2 ? 'team' : null)
const RAISE = 'tainted = CASE WHEN tainted = 1 THEN 1 ELSE ? END' // never lowered
const toRun = (r: Row): Run => ({
  id: String(r.id), projectId: s(r.project_id) ?? '', dataset: s(r.dataset), agentId: s(r.agent_id), agentVersion: r.agent_version === null || r.agent_version === undefined ? null : n(r.agent_version),
  threadId: s(r.thread_id), parentRunId: s(r.parent_run_id), trigger: r.trigger as RunTrigger, automationRunId: s(r.automation_run_id), starter: String(r.starter), userId: s(r.user_id),
  identity: r.identity === 'own' ? 'own' : 'delegated', task: String(r.task ?? ''), input: parseJsonColumn(r.input, null), autonomy: r.autonomy as Autonomy, dryRun: n(r.dry_run) === 1,
  status: r.status as RunStatus, waiting: parseJsonColumn(r.waiting, null), tainted: n(r.tainted) === 1, taint: levelOf(r.tainted), steps: n(r.steps), toolCalls: n(r.tool_calls), tokensIn: n(r.tokens_in), tokensOut: n(r.tokens_out),
  tokensCached: n(r.tokens_cached), costUsd: Math.round(n(r.cost_usd) * 1e6) / 1e6, budgetUsd: r.budget_usd === null || r.budget_usd === undefined ? null : Number(r.budget_usd), prefixVersion: s(r.prefix_version),
  leaseHolder: s(r.lease_holder), leaseUntil: s(r.lease_until), attempts: n(r.attempts), result: parseJsonColumn(r.result, null), error: parseJsonColumn(r.error, null),
  createdAt: String(r.created_at), startedAt: s(r.started_at), finishedAt: s(r.finished_at), updatedAt: String(r.updated_at),
  starterAs: parseJsonColumn(r.starter_as, null), reservedUsd: Math.round(n(r.reserved_usd) * 1e6) / 1e6, writes: n(r.writes), activeMs: n(r.active_ms), dueAt: s(r.due_at),
  background: r.state !== null && r.state !== undefined,
  rootRunId: s(r.root_run_id), depth: n(r.depth), delegationKey: s(r.delegation_key),
  documents: parseJsonColumn<string[]>(r.documents, []) ?? [],
  ...linkOf(parseJsonColumn<RunOrigin | null>(r.origin, null)),
})
const toStep = (r: Row): RunStep => {
  const d = parseJsonColumn<StepDetail>(r.detail, {}) ?? {}
  return {
    runId: String(r.run_id), seq: n(r.seq), kind: r.kind as StepKind, name: String(r.name ?? ''), status: r.status as StepStatus, idempotencyKey: String(r.idempotency_key),
    callId: s(r.call_id), argsSummary: s(r.args_summary), resultRef: s(r.result_ref), resultChars: r.result_chars === null || r.result_chars === undefined ? null : n(r.result_chars),
    error: s(r.error), startedAt: String(r.started_at), finishedAt: s(r.finished_at),
    summary: s(d.summary), target: s(d.target), read: d.read === true, childRunId: s(d.childRunId),
    ...(r.name === 'tainted' ? { taint: d.taint?.level ?? 'outside' } : {}),
  }
}
/** The detail column of a step: only what is set, each text capped; null when there is nothing. */
const detailJson = (d: StepDetail | undefined): string | null => {
  if (!d) return null
  const o: StepDetail = {}
  if (d.summary) o.summary = String(d.summary).slice(0, 300)
  if (d.target) o.target = String(d.target).slice(0, 120)
  if (d.read) o.read = true
  if (d.childRunId) o.childRunId = String(d.childRunId)
  if (d.check) o.check = d.check
  if (d.taint) o.taint = d.taint
  return Object.keys(o).length ? JSON.stringify(o) : null
}
const leaseUntil = () => new Date(Date.now() + LEASE_MS).toISOString()

export interface NewRun {
  /** TES-781: null for a turn of the instance-scope assistant. */
  projectId: string | null; dataset?: string | null; agentId?: string | null; agentVersion?: number | null; threadId?: string | null; parentRunId?: string | null
  trigger: RunTrigger; automationRunId?: string | null; starter: string; userId?: string | null; task?: string; input?: unknown; autonomy: Autonomy; dryRun?: boolean
  prefixVersion?: string | null; budgetUsd?: number | null
  /** TES-551 (M3): the run starts tainted (an assistant turn of a conversation that read untrusted input before). */
  tainted?: boolean
  /** TES-772: the documents it is handed as context (base ids). */
  documents?: string[]
  /** TES-772, TES-773: a replay or a standing goal's fixes. */
  origin?: RunOrigin | null
  /** TES-773: a run that waits until then before it starts (an agent's quiet hours). */
  dueAt?: string | null
}
/** TES-551 (M3, design §9.3): a tool result over its tool's limit, stored whole for its run (read_result reads it). */
export interface RunArtifact { id: string; runId: string; projectId: string; seq: number; tool: string; content: string; chars: number; createdAt: string
  /** What made the stored result untrusted (taint.ts taintMark), or null. */
  taint: string | null }
/** Characters of one stored result (a longer one keeps its start). */
export const MAX_ARTIFACT_CHARS = 1_000_000

export class RunStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  /** A new run, already running under this process's lease (interactive runs start at once). */
  create(r: NewRun): Run {
    const id = newId('run')
    const now = nowIso()
    stmt(this.db, `INSERT INTO ai_runs (id, project_id, dataset, agent_id, agent_version, thread_id, parent_run_id, trigger, automation_run_id, starter, user_id, identity, task, input,
      autonomy, dry_run, status, prefix_version, budget_usd, lease_holder, lease_until, attempts, created_at, started_at, updated_at, tainted) VALUES (?,?,?,?,?,?,?,?,?,?,?,'delegated',?,?,?,?,'running',?,?,?,?,1,?,?,?,?)`)
      .run(id, r.projectId, r.dataset ?? null, r.agentId ?? null, r.agentVersion ?? null, r.threadId ?? null, r.parentRunId ?? null, r.trigger, r.automationRunId ?? null, r.starter, r.userId ?? null,
        (r.task ?? '').slice(0, 8000), r.input === undefined ? null : JSON.stringify(r.input), r.autonomy, r.dryRun ? 1 : 0, r.prefixVersion ?? null, r.budgetUsd ?? null, PROCESS_ID, leaseUntil(), now, now, now, r.tainted ? 1 : 0)
    return this.get(id)!
  }
  get(id: string): Run | null {
    const r = stmt(this.db, 'SELECT * FROM ai_runs WHERE id = ?').get(id) as Row | undefined
    return r ? toRun(r) : null
  }
  /** Runs of a project, newest first (or by cost: `sort`). */
  list(projectId: string, f: { threadId?: string; status?: string; agentId?: string; trigger?: string; background?: boolean; starter?: string; limit?: number; parentRunId?: string; rootRunId?: string
    /** TES-772: runs handed this document (a base id) */ document?: string; /** queued, running or waiting */ active?: boolean; dataset?: string
    /** TES-779: text in the run's id, task or error */ q?: string; /** TES-779: newest first (`time`) or by cost */ sort?: 'time' | 'cost'; order?: 'asc' | 'desc'
    /** TES-798: started at or after / at or before (ISO) */ from?: string | null; to?: string | null
    /** TES-772: the replays of a run */ replayOf?: string } = {}): Run[] {
    const where = ['project_id = ?'], params: unknown[] = [projectId]
    if (f.dataset) { where.push('dataset = ?'); params.push(f.dataset) }
    if (f.threadId) { where.push('thread_id = ?'); params.push(f.threadId) }
    if (f.status) { where.push('status = ?'); params.push(f.status) }
    if (f.agentId) { where.push('agent_id = ?'); params.push(f.agentId) }
    if (f.trigger) { where.push('trigger = ?'); params.push(f.trigger) }
    if (f.starter) { where.push('starter = ?'); params.push(f.starter) }
    if (f.parentRunId) { where.push('parent_run_id = ?'); params.push(f.parentRunId) }
    if (f.replayOf) { where.push('replay_of = ?'); params.push(f.replayOf) }
    if (f.rootRunId) { where.push('(root_run_id = ? OR id = ?)'); params.push(f.rootRunId, f.rootRunId) }
    if (f.background !== undefined) where.push(f.background ? 'state IS NOT NULL' : 'state IS NULL')
    if (f.active) where.push("status IN ('queued','running','waiting')")
    if (f.from) { where.push('created_at >= ?'); params.push(f.from) }
    if (f.to) { where.push('created_at <= ?'); params.push(f.to) }
    // The JSON list holds quoted ids: a LIKE on the quoted id finds it (ids never contain quotes).
    if (f.document) { where.push(`documents LIKE ? ${LIKE_ESCAPE}`); params.push(`%${likeEscape(JSON.stringify(f.document))}%`) }
    const q = f.q?.trim()
    if (q) { const like = `%${likeEscape(q.slice(0, 200))}%`; where.push(`(id LIKE ? ${LIKE_ESCAPE} OR task LIKE ? ${LIKE_ESCAPE} OR error LIKE ? ${LIKE_ESCAPE})`); params.push(like, like, like) }
    const dir = f.order === 'asc' ? 'ASC' : 'DESC'
    const order = f.sort === 'cost' ? `cost_usd ${dir}, created_at DESC, id DESC` : `created_at ${dir}, id ${dir}`
    const rows = (this.db.prepare(`SELECT * FROM ai_runs WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`).all(...(params as never[]), Math.min(f.limit ?? 50, 500)) as Row[]).map(toRun)
    return rows.filter((r) => (!f.document || r.documents.includes(f.document)) // exact (Postgres matches LIKE without case)
      && (!f.replayOf || r.replayOf === f.replayOf)) // the column links continued runs too
  }
  /** TES-932: the newest run that goes on with this one, or null. */
  continuation(runId: string): Run | null {
    return (stmt(this.db, 'SELECT * FROM ai_runs WHERE replay_of = ? ORDER BY created_at DESC, id DESC').all(runId) as Row[]).map(toRun).find((r) => r.continues === runId) ?? null
  }

  /** Start a step (kind, name): saved at once, before the work it records; renews the lease. */
  startStep(runId: string, kind: StepKind, name: string, argsSummary?: string | null): RunStep {
    const seq = n((stmt(this.db, 'SELECT MAX(seq) AS s FROM ai_run_steps WHERE run_id = ?').get(runId) as Row | undefined)?.s) + 1
    const now = nowIso()
    stmt(this.db, `INSERT INTO ai_run_steps (run_id, seq, kind, name, status, idempotency_key, args_summary, started_at) VALUES (?,?,?,?,'running',?,?,?)`)
      .run(runId, seq, kind, name.slice(0, 200), `${runId}:${seq}`, argsSummary ? argsSummary.slice(0, 500) : null, now)
    stmt(this.db, 'UPDATE ai_runs SET steps = steps + 1, tool_calls = tool_calls + ?, lease_until = ?, updated_at = ? WHERE id = ?').run(kind === 'tool' ? 1 : 0, leaseUntil(), now, runId)
    return this.step(runId, seq)!
  }
  /** Finish a step: its outcome, the AI log call it made, the size of its result, and (TES-772) what the timeline shows of it. */
  finishStep(runId: string, seq: number, o: { status: StepStatus; callId?: string | null; resultChars?: number | null; resultRef?: string | null; error?: string | null; name?: string; detail?: StepDetail }) {
    stmt(this.db, `UPDATE ai_run_steps SET status = ?, call_id = COALESCE(?, call_id), result_chars = ?, result_ref = ?, error = ?, name = COALESCE(?, name), detail = COALESCE(?, detail), finished_at = ? WHERE run_id = ? AND seq = ?`)
      .run(o.status, o.callId ?? null, o.resultChars ?? null, o.resultRef ?? null, o.error ? String(o.error).slice(0, 500) : null, o.name ?? null, detailJson(o.detail), nowIso(), runId, seq)
  }
  step(runId: string, seq: number): RunStep | null {
    const r = stmt(this.db, 'SELECT * FROM ai_run_steps WHERE run_id = ? AND seq = ?').get(runId, seq) as Row | undefined
    return r ? toStep(r) : null
  }
  stepByKey(key: string): RunStep | null {
    const r = stmt(this.db, 'SELECT * FROM ai_run_steps WHERE idempotency_key = ?').get(key) as Row | undefined
    return r ? toStep(r) : null
  }
  /** TES-933: the dry run Separe made before this held call asked a person; null when there is none (or the call ran since). */
  heldCheck(runId: string, approvalId: string): CallCheck | null {
    const r = stmt(this.db, "SELECT detail FROM ai_run_steps WHERE run_id = ? AND status = 'held' AND error = ?").get(runId, `approval ${approvalId}`) as Row | undefined
    return parseJsonColumn<StepDetail>(r?.detail, {})?.check ?? null
  }
  steps(runId: string): RunStep[] {
    return (stmt(this.db, 'SELECT * FROM ai_run_steps WHERE run_id = ? ORDER BY seq').all(runId) as Row[]).map(toStep)
  }
  /** TES-551 (M2 leftover): the steps from `seq` on (the run events stream reads only what may have changed). */
  stepsFrom(runId: string, seq: number): RunStep[] {
    return (stmt(this.db, 'SELECT * FROM ai_run_steps WHERE run_id = ? AND seq >= ? ORDER BY seq').all(runId, seq) as Row[]).map(toStep)
  }

  /** Add a model call's usage to the run's totals. */
  addUsage(runId: string, u: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; costUsd?: number }) {
    stmt(this.db, 'UPDATE ai_runs SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, tokens_cached = tokens_cached + ?, cost_usd = cost_usd + ?, updated_at = ? WHERE id = ?')
      .run(Math.round(u.inputTokens ?? 0), Math.round(u.outputTokens ?? 0), Math.round(u.cachedInputTokens ?? 0), typeof u.costUsd === 'number' ? u.costUsd : 0, nowIso(), runId)
  }
  /** Mark a run tainted, and its thread (an assistant conversation keeps the taint after its old runs are pruned). */
  markTainted(runId: string, level: TaintLevel = 'outside') {
    const v = level === 'team' ? 2 : 1
    stmt(this.db, `UPDATE ai_runs SET ${RAISE} WHERE id = ?`).run(v, runId)
    stmt(this.db, `UPDATE ai_threads SET ${RAISE} WHERE id = (SELECT thread_id FROM ai_runs WHERE id = ?)`).run(v, runId)
  }
  /** TES-935: the strictest content an earlier turn of this thread read (its text stays in the conversation). */
  threadTaint(threadId: string): TaintLevel | null {
    const seen = new Set((stmt(this.db, 'SELECT tainted FROM ai_threads WHERE id = ? UNION SELECT tainted FROM ai_runs WHERE thread_id = ? AND tainted > 0').all(threadId, threadId) as Row[]).map((r) => levelOf(r.tainted)))
    return seen.has('outside') ? 'outside' : seen.has('team') ? 'team' : null
  }
  /** TES-935: what tainted a run (its last `tainted` note), or the runs of a thread; null when nothing did or it is not known. */
  taintSource(of: { runId: string } | { threadId: string }): TaintSource | null {
    const rows = ('runId' in of ? stmt(this.db, "SELECT detail FROM ai_run_steps WHERE run_id = ? AND kind = 'note' AND name = 'tainted' ORDER BY seq DESC").all(of.runId)
      : stmt(this.db, "SELECT s.detail FROM ai_run_steps s JOIN ai_runs r ON r.id = s.run_id WHERE r.thread_id = ? AND s.kind = 'note' AND s.name = 'tainted' ORDER BY s.started_at DESC").all(of.threadId)) as Row[]
    const all = rows.map((r) => parseJsonColumn<StepDetail>(r.detail, {})?.taint ?? null).filter((t): t is TaintSource => !!t)
    return all.find((t) => t.level !== 'team') ?? all[0] ?? null
  }
  /** TES-551 (M3): did an earlier turn of this thread read untrusted input (its text stays in the conversation)? */
  threadTainted(threadId: string): boolean { return this.threadTaint(threadId) === 'outside' }

  // ---------------------------------------------------------------------------------------------- result artifacts (M3)

  /** Store a tool result of a run whole; returns its ref (read_result reads it in pages). */
  saveArtifact(a: { runId: string; projectId: string; seq: number; tool: string; content: string; taint?: string | null }): RunArtifact {
    const id = newId('res')
    const content = a.content.length > MAX_ARTIFACT_CHARS ? `${a.content.slice(0, MAX_ARTIFACT_CHARS)}\n…(stored result cut at ${MAX_ARTIFACT_CHARS} of ${a.content.length} characters)` : a.content
    stmt(this.db, 'INSERT INTO ai_run_artifacts (id, run_id, project_id, seq, tool, content, chars, taint, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, a.runId, a.projectId, a.seq, a.tool.slice(0, 200), content, content.length, a.taint ?? null, nowIso())
    return this.artifact(id)!
  }
  artifact(id: string): RunArtifact | null {
    const r = stmt(this.db, 'SELECT * FROM ai_run_artifacts WHERE id = ?').get(id) as Row | undefined
    return r ? { id: String(r.id), runId: String(r.run_id), projectId: String(r.project_id), seq: n(r.seq), tool: String(r.tool), content: String(r.content ?? ''), chars: n(r.chars), createdAt: String(r.created_at), taint: s(r.taint) } : null
  }

  /** End a run (succeeded, failed, cancelled, timed_out) and release its lease. */
  finish(runId: string, status: Exclude<RunStatus, 'queued' | 'running' | 'waiting'>, o: { result?: unknown; error?: { code: string; message: string } | null } = {}) {
    const now = nowIso()
    stmt(this.db, 'UPDATE ai_runs SET status = ?, result = ?, error = ?, lease_holder = NULL, lease_until = NULL, finished_at = ?, updated_at = ? WHERE id = ?')
      .run(status, o.result === undefined ? null : JSON.stringify(o.result), o.error ? JSON.stringify(o.error) : null, now, now, runId)
  }

  /**
   * Runs still marked running whose lease ran out: their process stopped mid-run. Marked failed (interrupted) with
   * their open steps; returns how many. Interactive turns are not resumed (the person asks again); background runs
   * resume in M2.
   */
  sweepInterrupted(now = nowIso()): number {
    // TES-551 (M2): background runs (with a loop state) are resumed by the runner instead (src/ai/runtime/runner.ts).
    const ids = (stmt(this.db, `SELECT id FROM ai_runs WHERE status = 'running' AND lease_until < ? AND state IS NULL AND ${notInTrash()}`).all(now) as Row[]).map((r) => String(r.id))
    for (const id of ids) {
      stmt(this.db, "UPDATE ai_run_steps SET status = 'error', error = 'interrupted', finished_at = ? WHERE run_id = ? AND status = 'running'").run(now, id)
      this.finish(id, 'failed', { error: { code: 'interrupted', message: 'The server stopped while this run was working' } })
    }
    return ids.length
  }

  /** Retention: runs of a project (null: of the instance scope, TES-781) created before `before` (with their steps). */
  prune(projectId: string | null, before: string): number {
    const done = "created_at < ? AND status NOT IN ('running', 'waiting', 'queued')"
    const ids = (projectId === null ? stmt(this.db, `SELECT id FROM ai_runs WHERE project_id IS NULL AND ${done}`).all(before)
      : stmt(this.db, `SELECT id FROM ai_runs WHERE project_id = ? AND ${done}`).all(projectId, before) as Row[]).map((r) => String((r as Row).id))
    for (const id of ids) this.#delete(id)
    return ids.length
  }
  /** GDPR: the runs a person started (with their steps). */
  deleteForUser(userId: string) {
    const ids = (stmt(this.db, 'SELECT id FROM ai_runs WHERE user_id = ?').all(userId) as Row[]).map((r) => String(r.id))
    for (const id of ids) this.#delete(id)
  }
  #delete(id: string) {
    for (const t of ['ai_run_steps', 'ai_run_approvals', 'ai_run_writes', 'ai_run_step_writes', 'ai_run_artifacts']) stmt(this.db, `DELETE FROM ${t} WHERE run_id = ?`).run(id)
    stmt(this.db, 'DELETE FROM ai_runs WHERE id = ?').run(id)
  }

  // ---------------------------------------------------------------------------------------------- background runs (M2)

  /**
   * A queued background run (no lease yet): the runner claims it. `state` is the initial loop state. TES-551 (M6): a
   * delegated run names its parent, the root of its tree, its depth and the parent's call (delegation).
   */
  createQueued(r: NewRun & { starterAs: StarterRef | null; reservedUsd: number; state: unknown; delegation?: { rootRunId: string; depth: number; key: string } }): Run {
    const id = newId('run')
    const now = nowIso()
    const d = r.delegation
    stmt(this.db, `INSERT INTO ai_runs (id, project_id, dataset, agent_id, agent_version, thread_id, parent_run_id, trigger, automation_run_id, starter, user_id, identity, task, input,
      autonomy, dry_run, status, prefix_version, budget_usd, attempts, created_at, updated_at, state, starter_as, reserved_usd, root_run_id, depth, delegation_key, documents, replay_of, origin, due_at) VALUES (?,?,?,?,?,NULL,?,?,?,?,?,'own',?,?,?,?,'queued',?,?,0,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, r.projectId, r.dataset ?? null, r.agentId ?? null, r.agentVersion ?? null, r.parentRunId ?? null, r.trigger, r.automationRunId ?? null, r.starter, r.userId ?? null,
        (r.task ?? '').slice(0, 8000), r.input === undefined ? null : JSON.stringify(r.input), r.autonomy, r.dryRun ? 1 : 0, r.prefixVersion ?? null, r.budgetUsd ?? null, now, now,
        JSON.stringify(r.state ?? {}), r.starterAs ? JSON.stringify(r.starterAs) : null, r.reservedUsd, d?.rootRunId ?? null, d?.depth ?? 0, d?.key ?? null, r.documents?.length ? JSON.stringify(r.documents) : null,
        r.origin?.kind === 'replay' || r.origin?.kind === 'continue' ? r.origin.runId : null, r.origin ? JSON.stringify(r.origin) : null, r.dueAt ?? null)
    return this.get(id)!
  }

  // ---------------------------------------------------------------------------------------------- delegation (M6)

  /** The runs a run delegated to, oldest first. */
  children(runId: string): Run[] {
    return (stmt(this.db, 'SELECT * FROM ai_runs WHERE parent_run_id = ? ORDER BY created_at, id').all(runId) as Row[]).map(toRun)
  }
  /** The child a parent's tool call started (a resumed parent finds it again instead of starting a second one). */
  byDelegation(parentRunId: string, key: string): Run | null {
    const r = stmt(this.db, 'SELECT * FROM ai_runs WHERE parent_run_id = ? AND delegation_key = ?').get(parentRunId, key) as Row | undefined
    return r ? toRun(r) : null
  }
  /** Every run delegated below a top-level run (not the root itself), oldest first. */
  delegatedUnder(rootRunId: string): Run[] {
    return (stmt(this.db, 'SELECT * FROM ai_runs WHERE root_run_id = ? ORDER BY created_at, id').all(rootRunId) as Row[]).map(toRun)
  }
  /** A run and every run below it, the run first (depth-first). */
  subtree(runId: string): Run[] {
    const top = this.get(runId)
    if (!top) return []
    const out: Run[] = []
    const walk = (r: Run) => { out.push(r); for (const c of this.children(r.id)) walk(c) }
    walk(top)
    return out
  }
  /**
   * What a run and the runs below it spent (USD), and what they hold: a finished child counts what it spent, an active
   * one what it reserved (or more, when it spent more). The parent's slices come out of this.
   */
  treeSpend(runId: string): { spentUsd: number; heldUsd: number } {
    const r = this.get(runId)
    if (!r) return { spentUsd: 0, heldUsd: 0 }
    let spent = r.costUsd, held = r.costUsd
    for (const c of this.children(runId)) {
      const t = this.treeSpend(c.id)
      spent += t.spentUsd
      held += ['queued', 'running', 'waiting'].includes(c.status) ? Math.max(c.reservedUsd, t.heldUsd) : t.spentUsd
    }
    const round = (x: number) => Math.round(x * 1e6) / 1e6
    return { spentUsd: round(spent), heldUsd: round(held) }
  }
  /** The loop state of a background run. */
  state<T>(id: string): T | null {
    const r = stmt(this.db, 'SELECT state FROM ai_runs WHERE id = ?').get(id) as Row | undefined
    return r ? parseJsonColumn<T | null>(r.state, null) : null
  }
  /**
   * Take the lease of a background run: a queued run that is due, or a running one whose holder's lease ran out (a
   * process that died: the run resumes from its last saved step). One conditional UPDATE, so one process wins.
   */
  claim(id: string, holder: string, now: string, until: string): Run | null {
    // TES-844: a running run keeps a pause asked for while it worked (its next step parks it).
    const r = stmt(this.db, `UPDATE ai_runs SET lease_holder = ?, lease_until = ?, status = 'running', waiting = CASE WHEN status = 'running' THEN waiting ELSE NULL END, due_at = NULL, attempts = attempts + 1, started_at = COALESCE(started_at, ?), updated_at = ?
      WHERE id = ? AND state IS NOT NULL AND ((status = 'queued' AND (due_at IS NULL OR due_at <= ?)) OR (status = 'running' AND (lease_until IS NULL OR lease_until < ?)))`).run(holder, until, now, now, id, now, now)
    return Number(r.changes) === 1 ? this.get(id) : null
  }
  /** Background runs a worker may claim now, oldest first. */
  claimable(now: string, limit: number): string[] {
    return (stmt(this.db, `SELECT id FROM ai_runs WHERE state IS NOT NULL AND ((status = 'queued' AND (due_at IS NULL OR due_at <= ?)) OR (status = 'running' AND (lease_until IS NULL OR lease_until < ?))) AND ${notInTrash()}
      ORDER BY created_at LIMIT ?`).all(now, now, limit) as Row[]).map((r) => String(r.id))
  }
  /** Keep the lease while the holder works (the heartbeat); false when another process took the run. */
  extendLease(id: string, holder: string, until: string): boolean {
    return Number(stmt(this.db, "UPDATE ai_runs SET lease_until = ? WHERE id = ? AND lease_holder = ? AND status = 'running'").run(until, id, holder).changes) === 1
  }
  /** Save the loop state after a step (only while this holder has the lease). */
  saveState(id: string, holder: string, state: unknown, o: { activeMs?: number; writes?: number; until: string }): boolean {
    return Number(stmt(this.db, "UPDATE ai_runs SET state = ?, active_ms = active_ms + ?, writes = writes + ?, lease_until = ?, updated_at = ? WHERE id = ? AND lease_holder = ? AND status = 'running'")
      .run(JSON.stringify(state), Math.max(0, Math.round(o.activeMs ?? 0)), o.writes ?? 0, o.until, nowIso(), id, holder).changes) === 1
  }
  /**
   * The run waits for a person (an approval): no lease; woken by wake() or when due_at passes. TES-844: a pause asked
   * for meanwhile wins (the run waits paused; when it resumes, the step checks its approval again).
   */
  setWaiting(id: string, holder: string, waiting: { kind: string; id: string }, dueAt: string | null): boolean {
    return Number(stmt(this.db, `UPDATE ai_runs SET status = 'waiting', waiting = CASE WHEN ${PAUSED} THEN waiting ELSE ? END, due_at = CASE WHEN ${PAUSED} THEN NULL ELSE ? END,
      lease_holder = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND lease_holder = ? AND status = 'running'`)
      .run(JSON.stringify(waiting), dueAt, nowIso(), id, holder).changes) === 1
  }
  /** A waiting run goes back to the queue (its approval was decided); a paused run stays paused (TES-844). */
  wake(id: string): boolean {
    return Number(stmt(this.db, `UPDATE ai_runs SET status = 'queued', due_at = NULL, updated_at = ? WHERE id = ? AND status = 'waiting' AND NOT (${PAUSED})`).run(nowIso(), id).changes) === 1
  }

  // ---------------------------------------------------------------------------------------------- pause (TES-844)

  /**
   * A person pauses a run. A queued or waiting run waits paused at once (no lease, no due time: only resume, take over,
   * cancel or a kill switch end the pause); a working run keeps `waiting` as the pause, and its next step parks it.
   * False when the run ended or is paused already.
   */
  pause(id: string, by: { key: string; name: string; at: string }): 'paused' | 'pausing' | null {
    const w = JSON.stringify({ kind: 'paused', id: by.key, by: by.name, at: by.at })
    const now = nowIso()
    if (Number(stmt(this.db, `UPDATE ai_runs SET status = 'waiting', waiting = ?, due_at = NULL, lease_holder = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND state IS NOT NULL
      AND (status = 'queued' OR (status = 'waiting' AND NOT (${PAUSED})))`).run(w, now, id).changes) === 1) return 'paused'
    if (Number(stmt(this.db, "UPDATE ai_runs SET waiting = ?, updated_at = ? WHERE id = ? AND state IS NOT NULL AND status = 'running' AND waiting IS NULL").run(w, now, id).changes) === 1) return 'pausing'
    return null
  }
  /** The working run's step parks it (a pause was asked for): it waits paused and lets go of its lease. */
  park(id: string, holder: string): boolean {
    return Number(stmt(this.db, `UPDATE ai_runs SET status = 'waiting', due_at = NULL, lease_holder = NULL, lease_until = NULL, updated_at = ? WHERE id = ? AND lease_holder = ? AND status = 'running' AND ${PAUSED}`)
      .run(nowIso(), id, holder).changes) === 1
  }
  /** Resume a paused run: back to the queue (a step that waited for a person checks again); a pause not yet parked is dropped. */
  resume(id: string): boolean {
    const now = nowIso()
    if (Number(stmt(this.db, `UPDATE ai_runs SET status = 'queued', waiting = NULL, due_at = NULL, updated_at = ? WHERE id = ? AND status = 'waiting' AND ${PAUSED}`).run(now, id).changes) === 1) return true
    return Number(stmt(this.db, `UPDATE ai_runs SET waiting = NULL, updated_at = ? WHERE id = ? AND status = 'running' AND ${PAUSED}`).run(now, id).changes) === 1
  }
  /** Waiting runs whose due_at passed (an approval that expired): back to the queue. */
  wakeDue(now: string): number {
    return Number(stmt(this.db, `UPDATE ai_runs SET status = 'queued', due_at = NULL, updated_at = ? WHERE status = 'waiting' AND state IS NOT NULL AND due_at IS NOT NULL AND due_at <= ? AND ${notInTrash()}`).run(now, now).changes)
  }
  /** End a background run, whoever holds it (cancel, kill switches): false when it already ended. */
  finishAny(id: string, status: Exclude<RunStatus, 'queued' | 'running' | 'waiting'>, o: { result?: unknown; error?: Run['error'] } = {}): boolean {
    const now = nowIso()
    const r = stmt(this.db, "UPDATE ai_runs SET status = ?, result = COALESCE(?, result), error = ?, waiting = NULL, due_at = NULL, lease_holder = NULL, lease_until = NULL, finished_at = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running','waiting')")
      .run(status, o.result === undefined ? null : JSON.stringify(o.result), o.error ? JSON.stringify(o.error) : null, now, now, id)
    const ok = Number(r.changes) === 1
    // A step still open when its run ends: an error for a run that did not succeed (its code, or how it ended), but never
    // an error whose message is "succeeded" on a run that did (the timeline would read "Failed · succeeded").
    if (ok && status === 'succeeded') stmt(this.db, "UPDATE ai_run_steps SET status = 'ok', finished_at = ? WHERE run_id = ? AND status = 'running'").run(now, id)
    else if (ok) stmt(this.db, "UPDATE ai_run_steps SET status = 'error', error = ?, finished_at = ? WHERE run_id = ? AND status = 'running'").run(o.error?.code ?? status, now, id)
    return ok
  }
  /** End a run this holder works on (the runner's own end); false when it lost the run (cancelled, taken over). */
  finishHeld(id: string, holder: string, status: Exclude<RunStatus, 'queued' | 'running' | 'waiting'>, o: { result?: unknown; error?: Run['error'] } = {}): boolean {
    const now = nowIso()
    return Number(stmt(this.db, "UPDATE ai_runs SET status = ?, result = ?, error = ?, waiting = NULL, due_at = NULL, lease_holder = NULL, lease_until = NULL, finished_at = ?, updated_at = ? WHERE id = ? AND lease_holder = ? AND status = 'running'")
      .run(status, o.result === undefined ? null : JSON.stringify(o.result), o.error ? JSON.stringify(o.error) : null, now, now, id, holder).changes) === 1
  }
  /** Active background runs (of one project, or of all): the kill switches stop them. */
  active(projectId?: string): Run[] {
    const rows = projectId
      ? stmt(this.db, "SELECT * FROM ai_runs WHERE project_id = ? AND state IS NOT NULL AND status IN ('queued','running','waiting')").all(projectId)
      : stmt(this.db, "SELECT * FROM ai_runs WHERE state IS NOT NULL AND status IN ('queued','running','waiting')").all()
    return (rows as Row[]).map(toRun)
  }
  /** TES-772: the documents each step of a run wrote (revert per step, the timeline), oldest step first. */
  stepWrites(runId: string, seq?: number): StepWrite[] {
    const rows = (seq === undefined ? stmt(this.db, 'SELECT * FROM ai_run_step_writes WHERE run_id = ? ORDER BY seq, document_id').all(runId)
      : stmt(this.db, 'SELECT * FROM ai_run_step_writes WHERE run_id = ? AND seq = ? ORDER BY document_id').all(runId, seq)) as Row[]
    return rows.map((r) => ({ runId: String(r.run_id), seq: n(r.seq), dataset: String(r.dataset), documentId: String(r.document_id), type: s(r.doc_type),
      before: parseJsonColumn<Record<string, unknown> | null>(r.before, null), rev: s(r.rev), tx: String(r.tx), createdAt: String(r.created_at), revertedAt: s(r.reverted_at) }))
  }
  /** TES-772: a person reverted these documents of a step. */
  markStepReverted(runId: string, seq: number, docs: { dataset: string; documentId: string }[]) {
    const at = nowIso()
    for (const d of docs) stmt(this.db, 'UPDATE ai_run_step_writes SET reverted_at = ? WHERE run_id = ? AND seq = ? AND dataset = ? AND document_id = ?').run(at, runId, seq, d.dataset, d.documentId)
  }
  /** TES-772: after a revert of one step, the latest earlier step that wrote the document now ends at this revision (it can be reverted next). */
  setEarlierStepRev(runId: string, seq: number, dataset: string, documentId: string, rev: string | null) {
    const prev = stmt(this.db, 'SELECT seq FROM ai_run_step_writes WHERE run_id = ? AND seq < ? AND dataset = ? AND document_id = ? AND reverted_at IS NULL ORDER BY seq DESC LIMIT 1').get(runId, seq, dataset, documentId) as Row | undefined
    if (prev) stmt(this.db, 'UPDATE ai_run_step_writes SET rev = ? WHERE run_id = ? AND seq = ? AND dataset = ? AND document_id = ?').run(rev, runId, n(prev.seq), dataset, documentId)
  }
  /** TES-772: after a revert of one step, the run's latest revision of a document is the one the revert left (a revert of the whole run then starts from there). */
  setLastRev(runId: string, dataset: string, documentId: string, rev: string | null) {
    stmt(this.db, 'UPDATE ai_run_writes SET last_rev = ? WHERE run_id = ? AND dataset = ? AND document_id = ?').run(rev, runId, dataset, documentId)
  }
  /** The documents a run wrote (revert, the run page). */
  writes(runId: string): RunWrite[] {
    return (stmt(this.db, 'SELECT * FROM ai_run_writes WHERE run_id = ? ORDER BY created_at, document_id').all(runId) as Row[]).map((r) => ({
      runId: String(r.run_id), dataset: String(r.dataset), documentId: String(r.document_id), type: s(r.doc_type), before: parseJsonColumn<Record<string, unknown> | null>(r.before, null),
      lastRev: s(r.last_rev), firstTx: String(r.first_tx), lastTx: String(r.last_tx), writes: n(r.writes), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    }))
  }
}

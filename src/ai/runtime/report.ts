// TES-772: the short report of an AI run, computed from its records (no model call): what it changed (the documents it
// wrote, the proposals a person applied), what waits for a person (drafts to review, pending proposals and held calls, delegated runs
// still working) and what failed (the run itself, its failed steps and delegated runs). The run page shows it at the
// top, list_ai_runs { id } returns it, and the agent page lists each recent run's one-line `line`.
import type { DatabaseSync } from 'node:sqlite'
import { proposalStore } from '../proposals.ts'
import { runApprovals } from './approvals.ts'
import { AgentStore } from '../../agent/store.ts'
import type { Run, RunStep, RunStore } from './store.ts'
import { stopLine, stopOf, type RunStop } from './turn-end.ts' // TES-932

/**
 * How the run ended for a person: still working, done, done but waiting for review, failed, done without a change, or
 * (TES-932) not done: stopped at a limit (it can be continued) or cancelled.
 */
export type ReportOutcome = 'working' | 'done' | 'review' | 'failed' | 'nothing' | 'stopped' | 'cancelled'
/** Items listed per part (the counts are whole). */
export const REPORT_ITEMS = 20

export interface RunReport {
  outcome: ReportOutcome
  /** One plain line: "Changed 2 documents · 1 proposal waits for review · 1 step failed". */
  line: string
  /** TES-932: the limit a run stopped at before it was done (outcome stopped), else null. */
  stopped: RunStop | null
  /** `title`: the document's title for the viewer (withTitles), null when it is gone or they may not read it. */
  changed: { documents: number; created: number; applied: number; items: { dataset: string; documentId: string; type: string | null; created: boolean; writes: number; title?: string | null }[] }
  /** An approval of a background run is decided in Tasks (`taskId`); one the assistant held in a chat is decided on its
   *  card in that conversation (`conversationId`). */
  waiting: { /** TES-931: drafts it wrote whose review is open in the Inbox */ drafts: number; proposals: number; approvals: number; runs: number; items: { kind: 'draft' | 'proposal' | 'approval' | 'run'; id: string; label: string; documentId?: string; dataset?: string; title?: string | null; taskId?: string; conversationId?: string }[] }
  failed: { run: { code: string; message: string } | null; steps: number; runs: number; items: { kind: 'step' | 'run'; id: string; label: string; error: string | null }[] }
}

const TERMINAL_FAIL = ['failed', 'timed_out'] as const
const ACTIVE = ['queued', 'running', 'waiting']
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The documents a run wrote, one item per document: its draft and its published version (a publish writes both) are one
 * document, listed under the base id. Created when no version of it existed before the run.
 */
function documentWrites(rows: { dataset: string; documentId: string; type: string | null; before: unknown; writes: number }[]) {
  const by = new Map<string, { dataset: string; documentId: string; type: string | null; created: boolean; writes: number }>()
  for (const w of rows) {
    const id = w.documentId.startsWith('drafts.') ? w.documentId.slice(7) : w.documentId
    const key = `${w.dataset}\u0000${id}`
    const cur = by.get(key)
    if (cur) { cur.created &&= w.before === null; cur.writes += w.writes; cur.type ??= w.type }
    else by.set(key, { dataset: w.dataset, documentId: id, type: w.type, created: w.before === null, writes: w.writes })
  }
  return [...by.values()]
}

/** The report of a run from its records. `steps`: the run's steps when the caller has them already. */
export function runReport(db: DatabaseSync, runs: RunStore, run: Run, steps: RunStep[] = runs.steps(run.id)): RunReport {
  const active = ACTIVE.includes(run.status)
  // What it changed: the documents it wrote (background runs record each with its state before), proposals applied.
  const writes = documentWrites(run.background && !run.dryRun ? runs.writes(run.id) : [])
  const proposals = proposalStore(db).forRun(run.id)
  const now = new Date().toISOString()
  const status = (p: (typeof proposals)[number]) => proposalStore(db).statusOf(p, now)
  const applied = proposals.filter((p) => status(p) === 'applied').length
  // What waits: pending proposals, calls held for a person (a background run's in Tasks, an assistant turn's on its card
  // in the chat: TES-839), delegated runs still working.
  const pendingProposals = proposals.filter((p) => status(p) === 'pending')
  const approvals = run.projectId ? runApprovals(db).list(run.projectId, { runId: run.id }).filter((a) => a.status === 'pending' && a.expiresAt > now) : []
  // TES-931: the drafts it wrote that still wait for a decision: the same open reviews the Inbox lists.
  const drafts = run.projectId ? new AgentStore(db).openReviews(run.projectId, writes) : []
  const chat = !run.background && run.threadId ? run.threadId : null
  const children = run.background ? runs.children(run.id) : []
  const activeChildren = children.filter((c) => ACTIVE.includes(c.status))
  // What failed: the run, its failed steps (a tool error the model may have recovered from counts too), its failed delegated runs.
  const failedSteps = steps.filter((s) => s.status === 'error')
  const failedChildren = children.filter((c) => (TERMINAL_FAIL as readonly string[]).includes(c.status))
  const runFailed = (TERMINAL_FAIL as readonly string[]).includes(run.status)
  // It stopped at a limit: the work is not done, whatever its answer says. An older run of a step limit has only the note.
  const stopped: RunStop | null = stopOf(run) ?? (run.status === 'succeeded' && steps.some((s) => s.kind === 'note' && s.name === 'step_limit') ? { limit: 'steps', max: null, setting: 'limits.maxSteps', left: null } : null)

  const parts: string[] = []
  // TES-844: a paused run (or one asked to pause while it works) and a run a person took over say so.
  const paused = run.waiting?.kind === 'paused'
  if (active) parts.push(paused ? (run.status === 'running' ? 'Pausing after this step' : `Paused${run.waiting?.by ? ` by ${run.waiting.by}` : ''}`) : run.status === 'queued' ? 'Queued' : run.status === 'waiting' ? 'Waiting' : `Working: ${plural(run.steps, 'step')} so far`)
  if (stopped) parts.push(stopLine(stopped))
  else if (runFailed) parts.push(run.status === 'timed_out' ? 'Timed out' : `Failed${run.error ? `: ${run.error.message}` : ''}`)
  if (run.status === 'cancelled') parts.push(run.error?.code === 'ai_run_taken_over' ? run.error.message : 'Cancelled')
  if (run.dryRun && !active) parts.push('Dry run: nothing saved')
  if (writes.length) {
    const created = writes.filter((w) => w.created).length
    parts.push(created === writes.length ? `Created ${plural(created, 'document')}` : created ? `Changed ${plural(writes.length, 'document')} (${created} new)` : `Changed ${plural(writes.length, 'document')}`)
  }
  if (applied) parts.push(`${plural(applied, 'proposal')} applied`)
  if (drafts.length) parts.push(`${plural(drafts.length, 'draft')} ${drafts.length === 1 ? 'waits' : 'wait'} for review`)
  if (pendingProposals.length) parts.push(`${plural(pendingProposals.length, 'proposal')} ${pendingProposals.length === 1 ? 'waits' : 'wait'} for review`)
  if (approvals.length) parts.push(`${plural(approvals.length, 'call')} ${approvals.length === 1 ? 'waits' : 'wait'} for approval`)
  if (activeChildren.length && !active) parts.push(`${plural(activeChildren.length, 'delegated run')} still working`)
  if (failedSteps.length) parts.push(`${plural(failedSteps.length, 'step')} failed`)
  if (failedChildren.length) parts.push(`${plural(failedChildren.length, 'delegated run')} failed`)
  const waits = drafts.length + pendingProposals.length + approvals.length + activeChildren.length
  const outcome: ReportOutcome = active ? 'working' : stopped ? 'stopped' : runFailed ? 'failed' : run.status === 'cancelled' ? 'cancelled' : waits ? 'review' : writes.length || applied ? 'done' : 'nothing'
  if (!parts.length) parts.push(run.status === 'succeeded' ? 'Nothing changed' : run.status)

  return {
    outcome,
    line: parts.join(' · '),
    stopped,
    changed: {
      documents: writes.length, created: writes.filter((w) => w.created).length, applied,
      items: writes.slice(0, REPORT_ITEMS),
    },
    waiting: {
      drafts: drafts.length, proposals: pendingProposals.length, approvals: approvals.length, runs: activeChildren.length,
      items: [
        ...drafts.map((d) => ({ kind: 'draft' as const, id: d.documentId, label: `Its change to ${d.documentId}`, documentId: d.documentId, dataset: d.dataset, taskId: `review:${d.dataset}:${d.documentId}` })),
        ...pendingProposals.map((p) => ({ kind: 'proposal' as const, id: p.id, label: p.summary || `A change to ${p.documentId}`, documentId: p.documentId, dataset: p.dataset })),
        ...approvals.map((a) => ({ kind: 'approval' as const, id: a.id, label: a.summary || a.tool, ...(chat ? { conversationId: chat } : { taskId: `aicall:${a.id}` }) })),
        ...activeChildren.map((c) => ({ kind: 'run' as const, id: c.id, label: c.task.slice(0, 120) })),
      ].slice(0, REPORT_ITEMS),
    },
    failed: {
      run: runFailed && run.error ? { code: run.error.code, message: run.error.message } : null, steps: failedSteps.length, runs: failedChildren.length,
      items: [
        ...failedSteps.map((s) => ({ kind: 'step' as const, id: String(s.seq), label: s.name, error: s.error })),
        ...failedChildren.map((c) => ({ kind: 'run' as const, id: c.id, label: c.task.slice(0, 120), error: c.error?.message ?? c.status })),
      ].slice(0, REPORT_ITEMS),
    },
  }
}

/** The report with the titles of the documents it names, from `titleOf` (which decides what the viewer may read), and its held calls in words (`callOf`, TES-933). */
export function withTitles(r: RunReport, titleOf: (dataset: string, documentId: string) => string | null, callOf?: (approvalId: string) => string | null): RunReport {
  return {
    ...r,
    changed: { ...r.changed, items: r.changed.items.map((w) => ({ ...w, title: titleOf(w.dataset, w.documentId) })) },
    waiting: { ...r.waiting, items: r.waiting.items.map((w) => (w.documentId && w.dataset ? { ...w, title: titleOf(w.dataset, w.documentId) } : w.kind === 'approval' ? { ...w, label: callOf?.(w.id) ?? w.label } : w)) },
  }
}

/** The report's line and counts only (lists of runs: the agent page's recent runs). */
export function reportLine(r: RunReport): { outcome: ReportOutcome; line: string } {
  return { outcome: r.outcome, line: r.line }
}

/**
 * TES-772: what an agent did (the agent page's "What it did", list_ai_agents { agent }): of its runs the viewer may read
 * in the last `days` (`list`), how many succeeded among the finished ones (a run stopped at a limit did not: `stopped`
 * counts them among the failed) and what they cost; and its latest runs
 * (`recent`, of any age) with their report line.
 */
export function agentActivity(db: DatabaseSync, runs: RunStore, list: Run[], recent: Run[], days: number) {
  const finished = list.filter((r) => !ACTIVE.includes(r.status))
  const succeeded = finished.filter((r) => r.status === 'succeeded').length
  const failed = finished.filter((r) => (TERMINAL_FAIL as readonly string[]).includes(r.status)).length
  const stopped = finished.filter((r) => stopOf(r)).length
  const round = (x: number) => Math.round(x * 1e6) / 1e6
  return {
    days,
    runs: list.length, active: list.length - finished.length, succeeded, failed, stopped, cancelled: finished.length - succeeded - failed,
    successRate: finished.length ? Math.round((succeeded / finished.length) * 1000) / 1000 : null,
    costUsd: round(list.reduce((n, r) => n + r.costUsd, 0)),
    recent: recent.map((r) => ({ id: r.id, status: r.status, stopped: stopOf(r), trigger: r.trigger, task: r.task.slice(0, 200), costUsd: r.costUsd, createdAt: r.createdAt, finishedAt: r.finishedAt, dryRun: r.dryRun,
      report: reportLine(runReport(db, runs, r)) })),
  }
}

// The Tasks queue's contract (src/agent/tasks.ts): a task, a decision, and a source of tasks. TES-894: each kind is one
// TaskSource. The core's are in ./tasks.ts; an optional module adds its own in its definition (src/modules/).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { writeScopesWithin } from '../auth/write-scope.ts' // TES-583
import type { Ctx } from '../content/service.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import type { Paging } from '../lib/paging.ts' // TES-364
import type { TaskApproval } from '../inbox/rules.ts' // TES-771: approval rules
import { quoted, type CallPreview } from './call-preview.ts' // TES-699, TES-933

/**
 * TES-583: an approved call runs with the agent's access, not the approver's, so a person whose own changes are limited
 * decides only the calls of an agent that is held to the same limits (their own agent, a run they started): nobody lets
 * an agent do what they may not do. `caller`: the write scopes the call will run with; null when they are not known.
 * They always decide an agent's drafts and proposals, which are written as themselves.
 */
export const limitedApprover = (access: Pick<Access, 'writeScopes'>, caller: () => Access['writeScopes'] | null | undefined): boolean =>
  access.writeScopes.length > 0 && !writeScopesWithin(caller() ?? [], access.writeScopes)
export const approverLimited = (): SepareError => new SepareError(403, 'forbidden', 'Your role can change only some documents, fields or languages, so it cannot decide this agent\'s call', {
  hint: 'Ask someone whose role has no limit on changes. You can decide the calls of your own agent and of the runs you start, and every draft and proposal inside your limit' })

export type TaskStatus = 'open' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'expired'
export const TASK_VIEWS = ['open', 'closed', 'all'] as const
export type TaskView = (typeof TASK_VIEWS)[number]

export interface Task {
  id: string
  kind: string
  status: TaskStatus
  title: string
  summary: string
  createdAt: string
  /** Who or what asked: the agent credential, or the automation. */
  requestedBy: { kind: string; id: string | null; label: string } | null
  document?: { id: string; type: string; dataset: string; title: string }
  /** Whether the caller may decide it now (a draft review: approve it). */
  canDecide: boolean
  /** TES-931, draft reviews: publishing the draft is a decision of its own, with its own permission and approval rules. */
  publish?: { canDecide: boolean; approval?: TaskApproval }
  /** What the decision did, on the task a decision returns. */
  outcome?: string
  /** The record of its kind (review item, approval request, automation task). */
  details: Record<string, unknown>
  /** TES-771: while an approval rule covers the open task: approvals needed and given, and whether the caller may give one. */
  approval?: TaskApproval
}

export interface TaskFilter { status?: TaskView; kind?: string[]; dataset?: string; documentId?: string; mine?: boolean; limit?: number
  /** TES-779: words in the title, the summary, who asked or the document's title or id (case-insensitive). */
  q?: string
  /** TES-779: the document types of the tasks (tasks without a document drop out). */
  type?: string[]
  /** TES-779: who asked: the ids in `requestedBy.id` (an agent, a token, a person, an automation). */
  requestedBy?: string[]
  /** TES-779: only tasks created at least this many days ago. */
  olderThanDays?: number
  /** 0.121: the whole record of each task; by default a list leaves out the approval preview and a proposal's view (GET of one task has them). */
  full?: boolean
  /** TES-364: one page, sorted (TASK_SORTS); the answer adds the paging fields. */
  page?: Paging & { sort: TaskSort } }
/** TES-364: sort keys of the task list. */
export const TASK_SORTS = ['time', 'kind', 'status', 'title'] as const
export type TaskSort = typeof TASK_SORTS[number]
/** `publish` is for draft reviews (approving one keeps the change in the draft; TES-931), document reviews (TES-584) and planned publishing that waits (TES-981). */
export const TASK_DECISIONS = ['approve', 'reject', 'publish', 'cancel'] as const
export type TaskDecision = (typeof TASK_DECISIONS)[number]
export const DECISION_WORDS = 'decision must be "approve", "reject", "publish" (draft reviews, document reviews and planned publishing that waits) or "cancel"'
export interface TaskDecisionInput { decision: TaskDecision; comment?: string; input?: unknown
  /** TES-931: the draft revision the caller looked at (details.rev of a draft review); a draft changed since is not decided. */
  rev?: string
  /**
   * TES-935: a person signed in to the Studio read the whole change at `rev` (one draft review; approve or publish): the
   * agent's text counts as the members' own from then on (src/ai/content-reviews.ts).
   */
  reviewed?: boolean
  /** TES-771: an AI proposal's fields to apply (default all). */
  fields?: unknown
  /** TES-771: edited values: an AI proposal's fields by path, a proposed instruction's title, body, … */
  values?: unknown
  /** TES-771: a rejection's reason (comment) offered as a proposed instruction for the agent. */
  learn?: unknown }

// ---------------------------------------------------------------- sources of tasks (TES-894)

export interface TaskSource {
  /** Task.kind, and the filter `kind` of the list. */
  kind: string
  /** The first part of its ids: <prefix>:<ref>. */
  prefix: string
  /** What follows the prefix, for messages. Default <id>. */
  refShape?: string
  /** The kind of another module it stands before in lists of kinds. Default: at the end. */
  before?: string
  /** What it needs, in a row that names several tasks about one document (./task-rows.ts). */
  need: string
  /** The caller's tasks of the kind; [] while its module is off. */
  list(app: App, access: Access, filter: TaskFilter): Task[]
  /** One task, or 404 (taskNotFound) when the caller may not see it. */
  get(app: App, access: Access, id: string, ref: string): Task
  /** What each decision does, as the dry run says it; '' when the kind has no such decision. */
  outcome: Record<'approve' | 'reject' | 'cancel', string>
  /** The hint when somebody approves a kind that is not approved. */
  notApproved?: string
  /** The words of the notice to the people it waits for, when "<who> waits for your decision" is not what happened (TES-981). */
  notice?(t: Task): { title: string; text?: string }
  /** Only a person signed in to the Studio approves or rejects it. */
  needsPerson?: boolean
  /** It takes the fields, values and learn of a decision (AI work); other kinds refuse them. */
  forAi?: boolean
  /** Decisions that take work away and go through while the project is read-only. */
  whileArchived?: readonly TaskDecision[]
  /** The kind's own checks of a dry run (throws what the decision would throw). */
  check?(app: App, access: Access, ref: string, d: TaskDecisionInput, task: Task): void
  /** Its `decide` (and `check`) say who may decide: canDecide false alone refuses nobody. */
  ownPermissions?: 'dry run' | 'approval'
  /** Drafts: a kind that can be published (a decision of its own). It answers the whole dry run. */
  publishing?: { check(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): string }
  /** TES-584: approve and publish count the same approvals (a vote for either is a vote for both). */
  oneApproval?: true
  /** TES-584: who made what is decided: their approvals do not count. */
  authors?(app: App, access: Access, task: Task, decision: 'approve' | 'publish'): ReadonlySet<string> | undefined
  decide(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Task | Promise<Task>
}

const sources: TaskSource[] = []
/** Add kinds (once per kind; they are process-wide, each call names its App). */
export function registerTaskSources(list: readonly TaskSource[]): void {
  for (const s of list) {
    if (sources.some((x) => x.kind === s.kind)) continue
    const at = s.before ? sources.findIndex((x) => x.kind === s.before) : -1
    if (at < 0) sources.push(s); else sources.splice(at, 0, s)
  }
}
export const taskSources = (): readonly TaskSource[] => sources
export const taskKinds = (): string[] => sources.map((s) => s.kind)
/** review:<dataset>:<documentId>, call:<id>, … for messages. */
export const idShapes = (): string => sources.map((s) => `${s.prefix}:${s.refShape ?? '<id>'}`).join(', ')

export const taskNotFound = (id: string) => new SepareError(404, 'not_found', `Task ${id} not found`, { hint: `list_tasks (GET …/tasks?status=all) lists the tasks you may see; ids look like ${idShapes()}` })
export const taskClosed = (message: string) => new SepareError(409, 'task_closed', message, { hint: 'Nothing to do; list_tasks { status: "closed" } shows the decision' })

/** A person in the Studio (not an agent acting for its user). */
export const isPerson = (a: Access) => a.principal.kind === 'user' && !a.principal.agent && !a.principal.seeAs // TES-560: not "see as" (an approval would count as the review of the person seen as)

/** The agent credential behind an access, for "my" tool calls. */
export const credentialIdOf = (a: Access): string | null => (a.principal.kind === 'token' ? a.principal.token.id : a.principal.kind === 'personal' ? a.principal.credential.id : null)

export function onlyForAi(kind: string, d: TaskDecisionInput) {
  if (d.fields !== undefined || d.values !== undefined || (d.learn !== undefined && d.learn !== false)) throw badRequest(`fields, values and learn are for AI proposals and held AI calls, not ${kind}`, undefined, 'Leave them out')
}

// ---------------------------------------------------------------- held calls: shared by tool calls and AI runs

/**
 * TES-556: do these arguments (or a proposal's result) name a restricted document the caller is not invited to? Then
 * the caller sees neither them nor the decision: a held call or proposal about such a document is for its people.
 */
export function namesHidden(app: App, ctx: Pick<Ctx, 'project' | 'ds' | 'access'>, value: unknown): boolean {
  const hidden = app.content.hiddenIn(ctx)
  if (!hidden.size || value === undefined || value === null) return false
  const json = JSON.stringify(value)
  for (const id of hidden) if (json.includes(`"${id}"`) || json.includes(`"drafts.${id}"`)) return true
  return false
}

/** TES-933: a held call in a list: its headline (or its tool), what it means in a sentence, and the one document it acts on. */
export const callTitle = (p: CallPreview | null, tool: string) => p?.headline ?? p?.title ?? tool
export const callSummary = (p: CallPreview | null, fallback: string) => {
  if (!p) return fallback
  const named = (p.documents ?? []).filter((d) => d.title).slice(0, 3).map((d) => quoted(d.title!))
  // A call that makes something new names no document yet: its title or name says which one ("Lawyer").
  const made = named.length ? null : p.facts.find((f) => f.name === 'title' || f.name === 'name')?.value
  if (made) named.push(/^["“]/.test(made) ? made : quoted(made))
  const more = (p.documents?.length ?? 0) > named.length && !made
  return [named.length ? `${named.join(', ')}${more ? ' and more' : ''}.` : null, p.consequence ?? p.about].filter(Boolean).join(' ')
}
export const callDocument = (p: CallPreview | null): Pick<Task, 'document'> => {
  const d = p?.documents?.length === 1 ? p.documents[0] : null
  return d ? { document: { id: d.id, type: d.type ?? '', dataset: d.dataset, title: d.title ?? d.id } } : {}
}

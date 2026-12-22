// 0.17 (WS-C): one Tasks queue for everything that waits for a person, like Sanity's Tasks.
//   draft_review    an agent's change to a draft (agent_proposals; ./draft-review.ts): approve = the change stays in the
//                   draft, reject = it is undone, publish = the draft goes live (a decision of its own; TES-931)
//   tool_call       an MCP tool call the agent policy holds for approval (agent_approvals): approve = run it
//   automation_step an automation's approval step (automation_tasks; the automations module): the run continues
//   schedule_failed a single-document schedule that could not run (document_schedules, state failed; TES-528): the
//                   person who scheduled it sees it as theirs; move it (the calendar) or reject = cancel it
//   ai_call         a tool call of an AI agent's background run that waits for a person (ai_run_approvals; TES-551 M2):
//                   approve = the run runs it as its next step (bound to its arguments, once); reject = it does not
//   ai_proposal     a change an AI agent with autonomy suggest proposed in a run (ai_proposals, source run): approve =
//                   apply it to the draft (TES-771: some of its fields, some edited by the person), reject = discard it
//                   with a reason the agent reads
//   ai_instruction  an instruction or a personal preference an agent proposed (ai_instructions, status pending; TES-771):
//                   approve = accept it (with the person's edits), reject = delete it (src/agent/review.ts)
// Routes: src/server/routes/tasks.ts. MCP: list_tasks, decide_task (src/mcp/tools/tasks.ts). Studio: Tasks.
// The three stores stay as they are; this module lists and decides across them with one id scheme:
//   review:<dataset>:<documentId>   call:<approvalId>   step:<automationTaskId>   schedule:<scheduleId>   aicall:<id>   aiprop:<id>   aiinstr:<id>
import { heldBecause } from '../ai/runtime/taint-view.ts' // TES-935
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope, limitsReads, personOf, assertCan } from '../auth/permissions.ts'
import { NOTE_TYPE, authorOf, isShared } from '../notes/model.ts' // TES-586
import type { Action, Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { Permission, User } from '../store/types.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { agents } from './index.ts'
import { checkReview, decideReview, getReview, reviewTasks } from './draft-review.ts' // TES-931
import type { ApprovalRequest } from './credentials.ts'
import { documentTitle } from '../schema/title.ts'
import { redact, redactWhole } from '../lib/redact.ts'
import { assertWritable } from '../content/archive.ts'
import { moduleEnabled } from '../modules.ts'
import { automations } from '../automations/service.ts'
import { runApprovedCall, toolPermission } from '../mcp/server.ts'
import { callPreview, describeCall, quoted, type CallPreview, type PreviewTool } from './call-preview.ts' // TES-699, TES-933
import type { AutomationTask } from '../automations/definition/types.ts'
import { agentOfProject } from '../ai/agents.ts' // TES-551 (M2): AI agent runs
import { agentAccess, agentTokenOf } from '../ai/custom-agents.ts'
import { agentRunTools, callPermissions } from '../mcp/server.ts'
import { callEffects } from '../ai/runtime/classify.ts'
import { runApprovals, type RunApproval } from '../ai/runtime/approvals.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { agentRunner } from '../ai/runtime/runner.ts'
import { closedReason, keptFields, proposalStore, type StoredProposal } from '../ai/proposals.ts'
import { blockingProposals, publishBlocked, publishTargets } from '../ai/publish-order.ts' // TES-931
import { applySchemaProposal, cardFor, schemaApplyBlock, schemaPlanOf, withoutImpact } from '../ai/schema-change.ts' // TES-456
import { isObj } from '../lib/json.ts'
import { isScopedAccess, principalKey } from '../auth/permissions.ts'
import { pageArray, type Paging, type PageInfo } from '../lib/paging.ts' // TES-364
import { releases, type DocumentSchedule } from '../releases/service.ts' // TES-528
import { runApprovedBy, isPerson as isStudioPerson, stampOf, atOrBefore } from '../ai/provenance.ts' // TES-560
import { approvalGate, approvalOf, approvalSettings, clearApprovals, type TaskApproval } from '../inbox/rules.ts' // TES-771: approval rules
import { decideInstruction, diffRefs, getInstructionTask, instructionOf, instructionTasks, learnFromRejection, proposalPaths, readSelection, wantsLearn } from './review.ts' // TES-771

export const TASK_KINDS = ['draft_review', 'tool_call', 'automation_step', 'schedule_failed', 'ai_call', 'ai_proposal', 'ai_instruction'] as const
export type TaskKind = (typeof TASK_KINDS)[number]
export type TaskStatus = 'open' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'expired'
export const TASK_VIEWS = ['open', 'closed', 'all'] as const
export type TaskView = (typeof TASK_VIEWS)[number]

export interface Task {
  id: string
  kind: TaskKind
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

export interface TaskFilter { status?: TaskView; kind?: TaskKind[]; dataset?: string; documentId?: string; mine?: boolean; limit?: number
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
/** `publish` is for draft reviews only: approving one keeps the change in the draft (TES-931). */
export const TASK_DECISIONS = ['approve', 'reject', 'publish', 'cancel'] as const
export type TaskDecision = (typeof TASK_DECISIONS)[number]
export const DECISION_WORDS = 'decision must be "approve", "reject", "publish" (draft reviews) or "cancel"'
export interface TaskDecisionInput { decision: TaskDecision; comment?: string; input?: unknown
  /** TES-931: the draft revision the caller looked at (details.rev of a draft review); a draft changed since is not decided. */
  rev?: string
  /** TES-771: an AI proposal's fields to apply (default all). */
  fields?: unknown
  /** TES-771: edited values: an AI proposal's fields by path, a proposed instruction's title, body, … */
  values?: unknown
  /** TES-771: a rejection's reason (comment) offered as a proposed instruction for the agent. */
  learn?: unknown }

const taskNotFound = (id: string) => new SepareError(404, 'not_found', `Task ${id} not found`, { hint: 'list_tasks (GET …/tasks?status=all) lists the tasks you may see; ids look like review:<dataset>:<id>, call:…, step:…, schedule:…' })
const taskClosed = (message: string) => new SepareError(409, 'task_closed', message, { hint: 'Nothing to do; list_tasks { status: "closed" } shows the decision' })

/** A person in the Studio (not an agent acting for its user). */
const isPerson = (a: Access) => a.principal.kind === 'user' && !a.principal.agent && !a.principal.seeAs // TES-560: not "see as" (an approval would count as the review of the person seen as)

/** The agent credential behind an access, for "my" tool calls. */
const credentialIdOf = (a: Access): string | null => (a.principal.kind === 'token' ? a.principal.token.id : a.principal.kind === 'personal' ? a.principal.credential.id : null)

// ---------------------------------------------------------------- tool calls
const CALL_STATUS: Record<ApprovalRequest['status'], TaskStatus> = { pending: 'open', approved: 'approved', rejected: 'rejected', failed: 'failed', cancelled: 'cancelled', expired: 'expired' }

/**
 * TES-450 (R3): the dataset and document type a held call acts on (its arguments; the default dataset when it names
 * none), so the queue shows a call only to people who may read there, and its arguments only to readers of the type.
 */
function callTarget(app: App, access: Access, r: ApprovalRequest): { dataset: string; type?: string } {
  const dataset = typeof r.args.dataset === 'string' ? r.args.dataset : app.project(access.projectId).settings.defaultDataset
  return { dataset, ...(typeof r.args.type === 'string' ? { type: r.args.type } : {}) }
}
/**
 * TES-586 (security review): a held call on a personal note (or one that writes a personal note) holds that person's
 * private text. Only the agent that asked and the note's author see it, and only the author decides it. undefined: not
 * such a call; null: a personal note whose author is unknown (nobody but the agent).
 */
const NOTE_TOOLS = new Set(['get_note', 'write_note', 'update_note', 'delete_note', 'set_note_reminder'])
function personalNoteOwner(app: App, access: Access, r: ApprovalRequest): string | null | undefined {
  if (!NOTE_TOOLS.has(r.tool)) return undefined
  const asker = (r as { userId?: string | null }).userId ?? null
  if (r.tool === 'write_note') return r.args.visibility === 'shared' ? undefined : asker
  const id = typeof r.args.id === 'string' ? r.args.id : null
  const ds = app.admin.dataset(access.projectId, callTarget(app, access, r).dataset)
  const doc = id && ds ? (app.store.load(ds).get(id) ?? app.store.trashItem(ds, id)?.published ?? null) : null
  if (!doc || doc._type !== NOTE_TYPE) return r.args.visibility === 'personal' ? asker : undefined
  if (isShared(doc) && r.args.visibility !== 'personal') return undefined
  return authorOf(doc) ?? asker
}
const ownsNoteCall = (access: Access, owner: string | null) => !!owner && personOf(access) === owner && !(access.principal.kind === 'user' && access.principal.seeAs)

/** May the caller see this held call at all (the agent that asked; people who read its dataset)? */
function callVisible(app: App, access: Access, r: ApprovalRequest): boolean {
  if (credentialIdOf(access) === r.credential.id) return true
  const owner = personalNoteOwner(app, access, r)
  if (owner !== undefined) return ownsNoteCall(access, owner)
  return can(access, 'content:read', callTarget(app, access, r).dataset)
}
/** May the caller see its arguments and result (they hold content): readers of its type, or of every type when it names none. */
function callArgsVisible(app: App, access: Access, r: ApprovalRequest): boolean {
  if (credentialIdOf(access) === r.credential.id) return true
  const owner = personalNoteOwner(app, access, r)
  if (owner !== undefined) return ownsNoteCall(access, owner)
  const t = callTarget(app, access, r)
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, t.dataset)
  if (!ds || !can(access, 'content:read', ds.name)) return false
  const ctx = { project, ds, access }
  if (namesHidden(app, ctx, r.args)) return false
  return t.type ? app.content.canReadType(ctx, t.type, 'private') : !limitsReads(access)
}

/**
 * TES-556: do these arguments (or a proposal's result) name a restricted document the caller is not invited to? Then
 * the caller sees neither them nor the decision: a held call or proposal about such a document is for its people.
 */
function namesHidden(app: App, ctx: Pick<Ctx, 'project' | 'ds' | 'access'>, value: unknown): boolean {
  const hidden = app.content.hiddenIn(ctx)
  if (!hidden.size || value === undefined || value === null) return false
  const json = JSON.stringify(value)
  for (const id of hidden) if (json.includes(`"${id}"`) || json.includes(`"drafts.${id}"`)) return true
  return false
}

/** TES-933: a held call in a list: its headline (or its tool), what it means in a sentence, and the one document it acts on. */
const callTitle = (p: CallPreview | null, tool: string) => p?.headline ?? p?.title ?? tool
const callSummary = (p: CallPreview | null, fallback: string) => {
  if (!p) return fallback
  const named = (p.documents ?? []).filter((d) => d.title).slice(0, 3).map((d) => quoted(d.title!))
  // A call that makes something new names no document yet: its title or name says which one ("Lawyer").
  const made = named.length ? null : p.facts.find((f) => f.name === 'title' || f.name === 'name')?.value
  if (made) named.push(/^["“]/.test(made) ? made : quoted(made))
  const more = (p.documents?.length ?? 0) > named.length && !made
  return [named.length ? `${named.join(', ')}${more ? ' and more' : ''}.` : null, p.consequence ?? p.about].filter(Boolean).join(' ')
}
const callDocument = (p: CallPreview | null): Pick<Task, 'document'> => {
  const d = p?.documents?.length === 1 ? p.documents[0] : null
  return d ? { document: { id: d.id, type: d.type ?? '', dataset: d.dataset, title: d.title ?? d.id } } : {}
}

function callTask(app: App, access: Access, r: ApprovalRequest): Task {
  const ds = typeof r.args.dataset === 'string' ? r.args.dataset : undefined
  const shown = callArgsVisible(app, access, r)
  const type = typeof r.args.type === 'string' ? r.args.type : undefined
  const args = redactWhole(r.args)
  // TES-699: what the call would do, in words (the tool, its strength, the arguments as labelled values).
  const preview = callPreview(app, r, shown ? r.args : null, access)
  const hidden = `${preview?.title ?? r.tool} (details need read access to what it changes)`
  return {
    id: `call:${r.id}`, kind: 'tool_call', status: CALL_STATUS[r.status], title: callTitle(preview, r.tool), summary: shown ? callSummary(preview, r.summary) : hidden, createdAt: r.createdAt,
    requestedBy: { kind: r.credential.kind, id: r.credential.id, label: r.credential.label },
    ...callDocument(preview),
    // TES-450 (R3): the approver may do the same in the same type (a role that writes posts approves no memo).
    canDecide: r.status === 'pending' && isPerson(access) && shown && can(access, toolPerm(app, r), ds, type),
    details: shown ? { ...r, args, result: r.result === null ? null : redact(r.result), ...(preview ? { preview } : {}) }
      : { ...r, args: null, result: null, summary: hidden, hidden: true, ...(preview ? { preview } : {}) },
  }
}

const toolPerm = (app: App, r: ApprovalRequest) => ((toolPermission(app, r)?.perm ?? 'admin') as Permission)

/** May this access decide the held call now (decideTask's own checks: a person who sees it and may do the same)? */
function mayDecideCall(app: App, access: Access, r: ApprovalRequest): boolean {
  const ds = typeof r.args.dataset === 'string' ? r.args.dataset : undefined
  return r.status === 'pending' && isPerson(access) && callVisible(app, access, r) && callArgsVisible(app, access, r) && can(access, toolPerm(app, r), ds, typeof r.args.type === 'string' ? r.args.type : undefined)
}

/**
 * TES-719: the people who may decide a held call in a project, for its email: the project's active members and the
 * administrators of its organization whose access passes decideTask's checks. When none of them may (a role nobody
 * has), the active instance admins, who may decide every call. The order is stable: members first.
 */
export function callDeciders(app: App, r: ApprovalRequest): User[] {
  const pid = r.projectId
  if (!pid || !app.admin.project(pid)) return []
  const seen = new Set<string>()
  const out: User[] = []
  const consider = (u: User | undefined) => {
    if (!u || u.status !== 'active' || seen.has(u.id)) return
    seen.add(u.id)
    const access = app.identity.userAccess(pid, u)
    if (access && mayDecideCall(app, access, r)) out.push(u)
  }
  for (const m of app.admin.members(pid)) consider(app.admin.userById(m.id))
  const oid = app.identity.orgs.ofProject(pid)
  if (oid) for (const m of app.identity.orgs.members(oid)) if (m.role === 'administrator') consider(app.admin.userById(m.userId))
  if (out.length) return out
  for (const u of app.admin.listUsers()) if (u.isInstanceAdmin) consider(u)
  return out
}

function callTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  const store = agents(app).credentials
  // Agents only see their own requests; people see the whole queue.
  const own = credentialIdOf(access)
  const credentialId = own ?? undefined
  const rows = filter.status === 'open' || !filter.status ? store.approvals(access.projectId, { status: 'pending', credentialId, limit: 200 })
    : store.approvals(access.projectId, { credentialId, limit: 200 }).filter((r) => filter.status === 'all' || r.status !== 'pending')
  return rows.filter((r) => (!filter.dataset || r.args.dataset === undefined || r.args.dataset === filter.dataset) && callVisible(app, access, r)).map((r) => callTask(app, access, r))
}

// ---------------------------------------------------------------- automation steps
const STEP_STATUSES: Record<TaskView, AutomationTask['status'][]> = { open: ['open'], closed: ['approved', 'rejected', 'expired', 'cancelled'], all: ['open', 'approved', 'rejected', 'expired', 'cancelled'] }

/** What an approval task names: the run's dataset, the automation's title and the document as the caller may see it. */
interface StepRefs { dataset: string; automation: string; document?: { type: string; title: string } }

function stepTask(t: AutomationTask & { canDecide?: boolean }, refs: StepRefs): Task {
  return {
    id: `step:${t.id}`, kind: 'automation_step', status: t.status, title: t.title, summary: t.description ?? '', createdAt: t.createdAt,
    requestedBy: { kind: 'automation', id: t.automationId, label: refs.automation },
    ...(t.documentId ? { document: { id: t.documentId, type: refs.document?.type ?? '', dataset: refs.dataset, title: refs.document?.title || t.documentId } } : {}),
    canDecide: !!t.canDecide, details: t as unknown as Record<string, unknown>,
  }
}

/** The references of approval tasks, resolved once per run, automation and document. */
function stepRefs(app: App, access: Access) {
  const svc = automations(app)
  const project = app.project(access.projectId)
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const titles = new Map<string, string>()
  return (t: AutomationTask): StepRefs => {
    const name = svc.store.run(t.runId)?.dataset
    const ds = (name && app.admin.dataset(project.id, name)) || app.dataset(project)
    let automation = titles.get(t.automationId)
    if (automation === undefined) titles.set(t.automationId, (automation = svc.store.automation(project.id, t.automationId)?.title ?? t.automationId))
    if (!t.documentId) return { dataset: ds.name, automation }
    const raw = app.store.load(ds)
    const doc = raw.get(`drafts.${t.documentId}`) ?? raw.get(t.documentId)
    // A document the caller may not read stays an id (type scopes, private types).
    if (!doc || !app.content.canRead({ project, ds, access }, doc)) return { dataset: ds.name, automation }
    return { dataset: ds.name, automation, document: { type: doc._type, title: documentTitle(schema.get(doc._type), doc, locale) } }
  }
}

function stepTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (!moduleEnabled(app, 'automations', access.projectId)) return []
  const project = app.project(access.projectId)
  const ds = app.dataset(project)
  const mine = filter.mine || !can(access, 'automations:read')
  const r = automations(app).tasks({ project, ds, access }, { status: STEP_STATUSES[filter.status ?? 'open'], mine, limit: 200 })
  const refs = stepRefs(app, access)
  return r.tasks.map((t) => stepTask(t, refs(t)))
}

// ---------------------------------------------------------------- failed schedules (TES-528)
/**
 * Single-document schedules that failed, in the datasets the caller reads (releases.listSchedules applies the read
 * scope). Open until the schedule is moved (it is pending again) or cancelled; "mine" are the caller's own schedules.
 */
function scheduleTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (filter.status === 'closed') return []
  const project = app.project(access.projectId)
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const out: Task[] = []
  for (const ds of app.admin.datasets(project.id)) {
    if (filter.dataset && ds.name !== filter.dataset) continue
    if (!inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) continue
    const ctx: Ctx = { project, ds, access }
    const raw = app.store.load(ds)
    for (const s of releases(app).listSchedules(ctx, { states: ['failed'] })) {
      if (filter.mine && s.createdBy !== access.author) continue
      out.push(scheduleTask(app, access, ds.name, s, raw.get(`drafts.${s.documentId}`), raw.get(s.documentId), schema, locale))
    }
  }
  return out
}

function scheduleTask(app: App, access: Access, dataset: string, s: DocumentSchedule, draft: Doc | undefined, published: Doc | undefined, schema: ReturnType<App['schemas']['get']>, locale: string): Task {
  const doc = draft ?? published
  const title = (draft && documentTitle(schema.get(draft._type), draft, locale)) || (published && documentTitle(schema.get(published._type), published, locale)) || s.documentId
  const who = app.admin.userById(s.createdBy)
  return {
    id: `schedule:${s.id}`, kind: 'schedule_failed', status: 'open', title: `The scheduled ${s.action} of ${title} failed`,
    summary: s.error ? `${s.error.code}: ${s.error.message}` : 'The schedule could not run', createdAt: s.updatedAt,
    requestedBy: { kind: who ? 'user' : 'token', id: s.createdBy, label: who ? who.name || 'A member' : 'An API token' },
    document: { id: s.documentId, type: doc?._type ?? '', dataset, title },
    canDecide: !!doc && can(access, 'content:publish', dataset, doc._type),
    details: { schedule: s, scheduledBy: s.createdBy, mine: s.createdBy === access.author },
  }
}

// ---------------------------------------------------------------- AI agent runs (TES-551 M2)
const AI_CALL_STATUS: Record<RunApproval['status'], TaskStatus> = { pending: 'open', approved: 'approved', rejected: 'rejected', used: 'approved', expired: 'expired', cancelled: 'cancelled' }

/**
 * TES-551 (security review): every permission a person needs to approve a held call: what the call needs if they made
 * it themselves (the tool's permission, the policy group it acts in, content:publish when it destroys data), judged
 * by the same facts as the floor (src/ai/runtime/classify.ts). A tool the agent no longer has: admin.
 */
/** TES-933: the tool of a held call of an agent's run, as the agent has it (null when the agent or the tool is gone). */
function aiCallTool(app: App, r: RunApproval) {
  const agent = r.agentId ? agentOfProject(app, r.projectId, r.agentId) : null
  const acc = agent ? agentAccess(app, agent) : null
  return (agent && acc ? agentRunTools(app, app.project(r.projectId), acc, agent.tools).find((t) => t.name === r.tool) : undefined) ?? null
}
/** TES-933: what a held call of a run would do, for this reader (the Inbox and the run's page). Null for a question to a person, and for a tool that is gone. */
export function aiCallPreview(app: App, access: Access, r: RunApproval, shown = aiCallArgsVisible(app, access, r)): CallPreview | null {
  if (r.reason === 'escalation') return null
  try {
    const tool = aiCallTool(app, r)
    const check = shown && r.status === 'pending' ? new RunStore(app.admin.db).heldCheck(r.runId, r.id) : null
    return tool ? describeCall({ app, tool: tool as PreviewTool, args: shown ? r.args : null, reader: access, dataset: r.dataset, organizationId: app.admin.project(r.projectId)?.organizationId ?? null, check: check ? { result: check, own: false } : null }) : null
  } catch { return null } // a preview never breaks the queue
}
function aiCallPerms(app: App, r: RunApproval): { perms: Permission[]; type?: string } {
  const type = typeof r.args.type === 'string' ? r.args.type : undefined
  const project = app.project(r.projectId)
  const tool = aiCallTool(app, r)
  if (!tool) return { perms: ['admin'], ...(type ? { type } : {}) }
  const ds = app.admin.dataset(project.id, r.dataset) ? app.dataset(project, r.dataset) : app.dataset(project)
  const { destroys } = callEffects((id) => app.store.load(ds).has(id), r.tool, r.args)
  return { perms: callPermissions(tool, r.args, { destroys }) as Permission[], ...(type ? { type } : {}) }
}
/** May `access` do everything the held call does, in its dataset (and type, or with no type limits when it names none)? */
const mayApprove = (app: App, access: Access, r: RunApproval) => { const { perms, type } = aiCallPerms(app, r); return perms.every((p) => can(access, p, r.dataset, type)) }
/**
 * People who read the call's dataset see it; its arguments only readers of its type. A call that names no type (a
 * delete of some ids, a settings change) is shown to, and decided by, people whose access has no type limits only.
 */
function aiCallArgsVisible(app: App, access: Access, r: RunApproval): boolean {
  if (!can(access, 'content:read', r.dataset)) return false
  const type = typeof r.args.type === 'string' ? r.args.type : null
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, r.dataset)
  if (!ds) return false
  if (namesHidden(app, { project, ds, access }, r.args)) return false // TES-556
  return type ? app.content.canReadType({ project, ds, access }, type, 'private') : !isScopedAccess({ ...access, datasets: null })
}
/**
 * TES-771: the run a held call or a proposal belongs to (the inbox groups by it): its status, and its task for those who
 * may read the run (its starter and project admins, as the run page).
 */
function runRef(app: App, access: Access, runId: string | null): { id: string; status: string; task?: string } | null {
  const run = runId ? new RunStore(app.admin.db).get(runId) : null
  if (!run) return null
  const reads = principalKey(access.principal) === run.starter || can(access, 'admin')
  return { id: run.id, status: run.status, ...(reads ? { task: run.task.slice(0, 300) } : {}) }
}

function aiCallTask(app: App, access: Access, r: RunApproval): Task {
  const shown = aiCallArgsVisible(app, access, r)
  const agent = r.agentId ? agentOfProject(app, r.projectId, r.agentId) : null
  const run = new RunStore(app.admin.db).get(r.runId)
  const preview = aiCallPreview(app, access, r, shown)
  const question = r.reason === 'escalation' && typeof r.args.question === 'string' ? r.args.question : null
  const what = question ? 'asks you a question' : callTitle(preview, r.tool)
  const status: TaskStatus = r.status === 'pending' && r.expiresAt <= new Date().toISOString() ? 'expired' : AI_CALL_STATUS[r.status]
  return {
    id: `aicall:${r.id}`, kind: 'ai_call', status, title: `${agent?.name ?? 'An agent'}: ${what}`, summary: !shown ? `${preview?.title ?? r.tool} (details need read access to what it changes)` : question ?? callSummary(preview, r.summary), createdAt: r.createdAt,
    requestedBy: { kind: 'agent', id: r.agentId, label: agent?.name ?? 'AI agent' },
    ...callDocument(preview),
    canDecide: status === 'open' && isPerson(access) && shown && !!run && ['waiting', 'queued', 'running'].includes(run.status) && mayApprove(app, access, r),
    details: { approvalId: r.id, runId: r.runId, agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null, tool: r.tool, reason: r.reason, because: heldBecause(app, access, new RunStore(app.admin.db), r), dataset: r.dataset,
      args: shown ? redactWhole(r.args) : null, argsHash: r.argsHash, expiresAt: r.expiresAt, decidedBy: r.decidedBy, decidedAt: r.decidedAt, comment: r.comment, runStatus: run?.status ?? null, ...(preview ? { preview } : {}), ...(shown ? {} : { hidden: true }),
      run: runRef(app, access, r.runId) },
  }
}
function aiCallTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (!moduleEnabled(app, 'agents', access.projectId) || agentTokenOf(access)) return []
  const view = filter.status ?? 'open'
  const status: RunApproval['status'][] | undefined = view === 'closed' ? ['approved', 'rejected', 'used', 'expired', 'cancelled'] : view === 'all' ? undefined : ['pending']
  // 2026-11-24: the assistant's held calls (interactive runs) are decided in its chat by the person who asked, never here.
  const runs = new RunStore(app.admin.db)
  return runApprovals(app.admin.db).list(access.projectId, { status, limit: 200 })
    .filter((r) => (!filter.dataset || r.dataset === filter.dataset) && can(access, 'content:read', r.dataset) && !!runs.get(r.runId)?.background)
    .map((r) => aiCallTask(app, access, r)).filter((t) => view === 'all' || (view === 'open') === (t.status === 'open'))
}
function aiCallOf(app: App, access: Access, id: string, ref: string): RunApproval {
  const r = runApprovals(app.admin.db).get(ref)
  if (!r || r.projectId !== access.projectId || !moduleEnabled(app, 'agents', access.projectId) || agentTokenOf(access) || !can(access, 'content:read', r.dataset) ||
    !new RunStore(app.admin.db).get(r.runId)?.background) throw taskNotFound(id)
  return r
}
/** TES-931: when the run also proposed a change to a document the held call publishes, that change is decided first. */
function assertPublishOrder(app: App, r: RunApproval) {
  const blocked = publishBlocked(blockingProposals(app.admin.db, { runId: r.runId }, r.dataset, publishTargets(r.tool, r.args), r.runId), 'Approve or reject this run\'s proposal first (list_tasks { kind: ["ai_proposal"] })')
  if (blocked) throw blocked
}
async function decideAiCall(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Promise<Task> {
  const r = aiCallOf(app, access, id, ref)
  if (d.decision === 'cancel') throw badRequest('A held agent call is approved or rejected; cancel the run instead (POST …/ai/runs/<id>/cancel)')
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Approving or rejecting an AI agent\'s call needs a person signed in to the Studio', { hint: 'Agents and API tokens cannot decide; ask a person (Studio → Inbox)' })
  const { perms, type } = aiCallPerms(app, r)
  const lacking = perms.find((p) => !can(access, p, r.dataset, type))
  if (lacking || !aiCallArgsVisible(app, access, r)) throw forbidden(lacking ?? 'content:read')
  const run = new RunStore(app.admin.db).get(r.runId)
  if (!run || !['waiting', 'queued', 'running'].includes(run.status)) throw new SepareError(409, 'task_closed', 'The run ended', { hint: 'Nothing to decide; the run page shows how it ended' })
  if (d.decision === 'approve') assertPublishOrder(app, r)
  const user = (access.principal as { user: { id: string } }).user
  const comment = d.comment ? String(d.comment).slice(0, 500) : null
  if (d.fields !== undefined || d.values !== undefined) throw badRequest('fields and values are for proposals: a held call runs exactly its arguments or not at all', undefined, 'Approve or reject it; to change what it does, reject it with a reason')
  // TES-771: the reason, offered as a proposed instruction for the agent (checked before the decision, saved after it).
  const learn = wantsLearn(d)
  const lesson = { agentId: r.agentId, reason: comment ?? '', about: r.tool, runId: r.runId }
  if (learn) learnFromRejection(app, access, lesson, true)
  if (!runApprovals(app.admin.db).decide(r.id, d.decision === 'approve' ? 'approved' : 'rejected', `user:${user.id}`, comment)) {
    throw new SepareError(409, 'task_closed', `This call is ${runApprovals(app.admin.db).get(r.id)?.status ?? 'closed'}`, { hint: 'Nothing to do; list_tasks with status "closed" shows the outcome' })
  }
  const instructionId = learn ? learnFromRejection(app, access, lesson, false) : null
  app.activity.record({ action: d.decision === 'approve' ? 'ai.call_approved' : 'ai.call_rejected', category: 'agents', projectId: access.projectId, dataset: r.dataset, actor: access,
    target: { type: 'ai_run', id: r.runId, label: 'AI run' }, details: { approvalId: r.id, runId: r.runId, tool: r.tool, reason: r.reason, ...(comment ? { comment } : {}), ...(instructionId ? { instructionId } : {}) } })
  agentRunner(app).wake(r.runId)
  const t = aiCallTask(app, access, runApprovals(app.admin.db).get(r.id)!)
  return instructionId ? { ...t, details: { ...t.details, instructionId, instructionTaskId: `aiinstr:${instructionId}` } } : t
}

function aiProposalTask(app: App, access: Access, p: StoredProposal): Task {
  const view = (isObj(p.result) ? p.result : {}) as { type?: string; title?: string; summary?: string; changes?: unknown[]; created?: boolean }
  const agent = p.tag.agentId ? agentOfProject(app, p.projectId, p.tag.agentId) : null
  const st = proposalStore(app.admin.db).statusOf(p)
  // TES-931: closed without a person (a newer proposal, its run reverted) is cancelled, not rejected.
  const status: TaskStatus = st === 'pending' ? 'open' : st === 'applied' ? 'approved' : st === 'discarded' ? (closedReason(p.decision) ? 'cancelled' : 'rejected') : 'expired'
  // TES-456: a schema change: applying needs schema:write on every type (renames: admin), never content:write alone.
  const plan = schemaPlanOf(p)
  if (plan) {
    const { schemaPlan: _plan, ...shown } = p.result as Record<string, unknown>
    // TES-456 review: the impact (counts, sample ids, what would fail) only for viewers who could apply it, recomputed.
    if (isObj(shown.schema)) shown.schema = status === 'open' ? cardFor(app, access, plan, shown.schema as never) : withoutImpact(shown.schema as never)
    const asked = requestOf(p)
    return {
      id: `aiprop:${p.id}`, kind: 'ai_proposal', status, title: view.title || 'Schema change', summary: p.summary || view.summary || 'Schema change', createdAt: p.createdAt,
      requestedBy: asked ? { kind: 'user', id: asked.userId, label: `${asked.label} via ${agent?.name ?? p.tag.agentName ?? 'AI'}` } : { kind: 'agent', id: p.tag.agentId ?? null, label: agent?.name ?? p.tag.agentName ?? 'AI agent' },
      canDecide: status === 'open' && isPerson(access) && !schemaApplyBlock(access, plan),
      details: { proposalId: p.id, runId: p.runId, view: shown, expiresAt: p.expiresAt, decidedBy: p.decidedBy, decidedAt: p.decidedAt, decision: p.decision, run: runRef(app, access, p.runId) },
    }
  }
  return {
    id: `aiprop:${p.id}`, kind: 'ai_proposal', status, title: view.title || p.documentId, summary: p.summary || view.summary || `${view.created ? 'New' : 'Changed'} ${view.type ?? 'document'}`, createdAt: p.createdAt,
    requestedBy: { kind: 'agent', id: p.tag.agentId ?? null, label: agent?.name ?? p.tag.agentName ?? 'AI agent' },
    document: { id: p.documentId, type: view.type ?? '', dataset: p.dataset, title: view.title || p.documentId },
    canDecide: status === 'open' && isPerson(access) && can(access, 'content:write', p.dataset, view.type),
    details: { proposalId: p.id, runId: p.runId, view, expiresAt: p.expiresAt, decidedBy: p.decidedBy, decidedAt: p.decidedAt, decision: p.decision, run: runRef(app, access, p.runId),
      // TES-771: the documents and images the diff names, as this viewer may see them (titles, image URLs).
      refs: diffRefs(app, access, p.dataset, (view.changes ?? []).flatMap((c) => (isObj(c) ? [c.before, c.after] : []))),
      agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null },
  }
}
/** A proposal's content is shown to readers of its document type only. */
function readsProposal(app: App, access: Access, p: StoredProposal): boolean {
  const type = isObj(p.result) ? (p.result as { type?: unknown }).type : null
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, p.dataset)
  if (!ds) return false
  if (namesHidden(app, { project, ds, access }, p.result)) return false // TES-556
  return typeof type === 'string' ? app.content.canReadType({ project, ds, access }, type, 'private') : !limitsReads(access)
}
/** TES-456 review: a schema change an assistant conversation sent to Tasks (who asked), or null. */
function requestOf(p: StoredProposal): { userId: string; label: string } | null {
  const r = p.source === 'conversation' && isObj(p.result) ? (p.result as { requested?: unknown }).requested : null
  return isObj(r) && typeof r.userId === 'string' ? { userId: r.userId, label: String(r.label ?? 'A member') } : null
}
/** Runs' proposals need the agents module; schema changes sent from the assistant need the AI module only. */
const proposalVisible = (app: App, p: StoredProposal) => (p.source === 'run' ? moduleEnabled(app, 'agents', p.projectId) : !!requestOf(p) && moduleEnabled(app, 'ai', p.projectId))
function aiProposalTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (agentTokenOf(access)) return []
  const view = filter.status ?? 'open'
  const ids = [
    ...(moduleEnabled(app, 'agents', access.projectId) ? app.admin.db.prepare("SELECT id FROM ai_proposals WHERE project_id = ? AND source = 'run' ORDER BY created_at DESC LIMIT 200").all(access.projectId) as { id: string }[] : []),
    ...(moduleEnabled(app, 'ai', access.projectId) ? app.admin.db.prepare("SELECT id FROM ai_proposals WHERE project_id = ? AND source = 'conversation' AND idempotency_key LIKE 'request:%' ORDER BY created_at DESC LIMIT 200").all(access.projectId) as { id: string }[] : []),
  ]
  const rows = ids.map((r) => proposalStore(app.admin.db).get(r.id)).filter((p): p is StoredProposal => !!p && proposalVisible(app, p))
  return rows.filter((p) => (!filter.dataset || p.dataset === filter.dataset) && can(access, 'content:read', p.dataset) && readsProposal(app, access, p))
    .map((p) => aiProposalTask(app, access, p)).filter((t) => view === 'all' || (view === 'open') === (t.status === 'open'))
}
function aiProposalOf(app: App, access: Access, id: string, ref: string): StoredProposal {
  const p = proposalStore(app.admin.db).get(ref)
  if (!p || (p.source !== 'run' && !requestOf(p)) || p.projectId !== access.projectId || !proposalVisible(app, p) || agentTokenOf(access) || !can(access, 'content:read', p.dataset) || !readsProposal(app, access, p)) {
    throw taskNotFound(id)
  }
  return p
}
async function decideAiProposal(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Promise<Task> {
  const p = aiProposalOf(app, access, id, ref)
  if (d.decision === 'cancel') throw badRequest('A proposal is approved (applied to the draft) or rejected (discarded)')
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Applying or discarding an AI agent\'s proposal needs a person signed in to the Studio', { hint: 'Ask a person (Studio → Inbox)' })
  const store = proposalStore(app.admin.db)
  if (store.statusOf(p) !== 'pending') throw new SepareError(409, 'task_closed', closedReason(p.decision) ?? `This proposal is ${store.statusOf(p)}`, { ...(p.decision?.replacedBy ? { details: { replacedBy: `aiprop:${p.decision.replacedBy}` } } : {}), hint: p.decision?.replacedBy ? 'Decide the newer proposal' : 'Nothing to do' })
  const type = isObj(p.result) && typeof (p.result as { type?: unknown }).type === 'string' ? String((p.result as { type: string }).type) : undefined
  const plan = schemaPlanOf(p)
  // TES-456: a schema change needs schema:write on every type (a rename: admin) to apply or discard.
  if (plan) { const block = schemaApplyBlock(access, plan); if (block) throw block } else assertCan(access, 'content:write', p.dataset, type)
  // TES-771: which fields, with which edited values; the reason (comment) the agent reads, offered as an instruction.
  const sel = readSelection(p, d, !!plan)
  const reason = d.comment?.trim() ? String(d.comment).trim().slice(0, 500) : null
  const learn = wantsLearn(d)
  const title = isObj(p.result) && typeof (p.result as { title?: unknown }).title === 'string' ? String((p.result as { title: string }).title) : p.documentId
  const lesson = { agentId: p.tag.agentId ?? null, reason: reason ?? '', about: `${plan ? 'schema change' : 'change to'} ${title}`, runId: p.runId }
  if (learn) learnFromRejection(app, access, lesson, true)
  const by = principalKey(access.principal)
  if (d.decision === 'reject') {
    if (!store.transition(p.id, 'pending', 'discarded', by)) throw taskClosed('This proposal was decided already')
    const instructionId = learn ? learnFromRejection(app, access, lesson, false) : null
    if (reason || instructionId) store.setDecision(p.id, { ...(reason ? { reason } : {}), ...(instructionId ? { instructionId } : {}) })
    app.activity.record({ action: 'ai.proposal_discarded', category: 'agents', projectId: p.projectId, dataset: p.dataset, actor: access, target: plan ? { type: 'schema', id: type ?? p.documentId } : { type: 'document', id: p.documentId },
      details: { proposalId: p.id, runId: p.runId, ...(reason ? { reason } : {}), ...(instructionId ? { instructionId } : {}) } })
    return aiProposalTask(app, access, store.get(p.id)!)
  }
  if (plan) {
    if (!store.transition(p.id, 'pending', 'applied', by)) throw taskClosed('This proposal was decided already')
    const force = isObj(d.input) && (d.input as { force?: unknown }).force === true
    let r: Awaited<ReturnType<typeof applySchemaProposal>>
    try { r = await applySchemaProposal(app, access, plan, { force }) } catch (e) { store.transition(p.id, 'applied', 'pending'); throw e }
    if (reason) store.setDecision(p.id, { reason })
    app.activity.record({ action: 'ai.proposal_applied', category: 'agents', projectId: p.projectId, dataset: p.dataset, actor: access, target: { type: 'schema', id: type ?? p.documentId },
      details: { proposalId: p.id, runId: p.runId, schemaVersion: r.saved.version, types: r.types, renames: r.renamed } })
    return aiProposalTask(app, access, store.get(p.id)!)
  }
  const project = app.project(p.projectId)
  const ds = app.admin.dataset(project.id, p.dataset)
  if (!ds) throw new SepareError(404, 'not_found', `Dataset ${p.dataset} not found`, { hint: 'The proposal\'s dataset was deleted: reject the task' })
  const ctx: Ctx = { project, ds, access }
  // TES-771: the AI writes the fields the person kept as proposed; the fields the person edited are the person's own
  // write after it (the history and the AI stamp say a person wrote them). Both are checked together first.
  const all = proposalPaths(p)
  const keep = sel.keep ?? all
  const edited = sel.edits ? Object.keys(sel.edits) : []
  const aiActions = (sel.keep || edited.length ? keptFields(p.actions, new Set(keep.filter((k) => !edited.includes(k)))) : p.actions)
    .filter((a) => { const x = a as { actionType?: string; patch?: Record<string, unknown> }; return x.actionType !== 'edit' || Object.keys(x.patch ?? {}).length > 0 })
  const personEdit = edited.length ? [{ actionType: 'edit', id: p.documentId, patch: {
    ...(edited.some((k) => sel.edits![k] !== null) ? { set: Object.fromEntries(edited.filter((k) => sel.edits![k] !== null).map((k) => [k, sel.edits![k]])) } : {}),
    ...(edited.some((k) => sel.edits![k] === null) ? { unset: edited.filter((k) => sel.edits![k] === null) } : {}),
  } } as Action] : []
  if (personEdit.length) app.content.actions(ctx, [...aiActions, ...personEdit], { dryRun: true, strict: false })
  if (!store.transition(p.id, 'pending', 'applied', by)) throw taskClosed('This proposal was decided already')
  try {
    // TES-560: applying an AI agent's proposal is the person's approval of that change (isPerson checked above).
    if (aiActions.length) runApprovedBy({ userId: (access.principal as { user: { id: string } }).user.id, tag: p.tag, heldAt: p.createdAt }, () => app.content.actions(ctx, aiActions, { strict: false, agent: p.tag }))
  } catch (e) { store.transition(p.id, 'applied', 'pending'); throw e }
  if (personEdit.length) app.content.actions(ctx, personEdit, { strict: false })
  const skipped = all.filter((k) => !keep.includes(k))
  const decision = { ...(sel.keep ? { appliedPaths: keep, skippedPaths: skipped } : {}), ...(edited.length ? { editedPaths: edited } : {}), ...(reason ? { reason } : {}) }
  if (Object.keys(decision).length) store.setDecision(p.id, decision)
  app.activity.record({ action: 'ai.proposal_applied', category: 'agents', projectId: p.projectId, dataset: p.dataset, actor: access, target: { type: 'document', id: p.documentId }, changes: keep,
    summary: `Applied an AI agent's proposal to the draft of ${title}${skipped.length ? ` (${keep.length} of ${all.length} fields)` : ''}${edited.length ? `, ${edited.length} edited by the reviewer` : ''}`,
    details: { proposalId: p.id, runId: p.runId, ...decision } })
  return aiProposalTask(app, access, store.get(p.id)!)
}

// ---------------------------------------------------------------- list, get, decide
/** TES-779: the search and the filters of the list header (after the access checks: they only narrow what the caller sees). */
function matches(t: Task, f: TaskFilter): boolean {
  if (f.type?.length && (!t.document || !f.type.includes(t.document.type))) return false
  if (f.requestedBy?.length && (!t.requestedBy?.id || !f.requestedBy.includes(t.requestedBy.id))) return false
  if (f.olderThanDays !== undefined && Date.parse(t.createdAt) > Date.now() - f.olderThanDays * 864e5) return false
  const q = f.q?.trim().toLowerCase()
  if (q && ![t.title, t.summary, t.requestedBy?.label, t.document?.title, t.document?.id].some((x) => x?.toLowerCase().includes(q))) return false
  return true
}

export function listTasks(app: App, access: Access, filter: TaskFilter = {}): { tasks: Task[]; open: number } & Partial<PageInfo> {
  if (filter.status && !TASK_VIEWS.includes(filter.status)) throw badRequest(`status must be one of ${TASK_VIEWS.join(', ')}`)
  for (const k of filter.kind ?? []) if (!TASK_KINDS.includes(k)) throw badRequest(`kind must be one of ${TASK_KINDS.join(', ')}`)
  if (filter.olderThanDays !== undefined && (!Number.isInteger(filter.olderThanDays) || filter.olderThanDays < 0 || filter.olderThanDays > 3650)) throw badRequest('olderThanDays must be a whole number of days between 0 and 3650', undefined, 'olderThanDays=7 lists the tasks that have waited a week or longer')
  if (filter.dataset && !app.admin.dataset(access.projectId, filter.dataset)) throw new SepareError(404, 'not_found', `Dataset ${filter.dataset} not found`, { hint: 'Leave dataset out, or pass one of the project\'s datasets (get_project_context lists them)' })
  const want = (k: TaskKind) => !filter.kind?.length || filter.kind.includes(k)
  const tasks = [
    ...(want('draft_review') ? reviewTasks(app, access, filter) : []),
    ...(want('tool_call') ? callTasks(app, access, filter) : []),
    ...(want('automation_step') ? stepTasks(app, access, filter) : []),
    ...(want('schedule_failed') ? scheduleTasks(app, access, filter) : []),
    ...(want('ai_call') ? aiCallTasks(app, access, filter) : []), // TES-551 (M2)
    ...(want('ai_proposal') ? aiProposalTasks(app, access, filter) : []),
    ...(want('ai_instruction') ? instructionTasks(app, access, filter) : []), // TES-771
  ].filter((t) => (!filter.documentId || t.document?.id === filter.documentId) && matches(t, filter)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  const limit = filter.limit ?? 100
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw badRequest('limit must be an integer between 1 and 500')
  withApprovals(app, access, tasks)
  const open = filter.status === 'open' || !filter.status ? tasks.length : tasks.filter((t) => t.status === 'open').length
  const shown = (rows: Task[]) => (filter.full ? rows : rows.map(shortTask))
  if (filter.page) {
    const { rows, ...info } = pageArray(tasks, filter.page, { time: (t) => t.createdAt, kind: (t) => t.kind, status: (t) => t.status, title: (t) => t.title })
    return { tasks: shown(rows), open, ...info }
  }
  return { tasks: shown(tasks.slice(0, limit)), open }
}

/**
 * 0.121: a task in a list: its record without the parts that describe it for a person deciding it (a held call's
 * approval preview, an AI proposal's view, the values an agent changed in a draft). They are the largest part of a list; GET …/tasks/:id and full: true have them.
 */
const LIST_OMIT = ['preview', 'view', 'refs', 'changes']
function shortTask(t: Task): Task {
  if (!LIST_OMIT.some((k) => k in t.details) && !isObj(t.details.args)) return t
  return { ...t, details: Object.fromEntries(Object.entries(t.details).filter(([k]) => !LIST_OMIT.includes(k)).map(([k, v]) => [k, k === 'args' && isObj(v) ? redact(v) : v])) }
}

/** Open tasks the caller may decide (the Studio badge). */
export function openTaskCount(app: App, access: Access): number {
  return listTasks(app, access, { status: 'open', limit: 500 }).tasks.filter((t) => t.canDecide).length
}

function parseId(id: string): { kind: TaskKind; ref: string; dataset?: string } {
  const m = /^(review|call|step|schedule|aicall|aiprop|aiinstr):(.+)$/.exec(String(id ?? ''))
  if (!m) throw new SepareError(404, 'not_found', `Task ${id} not found`, { hint: 'Task ids look like review:<dataset>:<documentId>, call:<id>, step:<id>, schedule:<id>, aicall:<id>, aiprop:<id> or aiinstr:<id>; list_tasks lists them' })
  if (m[1] === 'aiinstr') return { kind: 'ai_instruction', ref: m[2] }
  if (m[1] === 'schedule') return { kind: 'schedule_failed', ref: m[2] }
  if (m[1] === 'aicall') return { kind: 'ai_call', ref: m[2] }
  if (m[1] === 'aiprop') return { kind: 'ai_proposal', ref: m[2] }
  if (m[1] === 'review') {
    const i = m[2].indexOf(':')
    if (i < 1) throw taskNotFound(id)
    return { kind: 'draft_review', dataset: m[2].slice(0, i), ref: m[2].slice(i + 1) }
  }
  return { kind: m[1] === 'call' ? 'tool_call' : 'automation_step', ref: m[2] }
}

/** TES-528: the failed schedule behind a task, with its dataset context, or 404 when the caller may not see it. */
function failedSchedule(app: App, access: Access, id: string, ref: string): { ctx: Ctx; task: Task } {
  const s = releases(app).store.schedule(ref)
  const project = app.project(access.projectId)
  const ds = s && s.projectId === project.id ? app.admin.datasets(project.id).find((d) => d.id === s.datasetId) : undefined
  const missing = () => new SepareError(404, 'not_found', `Task ${id} not found`, { hint: 'The schedule ran, was moved or was cancelled; list_tasks lists the open ones' })
  if (!s || !ds || s.state !== 'failed' || !inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) throw missing()
  const ctx: Ctx = { project, ds, access }
  if (!releases(app).listSchedules(ctx, { documentId: s.documentId, states: ['failed'] }).some((x) => x.id === s.id)) throw missing()
  const raw = app.store.load(ds)
  return { ctx, task: scheduleTask(app, access, ds.name, s, raw.get(`drafts.${s.documentId}`), raw.get(s.documentId), app.schemas.get(project.id), project.settings.i18n.defaultLanguage) }
}

export function getTask(app: App, access: Access, id: string): Task {
  const t = getTaskRaw(app, access, id)
  withApprovals(app, access, [t])
  return t
}

/** TES-771: the approval rules' state of open tasks (in place; one read of the rules for the list). */
function withApprovals(app: App, access: Access, tasks: Task[]): void {
  const rules = approvalSettings(app, access.projectId).rules
  if (!rules.length) return
  for (const t of tasks) {
    const a = approvalOf(app, access, t, rules)
    if (a) t.approval = a
    const p = t.publish ? approvalOf(app, access, t, rules, 'publish') : null
    if (p) t.publish!.approval = p
  }
}

function getTaskRaw(app: App, access: Access, id: string): Task {
  const p = parseId(id)
  if (p.kind === 'schedule_failed') return failedSchedule(app, access, id, p.ref).task
  if (p.kind === 'ai_call') return aiCallTask(app, access, aiCallOf(app, access, id, p.ref))
  if (p.kind === 'ai_proposal') return aiProposalTask(app, access, aiProposalOf(app, access, id, p.ref))
  if (p.kind === 'ai_instruction') return getInstructionTask(app, access, instructionOf(app, access, id, p.ref, taskNotFound))
  if (p.kind === 'automation_step') {
    if (!moduleEnabled(app, 'automations', access.projectId)) throw taskNotFound(id)
    const project = app.project(access.projectId)
    const ds = app.dataset(project)
    const t = automations(app).getTask({ project, ds, access }, p.ref) as AutomationTask & { canDecide?: boolean }
    return stepTask(t, stepRefs(app, access)(t))
  }
  if (p.kind === 'tool_call') {
    const r = agents(app).credentials.approval(p.ref)
    const own = credentialIdOf(access)
    if (!r || r.projectId !== access.projectId || (own && r.credential.id !== own) || !can(access, 'content:read') || !callVisible(app, access, r)) throw taskNotFound(id)
    return callTask(app, access, r)
  }
  const t = getReview(app, access, p.dataset!, p.ref)
  if (!t) throw reviewGone(id)
  return t
}
const reviewGone = (id: string) => new SepareError(404, 'not_found', `Task ${id} not found`, { hint: 'The draft was decided, published or discarded, the agent\'s change was undone, or it is outside your access' })

/** TES-796: what a decision does to a task of each kind, as the dry run says it. */
const OUTCOME: Record<Exclude<TaskKind, 'draft_review'>, Record<'approve' | 'reject' | 'cancel', string>> = {
  tool_call: { approve: 'The tool call runs now, as the agent', reject: 'The tool call is refused', cancel: 'Your request is withdrawn' },
  automation_step: { approve: 'The automation run continues', reject: 'The automation run takes the rejected path', cancel: '' },
  schedule_failed: { approve: '', reject: 'The schedule is cancelled', cancel: 'The schedule is cancelled' },
  ai_call: { approve: 'The held call runs and the agent goes on', reject: 'The call is refused and the agent goes on without it', cancel: '' },
  ai_proposal: { approve: 'The proposal is applied to the draft', reject: 'The proposal is discarded', cancel: '' },
  ai_instruction: { approve: 'The instruction is accepted: AI calls read it from now on', reject: 'The proposed instruction is deleted', cancel: '' },
}

/**
 * TES-796: the dry run of a decision: the task as it is now and what the decision would do, or the error the decision
 * would answer (not found, closed, the wrong decision for the kind, a person needed, a missing permission). Nothing
 * changes. The decision itself checks again (the task may move in between).
 */
export function checkTaskDecision(app: App, access: Access, id: string, d: TaskDecisionInput): { task: Task; outcome: string } {
  if (!d || !TASK_DECISIONS.includes(d.decision)) throw badRequest(DECISION_WORDS)
  const p = parseId(id)
  const task = getTask(app, access, id)
  if (task.status !== 'open') throw taskClosed(`This task is ${task.status}`)
  if (!(p.kind === 'tool_call' && d.decision !== 'approve')) assertWritable(app.admin, access.projectId)
  if (p.kind === 'draft_review') {
    onlyForAi(p.kind, d)
    const { outcome } = checkReview(app, access, p.dataset!, p.ref, d, () => reviewGone(id))
    return { task, outcome: d.decision === 'approve' || d.decision === 'publish' ? gateOutcome(app, access, task, d, outcome) : outcome }
  }
  if (d.decision === 'publish') throw notPublishable(p.kind)
  let outcome = OUTCOME[p.kind][d.decision]
  if (!outcome) {
    throw new SepareError(400, 'bad_request', `A task of kind ${p.kind} cannot be ${d.decision === 'cancel' ? 'cancelled' : d.decision === 'approve' ? 'approved' : 'rejected'}`, {
      hint: p.kind === 'schedule_failed' ? 'Reject it to cancel the schedule, or move it with reschedule_calendar_entry' : d.decision === 'cancel' ? 'Approve or reject it' : 'Reject or cancel it',
    })
  }
  if (d.decision === 'cancel') {
    if (p.kind === 'tool_call' && credentialIdOf(access) !== (task.requestedBy?.id ?? null)) throw new SepareError(403, 'forbidden', 'Only the agent that asked can cancel its request', { hint: 'People reject it instead' })
    return { task, outcome }
  }
  if ((p.kind === 'tool_call' || p.kind === 'ai_call' || p.kind === 'ai_proposal') && !isPerson(access)) {
    throw new SepareError(403, 'human_required', 'Approving or rejecting this task needs a person signed in to the Studio', { hint: 'Agents and API tokens cannot decide it; ask a person (Studio → Inbox)' })
  }
  // TES-771: the selection, the edits and learn are checked as the decision checks them.
  if (p.kind === 'ai_proposal') {
    const prop = proposalStore(app.admin.db).get(p.ref)!
    readSelection(prop, d, !!schemaPlanOf(prop))
    wantsLearn(d)
  } else if (p.kind === 'ai_call') {
    if (d.fields !== undefined || d.values !== undefined) throw badRequest('fields and values are for proposals: a held call runs exactly its arguments or not at all', undefined, 'Approve or reject it; to change what it does, reject it with a reason')
    wantsLearn(d)
    if (d.decision === 'approve') assertPublishOrder(app, runApprovals(app.admin.db).get(p.ref)!)
  } else if (p.kind === 'ai_instruction') {
    if (d.decision === 'approve' && !isPerson(access)) throw new SepareError(403, 'ai_proposal_needs_person', 'Only a person accepts a proposed instruction: an agent or a token cannot', { hint: 'Accept it in the Studio (Inbox › All tasks › AI proposals); an agent may reject it' })
    if (d.fields !== undefined || d.learn !== undefined) throw badRequest('fields and learn are for AI proposals', undefined, 'Edit a proposed instruction with values: { "title": "…", "body": "…" }')
    return { task, outcome: d.decision === 'approve' ? gateOutcome(app, access, task, d, outcome) : outcome }
  } else onlyForAi(p.kind, d)
  if (!task.canDecide) throw new SepareError(403, 'forbidden', `You may not ${d.decision} this task`, { hint: 'list_tasks shows canDecide for each task; ask someone whose role may decide it' })
  if (d.decision === 'approve') outcome = gateOutcome(app, access, task, d, outcome)
  return { task, outcome }
}

const notPublishable = (kind: TaskKind) => new SepareError(400, 'bad_request', `A task of kind ${kind} cannot be published`, { hint: 'publish is for draft reviews (review:<dataset>:<id>); approve or reject this one' })
function onlyForAi(kind: TaskKind, d: TaskDecisionInput) {
  if (d.fields !== undefined || d.values !== undefined || (d.learn !== undefined && d.learn !== false)) throw badRequest(`fields, values and learn are for AI proposals and held AI calls, not ${kind}`, undefined, 'Leave them out')
}

/** TES-771: what an approval does under the approval rules (throws when the caller may not approve). */
function gateOutcome(app: App, access: Access, task: Task, d: TaskDecisionInput, outcome: string): string {
  const g = approvalGate(app, access, task, d.comment ?? null, true, d.decision === 'publish' ? 'publish' : 'approve')
  return g.outcome === 'recorded' && g.approval ? recorded(g.approval.need, g.approval.by.length + 1) : outcome
}
const recorded = (need: number, have: number) => `Your approval is recorded (${have} of ${need}); the task waits for ${need - have} more`

/**
 * Decide one task. Draft reviews: approve keeps the agent's change in the draft, reject undoes it (content:write),
 * publish publishes the draft (content:publish; ./draft-review.ts). Tool calls:
 * a person who may run the tool approves (it runs now, as the agent) or rejects; the requesting agent may cancel.
 * Automation steps: the automation's assignees (and agents when the step allows them).
 */
export async function decideTask(app: App, access: Access, id: string, d: TaskDecisionInput): Promise<Task> {
  if (!d || !TASK_DECISIONS.includes(d.decision)) throw badRequest(DECISION_WORDS)
  // TES-771: approval rules. An approval that does not complete what the rules ask is recorded and the task stays open.
  const gated = d.decision === 'publish' ? 'publish' : 'approve'
  if ((d.decision === 'approve' || d.decision === 'publish') && approvalSettings(app, access.projectId).rules.length) {
    const open = getTask(app, access, id)
    const approval = gated === 'publish' ? open.publish?.approval : open.approval
    if (open.status === 'open' && approval) {
      if (open.kind === 'draft_review') checkTaskDecision(app, access, id, d) // the permission, the revision and the draft's problems
      else if (!open.canDecide && open.kind !== 'automation_step') throw new SepareError(403, 'forbidden', 'You may not approve this task', { hint: 'list_tasks shows canDecide for each task; ask someone whose role may decide it' })
      assertWritable(app.admin, access.projectId)
      const g = approvalGate(app, access, open, d.comment ?? null, false, gated)
      if (g.outcome === 'recorded') {
        app.activity.record({ action: 'task.approval_recorded', projectId: access.projectId, dataset: open.document?.dataset ?? null, actor: access, target: { type: 'task', id, label: open.title },
          details: { kind: open.kind, ...(open.kind === 'draft_review' ? { decision: d.decision } : {}), have: g.approval!.by.length, need: g.approval!.need, rules: g.approval!.rules, ...(d.comment ? { comment: String(d.comment).slice(0, 500) } : {}) } })
        return { ...getTask(app, access, id), outcome: recorded(g.approval!.need, g.approval!.by.length) }
      }
    }
  }
  const t = await decideTaskNow(app, access, id, d)
  if (t.status !== 'open') clearApprovals(app, access.projectId, id)
  return t
}

async function decideTaskNow(app: App, access: Access, id: string, d: TaskDecisionInput): Promise<Task> {
  const p = parseId(id)
  // An archived project is read-only: only rejecting or cancelling an agent's tool call (taking work away) goes through.
  if (!(p.kind === 'tool_call' && d.decision !== 'approve')) assertWritable(app.admin, access.projectId)
  if (p.kind !== 'draft_review' && d.decision === 'publish') throw notPublishable(p.kind)
  if (p.kind === 'ai_call') return decideAiCall(app, access, id, p.ref, d) // TES-551 (M2)
  if (p.kind === 'ai_proposal') return decideAiProposal(app, access, id, p.ref, d)
  if (p.kind === 'ai_instruction') return decideInstruction(app, access, id, instructionOf(app, access, id, p.ref, taskNotFound), d, taskNotFound) // TES-771
  onlyForAi(p.kind, d)
  if (p.kind === 'draft_review') return decideReview(app, access, p.dataset!, p.ref, d, () => reviewGone(id))
  if (p.kind === 'schedule_failed') {
    // TES-528: a failed schedule is moved (reschedule_document, the calendar) or given up: reject or cancel cancels it.
    if (d.decision === 'approve') throw new SepareError(400, 'bad_request', 'A failed schedule is not approved: move it to a new time, or reject it to cancel the schedule', { hint: 'Move it to a new time in the calendar (reschedule_calendar_entry with entry "schedule:<id>"), or reject it and make a new one with schedule_document' })
    const { ctx, task } = failedSchedule(app, access, id, p.ref)
    releases(app).cancelSchedule(ctx, p.ref)
    return { ...task, status: 'cancelled', canDecide: false }
  }
  if (p.kind === 'tool_call') {
    const store = agents(app).credentials
    const r = store.approval(p.ref)
    if (!r || r.projectId !== access.projectId || !callVisible(app, access, r)) throw taskNotFound(id)
    if (r.status !== 'pending') throw new SepareError(409, 'task_closed', `This request is ${r.status}`, { hint: 'Nothing to do; list_tasks with status "closed" shows the outcome' })
    if (d.decision === 'cancel') {
      if (credentialIdOf(access) !== r.credential.id) throw new SepareError(403, 'forbidden', 'Only the agent that asked can cancel its request', { hint: 'People reject it instead' })
      if (!store.decide(r.id, 'cancelled', null)) throw taskClosed('This request was decided already')
      return callTask(app, access, store.approval(r.id)!)
    }
    if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Approving or rejecting an agent\'s tool call needs a person signed in to the Studio', { hint: 'Agents and API tokens cannot decide tool calls; ask a person (Studio → Inbox)' })
    const user = (access.principal as { user: { id: string } }).user
    // The approver must be allowed to do the same thing themselves; approvals never grant more than people have.
    const perm = toolPerm(app, r)
    const ds = typeof r.args.dataset === 'string' ? r.args.dataset : undefined
    if (!can(access, perm, ds, typeof r.args.type === 'string' ? r.args.type : undefined) || !callArgsVisible(app, access, r)) throw forbidden(perm)
    if (d.decision === 'reject') {
      if (!store.decide(r.id, 'rejected', user.id, d.comment ? { reason: String(d.comment).slice(0, 500) } : undefined)) throw taskClosed('This request was decided already')
      app.activity.record({ action: 'agent_approval.rejected', projectId: access.projectId, actor: access, target: { type: 'approval', id: r.id }, details: { tool: r.tool, agent: r.credential.label } })
      return callTask(app, access, store.approval(r.id)!)
    }
    if (!store.decide(r.id, 'approved', user.id)) throw taskClosed('This request was decided already')
    const res = await runApprovedCall(app, r, access)
    store.setResult(r.id, res.error || res.unknownTool ? 'failed' : 'approved', res.error ? { error: res.error } : res.unknownTool ? { error: { code: 'unknown_tool', message: `${r.tool} is no longer available` } } : res.result)
    app.activity.record({ action: res.error ? 'agent_approval.failed' : 'agent_approval.approved', projectId: access.projectId, actor: access, target: { type: 'approval', id: r.id }, details: { tool: r.tool, agent: r.credential.label, ...(res.error ? { error: res.error.code } : {}) } })
    return callTask(app, access, store.approval(r.id)!)
  }
  if (!moduleEnabled(app, 'automations', access.projectId)) throw taskNotFound(id)
  if (d.decision === 'cancel') throw badRequest('Automation approvals are approved or rejected')
  const project = app.project(access.projectId)
  const ds = app.dataset(project)
  // TES-560: a person who approves an automation's approval step about a document reviews that document's AI-written
  // content as it was when the step asked (in the run's dataset). An AI change after that is not covered: the document
  // stays unreviewed and a publish later in the run is refused. Before the decision: the run may publish next.
  if (d.decision === 'approve' && isStudioPerson(access)) {
    const open = automations(app).getTask({ project, ds, access }, p.ref)
    const runDs = open.runId ? automations(app).store.run(open.runId)?.dataset : undefined
    const docDs = runDs ? app.admin.dataset(project.id, runDs) : undefined
    if (open.status === 'open' && open.documentId && docDs) {
      const raw = app.store.load(docDs)
      const base = String(open.documentId).replace(/^drafts\./, '')
      const changedSince = [raw.get(`drafts.${base}`), raw.get(base)].some((v) => { const s = stampOf(v?._ai); return !!s && !s.reviewedAt && !atOrBefore(s.writtenAt, open.createdAt) })
      if (!changedSince) {
        try { app.content.actions({ project, ds: docDs, access }, [{ actionType: 'review', id: base }]) } catch (e) { if (!(e instanceof SepareError) || e.status >= 500) throw e }
      }
    }
  }
  const t = await automations(app).decide({ project, ds, access }, p.ref, { decision: d.decision === 'approve' ? 'approved' : 'rejected', ...(d.comment !== undefined ? { comment: d.comment } : {}), ...(d.input !== undefined ? { input: d.input } : {}) })
  return stepTask(t as AutomationTask & { canDecide?: boolean }, stepRefs(app, access)(t))
}

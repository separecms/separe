// Tasks of kind tool_call: an MCP tool call the agent policy holds for approval (agent_approvals): approve = run it.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, limitsReads, personOf } from '../auth/permissions.ts'
import { NOTE_TYPE, authorOf, isShared } from '../notes/model.ts' // TES-586
import type { Permission, User } from '../store/types.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { redact, redactWhole } from '../lib/redact.ts'
import { approvalGroups, runApprovedCall, toolPermission } from '../mcp/server.ts'
import { credentialFromRef } from '../mcp/credential.ts' // TES-583
import { callRuleFacts } from '../inbox/rules.ts'
import { agents } from './index.ts'
import type { ApprovalRequest } from './credentials.ts'
import { callPreview } from './call-preview.ts' // TES-699, TES-933
import { approverLimited, limitedApprover, callDocument, callSummary, callTitle, credentialIdOf, isPerson, namesHidden, taskClosed, taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource, type TaskStatus } from './task-types.ts'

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

/** TES-583: a limit on changes keeps a person from deciding the call; notes have rules of their own. */
const limitedOn = (app: App, access: Access, r: ApprovalRequest): boolean => limitedApprover(access, () => credentialFromRef(app, r.credential, r.projectId, r.organizationId)?.access(access.projectId)?.writeScopes) && personalNoteOwner(app, access, r) === undefined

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

function callTask(app: App, access: Access, r: ApprovalRequest): Task {
  const ds = typeof r.args.dataset === 'string' ? r.args.dataset : undefined
  const shown = callArgsVisible(app, access, r)
  const type = typeof r.args.type === 'string' ? r.args.type : undefined
  const args = redactWhole(r.args)
  // TES-699: what the call would do, in words (the tool, its strength, the arguments as labelled values).
  const preview = callPreview(app, r, shown ? r.args : null, access)
  // TES-890: what the approval rules look at besides the arguments: its groups and what it acts on.
  const rules = callRuleFacts(app, r.projectId, r.tool, approvalGroups(app, r), r.args)
  const hidden = `${preview?.title ?? r.tool} (details need read access to what it changes)`
  return {
    id: `call:${r.id}`, kind: 'tool_call', status: CALL_STATUS[r.status], title: callTitle(preview, r.tool), summary: shown ? callSummary(preview, r.summary) : hidden, createdAt: r.createdAt,
    requestedBy: { kind: r.credential.kind, id: r.credential.id, label: r.credential.label },
    ...callDocument(preview),
    // TES-450 (R3): the approver may do the same in the same type (a role that writes posts approves no memo).
    canDecide: r.status === 'pending' && isPerson(access) && shown && !limitedOn(app, access, r) && can(access, toolPerm(app, r), ds, type),
    details: shown ? { ...r, rules, args, result: r.result === null ? null : redact(r.result), ...(preview ? { preview } : {}) }
      : { ...r, args: null, result: null, summary: hidden, hidden: true, ...(preview ? { preview } : {}) },
  }
}

const toolPerm = (app: App, r: ApprovalRequest) => ((toolPermission(app, r)?.perm ?? 'admin') as Permission)

/** May this access decide the held call now (decideTask's own checks: a person who sees it and may do the same)? */
function mayDecideCall(app: App, access: Access, r: ApprovalRequest): boolean {
  const ds = typeof r.args.dataset === 'string' ? r.args.dataset : undefined
  return r.status === 'pending' && isPerson(access) && !limitedOn(app, access, r) && callVisible(app, access, r) && callArgsVisible(app, access, r) && can(access, toolPerm(app, r), ds, typeof r.args.type === 'string' ? r.args.type : undefined)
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

function getCallTask(app: App, access: Access, id: string, ref: string): Task {
  const r = agents(app).credentials.approval(ref)
  const own = credentialIdOf(access)
  if (!r || r.projectId !== access.projectId || (own && r.credential.id !== own) || !can(access, 'content:read') || !callVisible(app, access, r)) throw taskNotFound(id)
  return callTask(app, access, r)
}

async function decideCall(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Promise<Task> {
  const store = agents(app).credentials
  const r = store.approval(ref)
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
  if (limitedOn(app, access, r)) throw approverLimited()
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

export const TOOL_CALL_TASKS: TaskSource = {
  kind: 'tool_call', prefix: 'call', need: 'Agent call to approve',
  outcome: { approve: 'The tool call runs now, as the agent', reject: 'The tool call is refused', cancel: 'Your request is withdrawn' },
  needsPerson: true, whileArchived: ['reject', 'cancel', 'publish'],
  list: callTasks, get: getCallTask, decide: decideCall,
  check(_app, access, _ref, d, task) {
    if (d.decision === 'cancel' && credentialIdOf(access) !== (task.requestedBy?.id ?? null)) throw new SepareError(403, 'forbidden', 'Only the agent that asked can cancel its request', { hint: 'People reject it instead' })
  },
}

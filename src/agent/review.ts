// TES-771: the review inbox ("Needs you" in Tasks), the parts the AI task kinds use to decide AI work:
//   - partial approve and edit before approve of an AI proposal (which fields, which edited values; readSelection),
//   - the references and images a proposal's diff names, resolved for the viewer (diffRefs),
//   - a rejection's reason offered as a proposed instruction (learnFromRejection: the existing propose_instruction path),
//   - proposed instructions and memory as tasks (kind ai_instruction, id aiinstr:<id>): a project admin decides the
//     project's, dataset's and agents' proposals; each person decides the preferences proposed for them. Accepting needs
//     a person (403 ai_proposal_needs_person), as in Settings › AI › Instructions and Account › AI.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { documentTitle } from '../schema/title.ts'
import { moduleEnabled } from '../modules.ts'
import { signedAssetUrl } from '../media/private.ts'
import { listAgents } from '../ai/agents.ts'
import { agentTokenOf } from '../ai/custom-agents.ts'
import type { StoredProposal } from '../ai/proposals.ts'
import { instructionStore, type InstructionScope } from '../ai/instructions/service.ts'
import type { Instruction } from '../ai/instructions/model.ts'
import { acceptProposal, isPerson, needsPerson, proposeInstruction, rejectProposal } from '../ai/memory.ts'
import { taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource, type TaskStatus } from './task-types.ts'

// ---------------------------------------------------------------- partial approve, edit before approve

/** The fields a document proposal changes (the paths of its view; a new document's attributes). */
export function proposalPaths(p: StoredProposal): string[] {
  const changes = isObj(p.result) && Array.isArray((p.result as { changes?: unknown }).changes) ? (p.result as { changes: unknown[] }).changes : []
  const paths = changes.map((c) => (isObj(c) && typeof c.path === 'string' ? c.path : null)).filter((x): x is string => !!x)
  if (paths.length) return [...new Set(paths)]
  const out = new Set<string>()
  for (const a of p.actions as Record<string, unknown>[]) {
    if (a.actionType === 'edit' && isObj(a.patch)) {
      for (const k of Object.keys(isObj(a.patch.set) ? a.patch.set : {})) out.add(k)
      for (const k of Array.isArray(a.patch.unset) ? a.patch.unset : []) if (typeof k === 'string') out.add(k)
    }
    if (a.actionType === 'create' && isObj(a.attributes)) for (const k of Object.keys(a.attributes)) out.add(k)
  }
  return [...out]
}

export interface Selection {
  /** The fields to apply (all when null). */
  keep: string[] | null
  /** Fields the person changed before approving, with their values (null: clear the field). */
  edits: Record<string, unknown> | null
}

/**
 * The person's selection on an AI proposal: `fields` (the fields to apply; default all) and `values` (edited values of
 * some of them). A schema change applies as a whole. 400 with the proposal's fields in `details` when they do not match.
 */
export function readSelection(p: StoredProposal, d: TaskDecisionInput, schemaChange: boolean): Selection {
  const has = (x: unknown) => x !== undefined && x !== null
  if (!has(d.fields) && !has(d.values)) return { keep: null, edits: null }
  if (d.decision !== 'approve') throw badRequest('fields and values belong to an approval', undefined, 'Reject without them; the reason goes in comment')
  if (schemaChange) throw badRequest('A schema change applies as a whole', undefined, 'Leave fields and values out, or reject it and ask for a smaller change')
  const all = proposalPaths(p)
  const unknownOf = (list: string[]) => list.filter((x) => !all.includes(x))
  let keep: string[] | null = null
  if (has(d.fields)) {
    if (!Array.isArray(d.fields) || !d.fields.length || d.fields.some((x) => typeof x !== 'string') || unknownOf(d.fields as string[]).length) {
      throw new SepareError(400, 'bad_request', 'fields must list some of the proposal\'s fields', { details: { fields: all }, hint: `Send fields from: ${all.join(', ')}; reject the task to keep none` })
    }
    keep = [...new Set(d.fields as string[])]
  }
  let edits: Record<string, unknown> | null = null
  if (has(d.values)) {
    if (!isObj(d.values) || !Object.keys(d.values).length) throw badRequest('values must be an object of field paths and their edited values', undefined, `Send { "values": { "${all[0] ?? 'title'}": "…" } } with fields of the proposal`)
    const bad = unknownOf(Object.keys(d.values))
    if (bad.length) throw new SepareError(400, 'bad_request', `values names ${bad[0]}, which the proposal does not change`, { details: { fields: all }, hint: `Edit only fields of the proposal: ${all.join(', ')}` })
    const skipped = keep ? Object.keys(d.values).filter((k) => !keep!.includes(k)) : []
    if (skipped.length) throw new SepareError(400, 'bad_request', `values edits ${skipped[0]}, which fields leaves out`, { details: { fields: keep }, hint: 'Add the edited field to fields, or leave fields out to apply them all' })
    edits = { ...d.values }
  }
  if (keep && keep.length === all.length) keep = null
  return { keep, edits }
}

// ---------------------------------------------------------------- references and images in a diff

export interface DiffRef { title: string; type: string; url?: string }

function collectRefs(v: unknown, out: Set<string>, depth = 0) {
  if (out.size >= 40 || depth > 8 || !v || typeof v !== 'object') return
  if (Array.isArray(v)) { for (const x of v) collectRefs(x, out, depth + 1); return }
  const o = v as Record<string, unknown>
  if (typeof o._ref === 'string' && o._ref) out.add(o._ref.replace(/^drafts\./, ''))
  for (const x of Object.values(o)) collectRefs(x, out, depth + 1)
}

/**
 * The documents and images the values of a diff refer to, as the viewer may see them: a title and type, and an image
 * asset's URL (signed for a private dataset or file). What the viewer may not read is left out (the diff shows the id).
 */
export function diffRefs(app: App, access: Access, dataset: string, values: unknown[]): Record<string, DiffRef> {
  const ids = new Set<string>()
  for (const v of values) collectRefs(v, ids)
  if (!ids.size) return {}
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, dataset)
  if (!ds) return {}
  const ctx: Ctx = { project, ds, access }
  const view = app.content.viewFor(ctx, 'raw')
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const out: Record<string, DiffRef> = {}
  for (const id of ids) {
    const doc = view.byId(`drafts.${id}`) ?? view.byId(id)
    if (!doc) continue
    const type = String(doc._type)
    const isImage = type === 'separe.imageAsset'
    const title = documentTitle(schema.get(type), doc, locale) || (typeof doc.originalFilename === 'string' ? doc.originalFilename : '') || id
    let url: string | undefined
    if (isImage) {
      try { url = signedAssetUrl(app, ctx, id).url } catch { url = typeof doc.url === 'string' && ds.visibility !== 'private' && doc.private !== true ? doc.url : undefined }
    }
    out[id] = { title, type, ...(url ? { url } : {}) }
  }
  return out
}

/**
 * TES-772: a document's title as the viewer sees it (a run report's Changed and Waits for you): the draft's title or the
 * published one's, null when the document is gone or the viewer may not read it. One view per dataset, reused.
 */
export function titleReader(app: App, access: Access): (dataset: string, documentId: string) => string | null {
  const read = documentReader(app, access)
  return (dataset, documentId) => read(dataset, documentId)?.title || null
}

/** TES-933: a document as the viewer may name it: its title ('' when it has none) and type; null when it is gone or not theirs to read. */
export function documentReader(app: App, access: Access): (dataset: string, documentId: string) => { title: string; type: string } | null {
  const project = app.project(access.projectId)
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const views = new Map<string, ReturnType<App['content']['viewFor']> | null>()
  return (dataset, documentId) => {
    if (!views.has(dataset)) {
      const ds = app.admin.dataset(project.id, dataset)
      views.set(dataset, ds ? app.content.viewFor({ project, ds, access }, 'raw') : null)
    }
    const view = views.get(dataset)
    const id = documentId.startsWith('drafts.') ? documentId.slice(7) : documentId
    const doc = view ? (view.byId(`drafts.${id}`) ?? view.byId(id)) : null
    return doc ? { title: documentTitle(schema.get(String(doc._type)), doc, locale), type: String(doc._type) } : null
  }
}

// ---------------------------------------------------------------- a rejection's reason as a proposed instruction

/**
 * `learn`: the person offers the reason of a rejection as an instruction for the agent (a proposal, pending until an
 * admin accepts it: nothing applies on its own). An AI agent's work: the agent's level; a schema change the assistant
 * sent to Tasks: the project. Checked before the rejection (dryRun), saved after it.
 */
export function learnFromRejection(app: App, access: Access, o: { agentId: string | null; reason: string; about: string; runId: string | null }, dryRun: boolean): string | null {
  // TES-966: the assistant takes no instructions of its own, so what it should avoid is proposed for the project.
  const agent = o.agentId ? listAgents(app, access.projectId).find((a) => a.id === o.agentId && a.kind !== 'assistant') : null
  const title = `Avoid: ${o.about}`.slice(0, 80)
  const r = proposeInstruction(app, access, { level: agent ? 'agent' : 'project', ...(agent ? { agent: agent.slug } : {}), title, body: o.reason, reason: 'A person rejected this agent\'s work in the Inbox with this reason' },
    { surface: 'review', runId: o.runId }, { dryRun })
  return dryRun ? null : (r as { instruction?: { id?: string } }).instruction?.id ?? null
}

/** The learn input of a decision: true, or an object (reserved); anything else is a bad request. */
export function wantsLearn(d: TaskDecisionInput): boolean {
  if (d.learn === undefined || d.learn === null || d.learn === false) return false
  if (d.learn !== true) throw badRequest('learn must be true or false', undefined, 'learn: true offers the rejection\'s reason as a proposed instruction for the agent')
  if (d.decision !== 'reject') throw badRequest('learn belongs to a rejection', undefined, 'Reject with a comment (the reason) and learn: true')
  if (!d.comment?.trim()) throw badRequest('learn needs a reason in comment', undefined, 'Say in comment what the agent should do differently; it becomes the proposed instruction')
  return true
}

// ---------------------------------------------------------------- proposed instructions and memory

const LEVEL: Record<string, string> = { project: 'project', dataset: 'dataset', agent: 'agent', user: 'personal' }

/** The person whose memory (proposed preferences) the caller decides: a person's session or their assistant; not "see as". */
function memoryOwner(access: Access): string | null {
  const p = access.principal
  return p.kind === 'user' && !p.seeAs ? p.user.id : null
}

/** May the caller see and reject this proposed instruction (and, as a person, accept it)? */
function instructionReachable(access: Access, i: Instruction): boolean {
  if (i.status !== 'pending') return false
  if (i.level === 'user') return !!memoryOwner(access) && i.scopeId === memoryOwner(access)
  if (i.projectId !== access.projectId || !['project', 'dataset', 'agent'].includes(i.level)) return false
  return can(access, 'admin') && (i.level !== 'dataset' || inDatasetScope(access, i.dataset!))
}

const scopeOf = (i: Instruction): InstructionScope => i.level === 'user' ? { level: 'user', userId: i.scopeId }
  : i.level === 'dataset' ? { level: 'dataset', projectId: i.projectId!, dataset: i.dataset! }
  : i.level === 'agent' ? { level: 'agent', projectId: i.projectId!, agentId: i.agentId! } : { level: 'project', projectId: i.projectId! }

function instructionTask(app: App, access: Access, i: Instruction, status: TaskStatus = 'open'): Task {
  const agent = i.agentId ? listAgents(app, access.projectId).find((a) => a.id === i.agentId) : null
  const memory = i.level === 'user'
  const where = memory ? 'for you (your preferences)' : i.level === 'agent' ? `for ${agent?.name ?? 'an agent'}` : i.level === 'dataset' ? `for the ${i.dataset} dataset` : 'for the project'
  return {
    id: `aiinstr:${i.id}`, kind: 'ai_instruction', status, title: i.title || i.slug, summary: `A proposed ${memory ? 'preference' : 'instruction'} ${where}`,
    createdAt: i.proposal?.at ?? i.createdAt,
    requestedBy: { kind: i.proposal?.agent ? 'agent' : i.proposal?.by?.startsWith('user:') ? 'user' : 'token', id: i.proposal?.by ?? null, label: i.proposal?.byLabel ?? 'An agent' },
    canDecide: status === 'open' && isPerson(access),
    details: {
      instructionId: i.id, level: i.level, memory, levelLabel: LEVEL[i.level] ?? i.level, dataset: i.dataset, agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null,
      slug: i.slug, title: i.title, body: i.body, activation: i.activation, reason: i.proposal?.reason ?? null, via: i.proposal?.via ?? null, runId: i.proposal?.runId ?? null, expiresAt: i.expiresAt,
    },
  }
}

/** Open proposed instructions the caller decides (a decided one is active or deleted: no closed view). */
function instructionTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (filter.status === 'closed' || !moduleEnabled(app, 'ai', access.projectId) || agentTokenOf(access)) return []
  const store = instructionStore(app)
  const rows = [
    ...(can(access, 'admin') ? store.forProject(access.projectId, null).filter((i) => i.projectId === access.projectId) : []),
    ...(memoryOwner(access) ? store.ofUser(memoryOwner(access)!) : []),
  ]
  return rows.filter((i) => instructionReachable(access, i) && (!filter.dataset || i.level !== 'dataset' || i.dataset === filter.dataset)).map((i) => instructionTask(app, access, i))
}

function instructionOf(app: App, access: Access, id: string, ref: string, notFound: (id: string) => SepareError): Instruction {
  const i = moduleEnabled(app, 'ai', access.projectId) && !agentTokenOf(access) ? instructionStore(app).get(ref) : null
  if (!i || !instructionReachable(access, i)) throw notFound(id)
  return i
}

/**
 * Accept (approve, with the person's edits in `values`: title, body, description, activation, appliesTo, enabled,
 * expiresAt) or reject (with the reason in `comment`). Accepting needs a person; a project admin's token may reject.
 */
function decideInstruction(app: App, access: Access, id: string, i: Instruction, d: TaskDecisionInput, notFound: (id: string) => SepareError): Task {
  if (d.decision === 'cancel') throw badRequest('A proposed instruction is approved (accepted) or rejected (deleted)')
  if (d.fields !== undefined || d.learn !== undefined) throw badRequest('fields and learn are for AI proposals', undefined, 'Edit a proposed instruction with values: { "title": "…", "body": "…" }')
  const editor = { actor: access, principal: access.principal }
  const scope = scopeOf(i)
  if (d.decision === 'approve') {
    if (!isPerson(access)) throw needsPerson()
    acceptProposal(app, editor, scope, i.id, d.values ?? {})
    return instructionTask(app, access, instructionStore(app).get(i.id) ?? i, 'approved')
  }
  if (d.values !== undefined) throw badRequest('values belong to an approval', undefined, 'Reject with a reason in comment')
  if (i.level === 'user' && memoryOwner(access) !== i.scopeId) throw notFound(id)
  rejectProposal(app, editor, scope, i.id, d.comment)
  return instructionTask(app, access, i, 'rejected')
}

export const AI_INSTRUCTION_TASKS: TaskSource = {
  kind: 'ai_instruction', prefix: 'aiinstr', need: 'Proposed instruction to review',
  outcome: { approve: 'The instruction is accepted: AI calls read it from now on', reject: 'The proposed instruction is deleted', cancel: '' },
  forAi: true, ownPermissions: 'dry run',
  list: instructionTasks,
  get: (app, access, id, ref) => instructionTask(app, access, instructionOf(app, access, id, ref, taskNotFound)),
  decide: (app, access, id, ref, d) => decideInstruction(app, access, id, instructionOf(app, access, id, ref, taskNotFound), d, taskNotFound),
  check(_app, access, _ref, d) {
    if (d.decision === 'approve' && !isPerson(access)) throw new SepareError(403, 'ai_proposal_needs_person', 'Only a person accepts a proposed instruction: an agent or a token cannot', { hint: 'Accept it in the Studio (Inbox › All tasks › AI proposals); an agent may reject it' })
    if (d.fields !== undefined || d.learn !== undefined) throw badRequest('fields and learn are for AI proposals', undefined, 'Edit a proposed instruction with values: { "title": "…", "body": "…" }')
  },
}

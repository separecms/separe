// TES-763 (M3): the conflicts and gaps a knowledge build raises, as tasks (kind knowledge_issue, id kissue:<id>) in the
// one Tasks queue (src/agent/tasks.ts). A person who may write the base's dataset decides them:
//   conflict  approve with the value to keep (input { value } or { keep: <index of values> }, a note in comment): the
//             issue is resolved, and the resolution is saved as an instruction of the dataset (activation auto, for
//             the entry type), so every later build, and every other AI call writing entries, states that value.
//             Reject: the conflict is dismissed (the sources may differ; the build does not raise it again).
//   gap       approve, with an optional answer (input { note }): saved as an instruction the same way. Reject: dismissed.
// An agent may read them (list_tasks) but not decide them (human_required): the resolution is a person's judgement.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope, principalKey } from '../auth/permissions.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { createHash } from 'node:crypto'
import { moduleEnabled } from '../modules.ts'
import { documentTitle } from '../schema/title.ts'
import { saveInstruction } from '../ai/instructions/service.ts'
import type { Task, TaskDecisionInput, TaskFilter, TaskStatus } from '../agent/tasks.ts'
import { ENTRY_TYPE } from './model.ts'
import { projectKnowledgeSettings } from './bases.ts'
import { knowledgeStore, type IssueRecord, type IssueResolution } from './store.ts'

const STATUS: Record<IssueRecord['status'], TaskStatus> = { open: 'open', resolved: 'approved', dismissed: 'rejected', outdated: 'expired' }

/** A person in the Studio (not an agent acting for its user, not "see as"). */
const isPerson = (a: Access) => a.principal.kind === 'user' && !a.principal.agent && !a.principal.seeAs

const visible = (access: Access, i: IssueRecord) => i.projectId === access.projectId && inDatasetScope(access, i.dataset) && can(access, 'content:read', i.dataset, ENTRY_TYPE)
const mayDecide = (access: Access, i: IssueRecord) => i.status === 'open' && isPerson(access) && can(access, 'content:write', i.dataset, ENTRY_TYPE)

function baseName(app: App, projectId: string, base: string): string {
  return projectKnowledgeSettings(app, projectId).bases.find((b) => b.id === base)?.name ?? base
}

function issueTask(app: App, access: Access, i: IssueRecord, names: Map<string, string>): Task {
  if (!names.has(i.base)) names.set(i.base, baseName(app, i.projectId, i.base))
  const name = names.get(i.base)!
  const values = i.data.values ?? []
  const project = app.project(i.projectId)
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const views = new Map<string, ReturnType<App['content']['viewFor']> | null>()
  const docOf = (dataset: string, id: string) => {
    if (!views.has(dataset)) { const ds = app.admin.dataset(project.id, dataset); views.set(dataset, ds ? app.content.viewFor({ project, ds, access }, 'drafts') : null) }
    return views.get(dataset)?.byId(id) ?? null
  }
  /** A source as the caller may see it: its title and type (null when it is gone or outside the caller's access). */
  const named = <T extends { dataset: string; document: string }>(x: T) => { const d = docOf(x.dataset, x.document); return { ...x, title: d ? documentTitle(schema.get(String(d._type)), d, locale) || x.document : null, type: d ? String(d._type) : null } }
  let document: Task['document']
  const entry = i.entryId ? docOf(i.dataset, i.entryId) : null
  if (entry && i.entryId) document = { id: i.entryId, type: ENTRY_TYPE, dataset: i.dataset, title: documentTitle(schema.get(ENTRY_TYPE), entry, locale) || i.topic }
  return {
    id: `kissue:${i.id}`, kind: 'knowledge_issue', status: STATUS[i.status], title: i.title,
    summary: i.kind === 'conflict' ? `${values.length} sources of ${name} state different values for ${i.topic}: ${values.map((v) => v.value).join(' / ')}` : `${name}, ${i.topic}: ${i.data.question ?? 'the sources do not answer this'}`,
    createdAt: i.createdAt, requestedBy: { kind: 'knowledge_build', id: i.buildId, label: `Knowledge build of ${name}` },
    ...(document ? { document } : {}),
    canDecide: mayDecide(access, i),
    details: {
      issueId: i.id, issueKind: i.kind, base: i.base, baseName: name, dataset: i.dataset, topic: i.topic, entryId: i.entryId, buildId: i.buildId,
      fact: i.data.fact ?? null, values: values.map(named), question: i.data.question ?? null, sources: (i.data.sources ?? []).map(named),
      resolution: i.resolution, decidedBy: i.decidedBy, decidedAt: i.decidedAt,
    },
  }
}

/** The knowledge issues the caller may see (the knowledge module on; content:read in the base's dataset). */
export function knowledgeIssueTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (!moduleEnabled(app, 'knowledge', access.projectId)) return []
  const rows = knowledgeStore(app.admin.db).issues(access.projectId, { status: filter.status ?? 'open', limit: 500 })
  const names = new Map<string, string>()
  return rows.filter((i) => visible(access, i) && (!filter.dataset || i.dataset === filter.dataset)).map((i) => issueTask(app, access, i, names))
}

export function knowledgeIssueOf(app: App, access: Access, id: string, ref: string, notFound: (id: string) => SepareError): IssueRecord {
  const i = moduleEnabled(app, 'knowledge', access.projectId) ? knowledgeStore(app.admin.db).issue(ref) : null
  if (!i || !visible(access, i)) throw notFound(id)
  return i
}
export const getKnowledgeIssueTask = (app: App, access: Access, i: IssueRecord) => issueTask(app, access, i, new Map())

/** The value a conflict's approval keeps: input { value } (any text) or { keep: <index> }; a gap's optional { note }. */
function readDecision(i: IssueRecord, d: TaskDecisionInput): { value?: string; note?: string } {
  if (d.fields !== undefined || d.values !== undefined || (d.learn !== undefined && d.learn !== false)) throw badRequest('fields, values and learn are not for knowledge issues', undefined, 'Approve a conflict with input { "value": "…" } or { "keep": 0 }; a gap with input { "note": "…" } (optional)')
  if (d.decision === 'cancel') throw badRequest('A knowledge issue is approved (resolved) or rejected (dismissed)', undefined, 'Reject it to dismiss it')
  if (d.decision === 'reject') {
    if (d.input !== undefined) throw badRequest('input belongs to an approval', undefined, 'Reject with the reason in comment')
    return {}
  }
  const input = d.input === undefined ? {} : d.input
  if (!isObj(input)) throw badRequest('input must be an object', undefined, i.kind === 'conflict' ? 'input { "value": "125 characters" } or { "keep": 0 }' : 'input { "note": "…" }')
  const extra = Object.keys(input).filter((k) => !['value', 'keep', 'note'].includes(k))
  if (extra.length) throw badRequest(`Unknown input ${extra[0]} (value, keep, note)`)
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 2000) : undefined
  if (i.kind === 'gap') {
    if (input.value !== undefined || input.keep !== undefined) throw badRequest('A gap has no values to keep', undefined, 'Answer it with input { "note": "…" }, or approve it without input')
    return note ? { note } : {}
  }
  const values = i.data.values ?? []
  let value: string | undefined
  if (input.keep !== undefined) {
    if (!Number.isInteger(input.keep) || (input.keep as number) < 0 || (input.keep as number) >= values.length) throw badRequest(`keep must be the index of one of the ${values.length} values (0 to ${values.length - 1})`)
    value = values[input.keep as number].value
  }
  if (input.value !== undefined) {
    if (typeof input.value !== 'string' || !input.value.trim() || input.value.length > 300) throw badRequest('value must be the value to keep (1 to 300 characters)')
    if (value !== undefined && value !== input.value.trim()) throw badRequest('Give value or keep, not both')
    value = input.value.trim()
  }
  if (!value) throw new SepareError(400, 'knowledge_issue_value_required', 'Resolving a conflict needs the value to keep', { details: { values: values.map((v) => v.value) }, hint: 'Approve with input { "keep": <index of values> } or input { "value": "…" }; or reject it to dismiss the conflict' })
  return { value, ...(note ? { note } : {}) }
}

/** The checks of a decision (the dry run and the decision): a person who may write the dataset. */
export function checkIssueDecision(access: Access, i: IssueRecord, d: TaskDecisionInput): { value?: string; note?: string } {
  const r = readDecision(i, d)
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Resolving a knowledge issue needs a person signed in to the Studio', { hint: 'Agents and API tokens read knowledge issues; a person resolves them (Studio → Tasks)' })
  if (!can(access, 'content:write', i.dataset, ENTRY_TYPE)) throw new SepareError(403, 'forbidden', `Resolving a knowledge issue needs content:write in ${i.dataset}`, { hint: 'Ask someone who may write the knowledge base\'s dataset' })
  return r
}

const slugHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8)

/** The instruction a resolution saves: what later builds of the base, and other AI calls writing entries, follow. */
function instructionBody(i: IssueRecord, name: string, r: { value?: string; note?: string }): { title: string; body: string } {
  if (i.kind === 'conflict') {
    const others = (i.data.values ?? []).map((v) => v.value).filter((v) => v !== r.value)
    return {
      title: `Knowledge: ${i.data.fact ?? i.topic}`.slice(0, 80),
      body: [`When you write the knowledge entry "${i.topic}" of ${name}: the sources disagree about ${i.data.fact ?? 'a fact'}. A person decided: state ${r.value}${others.length ? `, not ${others.join(' or ')}` : ''}.`, r.note ? `Their note: ${r.note}` : ''].filter(Boolean).join('\n'),
    }
  }
  return { title: `Knowledge: ${i.data.question ?? i.topic}`.slice(0, 80), body: `When you write the knowledge entry "${i.topic}" of ${name}: the sources do not say this (${i.data.question ?? 'a gap'}). A person answered: ${r.note}` }
}

export function decideKnowledgeIssue(app: App, access: Access, id: string, i: IssueRecord, d: TaskDecisionInput, closed: (m: string) => SepareError): Task {
  if (i.status !== 'open') throw closed(`This knowledge issue is ${i.status}`)
  const r = checkIssueDecision(access, i, d)
  const store = knowledgeStore(app.admin.db)
  const by = principalKey(access.principal) ?? 'system'
  const name = baseName(app, i.projectId, i.base)
  if (d.decision === 'reject') {
    if (!store.decide(i.id, 'dismissed', by, d.comment?.trim() ? { reason: d.comment.trim().slice(0, 500) } : null)) throw closed('This knowledge issue was decided already')
    app.activity.record({ action: 'knowledge.issue_dismissed', projectId: i.projectId, dataset: i.dataset, actor: access, target: { type: 'knowledge_issue', id: i.id, label: i.title }, details: { base: i.base, kind: i.kind, topic: i.topic } })
    return issueTask(app, access, store.issue(i.id)!, new Map())
  }
  const res: IssueResolution = { ...(r.value ? { value: r.value } : {}), ...(r.note ? { note: r.note } : {}), ...(d.comment?.trim() ? { reason: d.comment.trim().slice(0, 500) } : {}) }
  if (r.value || r.note) {
    const text = instructionBody(i, name, r)
    const saved = saveInstruction(app, { actor: access, principal: access.principal }, { level: 'dataset', projectId: i.projectId, dataset: i.dataset }, {
      slug: `knowledge-${i.base.slice(0, 24).replace(/[^a-z0-9-]/g, '-')}-${slugHash(i.id)}`.replace(/-+/g, '-'), title: text.title, body: text.body,
      description: `A person's resolution of a knowledge issue of ${name} (${i.topic})`.slice(0, 280), activation: 'auto', appliesTo: { types: [ENTRY_TYPE] },
    }, null, {})
    const instructionId = (saved as { instruction?: { id?: string } }).instruction?.id
    if (instructionId) res.instructionId = instructionId
  }
  if (!store.decide(i.id, 'resolved', by, res)) throw closed('This knowledge issue was decided already')
  app.activity.record({ action: 'knowledge.issue_resolved', projectId: i.projectId, dataset: i.dataset, actor: access, target: { type: 'knowledge_issue', id: i.id, label: i.title },
    details: { base: i.base, kind: i.kind, topic: i.topic, ...(r.value ? { value: r.value } : {}), ...(res.instructionId ? { instructionId: res.instructionId } : {}) } })
  return issueTask(app, access, store.issue(i.id)!, new Map())
}

/** A resolved conflict is out of date when the sources no longer state any of the values the person did not keep. */
export function resolutionOutdated(i: IssueRecord, text: string): boolean {
  if (i.kind !== 'conflict' || !i.resolution?.value) return false
  const others = (i.data.values ?? []).map((v) => v.value).filter((v) => v !== i.resolution!.value)
  const t = text.toLowerCase()
  return others.length > 0 && !others.some((v) => t.includes(v.toLowerCase()))
}

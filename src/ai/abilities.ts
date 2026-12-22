// TES-935: what a custom agent can do alone, what it asks a person first and what it cannot do. One function for the
// Studio's form and agent page, the API and MCP (agent.abilities). Nothing here restates a rule: the tools are the ones
// its runs are offered (src/mcp/server.ts agentToolList with the access of its role and scope), and every answer is
// judgeCall (src/ai/runtime/decide.ts), the function that decides each call of a run, asked about the usual call of an
// action. So a list that says "Can" and a run that waits cannot both be true.
//
//   can      it does it alone: `notify` when it tells the person who started the run, `suggests` for changes it only proposes
//   asks     each call waits for a person
//   cannot   no tool of its own does it, its settings never allow it, or it only suggests changes
//
// `after` says what reading does to it later in a run (src/ai/runtime/taint.ts): `outside` after text from outside,
// `team` after private content of the project's members. Whoever starts a run can add ask-first entries of their own; a
// run lowered by its start (delegation, a replay, a goal's proposals) does less. Neither is known here.
import type { App } from '../server/context.ts'
import { can, type Access } from '../auth/permissions.ts'
import type { Tool } from '../mcp/registry.ts'
import { agentToolList, callPermissions, callRefusal } from '../mcp/server.ts'
import { covers, TOOL_GROUPS } from '../mcp/policy.ts'
import { privacyOf } from '../content/visibility.ts'
import { isNoteType } from '../notes/model.ts'
import type { AgentProfile } from './agents.ts'
import { trustOf } from './autonomy.ts'
import { deniedBy, judgeCall, runDecision } from './runtime/decide.ts'
import type { TaintLevel } from './runtime/taint.ts'

export type AbilityOutcome = 'can' | 'asks' | 'cannot'
/** Which setting decides: the level (autonomy), its role, its tools, Never allow, Ask a person first, the action's own choice, or a fixed rule. */
export type AbilityReason = 'level' | 'role' | 'tools' | 'never_allow' | 'ask_first' | 'trust' | 'always'
export interface AgentAbility {
  /** suggest, a policy group (content.write, content.publish, media, automations, …), delete, send or administer. */
  id: string
  title: string
  outcome: AbilityOutcome
  by: AbilityReason
  /** The entry of the list that decides, when it is not the action itself. */
  via?: string
  notify?: true
  /** A clean run does it alone; after such a read each call waits for a person. */
  after?: { outside?: true; team?: true }
  /** Tools of the action that end differently. */
  except?: { tool: string; title: string; outcome: AbilityOutcome }[]
}
/** A type with private content the agent gets nothing from: naming it in scope.types.read opens it (a form also needs a role that reads submissions). */
export interface UnreadableType { type: string; title: string; form: boolean }
export interface AgentAbilities { list: AgentAbility[]; unreadable: UnreadableType[] }

type Spec = Pick<AgentProfile, 'projectId' | 'role' | 'tools' | 'autonomy' | 'requireApproval' | 'trust'>
type Call = { tool: string; args: Record<string, unknown> }

/** The actions every agent is told about, each with its usual calls (the first that it may make decides) and what the role needs. */
const actions = (pid: string): { id: string; title: string; perm: Parameters<typeof can>[1]; calls: Call[] }[] => {
  const act = (actionType: string) => ({ actionType: `sanity.action.document.${actionType}`, publishedId: 'x' })
  const api = (body: unknown): Call => ({ tool: 'call_api', args: { method: 'POST', path: `/p/${pid}/v1/data/actions/production`, body } })
  return [
    { id: 'content.write', title: 'Write and change drafts', perm: 'content:write', calls: [{ tool: 'edit_document', args: { id: 'x', set: {} } }, { tool: 'create_document', args: {} }, { tool: 'mutate', args: { mutations: [{ patch: { id: 'drafts.x', set: {} } }] } }] },
    { id: 'content.publish', title: 'Publish and unpublish', perm: 'content:publish', calls: [{ tool: 'publish', args: { ids: ['x'] } }, { tool: 'run_document_actions', args: { actions: [act('publish')] } }, { tool: 'mutate', args: { mutations: [{ patch: { id: 'x', set: {} } }] } }, api({ actions: [act('publish')] })] },
    { id: 'media', title: 'Upload and change media', perm: 'assets:write', calls: [{ tool: 'upload_asset', args: {} }, { tool: 'update_assets', args: {} }] },
    { id: 'automations', title: 'Run automations', perm: 'automations:run', calls: [{ tool: 'run_automation', args: {} }] },
    { id: 'delete', title: 'Delete content', perm: 'content:publish', calls: [{ tool: 'delete_document', args: { ids: ['x'] } }, { tool: 'run_document_actions', args: { actions: [act('delete')] } }, { tool: 'mutate', args: { mutations: [{ delete: { id: 'x' } }] } }, api({ actions: [act('delete')] })] },
  ]
}
const RANK: Record<AbilityOutcome, number> = { can: 2, asks: 1, cannot: 0 }
/** The groups that are no action of their own in the list: reading, orientation, and what other rows say. */
const QUIET = new Set(['context', 'content.read', 'automations.read', 'email.read', 'api', 'analytics', 'dashboards'])
const ADMIN = /^(admin|settings|instance|organizations|ops|plugins\.config|schema|structure|ai$)/

export function agentAbilities(app: App, access: Access, a: Spec): AgentAbilities {
  const project = app.project(a.projectId)
  const { tools } = agentToolList(app, project, access, a.tools)
  const byName = new Map(tools.map((t) => [t.name, t]))
  const rules = { projectId: a.projectId, autonomy: a.autonomy, requireApproval: a.requireApproval, trust: a.trust, deny: a.tools.deny }

  type Judged = Pick<AgentAbility, 'outcome' | 'by' | 'via' | 'notify'>
  const judge = (t: Tool, args: Record<string, unknown>, taint: TaintLevel | null = null): Judged => {
    // Published, so that no usual call counts as discarding a document nobody published.
    const v = judgeCall(app, t, args, { ...rules, taint }, () => true)
    const facts = { name: t.name, group: v.facts.group, readOnly: v.facts.readOnly, also: v.facts.also }
    const ask = a.requireApproval.find((e) => covers(e, facts))
    const via = (e: string | undefined | null) => (e && e !== facts.group && e !== t.name ? { via: e } : {})
    if (v.denied) return { outcome: 'cannot', by: 'never_allow', ...via(v.denied) }
    const d = runDecision(t, args, v)
    if (d.kind === 'propose') return { outcome: 'cannot', by: trustOf(a.trust, facts) === 'propose' && a.autonomy !== 'suggest' ? 'trust' : 'level' }
    if (d.kind === 'approval') return d.floor || !ask ? { outcome: 'asks', by: 'always' } : { outcome: 'asks', by: 'ask_first', ...via(ask) }
    return { outcome: 'can', by: trustOf(a.trust, facts) ? 'trust' : 'level', ...(d.notify ? { notify: true as const } : {}) }
  }
  /** May the agent make this call at all: the tool is offered, its own check passes, and its role has what the call needs. */
  const reachable = (c: Call): Tool | null => {
    const t = byName.get(c.tool)
    if (!t || callRefusal(t, c.args, app, a.projectId)) return null
    return callPermissions(t, c.args).every((p) => can(access, p as never)) ? t : null
  }
  const after = (t: Tool, args: Record<string, unknown>, now: AbilityOutcome): Pick<AgentAbility, 'after'> => {
    if (now !== 'can') return {}
    const outside = judge(t, args, 'outside').outcome !== 'can', team = judge(t, args, 'team').outcome !== 'can'
    return outside || team ? { after: { ...(outside ? { outside } : {}), ...(team ? { team } : {}) } } : {}
  }

  const list: AgentAbility[] = []
  const proposes = tools.find((t) => t.proposes)
  if (proposes && can(access, 'content:write')) list.push({ id: 'suggest', title: 'Suggest changes', outcome: 'can', by: 'level' })

  const core = actions(a.projectId)
  const rows = new Map<string, { title: string; judged: (Judged & Pick<AgentAbility, 'after'>) | null; tools: { t: Tool; j: Judged }[] }>(core.map((x) => [x.id, { title: x.title, judged: null, tools: [] }]))
  for (const x of core) {
    for (const c of x.calls) {
      const t = reachable(c)
      if (!t) continue
      const j = judge(t, c.args)
      const row = rows.get(x.id)!
      if (!row.judged || RANK[j.outcome] > RANK[row.judged.outcome]) row.judged = { ...j, ...after(t, c.args, j.outcome) }
    }
  }
  // Every other tool that changes something: in the row of its action, else in a row of its policy group.
  const sends: { t: Tool; j: Judged }[] = []
  for (const t of tools) {
    const v = judgeCall(app, t, {}, rules, () => true)
    if (v.egress && t.name !== 'call_api') sends.push({ t, j: judge(t, {}) })
    if (v.facts.readOnly || t.proposes || QUIET.has(v.facts.group)) continue
    const j = judge(t, {})
    const floor = v.decision.kind === 'approval' ? v.decision.floor : null
    const own = core.find((x) => covers(x.id, { name: '', group: v.facts.group, readOnly: false }))?.id
    // A delete of content is its own row; a tool of another action that also deletes (media) stays in that action's.
    const id = floor === 'delete' && (!own || own.startsWith('content.')) ? 'delete' : ADMIN.test(v.facts.group) ? 'administer' : own ?? v.facts.group
    if (!rows.has(id)) rows.set(id, { title: id === 'administer' ? 'Change settings, the schema or the setup of the project' : TOOL_GROUPS.find((g) => g.name === id)?.title ?? id, judged: null, tools: [] })
    rows.get(id)!.tools.push({ t, j })
  }
  for (const [id, row] of rows) {
    const x = core.find((c) => c.id === id)
    if (!row.judged) {
      // None of its usual calls: it cannot, and why (a tool of the action that still works is in `except`). A group of
      // no usual calls: its most permissive tool.
      const best = [...row.tools].sort((p, q) => RANK[q.j.outcome] - RANK[p.j.outcome])[0]
      if (!x) row.judged = { ...best.j, ...after(best.t, {}, best.j.outcome) }
      else {
        const facts = { name: x.calls[0].tool, group: id === 'delete' ? 'content.publish' : id, readOnly: false }
        const denied = deniedBy(a.tools.deny, facts)
        row.judged = !can(access, x.perm) ? { outcome: 'cannot', by: 'role' } : denied ? { outcome: 'cannot', by: 'never_allow', ...(denied === id || denied === facts.name ? {} : { via: denied }) } : { outcome: 'cannot', by: 'tools' }
      }
    }
    const main = row.judged!
    // What it cannot do is said for the actions everyone asks about; elsewhere it would only list the level's rule again.
    if (!x && main.outcome === 'cannot') continue
    const except = row.tools.filter((y) => y.j.outcome !== main.outcome).map((y) => ({ tool: y.t.name, title: y.t.title ?? y.t.name, outcome: y.j.outcome }))
    list.push({ id, title: row.title, ...main, ...(except.length ? { except } : {}) })
  }
  if (sends.length) {
    const best = [...sends].sort((p, q) => RANK[q.j.outcome] - RANK[p.j.outcome])[0]
    list.push({ id: 'send', title: 'Send data out or fetch a web address', ...best.j, ...after(best.t, {}, best.j.outcome) })
  }
  if (!rows.has('administer')) list.push({ id: 'administer', title: 'Change people, tokens, settings or other agents', outcome: 'cannot', by: 'role' })
  return { list, unreadable: unreadableTypes(app, access, a.projectId) }
}

/**
 * The private document types the agent reads nothing from (get_project_context calls them notGranted). A public type with
 * a few private documents is not one of them: the agent reads the rest of it.
 */
export function unreadableTypes(app: App, access: Access, projectId: string): UnreadableType[] {
  const project = app.project(projectId)
  const schema = app.schemas.get(projectId)
  const forms = privacyOf(schema).forms
  return schema.documentTypes().filter((t) => t.visibility === 'private' && !isNoteType(t.name) && !app.content.canReadType({ access, project }, t.name, 'private'))
    .map((t) => ({ type: t.name, title: t.title ?? t.name, form: forms.has(t.name) }))
}

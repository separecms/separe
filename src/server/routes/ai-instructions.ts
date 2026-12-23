// TES-551 (M1): Instructions at every level, the project's agents, the prompt preview and the runs of the AI runtime.
//
//   GET|POST        /v1/instance/ai/instructions                     instance admins
//   GET|PUT|DELETE  /v1/instance/ai/instructions/:id
//   GET|POST        /v1/organizations/:oid/ai/instructions           read: who sees the organization; write: its administrators
//   GET|PUT|DELETE  /v1/organizations/:oid/ai/instructions/:id
//   GET             …/ai/instructions/templates                      (same three prefixes; who reads the list) TES-944: ready-made ones
//   PATCH           …/ai/instructions/built-in                       (same three prefixes; admins) { "write-like-a-person": true | false | null }
//   GET|POST        /v1/projects/:pid/ai/instructions                ?dataset= &agent= &level= &status= (read: content:read; write: admin)
//                                                                    POST { level?: project | dataset | agent, dataset?, agent?, … }
//   GET|PUT|DELETE  /v1/projects/:pid/ai/instructions/:id
//   GET             …/ai/instructions/:id/versions                   (same three prefixes; admins of the level)
//   POST            …/ai/instructions/:id/restore                    { version, dryRun? }
//   POST            /v1/projects/:pid/ai/instructions/:id/accept     project admins, a signed-in person only
//   POST            /v1/projects/:pid/ai/instructions/:id/reject     project admins
//   GET|POST        /v1/auth/ai/instructions                         your preferences (level user) and the proposals for you
//   PUT|DELETE      /v1/auth/ai/instructions/:id                     (writes: a signed-in person; delete: also their agent credentials)
//   POST            /v1/auth/ai/instructions/:id/accept|reject       accept: a signed-in person only
// HTTP-4 (0.121): one factory serves the four levels (below).
//   POST            /v1/projects/:pid/ai/prompt/preview              { surface, agent?, dataset?, documentId?, location?, asUser? } (admin)
//
// The agents, their runs and the kill switches: ./ai-agents.ts (TES-551 M2).
//
// Writes take dryRun (body or ?dryRun=true): everything is checked (the budget included) and nothing is saved.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { can, inDatasetScope } from '../../auth/permissions.ts'
import { SepareError, notFound, unauthorized } from '../../lib/errors.ts'
import { deleteInstruction, getInScope, instructionStore, instructionView, listProject, listScope, restoreInstruction, saveInstruction, versionsOf, type Editor, type InstructionScope } from '../../ai/instructions/service.ts'
import { MAX_PER_USER, MAX_USER_BODY, MAX_USER_CHARS } from '../../ai/instructions/model.ts'
import { acceptProposal, isPerson, listPreferences, needsPerson, rejectProposal, textProblems, PROPOSAL_DAYS } from '../../ai/memory.ts'
import type { Instruction } from '../../ai/instructions/model.ts'
import { getAgent } from '../../ai/agents.ts'
import { previewPrompt } from '../../ai/preview.ts'
import { instructionTemplates } from '../../ai/instructions/templates.ts' // TES-944
import { WRITING_STYLE, builtInInstructions, setBuiltInInstructions, type WritingStyleAt } from '../../ai/writing-style.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, noStore, objectBody } from './shared.ts'

/** TES-551 (M4, security review): an accepted proposal as non-admins see it: where it came from, not who or why. */
function withoutProposer<T extends { proposal?: Instruction['proposal'] }>(i: T): T {
  return i.proposal ? { ...i, proposal: { via: i.proposal.via, at: i.proposal.at, agent: i.proposal.agent ?? null } } as T : i
}

export function registerAiInstructions(http: Http, app: App, h: Helpers) {
  const body = (c: Context<Env>) => objectBody(h, c)
  const dryOf = dryRunOf
  const editor = (actor: Access | Principal, p: Principal): Editor => ({ actor, principal: p })
  const nocache = noStore

  // ---------------------------------------------------------------------------------------------- one factory, four levels
  // HTTP-4 (0.121): the instance, organization, project and personal levels share these handlers; each level says who
  // may do what (`caller`), how a row is found and which routes it has (versions; proposals: accept and reject).
  type Op = 'read' | 'write' | 'delete' | 'versions' | 'accept' | 'reject'
  interface Caller { actor: Access | Principal; principal: Principal; admin: boolean; access?: Access; userId?: string; scope?: InstructionScope }
  interface Level {
    prefix: string
    /** A person's own preferences: served while the ai module is off. */
    core?: boolean
    caller: (c: Context<Env>, op: Op) => Caller
    list: (c: Context<Env>, w: Caller) => unknown
    /** The scope of a new instruction (the body may name a project's dataset or agent level). */
    createScope: (w: Caller, b: Record<string, unknown>) => InstructionScope
    row: (w: Caller, id: string) => { i: Instruction; scope: InstructionScope }
    /** GET …/:id, as this caller sees the row (absent: the level has no route for one). */
    one?: (w: Caller, i: Instruction) => unknown
    versions?: boolean
    proposals?: boolean
    /** TES-944: where the level's built-in instructions and templates belong (the personal level has none). */
    at?: (w: Caller) => WritingStyleAt
    /** Before a PUT (the personal level refuses a pending row: it is accepted or rejected). */
    beforeUpdate?: (i: Instruction) => void
    /** After a save: what the answer adds (the personal level's warnings). */
    after?: <T extends { warnings: { code: string; message: string }[] }>(r: T, b: Record<string, unknown>) => T
  }
  const level = (L: Level) => {
    const P = L.prefix
    const r = L.core ? http.scope({ module: 'core' }) : http
    const facts = { dryRun: !L.core } // only its writer changes a person's preferences: no dry run for agents
    const ed = (w: Caller): Editor => editor(w.actor, w.principal)
    r.get(P, (c) => { const w = L.caller(c, 'read'); nocache(c); return c.json(L.list(c, w)) })
    r.post(P, facts, async (c) => {
      const w = L.caller(c, 'write')
      const { dry, rest } = dryOf(c, await body(c))
      const r = saveInstruction(app, ed(w), L.createScope(w, rest), rest, null, { dryRun: dry })
      return c.json(L.after ? L.after(r, rest) : r, dry ? 200 : 201)
    })
    // TES-944: before /:id, which would take these names for an id.
    if (L.at) {
      const at = L.at
      r.get(`${P}/templates`, (c) => { const place = at(L.caller(c, 'read')); nocache(c); return c.json({ templates: instructionTemplates(app, 'projectId' in place ? place.projectId : null) }) })
      r.patch(`${P}/built-in`, facts, async (c) => {
        const w = L.caller(c, 'write')
        const place = at(w)
        const { dry, rest } = dryOf(c, await body(c))
        const { changed } = setBuiltInInstructions(app, place, rest, { dryRun: dry })
        if (changed && !dry) {
          const pid = 'projectId' in place ? place.projectId : null
          const oid = 'organizationId' in place ? place.organizationId : null
          app.activity.record({ action: 'ai.built_in_instructions_updated', category: 'settings', projectId: pid, ...(oid ? { organizationId: oid } : {}), actor: w.actor,
            target: { type: 'ai_built_in_instructions', id: pid ?? oid ?? 'instance', label: pid ? 'the project' : oid ? 'the organization' : 'the server' }, details: { instruction: WRITING_STYLE, enabled: rest[WRITING_STYLE] ?? null } })
        }
        return c.json({ builtIn: builtInInstructions(app, place), changed, ...(dry ? { dryRun: true } : {}) })
      })
    }
    if (L.one) r.get(`${P}/:id`, (c) => { const w = L.caller(c, 'read'); nocache(c); return c.json({ instruction: L.one!(w, L.row(w, c.req.param('id')!).i) }) })
    r.put(`${P}/:id`, facts, async (c) => {
      const w = L.caller(c, 'write')
      const { i, scope } = L.row(w, c.req.param('id')!)
      L.beforeUpdate?.(i)
      const { dry, rest } = dryOf(c, await body(c))
      const r = saveInstruction(app, ed(w), scope, rest, i.id, { dryRun: dry })
      return c.json(L.after ? L.after(r, rest) : r)
    })
    r.delete(`${P}/:id`, facts, (c) => {
      const w = L.caller(c, 'delete')
      const { i, scope } = L.row(w, c.req.param('id')!)
      return c.json(deleteInstruction(app, ed(w), scope, i.id, { dryRun: c.req.query('dryRun') === 'true' }))
    })
    if (L.versions) {
      r.get(`${P}/:id/versions`, (c) => { const w = L.caller(c, 'versions'); const { i, scope } = L.row(w, c.req.param('id')!); nocache(c); return c.json(versionsOf(app, scope, i.id)) })
      r.post(`${P}/:id/restore`, facts, async (c) => {
        const w = L.caller(c, 'versions')
        const { i, scope } = L.row(w, c.req.param('id')!)
        const { dry, rest } = dryOf(c, await body(c))
        return c.json(restoreInstruction(app, ed(w), scope, i.id, rest.version, { dryRun: dry }))
      })
    }
    if (L.proposals) {
      r.post(`${P}/:id/accept`, facts, async (c) => {
        const w = L.caller(c, 'accept')
        const { i, scope } = L.row(w, c.req.param('id')!)
        const { dry, rest } = dryOf(c, await body(c))
        return c.json(acceptProposal(app, ed(w), scope, i.id, rest, { dryRun: dry }))
      })
      r.post(`${P}/:id/reject`, async (c) => {
        const w = L.caller(c, 'reject')
        const { i, scope } = L.row(w, c.req.param('id')!)
        return c.json(rejectProposal(app, ed(w), scope, i.id, (await body(c)).reason))
      })
    }
  }

  // ---- the instance and its organizations
  const instance: InstructionScope = { level: 'instance' }
  level({
    prefix: '/v1/instance/ai/instructions', versions: true, at: () => ({}),
    caller: (c) => { const p = h.levelCaller(c, 'instance').principal; return { actor: p, principal: p, admin: true } },
    list: () => listScope(app, instance), createScope: () => instance, row: (_w, id) => ({ i: getInScope(app, instance, id), scope: instance }), one: (_w, i) => instructionView(i),
  })
  level({
    prefix: '/v1/organizations/:oid/ai/instructions', versions: true, at: (w) => ({ organizationId: (w.scope as { organizationId: string }).organizationId }),
    caller: (c, op) => {
      const write = op !== 'read'
      const t = h.levelCaller(c, 'organization', { write, organization: write ? 'administrator' : 'read' }) // TES-714: reads hold no project data
      return { actor: t.principal, principal: t.principal, admin: write, scope: { level: 'organization', organizationId: t.organizationId! } }
    },
    list: (_c, w) => listScope(app, w.scope!), createScope: (w) => w.scope!,
    row: (w, id) => ({ i: getInScope(app, w.scope!, id), scope: w.scope! }), one: (_w, i) => instructionView(i),
  })

  // ---- the project: levels project, dataset and agent
  /** The scope a project write names: level project (default), dataset (body.dataset) or agent (body.agent). */
  const scopeOfBody = (a: Access, b: Record<string, unknown>): InstructionScope => {
    const level = b.level ?? (b.agent ? 'agent' : b.dataset ? 'dataset' : 'project')
    if (level === 'project') return { level: 'project', projectId: a.projectId }
    if (level === 'dataset') {
      if (typeof b.dataset !== 'string' || !b.dataset) throw new SepareError(400, 'invalid_ai_instruction', 'dataset: a dataset instruction names its dataset', { details: { field: 'dataset' }, hint: 'Send { "level": "dataset", "dataset": "production", … }' })
      return { level: 'dataset', projectId: a.projectId, dataset: b.dataset }
    }
    if (level === 'agent') {
      if (typeof b.agent !== 'string' || !b.agent) throw new SepareError(400, 'invalid_ai_instruction', 'agent: an agent instruction names its agent', { details: { field: 'agent' }, hint: 'Send { "level": "agent", "agent": "assistant", … } (GET …/ai/agents lists them)' })
      return { level: 'agent', projectId: a.projectId, agentId: getAgent(app, a.projectId, b.agent).id }
    }
    throw new SepareError(400, 'invalid_ai_instruction', `level: ${JSON.stringify(level)} is not a project level`, { details: { field: 'level' }, hint: 'Project routes take level project, dataset or agent; instance and organization instructions have their own routes (/v1/instance/ai/instructions, /v1/organizations/<id>/ai/instructions)' })
  }
  const scopeOfRow = (i: Instruction): InstructionScope => i.level === 'dataset' ? { level: 'dataset', projectId: i.projectId!, dataset: i.dataset! }
    : i.level === 'agent' ? { level: 'agent', projectId: i.projectId!, agentId: i.agentId! } : { level: 'project', projectId: i.projectId! }
  level({
    prefix: '/v1/projects/:pid/ai/instructions', versions: true, proposals: true, at: (w) => ({ projectId: w.access!.projectId }),
    caller: (c, op) => {
      const a = h.levelCaller(c, 'project', { project: op === 'read' ? 'content:read' : 'admin' }).access!
      // A proposal is never in a prompt until a person accepts it: a token or an agent credential may reject only.
      if (op === 'accept' && !isPerson(a)) throw needsPerson()
      return { actor: a, principal: a.principal, admin: can(a, 'admin'), access: a }
    },
    list: (c, w) => {
      const a = w.access!
      const agent = c.req.query('agent')
      const lv = c.req.query('level') as Instruction['level'] | undefined
      if (lv && !['project', 'dataset', 'agent'].includes(lv)) throw new SepareError(400, 'bad_request', 'level must be project, dataset or agent', { hint: 'Leave it out for all three' })
      const status = c.req.query('status') || null
      if (status && status !== 'active' && status !== 'pending') throw new SepareError(400, 'bad_request', 'status must be active or pending', { hint: 'pending: the instructions agents proposed (project admins); leave it out for all' })
      const dataset = c.req.query('dataset') || null
      if (dataset && !app.admin.dataset(a.projectId, dataset)) throw notFound(`Dataset ${dataset}`)
      if (dataset && !inDatasetScope(a, dataset)) throw new SepareError(403, 'forbidden', `Missing permission: dataset:${dataset}`, { details: { required: `dataset:${dataset}` } })
      // TES-551 review: a caller limited to some datasets sees the dataset instructions of those only.
      const r = listProject(app, a.projectId, { dataset, agentId: agent ? getAgent(app, a.projectId, agent).id : null, level: lv ?? null })
      // TES-551 (M4, security review): proposals and who proposed what are for project admins.
      return { ...r, instructions: r.instructions.filter((i) => (i.level !== 'dataset' || inDatasetScope(a, i.dataset!)) && (w.admin || i.status !== 'pending') && (!status || i.status === status)).map((i) => (w.admin ? i : withoutProposer(i))) }
    },
    createScope: (w, b) => scopeOfBody(w.access!, b),
    row: (w, id) => {
      const a = w.access!
      const i = instructionStore(app).get(id)
      if (!i || i.projectId !== a.projectId || (i.level === 'dataset' && !inDatasetScope(a, i.dataset!))) {
        throw new SepareError(404, 'ai_instruction_not_found', `Instruction ${id} not found in this project`, { hint: 'GET /v1/projects/<project>/ai/instructions lists the project\'s own instructions (proposals: ?status=pending); inherited ones are changed at their level' })
      }
      return { i, scope: scopeOfRow(i) }
    },
    one: (w, i) => {
      if (w.admin) return instructionView(i)
      if (i.status === 'pending') throw new SepareError(404, 'ai_instruction_not_found', `Instruction ${i.id} not found in this project`, { hint: 'Proposed instructions are read by project admins' })
      return withoutProposer(instructionView(i))
    },
  })

  // ---- the person's own preferences (level user; TES-551 M4)
  const U = '/v1/auth/ai/instructions'
  /** The signed-in person (or the person an agent credential acts for, where `agents` allows it: reading, deleting, rejecting). */
  const me = (c: Context<Env>, op: Op): Caller => {
    const p = c.get('principal')
    if (p.kind !== 'user') throw unauthorized()
    const agents = op === 'read' || op === 'delete' || op === 'reject' || op === 'accept'
    if (!agents && (p.agent || p.seeAs)) throw new SepareError(403, 'forbidden', 'Only you write your preferences, in the Studio', { hint: 'An agent proposes one with propose_instruction { "level": "user" }; you accept it in Account › AI' })
    if (op === 'accept' && (p.agent || p.seeAs)) throw needsPerson()
    return { actor: p, principal: p, admin: false, userId: p.user.id }
  }
  level({
    prefix: U, core: true, proposals: true,
    caller: me,
    list: (_c, w) => ({ ...listPreferences(app, w.userId!), limits: { perPerson: MAX_PER_USER, body: MAX_USER_BODY, alwaysChars: MAX_USER_CHARS, proposalDays: PROPOSAL_DAYS } }),
    createScope: (w) => ({ level: 'user', userId: w.userId! }),
    row: (w, id) => {
      const i = instructionStore(app).get(id)
      if (!i || i.level !== 'user' || i.scopeId !== w.userId) throw new SepareError(404, 'ai_instruction_not_found', `Preference ${id} not found`, { hint: 'GET /v1/auth/ai/instructions lists yours' })
      return { i, scope: { level: 'user', userId: w.userId! } }
    },
    beforeUpdate: (i) => {
      if (i.status === 'pending') throw new SepareError(409, 'ai_instruction_pending', 'This is a proposal: accept it (with your changes) or reject it', { hint: `POST ${U}/${i.id}/accept { "title": "…", "body": "…" }` })
    },
    // What a person writes is theirs: a warning (not a refusal) when it looks like personal data or links elsewhere.
    after: (r, b) => {
      for (const x of textProblems(app, null, `${b.title ?? ''}\n${b.body ?? ''}`)) r.warnings.push({ code: x.code === 'personal_data' ? 'ai_preference_personal_data' : 'ai_preference_unknown_host', message: `${x.message}: every AI you use reads your preferences` })
      return r
    },
  })

  // ---------------------------------------------------------------------------------------------- the prompt preview
  http.post('/v1/projects/:pid/ai/prompt/preview', async (c) => {
    const a = h.levelCaller(c, 'project').access!
    nocache(c)
    return c.json(previewPrompt(app, a, await body(c)))
  })
}

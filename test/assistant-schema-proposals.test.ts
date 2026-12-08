// TES-456: the AI assistant proposes schema changes (propose_schema_change), with a fake streaming provider (no
// network): the proposal card (diff, impact, the server's check), every kind of change, Apply on a live schema (renames
// through rename_field, history and activity), code to copy on a schema managed in code, a stale proposal (409), the
// permissions (schema:write, a role or token limited to some types, renames need admin), single use, and a custom
// agent's destructive change held for a person in Tasks.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { proposalStore } from '../src/ai/proposals.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { applyOps, applySchemaProposal, buildSchemaProposal, schemaApplyBlock, schemaPlanOf } from '../src/ai/schema-change.ts'
import { floorReason } from '../src/ai/autonomy.ts'
import { surfaceTools } from '../src/mcp/server.ts'
import { parseActivityDims } from '../src/activity/filters.ts'

type Step = (req: ChatRequest) => { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
class FakeChat implements LlmProvider {
  name = 'fake'
  model = 'fake-chat-1'
  requests: ChatRequest[] = []
  script: Step[] = []
  async complete(): Promise<never> { throw new Error('complete is not used') }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.requests.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    const n = this.requests.length
    const r = (this.script.shift() ?? ((): ReturnType<Step> => ({ text: 'Done.' })))(req)
    if (r.text) yield { type: 'text', text: r.text }
    const toolCalls: ChatToolCall[] = (r.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, arguments: c.args }))
    for (const call of toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: this.model, provider: this.name,
      message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
const fake = new FakeChat()
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })

interface Ev { event: string; data: any }
const sse = (text: string): Ev[] => text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
type Who = { cookie: string; csrf: string }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const activity = (action: string) => app.activity.store.page({ projectId: pid }, parseActivityDims({ action }, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events
const stored = () => app.admin.schema(pid).definition.types as any[]
const typeOf = (name: string) => stored().find((t) => t.name === name)
const doc = (id: string) => app.store.load(app.admin.dataset(pid, 'production')!).get(id) as any

/** One assistant turn whose model calls propose_schema_change with `changes`, as `who`: the proposal and the conversation. */
async function propose(who: Who, changes: unknown[], summary = 'A schema change') {
  fake.script = [() => ({ calls: [{ name: 'propose_schema_change', args: { summary, changes } }] }), () => ({ text: 'I proposed the change.' })]
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Change the schema' }, ...as(who) })
  assert.equal(r.status, 200, r.text)
  const events = sse(r.text)
  const conv = events.find((e) => e.event === 'conversation')!.data.id as string
  const tool = events.filter((e) => e.event === 'tool' && e.data.name === 'propose_schema_change').at(-1)?.data
  const prop = events.find((e) => e.event === 'proposal')?.data.proposal
  return { conv, prop, tool, toolResult: fake.requests.at(-1)!.messages.filter((m: any) => m.role === 'tool').at(-1) as any }
}
const decide = (who: Who, conv: string, id: string, decision: 'apply' | 'discard', extra: Record<string, unknown> = {}) =>
  call('POST', `/p/${pid}/v1/ai/assistant/production/proposals/${id}/${decision}`, { body: { conversationId: conv, ...extra }, ...as(who) })

let admin: Who & { user: any }, developer: Who & { user: any }, editor: Who & { user: any }, scoped: Who & { user: any }, peopleOnly: Who & { user: any }
const SCHEMA = { types: [
  { name: 'project', type: 'document', title: 'Projects', fields: [
    { name: 'title', type: 'string', title: 'Title', validation: { required: true } },
    { name: 'notes', type: 'text', title: 'Notes' },
    { name: 'budget', type: 'string', title: 'Budget' },
    { name: 'legacy', type: 'string', title: 'Legacy code' },
    { name: 'seo', type: 'object', title: 'SEO', fields: [{ name: 'title', type: 'string', title: 'SEO title' }] },
    { name: 'steps', type: 'array', title: 'Steps', of: [{ type: 'object', name: 'step', title: 'Step', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] },
  ] },
  { name: 'person', type: 'document', title: 'People', fields: [{ name: 'name', type: 'string' }, { name: 'manager', type: 'reference', title: 'Manager', to: [{ type: 'person' }], allowPrivateRef: true }] },
  { name: 'memberProfile', type: 'object', title: 'Profile', profile: true, fields: [{ name: 'phone', type: 'string', title: 'Phone', audience: 'private', hidden: true, options: { aiAssist: { exclude: true } } }] },
] }
before(async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const s = await call('PUT', `/v1/projects/${pid}/schema`, { body: SCHEMA })
  assert.equal(s.status, 200, s.text)
  const docs = [
    { _id: 'pr1', _type: 'project', title: 'Website', notes: 'Kick-off in May', budget: '12k', legacy: 'A-1', steps: [{ _key: 's1', _type: 'step', title: 'Plan' }] },
    { _id: 'pr2', _type: 'project', title: 'App', legacy: 'A-2' },
    { _id: 'pr3', _type: 'project', title: 'Brand', budget: 'tbd' },
  ]
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: docs.map((d) => ({ createOrReplace: d })) } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  admin = await h.member('admin@schema-ai.test', 'admin')
  developer = await h.member('dev@schema-ai.test', 'developer')
  editor = await h.member('editor@schema-ai.test', 'editor')
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Project modellers', permissions: ['content:read', 'content:write', 'schema:write'], types: { read: ['project'], write: ['project'] } } })
  assert.equal(role.status, 201, role.text)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer', role.json.role.id] } } } as never)
  scoped = await h.member('scoped@schema-ai.test', role.json.role.id)
  // TES-456 review: writes people only, reads no projects, cannot change the schema.
  const people = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'People editors', permissions: ['content:read', 'content:write'], types: { read: ['person'], write: ['person'] } } })
  assert.equal(people.status, 201, people.text)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer', role.json.role.id, people.json.role.id] } } } as never)
  peopleOnly = await h.member('people@schema-ai.test', people.json.role.id)
})

test('the tool: on the assistant and agent-run surfaces only (not MCP), a proposal tool the floor never holds', () => {
  const project = app.project(pid)
  const access = app.identity.access({ kind: 'user', user: app.admin.userById(editor.user.id)! } as never, pid)
  const t = surfaceTools(app, project, access, 'assistant').find((x) => x.name === 'propose_schema_change')!
  assert.ok(t, 'offered to the assistant')
  assert.ok(surfaceTools(app, project, access, 'agent_run').some((x) => x.name === 'propose_schema_change'), 'offered to custom agents')
  assert.deepEqual(t.surfaces, ['assistant', 'agent_run'])
  assert.equal(t.proposes, true)
  assert.equal(t.annotations?.readOnlyHint, false)
  assert.equal(t.annotations?.destructiveHint, false)
  assert.equal(floorReason({ name: t.name, group: t.group!, annotations: t.annotations, proposes: true }, { tainted: false }), null)
})

test('add a select field: the card shows the diff, the impact and a clean check; Apply saves it once, with history and activity', async () => {
  const { conv, prop, toolResult } = await propose(admin, [{ op: 'add_field', type: 'project', field: { title: 'Status', name: 'status', kind: 'select', options: ['Draft', 'Review', 'Done'], required: false } }], 'Track the project status')
  assert.equal(prop.kind, 'schema')
  assert.equal(prop.documentId, 'schema:project')
  assert.equal(prop.title, 'Schema: Projects')
  const card = prop.schema
  assert.equal(card.owner, 'live')
  assert.deepEqual(card.problems, [])
  assert.equal(card.destructive, false)
  assert.equal(card.apply.can, true)
  assert.equal(card.types.length, 1)
  const c = card.types[0].changes.find((x: any) => x.path === 'project.status')
  assert.equal(c.kind, 'field_added')
  assert.equal(c.label, 'Projects › Status')
  assert.match(c.after, /Select: Draft, Review, Done/)
  assert.deepEqual(card.types[0].impact && [card.types[0].impact.documents, card.types[0].impact.wouldFail], [3, 0])
  assert.equal(card.documents, 3)
  assert.ok(!('code' in card.types[0]), 'no code on a live schema')
  assert.match(toolResult.content, /waiting for the person to apply it/)
  // Nothing written yet.
  assert.ok(!typeOf('project').fields.some((f: any) => f.name === 'status'))
  const v0 = app.schemas.get(pid).version
  const r = await decide(admin, conv, prop.id, 'apply')
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.status, 'applied')
  assert.equal(r.json.schemaVersion, v0 + 1)
  const status = typeOf('project').fields.find((f: any) => f.name === 'status')
  assert.deepEqual(status, { name: 'status', title: 'Status', type: 'string', options: { list: ['Draft', 'Review', 'Done'] } })
  assert.equal(app.admin.schemaVersions(pid)[0].version, v0 + 1, 'a schema version (history)')
  assert.ok(activity('schema.saved').some((e: any) => e.target?.id === String(v0 + 1)))
  const applied = activity('ai.proposal_applied').find((e: any) => e.details?.proposalId === prop.id)
  assert.ok(applied, 'ai.proposal_applied')
  assert.equal(applied.target.type, 'schema')
  // Single use: a second Apply (another tab) and a discard are refused.
  assert.equal((await decide(admin, conv, prop.id, 'apply')).json.error.code, 'proposal_decided')
  assert.equal((await decide(admin, conv, prop.id, 'discard')).json.error.code, 'proposal_decided')
  assert.equal(proposalStore(app.admin.db).get(prop.id)!.status, 'applied')
  const conversation = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${conv}`, as(admin))
  assert.equal(conversation.json.messages.flatMap((m: any) => m.proposals).find((p: any) => p.id === prop.id).status, 'applied')
})

test('every kind of change in one proposal: a new type, type titles, nested fields, list items, options, rules, a rename and a removal', async () => {
  const changes = [
    { op: 'add_type', type: 'milestone', title: 'Milestones', description: 'A dated goal', fields: [{ title: 'Title', name: 'title', kind: 'text', required: true }, { title: 'Due', name: 'due', kind: 'date' }] },
    { op: 'update_type', type: 'project', title: 'Client projects', description: 'Work for a client' },
    { op: 'add_field', type: 'project', path: 'seo', field: { title: 'SEO description', name: 'description', kind: 'longText' } },
    { op: 'add_field', type: 'project', path: 'steps[]', field: { title: 'Done', name: 'done', kind: 'boolean' } },
    { op: 'update_field', type: 'project', path: 'status', options: ['Draft', 'Review', 'Done', 'Archived'], required: true },
    { op: 'update_field', type: 'project', path: 'seo.title', validation: { max: 60 }, description: 'Up to 60 characters' },
    { op: 'rename_field', type: 'project', path: 'steps[].title', to: 'label' },
    { op: 'remove_field', type: 'project', path: 'legacy' },
  ]
  // Status is required now and no document has one: those documents would no longer validate (force needed).
  const { conv, prop } = await propose(admin, changes)
  const card = prop.schema
  assert.deepEqual(card.problems, [], JSON.stringify(card.problems))
  assert.deepEqual(card.types.map((t: any) => [t.name, t.created]).sort(), [['milestone', true], ['project', false]])
  const project = card.types.find((t: any) => t.name === 'project')
  const kinds = Object.fromEntries(project.changes.map((c: any) => [c.path, c.kind]))
  assert.equal(kinds['project.seo.description'], 'field_added')
  assert.equal(kinds['project.steps[step].done'], 'field_added')
  assert.equal(kinds['project.legacy'], 'field_removed')
  assert.ok(['field_required_added', 'list_options_added'].includes(kinds['project.status']), JSON.stringify(project.changes))
  assert.ok(project.changes.some((c: any) => c.kind === 'type_metadata_changed'))
  assert.ok(project.changes.some((c: any) => c.path === 'project.seo.title'))
  assert.deepEqual(project.renames.map((r: any) => [r.from, r.to, r.documents]), [['steps[].title', 'label', 1]], 'one document holds a step title')
  assert.equal(project.renames[0].label, 'Projects › Steps › Title')
  assert.ok(!project.changes.some((c: any) => /steps\[step\]\.(title|label)$/.test(c.path)), 'a rename is not a remove + add')
  assert.equal(card.destructive, true, 'a removal is destructive')
  assert.ok(project.changes.find((c: any) => c.path === 'project.legacy').destructive)
  assert.deepEqual(project.removedWithData.map((x: any) => [x.path, x.documents]), [['project.legacy', 2]])
  assert.equal(card.forceRequired, true)
  assert.equal(project.impact.wouldFail, 3)
  // A rename needs admin; the developer may change the schema but not apply this one.
  assert.equal((await decide(developer, conv, prop.id, 'apply')).status, 404, 'someone else\'s conversation')
  // Without force: 409 schema_breaking_change, nothing written, the proposal stays pending.
  const v0 = app.schemas.get(pid).version
  const r1 = await decide(admin, conv, prop.id, 'apply')
  assert.equal(r1.status, 409, r1.text)
  assert.equal(r1.json.error.code, 'schema_breaking_change')
  assert.equal(app.schemas.get(pid).version, v0)
  assert.equal(proposalStore(app.admin.db).get(prop.id)!.status, 'pending')
  const r2 = await decide(admin, conv, prop.id, 'apply', { force: true })
  assert.equal(r2.status, 200, r2.text)
  assert.deepEqual(r2.json.renamed, [{ type: 'project', from: 'steps[].title', to: 'label' }])
  const t = typeOf('project')
  assert.equal(t.title, 'Client projects')
  assert.equal(t.description, 'Work for a client')
  assert.ok(!t.fields.some((f: any) => f.name === 'legacy'))
  assert.deepEqual(t.fields.find((f: any) => f.name === 'seo').fields.map((f: any) => f.name), ['title', 'description'])
  assert.equal(t.fields.find((f: any) => f.name === 'seo').fields[0].validation.max, 60)
  assert.deepEqual(t.fields.find((f: any) => f.name === 'steps').of[0].fields.map((f: any) => f.name), ['label', 'done'])
  assert.deepEqual(t.fields.find((f: any) => f.name === 'status').options.list, ['Draft', 'Review', 'Done', 'Archived'])
  assert.equal(t.fields.find((f: any) => f.name === 'status').validation.required, true)
  assert.equal(typeOf('milestone').fields.length, 2)
  // The rename moved the values (rename_field's path: activity, snapshot); the removed field's values are kept.
  assert.deepEqual(doc('pr1').steps[0], { _key: 's1', _type: 'step', label: 'Plan' })
  assert.equal(doc('pr1').legacy, 'A-1')
  assert.ok(activity('schema.rename_field').some((e: any) => e.details?.via === 'ai_proposal' && e.details.from === 'steps[].title'))
})

test('a kind change is destructive; the server\'s check problems show on the card and block Apply', async () => {
  const kind = await propose(admin, [{ op: 'update_field', type: 'project', path: 'budget', kind: 'number' }])
  const c = kind.prop.schema.types[0].changes.find((x: any) => x.path === 'project.budget')
  assert.equal(c.kind, 'field_type_changed')
  assert.equal(c.destructive, true)
  assert.match(c.before, /Text/)
  assert.match(c.after, /Number/)
  assert.ok(kind.prop.schema.types[0].impact.wouldFail >= 2, 'two budgets are text')
  // An invalid regular expression: the meta-validation result, valid: false, Apply off; applying anyway is refused.
  const bad = await propose(admin, [{ op: 'update_field', type: 'project', path: 'title', validation: { regex: '(' } }])
  assert.equal(bad.prop.valid, false)
  assert.ok(bad.prop.schema.problems.some((p: any) => /regex/.test(p.path) && /Invalid regular expression/.test(p.message)), JSON.stringify(bad.prop.schema.problems))
  assert.equal(bad.prop.schema.apply.can, false)
  assert.match(bad.toolResult.content, /Invalid regular expression/)
  const r = await decide(admin, bad.conv, bad.prop.id, 'apply')
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'invalid_schema')
  // A change the model gets wrong (an unknown field) is a tool error with a hint, not a proposal.
  const wrong = await propose(admin, [{ op: 'remove_field', type: 'project', path: 'nope' }])
  assert.equal(wrong.prop, undefined)
  assert.match(wrong.toolResult.content, /schema_change_invalid/)
  assert.match(wrong.toolResult.content, /Fields here/)
})

test('stale: the type changed since the proposal: 409 schema_proposal_stale, nothing written, ask again', async () => {
  const { conv, prop } = await propose(admin, [{ op: 'add_field', type: 'person', field: { title: 'Email', name: 'email', kind: 'email' } }])
  const person = typeOf('person')
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/types/person`, { body: { ...person, title: 'Team' } })).status, 200)
  const r = await decide(admin, conv, prop.id, 'apply')
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'schema_proposal_stale')
  assert.match(r.json.error.hint, /Ask the assistant again/)
  assert.ok(!typeOf('person').fields.some((f: any) => f.name === 'email'))
  assert.equal(proposalStore(app.admin.db).get(prop.id)!.status, 'pending', 'released')
  assert.equal((await decide(admin, conv, prop.id, 'discard')).json.status, 'discarded')
})

test('permissions: without schema:write the card is read-only and says who applies; a type-limited role or token is refused', async () => {
  const ed = await propose(editor, [{ op: 'add_field', type: 'person', field: { title: 'Phone', name: 'phone', kind: 'text' } }])
  assert.equal(ed.prop.schema.apply.can, false)
  assert.match(ed.prop.schema.apply.who, /owners, admins and developers/)
  assert.match(ed.toolResult.content, /cannot apply it/)
  const r = await decide(editor, ed.conv, ed.prop.id, 'apply')
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'forbidden')
  assert.equal(r.json.error.details.required, 'schema:write')
  // The editor may still dismiss their own proposal.
  assert.equal((await decide(editor, ed.conv, ed.prop.id, 'discard')).json.status, 'discarded')
  // A role with schema:write but limited to some types: refused (a schema change reaches every type).
  const sc = await propose(scoped, [{ op: 'add_field', type: 'project', field: { title: 'Owner', name: 'ownerName', kind: 'text' } }])
  assert.equal(sc.prop.schema.apply.can, false)
  const r2 = await decide(scoped, sc.conv, sc.prop.id, 'apply')
  assert.equal(r2.status, 403)
  assert.equal(r2.json.error.code, 'type_not_allowed')
  // A token limited to some types: refused too (also with schema:write); an unlimited one is not.
  const limited = app.identity.access({ kind: 'token', token: app.admin.tokenBySecret(await h.token(['content:read', 'schema:write'], { types: { read: ['project'], write: ['project'] } }))! } as never, pid)
  const plan = schemaPlanOf(proposalStore(app.admin.db).get(sc.prop.id))!
  assert.equal(schemaApplyBlock(limited, plan)?.code, 'type_not_allowed')
  await assert.rejects(applySchemaProposal(app, limited, plan), (e: any) => e.code === 'type_not_allowed')
  const full = app.identity.access({ kind: 'token', token: app.admin.tokenBySecret(await h.token(['content:read', 'schema:write']))! } as never, pid)
  assert.equal(schemaApplyBlock(full, plan), null)
  // A rename needs admin: a developer (schema:write) is refused.
  const dev = await propose(developer, [{ op: 'rename_field', type: 'person', path: 'name', to: 'fullName' }])
  assert.equal(dev.prop.schema.apply.can, false)
  assert.match(dev.prop.schema.apply.who, /owners and admins/)
  const r3 = await decide(developer, dev.conv, dev.prop.id, 'apply')
  assert.equal(r3.status, 403)
  assert.equal(r3.json.error.details.required, 'admin')
  // Without a rename the developer applies.
  const ok = await propose(developer, [{ op: 'add_field', type: 'person', field: { title: 'Role', name: 'jobTitle', kind: 'text' } }])
  assert.equal(ok.prop.schema.apply.can, true)
  assert.equal((await decide(developer, ok.conv, ok.prop.id, 'apply')).status, 200)
})

test('a schema managed in code: the card has the defineType code and the deploy command; Apply is refused', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'code' } })).status, 200)
  try {
    const { conv, prop } = await propose(admin, [{ op: 'add_field', type: 'person', field: { title: 'Website', name: 'website', kind: 'url' } }])
    const card = prop.schema
    assert.equal(card.owner, 'code')
    assert.equal(card.command, 'npx separe schema deploy')
    assert.equal(card.apply.can, false)
    assert.match(card.types[0].code, /defineType\(/)
    assert.match(card.types[0].code, /name: 'website'/)
    assert.match(card.types[0].code, /type: 'url'/)
    assert.equal(card.types[0].impact?.documents ?? 0, 0)
    const r = await decide(admin, conv, prop.id, 'apply')
    assert.equal(r.status, 409)
    assert.equal(r.json.error.code, 'schema_managed_in_code')
    assert.equal(proposalStore(app.admin.db).get(prop.id)!.status, 'pending')
    // A rename in code: renamed in the code, and the command that moves the values (the schema check passes).
    const ren = await propose(admin, [{ op: 'rename_field', type: 'person', path: 'name', to: 'fullName' }])
    assert.deepEqual(ren.prop.schema.problems, [])
    assert.match(ren.prop.schema.types[0].code, /name: 'fullName'/)
    assert.deepEqual(ren.prop.schema.moveValues, [`npx separe-server migration rename-field --project ${pid} --type person --from "name" --to fullName --no-schema`])
  } finally {
    assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  }
})

test('applyOps: each operation, and errors that name the change', () => {
  const own = JSON.parse(JSON.stringify(stored()))
  const r = applyOps(own, [{ op: 'add_field', type: 'person', field: { title: 'Tags', name: 'tags', kind: 'multiSelect', options: ['a', 'b'] } }, { op: 'update_field', type: 'person', path: 'tags', options: ['b', 'c'] }])
  assert.deepEqual((r.types.find((t) => t.name === 'person')!.fields as any[]).find((f: any) => f.name === 'tags'), { name: 'tags', title: 'Tags', type: 'array', of: [{ type: 'string' }], options: { list: ['b', 'c'] } })
  assert.throws(() => applyOps(own, [{ op: 'add_type', type: 'person', fields: [] }]), (e: any) => e.code === 'schema_change_invalid' && /Change 1 \(add_type\)/.test(e.message))
  assert.throws(() => applyOps(own, [{ op: 'update_field', type: 'person', path: 'name' }]), (e: any) => /nothing to change/.test(e.message))
  assert.throws(() => applyOps(own, [{ op: 'add_field', type: 'ghost', field: { name: 'x', kind: 'text' } }]), (e: any) => /does not exist/.test(e.message))
  assert.throws(() => applyOps(own, [{ op: 'update_field', type: 'person', path: 'name', options: ['x'], kind: 'number' }]), (e: any) => /not a select/.test(e.message))
})

test('custom agents: the same proposal path; a destructive change waits for a person in Tasks at autonomy auto', async () => {
  const a = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: true, name: 'Modeller', slug: 'modeller', role: 'editor', autonomy: 'auto', tools: { toolsets: ['core'] } } })
  assert.equal(a.status, 201, a.text)
  fake.script = [() => ({ calls: [{ name: 'propose_schema_change', args: { summary: 'Drop the notes field', changes: [{ op: 'remove_field', type: 'project', path: 'notes' }] } }] }), () => ({ text: 'Proposed removing notes.' })]
  const s = await call('POST', `/v1/projects/${pid}/ai/runs`, { body: { agent: 'modeller', task: 'Remove the notes field from projects' }, ...as(admin) })
  assert.equal(s.status, 202, s.text)
  const run = await agentRunner(app).runToEnd(s.json.run.id)
  assert.equal(run!.status, 'succeeded', JSON.stringify(run!.error))
  assert.ok(typeOf('project').fields.some((f: any) => f.name === 'notes'), 'nothing removed by the agent')
  const tasks = await call('GET', `/v1/projects/${pid}/tasks?kind=ai_proposal&full=1`, as(admin))
  const task = tasks.json.tasks.find((t: any) => t.details.runId === s.json.run.id)
  assert.ok(task, JSON.stringify(tasks.json))
  assert.equal(task.details.view.kind, 'schema')
  assert.equal(task.details.view.schema.destructive, true)
  assert.ok(!('schemaPlan' in task.details.view), 'the plan stays on the server')
  assert.equal(task.canDecide, true)
  // People without schema:write cannot decide it; tokens never.
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks/${task.id}`, as(editor))).json.task?.canDecide ?? false, false)
  const byEditor = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [task.id], decision: 'approve' }, ...as(editor) })
  assert.equal(byEditor.json.results[0].ok, false)
  const ok = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [task.id], decision: 'approve' }, ...as(admin) })
  assert.equal(ok.json.results[0].ok, true, ok.text)
  assert.ok(!typeOf('project').fields.some((f: any) => f.name === 'notes'), 'applied by the person')
  const again = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [task.id], decision: 'approve' }, ...as(admin) })
  assert.equal(again.json.results[0].ok, false, 'single use')
})

// ------------------------------------------------------------------------------------------------ TES-456 review

test('review D1: the impact (counts, sample ids, what would fail) only for people who could apply; never to the model', async () => {
  const r = await propose(peopleOnly, [{ op: 'update_field', type: 'project', path: 'budget', validation: { regex: '^9' } }])
  const card = r.prop.schema
  assert.equal(card.impactHidden, true)
  assert.equal(card.documents, null)
  assert.equal(card.forceRequired, false)
  assert.deepEqual(card.types.map((t: any) => [t.impact, t.removedWithData]), [[null, []]])
  assert.deepEqual(card.alsoAffects, [])
  assert.ok(!/pr[123]/.test(JSON.stringify(r.prop)), 'no document id anywhere in the proposal')
  assert.ok(card.types[0].changes.some((c: any) => c.path === 'project.budget'), 'the diff is there')
  // Stored and read back the same way (the conversation).
  assert.ok(!/pr[123]/.test(JSON.stringify(proposalStore(app.admin.db).get(r.prop.id)!.result)))
  // A removal: no "values leave the schema" counts either; destructive comes from the diff alone.
  const rm = await propose(peopleOnly, [{ op: 'remove_field', type: 'project', path: 'budget' }])
  assert.deepEqual(rm.prop.schema.types[0].removedWithData, [])
  assert.equal(rm.prop.schema.destructive, true)
  // The model never gets counts, sample ids or what would fail, also when the person may see them.
  const full = await propose(admin, [{ op: 'update_field', type: 'project', path: 'budget', validation: { regex: '^9' } }, { op: 'rename_field', type: 'project', path: 'title', to: 'name' }])
  assert.equal(full.prop.schema.impactHidden, false)
  assert.ok(full.prop.schema.types[0].impact.sample.length > 0, 'the person who could apply sees the samples')
  assert.ok(!/pr[123]|wouldFail|sample|documents|forceRequired/.test(full.toolResult.content), full.toolResult.content)
})

test('review D2: a kind change keeps audience, hidden, the AI exclusion and private references; changes to them show on the card', async () => {
  const keep = await propose(admin, [{ op: 'update_field', type: 'memberProfile', path: 'phone', kind: 'select' }])
  const plan = schemaPlanOf(proposalStore(app.admin.db).get(keep.prop.id))!
  const phone = (plan.types[0].fields as any[]).find((f) => f.name === 'phone')
  assert.equal(phone.audience, 'private')
  assert.equal(phone.hidden, true)
  assert.deepEqual(phone.options.aiAssist, { exclude: true })
  assert.ok(!keep.prop.schema.types[0].changes.some((c: any) => c.kind === 'field_access_changed'))
  // A list of references keeps allowPrivateRef on its reference.
  const refs = applyOps(JSON.parse(JSON.stringify(stored())), [{ op: 'update_field', type: 'person', path: 'manager', kind: 'references', targets: ['person'] }])
  assert.equal((refs.types.find((t) => t.name === 'person')!.fields as any[]).find((f) => f.name === 'manager').of[0].allowPrivateRef, true)
  // A kind where the setting cannot stay (a reference becomes text): shown on the card, destructive.
  const lost = await propose(admin, [{ op: 'update_field', type: 'person', path: 'manager', kind: 'text' }])
  const access = lost.prop.schema.types[0].changes.find((c: any) => c.kind === 'field_access_changed')
  assert.ok(access, JSON.stringify(lost.prop.schema.types[0].changes))
  assert.match(access.after, /private documents: no/)
  assert.equal(access.destructive, true)
  // A free text field that becomes a list of choices reads so, not as "Options removed".
  const choices = await propose(admin, [{ op: 'update_field', type: 'person', path: 'name', kind: 'select' }, { op: 'update_field', type: 'person', path: 'name', options: ['Ann', 'Ben'] }])
  const c = choices.prop.schema.types[0].changes.find((x: any) => x.path === 'person.name')
  assert.equal(c.text, 'Now a list of choices')
})

test('review D3: two applies at once run one after the other; the second is stale instead of saving over the first', async () => {
  const access = app.identity.access({ kind: 'user', user: app.admin.userById(admin.user.id)! } as never, pid)
  assert.ok(typeOf('person').fields.some((f: any) => f.name === 'name'))
  const p1 = await buildSchemaProposal(app, access, { ops: [{ op: 'rename_field', type: 'person', path: 'name', to: 'displayName' }] })
  const p2 = await buildSchemaProposal(app, access, { ops: [{ op: 'add_field', type: 'person', field: { title: 'Email', name: 'email', kind: 'text' } }] })
  const first = applySchemaProposal(app, access, p1.plan)
  const second = applySchemaProposal(app, access, p2.plan)
  await first
  await assert.rejects(second, (e: any) => e.code === 'schema_proposal_stale')
  const names = typeOf('person').fields.map((f: any) => f.name)
  assert.ok(names.includes('displayName') && !names.includes('name') && !names.includes('email'), JSON.stringify(names))
})

test('review D4: a schema change the requester cannot apply goes to Tasks; people with schema:write apply it there (also without the agents module)', async () => {
  const ed = await propose(editor, [{ op: 'add_field', type: 'person', field: { title: 'Nickname', name: 'nickname', kind: 'text' } }])
  assert.equal(ed.prop.schema.apply.can, false)
  const sent = await call('POST', `/p/${pid}/v1/ai/assistant/production/proposals/${ed.prop.id}/request`, { body: { conversationId: ed.conv }, ...as(editor) })
  assert.equal(sent.status, 200, sent.text)
  assert.match(sent.json.taskId, /^aiprop:/)
  const conversation = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${ed.conv}`, as(editor))
  const view = conversation.json.messages.flatMap((m: any) => m.proposals).find((p: any) => p.id === ed.prop.id)
  assert.deepEqual([view.status, view.sentToTasks], ['discarded', sent.json.taskId])
  assert.equal((await call('POST', `/p/${pid}/v1/ai/assistant/production/proposals/${ed.prop.id}/request`, { body: { conversationId: ed.conv }, ...as(editor) })).json.error.code, 'proposal_decided', 'once')
  assert.ok(activity('ai.proposal_sent_to_tasks').some((e: any) => e.details?.proposalId === ed.prop.id))
  // Someone else's proposal cannot be sent.
  assert.equal((await call('POST', `/p/${pid}/v1/ai/assistant/production/proposals/${ed.prop.id}/request`, { body: { conversationId: ed.conv }, ...as(admin) })).status, 404)
  // Tasks, with the agents module off for the project: the admin sees it with the impact and may decide; the editor may not.
  app.admin.updateProject(pid, { settings: { modules: { agents: false } } } as never)
  try {
    const list = await call('GET', `/v1/projects/${pid}/tasks?kind=ai_proposal&full=1`, as(admin))
    const task = list.json.tasks.find((t: any) => t.id === sent.json.taskId)
    assert.ok(task, JSON.stringify(list.json))
    assert.equal(task.canDecide, true)
    assert.equal(task.requestedBy.kind, 'user')
    assert.equal(task.details.view.schema.impactHidden, false)
    assert.equal(typeof task.details.view.schema.documents, 'number')
    const asEditor = await call('GET', `/v1/projects/${pid}/tasks/${sent.json.taskId}`, as(editor))
    assert.equal(asEditor.json.task.canDecide, false)
    assert.equal(asEditor.json.task.details.view.schema.impactHidden, true, 'the editor sees no counts')
    const byEditor = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [sent.json.taskId], decision: 'approve' }, ...as(editor) })
    assert.equal(byEditor.json.results[0].ok, false)
    const ok = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [sent.json.taskId], decision: 'approve' }, ...as(admin) })
    assert.equal(ok.json.results[0].ok, true, ok.text)
    assert.ok(typeOf('person').fields.some((f: any) => f.name === 'nickname'))
  } finally {
    app.admin.updateProject(pid, { settings: { modules: {} } } as never)
  }
})

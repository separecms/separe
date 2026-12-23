// TES-583: write scopes and agents: the AI's own writes, personal agent tokens, tokens linked to an AI agent, an agent's
// call that waits for approval, handed-over plans, and the largest filter on a large bulk. The model is a stand-in.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { releases } from '../src/releases/service.ts'
import { MAX_WRITE_FILTER } from '../src/auth/write-scope.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import type { Ctx } from '../src/content/types.ts'

class Fake implements LlmProvider {
  name = 'fake'; model = 'fake-1'; calls = 0
  async complete(req: LlmRequest) {
    this.calls++
    const props = (req.jsonSchema as { properties?: Record<string, { type?: string }> }).properties ?? {}
    return { output: Object.fromEntries(Object.entries(props).map(([k, s]) => [k, s.type === 'number' ? 1 : `AI ${k}`])), usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const P = `/v1/projects/${pid}`, A = `/p/${pid}/v1`
type Auth = { cookie?: string; csrf?: string; token?: string } | null
const send = (a: Auth, method: string, path: string, body?: unknown) => call(method, path, { ...(a ?? {}), ...(body === undefined ? {} : { body }) })
const mutate = (a: Auth, mutations: unknown[]) => send(a, 'POST', `${A}/data/mutate/production`, { mutations })
const ok = (r: Res) => { assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = (r: Res, code: string) => { assert.equal(r.status, 403, r.text); assert.equal(r.json.error.code, code, r.text) }
const ds = () => app.admin.dataset(pid, 'production')!
const raw = (id: string) => app.store.load(ds()).get(id) as Record<string, any> | undefined
const EDITOR = ['content:read', 'content:write', 'content:publish', 'assets:write', 'ai:use']
const NORTH = 'team == "north"'
let n = 0
const person = async (writeScope: unknown, permissions = EDITOR) => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Agents ${++n}`, permissions, writeScope } })
  assert.equal(r.status, 201, r.text)
  const m = await h.member(`agents${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf, user: m.user, role: r.json.role.id as string }
}
/** A member's personal agent token (their password is the harness's). */
const personal = async (p: Awaited<ReturnType<typeof person>>, permissions = EDITOR) => (ok(await send({ cookie: p.cookie, csrf: p.csrf }, 'POST', '/v1/auth/agent-tokens', { currentPassword: 'member-password-1', label: 'agent', permissions })) as { secret: string }).secret
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result; assert.ok(res, r.text)
  return { isError: !!res.isError, text: res.content[0].text as string }
}

test('setup', async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'team', type: 'string', options: { aiAssist: { exclude: true } } }] },
  ] } } }))
  ok(await mutate(null, [{ create: { _id: 'n1', _type: 'note', title: 'One', team: 'north' } }, { create: { _id: 's1', _type: 'note', title: 'Two', team: 'south' } }]))
})

test('AI actions: refused before the model is asked, in a dry run too, and a new document starts inside the limit', async () => {
  const p = await person({ filter: NORTH }), f = await person({ fields: ['summary'] })
  const ai = (a: Auth, body: Record<string, unknown>) => send(a, 'POST', `${A}/agent/action/production`, body)
  const before = fake.calls
  for (const dryRun of [true, false]) {
    refused(await ai(p, { action: 'transform', documentId: 's1', paths: ['title'], instruction: 'x', dryRun }), 'document_out_of_scope')
    refused(await ai(f, { action: 'transform', documentId: 's1', paths: ['title'], instruction: 'x', dryRun }), 'field_not_writable')
    refused(await ai(f, { action: 'generate', type: 'note', instruction: 'x', dryRun }), 'field_not_writable')
  }
  assert.equal(fake.calls, before, 'no model call was paid for')
  ok(await ai(p, { action: 'transform', documentId: 'n1', paths: ['title'], instruction: 'x' }))
  const made = ok(await ai(p, { action: 'generate', type: 'note', instruction: 'x' }))
  const id = JSON.stringify(made).match(/drafts\.([\w-]+)/)?.[1] ?? made.documents?.[0]?.id
  assert.equal(raw(`drafts.${id}`)?.team, 'north')
  // A proposal is asked again when it is applied: the role is narrower now.
  const dry = ok(await ai(p, { action: 'transform', documentId: 'n1', paths: ['title'], instruction: 'x', dryRun: true }))
  ok(await call('PATCH', `${P}/roles/${p.role}`, { body: { writeScope: { filter: 'team == "nobody"' } } }))
  refused(await ai(p, { apply: dry.proposalId }), 'document_out_of_scope')
})

test('a personal agent token carries the limit of its person', async () => {
  const p = await person({ filter: NORTH, fields: ['title'] })
  const token = await personal(p)
  const seen = await tool(token, 'get_project_context', { project: pid }); assert.match(seen.text, /team == /)
  const edit = (id: string, set: Record<string, unknown>) => tool(token, 'edit_document', { project: pid, id, set })
  const no = await edit('s1', { title: 'x' }); assert.ok(no.isError); assert.match(no.text, /document_out_of_scope/)
  const field = await edit('n1', { summary: 'x' }); assert.match(field.text, /field_not_writable/)
  const yes = await edit('n1', { title: 'By an agent' }); assert.ok(!yes.isError, yes.text)
  // The person's role changes: the token follows at once.
  ok(await call('PATCH', `${P}/roles/${p.role}`, { body: { writeScope: { fields: ['summary'] } } }))
  assert.match((await edit('n1', { title: 'y' })).text, /field_not_writable/)
})

test('a token linked to an AI agent keeps its own limit', async () => {
  const a = await call('POST', `${P}/ai/agents`, { body: { name: 'Helper', slug: 'helper', enabled: true, role: 'editor', autonomy: 'auto', requireApproval: [], tools: { toolsets: ['all'] }, limits: { runsPerDay: 10 }, budget: null } })
  assert.equal(a.status, 201, a.text)
  const t = ok(await call('POST', `${P}/tokens`, { body: { label: 'Linked', permissions: ['content:read', 'content:write'], writeScope: { filter: NORTH } } }))
  ok(await call('PATCH', `${P}/tokens/${t.token.id}`, { body: { agentId: 'helper', currentPassword: 'owner-password-1' } }))
  const no = await tool(t.secret, 'edit_document', { project: pid, id: 's1', set: { title: 'x' } }); assert.match(no.text, /document_out_of_scope/)
  const yes = await tool(t.secret, 'edit_document', { project: pid, id: 'n1', set: { title: 'Linked' } }); assert.ok(!yes.isError, yes.text)
})

test('a plan is handed over only to someone who may publish the document', async () => {
  const p = await person({ filter: NORTH })
  ok(await mutate(null, [{ create: { _id: 'drafts.s1', _type: 'note', title: 'Two, later', team: 'south' } }]))
  const svc = releases(app), ctx = (user: unknown): Ctx => ({ project: app.project(pid), ds: ds(), access: app.identity.access({ kind: 'user', user } as never, pid) })
  const schedule = { documentId: 's1', action: 'publish' as const }
  assert.equal((svc.mayPublish(ctx(p.user), { schedule } as never) as { code?: string } | null)?.code, 'document_out_of_scope')
  assert.equal(svc.mayPublish(ctx(p.user), { schedule: { ...schedule, documentId: 'n1' } } as never), null)
})

test('the largest filter stays within its budget on a bulk of 500', async () => {
  const part = (i: number) => `team == "t${i}"`
  let filter = NORTH; for (let i = 0; filter.length + part(i).length + 4 <= MAX_WRITE_FILTER; i++) filter += ` || ${part(i)}`
  const p = await person({ filter })
  ok(await mutate(null, Array.from({ length: 500 }, (_, i) => ({ create: { _id: `b${i}`, _type: 'note', title: `B${i}`, team: i % 2 ? 'north' : 'south' } }))))
  const r = ok(await send(p, 'POST', `${A}/data/bulk/production`, { ids: Array.from({ length: 500 }, (_, i) => `b${i}`), action: 'setField', params: { field: 'title', value: 'Bulk' } }))
  const by = (s: string) => r.results.filter((x: { status: string }) => x.status === s)
  assert.equal(by('ok').length, 250); assert.ok(by('skipped').every((x: { code: string }) => x.code === 'document_out_of_scope'))
  assert.equal(raw('b0')!.title, 'B0'); assert.equal(raw('drafts.b0'), undefined)
})

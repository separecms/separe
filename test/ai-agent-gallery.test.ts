// TES-844: the agent template gallery (src/ai/agent-gallery.ts). Built-in ready agents listed with this project's
// defaults next to the organization's templates; a dry run saves nothing; invalid params; the agent is created off with
// a write scope of the chosen type, under a free slug; an organization template of the same slug wins; the agent path
// (list_ai_agents { templates }, upsert_ai_agent { template }); the denials. No model is called.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/v1/projects/${pid}`
const deployed = await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [
  { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
] } } })
assert.ok(deployed.status < 300, deployed.text)
app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
const editor = await h.member('editor@gallery.test', 'editor')
const as = (w: { cookie: string; csrf: string }) => ({ cookie: w.cookie, csrf: w.csrf })
let rpc = 0
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = (await call('POST', '/mcp?toolsets=core,ai', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  return r.result?.isError ? { ok: false, data: JSON.parse(r.result.content[0].text).error } : { ok: !r.error, data: r.result?.structuredContent ?? r.error }
}

test('the gallery: built-in templates with this project\'s defaults; a dry run saves nothing; the agent is created off, scoped to its type', async () => {
  const list = await call('GET', `${P}/ai/agent-templates`)
  assert.equal(list.status, 200, list.text)
  const seo = list.json.builtIn.find((t: any) => t.id === 'seo-reviewer')
  assert.ok(seo, JSON.stringify(list.json.builtIn.map((t: any) => t.id)))
  assert.equal(seo.params[0].value, 'article', 'the preferred type this project has')
  assert.deepEqual(seo.agent, { role: 'contributor', autonomy: 'suggest', toolsets: ['core'], writes: ['article'] })
  assert.ok(list.json.builtIn.every((t: any) => t.title && t.description && t.steps.length), 'every card says what it does')

  const dry = await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'seo-reviewer', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.template, { id: 'seo-reviewer', source: 'built-in', title: 'SEO reviewer' })
  assert.match(dry.json.agent.instructions, /article documents/)
  assert.equal((await call('GET', `${P}/ai/agents/seo-reviewer`)).status, 404, 'a dry run saves nothing')

  const made = await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'seo-reviewer', params: { type: 'author' } } })
  assert.equal(made.status, 201, made.text)
  assert.deepEqual([made.json.agent.slug, made.json.agent.enabled, made.json.agent.autonomy], ['seo-reviewer', false, 'suggest'])
  assert.deepEqual(made.json.agent.scope.types.write, ['author'])
  const again = await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'seo-reviewer', name: 'SEO reviewer 2' } })
  assert.equal(again.json.agent.slug, 'seo-reviewer-2', 'the next free slug')
  assert.match(JSON.stringify((await call('GET', `${P}/activity?pageSize=50`)).json), /built-in template/)
})

test('invalid params, unknown fields and templates; an organization template of the same slug wins', async () => {
  const bad = await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'copy-editor', params: { type: 'nope', colour: 'red' } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_template_params')
  assert.deepEqual(bad.json.error.details.issues.map((i: any) => i.param), ['type', 'colour'])
  assert.equal((await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'copy-editor', role: 'editor' } })).status, 400, 'the rest changes on the agent afterwards')
  assert.equal((await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'nope' } })).json.error.code, 'ai_agent_template_not_found')
  // The translator needs a second language.
  const one = await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'translator', dryRun: true } })
  assert.equal(one.json.error?.code, 'invalid_template_params')
  // The organization's own template named like a built-in one is the one copied.
  const oid = app.admin.project(pid)!.organizationId
  const owner = app.admin.userByEmail('owner@sec.test')!
  app.identity.orgs.setMember(oid!, owner.id, 'administrator')
  const t = await call('POST', `/v1/organizations/${oid}/ai/agent-templates`, { body: { slug: 'link-checker', name: 'House link checker', role: 'viewer', tools: { toolsets: ['core'] }, instructions: 'Our own.' } })
  assert.equal(t.status, 201, t.text)
  const copy = await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'link-checker', dryRun: true } })
  assert.equal(copy.status, 200, copy.text)
  assert.equal(copy.json.agent.name, 'House link checker')
})

test('denials: editors and anonymous callers are refused; the agent path (list_ai_agents, upsert_ai_agent)', async () => {
  assert.equal((await call('GET', `${P}/ai/agent-templates`, as(editor))).status, 403)
  assert.equal((await call('POST', `${P}/ai/agents/from-template`, { body: { template: 'copy-editor' }, ...as(editor) })).status, 403)
  assert.equal((await call('GET', `${P}/ai/agent-templates`, { anonymous: true })).status, 401)
  // The agent path: list the templates, create one with a dry run, then for real.
  const tok = await h.token(['admin'])
  const listed = await mcp(tok, 'list_ai_agents', { templates: true })
  assert.ok(listed.ok, JSON.stringify(listed.data))
  assert.ok(listed.data.builtIn.some((t: any) => t.id === 'freshness-reviewer'))
  const dry = await mcp(tok, 'upsert_ai_agent', { template: 'freshness-reviewer', params: { type: 'article' }, dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.data))
  assert.equal(dry.data.dryRun, true)
  const made = await mcp(tok, 'upsert_ai_agent', { template: 'freshness-reviewer', slug: 'stale-pages' })
  assert.ok(made.ok, JSON.stringify(made.data))
  assert.deepEqual([made.data.agent.slug, made.data.agent.role, made.data.agent.enabled], ['stale-pages', 'viewer', false])
})

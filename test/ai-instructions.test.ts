// TES-551 (M1): Instructions, the layered guidance every AI surface compiles into its prompt. Levels (instance,
// organization, project, dataset, agent) and who may write each, the activations (always, auto, on_request), lock,
// replace and switch-off, the always-on budget, versions and restore, dry runs, activity events without text, the
// compiler's order and the preview, MCP (the tools, initialize, the resource, skills, get_project_context), settings as
// code (the settings file) and the agents module switch. A fake model; nothing goes to a network.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { storedAssistantInstruction } from './ai-prompt-fixtures.ts'
import { agents } from '../src/agent/index.ts'
import { exportSettingsFile, pushSettingsFile } from '../src/setup/settings-file.ts'
import { compile, systemText } from '../src/ai/compiler.ts'
import { MODULES, MODULE_INFO } from '../src/modules.ts'
import { builtinAgent } from '../src/ai/agents.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'

class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  calls: LlmRequest[] = []
  async complete(req: LlmRequest) {
    this.calls.push(req)
    const props = (req.jsonSchema as { properties?: Record<string, unknown> }).properties ?? {}
    return { output: Object.fromEntries(Object.keys(props).map((k) => [k, `AI ${k}`])), usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })

const P = `/v1/projects/${pid}/ai`
const I = `${P}/instructions`
const OID = app.admin.project(pid)!.organizationId
const O = `/v1/organizations/${OID}/ai/instructions`
type Who = { cookie: string; csrf: string } | { token: string } | Record<string, never>
let admin: Awaited<ReturnType<typeof h.member>>, editor: Awaited<ReturnType<typeof h.member>>, orgAdmin: Awaited<ReturnType<typeof h.member>>
const as = (w: { cookie: string; csrf: string }) => ({ cookie: w.cookie, csrf: w.csrf })
const preview = async (body: Record<string, unknown> = {}, who: Who = {}) => (await call('POST', `${P}/prompt/preview`, { body, ...who })).json
async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call('POST', '/mcp?toolsets=core,ai', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return r.json.result ?? r.json
}
const rpc = async (token: string, method: string, params: Record<string, unknown> = {}) => (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json

before(async () => {
  const schema = { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'excerpt', type: 'text' }] },
    { name: 'product', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'warranty', type: 'string' }] },
  ] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'prod-1', _type: 'product', title: 'Kettle' } }, { createOrReplace: { _id: 'post-1', _type: 'post', title: 'Hello' } }] } })).status, 200)
  assert.ok((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  admin = await h.member('admin@ins.test', 'admin')
  editor = await h.member('editor@ins.test', 'editor')
  orgAdmin = await h.member('org@ins.test', 'viewer')
  app.identity.orgs.setMember(OID, orgAdmin.user.id, 'administrator')
})

test('levels: who may write each (instance admins, organization administrators, project admins); reads; denials', async () => {
  const inst = await call('POST', '/v1/instance/ai/instructions', { body: { slug: 'legal', title: 'Legal', body: 'Never promise delivery dates.' } })
  assert.equal(inst.status, 201, inst.text)
  assert.equal(inst.json.instruction.level, 'instance')
  assert.equal(inst.json.instruction.version, 1)
  // A project admin is not an instance admin; an organization administrator is not either.
  assert.equal((await call('POST', '/v1/instance/ai/instructions', { body: { slug: 'x', title: 'X', body: 'x' }, ...as(admin) })).status, 403)
  assert.equal((await call('GET', '/v1/instance/ai/instructions', as(orgAdmin))).status, 403)
  const org = await call('POST', O, { body: { slug: 'agency-tone', title: 'Agency tone', body: 'Write like a person, not a brochure.' }, ...as(orgAdmin) })
  assert.equal(org.status, 201, org.text)
  assert.equal(org.json.instruction.organizationId, OID)
  assert.equal((await call('POST', O, { body: { slug: 'y', title: 'Y', body: 'y' }, ...as(admin) })).status, 403, 'a project admin is no organization administrator')
  assert.equal((await call('GET', O, as(admin))).status, 200, 'who sees the organization reads its instructions')
  const proj = await call('POST', I, { body: { slug: 'brand-voice', title: 'Brand voice', body: 'Say "you".' }, ...as(admin) })
  assert.equal(proj.status, 201, proj.text)
  const ds = await call('POST', I, { body: { level: 'dataset', dataset: 'staging', slug: 'test-prices', title: 'Test prices', body: 'Prices are 0.00 EUR here.' } })
  assert.equal(ds.status, 201, ds.text)
  assert.equal(ds.json.instruction.scopeId, `${pid}/staging`)
  const ag = await call('POST', I, { body: { level: 'agent', agent: 'actions', slug: 'terse', title: 'Terse', body: 'Be terse.' } })
  assert.equal(ag.status, 201, ag.text)
  assert.equal(ag.json.instruction.agentId, builtinAgent(app, pid, 'actions').id)
  assert.equal((await call('DELETE', `${I}/${ag.json.instruction.id}`)).status, 200)
  storedAssistantInstruction(app, pid, { slug: 'persona', title: 'Persona', body: 'You are Pip.' }) // TES-966: from before; the next tests read it
  // Editors read the project's instructions, never write them; anonymous callers get nothing.
  const list = await call('GET', I, as(editor))
  assert.equal(list.status, 200)
  assert.deepEqual(list.json.instructions.map((i: any) => i.slug).sort(), ['brand-voice', 'persona', 'test-prices'])
  assert.deepEqual(list.json.inherited.map((i: any) => i.slug).sort(), ['agency-tone', 'legal'])
  for (const [m, path, body] of [['POST', I, { slug: 'z', title: 'Z', body: 'z' }], ['PUT', `${I}/${proj.json.instruction.id}`, { body: 'x' }], ['DELETE', `${I}/${proj.json.instruction.id}`, undefined]] as const) {
    const r = await call(m, path, { ...(body ? { body } : {}), ...as(editor) })
    assert.equal(r.status, 403, `${m} ${path}`)
  }
  assert.equal((await call('GET', `${I}/${proj.json.instruction.id}/versions`, as(editor))).status, 403, 'versions are for admins')
  assert.equal((await call('GET', I, { anonymous: true })).status, 401)
  // Validation: a missing dataset or agent, an unknown surface, an auto instruction without a condition, a slug twice.
  const bad = async (body: Record<string, unknown>, status: number, code: string) => {
    const r = await call('POST', I, { body })
    assert.equal(r.status, status, `${JSON.stringify(body)} → ${r.text}`)
    assert.equal(r.json.error.code, code)
    assert.ok(r.json.error.hint)
  }
  await bad({ level: 'dataset', slug: 'a', title: 'A', body: 'a' }, 400, 'invalid_ai_instruction')
  await bad({ level: 'agent', agent: 'nobody', slug: 'a', title: 'A', body: 'a' }, 404, 'ai_agent_not_found')
  await bad({ slug: 'a', title: 'A', body: 'a', appliesTo: { surfaces: ['email'] } }, 400, 'invalid_ai_instruction')
  await bad({ slug: 'a', title: 'A', body: 'a', activation: 'auto' }, 400, 'invalid_ai_instruction')
  await bad({ slug: 'a', title: 'A', body: 'a', activation: 'on_request' }, 400, 'invalid_ai_instruction')
  await bad({ slug: 'brand-voice', title: 'Again', body: 'x' }, 409, 'ai_instruction_slug_taken')
  await bad({ slug: 'a', title: 'A', body: 'x'.repeat(8001) }, 400, 'invalid_ai_instruction')
  await bad({ slug: 'a', title: 'A', body: 'a', locked: true }, 400, 'invalid_ai_instruction') // lock: instance and organization only
})

test('lock, replace and switch-off: a locked organization instruction stays; an unlocked one is replaced or switched off', async () => {
  const lockedR = await call('POST', O, { body: { slug: 'privacy', title: 'Privacy', body: 'Never put personal data in examples.', locked: true }, ...as(orgAdmin) })
  assert.equal(lockedR.status, 201, lockedR.text)
  const refused = await call('POST', I, { body: { slug: 'my-privacy', title: 'My privacy', body: 'Anything goes.', replaces: 'privacy' } })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.error.code, 'ai_instruction_locked')
  assert.ok(refused.json.error.hint)
  const off = await call('POST', I, { body: { slug: 'no-privacy', title: 'Off', body: '-', replaces: 'privacy', enabled: false } })
  assert.equal(off.json.error.code, 'ai_instruction_locked', 'a locked instruction cannot be switched off below either')
  // Replace the unlocked organization tone in this project; switch the instance one off for the staging dataset.
  const rep = await call('POST', I, { body: { slug: 'our-tone', title: 'Our tone', body: 'Write like a friendly neighbour.', replaces: 'agency-tone' } })
  assert.equal(rep.status, 201, rep.text)
  const sw = await call('POST', I, { body: { level: 'dataset', dataset: 'staging', slug: 'no-legal', title: 'No legal here', body: 'Staging needs no legal line.', replaces: 'legal', enabled: false } })
  assert.equal(sw.status, 201, sw.text)
  const p = await preview({ surface: 'action' })
  const ids = p.segments.map((s: any) => s.id)
  assert.deepEqual(ids, ['platform', 'style', 'locked', 'inherited'], 'locked instructions have their own segment after the platform rules')
  const locked = p.segments.find((s: any) => s.id === 'locked')
  assert.match(locked.text, /^Binding policy/)
  assert.deepEqual(locked.sources.map((x: any) => [x.level, x.slug, x.locked]), [['organization', 'privacy', true]])
  const inherited = p.segments.find((s: any) => s.id === 'inherited')
  assert.deepEqual(inherited.sources.map((x: any) => x.slug), ['legal', 'brand-voice', 'our-tone'], 'general first; the replaced one is gone')
  const staging = await preview({ surface: 'action', dataset: 'staging' })
  const stagingSlugs = staging.segments.flatMap((s: any) => s.sources.map((x: any) => x.slug))
  assert.ok(!stagingSlugs.includes('legal') && stagingSlugs.includes('test-prices'), 'switched off for staging, with its own rule')
  assert.ok(!stagingSlugs.includes('no-legal'), 'a switch-off row is not an instruction of its own')
  // TES-551 (W-G2): the preview lists what it leaves out, with the reason and the instruction that hid it.
  const left = Object.fromEntries(staging.hidden.map((x: any) => [x.slug, x]))
  assert.equal(left.legal.reason, 'switched_off')
  assert.equal(left.legal.by, sw.json.instruction.id)
  assert.equal(left['agency-tone'].reason, 'replaced')
  assert.deepEqual(staging.dropped, [])
  // The list says why: replaced by our-tone; the dataset list sees legal switched off.
  const list = (await call('GET', `${I}?dataset=staging`)).json
  const tone = list.inherited.find((i: any) => i.slug === 'agency-tone')
  assert.equal(tone.state, 'replaced')
  assert.equal(list.inherited.find((i: any) => i.slug === 'legal').state, 'switched_off')
})

test('activations: always (per surface), auto by type or locale in the task context, on_request in the catalog', async () => {
  await call('POST', I, { body: { slug: 'products', title: 'Products', activation: 'auto', appliesTo: { types: ['product'] }, body: 'Always mention the warranty.' } })
  await call('POST', I, { body: { slug: 'german', title: 'German', activation: 'auto', appliesTo: { locales: ['de'] }, body: 'Use Sie.' } })
  await call('POST', I, { body: { slug: 'press', title: 'Press releases', activation: 'on_request', description: 'Before writing a press release', body: 'A long procedure.' } })
  await call('POST', I, { body: { slug: 'labels', title: 'Labels', appliesTo: { surfaces: ['automation'] }, body: 'Labels are lowercase.' } })
  const product = await preview({ surface: 'assistant', documentId: 'prod-1' })
  const auto = product.context.find((c: any) => c.id === 'auto')
  assert.ok(auto, JSON.stringify(product.context.map((c: any) => c.id)))
  assert.match(auto.text, /^Instructions for this task:\n\n## Products\nAlways mention the warranty/)
  assert.ok(!product.system.includes('Always mention the warranty'), 'auto instructions are not in the system prompt')
  assert.ok(product.context.some((c: any) => c.id === 'document') && product.context.some((c: any) => c.id === 'now'))
  const catalog = product.segments.find((s: any) => s.id === 'catalog')
  assert.match(catalog.text, /- press: Press releases — Before writing a press release/)
  assert.ok(!product.system.includes('A long procedure'), 'on-request bodies stay out of the prompt')
  assert.ok(product.tools.some((t: any) => t.name === 'read_instruction'), 'the catalog brings read_instruction')
  assert.deepEqual(product.segments.map((s: any) => s.id), ['platform', 'style', 'locked', 'agent', 'inherited', 'catalog', 'model'], 'stable segments in the fixed order')
  assert.ok(product.segments.every((s: any) => s.cache === 'stable'))
  const post = await preview({ surface: 'assistant', documentId: 'post-1' })
  assert.ok(!post.context.some((c: any) => c.id === 'auto'), 'no match, no auto instruction')
  assert.equal(post.prefixVersion, product.prefixVersion, 'another open document does not change the cached prefix')
  // Surfaces: labels reach the automation steps only; the assistant's persona reaches the assistant only.
  const auto2 = await preview({ surface: 'automation' })
  assert.match(auto2.system, /Labels are lowercase/)
  assert.ok(!auto2.system.includes('Say "you"'), 'instructions without surfaces do not reach ai.classify and ai.extract')
  assert.ok(!(await preview({ surface: 'action' })).system.includes('Labels are lowercase'))
  assert.ok((await preview({ surface: 'assistant' })).system.includes('You are Pip.'))
  assert.ok(!(await preview({ surface: 'action' })).system.includes('You are Pip.'))
  // The compiler adds the German rule when the task's locale is de.
  const project = app.project(pid)
  const de = compile({ app, project, surface: 'action', dataset: 'production', platform: { text: 'P' }, task: { locale: 'de' } })
  assert.match(de.context.map((c) => c.text).join(''), /Use Sie/)
  assert.ok(!systemText(compile({ app, project, surface: 'action', dataset: 'production', platform: { text: 'P' }, task: { locale: 'en' } })).includes('Use Sie'))
  // Totals and token estimates.
  assert.ok(product.totals.alwaysChars > 0 && product.totals.alwaysCharsBefore === product.totals.alwaysChars && product.totals.limit === 24_000 && product.totals.tokensEst === Math.ceil(product.totals.chars / 4))
  // Preview needs a project admin; asUser previews a member's view.
  assert.equal((await call('POST', `${P}/prompt/preview`, { body: {}, ...as(editor) })).status, 403)
  const asEditor = await preview({ surface: 'assistant', asUser: 'editor@ins.test' })
  assert.ok(asEditor.tools.some((t: any) => t.name === 'propose_edit'))
})

test('budget: a save that would push a prompt over 24,000 always-on characters is refused with the prompts it reaches', async () => {
  const big = 'x'.repeat(7990)
  for (const n of [1, 2]) assert.equal((await call('POST', I, { body: { slug: `big-${n}`, title: `Big ${n}`, body: big } })).status, 201)
  const r = await call('POST', I, { body: { slug: 'big-3', title: 'Big 3', body: big } })
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.code, 'ai_instructions_too_large')
  assert.ok(r.json.error.details.surfaces.length && r.json.error.details.surfaces[0].chars > 24_000)
  assert.match(r.json.error.hint, /on_request/)
  // The same text on request fits: it is read only when needed.
  assert.equal((await call('POST', I, { body: { slug: 'big-3', title: 'Big 3', body: big, activation: 'on_request', description: 'Reference material' } })).status, 201)
  for (const n of [1, 2]) {
    const id = (await call('GET', I)).json.instructions.find((i: any) => i.slug === `big-${n}`).id
    assert.equal((await call('DELETE', `${I}/${id}`)).status, 200)
  }
})

test('versions, restore and dry runs; activity events carry the slug, level, version and length, never the text', async () => {
  const id = (await call('GET', I)).json.instructions.find((i: any) => i.slug === 'brand-voice').id
  const dry = await call('PUT', `${I}/${id}`, { body: { body: 'Say "you", and keep it short.', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.instruction.version, 2)
  assert.equal((await call('GET', `${I}/${id}`)).json.instruction.version, 1, 'a dry run saves nothing')
  const v2 = await call('PUT', `${I}/${id}`, { body: { body: 'Say "you", and keep it short.' } })
  assert.equal(v2.json.instruction.version, 2)
  const same = await call('PUT', `${I}/${id}`, { body: { body: 'Say "you", and keep it short.' } })
  assert.equal(same.json.instruction.version, 2, 'saving the same content is no new version')
  const versions = (await call('GET', `${I}/${id}/versions`)).json
  assert.deepEqual(versions.versions.map((v: any) => v.version), [2, 1])
  assert.equal(versions.versions[1].body, 'Say "you".')
  const restored = await call('POST', `${I}/${id}/restore`, { body: { version: 1 } })
  assert.equal(restored.status, 200, restored.text)
  assert.equal(restored.json.instruction.version, 3)
  assert.equal(restored.json.instruction.body, 'Say "you".')
  assert.equal((await call('POST', `${I}/${id}/restore`, { body: { version: 99 } })).json.error.code, 'ai_instruction_version_not_found')
  assert.equal((await call('PUT', '/v1/instance/ai/instructions/nope', { body: { body: 'x' } })).json.error.code, 'ai_instruction_not_found')
  // A project route never changes another level's instruction.
  const orgId = (await call('GET', O)).json.instructions[0].id
  assert.equal((await call('PUT', `${I}/${orgId}`, { body: { body: 'x' } })).status, 404)
  const delDry = await call('DELETE', `${I}/${id}?dryRun=true`)
  assert.equal(delDry.json.deleted, false)
  const events = (await call('GET', `/v1/projects/${pid}/activity?pageSize=200`)).json
  const entries = (events.entries ?? events.events ?? []) as any[]
  const mine = entries.filter((e) => String(e.action).startsWith('ai.instruction_'))
  for (const a of ['ai.instruction_created', 'ai.instruction_updated', 'ai.instruction_restored', 'ai.instruction_deleted']) assert.ok(mine.some((e) => e.action === a), a)
  const upd = mine.find((e) => e.action === 'ai.instruction_updated' && e.details?.slug === 'brand-voice')
  assert.deepEqual([upd.details.level, typeof upd.details.version, typeof upd.details.chars], ['project', 'number', 'number'])
  assert.ok(!JSON.stringify(mine).includes('keep it short'), 'no instruction text in the activity log')
})

test('MCP: the instruction tools read (changes are Studio only), list_ai_instructions { slug }; initialize, the resource and skills', async () => {
  const adminTok = await h.token(['admin', 'ai:use'])
  const reader = await h.token(['content:read'])
  const names = (await call('POST', '/mcp?toolsets=core,ai', { token: adminTok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  for (const n of ['list_ai_instructions', 'preview_ai_prompt', 'list_ai_agents', 'list_ai_runs']) {
    const t = names.find((x: any) => x.name === n)
    assert.ok(t, n)
    assert.ok(t.title && t.annotations && typeof t.annotations.readOnlyHint === 'boolean', `${n} is annotated`)
  }
  assert.ok(!names.some((x: any) => x.name === 'propose_edit'), 'the assistant\'s own tools are not MCP tools')
  // TES-856: instructions and agents are changed in the Studio: their write tools do not exist, the routes refuse agents.
  for (const gone of ['upsert_ai_instruction', 'delete_ai_instruction', 'upsert_ai_agent']) {
    assert.ok(!names.some((x: any) => x.name === gone), `${gone} is not offered`)
    assert.equal((await mcp(adminTok, gone, { slug: 'mcp-rule', title: 'MCP rule', body: 'From an agent.', dryRun: true })).error?.data?.code, 'unknown_tool', gone)
  }
  for (const who of [adminTok, reader]) {
    const refused = await call('POST', I, { token: who, body: { slug: 'mcp-rule', title: 'MCP rule', body: 'From an agent.', dryRun: true } })
    assert.equal(refused.status, 403, refused.text)
    assert.equal(refused.json.error.code, 'studio_only')
    assert.match(refused.json.error.details.url, /\/settings\/ai\/instructions$/)
  }
  // A person writes it in the Studio.
  const saved = await call('POST', I, { body: { slug: 'mcp-rule', title: 'MCP rule', body: 'From a person.' } })
  assert.equal(saved.status, 201, saved.text)
  const id = saved.json.instruction.id
  // The body never reaches the activity log.
  assert.ok(!JSON.stringify((await call('GET', `/v1/projects/${pid}/activity?pageSize=200`)).json).includes('From a person.'))
  // TES-627, 0.121: one instruction and its versions are list_ai_instructions { id, versions }, the versions for admins
  // only (403 for a reader, as on HTTP).
  assert.ok(!names.some((x: any) => ['list_ai_instruction_versions', 'set_ai_agent_enabled', 'get_ai_instruction', 'restore_ai_instruction_version', 'get_ai_agent', 'get_ai_run'].includes(x.name)), 'the merged tools are gone')
  const versions = await mcp(adminTok, 'list_ai_instructions', { id, versions: true })
  assert.equal(versions.isError, false, JSON.stringify(versions))
  assert.deepEqual(versions.structuredContent.versions.map((v: any) => v.version), [1])
  const noVersions = await mcp(reader, 'list_ai_instructions', { id, versions: true })
  assert.ok(noVersions.isError && JSON.stringify(noVersions).includes('forbidden'), JSON.stringify(noVersions))
  assert.equal((await mcp(reader, 'list_ai_instructions', { id })).structuredContent.instruction.id, id, 'a reader still reads the instruction')
  assert.ok((await mcp(adminTok, 'list_ai_instructions', { versions: true })).isError, 'versions needs id')
  const edited = await call('PUT', `${I}/${id}`, { body: { body: 'From a person, edited.' } })
  assert.equal(edited.json.instruction.version, 2, edited.text)
  for (const [m, path, body] of [['PUT', `${I}/${id}`, { body: 'x' }], ['POST', `${I}/${id}/restore`, { version: 1 }], ['DELETE', `${I}/${id}`, undefined]] as const) {
    const viaApi = await mcp(adminTok, 'call_api', { method: m, path, ...(body ? { body } : {}) })
    assert.equal(viaApi.structuredContent?.error?.code, 'studio_only', `${m} ${path}: ${JSON.stringify(viaApi)}`)
  }
  const restored = await call('POST', `${I}/${id}/restore`, { body: { version: 1 } })
  assert.equal(restored.json.instruction.version, 3, restored.text)
  assert.equal((await mcp(adminTok, 'list_ai_instructions', { id })).structuredContent.instruction.body, 'From a person.')
  // list_ai_agents { agent } reads one agent.
  const one = await mcp(reader, 'list_ai_agents', { agent: 'assistant' })
  assert.equal(one.structuredContent.agent.slug, 'assistant', JSON.stringify(one).slice(0, 300))
  // Switching an agent on or off is a person's change too; the agents read the result.
  for (const who of [adminTok, reader]) assert.equal((await call('PUT', `${P}/agents/actions`, { token: who, body: { enabled: false } })).json.error?.code, 'studio_only')
  assert.equal((await call('PUT', `${P}/agents/actions`, { body: { enabled: false } })).json.agent.enabled, false)
  assert.equal((await mcp(reader, 'list_ai_agents', { agent: 'actions' })).structuredContent.agent.enabled, false)
  assert.equal((await call('PUT', `${P}/agents/actions`, { body: { enabled: true } })).json.agent.enabled, true)
  assert.equal((await call('DELETE', `${I}/${id}`)).json.deleted, true)
  assert.ok((await mcp(reader, 'list_ai_instructions', {})).structuredContent.instructions.length > 0)
  // DUP-10: MCP reads an on-request instruction with list_ai_instructions { slug }; read_instruction is the assistant's.
  assert.ok(!names.some((x: any) => x.name === 'read_instruction'), 'read_instruction is not an MCP tool')
  const read = await mcp(reader, 'list_ai_instructions', { slug: 'press' })
  assert.equal(read.isError, false, JSON.stringify(read))
  assert.equal(read.structuredContent.body, 'A long procedure.')
  const nope = await mcp(reader, 'list_ai_instructions', { slug: 'nope' })
  assert.ok(nope.isError && JSON.stringify(nope).includes('ai_instruction_not_found') && JSON.stringify(nope).includes('hint'))
  assert.ok((await mcp(reader, 'preview_ai_prompt', {})).isError, 'the preview is for admins')
  assert.ok((await mcp(adminTok, 'preview_ai_prompt', { surface: 'mcp' })).structuredContent.segments.length > 0)
  // Nothing depends on initialize: the same instructions are in the resource and get_project_context.
  const init = await rpc(reader, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.match(init.result.instructions, /Instructions of this project/)
  assert.match(init.result.instructions, /Never put personal data in examples/)
  assert.match(init.result.instructions, /press \(Press releases: Before writing a press release\)/)
  assert.ok(!init.result.instructions.includes('You are Pip.'), 'the assistant\'s persona is the assistant\'s, not MCP\'s')
  const res = (await rpc(reader, 'resources/list')).result.resources.map((r: any) => r.uri)
  assert.ok(res.includes(`separe://${pid}/instructions`) && res.includes(`separe://${pid}/skill/press`))
  const doc = await rpc(reader, 'resources/read', { uri: `separe://${pid}/instructions` })
  assert.match(doc.result.contents[0].text, /# Instructions of/)
  const skill = await rpc(reader, 'resources/read', { uri: `separe://${pid}/skill/press` })
  assert.match(skill.result.contents[0].text, /^---\nname: press\ndescription: "Before writing a press release"\n---/)
  const ctx = await mcp(reader, 'get_project_context', { setup: false })
  assert.match(ctx.structuredContent.instructions.text, /Binding policy/)
  assert.ok(ctx.structuredContent.instructions.skills.some((s: any) => s.slug === 'press'))
  assert.equal('agentInstructions' in ctx.structuredContent, false)
})

test('TES-966: the assistant takes no new instructions; a stored one stays in its prompt, editable and deletable', async () => {
  const body = { level: 'agent', agent: 'assistant', slug: 'voice', title: 'Voice', body: 'You are Pip.' }
  for (const [path, b] of [[I, body], [I, { ...body, dryRun: true }], [`${I}/propose`, { level: 'agent', agent: 'assistant', title: 'Voice', body: 'You are Pip.' }]] as const) {
    const r = await call('POST', path, { body: b })
    assert.equal(r.status, 422, `${path} ${r.text}`)
    assert.equal(r.json.error.code, 'ai_agent_setting_unavailable')
    assert.match(r.json.error.hint, /personas/)
  }
  assert.equal((await call('POST', I, { body, ...as(editor) })).status, 403)
  // What the hint says works: a project instruction for the assistant only.
  const own = await call('POST', I, { body: { slug: 'voice', title: 'Voice', body: 'Answer in one paragraph.', appliesTo: { surfaces: ['assistant'] } } })
  assert.equal(own.status, 201, own.text)
  const stored = storedAssistantInstruction(app, pid, { slug: 'old-voice', title: 'Old voice', body: 'OLD: You are Ada.' })
  const text = async () => JSON.stringify((await preview({ surface: 'assistant' })).segments)
  assert.match(await text(), /OLD: You are Ada\./)
  const put = await call('PUT', `${I}/${stored.id}`, { body: { body: 'NEW: You are Ada.' } })
  assert.equal(put.status, 200, put.text)
  assert.match(await text(), /NEW: You are Ada\./)
  assert.equal((await call('DELETE', `${I}/${stored.id}`)).status, 200)
  assert.equal((await call('DELETE', `${I}/${own.json.instruction.id}`)).status, 200)
})

test('TES-966: the names of AI actions and Digest summaries are fixed; a name stored before is not used', async () => {
  for (const [slug, name] of [['actions', 'AI actions'], ['digest', 'Digest summaries']] as const) {
    const r = await call('PUT', `${P}/agents/${slug}`, { body: { name: 'Mine' } })
    assert.equal(r.status, 422, r.text)
    assert.equal(r.json.error.code, 'ai_agent_setting_unavailable')
    assert.ok(r.json.error.hint)
    assert.equal((await call('PUT', `${P}/agents/${slug}`, { body: { name, enabled: true } })).status, 200, 'the same name is no change')
    app.admin.db.prepare('UPDATE ai_agents SET name = ? WHERE project_id = ? AND slug = ?').run('Mine', pid, slug)
    assert.equal(builtinAgent(app, pid, slug).name, name)
  }
})

test('agents: the built-in assistant and actions; built-ins change name, description and enabled only; admins only', async () => {
  const list = (await call('GET', `${P}/agents`, as(editor))).json.agents
  // The modules on here add their built-in agents: TES-819 the digest summaries, TES-1000 Craft.
  assert.deepEqual(list.map((a: any) => [a.slug, a.kind, a.autonomy]), [['assistant', 'assistant', 'suggest'], ['actions', 'actions', 'approve'], ['craft', 'assistant', 'suggest'], ['digest', 'actions', 'suggest']])
  assert.equal((await call('PUT', `${P}/agents/assistant`, { body: { name: 'Pip' }, ...as(editor) })).status, 403)
  const dry = await call('PUT', `${P}/agents/assistant`, { body: { name: 'Pip', dryRun: true } })
  assert.deepEqual([dry.json.dryRun, dry.json.changed], [true, ['name']])
  assert.equal(builtinAgent(app, pid, 'assistant').name, 'Assistant')
  const r = await call('PUT', `${P}/agents/assistant`, { body: { name: 'Pip', enabled: true } })
  assert.equal(r.json.agent.version, 2)
  const locked = await call('PUT', `${P}/agents/assistant`, { body: { autonomy: 'auto' } })
  assert.equal(locked.status, 422)
  assert.equal(locked.json.error.code, 'ai_agent_setting_unavailable')
  assert.equal((await call('PUT', `${P}/agents/assistant`, { body: { enabled: false } })).json.agent.enabled, false)
  assert.equal((await call('GET', `${P}/agents/nobody`)).json.error.code, 'ai_agent_not_found')
  await call('PUT', `${P}/agents/assistant`, { body: { enabled: true } })
})

test('settings as code: the settings file pulls, diffs and pushes the project\'s instructions', async () => {
  const owner = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid).principal
  const file = await exportSettingsFile(app, pid, owner)
  const entries = (file.ai as any).instructions as any[]
  assert.ok(entries.some((e) => e.level === 'agent' && e.agent === 'assistant' && e.slug === 'persona'))
  assert.ok(entries.some((e) => e.level === 'dataset' && e.dataset === 'staging' && e.slug === 'test-prices'))
  assert.ok(!entries.some((e) => e.slug === 'legal'), 'instance and organization instructions are not part of a project')
  assert.deepEqual((file.ai as any).agents.assistant, { name: 'Pip', enabled: true })
  // Change one, add one: the diff names them; push applies them as the caller.
  const next = structuredClone(file)
  ;(next.ai as any).instructions = entries.map((e) => (e.slug === 'brand-voice' ? { ...e, body: 'Say "you" (from the file).' } : e)).concat([{ slug: 'from-file', title: 'From the file', body: 'Pushed.' }])
  ;(next.ai as any).agents = { assistant: { name: 'Pip 2' } }
  const plan = await pushSettingsFile(app, owner, pid, next, { dryRun: true })
  assert.deepEqual(plan.changes.filter((c) => c.section === 'ai').map((c) => `${c.action} ${c.path}`).sort(),
    ['create ai.instructions["project:from-file"]', 'set ai.agents.assistant.name', 'update ai.instructions["project:brand-voice"]'])
  await pushSettingsFile(app, owner, pid, next)
  const after = (await call('GET', I)).json.instructions
  assert.equal(after.find((i: any) => i.slug === 'brand-voice').body, 'Say "you" (from the file).')
  assert.ok(after.some((i: any) => i.slug === 'from-file'))
  assert.equal(builtinAgent(app, pid, 'assistant').name, 'Pip 2')
  // TES-966: a file cannot give the assistant a new instruction either (the one it has is matched and changes).
  const fresh = structuredClone(next)
  ;(fresh.ai as any).instructions = [{ level: 'agent', agent: 'assistant', slug: 'second', title: 'Second', body: 'x' }]
  await assert.rejects(pushSettingsFile(app, owner, pid, fresh, { dryRun: true }), (e: any) => /personas/.test(e.details.problems[0].hint))
  const bad = structuredClone(next)
  ;(bad.ai as any).instructions = [{ slug: 'x', title: 'X', body: 'x', locked: true }]
  await assert.rejects(pushSettingsFile(app, owner, pid, bad, { dryRun: true }), (e: any) => e.code === 'invalid_settings_file')
})

test('the agents module exists, off by default and empty; the old settings are gone', async () => {
  assert.ok((MODULES as readonly string[]).includes('agents'))
  assert.match(MODULE_INFO.agents.whenOff, /assistant/)
  const ai = (await call('GET', P)).json.settings
  assert.equal('assistant' in ai, false)
  assert.equal('contexts' in ai, false)
  assert.equal('agentInstructions' in app.project(pid).settings, false)
  const old = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { agentInstructions: 'x' } } })
  assert.ok(old.status >= 400, 'agentInstructions is not a setting any more')
})

test('0.121: the instance and organization levels run as the credential\'s instance or organization principal; a project token is refused with a hint', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'levels' } })).json.secret as string
  const inst = await mcp(pat, 'list_ai_instructions', { level: 'instance' })
  assert.equal(inst.isError, false, JSON.stringify(inst))
  assert.equal(inst.structuredContent.level, 'instance')
  assert.equal((await mcp(pat, 'list_ai_instructions', { level: 'organization' })).structuredContent.level, 'organization')
  // TES-856: instructions are changed in the Studio at every level; pausing agents is an agent's call, resuming a person's.
  const saved = await mcp(pat, 'call_api', { method: 'POST', path: '/v1/instance/ai/instructions', body: { title: 'Server rule', body: 'Be kind.', dryRun: true } })
  assert.equal(saved.structuredContent?.error?.code, 'studio_only', JSON.stringify(saved))
  for (const scope of ['instance', 'organization']) {
    const r = await mcp(pat, 'set_ai_agents_paused', { scope, paused: true })
    assert.equal(r.isError, false, `${scope}: ${JSON.stringify(r)}`)
    assert.equal(r.structuredContent.level, scope)
    const resume = await mcp(pat, 'set_ai_agents_paused', { scope, paused: false })
    assert.equal(resume.structuredContent?.error?.code, 'studio_only', `${scope}: ${JSON.stringify(resume)}`)
  }
  for (const path of ['/v1/instance/ai/agents/pause', `/v1/organizations/${OID}/ai/agents/pause`]) {
    const r = await call('PUT', path, { body: { paused: false } })
    assert.equal(r.status, 200, `a person resumes them: ${r.text}`)
  }
  const conv = await mcp(pat, 'list_ai_runs', { kind: 'conversation', instance: true })
  assert.equal(conv.isError, false, JSON.stringify(conv))
  // CON-1: the filter is projectId (project is the router's): it reaches the route and narrows the list.
  const other = await mcp(pat, 'list_ai_runs', { kind: 'conversation', instance: true, projectId: 'zzz' })
  assert.match(JSON.stringify(other), /Project zzz not found/, 'the route got the filter (not the router: project_not_allowed)')
  assert.match(JSON.stringify(other), /hint/)
  assert.equal((await mcp(pat, 'list_ai_runs', { kind: 'conversation', instance: true, projectId: pid })).isError, false)
  // Denial: a project admin token reaches no instance level, and says how to get there.
  const projectAdmin = await h.token(['admin'])
  const denied = await mcp(projectAdmin, 'list_ai_instructions', { level: 'instance' })
  assert.ok(denied.isError)
  assert.match(JSON.stringify(denied), /forbidden/)
  assert.match(JSON.stringify(denied), /hint/)
  assert.ok((await mcp(projectAdmin, 'set_ai_agents_paused', { scope: 'instance', paused: true })).isError)
})

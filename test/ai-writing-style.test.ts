// TES-944: "Write like a person", the built-in instruction: its place in the prompt, its switch at three levels (the
// resolver of src/lib/switches.ts), who may change it, its size; and the ready-made instructions.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { compile, mcpInstructions, systemText } from '../src/ai/compiler.ts'
import { SURFACES, checkInstruction, tokensOf } from '../src/ai/instructions/model.ts'
import { WRITING_STYLE as ID, WRITING_STYLE_TEXT, builtInInstructions, writingStyle } from '../src/ai/writing-style.ts'
import { INSTRUCTION_TEMPLATES } from '../src/ai/instructions/templates.ts'

const h = await securityHarness({}, { rich: true })
const { app, call, pid } = h
after(() => h.cleanup())
const oid = app.admin.project(pid)!.organizationId as string
const project = () => app.admin.project(pid)!
const PATHS = { instance: '/v1/instance/ai/instructions', organization: `/v1/organizations/${oid}/ai/instructions`, project: `/v1/projects/${pid}/ai/instructions` }
const set = (level: keyof typeof PATHS, v: unknown, extra: Record<string, unknown> = {}) => call('PATCH', `${PATHS[level]}/built-in`, { body: { [ID]: v, ...extra } })
const prompt = (surface: (typeof SURFACES)[number], o: Record<string, unknown> = {}) => compile({ app, project: project(), surface, dataset: 'production', platform: { text: 'RULES' }, ...o })
const has = (surface: (typeof SURFACES)[number], o = {}) => prompt(surface, o).segments.some((s) => s.id === 'style')

test('on by default in every prompt that writes, after Separe\'s rules and before the admins\' instructions', async () => {
  assert.deepEqual(writingStyle(app, { projectId: pid }), { enabled: true, source: 'default' })
  assert.deepEqual(SURFACES.filter((s) => !has(s)), ['automation'], 'labels and extracted data are not prose')
  const made = await call('POST', PATHS.project, { body: { title: 'House rule', body: 'Say Kunde, never User.' } })
  assert.equal(made.status, 201)
  const c = prompt('action', { persona: { id: 'pirate', name: 'Pirate', guidance: 'Talk like a pirate.', description: '', source: 'project', enabled: true, switchSource: 'default' } })
  assert.deepEqual(c.segments.map((s) => s.id), ['platform', 'style', 'inherited', 'persona'], 'what people wrote comes later, so it wins')
  assert.match(systemText(c), /follow that instead/)
  assert.equal(c.totals.alwaysChars, prompt('action', { writes: false }).totals.alwaysChars, 'it does not use up the budget of the admins')
  assert.equal(has('plugin', { instructions: 'none' }), false, 'a plugin that wants no instructions gets none')
  assert.equal(has('action', { project: null }), false, 'outside projects nothing is written for a site')
  await call('DELETE', `${PATHS.project}/${made.json.instruction.id}`)
})

test('MCP: get_project_context has it last, initialize leaves it out', () => {
  const m = mcpInstructions(app, project(), 'production')
  assert.ok(m.text.endsWith(WRITING_STYLE_TEXT))
  assert.equal(m.parts.at(-1)!.id, 'style')
  assert.ok(!m.short.includes('Write like a person'))
})

test('the switch: project, organization and server, with the rule of every switch', async () => {
  assert.equal((await set('project', false)).json.changed, true)
  assert.deepEqual(writingStyle(app, { projectId: pid }), { enabled: false, source: 'project' })
  assert.equal(has('action'), false)
  assert.equal((await set('project', null)).json.builtIn[0].stored, null)
  assert.equal(has('action'), true)

  assert.equal((await set('organization', false)).status, 200)
  assert.deepEqual(writingStyle(app, { projectId: pid }), { enabled: false, source: 'organization' })
  const above = await set('project', true)
  assert.equal(above.status, 409)
  assert.equal(above.json.error.code, 'switched_off_above')
  assert.equal((await set('organization', true)).json.builtIn[0].stored, null, 'on is the same as no decision of the organization')
  assert.equal(has('action'), true)

  assert.equal((await set('instance', false)).status, 200)
  assert.deepEqual(writingStyle(app, { projectId: pid }), { enabled: false, source: 'instance' })
  const list = await call('GET', PATHS.project)
  assert.deepEqual([list.json.builtIn[0].slug, list.json.builtIn[0].enabled, list.json.builtIn[0].switchSource], [ID, false, 'instance'])
  await set('instance', null)
  assert.deepEqual(writingStyle(app, { projectId: pid }), { enabled: true, source: 'default' })
})

test('a dry run and an unchanged value save nothing; bad names and values are refused', async () => {
  const dry = await set('project', false, { dryRun: true })
  assert.deepEqual([dry.json.dryRun, dry.json.changed], [true, true])
  assert.equal(writingStyle(app, { projectId: pid }).enabled, true)
  assert.equal((await set('project', null)).json.changed, false)
  assert.equal((await call('PATCH', `${PATHS.project}/built-in`, { body: { nope: false } })).status, 400)
  assert.equal((await set('project', 'off')).status, 400)
})

test('who may: readers see it, only admins of the level change it, agents never', async () => {
  const reader = await h.token(['content:read'])
  assert.equal((await call('GET', PATHS.project, { token: reader })).json.builtIn[0].enabled, true)
  assert.equal((await call('GET', `${PATHS.project}/templates`, { token: reader })).status, 200)
  assert.equal((await call('PATCH', `${PATHS.project}/built-in`, { token: reader, body: { [ID]: false } })).status, 403)
  const admin = await h.token(['content:read', 'admin'])
  const r = await call('PATCH', `${PATHS.project}/built-in`, { token: admin, body: { [ID]: false } })
  assert.deepEqual([r.status, r.json.error.code], [403, 'studio_only'])
  const viaSettings = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { builtInInstructions: { [ID]: false } } } })
  assert.ok(viaSettings.status >= 400, 'the generic settings route refuses it')
  assert.equal(writingStyle(app, { projectId: pid }).enabled, true)
})

test('the text is short: under 400 estimated tokens', () => {
  assert.ok(tokensOf(WRITING_STYLE_TEXT.length) < 400, `${tokensOf(WRITING_STYLE_TEXT.length)} tokens`)
  assert.equal(builtInInstructions(app, {})[0].tokensEst, tokensOf(WRITING_STYLE_TEXT.length))
})

test('ready-made instructions: each saves as it is; one for a kind of content applies to the types the project has', async () => {
  for (const t of INSTRUCTION_TEMPLATES) assert.doesNotThrow(() => checkInstruction('project', { title: t.title, body: t.body, description: t.description }, null), t.id)
  const at = async (p: string) => (await call('GET', `${p}/templates`)).json.templates as { id: string; activation: string; appliesTo: { types?: string[] }; title: string; body: string }[]
  assert.ok((await at(PATHS.instance)).every((t) => t.activation === 'always'))
  const types = app.schemas.get(pid).documentTypes().map((t) => t.name)
  for (const t of await at(PATHS.project)) {
    assert.ok((t.appliesTo.types ?? []).every((x) => types.includes(x)))
    const r = await call('POST', PATHS.project, { body: { title: t.title, body: t.body, activation: t.activation, appliesTo: t.appliesTo, dryRun: true } })
    assert.equal(r.status, 200, t.id)
  }
})

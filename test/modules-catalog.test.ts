// modules-ui (TES-629): what the module lists say about each module (GET /v1/instance/modules, MCP get_instance_status { part: "modules" }): a
// one-line summary for lists next to the full description, a category from the small stable set (MODULE_CATEGORIES,
// in display order), the modules it needs and its guide. The switches themselves are unchanged: the denial paths stay.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const { securityHarness } = await import('./security-helpers.ts')
const { MODULES, MODULE_INFO, MODULE_CATEGORIES, NOT_MODULES, checkModuleChanges } = await import('../src/modules.ts')
const { modulesView } = await import('../src/server/routes/modules.ts')

const h = await securityHarness()
const { app, call, member } = h
after(() => h.cleanup())

test('every module has a one-line summary, a known category, its guide and real dependencies', () => {
  const ids = MODULE_CATEGORIES.map((c) => c.id) as string[]
  assert.equal(new Set(ids).size, ids.length, 'category ids are unique')
  for (const name of MODULES) {
    const m = MODULE_INFO[name]
    assert.ok(m.summary.length >= 10 && m.summary.length <= 80, `${name}: the summary is one short line (${m.summary.length})`)
    assert.ok(!/[.\n]$/.test(m.summary) && !m.summary.includes('\n'), `${name}: a summary is a phrase, not a paragraph`)
    assert.ok(m.offSummary.length <= 200 && m.offSummary.split('. ').length <= 2, `${name}: offSummary is one or two short sentences`)
    assert.ok(m.description.length > m.summary.length, `${name}: the description has the full text`)
    assert.ok(ids.includes(m.category), `${name}: category ${m.category} is one of ${ids.join(', ')}`)
    assert.ok(existsSync(join(import.meta.dirname, '..', 'docs', `${m.docs}.md`)), `${name}: docs/${m.docs}.md exists`)
    for (const r of m.requires ?? []) assert.ok((MODULES as readonly string[]).includes(r) && r !== name, `${name}: requires ${r}`)
  }
  assert.deepEqual(MODULE_INFO.agents.requires, ['ai'], 'AI agents need the AI module')
  for (const c of MODULE_CATEGORIES) assert.ok(MODULES.some((n) => MODULE_INFO[n].category === c.id), `category ${c.id} is not empty`)
})

test('GET /v1/instance/modules (and the modules of get_instance_status) lists summary, category, requires and docs, with the categories in order', async () => {
  const r = await call('GET', '/v1/instance/modules')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.modules.map((m: any) => m.name), [...MODULES], 'the modules keep their order')
  for (const m of r.json.modules) {
    const info = MODULE_INFO[m.name as keyof typeof MODULE_INFO]
    assert.deepEqual([m.summary, m.offSummary, m.category, m.docs, m.requires], [info.summary, info.offSummary, info.category, info.docs, info.requires])
  }
  assert.deepEqual(r.json.categories.map((c: any) => c.id), MODULE_CATEGORIES.map((c) => c.id))
  assert.ok(r.json.categories.every((c: any) => typeof c.title === 'string' && typeof c.description === 'string'))
  assert.deepEqual(JSON.parse(JSON.stringify(modulesView(app))), r.json, 'the MCP tool returns the same view')
})

test('TES-888, TES-763, TES-889, TES-891, TES-756, TES-1000, TES-1012: fourteen modules, one of them with three parts; a former module is not switchable at any level, and the answer names where it is decided now', async () => {
  assert.deepEqual([MODULES.filter((m) => !MODULE_INFO[m].partOf).length, MODULES.filter((m) => MODULE_INFO[m].partOf === 'workspace').length], [14, 3])
  const places: Record<string, RegExp> = {
    type_locks: /type-locks/, calendar: /always available/, preview_links: /Who can share/, magic_link: /Sign-in methods/, reach_probe: /serve-probe/, client_details: /client-details/,
    knowledge: /get_passages/, digests: /notifications module/, chat: /notifications module/,
    comments: /workspace\.comments/, discussions: /workspace\.discussions/, notes: /workspace\.notes/,
  }
  assert.deepEqual(Object.keys(NOT_MODULES).sort(), Object.keys(places).sort())
  for (const [name, where] of Object.entries(places)) {
    assert.ok(!(MODULES as readonly string[]).includes(name))
    assert.throws(() => checkModuleChanges({ [name]: false }), (e: any) => e.status === 400 && e.code === 'not_a_module' && where.test(e.hint), name)
  }
  const inst = await call('PATCH', '/v1/instance/modules', { body: { modules: { calendar: false } } })
  assert.equal(inst.status, 400, inst.text)
  assert.equal(inst.json.error.code, 'not_a_module')
  assert.match(inst.json.error.hint, /Calendar/)
  const proj = await call('PATCH', `/v1/projects/${h.pid}/modules`, { body: { modules: { preview_links: false } } })
  assert.equal(proj.status, 400, proj.text)
  assert.match(proj.json.error.hint, /preview-links\/settings/)
  const views = (await call('GET', '/v1/instance/modules')).json.modules.map((m: any) => m.name)
  assert.deepEqual(views, [...MODULES], 'the Modules page lists only modules')
})

test('denials are unchanged: anonymous cannot read, a project member cannot switch', async () => {
  assert.equal((await call('GET', '/v1/instance/modules', { anonymous: true })).status, 401)
  const editor = await member('editor-modules@sec.test', 'editor')
  const read = await call('GET', '/v1/instance/modules', { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(read.status, 200, 'any signed-in person reads the list')
  assert.equal(read.json.modules[0].category, MODULE_INFO[MODULES[0]].category)
  const put = await call('PATCH', '/v1/instance/modules', { cookie: editor.cookie, csrf: editor.csrf, body: { modules: { analytics: true } } })
  assert.equal(put.status, 403, put.text)
})

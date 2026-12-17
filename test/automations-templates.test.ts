// TES-774: automation templates (recipes that make an automation, src/automations/templates.ts through the one recipe
// installer, src/ai/recipes.ts), readable version diffs and rollback, over HTTP and MCP, with the denial paths.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { diffDefinitions } from '../src/automations/definition/diff.ts'
import { AUTOMATION_TEMPLATES, resolveParams } from '../src/automations/templates.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { call, pid } = h
const A = `/v1/projects/${pid}`
const deployed = await call('POST', `${A}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'needsTranslation', type: 'boolean' }] },
  { name: 'event', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'endDate', type: 'date' }] },
] } } })
assert.ok(deployed.status < 300, deployed.text)
const readTok = await h.token(['automations:read'])
const writeTok = await h.token(['content:read', 'automations:read', 'automations:write'])
const viewer = await h.member('viewer@templates.test', 'viewer')

let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}

test('templates: listed with this project\'s defaults; a preview saves nothing; invalid params; a draft with a version note', async () => {
  const list = await call('GET', `${A}/automations/templates`, { token: readTok })
  assert.equal(list.status, 200, list.text)
  const byId = new Map(list.json.templates.map((t: any) => [t.id, t]))
  const unpublish = byId.get('unpublish-after-date') as any
  assert.equal(unpublish.kind, 'automation')
  assert.deepEqual(unpublish.params.map((p: any) => [p.name, p.value]), [['type', 'event'], ['field', 'endDate'], ['offset', 'P1D']], 'the type with a date field, its date field')
  assert.deepEqual(unpublish.params[0].options.map((o: any) => o.value), ['event'], 'only types with a date field')
  assert.equal((byId.get('research-write-review') as any).kind, 'team', 'a recipe with agents is a template too')
  assert.equal((byId.get('form-notify') as any).params[0].value, null, 'no forms in this project')

  // The preview: the definition, its validation, nothing saved; with test, a dry run of it.
  const preview = await call('POST', `${A}/automations/templates/unpublish-after-date`, { token: writeTok, body: { dryRun: true, test: { sample: { documentId: 'e1' } } } })
  assert.equal(preview.status, 200, preview.text)
  assert.equal(preview.json.dryRun, true)
  assert.equal(preview.json.definition.trigger.field, 'endDate')
  assert.equal(preview.json.validation.valid, true, JSON.stringify(preview.json.validation.issues))
  assert.equal(preview.json.test.dryRun, true)
  assert.equal(preview.json.test.steps[0].stepId, 'unpublish')
  assert.equal((await call('GET', `${A}/automations/unpublish-after-date`, { token: readTok })).status, 404, 'a preview saves nothing')

  // Invalid params: each with its problem.
  const bad = await call('POST', `${A}/automations/templates/unpublish-after-date`, { token: writeTok, body: { params: { type: 'post', offset: 'tomorrow', colour: 'red' } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_template_params')
  assert.deepEqual(bad.json.error.details.issues.map((i: any) => i.param), ['type', 'field', 'offset', 'colour'])
  const noForm = await call('POST', `${A}/automations/templates/form-notify`, { token: writeTok, body: {} })
  assert.equal(noForm.json.error?.code, 'invalid_template_params')
  assert.match(noForm.json.error.hint, /form/i)

  // Install: a draft (off), under the template's id, then a free one next to it.
  const made = await call('POST', `${A}/automations/templates/unpublish-after-date`, { token: writeTok, body: { params: { offset: 'P2D' } } })
  assert.equal(made.status, 201, made.text)
  assert.deepEqual(made.json.automation, { id: 'unpublish-after-date', title: 'Unpublish after a date', status: 'created', enabled: false })
  const again = await call('POST', `${A}/automations/templates/unpublish-after-date`, { token: writeTok, body: { title: 'Expire events' } })
  assert.deepEqual([again.json.automation.id, again.json.automation.title], ['unpublish-after-date-2', 'Expire events'])
  assert.equal((await call('POST', `${A}/automations/templates/unpublish-after-date`, { token: writeTok, body: { id: 'unpublish-after-date' } })).json.error.code, 'automation_exists')
  const a = (await call('GET', `${A}/automations/unpublish-after-date`, { token: readTok })).json
  assert.equal(a.enabled, false)
  assert.equal(a.draft.trigger.offset, 'P2D')
  const versions = (await call('GET', `${A}/automations/unpublish-after-date/versions`, { token: readTok })).json.versions
  assert.equal(versions[0].note, 'From the template “Unpublish after a date”')
  assert.equal((await call('POST', `${A}/automations/templates/nope`, { token: writeTok, body: {} })).json.error.code, 'ai_recipe_not_found')
  assert.equal((await call('POST', `${A}/automations/templates/unpublish-after-date`, { token: writeTok, body: { colour: 1 } })).status, 400, 'unknown fields')
})

test('templates: denials (anonymous, viewer, read-only token, agents need a person for a team)', async () => {
  assert.equal((await call('GET', `${A}/automations/templates`, { anonymous: true })).status, 401)
  assert.equal((await call('GET', `${A}/automations/templates`, { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403)
  const post = await call('POST', `${A}/automations/templates/weekly-digest`, { token: readTok, body: { dryRun: true } })
  assert.equal(post.status, 403)
  // A recipe with agents needs project admin, not automations:write alone.
  const team = await call('POST', `${A}/automations/templates/research-write-review`, { token: writeTok, body: {} })
  assert.equal(team.status, 403, team.text)
})

test('templates over MCP: list, preview, create', async () => {
  const list = await tool(writeTok, 'list_automation_templates')
  assert.ok(list.ok, JSON.stringify(list.data))
  assert.ok(list.data.templates.some((t: any) => t.id === 'weekly-digest'))
  const preview = await tool(writeTok, 'create_automation_from_template', { template: 'weekly-digest', params: { to: ['news@example.com'] }, dryRun: true })
  assert.ok(preview.ok, JSON.stringify(preview.data))
  assert.deepEqual(preview.data.definition.steps.at(-1).with.to, { emails: ['news@example.com'] })
  const made = await tool(writeTok, 'create_automation_from_template', { template: 'weekly-digest', id: 'digest', params: { to: ['news@example.com'], timezone: 'Europe/Bratislava' }, test: {} })
  assert.ok(made.ok, JSON.stringify(made.data))
  assert.equal(made.data.automation.id, 'digest')
  assert.equal(made.data.test.dryRun, true)
  const denied = await tool(readTok, 'create_automation_from_template', { template: 'weekly-digest' })
  assert.equal(denied.ok, false)
  const tools = (await call('POST', '/mcp?toolsets=all', { token: writeTok, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })).json.result.tools as any[]
  const ann = (n: string) => tools.find((t) => t.name === n)?.annotations
  assert.equal(ann('list_automation_templates').readOnlyHint, true)
  assert.equal(ann('get_automation_version_diff').readOnlyHint, true)
  assert.equal(ann('create_automation_from_template').readOnlyHint, false)
  assert.equal(ann('restore_automation_version').destructiveHint, false)
})

test('versions: a readable diff; rollback saves a new version and keeps the history', async () => {
  const def: AutomationDefinition = { id: 'versioned', title: 'Versioned', trigger: { type: 'manual' }, steps: [
    { id: 'a', type: 'set', with: { x: 1 } }, { id: 'mail', type: 'email.send', title: 'Mail', with: { to: ['a@b.co'], subject: 'One', text: 't' } },
  ] } as AutomationDefinition
  const put = (d: AutomationDefinition) => call('PUT', `${A}/automations/${d.id}`, { token: writeTok, body: { definition: d } })
  assert.equal((await put(def)).status, 200)
  const v2 = structuredClone(def)
  ;(v2.steps[1].with as Record<string, unknown>).subject = 'Two'
  v2.steps.push({ id: 'b', type: 'set', with: { y: 2 } } as never)
  v2.settings = { concurrency: 2 }
  v2.ui = { positions: { a: [10, 10] } } as never
  assert.equal((await put(v2)).json.draftVersion, 2)

  const diff = await call('GET', `${A}/automations/versioned/diff`, { token: readTok })
  assert.equal(diff.status, 200, diff.text)
  assert.deepEqual([diff.json.from, diff.json.to], [1, 2])
  assert.deepEqual(diff.json.changes.map((c: any) => c.kind), ['settings', 'step.changed', 'step.added'], 'canvas positions are not a change')
  assert.deepEqual(diff.json.changes[1].fields, [{ path: 'with.subject', before: 'One', after: 'Two' }])
  assert.equal(diff.json.summary, '1 step changed, 1 added; settings changed')
  assert.equal((await call('GET', `${A}/automations/versioned/diff?from=active`, { token: readTok })).json.error.code, 'no_active_version')

  // Rollback: a dry run says what changes; the restore is version 3, noted, with the old definition.
  const dry = await call('POST', `${A}/automations/versioned/versions/1/restore`, { token: writeTok, body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.restored, false)
  assert.equal(dry.json.summary, '1 step changed, 1 removed; settings changed')
  const done = await call('POST', `${A}/automations/versioned/versions/1/restore`, { token: writeTok, body: {} })
  assert.equal(done.json.restored, true, done.text)
  assert.equal(done.json.automation.draftVersion, 3)
  const versions = (await call('GET', `${A}/automations/versioned/versions`, { token: readTok })).json.versions
  assert.deepEqual(versions.map((v: any) => [v.version, v.note ?? null]), [[3, 'Restored from version 1'], [2, null], [1, null]])
  assert.equal((await call('GET', `${A}/automations/versioned/diff?from=1&to=3`, { token: readTok })).json.summary, 'No changes')
  assert.equal((await call('POST', `${A}/automations/versioned/versions/1/restore`, { token: writeTok, body: {} })).json.restored, false, 'restoring what the draft is changes nothing')
  assert.equal((await call('POST', `${A}/automations/versioned/versions/9/restore`, { token: writeTok, body: {} })).json.error.code, 'version_not_found')
  assert.equal((await call('POST', `${A}/automations/versioned/versions/2/restore`, { token: writeTok, body: { ifVersion: 1 } })).json.error.code, 'version_mismatch')

  // Denials: read-only tokens cannot restore; viewers cannot read.
  assert.equal((await call('POST', `${A}/automations/versioned/versions/2/restore`, { token: readTok, body: {} })).status, 403)
  assert.equal((await call('GET', `${A}/automations/versioned/diff`, { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403)

  // MCP.
  const cmp = await tool(readTok, 'get_automation_version_diff', { id: 'versioned', fromVersion: '2', toVersion: '3' })
  assert.ok(cmp.ok, JSON.stringify(cmp.data))
  assert.equal(cmp.data.summary, '1 step changed, 1 removed; settings changed')
  const back = await tool(writeTok, 'restore_automation_version', { id: 'versioned', version: 2 })
  assert.ok(back.ok, JSON.stringify(back.data))
  assert.equal(back.data.automation.draftVersion, 4)
  assert.equal((await tool(readTok, 'restore_automation_version', { id: 'versioned', version: 1 })).ok, false)
})

test('diffDefinitions: trigger type, removed and reordered steps, title', () => {
  const a = { id: 'x', title: 'A', trigger: { type: 'manual' }, steps: [{ id: 's1', type: 'set', with: {} }, { id: 's2', type: 'set', with: {} }, { id: 's3', type: 'stop', with: {} }] } as unknown as AutomationDefinition
  const b = { id: 'x', title: 'B', trigger: { type: 'schedule', cron: '0 7 * * 1' }, steps: [{ id: 's2', type: 'set', with: {} }, { id: 's1', type: 'set', with: {} }] } as unknown as AutomationDefinition
  const d = diffDefinitions(a, b)
  assert.deepEqual(d.changes.map((c) => c.kind), ['title', 'trigger', 'step.removed', 'steps.reordered'])
  assert.equal(d.changes[1].summary, 'The trigger changed from manual to schedule')
  assert.equal(d.summary, 'Steps: 1 removed, reordered; the trigger changed; the title changed')
  assert.equal(diffDefinitions(null, a).changes.filter((c) => c.kind === 'step.added').length, 3, 'a first version: every step is added')
})

test('TES-845: a template\'s type default fits it: a preferred field, a preferred type, the most used type, else it asks', () => {
  const project = { settings: { i18n: { languages: [{ id: 'en' }], defaultLanguage: 'en' } } } as never
  const T = (name: string, fields: { name: string; type: string }[] = []) => ({ name, type: 'document', fields }) as never
  const tpl = (id: string) => AUTOMATION_TEMPLATES.find((t) => t.id === id)!
  const value = (r: ReturnType<typeof resolveParams>, name: string) => r.params.find((p) => p.name === name)?.value
  // A post's publish date is no reason to unpublish it: no type has an end date, so it asks for the type and the field.
  const posts = resolveParams(tpl('unpublish-after-date'), { project, types: [T('post', [{ name: 'publishedAt', type: 'datetime' }]), T('news', [{ name: 'publishedAt', type: 'datetime' }])] })
  assert.equal(value(posts, 'type'), null)
  assert.equal(value(posts, 'field'), null)
  assert.deepEqual(posts.issues.map((i) => i.param), ['type', 'field'])
  assert.match(posts.issues[0].hint ?? '', /One of: post, news/)
  // A type with a preferred field wins over the types listed first.
  const events = resolveParams(tpl('unpublish-after-date'), { project, types: [T('post', [{ name: 'publishedAt', type: 'datetime' }]), T('event', [{ name: 'endDate', type: 'date' }])] })
  assert.deepEqual([value(events, 'type'), value(events, 'field')], ['event', 'endDate'])
  // No preferred type: the one with the most documents; with no documents and two types, it asks.
  const counts: Record<string, number> = { product: 12, author: 3 }
  assert.equal(value(resolveParams(tpl('notify-on-publish'), { project, types: [T('author'), T('product')], count: (t) => counts[t] ?? 0 }), 'type'), 'product')
  assert.equal(value(resolveParams(tpl('notify-on-publish'), { project, types: [T('author'), T('product')] }), 'type'), null)
  assert.equal(value(resolveParams(tpl('notify-on-publish'), { project, types: [T('product')] }), 'type'), 'product', 'the only type')
  assert.equal(value(resolveParams(tpl('notify-on-publish'), { project, types: [T('author'), T('post')] }), 'type'), 'post', 'a preferred type')
})

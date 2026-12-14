// TES-281 (WS-M): the automations HTTP API against the engine (src/automations/service.ts), including
// the denial path of every route: anonymous, viewer, a token without automations:*, another project's token, an
// archived project, the incoming hook with a wrong key (generic 404) and bodies over the limits.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { automationExample } from './automation-example-helpers.ts'
import { LIMITS } from '../src/automations/definition/schema.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { call, pid } = h
const A = `/v1/projects/${pid}`
const lead = automationExample('lead-routing')
const hookDef = { id: 'erp-hook', title: 'ERP hook', trigger: { type: 'incoming' }, steps: [{ id: 'note', type: 'transform', with: { value: { expr: '$trigger.input.orderId' } } }] }
const manualDef = { id: 'manual-one', title: 'Manual', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set', with: { values: { x: 1 } } }, { id: 'mail', type: 'email.send', with: { to: ['a@b.co'], subject: 's', text: 't' } }] }

const other = (await call('POST', '/v1/projects', { body: { name: 'Other' } })).json.project
const otherToken = await h.token(['content:read', 'automations:read', 'automations:write', 'automations:run'], {}, other.id)
const readTok = await h.token(['automations:read'])
const writeTok = await h.token(['content:read', 'automations:read', 'automations:write']) // TES-816: enabling needs what the steps do (content:read)
const runTok = await h.token(['automations:read', 'automations:run'])
const contentTok = await h.token(['content:read', 'content:write'])
const viewer = await h.member('viewer@auto.test', 'viewer')
const editor = await h.member('editor@auto.test', 'editor')

test('static routes: schema, step and trigger types, validation', async () => {
  const schema = await call('GET', `${A}/automations/schema.json`, { token: readTok })
  assert.equal(schema.status, 200)
  assert.equal(schema.json.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.equal((await call('GET', `${A}/automations/schema.json`, { token: contentTok })).status, 200, 'content:read is enough for the format')
  const st = await call('GET', `${A}/automations/step-types`, { token: readTok })
  assert.ok(st.json.stepTypes.some((s: any) => s.type === 'http.request' && s.withSchema && s.dryRun === 'skip'))
  assert.equal(st.headers.get('cache-control'), 'private, no-store')
  assert.ok((await call('GET', `${A}/automations/trigger-types`, { token: readTok })).json.triggerTypes.some((t: any) => t.type === 'form.submitted' && t.scopeSchema))
  // TES-774: the templates (recipes that make an automation; test/automations-templates.test.ts has the rest).
  assert.ok((await call('GET', `${A}/automations/templates`, { token: readTok })).json.templates.some((t: any) => t.id === 'notify-on-publish' && t.kind === 'automation'))
  const ok = await call('POST', `${A}/automations/validate`, { token: readTok, body: { definition: lead } })
  assert.equal(ok.json.valid, true)
  const bare = await call('POST', `${A}/automations/validate`, { token: readTok, body: { ...lead, steps: [{ id: 'x', type: 'nope' }] } })
  assert.equal(bare.status, 200)
  assert.equal(bare.json.valid, false)
  assert.equal(bare.json.issues[0].code, 'unknown_step_type')
  assert.equal((await call('POST', `${A}/automations/validate`, { token: readTok, raw: '{nope', headers: { 'content-type': 'application/json' } })).status, 400)
})

const runnerDef = { id: 'runner', title: 'Runner', trigger: { type: 'manual' }, steps: [
  { id: 'a', type: 'set', with: { x: { expr: '$trigger.input.x' } } },
  { id: 'check', type: 'if', with: { condition: { expr: '$trigger.input.fail == true' } }, then: ['boom'] },
  { id: 'boom', type: 'fail', with: { message: 'asked to fail', code: 'asked_to_fail' } },
] }

test('definitions: save, conflict, invalid, get, list, versions, enable, disable, delete', async () => {
  const saved = await call('PUT', `${A}/automations/lead-routing`, { token: writeTok, body: { definition: lead } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.draftVersion, 1)
  assert.equal(saved.json.enabled, false)
  const dry = await call('PUT', `${A}/automations/lead-routing`, { token: writeTok, body: { definition: { ...lead, title: 'Dry' }, dryRun: true } })
  assert.equal(dry.json.draft.title, 'Dry')
  assert.equal((await call('GET', `${A}/automations/lead-routing`, { token: readTok })).json.draft.title, lead.title, 'dry run saved nothing')
  const conflict = await call('PUT', `${A}/automations/lead-routing`, { token: writeTok, body: { definition: { ...lead, title: 'Two' }, ifVersion: 0 } })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.json.error.code, 'version_mismatch')
  assert.equal((await call('PUT', `${A}/automations/lead-routing`, { token: writeTok, body: { definition: { ...lead, title: 'Two' }, ifVersion: 1 } })).json.draftVersion, 2)
  const invalid = await call('PUT', `${A}/automations/broken`, { token: writeTok, body: { definition: { ...lead, id: 'broken', steps: [{ id: 'a', type: 'transform', with: { value: { expr: '$steps.b' } } }, { id: 'b', type: 'stop' }] } } })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.json.error.code, 'invalid_automation')
  assert.equal(invalid.json.error.details.issues[0].code, 'step_not_run')
  assert.ok(invalid.json.error.hint)
  // The engine's runtime checks (here an unknown dataset) come back in the same shape.
  const runtime = await call('PUT', `${A}/automations/broken`, { token: writeTok, body: { definition: { ...runnerDef, id: 'broken', trigger: { type: 'manual', dataset: 'nope' } } } })
  assert.equal(runtime.status, 400, runtime.text)
  assert.ok(runtime.json.error.details.issues.some((i: any) => i.code === 'unknown_dataset'))
  assert.equal((await call('PUT', `${A}/automations/other-id`, { token: writeTok, body: { definition: lead } })).json.error.code, 'id_mismatch')
  assert.equal((await call('PUT', `${A}/automations/x`, { token: writeTok, body: lead })).status, 400, 'body must be { definition }')
  const noId = { ...runnerDef } as Record<string, unknown>
  delete noId.id
  assert.equal((await call('PUT', `${A}/automations/runner`, { token: writeTok, body: { definition: noId } })).json.id, 'runner', 'id comes from the URL')
  assert.deepEqual((await call('GET', `${A}/automations`, { token: readTok })).json.automations.map((a: any) => a.id).sort(), ['lead-routing', 'runner'])
  assert.equal((await call('GET', `${A}/automations/nope`, { token: readTok })).status, 404)
  assert.deepEqual((await call('GET', `${A}/automations/lead-routing/versions`, { token: readTok })).json.versions.map((v: any) => v.version).sort(), [1, 2])
  const en = await call('PATCH', `${A}/automations/runner`, { body: { enabled: true }, token: writeTok })
  assert.equal(en.json.enabled, true, en.text)
  // A token (an agent credential) enabling external steps waits for a person; an owner enables at once.
  const noSecret = await call('PATCH', `${A}/automations/lead-routing`, { body: { enabled: true, version: 1 } })
  assert.ok(noSecret.json.error.details.issues.some((i: any) => i.code === 'secret_missing'), noSecret.text)
  const sec = await call('PUT', `${A}/automation-secrets/SLACK_WEBHOOK_URL`, { body: { value: 'https://hooks.example.com/x' } })
  assert.ok(sec.status < 300, sec.text)
  const tooWide = await call('PATCH', `${A}/automations/lead-routing`, { token: writeTok, body: { enabled: true, version: 1 } })
  assert.equal(tooWide.status, 403, 'enabling needs every permission the steps use')
  assert.ok(tooWide.json.error.details.required.includes('content:write'))
  const owner = await call('PATCH', `${A}/automations/lead-routing`, { body: { enabled: true, version: 1 } })
  assert.equal(owner.json.activeVersion, 1, owner.text)
  assert.equal((await call('PATCH', `${A}/automations/lead-routing`, { token: writeTok, body: { enabled: true, version: 'x' } })).status, 400)
  assert.equal((await call('PATCH', `${A}/automations/lead-routing`, { body: { enabled: false }, token: writeTok })).json.enabled, false)
  assert.deepEqual((await call('DELETE', `${A}/automations/lead-routing`, { token: writeTok })).json, { ok: true, id: 'lead-routing' })
  assert.equal((await call('GET', `${A}/automations/lead-routing`, { token: readTok })).status, 404)
})

test('dry runs: saved and unsaved, readable afterwards; perform needs automations:run and is never allowed from MCP dispatch', async () => {
  await call('PUT', `${A}/automations/manual-one`, { token: writeTok, body: { definition: manualDef } })
  const r = await call('POST', `${A}/automations/dry-run`, { token: writeTok, body: { id: 'manual-one', sample: { input: { x: 1 } } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.dryRun, true)
  assert.deepEqual(r.json.steps.map((s: any) => s.dryRun), ['ran', 'skipped'])
  const again = await call('GET', `${A}/automation-runs/${r.json.id}`, { token: readTok })
  assert.equal(again.json.dryRun, true, 'dry runs are readable like runs')
  const unsaved = await call('POST', `${A}/automations/dry-run`, { token: writeTok, body: { definition: runnerDef, sample: { input: { x: 2, fail: true } } } })
  assert.equal(unsaved.json.status, 'failed', unsaved.text)
  assert.deepEqual(unsaved.json.steps.map((s: any) => s.stepId), ['a', 'check', 'boom'])
  assert.equal((await call('POST', `${A}/automations/dry-run`, { token: writeTok, body: { definition: { ...lead, steps: [{ id: 'x', type: 'nope' }] } } })).json.error.code, 'invalid_automation')
  assert.equal((await call('POST', `${A}/automations/dry-run`, { token: writeTok, body: {} })).status, 400)
  const perform = await call('POST', `${A}/automations/dry-run`, { token: writeTok, body: { id: 'manual-one', perform: ['mail'] } })
  assert.equal(perform.status, 403)
  assert.match(perform.json.error.message, /automations:run/)
  const owner = await call('POST', `${A}/automations/dry-run`, { body: { id: 'manual-one', perform: ['a'] } })
  assert.equal(owner.status, 200, owner.text)
  assert.equal((await call('POST', `${A}/automations/dry-run`, { body: { id: 'manual-one', perform: 'mail' } })).status, 400)
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const tok = h.app.admin.tokenBySecret(writeTok)!
  await assert.rejects(callApi(h.app, { kind: 'token', token: { ...tok, permissions: [...tok.permissions, 'automations:run'] } }, { method: 'POST', path: `${A}/automations/dry-run`, body: { id: 'manual-one', perform: ['mail'] } }), /perform_not_allowed|Agents cannot perform/)
})

test('runs: run, list with filters, get, retry, cancel', async () => {
  await call('PUT', `${A}/automations/runner`, { token: writeTok, body: { definition: runnerDef } })
  await call('PATCH', `${A}/automations/runner`, { body: { enabled: true }, token: writeTok })
  const run = await call('POST', `${A}/automations/runner/run`, { token: runTok, body: { input: { x: 1 } } })
  assert.equal(run.status, 202, run.text)
  assert.equal(run.json.status, 'succeeded')
  const failed = await call('POST', `${A}/automations/runner/run`, { token: runTok, body: { input: { x: 1, fail: true } } })
  assert.equal(failed.json.status, 'failed')
  assert.equal(failed.json.error.code, 'asked_to_fail')
  assert.equal((await call('POST', `${A}/automations/runner/run`, { token: runTok, body: { documentIds: 'x' } })).status, 400)
  const list = await call('GET', `${A}/automation-runs?status=failed&automationId=runner`, { token: readTok })
  assert.ok(list.json.runs.some((r: any) => r.id === failed.json.id) && list.json.runs.every((r: any) => r.status === 'failed'))
  assert.equal((await call('GET', `${A}/automation-runs?status=bogus`, { token: readTok })).status, 400)
  assert.equal((await call('GET', `${A}/automation-runs?pageSize=0`, { token: readTok })).status, 400)
  assert.ok((await call('GET', `${A}/automation-runs?automationId=runner`, { token: readTok })).json.runs.length >= 2)
  const one = await call('GET', `${A}/automation-runs/${failed.json.id}`, { token: readTok })
  assert.deepEqual(one.json.steps.map((s: any) => s.stepId), ['a', 'check', 'boom'])
  assert.equal((await call('GET', `${A}/automation-runs/run_nope`, { token: readTok })).status, 404)
  assert.equal((await call('POST', `${A}/automation-runs/${run.json.id}/retry`, { token: runTok })).status, 409, 'only failed runs are retried')
  const retried = await call('POST', `${A}/automation-runs/${failed.json.id}/retry`, { token: runTok, body: { fromStep: 'boom' } })
  assert.equal(retried.status, 202, retried.text)
  assert.equal((await call('POST', `${A}/automation-runs/${failed.json.id}/retry`, { token: runTok, body: { fromStep: 3 } })).status, 400)
  assert.equal((await call('POST', `${A}/automation-runs/${run.json.id}/cancel`, { token: runTok })).status, 409, 'finished runs cannot be cancelled')
  // Editors read and run, but cannot change definitions.
  assert.equal((await call('POST', `${A}/automations/runner/run`, { cookie: editor.cookie, csrf: editor.csrf, body: { input: {} } })).status, 202)
  assert.equal((await call('PUT', `${A}/automations/runner`, { cookie: editor.cookie, csrf: editor.csrf, body: { definition: runnerDef } })).status, 403)
})

// ------------------------------------------------------------------------------------------------ denials

const ROUTES: [method: string, path: string, perm: 'automations:read' | 'automations:write' | 'automations:run', body?: unknown][] = [
  ['GET', '/automations', 'automations:read'],
  ['GET', '/automations/step-types', 'automations:read'],
  ['GET', '/automations/trigger-types', 'automations:read'],
  ['POST', '/automations/validate', 'automations:read', { definition: manualDef }],
  ['POST', '/automations/dry-run', 'automations:write', { definition: manualDef }],
  ['GET', '/automations/manual-one', 'automations:read'],
  ['PUT', '/automations/manual-one', 'automations:write', { definition: manualDef }],
  ['DELETE', '/automations/manual-one', 'automations:write'],
  ['PATCH', '/automations/manual-one', 'automations:write', { enabled: true }],
  ['PATCH', '/automations/manual-one', 'automations:write', { enabled: false }],
  ['GET', '/automations/manual-one/versions', 'automations:read'],
  ['POST', '/automations/dry-run', 'automations:write', { id: 'manual-one' }],
  ['POST', '/automations/manual-one/run', 'automations:run', {}],
  ['GET', '/automation-runs?automationId=manual-one', 'automations:read'],
  ['GET', '/automation-runs', 'automations:read'],
  ['GET', '/automation-runs/run_1', 'automations:read'],
  ['POST', '/automation-runs/run_1/retry', 'automations:run', {}],
  ['POST', '/automation-runs/run_1/cancel', 'automations:run', {}],
]

test('denials: anonymous 401; viewer, plain content token, wrong automations permission and another project 403', async () => {
  const tokenFor = { 'automations:read': writeTok /* has read */, 'automations:write': runTok, 'automations:run': writeTok }
  for (const [method, path, perm, body] of ROUTES) {
    const label = `${method} ${path}`
    assert.equal((await call(method, `${A}${path}`, { anonymous: true, body })).status, 401, `${label} anonymous`)
    const v = await call(method, `${A}${path}`, { cookie: viewer.cookie, csrf: viewer.csrf, body })
    assert.equal(v.status, 403, `${label} viewer`)
    assert.equal(v.json.error.details?.required, perm, `${label} names the permission`)
    assert.equal((await call(method, `${A}${path}`, { token: contentTok, body })).status, 403, `${label} content token`)
    assert.equal((await call(method, `${A}${path}`, { token: otherToken, body })).status, 404, `${label} another project's token`) // TES-743: as for an unknown project
    if (perm !== 'automations:read') assert.equal((await call(method, `${A}${path}`, { token: tokenFor[perm], body })).status, 403, `${label} without ${perm}`)
  }
  assert.equal((await call('GET', `${A}/automations/schema.json`, { anonymous: true })).status, 401)
  assert.equal((await call('GET', `/v1/projects/nope/automations`, { token: readTok })).status, 404)
})

test('denials: archived projects refuse writes (409) but still read, validate, disable and cancel', async () => {
  const p = (await call('POST', '/v1/projects', { body: { name: 'Archived' } })).json.project
  const B = `/v1/projects/${p.id}`
  assert.equal((await call('PUT', `${B}/automations/manual-one`, { body: { definition: manualDef } })).status, 200)
  assert.equal((await call('PUT', `${B}/automation-secrets/KEEP_ME`, { body: { value: 'kept-0123456789' } })).status, 201)
  const archived = await call('POST', `${B}/archive`, { body: { confirm: true } })
  assert.ok(archived.status < 300, archived.text)
  for (const [method, path, , body] of ROUTES) {
    const r = await call(method, `${B}${path}`, { body })
    const allowed = method === 'GET' || /\/(validate|cancel)$/.test(path) || (method === 'PATCH' && (body as { enabled?: boolean }).enabled === false)
    if (allowed) assert.notEqual(r.status, 409, `${method} ${path}: ${r.text}`)
    else assert.equal(r.json.error?.code, 'project_archived', `${method} ${path}: ${r.text}`)
  }
  // TES-450: deleting an automation or a secret is a write like saving one (route and service).
  assert.equal((await call('DELETE', `${B}/automation-secrets/KEEP_ME`)).json.error?.code, 'project_archived')
  assert.equal((await call('PUT', `${B}/automation-secrets/KEEP_ME`, { body: { hosts: ['a.test'] } })).json.error?.code, 'project_archived')
  assert.ok((await call('GET', `${B}/automation-secrets`)).json.secrets.some((x: any) => x.name === 'KEEP_ME'))
  const { automations } = await import('../src/automations/service.ts')
  const ctx = { access: h.app.identity.access({ kind: 'user', user: h.app.admin.userByEmail('owner@sec.test')! }, p.id) }
  assert.throws(() => automations(h.app).remove(ctx, 'manual-one'), (e: any) => e.code === 'project_archived')
  assert.throws(() => automations(h.app).deleteSecret(ctx, 'KEEP_ME'), (e: any) => e.code === 'project_archived')
})

test('denials: request bodies over 256 KB are refused with 413', async () => {
  const big = { definition: { ...manualDef, description: 'x'.repeat(LIMITS.bodyBytes) } }
  const r = await call('PUT', `${A}/automations/manual-one`, { token: writeTok, body: big })
  assert.equal(r.status, 413)
  assert.equal(r.json.error.code, 'payload_too_large')
  // Without Content-Length (streamed), the limit still holds.
  const chunked = await h.http.request(`http://cms.test${A}/automations/validate`, { method: 'POST', headers: { authorization: `Bearer ${readTok}`, 'content-type': 'application/json' },
    body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify(big))); c.close() } }), duplex: 'half' } as RequestInit)
  assert.equal(chunked.status, 413)
  // A definition between 128 and 256 KB passes the body limit and fails validation.
  const large = await call('POST', `${A}/automations/validate`, { token: readTok, body: { definition: { ...manualDef, steps: [{ id: 'a', type: 'transform', with: { value: 'x'.repeat(LIMITS.definitionBytes) } }] } } })
  assert.equal(large.json.issues[0].code, 'definition_too_large')
})

// ------------------------------------------------------------------------------------------------ incoming hook

test('incoming hook: right key starts a run; wrong key, unknown automation or project and archived project get the same 404', async () => {
  await call('PUT', `${A}/automations/erp-hook`, { token: writeTok, body: { definition: hookDef } })
  const hookPath = (key: string, id = 'erp-hook', p = pid) => `/p/${p}/v1/automations/${id}/hooks/${key}`
  assert.equal((await call('POST', hookPath('anything'), { anonymous: true, body: {} })).status, 404, 'not enabled yet')
  const enabled = await call('PATCH', `${A}/automations/erp-hook`, { body: { enabled: true }, token: writeTok })
  assert.match(enabled.json.incoming.url, /\/hooks\/$|\/hooks\//)
  const key = enabled.json.incoming.key as string
  assert.ok(key, 'the key is returned once, on the first enable')
  const ok = await call('POST', hookPath(key), { anonymous: true, body: { orderId: 'A-1' } })
  assert.equal(ok.status, 202, ok.text)
  assert.ok(ok.json.runId)
  const misses = [hookPath(`${key}x`), hookPath(key.slice(0, -1)), hookPath(key, 'nope'), hookPath(key, 'erp-hook', 'nope'), hookPath(key, 'manual-one'), `/p/${pid}/v9/automations/erp-hook/hooks/${key}`]
  const bodies = new Set<string>()
  for (const m of misses) {
    const r = await call('POST', m, { anonymous: true, body: { orderId: 'A-1' } })
    assert.equal(r.status, 404, m)
    bodies.add(r.text)
  }
  assert.deepEqual([...bodies], ['{"error":{"code":"not_found","message":"Not found","hint":"Check the hook URL: a rotated key, a disabled automation or one without an incoming trigger answers 404"}}'], 'every miss looks the same')
  // Bodies over 64 KB are refused before anything else.
  const huge = await call('POST', hookPath(key), { anonymous: true, body: { blob: 'x'.repeat(LIMITS.hookBodyBytes) } })
  assert.equal(huge.status, 413)
  assert.equal((await call('POST', hookPath(key), { anonymous: true, raw: '{broken', headers: { 'content-type': 'application/json' } })).status, 400)
  // Archived projects answer with the generic 404, not 409 project_archived.
  const p = (await call('POST', '/v1/projects', { body: { name: 'Hooks' } })).json.project
  await call('PUT', `/v1/projects/${p.id}/automations/erp-hook`, { body: { definition: hookDef } })
  const k2 = (await call('PATCH', `/v1/projects/${p.id}/automations/erp-hook`, { body: { enabled: true } })).json.incoming.key as string
  assert.equal((await call('POST', hookPath(k2, 'erp-hook', p.id), { anonymous: true, body: {} })).status, 202)
  await call('POST', `/v1/projects/${p.id}/archive`, { body: { confirm: true } })
  const arch = await call('POST', hookPath(k2, 'erp-hook', p.id), { anonymous: true, body: {} })
  assert.equal(arch.status, 404)
  assert.equal(arch.text, '{"error":{"code":"not_found","message":"Not found","hint":"Check the hook URL: a rotated key, a disabled automation or one without an incoming trigger answers 404"}}')
})

// TES-747: the first hour of an AI coding agent on a seeded demo: no silent empty answers (validate_documents with a
// plain or unknown id, an unknown ?toolsets name), the 401 shapes of /mcp, and the agent index.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-first-run-'))
const { app, seeded } = await seededDemo({ dataDir: dir, secondOrganization: false })
const pid = seeded.project.id
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

const post = async (path: string, token: string | null, body: unknown) => {
  const r = await http.request(`http://cms.test${path}`, { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as any }
}
const rpc = async (token: string | null, method: string, params?: unknown, path = '/mcp') => (await post(path, token, { jsonrpc: '2.0', id: 1, method, params })).json
const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { r, json: r.result && !r.result.isError ? JSON.parse(r.result.content[0].text) : null, error: r.result?.isError ? JSON.parse(r.result.content[0].text).error : r.error }
}

test('validate_documents: a plain id is the draft, an unknown id is reported', async () => {
  const created = await call(seeded.agentToken, 'create_document', { type: 'author', attributes: { name: 'Draft only' } })
  assert.ok(created.json, JSON.stringify(created.error))
  const id = String(created.json.results?.[0]?.id ?? created.json.id).replace(/^drafts\./, '')
  const plain = await call(seeded.agentToken, 'validate_documents', { ids: [id] })
  assert.deepEqual(plain.json.map((r: { id: string }) => r.id), [`drafts.${id}`])
  const draft = await call(seeded.agentToken, 'validate_documents', { ids: [`drafts.${id}`] })
  assert.deepEqual(draft.json.map((r: { id: string }) => r.id), [`drafts.${id}`])
  const unknown = await call(seeded.agentToken, 'validate_documents', { ids: ['does-not-exist'] })
  assert.equal(unknown.json.length, 1)
  assert.equal(unknown.json[0].id, 'does-not-exist')
  assert.equal(unknown.json[0].valid, false)
  assert.equal(unknown.json[0].errors[0].code, 'not_found')
  assert.ok(unknown.json[0].errors[0].hint)
})

test('/mcp?toolsets=<unknown> is an error naming the toolsets, not an empty list', async () => {
  const r = await rpc(seeded.readToken, 'tools/list', undefined, '/mcp?toolsets=nope')
  assert.equal(r.error.code, -32602)
  assert.equal(r.error.data.code, 'unknown_toolset')
  assert.deepEqual(r.error.data.unknown, ['nope'])
  assert.ok(r.error.data.valid.includes('core'))
  assert.match(r.error.data.hint, /Toolsets: core, all/)
  const near = await rpc(seeded.readToken, 'tools/list', undefined, '/mcp?toolsets=core,contnet')
  assert.match(near.error.data.hint, /Did you mean "content"\?/)
  const ok = await rpc(seeded.readToken, 'tools/list', undefined, '/mcp?toolsets=core,content')
  assert.ok(ok.result.tools.length > 10)
})

test('the agent index: Bearer token or OAuth, no tool count; the project guide without a token says how to send one', async () => {
  const index = await (await http.request('http://cms.test/llms.txt')).text()
  assert.match(index, /\/mcp \(Bearer token or OAuth; without a browser, a project token: separe-server tokens create/)
  assert.doesNotMatch(index, /about \d+ core tools/)
  assert.match(index, /llms\.txt \(needs a token or a session/)
  const r = await http.request(`http://cms.test/p/${pid}/v1/llms.txt`)
  assert.equal(app.project(pid).settings.exposeSchema ?? false, false, 'the demo does not expose its schema')
  assert.equal(r.status, 401)
  const e = ((await r.json()) as any).error
  assert.equal(e.code, 'unauthorized')
  assert.match(e.hint, /Authorization: Bearer/)
})

test('TES-746: a guessed API path names the near routes and the reference; call_api keeps its own hint', async () => {
  const r = await http.request(`http://cms.test/v1/projects/${pid}/query/production`)
  assert.equal(r.status, 404)
  const e = ((await r.json()) as any).error
  assert.equal(e.code, 'not_found')
  assert.match(e.hint, new RegExp(`Did you mean GET /p/${pid}/v1/data/query/:dataset`))
  assert.match(e.hint, /separe\.dev\/docs\/reference\/http-api/)
  const studio = await http.request('http://cms.test/nothing-here')
  assert.equal(((await studio.json()) as any).error.hint, undefined, 'only API paths')
  const viaAgent = await call(seeded.agentToken, 'call_api', { method: 'GET', path: `/v1/projects/${pid}/webhookz` })
  assert.match(viaAgent.error.hint, /describe_api/)
})

test('/mcp: a missing and an unknown token get the same JSON-RPC 401, with the reason and a hint', async () => {
  const missing = await post('/mcp', null, { jsonrpc: '2.0', id: 7, method: 'tools/list' })
  const unknown = await post('/mcp', 'tsk_not-a-real-token', { jsonrpc: '2.0', id: 7, method: 'tools/list' })
  for (const [r, code] of [[missing, 'unauthorized'], [unknown, 'invalid_token']] as const) {
    assert.equal(r.status, 401)
    assert.equal(r.json.jsonrpc, '2.0')
    assert.equal(r.json.id, 7)
    assert.equal(r.json.error.code, missing.json.error.code, 'one JSON-RPC code')
    assert.equal(r.json.error.data.code, code)
    assert.match(r.json.error.data.hint, code === 'unauthorized' ? /Authorization: Bearer/ : /mistyped, expired or revoked/)
  }
  // Outside /mcp the error keeps the HTTP API's shape, now with a hint.
  const api = await http.request(`http://cms.test/p/${pid}/v1/data/query/production?query=1`, { headers: { authorization: 'Bearer tsk_not-a-real-token' } })
  const e = ((await api.json()) as any).error
  assert.equal(e.code, 'invalid_token')
  assert.match(e.hint, /Settings › API › Tokens/)
})

test('a schema managed in code: upsert_type { dryRun } previews with the warning; set_schema_owner\'s dry run says nothing is saved', async () => {
  assert.equal(app.schemas.owner(pid), 'code', 'the demo deploys its schema from code')
  const adminToken = app.admin.createToken({ projectId: pid, label: 'first-run admin', permissions: ['admin'] }).secret
  const definition = { name: 'faqItem', type: 'document', title: 'FAQ item', fields: [{ name: 'question', type: 'string' }] }
  const preview = await call(adminToken, 'upsert_type', { definition, dryRun: true })
  assert.ok(preview.json, JSON.stringify(preview.error))
  assert.equal(preview.json.saved, false)
  assert.equal(preview.json.warnings[0].code, 'schema_managed_in_code')
  assert.match(preview.json.warnings[0].hint, /separe schema pull --out schema\.ts/)
  const write = await call(adminToken, 'upsert_type', { definition })
  assert.equal(write.error.code, 'schema_managed_in_code')
  assert.match(write.error.hint, /separe schema pull/)
  assert.ok(!app.schemas.get(pid).def.types.some((t) => t.name === 'faqItem'), 'nothing was saved')
  const owner = await call(adminToken, 'set_schema_owner', { owner: 'live', dryRun: true })
  assert.ok(owner.json, JSON.stringify(owner.error))
  assert.equal(owner.json.saved, false)
  assert.match(owner.json.note, /^Dry run, nothing saved\. After the change: the Studio/)
  const same = await call(adminToken, 'set_schema_owner', { owner: 'code', dryRun: true })
  assert.match(same.json.note, /^Nothing changes: the owner is already "code"/)
  const unconfirmed = await call(adminToken, 'set_schema_owner', { owner: 'live' })
  assert.equal(unconfirmed.error.code, 'confirmation_required')
  assert.doesNotMatch(unconfirmed.error.message, /destructive/)
})

test('smaller agent findings: query hints per case, loaded tools, an empty publish, the docs index, structured errors', async () => {
  const missing = await call(seeded.readToken, 'query', { query: '*[_type == $t]' })
  assert.equal(missing.error.code, 'query_parse_error')
  assert.equal(missing.error.details.reason, 'missing_param')
  assert.match(missing.error.hint, /pass it in params \(\{ "t": … \}/)
  const fn = await call(seeded.readToken, 'query', { query: '*[_type == "post"]{ "x": nope(title) }' })
  assert.equal(fn.error.details.reason, 'unknown_function')
  assert.match(fn.error.hint, /no function nope\(\).*groq-lite/)
  // Errors carry the same object as structuredContent.
  assert.deepEqual(missing.r.result.structuredContent, { error: missing.error })
  const ctx = await call(seeded.readToken, 'get_project_context', { setup: false })
  const listed = ((await rpc(seeded.readToken, 'tools/list')).result.tools as { name: string }[]).map((t) => t.name)
  for (const n of ['whoami', 'search_docs', 'read_docs']) assert.ok(ctx.json.tools.loaded.includes(n), n)
  assert.deepEqual([...ctx.json.tools.loaded].sort(), [...listed].sort(), 'loaded is what tools/list lists')
  // A published document without a draft: nothing to publish, and the answer says so.
  const editor = app.admin.createToken({ projectId: pid, label: 'first-run editor', permissions: [], role: 'editor' }).secret
  const made = await call(editor, 'create_document', { type: 'author', attributes: { name: 'Published once' } })
  const id = String(made.json.results?.[0]?.id ?? made.json.id).replace(/^drafts\./, '')
  assert.ok((await call(editor, 'publish', { ids: [id] })).json.results.length > 0)
  const again = await call(editor, 'publish', { ids: [id] })
  assert.deepEqual(again.json.results, [])
  assert.match(again.json.note, /^Nothing to publish/)
  const resources = (await rpc(seeded.readToken, 'resources/list')).result.resources as { uri: string }[]
  assert.ok(resources.some((r) => r.uri === 'separe://docs/README.md'), 'the docs index is listed')
})

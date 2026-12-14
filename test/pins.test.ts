// TES-779: pins of the Studio sidebar (src/views/pins.ts), kind `pin` of /v1/views/:kind and of the MCP view tools. A pin is
// a person's own: documents, views, Structure places and tools, at most 7 per person and project, in their order.
// Another person gets 404, anonymous 401, someone outside the project 403 or 404; a target that is gone shows unavailable.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { parsePinTarget, PIN_LIMIT } from '../src/views/pins.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const scope = `scope=project:${pid}`
const pins = (opts: { cookie?: string; csrf?: string; token?: string; anonymous?: boolean } = {}) => call('GET', `/v1/views/pin?${scope}`, opts)
const pin = (body: Record<string, unknown>, opts: { cookie?: string; csrf?: string; token?: string } = {}) => call('POST', `/v1/views/pin?${scope}`, { body, ...opts })
let rpcId = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  const res = r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] }
  return { isError: !!res.isError, json: res.structuredContent ?? JSON.parse(res.content[0].text) }
}

test('setup: a schema with a document', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'hello', _type: 'post', title: 'Hello world' } }, { create: { _id: 'bye', _type: 'post', title: 'Goodbye' } }] } }))
})

test('targets: the four forms, normalized; anything else is pin_target_invalid', () => {
  assert.deepEqual(parsePinTarget('doc:post/drafts.hello'), { kind: 'doc', target: 'doc:post/hello', type: 'post', id: 'hello' })
  assert.equal(parsePinTarget('view:post/default.post.table').kind, 'view')
  assert.deepEqual(parsePinTarget('place:blog/posts').path, ['blog', 'posts'])
  assert.equal(parsePinTarget('tool:media').kind, 'tool')
  assert.equal(parsePinTarget('tool:seo/seo').kind, 'tool')
  for (const bad of ['', 'media', 'doc:post', 'doc:post/a/b', 'file:x', 'tool:Media', 'place:a b', 'tool:../x', 'x'.repeat(700)]) {
    assert.throws(() => parsePinTarget(bad), (e: any) => e.status === 422 && e.code === 'pin_target_invalid' && /doc:<type>\/<id>/.test(e.hint), bad)
  }
})

test('pin and unpin: a document gets its title, the order is kept, pinning again returns the same pin', async () => {
  const a = ok(await pin({ target: 'doc:post/hello' }), 201)
  assert.equal(a.created, true)
  assert.deepEqual([a.view.kind, a.view.label, a.view.available, a.view.dataset, a.view.position], ['doc', 'Hello world', true, 'production', 0])
  assert.ok(a.view.id.startsWith('pin'))
  ok(await pin({ target: 'tool:media', label: 'Pictures' }), 201)
  ok(await pin({ target: 'view:post/default.post.table' }), 201)
  const again = ok(await pin({ target: 'doc:post/drafts.hello' }))
  assert.equal(again.created, false)
  assert.equal(again.view.id, a.view.id)
  const list = ok(await pins())
  assert.equal(list.limit, PIN_LIMIT)
  assert.deepEqual(list.views.map((p: any) => [p.target, p.label]), [['doc:post/hello', 'Hello world'], ['tool:media', 'Pictures'], ['view:post/default.post.table', 'default.post.table']])
  // Move the view first: the others follow in their order.
  const moved = ok(await call('PUT', `/v1/views/pin/${encodeURIComponent('view:post/default.post.table')}?${scope}`, { body: { position: 0 } }))
  assert.equal(moved.view.position, 0)
  assert.deepEqual(ok(await pins()).views.map((p: any) => [p.target, p.position]), [['view:post/default.post.table', 0], ['doc:post/hello', 1], ['tool:media', 2]])
  // A pin keeps its target.
  assert.equal((await call('PUT', `/v1/views/pin/${a.view.id}?${scope}`, { body: { target: 'doc:post/bye' } })).status, 400)
  // Dry run, then unpin by id and by target.
  const dry = ok(await call('DELETE', `/v1/views/pin/${a.view.id}?${scope}&dryRun=true`))
  assert.equal(dry.deleted, false)
  assert.equal(ok(await call('DELETE', `/v1/views/pin/${a.view.id}?${scope}`)).deleted, true)
  assert.equal(ok(await call('DELETE', `/v1/views/pin/${encodeURIComponent('tool:media')}?${scope}`)).deleted, true)
  assert.deepEqual(ok(await pins()).views.map((p: any) => p.target), ['view:post/default.post.table'])
})

test('cap: the 8th pin is 409 pin_limit with a hint; a pinned target still answers', async () => {
  for (const t of ['dashboard', 'content', 'media', 'releases', 'tasks', 'trash']) ok(await pin({ target: `tool:${t}` }), 201)
  assert.equal(ok(await pins()).views.length, PIN_LIMIT)
  const r = await pin({ target: 'tool:query' })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'pin_limit')
  assert.match(r.json.error.hint, /delete_view \{ kind: "pin", id \}/)
  assert.equal((await pin({ target: 'tool:media' })).status, 200, 'pinning a pinned target is not a new pin')
  for (const p of ok(await pins()).views) ok(await call('DELETE', `/v1/views/pin/${p.id}?${scope}`))
})

test('targets must be there: an unknown type or a missing document is 422; a deleted document shows unavailable', async () => {
  for (const target of ['doc:post/nope', 'doc:page/hello', 'view:page/x', 'tool:No']) {
    const r = await pin({ target })
    assert.equal(r.status, 422, `${target}: ${r.text}`)
    assert.equal(r.json.error.code, 'pin_target_invalid')
  }
  ok(await pin({ target: 'doc:post/bye' }), 201)
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ delete: { id: 'bye' } }] } }))
  const [gone] = ok(await pins()).views
  assert.deepEqual([gone.target, gone.available], ['doc:post/bye', false])
  ok(await call('DELETE', `/v1/views/pin/${gone.id}?${scope}`))
})

test('denial: owner-only (404), anonymous 401, outside the project refused, scope must be a project', async () => {
  const mine = ok(await pin({ target: 'doc:post/hello' }), 201).view
  const mira = await h.member('mira@pins.test', 'editor')
  const as = { cookie: mira.cookie, csrf: mira.csrf }
  assert.deepEqual(ok(await pins(as)).views, [], 'another person sees none of my pins')
  for (const [m, path] of [['GET', `/v1/views/pin/${mine.id}?${scope}`], ['PUT', `/v1/views/pin/${mine.id}?${scope}`], ['DELETE', `/v1/views/pin/${mine.id}?${scope}`]] as const) {
    const r = await call(m, path, { ...as, body: m === 'PUT' ? { label: 'x' } : undefined })
    assert.equal(r.status, 404, `${m}: ${r.text}`)
  }
  // Her own pin of the same target is hers, under its own id.
  const hers = ok(await pin({ target: 'doc:post/hello' }, as), 201).view
  assert.notEqual(hers.id, mine.id)
  assert.equal((await pins({ anonymous: true })).status, 401)
  assert.equal((await call('POST', `/v1/views/pin?${scope}`, { anonymous: true, body: { target: 'tool:media' } })).status, 401)
  // Someone who is not a member of the project.
  const { hashPassword } = await import('../src/auth/password.ts')
  h.app.admin.createUser({ email: 'stranger@pins.test', name: 'Stranger', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const stranger = await h.login('stranger@pins.test', 'member-password-1')
  const denied = await call('POST', `/v1/views/pin?${scope}`, { cookie: stranger.cookie, csrf: stranger.csrf, body: { target: 'tool:media' } })
  assert.ok(denied.status === 403 || denied.status === 404, denied.text)
  assert.equal((await call('GET', '/v1/views/pin?scope=instance')).status, 400)
  ok(await call('DELETE', `/v1/views/pin/${hers.id}?${scope}`, as))
  ok(await call('DELETE', `/v1/views/pin/${mine.id}?${scope}`))
})

test('MCP: list_views, upsert_view (dry run) and delete_view take kind "pin", for the token\'s own pins', async () => {
  const token = await h.token(['content:read'])
  const dry = await mcp(token, 'upsert_view', { kind: 'pin', target: 'doc:post/hello', dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.json))
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(ok(await pins({ token })).views, [], 'a dry run stores nothing')
  const made = await mcp(token, 'upsert_view', { kind: 'pin', target: 'doc:post/hello', name: 'Start here' })
  assert.equal(made.json.view.label, 'Start here')
  const listed = await mcp(token, 'list_views', { kind: 'pin' })
  assert.deepEqual(listed.json.views.map((p: any) => p.target), ['doc:post/hello'])
  assert.deepEqual(ok(await pins()).views, [], 'the owner does not see the token\'s pins')
  const bad = await mcp(token, 'upsert_view', { kind: 'pin', target: 'nope' })
  assert.equal(bad.isError, true)
  assert.match(JSON.stringify(bad.json), /pin_target_invalid/)
  const gone = await mcp(token, 'delete_view', { kind: 'pin', id: 'doc:post/hello', confirm: true })
  assert.equal(gone.json.deleted, true, JSON.stringify(gone.json))
})

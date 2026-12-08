// TES-522 (0.77): the database header (cover and description) belongs to the type, the same in every view, as in
// Notion (src/views/header.ts): GET and PATCH /v1/projects/:pid/datasets/:dataset/types/:type/header, the views list of a
// type carries it, MCP through call_api. Readers read it and cannot change it; private and out-of-scope types are
// 404; an explicit empty description is kept (it hides the type's schema description); a view no longer takes `header`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const HP = (type: string, ds = 'production') => `/v1/projects/${h.pid}/datasets/${ds}/types/${type}/header`
const VIEWS = (type: string, ds = 'production') => `/v1/views/documents?scope=project:${h.pid}&dataset=${ds}&type=${type}`
const VIEW = (id: string) => `/v1/views/documents/${id}?scope=project:${h.pid}&dataset=production`
const COVER = 'image-abc123-1600x900-jpg'

test('setup: a public type with a description, another type and a private type', async () => {
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'task', type: 'document', description: 'Work to do.', fields: [{ name: 'title', type: 'string' }, { name: 'state', type: 'string', options: { list: ['todo', 'done'] } }] },
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'vault', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  ] } } })
  assert.equal(r.status, 200, r.text)
  for (const [id, kind] of [['t-table', 'table'], ['t-board', 'board'], ['t-list', 'list']]) {
    const v = await h.call('PUT', VIEW(id), { body: { type: 'task', name: id, kind, ...(kind === 'board' ? { groupBy: 'state' } : {}) } })
    assert.equal(v.status, 201, v.text)
  }
})

test('a type without a header: GET answers an empty header; the views list carries it', async () => {
  const r = await h.call('GET', HP('task'))
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json, { type: 'task', header: {}, updatedAt: null, updatedBy: null })
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual((await h.call('GET', VIEWS('task'))).json.header, {})
})

test('set the cover and description: every view of the type shows the same header', async () => {
  const r = await h.call('PATCH', HP('task'), { body: { cover: COVER, description: '  Everything we do.  ' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.header, { cover: COVER, description: 'Everything we do.' })
  assert.equal(r.json.changed, true)
  assert.ok(r.json.updatedAt)
  const list = (await h.call('GET', VIEWS('task'))).json
  assert.deepEqual(list.header, { cover: COVER, description: 'Everything we do.' })
  assert.deepEqual(list.views.map((v: any) => v.id), ['t-table', 't-board', 't-list'])
  for (const v of list.views) assert.equal(v.header, undefined, `${v.id} has no header of its own`)
  // A view saved now, of any layout, is under the same header (nothing to copy).
  assert.equal((await h.call('PUT', VIEW('t-gallery'), { body: { type: 'task', name: 'Gallery', kind: 'gallery' } })).status, 201)
  assert.deepEqual((await h.call('GET', VIEWS('task'))).json.header, { cover: COVER, description: 'Everything we do.' })
  // Other types and other datasets keep their own (none).
  assert.deepEqual((await h.call('GET', HP('note'))).json.header, {})
  assert.ok([200, 201].includes((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status))
  assert.deepEqual((await h.call('GET', HP('task', 'staging'))).json.header, {})
  // The change is in the activity log.
  const log = await h.call('GET', `/v1/projects/${h.pid}/activity?action=view.header_saved`)
  assert.equal(log.status, 200, log.text)
  assert.ok(log.json.events.some((e: any) => e.target?.id === 'task'), log.text)
})

test('only the parts given change; null removes one; "" hides the type description; an empty header is deleted', async () => {
  const desc = await h.call('PATCH', HP('task'), { body: { description: 'Only the description.' } })
  assert.deepEqual(desc.json.header, { cover: COVER, description: 'Only the description.' }, 'the cover is kept')
  const same = await h.call('PATCH', HP('task'), { body: { description: 'Only the description.' } })
  assert.equal(same.json.changed, false)
  const empty = await h.call('PATCH', HP('task'), { body: { description: '   ' } })
  assert.deepEqual(empty.json.header, { cover: COVER, description: '' }, 'an explicit empty description is kept')
  const noCover = await h.call('PATCH', HP('task'), { body: { cover: null } })
  assert.deepEqual(noCover.json.header, { description: '' })
  const gone = await h.call('PATCH', HP('task'), { body: { description: null } })
  assert.deepEqual(gone.json.header, {}, 'null removes the description: the type description shows again')
  assert.deepEqual((await h.call('GET', HP('task'))).json, { type: 'task', header: {}, updatedAt: null, updatedBy: null })
})

test('dry runs store nothing', async () => {
  const dry = await h.call('PATCH', `${HP('task')}?dryRun=true`, { body: { description: 'Not saved' } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.header, dry.json.changed], [true, { description: 'Not saved' }, true])
  const inBody = await h.call('PATCH', HP('task'), { body: { description: 'Not saved either', dryRun: true } })
  assert.equal(inBody.json.dryRun, true)
  assert.deepEqual((await h.call('GET', HP('task'))).json.header, {})
})

test('validation: each error names its path and has a hint', async () => {
  const bad = async (body: unknown, path: string, msg: RegExp) => {
    const r = await h.call('PATCH', HP('task'), { body })
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'view_invalid')
    assert.equal(r.json.error.details.path, path)
    assert.ok(r.json.error.hint)
    assert.match(`${r.json.error.message} ${r.json.error.hint}`, msg)
  }
  await bad({ cover: 'https://x.example/a.jpg' }, 'cover', /image asset id/)
  await bad({ cover: 12 }, 'cover', /image asset id/)
  await bad({ description: 'x'.repeat(2001) }, 'description', /at most 2000/)
  await bad({ description: 5 }, 'description', /at most 2000/)
  await bad({ title: 'x' }, 'title', /Unknown header key/)
  await bad(['x'], '', /an object/)
  // A view refuses the old per-view header and says where it went.
  const v = await h.call('PUT', VIEW('t-old'), { body: { type: 'task', name: 'Old', kind: 'table', header: { description: 'x' } } })
  assert.equal(v.status, 422, v.text)
  assert.equal(v.json.error.details.path, 'header')
  assert.match(v.json.error.hint, /types\/<type>\/header.*call_api/)
  const rows = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/t-table/rows`, { body: { view: { name: 'x', kind: 'table', header: {} } } })
  assert.equal(rows.status, 422, 'an unsaved definition with a header is refused too')
})

test('a reader reads the header and cannot change it; personal views give no right to it', async () => {
  await h.call('PATCH', HP('task'), { body: { description: 'Shared header' } })
  const reader = await h.token(['content:read'])
  const r = await h.call('GET', HP('task'), { token: reader })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.header, { description: 'Shared header' })
  const denied = await h.call('PATCH', HP('task'), { token: reader, body: { description: 'Mine now' } })
  assert.equal(denied.status, 403, denied.text)
  assert.equal(denied.json.error.code, 'forbidden')
  const dry = await h.call('PATCH', `${HP('task')}?dryRun=true`, { token: reader, body: { description: 'Mine now' } })
  assert.equal(dry.status, 403, 'a dry run is refused too')
  const personal = await h.call('PUT', VIEW('r-mine'), { token: reader, body: { type: 'task', name: 'Mine', kind: 'table', personal: true } })
  assert.equal(personal.status, 201, personal.text)
  assert.equal((await h.call('PATCH', HP('task'), { token: reader, body: { description: 'x' } })).status, 403)
  // A writer of another type only cannot change this type's header.
  const noteWriter = await h.token(['content:read', 'content:write'], { types: { read: null, write: ['note'] } })
  assert.equal((await h.call('PATCH', HP('task'), { token: noteWriter, body: { description: 'x' } })).status, 403)
  assert.equal((await h.call('PATCH', HP('note'), { token: noteWriter, body: { description: 'Notes' } })).status, 200)
  assert.deepEqual((await h.call('GET', HP('task'))).json.header, { description: 'Shared header' })
})

test('private and unreadable types answer 404, like a type that does not exist', async () => {
  await h.call('PATCH', HP('vault'), { body: { description: 'Secret things' } })
  const reader = await h.token(['content:read', 'content:write'], { types: { read: ['*'], write: null } })
  for (const [method, body] of [['GET', undefined], ['PATCH', { description: 'x' }]] as const) {
    const r = await h.call(method, HP('vault'), { token: reader, body })
    assert.equal(r.status, 404, `${method}: ${r.text}`)
    assert.ok(!r.text.includes('Secret things'))
    assert.equal((await h.call(method, HP('nope'), { token: reader, body })).status, 404)
  }
  assert.equal((await h.call('GET', VIEWS('vault'), { token: reader })).status, 404)
  const taskOnly = await h.token(['content:read'], { types: { read: ['task'], write: null } })
  assert.equal((await h.call('GET', HP('note'), { token: taskOnly })).status, 404, 'a type outside the read scope')
  assert.equal((await h.call('GET', HP('task'), { token: taskOnly })).status, 200)
  assert.equal((await h.call('GET', HP('task'), { anonymous: true })).status, 401)
  const staging = await h.token(['content:read'], { datasets: ['staging'] })
  assert.equal((await h.call('GET', HP('task'), { token: staging })).status, 403, 'a token of another dataset')
  // The owner still reads the private type's header.
  assert.deepEqual((await h.call('GET', HP('vault'))).json.header, { description: 'Secret things' })
})

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: the header through call_api (dry run, partial), list_views reads it, readers are refused', async () => {
  const admin = await h.token(['admin'])
  const tools = (await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list' } })).json.result.tools as any[]
  assert.ok(!tools.some((t) => t.name === 'set_database_header'), 'no tool of its own: one route, reached with call_api')
  const writer = await h.token(['content:read', 'content:write'])
  const path = (type: string) => `/v1/projects/${h.pid}/datasets/production/types/${type}/header`
  const setHeader = (token: string, type: string, body: Record<string, unknown>, dryRun = false) => mcp(token, 'call_api', { method: 'PATCH', path: path(type), body, ...(dryRun ? { dryRun: true } : {}) })
  const dry = await setHeader(writer, 'task', { description: 'From an agent' }, true)
  assert.ok(!dry.isError, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual((await h.call('GET', HP('task'))).json.header, { description: 'Shared header' })
  const set = await setHeader(writer, 'task', { cover: COVER })
  assert.ok(!set.isError, set.text)
  assert.deepEqual(set.json.header, { cover: COVER, description: 'Shared header' }, 'only the cover changed')
  const listed = await mcp(writer, 'list_views', { type: 'task' })
  assert.deepEqual(listed.json.header, { cover: COVER, description: 'Shared header' })
  const removed = await setHeader(writer, 'task', { cover: null })
  assert.deepEqual(removed.json.header, { description: 'Shared header' })
  const bad = await setHeader(writer, 'task', { cover: 'not-an-asset' })
  assert.ok(bad.isError)
  assert.match(bad.text, /view_invalid/)
  const reader = await h.token(['content:read'])
  const denied = await setHeader(reader, 'task', { description: 'x' })
  assert.ok(denied.isError, denied.text)
  const hidden = await setHeader(writer, 'vault', { description: 'x' })
  assert.ok(hidden.isError)
  assert.match(hidden.text, /not_found/)
})

test('a deleted dataset takes its headers along', async () => {
  assert.equal((await h.call('PATCH', HP('task', 'staging'), { body: { description: 'Staging only' } })).status, 200)
  const del = await h.call('DELETE', `/v1/projects/${h.pid}/datasets/staging?confirm=staging`)
  assert.ok([200, 204].includes(del.status), del.text)
  assert.ok([200, 201].includes((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status))
  assert.deepEqual((await h.call('GET', HP('task', 'staging'))).json.header, {})
})

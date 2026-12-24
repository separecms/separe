// TES-583: the findings of the security review of write scopes, one test each: a file's id that becomes a document, a
// person's approval of an agent's call, a delete and a create in one write, pages below a moved page, and the versions
// of a document in releases. The approval inside an agent's run is in test/ai-agents-review.test.ts.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness, type Res } from './security-helpers.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/v1/projects/${pid}`, A = `/p/${pid}/v1`
type Auth = { cookie: string; csrf: string } | null
const send = (a: Auth, method: string, path: string, body?: unknown) => call(method, path, { ...(a ? { cookie: a.cookie, csrf: a.csrf } : {}), ...(body === undefined ? {} : { body }) })
const mutate = (a: Auth, mutations: unknown[]) => send(a, 'POST', `${A}/data/mutate/production`, { mutations })
const act = (a: Auth, actions: unknown[]) => send(a, 'POST', `${A}/data/actions/production`, { actions })
const ok = (r: Res) => { assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = (r: Res, code: string) => { assert.equal(r.status, 403, r.text); assert.equal(r.json.error.code, code, r.text); return r.json.error }
const raw = (id: string) => app.store.load(app.admin.dataset(pid, 'production')!).get(id) as Record<string, any> | undefined
let n = 0
const person = async (writeScope: unknown) => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Review ${++n}`, permissions: ['content:read', 'content:write', 'content:publish', 'assets:write'], writeScope } })
  assert.equal(r.status, 201, r.text)
  const m = await h.member(`review${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf }
}
const MINE = 'team == "mine"'

test('setup', async () => {
  const fields = [{ name: 'title', type: 'string' }, { name: 'team', type: 'string' }, { name: 'price', type: 'number' }]
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'item', type: 'document', fields }, { name: 'other', type: 'document', fields }, { name: 'page', type: 'document', tree: {}, fields }] } } }))
})

test('1: the id of an uploaded file does not become a document of somebody limited to fields', async () => {
  const p = await person({ fields: ['title'] }), both = await person({ filter: MINE, fields: ['title'] })
  let shade = 0
  for (const a of [p, both]) {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: ++shade * 40, g: 0, b: 0 } } }).png().toBuffer()
    const up = await call('POST', `${A}/assets/images/production?filename=a${shade}.png`, { cookie: a.cookie, csrf: a.csrf, raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
    const id = /image-[\w-]+/.exec(JSON.stringify(ok(up)))![0]
    refused(await mutate(a, [{ delete: { id } }, { create: { _id: id, _type: 'item', title: 'New', team: 'mine', price: 999 } }]), 'field_not_writable')
    assert.notEqual(raw(id)?._type, 'item')
  }
})

test('2: a person with a limit does not decide an agent\'s held call; somebody without one does', async () => {
  ok(await mutate(null, [{ create: { _id: 'held', _type: 'item', title: 'Held', team: 'theirs' } }]))
  const token = await h.token(['content:read', 'content:write', 'content:publish'], { policy: { requireApproval: ['content.publish'] } })
  const m = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'unpublish', arguments: { ids: ['held'] } } } })
  assert.match(m.text, /approval_required/)
  const limits = [await person({ filter: MINE }), await person({ fields: ['title'] })]
  const free = await h.member('free@ws.test', 'editor')
  const task = async (a: Auth) => ok(await send(a, 'GET', `${P}/tasks?kind=tool_call`)).tasks[0]
  for (const a of limits) {
    const t = await task(a)
    assert.equal(t.canDecide, false)
    const r = ok(await send(a, 'POST', `${P}/tasks/decide`, { ids: [t.id], decision: 'approve' })).results[0]
    assert.equal(r.ok, false); assert.equal(r.error.status, 403); assert.match(r.error.message, /only some documents, fields or languages/)
    assert.ok(raw('held'), 'still published')
  }
  const t = await task(free); assert.equal(t.canDecide, true)
  assert.equal(ok(await send(free, 'POST', `${P}/tasks/decide`, { ids: [t.id], decision: 'approve' })).results[0].ok, true)
  assert.equal(raw('held'), undefined)
})

test('3: a delete and a create in one write change the whole document, its type and its creation date', async () => {
  const doc = { title: 'T', team: 'mine', price: 1 }
  ok(await mutate(null, [{ create: { _id: 'd1', _type: 'item', ...doc } }, { create: { _id: 'drafts.d2', _type: 'item', ...doc } }, { create: { _id: 'd3', _type: 'item', ...doc } }]))
  const f = await person({ fields: ['title'] })
  for (const type of ['item', 'other']) {
    refused(await mutate(f, [{ delete: { id: 'd1' } }, { create: { _id: 'd1', _type: type, ...doc } }]), 'field_not_writable')
    refused(await mutate(f, [{ delete: { id: 'drafts.d2' } }, { create: { _id: 'drafts.d2', _type: type, ...doc } }]), 'field_not_writable')
  }
  const t = await person({ filter: '_type in ["item", "other"]' })
  assert.equal(refused(await mutate(t, [{ delete: { id: 'd1' } }, { create: { _id: 'd1', _type: 'other', ...doc } }]), 'field_not_writable').details.frozen, true)
  assert.equal(raw('d1')!._type, 'item')
  // The ordinary ways stay open: an edit, a publish, a discard, a replace.
  ok(await act(f, [{ actionType: 'sanity.action.document.edit', publishedId: 'd1', patch: { set: { title: 'New' } } }]))
  ok(await act(f, [{ actionType: 'sanity.action.document.publish', publishedId: 'd1', draftId: 'drafts.d1' }]))
  ok(await mutate(f, [{ createOrReplace: { _id: 'd1', _type: 'item', ...doc, title: 'Again' } }]))
  const c = await person({ filter: '_createdAt > "2020-01-01"' })
  ok(await act(c, [{ actionType: 'sanity.action.document.edit', publishedId: 'd3', patch: { set: { title: 'By date' } } }]))
  ok(await act(c, [{ actionType: 'sanity.action.document.publish', publishedId: 'd3', draftId: 'drafts.d3' }]))
})

test('4: a page moves only with pages the filter allows, at any depth', async () => {
  const at = (id: string) => ({ _type: 'reference', _ref: id })
  ok(await mutate(null, [
    { create: { _id: 'pa', _type: 'page', title: 'A', team: 'mine' } }, { create: { _id: 'pb', _type: 'page', title: 'B', team: 'mine' } }, { create: { _id: 'free', _type: 'page', title: 'F', team: 'mine' } },
    { create: { _id: 'mid', _type: 'page', title: 'M', team: 'mine', parent: at('pa') } }, { create: { _id: 'drafts.kid', _type: 'page', title: 'K', team: 'theirs', parent: at('mid') } },
  ]))
  const p = await person({ filter: MINE })
  refused(await send(p, 'POST', `${A}/tree/production/page/move`, { id: 'pa', parent: 'pb' }), 'document_out_of_scope')
  refused(await mutate(p, [{ patch: { id: 'pa', set: { parent: at('pb') } } }]), 'document_out_of_scope')
  ok(await mutate(p, [{ patch: { id: 'pa', set: { title: 'Renamed' } } }]))
  ok(await send(p, 'POST', `${A}/tree/production/page/move`, { id: 'free', parent: 'pb' }))
})

test('5 and 6: versions in releases keep the frozen fields and go with a document only inside the filter', async () => {
  for (const r of ['r1', 'r2']) ok(await act(null, [{ actionType: 'sanity.action.release.create', releaseId: r, metadata: { title: r, releaseType: 'undecided' } }]))
  const version = (a: Auth, type: string, versionId: string, more: Record<string, unknown> = {}) => act(a, [{ actionType: `sanity.action.document.version.${type}`, versionId, ...more }])
  ok(await mutate(null, [{ create: { _id: 'v1', _type: 'item', title: 'V1', team: 'mine' } }, { create: { _id: 'v2', _type: 'item', title: 'V2', team: 'mine' } }]))
  const two = await person({ filter: 'team in ["mine", "ours"]' })
  ok(await act(two, [{ actionType: 'sanity.action.document.version.unpublish', versionId: 'versions.r1.v1', publishedId: 'v1' }]))
  const moved = await version(two, 'replace', 'versions.r1.v1', { document: { _id: 'versions.r1.v1', _type: 'item', title: 'V1', team: 'ours' } })
  assert.equal(refused(moved, 'field_not_writable').details.frozen, true)
  ok(await version(two, 'replace', 'versions.r1.v1', { document: { _id: 'versions.r1.v1', _type: 'item', title: 'V1 later', team: 'mine' } }))

  const p = await person({ filter: MINE })
  ok(await version(null, 'create', 'versions.r2.v2', { publishedId: 'v2', document: { _id: 'versions.r2.v2', _type: 'item', title: 'V2', team: 'theirs' } }))
  refused(await mutate(p, [{ delete: { id: 'v2' } }]), 'document_out_of_scope')
  assert.ok(raw('v2'))
  // Somebody else deleted it: putting it back would put that version back as well.
  ok(await mutate(null, [{ delete: { id: 'v2' } }]))
  assert.match((await send(p, 'POST', `${A}/trash/production/restore`, { ids: ['v2'] })).text, /document_out_of_scope/)
  assert.equal(raw('drafts.v2') ?? raw('v2'), undefined)
})

// WS-Y (0.6 security audit): releases, the scheduler, live events and error envelopes.
//  - Y-05: a due release the scheduler cannot run (archived project) must not spin a 50 ms timer loop.
//  - Y-08: internal errors (SQL, driver messages) never reach release errors, webhooks or MCP tool results.
//  - Y-09: whole-release changes and schedule cancels respect the caller's type scope.
//  - Y-10: release lists and versions never show documents outside the caller's read scope.
//  - Y-11: one huge transaction is one small live event; a reader that does not read is cut off by bytes.
// Plus regression guards for what the audit found sound: release perspectives, $identity caching, the settings deep
// merge, the token policy endpoint and retention across projects.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { ReleaseScheduler } from '../src/releases/scheduler.ts'
import { live, eventFor } from '../src/live/index.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { runRevisionRetention } from '../src/content/retention.ts'
import { LIVE_LIMITS } from '../src/live/index.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const R = `${P}/releases/production`
const A = `${P}/data/actions/production`
const ds = () => h.app.dataset(h.app.project(h.pid))

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })
const mutate = async (mutations: unknown[], opts: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { ...opts, body: { mutations } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
await mutate([{ create: { _id: 'p1', _type: 'post', title: 'Post' } }, { create: { _id: 'g1', _type: 'page', title: 'Secret page' } }])
await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }, { actionType: 'sanity.action.document.publish', publishedId: 'g1' }] } })
const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Posts', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['post'], write: ['post'] } } })
const posts = await h.member('posts@sec.test', role.json.role.id)
const asPosts = { cookie: posts.cookie, csrf: posts.csrf }

let rpc = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  return { isError: !!r.result?.isError, text: r.result?.content?.[0]?.text ?? JSON.stringify(r.error) }
}

async function mixedRelease(title: string) {
  const id = (await h.call('POST', A, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title } }] } })).json.releases[0].id
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: `${title} post` } } }] } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'g1', versionId: `versions.${id}.g1`, patch: { set: { title: `${title} page` } } }] } })).status, 200)
  return id
}

test('Y-09: a type-scoped publisher cannot schedule, unschedule, archive, delete or revert a release with other types', async () => {
  const id = await mixedRelease('Mixed')
  const soon = new Date(Date.now() + 3600e3).toISOString()
  const sch = await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: soon }] } })
  assert.equal(sch.status, 403)
  assert.equal(sch.json.error.code, 'type_not_allowed')
  assert.doesNotMatch(sch.text, /page|g1/, 'the refusal does not name hidden types or ids')
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.archive', releaseId: id }] } })).status, 403)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: soon }] } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.unschedule', releaseId: id }] } })).status, 403)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.unschedule', releaseId: id }] } })).status, 200)
  // Revert of a published release: no revert release with hidden documents, no hidden ids in changedSince.
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: id }] } })).status, 200)
  const before = (await h.call('GET', R)).json.releases.length
  const rev = await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'separe.action.release.revert', releaseId: id }] } })
  assert.equal(rev.status, 403)
  assert.doesNotMatch(rev.text, /g1/)
  assert.equal((await h.call('GET', R)).json.releases.length, before)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.archive', releaseId: id }] } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.delete', releaseId: id }] } })).status, 403)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.unarchive', releaseId: id }] } })).status, 403)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.delete', releaseId: id }] } })).status, 200)
  // A release with only their own type still works for them.
  const own = (await h.call('POST', A, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Own' } }] } })).json.releases[0].id
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${own}.p1`, patch: { set: { title: 'Own post' } } }] } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.archive', releaseId: own }] } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.delete', releaseId: own }] } })).status, 200)
})

test('Y-09: single-document schedules of other types cannot be cancelled by a scoped publisher', async () => {
  await mutate([{ createOrReplace: { _id: 'drafts.g1', _type: 'page', title: 'Next page' } }])
  const s = await h.call('POST', `${P}/schedules/production`, { body: { documentId: 'g1', action: 'publish', at: new Date(Date.now() + 3600e3).toISOString() } })
  assert.equal(s.status, 201)
  const r = await h.call('DELETE', `${P}/schedules/production/${s.json.id}`, asPosts)
  assert.equal(r.status, 404)
  assert.equal((await h.call('DELETE', `${P}/schedules/production/${s.json.id}`)).status, 200)
})

test('Y-10: release lists count only visible versions; a reused id never shows the other type\'s document', async () => {
  const id = await mixedRelease('Counted')
  const mine = (await h.call('GET', R, asPosts)).json.releases.find((r: any) => r.id === id)
  assert.equal(mine.documentCount, 1)
  assert.equal((await h.call('GET', R)).json.releases.find((r: any) => r.id === id).documentCount, 2)
  // The scoped user drafts a brand-new post id in a release; later a page with the same id is published by someone else.
  const fresh = (await h.call('POST', A, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Fresh' } }] } })).json.releases[0].id
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { ...asPosts, body: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'shared', versionId: `versions.${fresh}.shared`, document: { _type: 'post', title: 'Mine' } }] } })).status, 200)
  await mutate([{ create: { _id: 'shared', _type: 'page', title: 'Board minutes' } }])
  await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'shared' }] } })
  const v = await h.call('GET', `${R}/${fresh}/documents/shared`, asPosts)
  assert.equal(v.status, 200)
  assert.equal(v.json.published, null)
  assert.doesNotMatch(v.text, /Board minutes/)
  const g = await h.call('GET', `${R}/${fresh}`, asPosts)
  assert.doesNotMatch(g.text, /Board minutes/)
})

test('Y-05: a due release in an archived project does not spin the scheduler', async () => {
  const id = (await h.call('POST', A, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Archived later' } }] } })).json.releases[0].id
  await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: 'Later' } } }] } })
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: new Date(Date.now() + 3600e3).toISOString() }] } })).status, 200)
  h.app.admin.db.prepare("UPDATE releases SET publish_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/archive`, { body: {} })).status, 200)
  const svc = releases(h.app)
  const original = svc.runDue.bind(svc)
  let runs = 0
  svc.runDue = (now?: Date) => { runs++; return original(now) }
  const sched = new ReleaseScheduler(h.app, { holder: 'y-loop', intervalMs: 60_000 })
  const stop = sched.start()
  try {
    await new Promise((r) => setTimeout(r, 700))
    assert.ok(runs <= 2, `the scheduler ran ${runs} times in 700 ms`)
  } finally {
    stop()
    svc.runDue = original
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/archive`, { body: { archived: false } })).status, 200)
    await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.unschedule', releaseId: id }] } })
  }
})

test('Y-08: internal errors are not shown in release errors, webhooks or MCP tool results', async () => {
  const tok = await h.token(['content:read', 'content:write', 'content:publish'])
  const id = (await h.call('POST', A, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Broken' } }] } })).json.releases[0].id
  await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: 'Broken' } } }] } })
  const content = h.app.content
  const original = content.publishVersions.bind(content)
  const quiet = console.error
  content.publishVersions = () => { throw new Error('duplicate key value violates unique constraint "documents_pkey" in SELECT doc FROM documents') }
  console.error = () => {}
  try {
    const pub = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: id }] } })
    assert.equal(pub.status, 500)
    assert.doesNotMatch(pub.text, /constraint|SELECT/)
    const stored = (await h.call('GET', `${R}/${id}`)).json.error
    assert.equal(stored.code, 'internal_error')
    assert.doesNotMatch(JSON.stringify(stored), /constraint|SELECT/)
    const viaMcp = await tool(tok, 'run_document_actions', { actions: [{ actionType: 'sanity.action.release.publish', releaseId: id }] })
    assert.equal(viaMcp.isError, true)
    assert.doesNotMatch(viaMcp.text, /constraint|SELECT/)
    assert.match(viaMcp.text, /errorId/)
  } finally { content.publishVersions = original; console.error = quiet }
  // User errors keep their message (agents need them).
  const bad = await tool(tok, 'query', { query: '*[' })
  assert.equal(bad.isError, true)
  assert.doesNotMatch(bad.text, /Internal server error/)
})

test('Y-11: a transaction above LIVE_LIMITS.maxIds is one dataset-scope event with type tags only', async () => {
  LIVE_LIMITS.maxIds = 5
  try {
    const hub = live(h.app)
    const head = hub.head(ds().id)
    await mutate(Array.from({ length: 12 }, (_, i) => ({ create: { _id: `bulk${i}`, _type: 'post', title: `Bulk ${i}` } })))
    await new Promise((r) => setImmediate(r))
    const r = hub.since(ds().id, head)
    assert.equal(r.kind, 'replay')
    const rec = (r as { records: any[] }).records.at(-1)
    assert.equal(rec.truncated, 12)
    assert.ok(rec.changes.length <= 2, 'the ring buffer keeps one entry per type')
    const ctx = { project: h.app.project(h.pid), ds: ds(), access: resolveAccess({ kind: 'user', user: h.app.admin.listUsers()[0] }, h.pid, (uid) => h.app.identity.store.grant(h.pid, uid)) }
    const ev = eventFor(h.app, { ctx, perspective: 'drafts' }, rec)!
    assert.equal(ev.scope, 'dataset')
    assert.deepEqual(ev.documentIds, [])
    assert.ok(ev.tags.includes(`separe:${h.pid}:type:post`))
  } finally { LIVE_LIMITS.maxIds = 1000 }
})

test('Y-11: a live reader that stops reading is cut off once its backlog passes LIVE_LIMITS.maxBacklogKb', async () => {
  LIVE_LIMITS.maxBacklogKb = 4
  let res: Response
  try { res = await h.http.request(`http://cms.test${P}/data/live/production?includeDrafts=true`, { headers: { cookie: h.owner.cookie } }) } finally { LIVE_LIMITS.maxBacklogKb = 1024 }
  assert.equal(res.status, 200)
  for (let i = 0; i < 40; i++) await mutate([{ createOrReplace: { _id: 'drafts.p1', _type: 'post', title: `Edit ${i} ${'x'.repeat(50)}` } }])
  await new Promise((r) => setImmediate(r))
  // The server ends the stream: read what was queued, with a deadline instead of hanging.
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 3000
  for (;;) {
    const r = await Promise.race([reader.read(), new Promise<'t'>((ok) => setTimeout(() => ok('t'), Math.max(1, deadline - Date.now())).unref())])
    if (r === 't') { await reader.cancel().catch(() => {}); break }
    if (r.done) break
    text += dec.decode(r.value, { stream: true })
  }
  assert.match(text, /event: reconnect\ndata: \{"type":"reconnect"[^\n]*"reason":"slow_consumer"/)
})

test('sound: release perspectives need content:read and follow the read scope', async () => {
  const id = await mixedRelease('Perspective')
  const anon = await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: '*[_id in ["p1", "g1"]]{_id, title}', perspective: `release:${id}` } })
  assert.equal(anon.status, 401)
  const wo = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await h.call('POST', `${P}/data/query/production`, { token: wo, body: { query: '*[0]', perspective: `release:${id}` } })).status, 403)
  const scoped = await h.call('POST', `${P}/data/query/production`, { ...asPosts, body: { query: '*[_id in ["p1", "g1"]]{_id, title}', perspective: `release:${id}` } })
  assert.equal(scoped.status, 200)
  assert.deepEqual(scoped.json.result, [{ _id: 'p1', title: 'Perspective post' }])
})

test('sound: $identity results are cached per principal', async () => {
  const a = await h.token(['content:read'])
  const b = await h.token(['content:read'])
  const q = { query: '{"me": $identity, "n": count(*[_type == "post"])}' }
  const ra = await h.call('POST', `${P}/data/query/production`, { token: a, body: q })
  const rb = await h.call('POST', `${P}/data/query/production`, { token: b, body: q })
  const anon = await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: q })
  assert.ok(ra.json.result.me && rb.json.result.me)
  assert.notEqual(ra.json.result.me, rb.json.result.me)
  assert.equal(anon.json.result.me, null)
  assert.equal((await h.call('POST', `${P}/data/query/production`, { token: a, body: { ...q, params: { identity: 'x' } } })).json.error.code, 'param_reserved')
})

test('sound: the settings deep merge ignores __proto__, constructor and prototype', async () => {
  const raw = '{"settings":{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}},"cache":{"__proto__":{"polluted":3}}}}'
  const r = await h.call('PATCH', `/v1/projects/${h.pid}`, { raw, headers: { 'content-type': 'application/json' } })
  assert.ok(r.status < 500, r.text)
  assert.equal(({} as any).polluted, undefined)
  const s = h.app.project(h.pid).settings as any
  assert.ok(!Object.hasOwn(s, '__proto__') && !Object.hasOwn(s, 'constructor'))
  assert.equal(Object.getPrototypeOf(s), Object.prototype)
  const deep = '{"settings":{"x":' + '{"a":'.repeat(20000) + '1' + '}'.repeat(20000) + '}}'
  const d = await h.call('PATCH', `/v1/projects/${h.pid}`, { raw: deep, headers: { 'content-type': 'application/json' } })
  assert.equal(d.status, 400)
})

test('sound: the token policy endpoint is per project; retention never touches another project', async () => {
  const other = await h.call('POST', '/v1/projects', { body: { name: 'Other' } })
  const B = other.json.project?.id ?? other.json.id
  assert.ok(B, other.text)
  const tokB = await h.call('POST', `/v1/projects/${B}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'b', permissions: ['content:read'] } })
  const idB = tokB.json.token.id
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/tokens/${idB}`)).status, 404)
  const adminA = await h.token(['admin'])
  assert.equal((await h.call('GET', `/v1/projects/${B}/tokens/${idB}`, { token: adminA })).status, 404) // TES-743
  // Retention in project A with the strictest settings leaves project B's revisions alone.
  await h.call('POST', `/v1/projects/${B}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  for (let i = 0; i < 3; i++) {
    const w = await h.call('POST', `/p/${B}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.b1', _type: 'post', title: `B ${i}` } }] } })
    assert.equal(w.status, 200, w.text)
    assert.equal((await h.call('POST', `/p/${B}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'b1' }] } })).status, 200)
  }
  const bDs = h.app.dataset(h.app.project(B))
  const count = () => h.app.store.history(bDs, 'b1', 1000).length
  const before = count()
  assert.ok(before >= 3)
  const rep = await runRevisionRetention(h.app, h.pid, { days: 1, keepLast: 1, now: Date.now() + 400 * 864e5 })
  assert.ok(rep.datasets.every((d) => h.app.admin.datasets(h.pid).some((x) => x.name === d.dataset)))
  assert.equal(count(), before)
})

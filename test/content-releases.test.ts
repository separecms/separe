// TES-010: content releases and scheduled publishing: release perspectives in queries, atomic publish (rollback on a
// validation failure), revert, the scheduler (catch-up, lease, idempotence), single-document schedules, webhooks,
// the retention contract, MCP tools and the permission-denied paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { releases } from '../src/releases/service.ts'
import { ReleaseScheduler, LEASE } from '../src/releases/scheduler.ts'
import { parsePerspective } from '../src/releases/perspective.ts'
import { runRevisionRetention } from '../src/content/retention.ts'
import { live } from '../src/live/index.ts'
import type { LiveRecord } from '../src/live/hub.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-releases-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-rel'
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

let cookie = ''
let csrf = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}

let pid = ''
let api = ''
let rel = ''
let writer = ''   // content:read + content:write (no publish)
let reader = ''   // content:read only
let publisher = '' // content:read/write/publish
const q = async (query: string, perspective?: unknown, token?: string) => {
  const r = await call('POST', `${api}/data/query/production`, { body: { query, perspective }, token })
  return r
}
const act = (actions: unknown[]) => call('POST', `${api}/data/actions/production`, { body: { actions } })

test('setup: schema, published documents, tokens', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-rel', email: 'owner@rel.dev', password: 'password1234', projectName: 'Rel' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  api = `/p/${pid}/v1`
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
  ] } } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  assert.equal((await act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Original' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    { actionType: 'sanity.action.document.create', publishedId: 'p3', attributes: { _type: 'post', title: 'Third' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p3' }])).status, 200)
  const tok = async (permissions: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: permissions.join('+'), permissions } })).json.secret
  writer = await tok(['content:read', 'content:write'])
  reader = await tok(['content:read'])
  publisher = await tok(['content:read', 'content:write', 'content:publish'])
})

test('perspective parsing', () => {
  assert.equal(parsePerspective(undefined), 'published')
  assert.equal(parsePerspective('drafts'), 'drafts')
  assert.equal(parsePerspective('release:rA'), 'release:rA')
  assert.equal(parsePerspective('rA,drafts'), 'release:rA,drafts')
  assert.equal(parsePerspective(['rA', 'release:rB', 'drafts', 'published']), 'release:rA,rB,drafts')
  assert.equal(parsePerspective(['drafts']), 'drafts')
  assert.throws(() => parsePerspective(['drafts', 'rA']), /must come after/)
  assert.throws(() => parsePerspective('a b'), /Invalid perspective/)
})

test('a release overlays versions on published; stacks add drafts', async () => {
  const created = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring', releaseType: 'asap' } }] } })
  assert.equal(created.status, 200)
  rel = created.json.releases[0].id
  assert.equal(created.json.releases[0].perspective, `release:${rel}`)
  // Edit p1 in the release (starts from published), add a brand new p2, take p3 offline.
  const v1 = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { title: 'Spring title' } } }] } })
  assert.equal(v1.status, 200, JSON.stringify(v1.json))
  assert.equal(v1.json.releases[0].added, 1)
  assert.equal((await call('GET', `${api}/releases/production/${rel}/documents/p1`)).json.document.title, 'Spring title')
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'p2', versionId: `versions.${rel}.p2`, document: { _type: 'post', title: 'Brand new' } }] } })).status, 200)
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.version.unpublish', publishedId: 'p3', versionId: `versions.${rel}.p3` }] } })).status, 200)
  // A draft of p1 outside the release.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Draft title' } } }])

  const query = '*[_type == "post"] | order(_id){_id, title, _originalId}'
  const pub = await q(query, 'published')
  assert.deepEqual(pub.json.result.map((d: any) => d.title), ['Original', 'Third'])
  const r = await q(query, `release:${rel}`)
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.result.map((d: any) => [d._id, d.title]), [['p1', 'Spring title'], ['p2', 'Brand new']])
  assert.equal(r.json.result[0]._originalId, `versions.${rel}.p1`)
  // GET with a comma stack: the release wins over the draft of p1.
  const stack = await call('GET', `${api}/data/query/production?query=${encodeURIComponent('*[_id == "p1"][0].title')}&perspective=${rel},drafts`)
  assert.equal(stack.json.result, 'Spring title')
  // A second release under the first.
  const other = (await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Other' } }] } })).json.releases[0].id
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p3', versionId: `versions.${other}.p3`, patch: { set: { title: 'Other third' } } }] } })
  assert.equal((await q('*[_id == "p3"][0].title', [other, rel])).json.result, 'Other third')
  assert.equal((await q('*[_id == "p3"][0].title', [rel, other])).json.result, null) // the top release unpublishes it
  assert.equal((await q('count(*[_type == "post"])', [rel, 'drafts'])).json.result, 2)
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.delete', releaseId: other }] } }).then((x) => assert.equal(x.status, 409)) // has documents, not archived
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.archive', releaseId: other }] } })
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.delete', releaseId: other }] } })).status, 200)
})

test('release perspectives: errors and denials', async () => {
  const missing = await q('*[0]', 'release:nope')
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'release_not_found')
  assert.equal((await q('*[0]', 'not a perspective')).status, 400)
  const anon = await call('GET', `${api}/data/query/production?query=*&perspective=release:${rel}`, { noAuth: true })
  assert.equal(anon.status, 401)
  // A token with content:read may preview; anonymous callers may not list releases.
  assert.equal((await q('count(*)', `release:${rel}`, reader)).status, 200)
  assert.equal((await call('GET', `${api}/releases/production`, { noAuth: true })).status, 401)
  assert.equal((await call('GET', `${api}/releases/production`, { token: reader })).json.releases.length, 1)
})

test('denial paths: read-only and draft-only tokens', async () => {
  assert.equal((await call('POST', `${api}/data/actions/production`, { token: reader, body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'x' } }] } })).status, 403)
  assert.equal((await call('POST', `${api}/data/actions/production`, { token: reader, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { title: 'x' } } }] } })).status, 403)
  // Writers stage versions but cannot publish, schedule, archive or revert.
  const staged = await call('POST', `${api}/data/actions/production`, { token: writer, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { title: 'Spring title' } } }] } })
  assert.equal(staged.status, 200, JSON.stringify(staged.json))
  for (const name of ['publish', 'schedule', 'archive']) {
    const r = await call('POST', `${api}/data/actions/production`, { token: writer, body: { actions: [{ actionType: `sanity.action.release.${name}`, releaseId: rel, publishAt: new Date(Date.now() + 3600e3).toISOString() }] } })
    assert.equal(r.status, 403, name)
  }
  assert.equal((await call('POST', `${api}/schedules/production`, { token: writer, body: { documentId: 'p1', at: new Date(Date.now() + 3600e3).toISOString() } })).status, 403)
  // A type-scoped token cannot stage documents of other types.
  const scoped = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'authors', permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['author'] } } })).json.secret
  const denied = await call('POST', `${api}/data/actions/production`, { token: scoped, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { title: 'nope' } } }] } })
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'type_not_allowed')
})

test('publishing is atomic: one invalid version rolls everything back', async () => {
  const bad = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'p4', versionId: `versions.${rel}.p4`, document: { _type: 'post', author: { _type: 'reference', _ref: 'missing-author' } } }] } })
  assert.equal(bad.status, 200)
  assert.equal(bad.json.releases[0].documents[0].validation.valid, false) // drafts may be invalid; publishing may not
  const dry = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: rel }], dryRun: true } })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.releases[0].valid, false)
  assert.ok(dry.json.releases[0].documents.find((d: any) => d.id === 'p4' && !d.valid))
  const r = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: rel }] } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'validation_failed')
  // Nothing was written: p1 keeps its published title, p2 does not exist, p3 is still online.
  assert.deepEqual((await q('*[_type == "post"] | order(_id).title', 'published')).json.result, ['Original', 'Third'])
  const detail = (await call('GET', `${api}/releases/production/${rel}`)).json
  assert.equal(detail.state, 'active')
  assert.equal(detail.error.code, 'validation_failed')
  // Scheduling validates as well.
  const sched = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: rel, publishAt: new Date(Date.now() + 3600e3).toISOString() }] } })
  assert.equal(sched.status, 422)
  assert.equal(sched.json.error.code, 'release_invalid')
  // A new author in the same release makes the reference valid (validated with the other versions applied).
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'missing-author', versionId: `versions.${rel}.missing-author`, document: { _type: 'author', name: 'Ada' } }] } })
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p4', versionId: `versions.${rel}.p4`, patch: { set: { title: 'Fourth' } } }] } })
  const ok = await call('GET', `${api}/releases/production/${rel}/validation`)
  assert.equal(ok.json.valid, true, JSON.stringify(ok.json))
})

test('publish: all versions at once, history, webhooks, query cache and the diff', async () => {
  const hook = await call('POST', `/v1/projects/${pid}/hooks`, { body: { name: 'rel', url: 'https://hooks.example.test/x', dataset: 'production', events: ['published', 'release.published'] } })
  assert.equal(hook.status, 201, JSON.stringify(hook.json))
  const query = '*[_type == "post"] | order(_id).title'
  assert.deepEqual((await q(query, 'published')).json.result, ['Original', 'Third']) // cached now
  const diff = (await call('GET', `${api}/releases/production/${rel}/documents/p1`)).json
  assert.deepEqual(diff.diff.map((c: any) => [c.path, c.op, c.after]), [['title', 'changed', 'Spring title']])
  const pubBefore = app.store.load(app.admin.dataset(pid, 'production')!).get('p1')!._rev as string
  const r = await call('POST', `${api}/data/actions/production`, { token: publisher, body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: rel }] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.releases[0].release.state, 'published')
  assert.deepEqual((await q(query, 'published')).json.result, ['Spring title', 'Brand new', 'Fourth'])
  assert.equal((await q('*[_id == "drafts.p3"][0].title', 'raw')).json.result, 'Third') // unpublished into a draft
  assert.equal((await q('*[_id == "drafts.p1"][0].title', 'raw')).json.result, 'Draft title') // drafts are left alone
  const ds = app.admin.dataset(pid, 'production')!
  const hist = app.store.history(ds, 'p1', 5)
  assert.equal(hist[0].kind, 'publish')
  assert.equal(hist[0].transactionId, r.json.releases[0].transactionId)
  const deliveries = app.admin.db.prepare('SELECT operation, document_id, body FROM webhook_deliveries ORDER BY created_at').all() as any[]
  assert.ok(deliveries.some((d) => d.operation === 'published' && d.document_id === 'p2'))
  const relHook = deliveries.find((d) => d.operation === 'release.published')
  assert.ok(relHook)
  assert.equal(JSON.parse(relHook.body).release.id, rel)
  assert.equal(JSON.parse(relHook.body).documents.length, 5)
  // Retention contract (WS-R): the revision before the release and the one it wrote are pinned.
  const svc = releases(app)
  assert.equal(svc.store.isRevisionPinned(ds.id, 'p1', pubBefore), true)
  assert.equal(svc.store.isRevisionPinned(ds.id, 'p1', r.json.releases[0].transactionId), true)
  assert.equal(svc.store.isRevisionPinned(ds.id, 'p1', 'some-other-rev'), false)
  // Published releases are read-only.
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rel}.p1`, patch: { set: { title: 'late' } } }] } })).json.error.code, 'release_state')
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: rel }] } })).status, 409)
})

test('revert: a new release restores the previous revisions', async () => {
  const r = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'separe.action.release.revert', releaseId: rel, publish: true }] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.releases[0].release.reverts, rel)
  assert.equal(r.json.releases[0].release.state, 'published')
  assert.deepEqual((await q('*[_type == "post"] | order(_id).title', 'published')).json.result, ['Original', 'Third'])
  assert.equal((await q('count(*[_type == "author"])', 'published')).json.result, 0)
  assert.equal((await call('POST', `${api}/data/actions/production`, { token: writer, body: { actions: [{ actionType: 'separe.action.release.revert', releaseId: r.json.releases[0].release.id }] } })).status, 403)
})

test('what a release did: new and changed documents, the diff against what was live before, the people, both ends of a revert', async () => {
  const d = (await call('GET', `${api}/releases/production/${rel}`)).json
  const status = Object.fromEntries(d.documents.map((x: any) => [x.id, x.status]))
  assert.deepEqual(status, { p1: 'changed', p2: 'new', p3: 'unpublish', p4: 'new', 'missing-author': 'new' })
  assert.equal(d.revertOf, null)
  assert.equal(d.revertedBy.state, 'published')
  assert.ok(d.people.createdBy.name && d.people.publishedBy.name)
  assert.equal(d.people.scheduledBy, null)
  const back = (await call('GET', `${api}/releases/production/${d.revertedBy.id}`)).json
  assert.equal(back.revertOf.id, rel)
  // The published document is the reverted one by now; the version still says what the release changed.
  const v1 = (await call('GET', `${api}/releases/production/${rel}/documents/p1`)).json
  assert.equal(v1.base.title, 'Original')
  assert.deepEqual(v1.diff.map((c: any) => [c.path, c.before, c.after]), [['title', 'Original', 'Spring title']])
  const v2 = (await call('GET', `${api}/releases/production/${rel}/documents/p2`)).json
  assert.equal(v2.base, null)
})

test('?overview=true: what each release does and whether it would publish, within the caller\'s types', async () => {
  const A = `${api}/data/actions/production`
  const id = (await call('POST', A, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Overview' } }] } })).json.releases[0].id
  await call('POST', A, { body: { actions: [
    { actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: 'Overview title' } } },
    { actionType: 'sanity.action.document.version.create', publishedId: 'ov-new', versionId: `versions.${id}.ov-new`, document: { _type: 'post' } }, // no title: would not publish
  ] } })
  const row = async (token?: string, query = '?overview=true&state=active') => (await call('GET', `${api}/releases/production${query}`, { token })).json.releases.find((r: any) => r.id === id)
  const mine = await row()
  assert.deepEqual([mine.contents.new, mine.contents.changed, mine.contents.unpublish], [1, 1, 0])
  assert.deepEqual([...mine.contents.titles].sort(), ['Overview title', 'Untitled'])
  assert.deepEqual([mine.check.valid, mine.check.invalid, mine.check.reviews], [false, 1, 0])
  assert.equal((await row(undefined, '?state=active')).contents, undefined) // only when asked for
  const gone = (await call('GET', `${api}/releases/production?overview=true&state=published`)).json.releases.find((r: any) => r.id === rel)
  assert.equal(gone.check, null) // nothing left to check
  assert.equal(gone.contents.new, 3)
  // A token that reads only authors: no count, no title of a post.
  const scoped = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'read authors', permissions: ['content:read'], types: { read: ['author'], write: [] } } })).json.secret
  const theirs = await row(scoped)
  assert.deepEqual(theirs.contents, { new: 0, changed: 0, unpublish: 0, titles: [] })
  assert.ok(!JSON.stringify(theirs.check).includes('Overview title'))
  assert.equal((await call('GET', `${api}/releases/production?overview=true`, { noAuth: true })).status, 401)
  await call('POST', A, { body: { actions: [{ actionType: 'sanity.action.release.archive', releaseId: id }] } })
  await call('POST', A, { body: { actions: [{ actionType: 'sanity.action.release.delete', releaseId: id }] } })
})

const sql = (s: string, ...p: any[]) => app.admin.db.prepare(s).run(...p)

test('scheduler: catch-up publishes a missed schedule once; the lease keeps a second process out', async () => {
  const id = (await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Night', releaseType: 'scheduled' } }] } })).json.releases[0].id
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: 'Night title' } } }] } })
  const s = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: new Date(Date.now() + 3600e3).toISOString(), timezone: 'Europe/Bratislava' }] } })
  assert.equal(s.status, 200, JSON.stringify(s.json))
  assert.equal(s.json.releases[0].state, 'scheduled')
  // Locked while scheduled.
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: 'x' } } }] } })).json.error.code, 'release_locked')
  assert.equal((await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: '2001-01-01T00:00:00Z' }] } })).status, 409)
  // The server was down when the release was due: the time is now in the past.
  sql("UPDATE releases SET publish_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", id)
  const a = new ReleaseScheduler(app, { holder: 'proc-a', intervalMs: 60_000, leaseMs: 60_000 })
  const b = new ReleaseScheduler(app, { holder: 'proc-b', intervalMs: 60_000, leaseMs: 60_000 })
  const first = a.tick()
  assert.ok(first)
  assert.deepEqual(first.releases, [{ id, ok: true }])
  assert.equal(b.tick(), null) // proc-a holds the lease
  assert.equal(releases(app).store.lease(LEASE)?.holder, 'proc-a')
  assert.equal((await q('*[_id == "p1"][0].title', 'published')).json.result, 'Night title')
  const rel2 = (await call('GET', `${api}/releases/production/${id}`)).json
  assert.equal(rel2.state, 'published')
  assert.equal(rel2.publishedBy, 'system:scheduler')
  // Idempotent: nothing is due any more; after the lease expires another process takes over.
  assert.deepEqual(a.tick()?.releases, [])
  assert.ok(b.tick(new Date(Date.now() + 120_000)))
  assert.equal(releases(app).store.lease(LEASE)?.holder, 'proc-b')
  const revs = app.store.history(app.admin.dataset(pid, 'production')!, 'p1', 20).filter((x) => x.transactionId === rel2.transactionId)
  assert.equal(revs.length, 1)
})

test('scheduler: a failing scheduled release goes back to active with the error', async () => {
  const id = (await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Broken' } }] } })).json.releases[0].id
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'p5', versionId: `versions.${id}.p5`, document: { _type: 'post', title: 'Five' } }] } })
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: new Date(Date.now() + 3600e3).toISOString() }] } })
  // The schema changes after scheduling: the version is no longer valid.
  sql("UPDATE releases SET publish_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", id)
  sql("UPDATE release_documents SET doc = '{\"title\":\"\"}' WHERE release_id = ?", id)
  const r = new ReleaseScheduler(app, { holder: 'proc-b', intervalMs: 60_000 }).tick(new Date(Date.now() + 200_000))
  assert.deepEqual(r?.releases, [{ id, ok: false, error: 'validation_failed' }])
  const after = (await call('GET', `${api}/releases/production/${id}`)).json
  assert.equal(after.state, 'active')
  assert.equal(after.error.code, 'validation_failed')
  assert.equal((await q('*[_id == "p5"][0]', 'published')).json.result, null)
})

test('single-document schedules: publish at a time, cancel, list', async () => {
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p3', patch: { set: { title: 'Third again' } } }])
  const at = new Date(Date.now() + 3600e3).toISOString()
  const s = await call('POST', `${api}/schedules/production`, { body: { documentId: 'p3', action: 'publish', at } })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  const cancelMe = (await call('POST', `${api}/schedules/production`, { body: { documentId: 'p3', action: 'publish', at } })).json.id
  assert.equal((await call('DELETE', `${api}/schedules/production/${cancelMe}`)).json.state, 'cancelled')
  const membership = (await call('GET', `${api}/releases/production/membership`)).json
  assert.equal(membership.schedules.p3.length, 1)
  sql("UPDATE document_schedules SET run_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", s.json.id)
  const r = new ReleaseScheduler(app, { holder: 'proc-b' }).tick(new Date(Date.now() + 300_000))
  assert.deepEqual(r?.schedules, [{ id: s.json.id, ok: true }])
  assert.equal((await q('*[_id == "p3"][0].title', 'published')).json.result, 'Third again')
  const list = (await call('GET', `${api}/schedules/production?documentId=p3`)).json.schedules
  assert.deepEqual(list.map((x: any) => x.state).sort(), ['cancelled', 'done'])
  assert.equal((await call('POST', `${api}/schedules/production`, { body: { documentId: 'p3', at: '2001-01-01T00:00:00Z' } })).json.error.code, 'publish_at_in_past')
})

test('MCP: agents manage releases; publishing needs confirm or a dry run', async () => {
  const c = await tool(publisher, 'create_release', { title: 'Agent release' })
  assert.ok(c.ok, JSON.stringify(c.data))
  const id = c.data.id
  const add = await tool(writer, 'add_to_release', { id, documents: [{ documentId: 'p1', set: { title: 'Agent title' } }] })
  assert.ok(add.ok, JSON.stringify(add.data))
  const preview = await tool(reader, 'query', { query: '*[_id == "p1"][0].title', perspective: `release:${id}` })
  assert.equal(preview.data.result, 'Agent title')
  // The release lifecycle goes through run_document_actions (the Actions API payload); it is destructive, so dry run first.
  const publish = [{ actionType: 'sanity.action.release.publish', releaseId: id }]
  const denied = await tool(writer, 'run_document_actions', { actions: publish, dryRun: true })
  assert.equal(denied.ok, false)
  const dry = await tool(publisher, 'run_document_actions', { actions: publish, dryRun: true })
  assert.ok(dry.ok && dry.data.releases[0].valid, JSON.stringify(dry.data))
  const done = await tool(publisher, 'run_document_actions', { actions: publish })
  assert.ok(done.ok, JSON.stringify(done.data))
  assert.equal((await q('*[_id == "p1"][0].title', 'published')).json.result, 'Agent title')
  const listed = await tool(reader, 'list_releases', { state: ['published'] })
  assert.ok(listed.data.some((r: any) => r.id === id))
  const tools = (await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })).json.result.tools
  const byName = new Map(tools.map((t: any) => [t.name, t]))
  assert.ok(byName.has('list_releases') && !byName.has('run_document_actions')) // tools a token cannot use are hidden
  assert.equal((byName.get('get_release') as any).annotations.readOnlyHint, true)
})

test('TES-291: bulk add to a release: one call, one transaction, all or nothing; dry run; denials; MCP', async () => {
  const A = `${api}/data/actions/production`
  const created = await call('POST', A, { token: writer, body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Bulk' } }] } })
  assert.equal(created.status, 200)
  const id = created.json.releases[0].id
  /** Version actions for one release: new documents (type + document) or patches of existing ones. */
  const versions = (items: { documentId: string; type?: string; document?: object; patch?: object; ifRevisionId?: string }[]) => items.map((x) => x.patch
    ? { actionType: 'sanity.action.document.edit', publishedId: x.documentId, versionId: `versions.${id}.${x.documentId}`, patch: x.patch, ...(x.ifRevisionId ? { ifRevisionId: x.ifRevisionId } : {}) }
    : { actionType: 'sanity.action.document.version.create', publishedId: x.documentId, versionId: `versions.${id}.${x.documentId}`, ...(x.type ? { document: { _type: x.type, ...x.document } } : {}) })
  const many = Array.from({ length: 30 }, (_, i) => ({ documentId: `bulk-${i}`, type: 'post', document: { title: `Bulk ${i}` } }))
  // Dry run: checked, nothing written.
  const dry = await call('POST', A, { token: writer, body: { actions: versions(many), dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.releases[0].added, 30)
  assert.equal((await call('GET', `${api}/releases/production/${id}`, { token: reader })).json.documents.length, 0)
  // One invalid item (unknown type) fails the call, names the item, and writes nothing.
  const bad = await call('POST', A, { token: writer, body: { actions: versions([...many, { documentId: 'x-1', type: 'nope' }]) } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'unknown_type')
  assert.equal(bad.json.error.details.index, 30)
  assert.match(bad.json.error.message, /^actions\[30\] \(x-1\)/)
  assert.equal((await call('GET', `${api}/releases/production/${id}`, { token: reader })).json.documents.length, 0)
  // Two version actions for one document fold into one version write (Sanity: version.create, then edit it).
  const twice = await call('POST', A, { token: writer, body: { actions: versions([{ documentId: 'p1' }, { documentId: 'p1', patch: { set: { title: 'x' } } }]), dryRun: true } })
  assert.equal(twice.status, 200, JSON.stringify(twice.json))
  assert.equal(twice.json.releases[0].documents.length, 1)
  // The real call: 30 new documents plus a patch of an existing one.
  const ok = await call('POST', A, { token: writer, body: { actions: versions([...many, { documentId: 'p1', patch: { set: { title: 'Bulk p1' } } }]) } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const res = ok.json.releases[0]
  assert.equal(res.added, 31)
  assert.equal(res.release.documentCount, 31)
  assert.ok(res.documents.every((d: any) => d.rev && d.validation.valid))
  assert.equal((await q('*[_id == "bulk-7"][0].title', `release:${id}`, reader)).json.result, 'Bulk 7')
  assert.equal((await q('*[_id == "p1"][0].title', `release:${id}`, reader)).json.result, 'Bulk p1')
  // Again: versions are updated in place (ifRevisionId guards the edit).
  const again = await call('POST', A, { token: writer, body: { actions: versions([{ documentId: 'bulk-1', patch: { set: { title: 'Bulk one' } }, ifRevisionId: res.documents[1].rev }]) } })
  assert.equal(again.json.releases[0].updated, 1)
  const stale = await call('POST', A, { token: writer, body: { actions: versions([{ documentId: 'bulk-1', patch: { set: { title: 'stale' } }, ifRevisionId: res.documents[1].rev }]) } })
  assert.equal(stale.status, 409)
  // Denials: anonymous, read-only token, type-scoped token (nothing written), too many items, a published release.
  assert.equal((await call('POST', A, { noAuth: true, body: { actions: versions(many) } })).status, 401)
  assert.equal((await call('POST', A, { token: reader, body: { actions: versions(many) } })).status, 403)
  const scoped = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'bulk-authors', permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['author'] } } })).json.secret
  const typed = await call('POST', A, { token: scoped, body: { actions: versions([{ documentId: 'a-new', type: 'author', document: { name: 'A' } }, { documentId: 'bulk-2', patch: { set: { title: 'no' } } }]) } })
  assert.equal(typed.status, 403)
  assert.equal(typed.json.error.code, 'type_not_allowed')
  assert.equal((await call('GET', `${api}/releases/production/${id}/documents/a-new`, { token: reader })).status, 404, 'the allowed item was not written either')
  const huge = await call('POST', A, { token: writer, body: { actions: versions(Array.from({ length: 501 }, (_, i) => ({ documentId: `h${i}`, type: 'post' }))) } })
  assert.equal(huge.json.error.code, 'too_many_documents')
  assert.equal((await call('POST', A, { token: writer, body: { actions: [] } })).status, 400)
  // MCP: the same through add_to_release (set/unset like edit_document); hidden from read-only tokens.
  const viaMcp = await tool(writer, 'add_to_release', { id, documents: [{ documentId: 'bulk-3', set: { title: 'From MCP' } }, { documentId: 'mcp-new', type: 'post', document: { title: 'New' } }] })
  assert.ok(viaMcp.ok, JSON.stringify(viaMcp.data))
  assert.deepEqual([viaMcp.data.added, viaMcp.data.updated], [1, 1])
  assert.equal((await q('*[_id == "bulk-3"][0].title', `release:${id}`, reader)).json.result, 'From MCP')
  const mcpDenied = await tool(reader, 'add_to_release', { id, documents: [{ documentId: 'p3' }] })
  assert.equal(mcpDenied.ok, false)
  const tools = (await call('POST', '/mcp?toolsets=all', { token: writer, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })).json.result.tools
  const t = tools.find((x: any) => x.name === 'add_to_release')
  assert.ok(t && t.annotations.readOnlyHint === false && t.annotations.destructiveHint === false)
})

test('TES-827: Add documents on the release page: version.create by id for several documents, one request; denials', async () => {
  const A = `${api}/data/actions/production`
  const id = (await call('POST', A, { token: writer, body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'From the page' } }] } })).json.releases[0].id
  // A draft-only document and a published one with a draft over it; the Studio sends ids only.
  assert.equal((await act([{ actionType: 'sanity.action.document.create', publishedId: 'page-draft', attributes: { _type: 'post', title: 'Only a draft' } },
    { actionType: 'sanity.action.document.edit', publishedId: 'p3', draftId: 'drafts.p3', patch: { set: { title: 'Third, edited' } } }])).status, 200)
  const add = (ids: string[], token = writer) => call('POST', A, { token, body: { actions: ids.map((d) => ({ actionType: 'sanity.action.document.version.create', publishedId: d, versionId: `versions.${id}.${d}` })) } })
  const ok = await add(['page-draft', 'p3', 'p1'])
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.deepEqual([ok.json.releases[0].added, ok.json.releases[0].release.documentCount], [3, 3])
  // Each version starts from the draft (the published document when there is none); the draft is not changed.
  assert.equal((await q('*[_id == "page-draft"][0].title', `release:${id}`, reader)).json.result, 'Only a draft')
  assert.equal((await q('*[_id == "p3"][0].title', `release:${id}`, reader)).json.result, 'Third, edited')
  assert.equal((await q('*[_id == "drafts.p3"][0].title', 'raw', reader)).json.result, 'Third, edited')
  // Denials: read-only token; a type-scoped token (authors only) with a post among its documents writes nothing.
  assert.equal((await add(['p4-none'], reader)).status, 403)
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'page-author', attributes: { _type: 'author', name: 'Page author' } }])
  const scoped = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'page-authors', permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['author'] } } })).json.secret
  const denied = await add(['page-author', 'p1'], scoped)
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'type_not_allowed')
  assert.equal((await call('GET', `${api}/releases/production/${id}`, { token: reader })).json.documents.length, 3, 'the author was not added either')
})

test('SDK: client.releases and perspective stacks', async () => {
  const { createClient } = await import('../sdk/index.js')
  const client = createClient({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', token: publisher, apiVersion: '2026-11-01',
    fetch: async (url: string, init?: RequestInit) => http.request(url, init) })
  // 0.17: @sanity/client's release API; writes are release and version actions (WS-B contract).
  const { releaseId } = await client.releases.create({ metadata: { title: 'SDK release' } })
  assert.match(releaseId, /^r[A-Za-z0-9]{8}$/)
  await client.createVersion({ baseId: 'p1', publishedId: 'p1', releaseId })
  await client.action({ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${releaseId}.p1`, patch: { set: { title: 'SDK title' } } })
  assert.equal(await client.fetch('*[_id == "p1"][0].title', {}, { perspective: [releaseId, 'drafts'] }), 'SDK title')
  // Many versions in one call and one transaction.
  const many = [
    { actionType: 'sanity.action.document.version.create', publishedId: 'p3', versionId: `versions.${releaseId}.p3`, baseId: 'p3' },
    { actionType: 'sanity.action.document.edit', publishedId: 'p3', versionId: `versions.${releaseId}.p3`, patch: { set: { title: 'SDK third' } } },
  ] as const
  assert.equal((await client.action([...many], { dryRun: true })).dryRun, true)
  await client.action([...many])
  assert.equal(await client.fetch('*[_id == "p3"][0].title', {}, { perspective: `release:${releaseId}` }), 'SDK third')
  assert.equal((await client.releases.getDocuments({ releaseId })).length, 2)
  await client.releases.publish({ releaseId }, { dryRun: true }) // validates only
  await client.releases.schedule({ releaseId, publishAt: new Date(Date.now() + 86400e3) })
  assert.equal((await client.releases.get({ releaseId }))?.state, 'scheduled')
  await client.releases.unschedule({ releaseId })
  assert.equal((await client.releases.get({ releaseId }))?.state, 'active')
  await client.releases.publish({ releaseId })
  assert.ok((await client.releases.getAll({ state: 'published' })).some((x) => x.id === releaseId))
  assert.equal(await client.releases.get({ releaseId: 'nope' }), undefined)
  await assert.rejects(client.releases.publish({ releaseId: 'nope' }), (e: any) => e.code === 'release_not_found')
})

test('retention (WS-R): revisions a release needs survive the dry run and the real run', async () => {
  const ds = app.admin.dataset(pid, 'production')!
  const v = releases(app).store.versions(ds.id, rel).find((x) => x.documentId === 'p1')!
  assert.ok(v.previousRev && v.publishedRev)
  const pinned = releases(app).store.pinnedRevisions(ds.id).filter((p) => p.documentId === 'p1').map((p) => p.rev)
  assert.ok(pinned.includes(v.previousRev!) && pinned.includes(v.publishedRev!))
  const later = Date.now() + 400 * 864e5
  const dry = await runRevisionRetention(app, pid, { dryRun: true, days: 1, keepLast: 1, now: later })
  assert.ok(dry.datasets[0].protected.pinned >= 2, JSON.stringify(dry.datasets[0]))
  assert.ok(app.store.revision(ds, 'p1', v.previousRev!))
  await runRevisionRetention(app, pid, { days: 1, keepLast: 1, now: later })
  assert.ok(app.store.revision(ds, 'p1', v.previousRev!), 'the revision before the release is kept for revert')
  assert.ok(app.store.revision(ds, 'p1', v.publishedRev!))
})

test('live (WS-L): publishing a release, by hand or by the scheduler, emits one change event per transaction', async () => {
  const ds = app.admin.dataset(pid, 'production')!
  const records: LiveRecord[] = []
  const stop = live(app).subscribe({ datasetId: ds.id, projectId: pid, dataset: 'production', key: 'test', push: (r) => records.push(r), close: () => {} })
  try {
    const manual = (await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Live' } }] } })).json.releases[0].id
    await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${manual}.p1`, patch: { set: { title: 'Live title' } } }] } })
    const done = await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.publish', releaseId: manual }] } })
    assert.equal(done.status, 200, JSON.stringify(done.json))
    const sched = (await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Live later' } }] } })).json.releases[0].id
    await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p3', versionId: `versions.${sched}.p3`, patch: { set: { title: 'Live third' } } }] } })
    await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: sched, publishAt: new Date(Date.now() + 3600e3).toISOString() }] } })
    sql("UPDATE releases SET publish_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", sched)
    const tick = new ReleaseScheduler(app, { holder: 'proc-live' }).tick(new Date(Date.now() + 900_000))
    assert.deepEqual(tick?.releases, [{ id: sched, ok: true }])
    await new Promise((r) => setTimeout(r, 20)) // the hub fans out after the write returns
    const forTx = (tx: string) => records.filter((r) => r.transactionId === tx)
    const m = forTx(done.json.transactionId)
    assert.equal(m.length, 1)
    assert.ok(m[0].changes.some((c) => c.id === 'p1'))
    const sTx = (await call('GET', `${api}/releases/production/${sched}`)).json.transactionId
    assert.ok(forTx(sTx)[0]?.changes.some((c) => c.id === 'p3'))
    assert.equal(forTx(sTx)[0].author, 'system:scheduler')
  } finally { stop() }
})

test('archived projects (WS-G): release writes, publishes and MCP calls are refused; the scheduler waits', async () => {
  const id = (await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Before archiving' } }] } })).json.releases[0].id
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${id}.p1`, patch: { set: { title: 'After unarchive' } } }] } })
  await call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.schedule', releaseId: id, publishAt: new Date(Date.now() + 3600e3).toISOString() }] } })
  sql("UPDATE releases SET publish_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", id)
  const archived = await call('POST', `/v1/projects/${pid}/archive`, { body: {} })
  assert.equal(archived.status, 200, JSON.stringify(archived.json))
  try {
    for (const [method, path, body] of [
      ['POST', '/data/actions/production', { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'x' } }] }],
      ['POST', '/data/actions/production', { actions: [{ actionType: 'sanity.action.release.unschedule', releaseId: id }] }],
      ['POST', `/releases/production/${id}/summary/draft`, {}],
    ] as const) {
      const r = await call(method, `${api}${path}`, { body })
      assert.equal(r.status, 409, `${method} ${path}`)
      assert.equal(r.json.error.code, 'project_archived')
    }
    assert.equal((await tool(publisher, 'create_release', { title: 'x' })).data.code, 'project_archived')
    assert.equal((await tool(publisher, 'run_document_actions', { actions: [{ actionType: 'sanity.action.release.publish', releaseId: id }], dryRun: true })).data.code, 'project_archived')
    assert.equal((await call('GET', `${api}/releases/production/${id}`)).status, 200) // reads keep working
    // The scheduler skips the project: no failure, the release stays scheduled.
    const tick = new ReleaseScheduler(app, { holder: 'proc-arch' }).tick(new Date(Date.now() + 1_000_000))
    assert.deepEqual(tick?.releases, [])
    const still = (await call('GET', `${api}/releases/production/${id}`)).json
    assert.equal(still.state, 'scheduled')
    assert.equal(still.error, null)
  } finally {
    assert.equal((await call('POST', `/v1/projects/${pid}/archive`, { body: { archived: false } })).status, 200)
  }
  // After unarchiving, the next run catches up.
  const tick = new ReleaseScheduler(app, { holder: 'proc-arch' }).tick(new Date(Date.now() + 1_100_000))
  assert.deepEqual(tick?.releases, [{ id, ok: true }])
  assert.equal((await q('*[_id == "p1"][0].title', 'published')).json.result, 'After unarchive')
})

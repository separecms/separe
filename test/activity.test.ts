// 0.34 (N1, TES-365): the activity log: recorder and hooks, coalescing, bulk and MCP events, filters and paging,
// facets, live, export, permissions (activity:read, private datasets, per-document activity), retention and the
// archive, the audit aliases and the MCP tools.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { securityHarness, type Res } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'

const h = await securityHarness({}, { plugins: [definePlugin({ name: 'tagger', version: '1.0.0' } as any)] })
after(() => h.cleanup())
const { app, call, pid } = h
const A = `/p/${pid}/v1`
const act = (actions: unknown[], ds = 'production', opts: { token?: string; cookie?: string; csrf?: string } = {}) => call('POST', `${A}/data/actions/${ds}`, { body: { actions }, ...opts })
const activity = (q = '', opts: { token?: string; cookie?: string; csrf?: string } = {}) => call('GET', `/v1/projects/${pid}/activity${q}`, opts)
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const flush = () => (app.admin.db as unknown as { flush?: () => void }).flush?.()
let rpcId = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  return r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] }
}

let editor: { cookie: string; csrf: string }
let agentToken = ''

test('setup: schema, a private dataset, an editor', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] },
    { name: 'secret', type: 'document', fields: [{ name: 'note', type: 'string' }] },
  ] } } }))
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'internal', visibility: 'private' } }), 201)
  editor = await h.member('editor@act.test', 'editor')
  agentToken = await h.token(['content:read', 'content:write'], { label: 'Claude Code' })
})

test('content: create, coalesced draft edits, publish closes the edit, a new edit opens a new event', async () => {
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'c1', attributes: { _type: 'post', title: 'Readable type on small sites' } }]))
  for (const [i, body] of ['one', 'two', 'three'].entries()) ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c1', patch: { set: { body, ...(i === 2 ? { tags: ['a'] } : {}) } } }]))
  flush()
  const list = ok(await activity('?target=c1&sort=time&order=asc'))
  const actions = list.events.map((e: any) => e.action)
  assert.deepEqual(actions, ['document.created', 'document.edited'])
  const edited = list.events[1]
  assert.equal(edited.count, 3)
  assert.ok(edited.firstTs && edited.firstTs <= edited.ts)
  assert.deepEqual(edited.changes.sort(), ['body', 'tags'])
  assert.equal(edited.target.label, 'Readable type on small sites')
  assert.equal(edited.docType, 'post')
  assert.equal(edited.category, 'content')
  assert.equal(edited.via, 'studio') // a signed-in user without an API client
  assert.ok(edited.revision)
  assert.match(edited.summary, /^Edited “Readable type on small sites” \(post\)$/)
  assert.ok(!JSON.stringify(list).includes('three'), 'values are never stored')
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'c1' }]))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c1', patch: { set: { body: 'four' } } }]))
  flush()
  const after = ok(await activity('?target=c1&sort=time&order=asc')).events.map((e: any) => e.action)
  assert.deepEqual(after, ['document.created', 'document.edited', 'document.published', 'document.edited'])
  const pub = ok(await activity('?target=c1&action=document.published')).events[0]
  assert.equal(pub.summary, 'Published “Readable type on small sites” (post)')
})

// TES-884: a document created without a title (the Studio's + New) reads as "an untitled <type>", never by its id.
test('content: a document without a title is "an untitled post" in the sentence; its title once it has one', async () => {
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'c-untitled', attributes: { _type: 'post' } }]))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c-untitled', patch: { set: { title: 'Named later' } } }]))
  flush()
  const [created, edited] = ok(await activity('?target=c-untitled&sort=time&order=asc')).events
  assert.equal(created.summary, 'Created an untitled post')
  assert.equal(created.target.label, null) // the label stays the title at the time: none
  assert.ok(!created.summary.includes('c-untitled'))
  assert.equal(edited.summary, 'Edited “Named later” (post)')
})

test('content: coalescing closes after 10 minutes without a save, and keeps actors apart', async () => {
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'c2', attributes: { _type: 'post', title: 'Idle' } }]))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c2', patch: { set: { body: 'x' } } }]))
  flush()
  const open = ok(await activity('?target=c2&action=document.edited')).events[0]
  // The event's last save is 11 minutes old: the next save starts a new event.
  const old = new Date(Date.now() - 11 * 60_000).toISOString()
  app.admin.db.prepare('UPDATE audit_log SET ts = ? WHERE id = ?').run(old, open.id)
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c2', patch: { set: { body: 'y' } } }]))
  // Another actor's save is its own event.
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c2', patch: { set: { body: 'z' } } }], 'production', editor))
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'c2', patch: { set: { title: 'Idle 2' } } }], 'production', editor))
  flush()
  const edits = ok(await activity('?target=c2&action=document.edited&sort=time&order=asc')).events
  assert.equal(edits.length, 3)
  assert.equal(edits[0].count, 1)
  assert.equal(edits[1].count, 1)
  assert.equal(edits[2].count, 2)
  assert.equal(edits[2].actor.label, 'editor@act.test')
  assert.equal(edits[2].target.label, 'Idle 2', 'the label follows the latest title')
})

test('content: a bulk publish is one event with the document list; deletes and discards are their own events', async () => {
  ok(await act(['b1', 'b2', 'b3'].map((id) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: `Bulk ${id}` } }))))
  ok(await act(['b1', 'b2', 'b3'].map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id }))))
  flush()
  const bulk = ok(await activity('?action=document.published&targetType=documents')).events[0]
  assert.equal(bulk.details.total, 3)
  assert.deepEqual(bulk.details.documents.map((d: any) => d.id).sort(), ['b1', 'b2', 'b3'])
  assert.ok(bulk.details.documents.every((d: any) => d.action === 'published' && d.revision && d.label.startsWith('Bulk')))
  assert.equal(bulk.summary, 'Published 3 documents')
  assert.equal(bulk.docType, 'post')
  const created = ok(await activity('?action=document.created&targetType=documents')).events[0]
  assert.equal(created.details.total, 3)
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'b1', patch: { set: { body: 'd' } } }]))
  ok(await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.b1' }]))
  ok(await act([{ actionType: 'sanity.action.document.delete', publishedId: 'b2' }]))
  flush()
  const b1 = ok(await activity('?target=b1&sort=time&order=asc')).events.map((e: any) => e.action)
  assert.deepEqual(b1, ['document.edited', 'document.discarded'])
  const del = ok(await activity('?target=b2&action=document.deleted')).events[0]
  assert.equal(del.target.label, 'Bulk b2', 'the label stays readable after a delete')
  // The per-document view also finds the bulk events that list the document.
  const per = ok(await call('GET', `/v1/projects/${pid}/activity/documents/b2?dataset=production`, editor)).events.map((e: any) => e.action)
  assert.deepEqual(new Set(per), new Set(['document.created', 'document.published', 'document.deleted']))
})

test('media: upload, metadata edit and delete are media events with the filename', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const up = ok(await call('POST', `${A}/assets/images/production?filename=hero.png`, { raw: png, headers: { 'content-type': 'image/png' } }), 201)
  const id = up.document._id
  ok(await call('POST', `${A}/data/mutate/production`, { body: { mutations: [{ patch: { id, set: { altText: 'A hero' } } }] } }))
  flush()
  const media = ok(await activity('?category=media&sort=time&order=asc')).events
  assert.deepEqual(media.map((e: any) => e.action).slice(0, 2), ['asset.uploaded', 'asset.updated'])
  assert.equal(media[0].target.label, 'hero.png')
  assert.equal(media[0].target.type, 'asset')
})

test('MCP: one event per write call with tool, agent and client; failed and denied attempts; reads are not events', async () => {
  const before = ok(await activity('?via=mcp')).total
  await mcp(agentToken, 'query', { query: '*[_type == "post"][0]' })
  flush()
  assert.equal(ok(await activity('?via=mcp')).total, before, 'reads are not events')
  const created = await mcp(agentToken, 'create_document', { type: 'post', id: 'm1', attributes: { title: 'By agent' } })
  assert.equal(created.isError, false, JSON.stringify(created))
  await mcp(agentToken, 'create_document', { type: 'post', id: 'm2', attributes: { title: 'Second' } })
  flush()
  const ev = ok(await activity('?via=mcp&target=m1')).events[0]
  assert.equal(ev.action, 'document.created')
  assert.equal(ev.actor.kind, 'agent')
  assert.equal(ev.actor.label, 'Claude Code')
  assert.equal(ev.details.tool, 'create_document')
  assert.equal(ev.details.credential.label, 'Claude Code')
  assert.doesNotMatch(ev.summary, / with create_document$/) // 0.121 (H): the tool has its own place (details.tool)
  // Agent draft edits coalesce like human ones.
  await mcp(agentToken, 'edit_document', { id: 'm1', set: { body: 'a' } })
  await mcp(agentToken, 'edit_document', { id: 'm1', set: { body: 'b' } })
  flush()
  const edits = ok(await activity('?via=mcp&target=m1&action=document.edited')).events
  assert.equal(edits.length, 1)
  assert.equal(edits[0].count, 2)
  // Denied: the token cannot publish.
  const denied = await mcp(agentToken, 'publish', { ids: ['m1', 'm2'] })
  assert.equal(denied.isError, true)
  // Failed: no such document.
  const failed = await mcp(agentToken, 'edit_document', { id: 'nope', set: { body: 'x' } })
  assert.equal(failed.isError, true)
  flush()
  const d = ok(await activity('?via=mcp&outcome=denied')).events[0]
  assert.equal(d.action, 'mcp.tool')
  assert.equal(d.details.tool, 'publish')
  assert.equal(d.details.error, 'forbidden')
  assert.equal(d.category, 'content')
  const f = ok(await activity('?via=mcp&outcome=failed')).events[0]
  assert.equal(f.details.tool, 'edit_document')
  assert.equal(f.details.error, 'not_found')
  assert.deepEqual(f.details.args, { id: 'nope', set: { keys: ['body'] } }, 'content tool arguments keep ids and shapes, never values')
  // A call over several documents is one event: a publisher publishes both.
  const pubToken = await h.token(['content:read', 'content:write', 'content:publish'], { label: 'Publisher agent' })
  await mcp(pubToken, 'publish', { ids: ['m1', 'm2'] })
  flush()
  const bulk = ok(await activity('?via=mcp&action=document.published')).events[0]
  assert.equal(bulk.details.total, 2)
  assert.equal(bulk.details.tool, 'publish')
  assert.equal(bulk.summary, 'Published 2 documents')
})

test('denied HTTP write attempts are recorded; private dataset events need a reader of the dataset', async () => {
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'i1', attributes: { _type: 'post', title: 'Internal' } }], 'internal'))
  const viewer = await h.member('viewer@act.test', 'viewer')
  const r = await act([{ actionType: 'sanity.action.document.create', attributes: { _type: 'post', title: 'Nope' } }], 'production', viewer)
  assert.equal(r.status, 403)
  await new Promise((ok) => setTimeout(ok, 20))
  flush()
  const den = ok(await activity('?action=request.denied')).events[0]
  assert.equal(den.outcome, 'denied')
  assert.equal(den.actor.label, 'viewer@act.test')
  assert.equal(den.details.error, 'forbidden')
  // A role with activity:read limited to production does not see the private dataset's events.
  const role = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Auditor', permissions: ['content:read', 'activity:read'], datasets: ['production'] } }), 201)
  const auditor = await h.member('auditor@act.test', role.role.id)
  const seen = ok(await activity('?pageSize=500', auditor))
  assert.ok(seen.total > 0)
  assert.ok(seen.events.every((e: any) => e.dataset === 'production'), 'only its datasets')
  assert.ok(ok(await activity('?dataset=internal', { token: await h.token(['activity:read', 'content:read']) })).events.some((e: any) => e.dataset === 'internal'))
  // TES-816: activity:read alone does not read the private dataset, so not its events either.
  assert.ok(!ok(await activity('?dataset=internal', { token: await h.token(['activity:read']) })).events.some((e: any) => e.dataset === 'internal'))
})

test('activity:read: admins by default, roles can grant it, editors and developers are denied', async () => {
  assert.equal((await activity('', editor)).status, 403)
  const dev = await h.member('dev@act.test', 'developer')
  assert.equal((await activity('', dev)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity`, dev)).status, 403)
  assert.equal((await call('GET', '/v1/instance/activity', editor)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/export`, editor)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/facets`, editor)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/archives`, editor)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/live`, editor)).status, 403)
  ok(await activity(''))
  // Editors see the activity of a document they can read, not of one they cannot.
  ok(await call('GET', `/v1/projects/${pid}/activity/documents/c1?dataset=production`, editor))
  const scoped = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Posts only', permissions: ['content:read'], types: { read: ['post'] } } }), 201)
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'secret', note: 'x' } }]))
  const postsOnly = await h.member('posts@act.test', scoped.role.id)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/documents/s1?dataset=production`, postsOnly)).status, 404)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/documents/s1?dataset=internal`, editor)).status, 404)
})

test('hooks: schema saves, automation and plugin writes, agent review decisions, settings and access', async () => {
  flush()
  assert.equal(ok(await activity('?action=schema.saved')).events[0].category, 'schema')
  const owner = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid)
  const project = app.project(pid)
  const ds = app.dataset(project, 'production')
  // An automation's write: via "automation", with the automation's name.
  ok(await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: false, forms: false, automations: true, firewall: false, translation: false, analytics: false, profiles: false, calendar: false } } }))
  ok(await call('PUT', `/v1/projects/${pid}/automations/tagger`, { body: { definition: { id: 'tagger', title: 'Tagger', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set', with: { x: 1 } }] } } }))
  app.content.actions({ project, ds, access: { ...owner, agent: { kind: 'token', via: 'automation', automation: 'tagger', runId: 'run_1', depth: 1 } } },
    [{ actionType: 'create', type: 'post', id: 'au1', attributes: { title: 'By automation' } }] as never)
  // A plugin's write: via "plugin", with the plugin's name.
  const pctx = app.plugins.context(app.plugins.plugins.get('tagger')!, project, ds, owner) as any
  pctx.content.actions([{ actionType: 'create', type: 'post', id: 'pl1', attributes: { title: 'By plugin' } }])
  // A human discards an agent's draft: a review decision.
  await mcp(agentToken, 'create_document', { type: 'post', id: 'r1', attributes: { title: 'Proposal' } })
  ok(await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.r1' }]))
  flush()
  const au = ok(await activity('?target=au1')).events[0]
  assert.equal(au.via, 'automation')
  assert.deepEqual([au.details.automation.id, au.details.automation.name, au.details.automation.run], ['tagger', 'Tagger', 'run_1'])
  const pl = ok(await activity('?target=pl1')).events[0]
  assert.equal(pl.via, 'plugin')
  assert.equal(pl.details.plugin, 'tagger')
  const review = ok(await activity('?action=agent.review_rejected&target=r1')).events[0]
  assert.equal(review.category, 'agents')
  assert.equal(review.actor.label, 'owner@sec.test')
  assert.equal(review.details.proposedBy, 'Claude Code')
  assert.equal(ok(await activity('?action=agent.review_rejected&via=automation')).total, 0)
  assert.match(review.summary, /^Rejected the draft of “Proposal” \(post\) by Claude Code$/, 'TES-472: the title, not the id')
  assert.equal(review.target.label, 'Proposal')
  // Settings and access changes keep their audit actions, now with category, via and a summary.
  const tok = ok(await activity('?action=token.created')).events[0]
  assert.equal(tok.category, 'access')
  assert.match(tok.summary, /^Created the API token “/)
  const ds2 = ok(await activity('?action=dataset.created')).events[0]
  assert.equal(ds2.category, 'settings')
})

test('TES-472: schedule and release events name documents by title, carry their type, and hide from readers of other types', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] },
    { name: 'secret', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'note', type: 'string' }] },
  ] } } }))
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'sp1', attributes: { _type: 'post', title: 'Spring launch' } }]))
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'sx1', attributes: { _type: 'secret', title: 'Merger plans' } }]))
  const at = new Date(Date.now() + 3600e3).toISOString()
  ok(await call('POST', `${A}/schedules/production`, { body: { documentId: 'sp1', action: 'publish', at } }), 201)
  ok(await call('POST', `${A}/schedules/production`, { body: { documentId: 'sx1', action: 'publish', at } }), 201)
  flush()
  const post = ok(await activity('?action=schedule.created&target=sp1')).events[0]
  assert.match(post.summary, /^Scheduled the publishing of “Spring launch” for /)
  assert.equal(post.docType, 'post')
  // A reader of posts only sees the post's event, never the secret's title.
  const role = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Posts activity', permissions: ['content:read', 'activity:read'], types: { read: ['post'] } } }), 201)
  const reader = await h.member('posts-activity@act.test', role.role.id)
  const seen = ok(await activity('?action=schedule.created', reader))
  assert.ok(seen.events.some((e: any) => e.target.id === 'sp1'))
  assert.ok(!JSON.stringify(seen).includes('Merger plans'), 'no title of a type the reader cannot read')
  assert.ok(!seen.events.some((e: any) => e.target.id === 'sx1'))
})

test('live: a revoked token ends the stream (goaway); too many streams are refused', async () => {
  const t = ok(await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'watcher', permissions: ['activity:read'] } }), 201)
  const res = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/live`, { headers: { authorization: `Bearer ${t.secret}` } }) as Response
  assert.equal(res.status, 200)
  const reading = readSse(res, (ev) => ev.some((e) => e.event === 'goaway'))
  ok(await call('DELETE', `/v1/projects/${pid}/tokens/${t.token.id}`))
  app.activity.hub.heartbeat()
  const events = await reading
  assert.equal(events.find((e) => e.event === 'goaway')?.data.reason, 'unauthorized')
  const t2 = await h.token(['activity:read'])
  const open = await Promise.all([0, 1, 2, 3, 4].map(() => h.http.request(`http://cms.test/v1/projects/${pid}/activity/live`, { headers: { authorization: `Bearer ${t2}` } }) as Promise<Response>))
  const sixth = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/live`, { headers: { authorization: `Bearer ${t2}` } }) as Response
  assert.equal(sixth.status, 429)
  for (const r of open) await r.body!.cancel()
})

test('filters, paging, sort, after (tailing), compare, facets and the event detail', async () => {
  flush()
  const all = ok(await activity('?pageSize=5'))
  assert.equal(all.events.length, 5)
  assert.equal(all.page, 1)
  assert.ok(all.total > 5 && all.pages >= 2)
  const p2 = ok(await activity('?pageSize=5&page=2'))
  assert.ok(!p2.events.some((e: any) => all.events.some((x: any) => x.id === e.id)))
  assert.ok(ok(await activity('?not.via=mcp&pageSize=500')).events.every((e: any) => e.via !== 'mcp'))
  assert.ok(ok(await activity('?category=content,media&pageSize=500')).events.every((e: any) => ['content', 'media'].includes(e.category)))
  assert.ok(ok(await activity('?action=document.*&pageSize=500')).events.every((e: any) => e.action.startsWith('document.')))
  assert.ok(ok(await activity('?q=Readable&pageSize=500')).events.length >= 3)
  assert.ok(ok(await activity('?actorKind=agent&pageSize=500')).events.every((e: any) => e.actor.kind === 'agent'))
  assert.equal(ok(await activity('?range=24h&compare=previous')).compare.total, 0)
  const asc = ok(await activity('?sort=action&order=asc&pageSize=500')).events.map((e: any) => e.action)
  assert.deepEqual(asc, [...asc].sort())
  assert.equal((await activity('?via=fax')).status, 400)
  assert.equal((await activity('?not.nope=1')).status, 400)
  assert.equal((await activity('?project=x')).status, 400)
  // Tailing: nothing after the newest cursor until something happens.
  const cursor = all.cursor
  assert.equal(ok(await activity(`?after=${encodeURIComponent(cursor)}`)).events.length, 0)
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 't1', attributes: { _type: 'post', title: 'Tail' } }]))
  flush()
  const tail = ok(await activity(`?after=${encodeURIComponent(cursor)}`))
  assert.deepEqual(tail.events.map((e: any) => e.target.id), ['t1'])
  assert.ok(tail.cursor > cursor)
  // Facets
  const f = ok(await call('GET', `/v1/projects/${pid}/activity/facets`))
  assert.ok(f.facets.via.some((x: any) => x.value === 'mcp' && x.count > 0))
  assert.ok(f.facets.actor.some((x: any) => x.label === 'owner@sec.test'))
  assert.ok(!('project' in f.facets))
  const one = ok(await call('GET', `/v1/projects/${pid}/activity/facets?dim=category`))
  assert.deepEqual(Object.keys(one.facets), ['category'])
  // Detail with links
  const e = ok(await activity('?target=c1&action=document.published')).events[0]
  const d = ok(await call('GET', `/v1/projects/${pid}/activity/${e.id}`))
  assert.equal(d.event.id, e.id)
  assert.equal(d.links.document.exists, true)
  assert.match(d.links.revision.api, /history\/production\/documents\/c1\?revision=/)
  assert.ok(d.links.request.requestId)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/aud_nope`)).status, 404)
  // The instance view has the project filter; organizations theirs.
  ok(await call('GET', `/v1/instance/activity?project=${pid}&pageSize=1`))
  const org = app.identity.orgs.ofProject(pid)!
  const o = ok(await call('GET', `/v1/organizations/${org}/activity?pageSize=1&project=${pid}`))
  assert.equal(o.events[0].projectId, pid)
})

test('export: every matching event as csv, ndjson and json, recorded as activity.exported', async () => {
  flush()
  const total = ok(await activity('?category=content')).total
  for (const format of ['csv', 'ndjson', 'json']) {
    const r = await call('GET', `/v1/projects/${pid}/activity/export?format=${format}&category=content`)
    assert.equal(r.status, 200)
    if (format === 'csv') { const lines = r.text.trim().split('\r\n'); assert.equal(lines.length, total + 1); assert.match(lines[0], /^id,ts,firstTs/) }
    if (format === 'ndjson') assert.equal(r.text.trim().split('\n').length, total)
    if (format === 'json') assert.equal(r.json.events.length, total)
  }
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/export?format=xml`)).status, 400)
  flush()
  const ex = ok(await activity('?action=activity.exported')).events
  assert.equal(ex.length, 3)
  assert.equal(ex[0].details.rows, total)
})

test('live: welcome, new and coalesced events, scope and filters, permission', async () => {
  const res = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/live?category=content`, { headers: { cookie: h.owner.cookie } }) as Response
  assert.equal(res.status, 200)
  const reading = readSse(res, (ev) => ev.filter((e) => e.event === 'activity').length >= 2)
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'l1', attributes: { _type: 'post', title: 'Live' } }]))
  ok(await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { timeZone: 'Europe/Vienna' } } })) // settings: filtered out
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'l1', patch: { set: { body: 'x' } } }]))
  const events = await reading
  assert.equal(events[0].event, 'welcome')
  const acts = events.filter((e) => e.event === 'activity').map((e) => e.data)
  assert.deepEqual(acts.map((e) => e.action), ['document.created', 'document.edited'])
  assert.ok(acts.every((e) => e.projectId === pid))
  // Another project's events never reach this stream.
  const other = await h.http.request('http://cms.test/v1/projects', { method: 'POST', headers: { cookie: h.owner.cookie, 'x-csrf-token': h.owner.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Other' }) })
  const opid = ((await other.json()) as any).project.id
  const res2 = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/live`, { headers: { cookie: h.owner.cookie } }) as Response
  const reading2 = readSse(res2, (ev) => ev.some((e) => e.event === 'activity'), 500)
  ok(await call('PATCH', `/v1/projects/${opid}`, { body: { settings: { timeZone: 'Europe/Prague' } } }))
  assert.equal((await reading2).filter((e) => e.event === 'activity').length, 0)
})

test('retention and archive: old events move to a verified monthly file, rows are deleted, the month is searchable and downloadable', async () => {
  const store = app.activity.store
  const old = new Date(Date.now() - 200 * 864e5)
  const month = old.toISOString().slice(0, 7)
  for (let i = 0; i < 30; i++) {
    store.insert({ ts: new Date(old.getTime() + i * 1000).toISOString(), firstTs: null, count: 1, projectId: pid, organizationId: app.identity.orgs.ofProject(pid), dataset: i % 2 ? 'production' : 'internal',
      category: 'content', action: 'document.edited', outcome: 'success', via: 'studio', client: null, requestId: null, actor: { kind: 'user', id: 'usr_old', label: 'old@act.test' },
      target: { type: 'document', id: `old${i}`, label: `Old ${i}` }, docType: 'post', revision: null, summary: `Edited “Old ${i}” (post)`, changes: ['title'], ip: null, userAgent: null, details: null })
  }
  flush()
  assert.equal(ok(await activity('?actor=usr_old')).total, 30)
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { activity: { retentionDays: 3 } } } })).status, 400)
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { retentionDays: 90, archiveMonths: 60 } }))
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { retentionDays: 90 }, ...editor })).status, 403)
  const dry = ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: { dryRun: true } }))
  assert.equal(dry.scopes[0].archived, 30)
  assert.equal(ok(await activity('?actor=usr_old')).total, 30, 'a dry run changes nothing')
  const run = ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: {} }))
  assert.equal(run.archived, 30)
  assert.equal(run.scopes[0].months[0].month, month)
  assert.equal(ok(await activity('?actor=usr_old')).total, 0, 'the rows are deleted')
  const file = join(h.dir, 'archive', 'activity', `activity-${pid}-${month}.ndjson.gz`)
  assert.ok(existsSync(file))
  const lines = gunzipSync((await import('node:fs')).readFileSync(file)).toString().trim().split('\n')
  assert.equal(lines.length, 30)
  assert.equal(JSON.parse(lines[0]).action, 'document.edited')
  // A second run finds nothing more; the archive lists the month.
  assert.equal(ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: {} })).archived, 0)
  const list = ok(await call('GET', `/v1/projects/${pid}/activity/archives`))
  const a = list.archives.find((x: any) => x.month === month)
  assert.equal(a.events, 30)
  assert.match(a.sha256, /^[0-9a-f]{64}$/)
  // Search the month through the same filters (read-only).
  const s = ok(await activity(`?archive=${month}&dataset=production&pageSize=100`))
  assert.equal(s.total, 15)
  assert.equal(s.archive.scanned, 30)
  assert.equal(ok(await activity(`?archive=${month}&q=Old 7`)).total, 1)
  assert.equal((await activity('?archive=1999-01')).status, 404)
  // Download: admins get the file; editors are denied; a dataset-scoped reader gets only its events. Recorded.
  const dl = await call('GET', `/v1/projects/${pid}/activity/archives/${month}`)
  assert.equal(dl.status, 200)
  assert.equal(dl.headers.get('content-type'), 'application/gzip')
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/archives/${month}`, editor)).status, 403)
  const scopedToken = await h.token(['activity:read'], { datasets: ['production'] })
  const res = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/archives/${month}`, { headers: { authorization: `Bearer ${scopedToken}` } }) as Response
  const part = gunzipSync(Buffer.from(await res.arrayBuffer())).toString().trim().split('\n')
  assert.equal(part.length, 15)
  flush()
  assert.ok(ok(await activity('?action=activity.exported')).events.some((e: any) => e.details.archive === month))
  assert.ok(ok(await activity('?action=activity.archived')).total >= 1)
})

test('MCP tools: list_activity (filters, document, archives, exportUrl), get_activity_event; read-only and permission-checked', async () => {
  const admin = await h.token(['admin'], { label: 'Auditor agent' })
  const listed = await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/list' } })
  const byName = new Map((listed.json.result.tools as any[]).map((t) => [t.name, t]))
  assert.ok(!byName.has('export_activity'), 'DUP-7 (0.121): list_activity answers exportUrl')
  for (const n of ['list_activity', 'get_activity_event']) {
    assert.ok(byName.has(n), n)
    assert.equal(byName.get(n).annotations.readOnlyHint, true)
    assert.equal(byName.get(n).annotations.destructiveHint, false)
  }
  const l = await mcp(admin, 'list_activity', { filters: { via: 'mcp', action: 'document.*' }, pageSize: 5 })
  assert.equal(l.isError, false, JSON.stringify(l))
  assert.ok(l.structuredContent.events.length > 0 && l.structuredContent.events.every((e: any) => e.via === 'mcp' && e.action.startsWith('document.')))
  const ex = await mcp(admin, 'list_activity', { exclude: { via: 'mcp' }, pageSize: 50 })
  assert.ok(ex.structuredContent.events.every((e: any) => e.via !== 'mcp'))
  const one = await mcp(admin, 'get_activity_event', { id: l.structuredContent.events[0].id })
  assert.equal(one.structuredContent.event.id, l.structuredContent.events[0].id)
  const arch = await mcp(admin, 'list_activity', { archives: true })
  assert.ok(arch.structuredContent.archives.length >= 1)
  const month = arch.structuredContent.archives[0].month
  const inArchive = await mcp(admin, 'list_activity', { archive: month, filters: { dataset: 'production' } })
  assert.equal(inArchive.structuredContent.total, 15)
  const exp = await mcp(admin, 'list_activity', { filters: { target: 'c1' }, pageSize: 1 })
  assert.match(exp.structuredContent.exportUrl, /\/activity\/export\?target=c1&format=ndjson$/)
  const nd = await call('GET', new URL(exp.structuredContent.exportUrl).pathname + new URL(exp.structuredContent.exportUrl).search, { token: admin })
  assert.ok(nd.text.trim().split('\n').every((line: string) => JSON.parse(line).target.id === 'c1'))
  assert.equal((await mcp(admin, 'list_activity', { filters: { nope: 1 } })).isError, true)
  // A reader without activity:read: denied for the log, allowed for one document it can read.
  const reader = await h.token(['content:read'], { label: 'Reader agent' })
  assert.equal((await mcp(reader, 'list_activity', {})).isError, true)
  const doc = await mcp(reader, 'list_activity', { document: 'c1' })
  assert.equal(doc.isError, false, JSON.stringify(doc))
  assert.ok(doc.structuredContent.events.every((e: any) => e.target.id === 'c1' || e.details?.documents?.some((d: any) => d.id === 'c1')))
  assert.equal((await mcp(reader, 'get_activity_event', { id: l.structuredContent.events[0].id })).isError, true)
})

test('settings: validation, instance and organization levels', async () => {
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { retentionDays: 5000 } })).status, 400)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { nope: 1 } })).status, 400)
  const inst = ok(await call('PATCH', '/v1/instance/activity/settings', { body: { retentionDays: 365 } }))
  assert.equal(inst.settings.retentionDays, 365)
  assert.deepEqual(inst.ip, { mode: 'truncated', follows: 'client_details' }, 'TES-823: addresses follow the client details policy')
  const ip = await call('PATCH', '/v1/instance/activity/settings', { body: { ip: 'full' } })
  assert.equal(ip.status, 400)
  assert.match(ip.json.error.hint, /client-details/)
  const org = app.identity.orgs.ofProject(pid)!
  assert.equal(ok(await call('PATCH', `/v1/organizations/${org}/activity/settings`, { body: { archiveMonths: 0 } })).settings.archiveMonths, 0)
  assert.equal((await call('PATCH', '/v1/instance/activity/settings', { body: { retentionDays: 90 }, ...editor })).status, 403)
})

// TES-370: archiveEnabled (validation, defaults per level, false deletes instead of archiving) and backupTargets.
const oldEvent = (ts: string, at: { projectId: string | null; organizationId: string | null }, i: number) => ({ ts, firstTs: null, count: 1, ...at, dataset: null,
  category: 'content' as const, action: 'document.edited', outcome: 'success' as const, via: 'studio' as const, client: null, requestId: null, actor: { kind: 'user' as const, id: 'usr_purge', label: 'purge@act.test' },
  target: { type: 'document', id: `purge${i}`, label: `Purge ${i}` }, docType: 'post', revision: null, summary: `Edited “Purge ${i}” (post)`, changes: ['title'], ip: null, userAgent: null, details: null })

test('settings: archiveEnabled is validated, defaults to true at every level and is kept per level', async () => {
  const org = app.identity.orgs.ofProject(pid)!
  for (const path of [`/v1/projects/${pid}/activity/settings`, `/v1/organizations/${org}/activity/settings`, '/v1/instance/activity/settings']) {
    const got = ok(await call('GET', path))
    assert.equal(got.defaults.archiveEnabled, true, path)
    assert.equal(got.settings.archiveEnabled, true, path)
    const bad = await call('PATCH', path, { body: { archiveEnabled: 'no' } })
    assert.equal(bad.status, 400, path)
    assert.equal(bad.json.error.code ?? bad.json.code, 'invalid_activity_settings')
    assert.match(JSON.stringify(bad.json), /archiveEnabled/)
  }
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { activity: { archiveEnabled: 1 } } } })).status, 400)
  // Each level keeps its own value: the organization's switch does not change its projects or the instance.
  assert.equal(ok(await call('PATCH', `/v1/organizations/${org}/activity/settings`, { body: { archiveEnabled: false } })).settings.archiveEnabled, false)
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity/settings`)).settings.archiveEnabled, true)
  assert.equal(ok(await call('GET', '/v1/instance/activity/settings')).settings.archiveEnabled, true)
  ok(await call('PATCH', `/v1/organizations/${org}/activity/settings`, { body: { archiveEnabled: null } }))
  assert.equal(ok(await call('GET', `/v1/organizations/${org}/activity/settings`)).settings.archiveEnabled, true, 'a reset falls back to the default')
  // update_settings / PATCH settings.activity takes it too.
  ok(await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { activity: { archiveEnabled: false } } } }))
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity/settings`)).settings.archiveEnabled, false)
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { retentionDays: 90, archiveMonths: 60, archiveEnabled: null } }))
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity/settings`)).settings.archiveEnabled, true)
})

test('archiveEnabled false: events past retention are deleted, not archived; deleted projects follow the instance', async () => {
  const store = app.activity.store
  const old = new Date(Date.now() - 400 * 864e5)
  const month = old.toISOString().slice(0, 7)
  for (let i = 0; i < 12; i++) store.insert(oldEvent(new Date(old.getTime() + i * 1000).toISOString(), { projectId: pid, organizationId: app.identity.orgs.ofProject(pid) }, i))
  flush()
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { archiveEnabled: false } }))
  const dry = ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: { dryRun: true } }))
  assert.equal(dry.scopes[0].archiveEnabled, false)
  assert.equal(dry.scopes[0].deleted, 12)
  assert.equal(dry.archived, 0)
  assert.equal(ok(await activity('?actor=usr_purge')).total, 12, 'a dry run changes nothing')
  const run = ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: {} }))
  assert.equal(run.deleted, 12)
  assert.equal(run.archived, 0)
  assert.deepEqual(run.scopes[0].months, [])
  assert.equal(ok(await activity('?actor=usr_purge')).total, 0, 'the rows are deleted')
  assert.ok(!existsSync(join(h.dir, 'archive', 'activity', `activity-${pid}-${month}.ndjson.gz`)), 'no archive file is written')
  assert.ok(!ok(await call('GET', `/v1/projects/${pid}/activity/archives`)).archives.some((a: any) => a.month === month))
  flush()
  const purged = ok(await activity('?action=activity.purged')).events[0]
  assert.equal(purged.details.events, 12)
  assert.equal(purged.category, 'data')
  // Events of a deleted project follow the instance setting.
  const gone = 'prj_gone_tes370'
  for (let i = 0; i < 3; i++) store.insert(oldEvent(new Date(old.getTime() + i * 1000).toISOString(), { projectId: gone, organizationId: null }, 100 + i))
  flush()
  ok(await call('PATCH', '/v1/instance/activity/settings', { body: { archiveEnabled: false } }))
  const inst = ok(await call('POST', '/v1/instance/activity/archive/run', { body: { scope: gone } }))
  assert.equal(inst.deleted, 3)
  assert.ok(!existsSync(join(h.dir, 'archive', 'activity', `activity-${gone}-${month}.ndjson.gz`)))
  // Back to archiving: the next old events go to a file again.
  ok(await call('PATCH', '/v1/instance/activity/settings', { body: { archiveEnabled: true } }))
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { archiveEnabled: true } }))
  store.insert(oldEvent(old.toISOString(), { projectId: pid, organizationId: app.identity.orgs.ofProject(pid) }, 200))
  flush()
  const again = ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: {} }))
  assert.equal(again.archived, 1)
  assert.equal(again.deleted, 0)
  assert.ok(existsSync(join(h.dir, 'archive', 'activity', `activity-${pid}-${month}.ndjson.gz`)))
})

test('settings: backupTargets says where archives are copied (project targets for admins; none for organization and instance); denied without access', async () => {
  const { dataops } = await import('../src/dataops/service.ts')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'separe-tes370-'))
  const t = dataops(app).createTarget(pid, { name: 'offsite', kind: 'local', config: { path: dir } })
  try {
    const proj = ok(await call('GET', `/v1/projects/${pid}/activity/settings`))
    assert.deepEqual(proj.backupTargets, [{ id: t.id, name: 'offsite', kind: 'local' }])
    const org = app.identity.orgs.ofProject(pid)!
    assert.deepEqual(ok(await call('GET', `/v1/organizations/${org}/activity/settings`)).backupTargets, [])
    assert.deepEqual(ok(await call('GET', '/v1/instance/activity/settings')).backupTargets, [])
    assert.deepEqual(ok(await call('PATCH', '/v1/instance/activity/settings', { body: { retentionDays: 90 } })).backupTargets, [], 'PATCH answers like GET')
    // A reader with activity:read but not admin reads the settings without the targets.
    const reader = await h.token(['activity:read'])
    const r = ok(await call('GET', `/v1/projects/${pid}/activity/settings`, { token: reader }))
    assert.equal(r.canManage, false)
    assert.equal('backupTargets' in r, false)
    // Without access: a project editor reads neither the project's, the organization's nor the instance's settings.
    assert.equal((await call('GET', `/v1/projects/${pid}/activity/settings`, editor)).status, 403)
    assert.equal((await call('GET', `/v1/organizations/${org}/activity/settings`, editor)).status, 403)
    assert.equal((await call('GET', '/v1/instance/activity/settings', editor)).status, 403)
    assert.equal((await call('GET', '/v1/instance/activity/settings', { token: reader })).status, 403, 'a project token is no instance credential (TES-749: 403, it is a valid credential)')
  } finally { dataops(app).deleteTarget(pid, t.id); rmSync(dir, { recursive: true, force: true }) }
})

test('TES-517: the audit aliases and the 0.33 agent feed are gone; the activity routes answer', async () => {
  const r = ok(await call('GET', `/v1/projects/${pid}/activity?action=document.*&pageSize=2`))
  assert.ok(r.events.length === 2 && r.total >= 2)
  ok(await call('GET', '/v1/instance/activity?project=(none)&pageSize=5'))
  for (const path of [`/v1/projects/${pid}/audit`, '/v1/audit', `${A}/agent/activity`]) assert.equal((await call('GET', path)).status, 404, path)
})

/** Read SSE frames until `until` returns true (or the time runs out). */
async function readSse(res: Response, until: (events: { event: string; data: any; id?: string }[]) => boolean, ms = 3000) {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const events: { event: string; data: any; id?: string }[] = []
  const deadline = Date.now() + ms
  while (Date.now() < deadline && !until(events)) {
    const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), deadline - Date.now()))])
    if (r.done) break
    buf += dec.decode(r.value)
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      const e: any = { event: 'message' }
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) e.event = line.slice(7)
        else if (line.startsWith('data: ')) e.data = JSON.parse(line.slice(6))
        else if (line.startsWith('id: ')) e.id = line.slice(4)
      }
      if (e.data !== undefined) events.push(e)
    }
  }
  await reader.cancel()
  return events
}

test('people read by their current name, with the email next to it', async () => {
  const u = app.admin.userByEmail('editor@act.test')!
  app.admin.updateUser(u.id, { name: 'Erin Editor' })
  const events = ok(await activity(`?actor=${u.id}&pageSize=5`)).events as { actor: { kind: string; label: string; email?: string } }[]
  assert.ok(events.length > 0)
  for (const e of events) { assert.equal(e.actor.label, 'Erin Editor'); assert.equal(e.actor.email, 'editor@act.test') }
})

test('API tokens without admin get names, not emails; a document\'s readers get no IPs', async () => {
  const u = app.admin.userByEmail('editor@act.test')!
  // A token that may read the log, but is not an admin (GET …/members would not show it emails either).
  const reader = await h.token(['activity:read'], { label: 'Log reader' })
  const events = ok(await activity(`?actor=${u.id}&pageSize=5`, { token: reader })).events as { actor: { label: string; email?: string }; ip: string | null }[]
  assert.ok(events.length > 0)
  for (const e of events) { assert.equal(e.actor.label, 'Erin Editor'); assert.equal('email' in e.actor, false) }
  // One document's activity, read by a website read token: no emails, no IPs or user agents.
  const doc = events.map((e: any) => e).find((e: any) => e.target?.type === 'document' && e.dataset)
  assert.ok(doc, 'an event on a document')
  const site = await h.token(['content:read'], { label: 'Website' })
  const perDoc = ok(await call('GET', `/v1/projects/${pid}/activity/documents/${doc.target.id}?dataset=${doc.dataset}`, { token: site })).events as any[]
  assert.ok(perDoc.length > 0)
  for (const e of perDoc) { assert.equal(e.ip, null); assert.equal(e.userAgent, null); assert.equal('email' in e.actor, false); assert.ok(!String(e.actor.label ?? '').includes('@'), e.actor.label) }
  // TES-528: a person who can read the document but not the log (an editor) sees names and times, no emails either.
  const asEditor = ok(await call('GET', `/v1/projects/${pid}/activity/documents/${doc.target.id}?dataset=${doc.dataset}`, editor)).events as any[]
  assert.ok(asEditor.length > 0)
  for (const e of asEditor) {
    assert.equal(e.ip, null); assert.equal(e.userAgent, null); assert.equal('email' in e.actor, false)
    assert.ok(!String(e.actor.label ?? '').includes('@'), e.actor.label); assert.ok(e.ts, 'the time stays')
  }
  assert.ok(asEditor.some((e) => e.actor.label === 'Erin Editor'), 'the name stays')
  // The admin session (activity:read) still sees them.
  const full = ok(await call('GET', `/v1/projects/${pid}/activity/documents/${doc.target.id}?dataset=${doc.dataset}`)).events as any[]
  assert.ok(full.some((e) => e.actor.email === 'editor@act.test'))
})

test('TES-371: the event detail names who created the API token, also after the token is deleted', async () => {
  const secret = await h.token(['content:read', 'content:write'], { label: 'Owned token' })
  ok(await act([{ actionType: 'sanity.action.document.create', publishedId: 'tok-owner', attributes: { _type: 'post', title: 'By a token' } }], 'production', { token: secret }))
  flush()
  const list = ok(await activity('?target=tok-owner&pageSize=5')).events as { id: string; actor: { kind: string; id: string; label: string } }[]
  const ev = list.find((e) => e.actor.label === 'Owned token')!
  assert.ok(ev, JSON.stringify(list.map((e) => e.actor)))
  const owner = app.admin.userByEmail('owner@sec.test')!
  const detail = async () => ok(await activity(`/${ev.id}`)).event.actor
  assert.deepEqual((await detail()).createdBy, { id: owner.id, name: owner.name || null, email: 'owner@sec.test' })
  ok(await call('DELETE', `/v1/projects/${pid}/tokens/${ev.actor.id}`), 200)
  assert.equal((await detail()).createdBy?.id, owner.id, 'recorded with the event, so a deleted token still names its creator')
  // People and system actors carry no token creator.
  const people = ok(await activity('?actorKind=user&pageSize=1')).events as { id: string }[]
  if (people[0]) assert.equal(ok(await activity(`/${people[0].id}`)).event.actor.createdBy, undefined)
})


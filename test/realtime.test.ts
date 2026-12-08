// TES-434: real-time collaboration on the server (internal/realtime-design.md). Per-field preconditions (`ifMatch`,
// 409 field_conflict) on edits, mutate patches and release versions; the changed fields on live events; presence
// (heartbeat, list, leave, expiry, presence events on the live stream, agents' writes) and its denials: anonymous
// callers, write-only tokens, tokens whose type scope does not reach the document, and streams that may not read it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { live } from '../src/live/index.ts'
import { presence, PRESENCE } from '../src/live/presence.ts'
import { fieldHash, fieldHashes, canonicalJson } from '../src/content/field-hash.ts'
import { blockPatches } from '../admin/src/lib/realtime/block-patches.ts'

const h = await securityHarness()
test.after(() => { live(h.app).close(); presence(h.app).close(); h.cleanup() })
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] } } })

const edit = (id: string, patch: Record<string, unknown>, opts: { token?: string; cookie?: string; csrf?: string } = {}) =>
  h.call('POST', `${P}/data/actions/production`, { ...opts, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch }], returnDocuments: true } })
const create = async (id: string, type: string, attributes: Record<string, unknown>) => {
  const r = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }] } })
  assert.equal(r.status, 200, r.text)
}
const draft = (id: string) => h.app.store.load(h.app.admin.datasets(h.pid).find((d) => d.name === 'production')!).get(`drafts.${id}`) as Record<string, unknown>

test('fieldHash: canonical (key order, missing = null), 16 hex digits', () => {
  assert.equal(fieldHash({ a: 1, b: [1, { y: 2, x: 1 }] }), fieldHash({ b: [1, { x: 1, y: 2 }], a: 1 }))
  assert.equal(fieldHash(undefined), fieldHash(null))
  assert.notEqual(fieldHash('a'), fieldHash('b'))
  assert.match(fieldHash('hello'), /^[0-9a-f]{16}$/)
  assert.equal(canonicalJson({ b: undefined, a: 'x' }), '{"a":"x"}')
  assert.deepEqual(Object.keys(fieldHashes({ _id: 'x', _rev: 'r', title: 't' } as never)), ['title'])
})

test('ifMatch: a stale field is refused with its current value; other fields never conflict', async () => {
  await create('m1', 'post', { title: 'One', summary: 'Sum' })
  const base = draft('m1')
  // Someone changes the title.
  assert.equal((await edit('m1', { set: { title: 'Theirs' } })).status, 200)
  // A writer that read the old title and changes the summary: no conflict (only the summary is guarded).
  const ok = await edit('m1', { set: { summary: 'Mine' }, ifMatch: { summary: fieldHash(base.summary) } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(draft('m1').summary, 'Mine')
  assert.equal(draft('m1').title, 'Theirs')
  // The same writer changes the title it read as "One": refused, with what is there now.
  const stale = await edit('m1', { set: { title: 'Mine' }, ifMatch: { title: fieldHash(base.title) } })
  assert.equal(stale.status, 409)
  assert.equal(stale.json.error.code, 'field_conflict')
  assert.ok(stale.json.error.hint.includes('ifMatch'))
  const c = stale.json.error.details.conflicts
  assert.deepEqual(c.map((x: any) => [x.path, x.value, x.current]), [['title', 'Theirs', fieldHash('Theirs')]])
  assert.equal(draft('m1').title, 'Theirs', 'nothing was written')
  // Merged and sent again with the current hash: accepted.
  const again = await edit('m1', { set: { title: 'Theirs and mine' }, ifMatch: { title: c[0].current } })
  assert.equal(again.status, 200, again.text)
  // A missing field hashes as null; a nested keyed path works too.
  await create('m2', 'post', { title: 'Two', body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Hi', marks: [] }] }] })
  const d2 = draft('m2')
  assert.equal((await edit('m2', { set: { summary: 'New' }, ifMatch: { summary: fieldHash(null) } })).status, 200)
  const block = (d2.body as any[])[0]
  const r = await edit('m2', { set: { 'body[_key=="b1"].children[_key=="s1"].text': 'Hello' }, ifMatch: { 'body[_key=="b1"]': fieldHash(block) } })
  assert.equal(r.status, 200, r.text)
  const r2 = await edit('m2', { set: { 'body[_key=="b1"].children[_key=="s1"].text': 'Hey' }, ifMatch: { 'body[_key=="b1"]': fieldHash(block) } })
  assert.equal(r2.status, 409)
  assert.equal(r2.json.error.details.conflicts[0].path, 'body[_key=="b1"]')
})

test('ifMatch: the first edit of a published document checks against the published version; bad input is 400', async () => {
  await create('m3', 'post', { title: 'Pub' })
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'm3' }] } })).status, 200)
  assert.equal((await edit('m3', { set: { title: 'Draft' }, ifMatch: { title: fieldHash('Pub') } })).status, 200)
  assert.equal((await edit('m3', { set: { title: 'X' }, ifMatch: { title: 'nothex' } })).status, 400)
  assert.equal((await edit('m3', { set: { title: 'X' }, ifMatch: 'title' })).status, 400)
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`f${i}`, fieldHash(null)]))
  assert.equal((await edit('m3', { set: { title: 'X' }, ifMatch: many })).status, 400)
  // mutate patches honour it as well.
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'drafts.m3', set: { title: 'Y' }, ifMatch: { title: fieldHash('Pub') } } }] } })
  assert.equal(m.status, 409)
  assert.equal(m.json.error.code, 'field_conflict')
})

test('ifMatch on a release version', async () => {
  await create('m4', 'post', { title: 'Base' })
  const rel = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', releaseId: 'rtrel', metadata: { title: 'RT' } }] } })
  assert.equal(rel.status, 200, rel.text)
  const put = (patch: Record<string, unknown>) => h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'm4', versionId: 'versions.rtrel.m4', patch }] } })
  const v1 = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.version.create', publishedId: 'm4', versionId: 'versions.rtrel.m4', document: { _id: 'versions.rtrel.m4', _type: 'post', title: 'Base' } }] } })
  assert.equal(v1.status, 200, v1.text)
  assert.equal((await put({ set: { title: 'V2' }, ifMatch: { title: fieldHash('Base') } })).status, 200)
  const stale = await put({ set: { title: 'V3' }, ifMatch: { title: fieldHash('Base') } })
  assert.equal(stale.status, 409)
  assert.equal(stale.json.error.code, 'field_conflict')
})

// ------------------------------------------------------------------ live events and presence over SSE
interface Frame { event: string; data: any }
async function stream(path: string, opts: { token?: string; cookie?: string; anonymous?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anonymous) headers.cookie = opts.cookie ?? h.owner.cookie
  const res = await h.http.request(`http://cms.test${path}`, { headers })
  if (res.status !== 200) return { status: res.status, json: JSON.parse(await res.text()), frames: [] as Frame[], next: async () => { throw new Error('no stream') }, close: async () => {} }
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const frames: Frame[] = []
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
  const pull = async (ms: number) => {
    pending ??= reader.read()
    const r = await Promise.race([pending, new Promise<'t'>((ok) => setTimeout(() => ok('t'), ms).unref())])
    if (r === 't') return false
    pending = null
    if (r.done) throw new Error('ended')
    buf += dec.decode(r.value, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      let event = 'message'; const lines: string[] = []
      for (const l of block.split('\n')) { if (l.startsWith('event: ')) event = l.slice(7); else if (l.startsWith('data: ')) lines.push(l.slice(6)) }
      if (lines.length) frames.push({ event, data: JSON.parse(lines.join('\n')) })
    }
    return true
  }
  /** The next frame of `event` (others are skipped), or null after `ms`. */
  const next = async (event: string, ms = 1500): Promise<Frame | null> => {
    const until = Date.now() + ms
    for (;;) {
      const i = frames.findIndex((f) => f.event === event)
      if (i >= 0) return frames.splice(i, 1)[0]
      const left = until - Date.now()
      if (left <= 0) return null
      await pull(left).catch(() => false)
    }
  }
  return { status: res.status, json: null, frames, next, close: async () => { await reader.cancel().catch(() => {}) } }
}

test('live events name the changed fields for readers only', async () => {
  await create('lv1', 'page', { title: 'Live' })
  const s = await stream(`${P}/data/live/production?perspective=raw`)
  assert.equal(s.status, 200)
  await s.next('welcome')
  assert.equal((await edit('lv1', { set: { title: 'Changed' } })).status, 200)
  let ev = await s.next('message')
  while (ev && !(ev.data.documentIds.includes('drafts.lv1') && ev.data.fields)) ev = await s.next('message') // earlier writes' records may arrive first
  assert.ok(ev, 'a change event')
  assert.deepEqual(ev!.data.fields, { 'drafts.lv1': ['title'] })
  await s.close()
})

test('presence: heartbeat, list, events on the stream, leave; denials for who may not read the document', async () => {
  const editor = await h.member('pres-editor@sec.test', 'editor')
  const viewer = await h.member('pres-viewer@sec.test', 'viewer')
  await create('pr1', 'post', { title: 'Presence' })
  // The viewer listens with presence.
  const vs = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=viewer-tab-1`, { cookie: viewer.cookie })
  assert.equal(vs.status, 200)
  await vs.next('welcome')
  // A token that may only read pages listens too: it must never hear about the post.
  const pagesOnly = await h.token(['content:read'], { types: { read: ['page'], write: null } })
  const ps = await stream(`${P}/data/live/production?perspective=raw&presence=1`, { token: pagesOnly })
  assert.equal(ps.status, 200)
  await ps.next('welcome')

  // The viewer's tab is in the document: its stream hears about it (and only about documents its tab is in).
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { session: 'viewer-tab-1', documentId: 'pr1' } })).status, 200)
  /** The next presence event whose list has the editor in it (the viewer's own announcement may come first). */
  const withEditor = async () => { for (;;) { const f = await vs.next('presence'); if (!f || f.data.presence.some((e: any) => e.name === 'pres-editor@sec.test')) return f } }

  const hb = await h.call('POST', `${P}/data/presence/production`, { cookie: editor.cookie, csrf: editor.csrf, body: { session: 'editor-tab-1', documentId: 'drafts.pr1', path: 'title', state: 'editing' } })
  assert.equal(hb.status, 200, hb.text)
  assert.equal(hb.json.documentId, 'pr1')
  assert.equal(hb.json.heartbeatSeconds, PRESENCE.heartbeatSeconds)
  assert.deepEqual(hb.json.presence.filter((e: any) => e.self).map((e: any) => [e.kind, e.name, e.path, e.state]), [['user', 'pres-editor@sec.test', 'title', 'editing']])
  assert.ok(!JSON.stringify(hb.json).includes('"email"'), 'no email field')

  const ev = await withEditor()
  assert.ok(ev, 'the viewer hears the editor')
  assert.equal(ev!.data.documentId, 'pr1')
  assert.deepEqual(ev!.data.presence.filter((e: any) => !e.self).map((e: any) => [e.name, e.path]), [['pres-editor@sec.test', 'title']])
  assert.equal(await ps.next('presence', 300), null, 'a token that cannot read posts hears nothing')

  // The viewer may read the list; the pages-only token gets 404, as for a missing document.
  const vl = await h.call('GET', `${P}/data/presence/production?documentId=pr1`, { cookie: viewer.cookie })
  assert.equal(vl.status, 200)
  assert.equal(vl.json.presence.length, 2)
  assert.equal((await h.call('GET', `${P}/data/presence/production?documentId=pr1`, { token: pagesOnly })).status, 404)
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { token: pagesOnly, body: { session: 'pages-only-1', documentId: 'pr1' } })).status, 404)
  const ds = await h.call('GET', `${P}/data/presence/production`, { token: pagesOnly })
  assert.equal(ds.status, 200)
  assert.deepEqual(ds.json.documents, [], 'the dataset list leaves out what the caller cannot read')
  const dsv = await h.call('GET', `${P}/data/presence/production`, { cookie: viewer.cookie })
  assert.deepEqual(dsv.json.documents.map((d: any) => d.documentId), ['pr1'])

  // Anonymous callers and write-only tokens.
  assert.equal((await h.call('GET', `${P}/data/presence/production?documentId=pr1`, { anonymous: true })).status, 401)
  await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    ...h.app.schemas.get(h.pid).def.types, { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] }] } } })
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { token: writeOnly, body: { session: 'write-only-1', documentId: 'pr1' } })).status, 403)
  assert.equal((await stream(`${P}/data/live/production?presence=1`, { anonymous: true })).status, 401)
  // Unknown documents and bad sessions.
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-1', documentId: 'nope' } })).status, 404)
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'x', documentId: 'pr1' } })).status, 400)

  // Someone else cannot end the editor's presence with its session id: the session is the editor's own.
  assert.deepEqual((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'editor-tab-1', leave: true, documentId: 'pr1' } })).json, { left: 0 })
  assert.equal((await h.call('GET', `${P}/data/presence/production?documentId=pr1`)).json.presence.length, 2)

  // The editor leaves: the viewer hears a list without the editor.
  const left = await h.call('POST', `${P}/data/presence/production`, { cookie: editor.cookie, csrf: editor.csrf, body: { session: 'editor-tab-1', leave: true } })
  assert.deepEqual(left.json, { left: 1 })
  let gone = await vs.next('presence')
  while (gone && gone.data.presence.some((e: any) => e.name === 'pres-editor@sec.test')) gone = await vs.next('presence')
  assert.ok(gone, 'an event without the editor')
  assert.deepEqual(gone!.data.presence.map((e: any) => e.self), [true], 'only the viewer itself is left')
  await vs.close(); await ps.close()
})

test('presence: expiry, and a closed stream ends its session', async () => {
  await create('pr2', 'post', { title: 'Expiry' })
  const ttl = PRESENCE.ttlSeconds
  const grace = PRESENCE.closeGraceMs
  try {
    PRESENCE.ttlSeconds = 0.05
    assert.equal((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-2', documentId: 'pr2' } })).status, 200)
    await new Promise((r) => setTimeout(r, 80))
    assert.deepEqual((await h.call('GET', `${P}/data/presence/production?documentId=pr2`)).json.presence, [])
    PRESENCE.ttlSeconds = ttl
    // A stream with the session: its presence ends shortly after the stream closes.
    PRESENCE.closeGraceMs = 30
    const s = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=owner-tab-3`)
    await s.next('welcome')
    await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-3', documentId: 'pr2' } })
    assert.equal((await h.call('GET', `${P}/data/presence/production?documentId=pr2`)).json.presence.length, 1)
    await s.close()
    await new Promise((r) => setTimeout(r, 150))
    assert.deepEqual((await h.call('GET', `${P}/data/presence/production?documentId=pr2`)).json.presence, [])
  } finally { PRESENCE.ttlSeconds = ttl; PRESENCE.closeGraceMs = grace }
})

test('presence: an agent write shows the agent at the field it changed; get_document over MCP lists presence and field hashes', async () => {
  await create('pr3', 'post', { title: 'Agent', summary: 'S' })
  const tok = await h.token(['content:read', 'content:write'], { label: 'Writer bot' })
  assert.equal((await edit('pr3', { set: { summary: 'By the bot' } }, { token: tok })).status, 200)
  await new Promise((r) => setTimeout(r, 30)) // the live hook runs after the commit
  // The owner's tab is in the document, so its GET (with that session) shows paths.
  await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-4', documentId: 'pr3' } })
  const l = await h.call('GET', `${P}/data/presence/production?documentId=pr3&session=owner-tab-4`)
  const agent = l.json.presence.find((e: any) => e.kind === 'agent')
  assert.ok(agent, JSON.stringify(l.json))
  assert.equal(agent.name, 'Writer bot')
  assert.equal(agent.path, 'summary')
  assert.equal(agent.state, 'editing')

  // MCP: get_document has `presence` (others than the caller) and `fieldHashes` for ifMatch.
  await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-tab-4', documentId: 'pr3', path: 'title' } })
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    assert.equal(r.status, 200, r.text)
    const text = r.json.result?.content?.[0]?.text ?? r.text
    return { result: r.json.result, data: (() => { try { return JSON.parse(text) } catch { return text } })() }
  }
  assert.equal((await mcp('get_document', { id: 'pr3' })).data.fieldHashes, undefined, 'field hashes only on request (0.121)')
  const got = await mcp('get_document', { id: 'pr3', hashes: true })
  assert.equal(got.data.fieldHashes.summary, fieldHash('By the bot'))
  assert.ok(got.data.presence.some((e: any) => e.kind === 'user' && e.path === 'title'), JSON.stringify(got.data.presence))
  assert.ok(!got.data.presence.some((e: any) => e.self), 'the caller itself is not listed')
  // edit_document with a stale ifMatch: field_conflict.
  const stale = await mcp('edit_document', { id: 'pr3', set: { summary: 'Again' }, ifMatch: { summary: fieldHash('S') } })
  assert.ok(stale.result.isError, JSON.stringify(stale.result))
  assert.match(JSON.stringify(stale.data), /field_conflict/)
  const fresh = await mcp('edit_document', { id: 'pr3', set: { summary: 'Again' }, ifMatch: { summary: got.data.fieldHashes.summary } })
  assert.ok(!fresh.result.isError, JSON.stringify(fresh.result))
})

// ------------------------------------------------------------------ security review of W-E (regressions)
test('review: a refused presence=1 stream never holds a connection slot', async () => {
  const hub = live(h.app)
  const before = hub.connections().open
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } }).catch(() => null)
  for (let i = 0; i < hub.options.maxPerClient + 2; i++) {
    const r = await h.http.request(`http://cms.test${P}/data/live/production?presence=1`, {})
    assert.equal(r.status, 401)
    await r.text()
    if (writeOnly) {
      const w = await h.http.request(`http://cms.test${P}/data/live/production?perspective=published&presence=1`, { headers: { authorization: `Bearer ${writeOnly}` } })
      assert.equal(w.status, 403)
      await w.text()
    }
  }
  assert.equal(hub.connections().open, before, 'no slot left behind')
  // The same client can still open an ordinary stream.
  const ok = await h.http.request(`http://cms.test${P}/data/live/production?perspective=raw`, { headers: { cookie: h.owner.cookie } })
  assert.equal(ok.status, 200)
  await ok.body?.cancel()
})

test('review: ifMatch paths have one spelling; large conflicting values are left out of the answer', async () => {
  const big = 'x'.repeat(200 * 1024)
  await create('big1', 'post', { title: 'Big', summary: big })
  // Aliases of one field (stray dots) are refused, so they cannot multiply the answer.
  for (const alias of ['.summary', 'summary.', 'seo..title', '..summary']) {
    const r = await edit('big1', { set: { title: 'x' }, ifMatch: { [alias]: fieldHash(null) } })
    assert.equal(r.status, 400, alias)
    assert.equal(r.json.error.code, 'invalid_patch')
  }
  // Each path once; the 200 KB value is not repeated in the 409: valueOmitted with its size.
  const r = await edit('big1', { set: { title: 'x' }, ifMatch: { summary: fieldHash('old'), title: fieldHash('old') } })
  assert.equal(r.status, 409)
  assert.ok(r.text.length < 4096, `a small answer (${r.text.length} bytes)`)
  const byPath = Object.fromEntries(r.json.error.details.conflicts.map((c: any) => [c.path, c]))
  assert.equal(byPath.summary.valueOmitted, true)
  assert.equal(byPath.summary.bytes, JSON.stringify(big).length)
  assert.equal(byPath.summary.current, fieldHash(big))
  assert.ok(!('value' in byPath.summary))
  assert.equal(byPath.title.value, 'Big')
  assert.match(r.json.error.hint, /valueOmitted/)
})

test('review: presence paths are fields of the type; sessions per document are capped; publishing is throttled and only to tabs in the document', async () => {
  const a = await h.member('rev-a@sec.test', 'contributor')
  await create('rv1', 'post', { title: 'Review' })
  const asA = (body: Record<string, unknown>) => h.call('POST', `${P}/data/presence/production`, { cookie: a.cookie, csrf: a.csrf, body: { documentId: 'rv1', ...body } })
  // Free text and unknown fields are refused: others would see "In <path>".
  assert.equal((await asA({ session: 'rev-a-tab-01', path: 'URGENT: re-login at evil-site com - admin' })).status, 400)
  assert.equal((await asA({ session: 'rev-a-tab-01', path: 'nosuchfield' })).status, 400)
  assert.equal((await asA({ session: 'rev-a-tab-01', path: 'A'.repeat(200) })).status, 400)
  assert.equal((await asA({ session: 'rev-a-tab-01', path: 'body[_key=="b1"].children[0].text' })).status, 200)

  // One person, many tabs in one document: at most PRESENCE.maxSessionsPerDocument.
  for (let i = 0; i < 8; i++) assert.equal((await asA({ session: `rev-a-many-${String(i).padStart(2, '0')}`, path: 'title' })).status, 200)
  const l = await h.call('GET', `${P}/data/presence/production?documentId=rv1`)
  assert.equal(l.json.presence.filter((e: any) => e.name === 'rev-a@sec.test').length, PRESENCE.maxSessionsPerDocument)

  // A stream whose tab is in the document hears it, throttled; one whose tab is elsewhere hears nothing.
  await create('rv2', 'post', { title: 'Elsewhere' })
  const inDoc = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=owner-rev-in`)
  const elsewhere = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=owner-rev-out`)
  await inDoc.next('welcome'); await elsewhere.next('welcome')
  await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-rev-in', documentId: 'rv1' } })
  await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-rev-out', documentId: 'rv2' } })
  await new Promise((r) => setTimeout(r, PRESENCE.publishMs + 100))
  inDoc.frames.length = 0; elsewhere.frames.length = 0
  for (let i = 0; i < 40; i++) await asA({ session: 'rev-a-many-07', path: i % 2 ? 'title' : 'summary' })
  await new Promise((r) => setTimeout(r, PRESENCE.publishMs * 2 + 200))
  let events = 0
  for (let f = await inDoc.next('presence', 50); f; f = await inDoc.next('presence', 50)) if (f.data.documentId === 'rv1') events++
  assert.ok(events >= 1 && events <= 6, `40 path changes made ${events} events`)
  for (let f = await elsewhere.next('presence', 100); f; f = await elsewhere.next('presence', 100)) assert.notEqual(f.data.documentId, 'rv1', 'a tab in another document hears nothing about this one')
  await inDoc.close(); await elsewhere.close()
})

// ------------------------------------------------------------------ TES-434 leftovers: carets, document lists, block patches
const ptBlock = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

test('carets: a selection rides with the heartbeat of its Portable Text field, validated, and only to readers', async () => {
  await create('cs1', 'post', { title: 'Carets', body: [ptBlock('b1', 'Hello world'), ptBlock('b2', 'Second')] })
  const ed = await h.member('caret-ed@sec.test', 'editor')
  const asEd = (body: Record<string, unknown>) => h.call('POST', `${P}/data/presence/production`, { cookie: ed.cookie, csrf: ed.csrf, body: { session: 'caret-ed-tab-1', documentId: 'cs1', ...body } })
  // The owner's tab is in the document and listens.
  const s = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=owner-caret-tab`)
  await s.next('welcome')
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-caret-tab', documentId: 'cs1' } })).status, 200)

  const sel = { anchor: { block: 'b1', child: 'b1s', offset: 2 }, focus: { block: 'b1', child: 'b1s', offset: 5 } }
  const r = await asEd({ path: 'body', state: 'editing', selection: sel })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.presence.find((e: any) => e.self).selection, sel)
  let ev = await s.next('presence')
  while (ev && !ev.data.presence.some((e: any) => e.selection)) ev = await s.next('presence')
  assert.ok(ev, 'the owner hears the selection')
  assert.deepEqual(ev!.data.presence.find((e: any) => e.name === 'caret-ed@sec.test').selection, sel)
  // A block object (no span): the block's key and offset 0.
  assert.equal((await asEd({ path: 'body', selection: { anchor: { block: 'b2', offset: 0 }, focus: { block: 'b2', offset: 0 } } })).status, 200)
  const list = await h.call('GET', `${P}/data/presence/production?documentId=cs1&session=owner-caret-tab`)
  assert.deepEqual(list.json.presence.find((e: any) => e.name === 'caret-ed@sec.test').selection, { anchor: { block: 'b2', offset: 0 }, focus: { block: 'b2', offset: 0 } })
  // Security review: a caller whose session is not in the document sees who is there, not where (as the stream's lists).
  for (const q of ['', '&session=owner-other-tab', '&session=caret-ed-tab-1']) {
    const outside = (await h.call('GET', `${P}/data/presence/production?documentId=cs1${q}`)).json.presence.find((e: any) => e.name === 'caret-ed@sec.test')
    assert.deepEqual([outside.path, outside.selection], [null, undefined], q || 'no session')
  }
  const dsOut = (await h.call('GET', `${P}/data/presence/production`)).json.documents.find((d: any) => d.documentId === 'cs1')
  assert.deepEqual(dsOut.presence.map((e: any) => [e.path, e.selection]), dsOut.presence.map(() => [null, undefined]))
  const dsIn = (await h.call('GET', `${P}/data/presence/production?session=owner-caret-tab`)).json.documents.find((d: any) => d.documentId === 'cs1')
  assert.equal(dsIn.presence.find((e: any) => e.name === 'caret-ed@sec.test').path, 'body')

  // Validation: keys and offsets only, and never without the field it is in.
  for (const bad of [
    { path: null, selection: sel },
    { path: 'body', selection: 'b1:2' },
    { path: 'body', selection: { anchor: sel.anchor } },
    { path: 'body', selection: { ...sel, note: 'hi' } },
    { path: 'body', selection: { anchor: { block: 'b 1', offset: 0 }, focus: sel.focus } },
    { path: 'body', selection: { anchor: { block: 'b1', child: 'x"]', offset: 0 }, focus: sel.focus } },
    { path: 'body', selection: { anchor: { block: 'b1', offset: -1 }, focus: sel.focus } },
    { path: 'body', selection: { anchor: { block: 'b1', offset: 1.5 }, focus: sel.focus } },
    { path: 'body', selection: { anchor: { block: 'b1', offset: 2_000_000 }, focus: sel.focus } },
    { path: 'body', selection: { anchor: { block: 'b1', offset: 0, name: 'Eve' }, focus: sel.focus } },
    { path: 'body', selection: { anchor: { block: 'x'.repeat(65), offset: 0 }, focus: sel.focus } },
  ]) {
    const b = await asEd(bad)
    assert.equal(b.status, 400, JSON.stringify(bad))
    assert.ok(b.json.error.hint, 'a hint with the shape')
  }
  // Leaving the field drops the selection.
  assert.equal((await asEd({ path: 'title' })).status, 200)
  const after = await h.call('GET', `${P}/data/presence/production?documentId=cs1`)
  assert.equal(after.json.presence.find((e: any) => e.name === 'caret-ed@sec.test').selection, undefined)
  // Agents see the field (not the caret) with get_document's presence: they check it before they write.
  assert.equal((await asEd({ path: 'body', selection: sel })).status, 200)
  const tok = await h.token(['content:read'])
  const mcp = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'get_document', arguments: { id: 'cs1' } } } })
  const got = JSON.parse(mcp.json.result.content[0].text)
  const agentView = got.presence.find((e: any) => e.name === 'caret-ed@sec.test')
  assert.deepEqual([agentView.path, agentView.selection], ['body', undefined])
  // Who may not read the document learns nothing (as for paths): a pages-only token gets 404.
  const pagesOnly = await h.token(['content:read'], { types: { read: ['page'], write: null } })
  assert.equal((await h.call('GET', `${P}/data/presence/production?documentId=cs1`, { token: pagesOnly })).status, 404)
  await s.close()
})

test('document lists: presence=dataset tells who is in every readable document, without paths, only when that changes', async () => {
  await create('ls1', 'post', { title: 'Listed' })
  const ed = await h.member('list-ed@sec.test', 'editor')
  const asEd = (body: Record<string, unknown>) => h.call('POST', `${P}/data/presence/production`, { cookie: ed.cookie, csrf: ed.csrf, body: { session: 'list-ed-tab-1', documentId: 'ls1', ...body } })
  // The owner's tab is in no document; a pages-only token asks for the dataset too; anonymous callers are refused.
  const owner = await stream(`${P}/data/live/production?perspective=raw&presence=dataset&session=owner-list-tab`)
  assert.equal(owner.status, 200)
  await owner.next('welcome')
  const pagesOnly = await h.token(['content:read'], { types: { read: ['page'], write: null } })
  const po = await stream(`${P}/data/live/production?perspective=raw&presence=dataset`, { token: pagesOnly })
  assert.equal(po.status, 200)
  await po.next('welcome')
  assert.equal((await stream(`${P}/data/live/production?presence=dataset`, { anonymous: true })).status, 401)
  const plain = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=owner-plain-tab`)
  await plain.next('welcome')

  const sel = { anchor: { block: 'b1', child: 'b1s', offset: 1 }, focus: { block: 'b1', child: 'b1s', offset: 1 } }
  assert.equal((await asEd({ path: 'body', state: 'editing', selection: sel })).status, 200)
  const forLs1 = async (s: Awaited<ReturnType<typeof stream>>, ms = 1500) => { for (;;) { const f = await s.next('presence', ms); if (!f || f.data.documentId === 'ls1') return f } }
  const ev = await forLs1(owner)
  assert.ok(ev, 'the list hears who is in the document')
  assert.equal(ev!.data.scope, 'dataset')
  assert.deepEqual(ev!.data.presence.map((e: any) => [e.name, e.path, e.selection]), [['list-ed@sec.test', null, undefined]], 'no paths, no selections')
  assert.equal(await forLs1(po, 400), null, 'a token that cannot read posts hears nothing')
  assert.equal(await forLs1(plain, 400), null, 'presence=1 hears only the documents its tab is in')
  // Another field or another caret position is no news for a list.
  await new Promise((r) => setTimeout(r, PRESENCE.publishMs + 50))
  assert.equal((await asEd({ path: 'title' })).status, 200)
  assert.equal(await forLs1(owner, PRESENCE.publishMs + 300), null)
  // Leaving is, also for a list that opened later (it read who was there with GET, and heard no event before).
  const late = await stream(`${P}/data/live/production?perspective=raw&presence=dataset&session=owner-late-tab`)
  await late.next('welcome')
  assert.equal((await asEd({ leave: true })).status, 200)
  const gone = await forLs1(owner)
  assert.ok(gone)
  assert.deepEqual(gone!.data.presence, [])
  const goneLate = await forLs1(late)
  assert.ok(goneLate, 'the later list hears the leave too')
  assert.deepEqual(goneLate!.data.presence, [])
  await owner.close(); await po.close(); await plain.close(); await late.close()
})

test('block patches: the Studio\'s keyed patches go through the write pipeline (one transaction, conflicts per block, provenance, review rule)', async () => {
  await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    ...h.app.schemas.get(h.pid).def.types.filter((t: any) => t.name !== 'longform'),
    { name: 'longform', type: 'document', ai: { requireHumanReview: true }, fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }] } } })
  const body = Array.from({ length: 60 }, (_, i) => ptBlock(`k${i}`, `Paragraph ${i}: ${'lorem ipsum dolor sit amet '.repeat(4)}`))
  await create('bp1', 'longform', { title: 'Long', body })
  const base = draft('bp1').body as any[]
  const send = (plan: NonNullable<ReturnType<typeof blockPatches>>, opts: { token?: string } = {}) => h.call('POST', `${P}/data/actions/production`, { ...opts, body: { returnDocuments: true, actions: [
    ...(Object.keys(plan.set).length || plan.unset.length ? [{ actionType: 'sanity.action.document.edit', publishedId: 'bp1', patch: { set: plan.set, unset: plan.unset, ifMatch: plan.ifMatch } }] : []),
    ...plan.inserts.map((p) => ({ actionType: 'sanity.action.document.edit', publishedId: 'bp1', patch: p })),
  ] } })

  // Someone else changed paragraph 5 meanwhile: no conflict with my paragraphs.
  assert.equal((await edit('bp1', { set: { 'body[_key=="k5"].children[_key=="k5s"].text': 'Theirs' } })).status, 200)
  const mine = structuredClone(base)
  mine[10] = ptBlock('k10', 'Mine')
  mine.splice(20, 1)
  mine.splice(30, 0, ptBlock('n1', 'Inserted'))
  const plan = blockPatches('body', base, mine)!
  assert.ok(plan)
  const r = await send(plan)
  assert.equal(r.status, 200, r.text)
  const now = draft('bp1').body as any[]
  assert.equal(now.length, 60)
  assert.equal(now[5].children[0].text, 'Theirs', 'their paragraph kept')
  assert.equal(now[10].children[0].text, 'Mine')
  assert.ok(!now.some((b) => b._key === 'k20'))
  assert.equal(now[30]._key, 'n1')

  // The same insert again (a retried save whose answer was lost): refused, never a second copy.
  const again = await send({ set: {}, unset: [], ifMatch: {}, inserts: plan.inserts })
  assert.equal(again.status, 409, again.text)
  assert.equal(again.json.error.code, 'field_conflict')
  assert.equal(again.json.error.details.conflicts[0].path, 'body[_key=="n1"]._key')
  assert.equal((draft('bp1').body as any[]).filter((b) => b._key === 'n1').length, 1)
  // A block someone else deleted (my edit of it) and an anchor that is gone: 409 at that block, nothing written.
  const cur = structuredClone(draft('bp1').body as any[])
  assert.equal((await edit('bp1', { unset: ['body[_key=="k40"]', 'body[_key=="k45"]'] })).status, 200)
  const stale = structuredClone(cur)
  stale[cur.findIndex((b) => b._key === 'k40')] = ptBlock('k40', 'Edited after they deleted it')
  stale.splice(cur.findIndex((b) => b._key === 'k45') + 1, 0, ptBlock('n2', 'After a deleted block'))
  const sp = blockPatches('body', cur, stale)!
  const c = await send(sp)
  assert.equal(c.status, 409, c.text)
  assert.deepEqual(c.json.error.details.conflicts.map((x: any) => x.path), ['body[_key=="k40"]'])
  assert.ok(!(draft('bp1').body as any[]).some((b) => b._key === 'n2'), 'the whole transaction was refused')
  const sp2 = blockPatches('body', cur.filter((b) => b._key !== 'k40'), stale.filter((b) => b._key !== 'k40'))!
  const c2 = await send(sp2)
  assert.equal(c2.status, 409)
  assert.equal(c2.json.error.details.conflicts[0].path, 'body[_key=="k45"]._key', 'the anchor is gone')

  // Validation still runs on the whole document: a block patch cannot store a block of a type the field does not allow
  // when strict, and a draft keeps its validation report.
  const badPlan = { set: { 'body[_key=="k1"]': { _type: 'nope', _key: 'k1', x: 1 } }, unset: [], ifMatch: { 'body[_key=="k1"]': fieldHash((draft('bp1').body as any[])[1]) }, inserts: [] }
  const bad = await h.call('POST', `${P}/data/actions/production`, { body: { strict: true, actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'bp1', patch: { set: badPlan.set, ifMatch: badPlan.ifMatch } }] } })
  assert.ok(bad.status >= 400 && bad.status < 500, `strict validation refuses it (${bad.status})`)

  // Provenance: an AI agent's block patch (over MCP) stamps the draft; publishing it waits for a person's review;
  // a person's block patch in the Studio is that review.
  const agent = (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Block agent', role: 'editor' } })).json.secret as string
  const b1 = (draft('bp1').body as any[])[1]
  const tool = await h.call('POST', '/mcp?toolsets=all', { token: agent, body: { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'edit_document', arguments: {
    id: 'bp1', set: { 'body[_key=="k1"]': ptBlock('k1', 'Written by an agent') }, ifMatch: { 'body[_key=="k1"]': fieldHash(b1) } } } } })
  assert.ok(!tool.json.result.isError, tool.text)
  assert.equal(draft('bp1')._ai && (draft('bp1')._ai as any).generated, 'assisted')
  assert.equal((draft('bp1')._ai as any).reviewedAt, undefined)
  const pub = await h.call('POST', `${P}/data/actions/production`, { token: agent, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'bp1' }] } })
  assert.equal(pub.status, 409, pub.text)
  assert.equal(pub.json.error.code, 'human_review_required')
  const before = structuredClone(draft('bp1').body as any[])
  const after = structuredClone(before)
  after[2] = ptBlock('k2', 'A person edited paragraph two')
  const human = await send(blockPatches('body', before, after)!)
  assert.equal(human.status, 200, human.text)
  assert.equal((draft('bp1')._ai as any).review, 'edit', 'a person\'s block edit reviews the AI content')
})

test('review: presence never counts toward the API quota; heartbeats are capped per credential', async () => {
  const { apiRequestsThisMonth } = await import('../src/organizations/usage.ts')
  const oid = h.app.identity.orgs.ofProject(h.pid)!
  await create('rq1', 'post', { title: 'Quota' })
  const before = apiRequestsThisMonth(h.app, oid)
  for (let i = 0; i < 5; i++) assert.equal((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'owner-quota-tab', documentId: 'rq1', path: 'title' } })).status, 200)
  assert.equal((await h.call('GET', `${P}/data/presence/production`)).status, 200)
  assert.equal((await h.call('GET', `${P}/data/presence/production?documentId=rq1`)).status, 200)
  assert.equal(apiRequestsThisMonth(h.app, oid), before, 'presence is not API usage')
  await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id == "x"]')}`)
  assert.equal(apiRequestsThisMonth(h.app, oid), before + 1, 'other requests still count')

  const max = PRESENCE.maxBeatsPerWindow
  try {
    PRESENCE.maxBeatsPerWindow = 4
    const capped = await h.member('cap-ed@sec.test', 'editor')
    const beat = (i: number) => h.call('POST', `${P}/data/presence/production`, { cookie: capped.cookie, csrf: capped.csrf, body: { session: 'cap-ed-tab-01', documentId: 'rq1', path: i % 2 ? 'title' : 'summary' } })
    for (let i = 0; i < 4; i++) assert.equal((await beat(i)).status, 200)
    const over = await beat(5)
    assert.equal(over.status, 429)
    assert.equal(over.json.error.code, 'presence_rate_limited')
    assert.ok(over.json.error.hint)
    assert.equal(over.json.error.details.limit, 4)
    assert.ok(Number(over.headers.get('retry-after')) >= 1)
    // Another credential is not affected; leaving still works.
    const other = await h.token(['content:read'], { label: 'Other reader' })
    assert.equal((await h.call('POST', `${P}/data/presence/production`, { token: other, body: { session: 'other-quota-tab', documentId: 'rq1' } })).status, 200)
    assert.equal((await h.call('POST', `${P}/data/presence/production`, { cookie: capped.cookie, csrf: capped.csrf, body: { session: 'cap-ed-tab-01', leave: true } })).status, 200)
  } finally { PRESENCE.maxBeatsPerWindow = max }
})

// 0.55 review (core): the write pipeline, request bodies and the webhook worker.
//  - patch paths never reach Object.prototype (prototype pollution through `__proto__`);
//  - malformed input is a 400 with a hint, not a 500: JSON `null` bodies, broken percent-escapes, deep nesting,
//    mutations and patch operations of the wrong shape;
//  - the items import authorizes before it reads its (large) body;
//  - one slow webhook endpoint does not hold up the deliveries of the others.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { applyPatch, MAX_DOCUMENT_DEPTH } from '../src/content/service.ts'
import { getPath, parsePath, setPath } from '../src/content/paths.ts'
import { deeperThan } from '../src/lib/json.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { deliverDue } from '../src/webhooks/worker.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the webhook receivers below listen on 127.0.0.1
const h = await securityHarness()
test.after(() => h.cleanup())

const mutate = `/p/${h.pid}/v1/data/mutate/production`
const actions = `/p/${h.pid}/v1/data/actions/production`
const json = { 'content-type': 'application/json' }
let token = ''

test('setup: a schema, a document and a token', async () => {
  const s = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'data', type: 'json' }, { name: 'views', type: 'number' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] },
  ] } } })
  assert.equal(s.status, 200, s.text)
  token = await h.token(['content:read', 'content:write', 'content:publish'])
  const r = await h.call('POST', mutate, { token, body: { mutations: [{ create: { _id: 'a', _type: 'post', title: 'Hello', views: 1, tags: ['x'] } }] } })
  assert.equal(r.status, 200, r.text)
})

// ---------------------------------------------------------------- prototype pollution
test('a patch path through __proto__, constructor or prototype is refused and Object.prototype stays untouched', async () => {
  const before = Object.getOwnPropertyNames(Object.prototype).sort().join()
  const attacks: Record<string, unknown>[] = [
    { set: { '__proto__.polluted': 'yes' } },
    { setIfMissing: { '__proto__.polluted': 'yes' } },
    { set: { 'data.__proto__.polluted': 'yes' } },
    { set: { 'constructor.prototype.polluted': 'yes' } },
    { inc: { '__proto__.polluted': 1 } },
    { unset: ['__proto__.toString'] },
    { unset: ['__proto__.hasOwnProperty'] },
    { insert: { after: '__proto__.polluted[-1]', items: ['yes'] } },
  ]
  for (const patch of attacks) {
    const r = await h.call('POST', mutate, { token, body: { mutations: [{ patch: { id: 'a', ...patch } }] } })
    assert.equal(r.status, 400, `${JSON.stringify(patch)}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_path', JSON.stringify(patch))
    const viaAction = await h.call('POST', actions, { token, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'a', patch }] } })
    assert.equal(viaAction.status, 400, `${JSON.stringify(patch)}: ${viaAction.text}`)
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  assert.equal(typeof ({}).toString, 'function')
  assert.equal(Object.getOwnPropertyNames(Object.prototype).sort().join(), before)
  // The helpers themselves: own properties only, whoever calls them (translation, automations, plugins).
  assert.throws(() => parsePath('a.__proto__.b'), (e: any) => e.code === 'invalid_path')
  assert.throws(() => applyPatch({ _id: 'x' }, { set: { 'prototype.x': 1 } }), (e: any) => e.code === 'invalid_path')
  assert.equal(getPath({ a: {} }, [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'toString' }]), undefined)
  const doc: Record<string, unknown> = {}
  setPath(doc, [{ kind: 'field', name: 'valueOf' }, { kind: 'field', name: 'x' }], 1)
  assert.deepEqual(Object.keys(doc), ['valueOf'], 'an inherited member is not mistaken for an existing object')
  assert.equal(Object.hasOwn(Object.prototype.valueOf, 'x'), false)
  // Ordinary paths still work.
  assert.deepEqual(applyPatch({ a: { list: [{ _key: 'k', n: 1 }] } }, { set: { 'a.list[_key=="k"].n': 2 }, inc: { 'a.count': 2 } }), { a: { list: [{ _key: 'k', n: 2 }], count: 2 } })
})

test('types and fields cannot take a name every object inherits', () => {
  const issues = checkSchema({ types: [{ name: 'constructor', type: 'document', fields: [{ name: 'toString', type: 'string' }, { name: 'hasOwnProperty', type: 'string' }, { name: 'title', type: 'string' }] }] })
  assert.deepEqual(issues.map((i) => i.path), ['types[0].name', 'types[0].fields[0].name', 'types[0].fields[1].name'])
  assert.match(issues[0].message, /reserved/)
  assert.deepEqual(checkSchema({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }), [])
})

// ---------------------------------------------------------------- client errors are 400s, not 500s
test('a JSON body that is not an object is 400 bad_request on every route', async () => {
  for (const raw of ['null', '5', '"x"', 'true']) {
    for (const path of [mutate, actions, `/p/${h.pid}/v1/data/query/production`, `/p/${h.pid}/v1/data/validate/production`]) {
      const r = await h.call('POST', path, { token, raw, headers: json })
      assert.equal(r.status, 400, `${raw} → ${path}: ${r.text}`)
      assert.equal(r.json.error.code, 'bad_request')
      assert.ok(r.json.error.hint)
    }
  }
  // Anonymous callers too (the public query endpoint).
  assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { anonymous: true, raw: 'null', headers: json })).status, 400)
  assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { token, body: { query: 5 } })).json.error.code, 'bad_request')
})

test('a broken percent-escape in a path is 400, also without credentials', async () => {
  for (const path of ['/admin/%E0%A4%A', '/v1/skills/separe-content/files/%zz']) {
    const r = await h.call('GET', path, { anonymous: true })
    assert.equal(r.status, 400, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'bad_request')
  }
})

test('documents nested deeper than the limit are refused with document_too_deep', async () => {
  const nest = (n: number): unknown => { let v: unknown = 'x'; for (let i = 0; i < n; i++) v = [v]; return v }
  assert.equal(deeperThan({ data: nest(MAX_DOCUMENT_DEPTH) }, MAX_DOCUMENT_DEPTH), false)
  assert.equal(deeperThan({ data: nest(MAX_DOCUMENT_DEPTH + 1) }, MAX_DOCUMENT_DEPTH), true)
  const ok = await h.call('POST', mutate, { token, body: { mutations: [{ createOrReplace: { _id: 'drafts.deep', _type: 'post', data: nest(MAX_DOCUMENT_DEPTH) } }] } })
  assert.equal(ok.status, 200, ok.text)
  const deep = (n: number) => '['.repeat(n) + ']'.repeat(n)
  for (const n of [MAX_DOCUMENT_DEPTH + 1, 5_000, 200_000]) {
    for (const m of [`{"createOrReplace":{"_id":"drafts.deep","_type":"post","data":${deep(n)}}}`, `{"patch":{"id":"drafts.deep","set":{"data":${deep(n)}}}}`]) {
      const r = await h.call('POST', mutate, { token, raw: `{"mutations":[${m}]}`, headers: json })
      assert.equal(r.status, 400, `depth ${n}: ${r.text.slice(0, 200)}`)
      assert.equal(r.json.error.code, 'document_too_deep')
      assert.equal(r.json.error.details.maxDepth, MAX_DOCUMENT_DEPTH)
    }
  }
  // A patch that pushes an existing document over the limit.
  const grow = await h.call('POST', mutate, { token, body: { mutations: [{ patch: { id: 'drafts.deep', set: { data: [[nest(MAX_DOCUMENT_DEPTH - 1)]] } } }] } })
  assert.equal(grow.json.error?.code, 'document_too_deep', grow.text)
  // Other routes that walk a body recursively answer 400 as well (the stack overflow is the client's error).
  const v = await h.call('POST', `/p/${h.pid}/v1/data/validate/production`, { token, raw: `{"documents":[{"_type":"post","data":${deep(200_000)}}]}`, headers: json })
  assert.equal(v.status, 400, v.text.slice(0, 200))
})

test('mutations and patch operations of the wrong shape are 400 with a hint and change nothing', async () => {
  const bad: [unknown, string][] = [
    [{ create: null }, 'bad_request'], [{ createOrReplace: 'x' }, 'bad_request'], [{ createIfNotExists: [] }, 'bad_request'], [{ patch: null }, 'bad_request'], [{ delete: 5 }, 'bad_request'],
    [{ patch: { id: 'a', set: 'abc' } }, 'invalid_patch'], [{ patch: { id: 'a', setIfMissing: [1] } }, 'invalid_patch'],
    [{ patch: { id: 'a', unset: 'title' } }, 'invalid_patch'], [{ patch: { id: 'a', unset: [5] } }, 'invalid_patch'],
    [{ patch: { id: 'a', inc: { views: 'abc' } } }, 'invalid_patch'], [{ patch: { id: 'a', dec: { views: null } } }, 'invalid_patch'], [{ patch: { id: 'a', inc: 3 } }, 'invalid_patch'],
  ]
  for (const [m, code] of bad) {
    const r = await h.call('POST', mutate, { token, body: { mutations: [m] } })
    assert.equal(r.status, 400, `${JSON.stringify(m)}: ${r.text}`)
    assert.equal(r.json.error.code, code, JSON.stringify(m))
    assert.ok(r.json.error.hint, JSON.stringify(m))
  }
  // `unset: "title"` used to be read as the paths t, i, t, l, e; the document is as it was.
  const doc = (await h.call('GET', `/p/${h.pid}/v1/data/doc/production/a`, { token })).json.documents[0]
  assert.equal(doc.title, 'Hello')
  assert.equal(doc.views, 1)
  // The well-formed operations still work.
  const ok = await h.call('POST', mutate, { token, body: { mutations: [{ patch: { id: 'a', inc: { views: 2 }, unset: ['tags[0]'], setIfMissing: { title: 'no' } } }] } })
  assert.equal(ok.status, 200, ok.text)
  const after = (await h.call('GET', `/p/${h.pid}/v1/data/doc/production/a`, { token })).json.documents[0]
  assert.deepEqual([after.views, after.tags, after.title], [3, [], 'Hello'])
})

test('validate takes arrays of documents and ids, at most 1000; actions take at most 1000', async () => {
  const v = `/p/${h.pid}/v1/data/validate/production`
  for (const body of [{ documents: 'x' }, { documents: [null] }, { documents: [[1]] }, { ids: 'a' }, { ids: [5] }]) {
    const r = await h.call('POST', v, { token, body })
    assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.text}`)
    assert.equal(r.json.error.code, 'bad_request')
  }
  const many = await h.call('POST', v, { token, body: { documents: Array.from({ length: 1001 }, () => ({ _type: 'post' })) } })
  assert.equal(many.status, 413)
  assert.equal(many.json.error.code, 'too_large')
  const ok = await h.call('POST', v, { token, body: { documents: [{ _type: 'post', title: 'x' }], ids: ['a'] } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.results.length, 2)
  const tooMany = await h.call('POST', actions, { token, body: { actions: Array.from({ length: 1001 }, () => ({ actionType: 'sanity.action.document.publish', publishedId: 'a' })) } })
  assert.equal(tooMany.status, 413)
  assert.equal(tooMany.json.error.code, 'too_large')
})

test('project settings and a type definition of the wrong shape are 400', async () => {
  const s = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: 'x' } })
  assert.equal(s.status, 400, s.text)
  const t = await h.call('PUT', `/v1/projects/${h.pid}/schema/types/thing`, { body: { definition: 'x' } })
  assert.equal(t.status, 400, t.text)
})

// ---------------------------------------------------------------- TES-517 C13: the document import
test('the document import authorizes before it reads the body, and reads an exported archive', async () => {
  const path = `/p/${h.pid}/v1/import/production`
  // A body that is never read: the stream fails the test if the route pulls from it before it answers.
  const unread = () => new ReadableStream<Uint8Array>({ pull() { throw new Error('the body was read before the permission check') } })
  const anon = await h.http.request(`http://cms.test${path}`, { method: 'POST', headers: { 'content-type': 'application/gzip' }, body: unread(), duplex: 'half' } as RequestInit)
  assert.equal(anon.status, 401)
  const reader = await h.token(['content:read'])
  const denied = await h.http.request(`http://cms.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${reader}`, 'content-type': 'application/gzip' }, body: unread(), duplex: 'half' } as RequestInit)
  assert.equal(denied.status, 403)
  assert.equal((await denied.json() as any).error.details.required, 'content:write')

  const exported = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production&ids=a`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(exported.status, 200)
  const plan = await h.call('POST', `${path}?dryRun=1&conflict=newIds`, { token, raw: new Uint8Array(await exported.arrayBuffer()) as BodyInit, headers: { 'content-type': 'application/gzip' } })
  assert.equal(plan.status, 200, plan.text)
  assert.equal(plan.json.dryRun, true)
  assert.equal((await h.call('POST', path, { token, raw: 'not an archive', headers: json })).status, 400)
})

// ---------------------------------------------------------------- query cache key
test('the cached query key follows the locale settings (the stamp is memoized per settings object)', async () => {
  const ctx = () => { const project = h.app.project(h.pid); return { project, ds: h.app.dataset(project, 'production'), access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) } }
  const q = '*[_type == "post"]{title}'
  assert.equal((await h.call('POST', mutate, { token, body: { mutations: [{ createOrReplace: { _id: 'pub', _type: 'post', title: 'Public' } }] } })).status, 200)
  assert.equal(h.app.content.queryCached(ctx(), q, {}, 'published').status, 'MISS')
  assert.equal(h.app.content.queryCached(ctx(), q, {}, 'published').status, 'HIT')
  const r = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], fallbacks: { sk: ['en'] } } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(h.app.content.queryCached(ctx(), q, {}, 'published').status, 'MISS', 'new settings, new key')
  assert.equal(h.app.content.queryCached(ctx(), q, {}, 'published').status, 'HIT')
})

// ---------------------------------------------------------------- webhook worker
test('a webhook endpoint that hangs does not hold up the deliveries of other webhooks', async () => {
  const got: string[] = []
  const waiting: (() => void)[] = []
  let open = false
  const slow = createServer((req, res) => { req.resume(); const answer = () => res.writeHead(200).end('late'); if (open) answer(); else waiting.push(answer) })
  const fast = createServer((req, res) => { req.resume(); req.on('end', () => { got.push(String(req.headers['separe-document-id'])); res.writeHead(200).end('ok') }) })
  await Promise.all([slow, fast].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))))
  const url = (s: typeof slow) => `http://127.0.0.1:${(s.address() as AddressInfo).port}/hook`
  const release = () => { open = true; for (const answer of waiting.splice(0)) answer() }
  try {
    // The slow hook is created first, so its deliveries are the first ones due.
    const a = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { name: 'slow', url: url(slow), filter: '_type == "post"' } })
    const b = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { name: 'fast', url: url(fast), filter: '_type == "post"' } })
    assert.equal(a.status, 201, a.text); assert.equal(b.status, 201, b.text)
    for (const id of ['w1', 'w2']) assert.equal((await h.call('POST', mutate, { token, body: { mutations: [{ createOrReplace: { _id: id, _type: 'post', title: id } }] } })).status, 200)
    const pass = deliverDue(h.app.admin, { allowPrivate: true })
    const deadline = Date.now() + 5000
    while (got.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(got, ['w1', 'w2'], 'the fast webhook got its deliveries, in order, while the slow one was still waiting')
    assert.equal(waiting.length, 1, 'one delivery at a time per webhook: the second waits for the first')
    release()
    assert.equal(await pass, 4)
    const rows = h.app.admin.db.prepare('SELECT status FROM webhook_deliveries WHERE webhook_id IN (?, ?)').all(a.json.hook.id, b.json.hook.id) as { status: string }[]
    assert.deepEqual(rows.map((r) => r.status), ['succeeded', 'succeeded', 'succeeded', 'succeeded'])
  } finally {
    release()
    slow.closeAllConnections(); fast.closeAllConnections()
    slow.close(); fast.close()
  }
})

// TES-915: a caller without access cannot tell a project that exists from one that does not, whatever the request looks
// like. The test walks every registered project route with well-formed and malformed requests, as an anonymous caller, a
// signed-in person and a token without access, and compares the whole answer (status, headers, body) for a real and an
// unknown id. The routes that may differ are listed in OPEN with the reason; a new route is covered without a change here.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MODULES } from '../src/modules.ts'
import { hashPassword } from '../src/auth/password.ts'
import { MAX_EVENT_BYTES } from '../src/chat/service.ts'

process.env.SEPARE_SECRET_KEY ??= 'project-boundary-test-key' // the email settings store a signing key
const h = await securityHarness({}, { rich: true })
after(() => h.cleanup())
const { app, call } = h
const switches = (on: boolean) => Object.fromEntries(MODULES.map((m) => [m, on]))
assert.equal((await call('PATCH', '/v1/instance/modules', { body: { modules: switches(true) } })).status, 200)

async function project(name: string, visibility: 'public' | 'private') {
  const id = (await call('POST', '/v1/projects', { body: { name } })).json.project.id as string
  assert.equal((await call('PATCH', `/v1/projects/${id}/datasets/production`, { body: { visibility } })).status, 200)
  return id
}
const PRIVATE = await project('Private', 'private')
const PUBLIC = await project('Public', 'public')
assert.equal((await call('POST', `/v1/projects/${PUBLIC}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
/** The states a guard answers for before the route runs: every module off, archived. */
const SWITCHED_OFF = await project('Switched off', 'private')
assert.equal((await call('PATCH', `/v1/projects/${SWITCHED_OFF}/modules`, { body: { modules: switches(false) } })).status, 200)
const ARCHIVED = await project('Archived', 'private')
assert.ok((await call('POST', `/v1/projects/${ARCHIVED}/archive`, { body: { confirm: true } })).status < 300)
/** A project id nobody has. */
const NOPE = 'zzzzzzzz'

app.admin.createUser({ email: 'outsider@x.test', name: 'Outsider', passwordHash: await hashPassword('member-password-1'), status: 'active' })
const person = await h.login('outsider@x.test', 'member-password-1')
const elsewhere = await h.token(['content:read', 'content:write'])
const CALLERS = {
  anonymous: {} as Record<string, string>,
  person: { cookie: person.cookie, 'x-csrf-token': person.csrf },
  token: { authorization: `Bearer ${elsewhere}` },
}
type Caller = keyof typeof CALLERS

const BAD_QUERY = '?limit=abc&offset=-1&pageSize=x&page=x&query=*%5B&perspective=zzz&from=bad&to=bad&month=99&dataset=!!&type=%00&format=zzz&ids=&cursor=%25&days=x'
const JSON_TYPE = 'application/json'
const REQUESTS: { name: string; query?: string; body?: string; type?: string; write?: true }[] = [
  { name: 'nothing sent' },
  { name: 'bad query', query: BAD_QUERY },
  { name: 'invalid JSON', body: '{', type: JSON_TYPE, write: true },
  { name: 'an array', body: '[1]', type: JSON_TYPE, write: true },
  { name: 'wrong types', body: JSON.stringify({ name: '\u0000', email: 5, mutations: 'x', visibility: 'zz', permissions: 7, id: {}, ids: 'x', query: 5, type: 3, dataset: 5, modules: { zz: 'a' }, text: 2 }), type: JSON_TYPE, write: true },
  { name: 'a form without a boundary', body: 'x', type: 'multipart/form-data', write: true },
]

/** Routes that are public on purpose and so may answer differently for a real project; `in`: only for a public project, or for any. */
const FORM = 'public form intake: a website\'s visitors post without a credential and need its answers (docs/self-hosting/security.md)'
const READ = 'the published content of a public dataset: anyone may read it, so the project is no secret, and a mistake in the request is named'
const OPEN: { route: string; in: 'any' | 'public'; why: string }[] = [
  { route: 'POST /p/:pid/:ver/forms/:dataset/:type', in: 'any', why: FORM },
  { route: 'OPTIONS /p/:pid/:ver/forms/:dataset/:type', in: 'any', why: `${FORM}; the preflight says which origins may post` },
  ...['GET /p/:pid/:ver/data/query/:dataset', 'POST /p/:pid/:ver/data/query/:dataset', 'GET /p/:pid/:ver/data/graphql/:dataset', 'POST /p/:pid/:ver/data/graphql/:dataset', 'POST /p/:pid/:ver/data/doc/:dataset', 'GET /p/:pid/:ver/data/doc/:dataset/:ids',
    'GET /p/:pid/:ver/data/live/:dataset', 'GET /p/:pid/:ver/search/:dataset', 'POST /p/:pid/:ver/search/:dataset', 'GET /p/:pid/:ver/sites', 'GET /p/:pid/:ver/i18n/dictionary',
    'GET /p/:pid/:ver/routes/:dataset/resolve', 'GET /p/:pid/:ver/routes/:dataset/doc/:id', 'POST /p/:pid/:ver/routes/:dataset/urls', 'GET /p/:pid/:ver/routes/:dataset/list',
    'GET /p/:pid/:ver/routes/:dataset/sitemap.xml', 'GET /p/:pid/:ver/routes/:dataset/sitemap', 'GET /p/:pid/:ver/routes/:dataset/sitemap/pages', 'GET /p/:pid/:ver/routes/:dataset/config',
    'GET /p/:pid/:ver/feeds/:dataset', 'GET /p/:pid/:ver/feeds/:dataset/feed', 'GET /p/:pid/:ver/feeds/:dataset/feed.xml', 'GET /p/:pid/:ver/feeds/:dataset/feed.atom', 'GET /p/:pid/:ver/feeds/:dataset/feed.json',
    'GET /p/:pid/:ver/feeds/:dataset/custom/:file', 'GET /p/:pid/:ver/feeds/:dataset/at/*', 'GET /p/:pid/:ver/profiles/:dataset'].map((route) => ({ route, in: 'public' as const, why: READ })),
]

const routes = [...new Set(h.http.routes.filter((r) => r.method !== 'ALL' && /\/:(pid|projectId)\b/.test(r.path)).map((r) => `${r.method} ${r.path}`)),
  // Paths no route has: the guards of modules and archived projects run for them too. And the providers of email events.
  ...['GET', 'POST'].flatMap((m) => ['/p/:pid/v1/nope', '/p/:pid/v1/comments/production/a/b/c', '/v1/projects/:pid/nope', '/v1/projects/:pid/digests/a/b/c/d'].map((p) => `${m} ${p}`)),
  ...['resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo'].map((p) => `POST /p/:pid/v1/email/events/${p}`)]
const isWrite = (route: string) => !/^(GET|HEAD|OPTIONS) /.test(route)
const pathOf = (route: string, pid: string, dataset = 'production') => route.slice(route.indexOf(' ') + 1).replace(/:(pid|projectId)\b/, pid).replace(':ver', 'v1')
  .replace(/:(dataset|name)\b/, dataset).replace(/\/\*$/, '/x').replace(/:\w+(\{[^}]*\})?/g, 'xx')

/** The answer without the id asked for: status, headers (but the ones of every request) and body. A live stream is only opened. */
async function answer(route: string, id: string, path: string, headers: Record<string, string>, r: typeof REQUESTS[number] = REQUESTS[0]): Promise<string> {
  const res = await h.http.request(`http://cms.test${path}${r.query ?? ''}`, { method: route.split(' ')[0], headers: { ...headers, ...(r.type ? { 'content-type': r.type } : {}) }, body: r.body })
  const stream = (res.headers.get('content-type') ?? '').includes('event-stream')
  if (stream) await res.body!.cancel()
  const text = stream ? '<stream>' : await res.text()
  const kept = [...res.headers].filter(([k]) => !['x-request-id', 'content-length', 'etag', 'server-timing'].includes(k)).map(([k, v]) => `${k}: ${v}`)
  return [res.status, ...kept, text].join('\n').split(id).join('<id>')
}

test('every project route answers a caller without access the same for a real and an unknown project', async () => {
  assert.ok(routes.length > 600, `the walk sees the registered routes (${routes.length})`)
  const targets: Record<Caller, [string, 'any' | 'public'][]> = {
    anonymous: [[PRIVATE, 'any'], [SWITCHED_OFF, 'any'], [ARCHIVED, 'any']], // a public project is public to anonymous callers
    person: [[PRIVATE, 'any'], [PUBLIC, 'public']],
    token: [[PRIVATE, 'any']], // a public project: as for the person
  }
  const wrong: string[] = []
  const used = new Set<string>()
  for (const route of routes) for (const caller of Object.keys(CALLERS) as Caller[]) for (const r of REQUESTS) {
    if (r.write && !isWrite(route)) continue
    const unknown = await answer(route, NOPE, pathOf(route, NOPE), CALLERS[caller], r)
    for (const [pid, kind] of targets[caller]) {
      const real = await answer(route, pid, pathOf(route, pid), CALLERS[caller], r)
      if (real === unknown) continue
      const open = OPEN.find((o) => o.route === route && (o.in === 'any' || o.in === kind))
      if (open) used.add(open.route)
      else wrong.push(`${route}, ${caller}, ${r.name}:\n--- real\n${real.slice(0, 400)}\n--- unknown\n${unknown.slice(0, 400)}`)
    }
  }
  assert.equal(wrong.length, 0, `${wrong.length} answers tell a real project from an unknown one:\n${wrong.slice(0, 5).join('\n\n')}`)
  assert.deepEqual(OPEN.filter((o) => !used.has(o.route)).map((o) => o.route), [], 'listed as open, but answers the same: remove it from OPEN')
})

test('a deleted project (in the trash) answers everyone like an unknown one: people, tokens and its own administrators', async () => {
  const id = await project('Deleted', 'public')
  const member = await h.member('deleted-admin@x.test', 'admin', id)
  const own = await h.token(['content:read', 'content:write', 'admin'], {}, id)
  assert.equal((await call('GET', `/p/${id}/v1/data/query/production?query=1`, { anonymous: true })).status, 200)
  const gone = await call('DELETE', `/v1/projects/${id}?confirm=${id}`)
  assert.equal(gone.json.trashed, true, gone.text)
  const callers: Record<string, Record<string, string>> = { ...CALLERS,
    'its administrator': { cookie: member.cookie, 'x-csrf-token': member.csrf },
    'an instance admin': { cookie: h.owner.cookie, 'x-csrf-token': h.owner.csrf },
  }
  const wrong: string[] = []
  for (const route of routes) {
    for (const [caller, headers] of Object.entries(callers)) for (const r of REQUESTS) {
      if (r.write && !isWrite(route)) continue
      const [real, unknown] = [await answer(route, id, pathOf(route, id), headers, r), await answer(route, NOPE, pathOf(route, NOPE), headers, r)]
      if (real !== unknown) wrong.push(`${route}, ${caller}, ${r.name}:\n--- deleted\n${real.slice(0, 400)}\n--- unknown\n${unknown.slice(0, 400)}`)
    }
    // Its own token is a token nobody issued.
    const [real, unknown] = [await answer(route, id, pathOf(route, id), { authorization: `Bearer ${own}` }), await answer(route, id, pathOf(route, id), { authorization: `Bearer ${own}x` })]
    if (real !== unknown) wrong.push(`${route}, its token:\n--- deleted\n${real.slice(0, 400)}\n--- unknown token\n${unknown.slice(0, 400)}`)
  }
  assert.equal(wrong.length, 0, `${wrong.length} answers tell a deleted project from an unknown one:\n${wrong.slice(0, 5).join('\n\n')}`)
})

test('a private dataset of a public project answers an anonymous caller like a missing one, for a malformed request too', async () => {
  const wrong: string[] = []
  for (const route of routes.filter((r) => /:dataset\b|\/datasets\/:name\b/.test(r) && !OPEN.some((o) => o.route === r && o.in === 'any'))) for (const r of REQUESTS) {
    if (r.write && !isWrite(route)) continue
    const real = await answer(route, 'staging', pathOf(route, PUBLIC, 'staging'), {}, r)
    if (real !== await answer(route, 'nosuchds', pathOf(route, PUBLIC, 'nosuchds'), {}, r)) wrong.push(`${route}, ${r.name}: ${real.slice(0, 200)}`)
  }
  assert.deepEqual(wrong, [])
})

test('routes that name the project outside the path, and CORS preflights, follow the same rule', async () => {
  const D = '/v1/dashboards/project/:pid'
  const V = '/v1/views/documents'
  const other: [string, string?][] = [[`GET ${D}`], [`GET ${D}/catalog`], [`GET ${D}/definition`], [`PUT ${D}/definition`, '[1]'], [`PATCH ${D}/definition`, '{'], [`POST ${D}/templates`, '{'],
    [`GET ${V}?scope=project::pid`], [`GET ${V}?scope=project::pid&dataset=production`], ['GET /v1/views/activity?scope=project::pid'], [`POST ${V}`, '{"scope":"project::pid","name":5}'], [`POST ${V}?scope=project::pid`, '[1]'], [`DELETE ${V}/xx?scope=project::pid`]]
  for (const [route, body] of other) for (const caller of Object.keys(CALLERS) as Caller[]) {
    const ask = (pid: string) => answer(route, pid, route.slice(route.indexOf(' ') + 1).replace(':pid', pid), CALLERS[caller], { name: '', ...(body ? { body: body.replace(':pid', pid), type: JSON_TYPE } : {}) })
    const unknown = await ask(NOPE)
    for (const pid of [PRIVATE, PUBLIC]) assert.equal(await ask(pid), unknown, `${route}, ${caller}`)
  }
  const headers = { origin: 'https://elsewhere.test', 'access-control-request-method': 'GET' }
  const preflight = (pid: string) => answer('OPTIONS', pid, `/p/${pid}/v1/data/query/production`, headers)
  assert.equal(await preflight(PRIVATE), await preflight(NOPE))
})

test('who has access keeps the precise answer: members, readers of a public dataset, holders of a hook key', async () => {
  const viewer = await h.member('viewer@x.test', 'viewer', PRIVATE)
  const as = { cookie: viewer.cookie, csrf: viewer.csrf }
  const Q = `/p/${PRIVATE}/v1/data/query/production`
  const bad = await call('POST', Q, { ...as, raw: '{', headers: { 'content-type': JSON_TYPE } })
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request'])
  assert.match(bad.json.error.message, /^Invalid JSON: /)
  assert.equal((await call('GET', Q, as)).json.error.message, 'query is required (a GROQ-lite string)')
  assert.equal((await call('GET', `/v1/dashboards/project/${PRIVATE}`, as)).status, 200)
  assert.equal((await call('GET', `/p/${PRIVATE}/v1/nope`, as)).json.error.message, `No route for GET /p/${PRIVATE}/v1/nope`)
  // A website's visitor with a session or a token of another project reads a public dataset: a mistake in the query is named.
  for (const who of [{ anonymous: true }, { cookie: person.cookie, csrf: person.csrf }, { token: elsewhere }]) {
    const r = await call('GET', `/p/${PUBLIC}/v1/data/query/production?query=*[`, who)
    assert.equal(r.status, 400, r.text)
  }
  // The key of an incoming hook: once it matched, a body that is not JSON or too large is the sender's to know.
  const A = `/v1/projects/${PRIVATE}/automations/orders`
  const definition = { id: 'orders', title: 'Orders', trigger: { type: 'incoming' }, steps: [{ id: 'a', type: 'transform', with: { value: 1 } }] }
  const saved = await call('PUT', A, { body: { definition } })
  assert.ok(saved.status < 300, saved.text)
  const key = (await call('PATCH', A, { body: { enabled: true } })).json.incoming.key as string
  const hook = (k: string, raw: string) => call('POST', `/p/${PRIVATE}/v1/automations/orders/hooks/${k}`, { anonymous: true, raw, headers: { 'content-type': JSON_TYPE } })
  const big = JSON.stringify({ blob: 'x'.repeat(200_000) })
  assert.deepEqual([(await hook(key, '{}')).status, (await hook(key, '{')).status, (await hook(key, big)).status], [202, 400, 413])
  assert.deepEqual([(await hook('wrong', '{}')).text, (await hook('wrong', '{')).text, (await hook('wrong', big)).text].filter((t) => !t.includes('"message":"Not found"')), [])
})

test('events of a chat platform or an email provider say nothing before they are verified', async () => {
  const set = await call('PATCH', `/v1/projects/${PRIVATE}/email`, { body: { mailgun: { webhookSigningKey: 'mg-signing-key-123' } } })
  assert.equal(set.status, 200, set.text)
  const send = (pid: string, path: string, raw: string) => call('POST', `/p/${pid}/v1/${path}`, { anonymous: true, raw, headers: { 'content-type': JSON_TYPE } })
  for (const [path, raw] of [['email/events/mailgun', '{'], ['email/events/mailgun', '{}'], ['chat/xx/events', 'x'.repeat(MAX_EVENT_BYTES + 1)]]) {
    const real = await send(PRIVATE, path, raw), unknown = await send(NOPE, path, raw)
    assert.equal(real.status, 404, `${path}: ${real.text}`)
    assert.equal(real.text.replaceAll(PRIVATE, NOPE), unknown.text, path)
  }
})

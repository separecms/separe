// TES-582: what a session of single sign-on opens. The provider of organization A opens neither organization B nor
// Server admin, by no route, stream, preview, agent or credential the session makes; and an organization that requires
// single sign-on opens with nothing else.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { ssoHarness, PASSWORD } from './sso-helpers.ts'
import { readSse } from './sse-helpers.ts'

const h = await ssoHarness()
const { app, idp } = h
after(() => h.cleanup())
const A = h.organization('Acme'), B = h.organization('Globex')
const pa = h.project(A.id, 'Acme site'), pb = h.project(B.id, 'Globex site')
const conn = h.connect(A.id)
// The worst case: an instance admin who also manages B. The provider of A must not get at any of it.
const boss = h.account('boss@acme.test', { instanceAdmin: true, in: { [A.id]: 'administrator', [B.id]: 'administrator' } })
app.admin.setMember(pb, boss.id, 'owner')
app.sso.link({ connectionId: conn.id, issuer: idp.issuer, subject: 'boss', userId: boss.id, email: boss.email })
// A person of both organizations without instance rights.
const ben = h.account('ben@acme.test', { in: { [A.id]: 'administrator', [B.id]: 'administrator' } })
app.admin.setMember(pa, ben.id, 'owner'); app.admin.setMember(pb, ben.id, 'owner')
app.sso.link({ connectionId: conn.id, issuer: idp.issuer, subject: 'ben', userId: ben.id, email: ben.email })
const signIn = async (sub: string) => { const r = await h.sso(conn.id, { sub, email: `${sub}@acme.test` }); assert.equal(r.signedIn, true, JSON.stringify(r.at)); return r.browser }
type Browser = ReturnType<typeof h.browser>
for (const p of [pa, pb]) {
  const schema = await h.call('POST', `/v1/projects/${p}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] }] } } })
  assert.ok(schema.status < 300, schema.text)
}
/** The code of a refusal: `error.code`, or `errors[].extensions.code` from the GraphQL address (src/graphql/errors.ts). */
const refusalOf = (j: any): { code?: string; message?: string; hint?: string; details?: any } => j?.error ?? (j?.errors?.[0] ? { message: j.errors[0].message, ...j.errors[0].extensions } : {})
const secretDoc = `secret-${B.slug}-title`
{
  const r = await h.call('POST', `/p/${pb}/v1/data/mutate/production`, { body: { mutations: [{ create: { _type: 'post', _id: 'post-b', title: secretDoc } }] } })
  assert.ok(r.status < 300, r.text)
  const own = await h.call('POST', `/p/${pa}/v1/data/mutate/production`, { body: { mutations: [{ create: { _type: 'post', _id: 'post-a', title: 'ours' } }] } })
  assert.ok(own.status < 300, own.text)
}

/**
 * Asks every route there is about organization `oid` and its project. A refusal counts only by its code: an error about
 * the input means that the route went past the access check. Returns the routes that answered something else than
 * `code`, a visitor without a session got no such answer, and `known` does not name.
 */
async function everyRoute(b: Browser, oid: string, pid: string, code: string, o: { only?: RegExp; known?: RegExp } = {}) {
  const params: Record<string, string> = { pid, projectId: pid, project: pid, oid, ver: 'v1', dataset: 'production', type: 'post', docId: 'post-b', id: 'post-b' }
  const path = (p: string) => p.replace(/:([a-zA-Z]+)(\{[^}]*\})?\??/g, (_, k: string) => params[k] ?? 'x').replace(/\*$/, 'x')
  const routes = [...new Map(h.http.routes.filter((r) => r.method !== 'ALL' && !r.path.startsWith('/admin') && r.path !== '/*' && r.path !== '*').map((r) => [`${r.method} ${r.path}`, r])).values()]
  assert.ok(routes.length > 700, `${routes.length} routes`)
  // Its own request: a live stream that opens would never end, so its status is all that is read.
  const ask = async (method: string, url: string, who: Browser | null) => {
    const read = ['GET', 'HEAD'].includes(method)
    const res = await h.http.request(`http://cms.test${url}`, { method, headers: { 'x-forwarded-for': who ? '10.99.0.1' : '10.99.0.2', ...(read ? {} : { 'content-type': 'application/json' }),
      ...(who ? { cookie: [...who.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': who.csrf } : {}) }, body: read ? undefined : '{}' })
    const stream = (res.headers.get('content-type') ?? '').includes('event-stream')
    if (stream) await res.body?.cancel()
    const text = stream ? '' : await res.text()
    let error: string | undefined
    try { error = refusalOf(JSON.parse(text)).code } catch { /* a page or a file */ }
    return { status: res.status, text, error }
  }
  const leaks: string[] = []
  let refused = 0
  for (const r of routes) {
    if (/logout|sso\/start/.test(r.path) || (o.only && !o.only.test(r.path))) continue
    const url = path(r.path)
    const mine = await ask(r.method, url, b)
    if (mine.text.includes(secretDoc) || (mine.text.includes(pid) && mine.status < 300)) leaks.push(`${r.method} ${r.path} shows the other organization (${mine.status})`)
    if (mine.error === code || (r.method === 'HEAD' && mine.status === 403)) { refused++; continue } // HEAD: no text to read
    if (o.known?.test(r.path)) continue
    const anon = await ask(r.method, url, null)
    if (anon.status !== mine.status || anon.error !== mine.error) leaks.push(`${r.method} ${r.path} -> ${mine.status} ${mine.error ?? ''}`)
  }
  return { leaks, refused }
}
/** The routes about the person themselves and their lists; what those show is asked in test/sso-limits.test.ts. */
const PERSONAL = /^\/v1\/(auth\/|see-as$|oauth\/requests\/|projects$|organizations$|search$|inbox\/tasks|calendar\/feeds|docs|skills|plugins|brand|field-types|geocode|profiles|agent\/tool-groups|ai\/assistant\/status|instance\/modules$)|^\/mcp$/

test('every route: nothing of another organization and nothing of the server', async () => {
  const b = await signIn('boss')
  const { leaks, refused } = await everyRoute(b, B.id, pb, 'sso_session_limited', { known: PERSONAL })
  assert.deepEqual(leaks, [])
  assert.ok(refused > 1000, `${refused} refused`)
  assert.equal((await b.req('GET', '/v1/auth/me')).status, 200, 'and the session is still there')
})

test('every route of an organization that requires single sign-on: closed for a password, an instance admin\'s too', async () => {
  const b = await h.signIn(boss.email)
  app.sso.update(conn.id, { required: true })
  try {
    // The server's own pages about its backups stay the server's: they name a project and hold nothing of it.
    const { leaks, refused } = await everyRoute(b, A.id, pa, 'sso_required', { only: /:(pid|projectId|project|oid)\b/, known: /^\/v1\/instance\/backups\// })
    assert.deepEqual(leaks, [])
    assert.ok(refused > 700, `${refused} refused`)
  } finally { app.sso.update(conn.id, { required: false }) }
})

test('the refusals name the way on; lists hold the own organization only', async () => {
  const b = await signIn('boss')
  for (const p of [`/v1/projects/${pb}`, `/v1/organizations/${B.id}`, '/v1/instance/health', '/v1/instance/users', `/p/${pb}/v1/data/query/production?query=*`]) {
    const r = await b.req('GET', p)
    assert.deepEqual([r.status, r.json.error?.code], [403, 'sso_session_limited'], `${p} ${r.text.slice(0, 200)}`)
    assert.match(r.json.error.hint, /password/)
  }
  // The administrator role of the organization stays: the provider of A speaks for A.
  assert.equal((await b.req('GET', `/v1/organizations/${A.id}/members`)).status, 200)
  assert.deepEqual((await b.req('GET', '/v1/projects')).json.projects.map((p: { id: string }) => p.id), [pa])
  assert.deepEqual((await b.req('GET', '/v1/organizations')).json.organizations.map((o: { id: string }) => o.id), [A.id])
  const me = (await b.req('GET', '/v1/auth/me')).json
  assert.deepEqual([me.user.isInstanceAdmin, me.sso.only.id, me.sso.adminLeftOut], [false, A.id, true])
  assert.ok(!JSON.stringify(me).includes(pb) && !JSON.stringify(me).includes(B.id))
  const found = await b.req('GET', `/v1/search?q=secret`)
  assert.ok(!found.text.includes(secretDoc))
  // A person outside B learns nothing about it.
  const eva = (await h.sso(conn.id, { sub: 'eva', email: 'eva@acme.test' })).browser
  assert.equal((await eva.req('GET', `/v1/projects/${pb}`)).status, 404)
})

test('GraphQL: refused exactly as GROQ, with the way to the provider, and never the schema', async () => {
  const at = (pid: string) => ({
    groq: [['GET', `/p/${pid}/v1/data/query/production?query=*`], ['POST', `/p/${pid}/v1/data/query/production`, { query: '*' }]],
    graphql: [['GET', `/p/${pid}/v1/data/graphql/production?query=${encodeURIComponent('{ allPost { title } }')}`], ['POST', `/p/${pid}/v1/data/graphql/production`, { query: '{ allPost { title } }' }],
      ['POST', `/p/${pid}/v1/data/graphql/production`, { query: '{ __schema { types { name } } }' }], ['POST', `/p/${pid}/v1/data/graphql/production`, { query: '{ allPost { title } }', perspective: 'drafts' }],
      ['POST', `/p/${pid}/v1/data/graphql/production`, {}], ['POST', `/p/${pid}/v1/data/graphql/production`, { query: '{ broken' }],
      ['GET', `/p/${pid}/v1/data/graphql/production/schema`], ['GET', `/p/${pid}/v1/data/graphql/production/schema?format=json`]],
  }) as Record<'groq' | 'graphql', [string, string, unknown?][]>
  const same = async (b: Browser, pid: string, status: number, code: string) => {
    const say = async ([m, p, body]: [string, string, unknown?]) => { const r = await b.req(m, p, body); assert.ok(!r.text.includes(secretDoc) && !/allPost|type Post/.test(r.text), `${p} ${r.text.slice(0, 200)}`); const { message, hint, details, code: c } = refusalOf(r.json); return { status: r.status, code: c, message, hint, details } }
    const { groq, graphql } = at(pid)
    const expected = await say(groq[0])
    assert.deepEqual([expected.status, expected.code], [status, code], JSON.stringify(expected))
    for (const r of [...groq, ...graphql]) assert.deepEqual(await say(r), expected, `${r[0]} ${r[1]} ${JSON.stringify(r[2] ?? '')}`)
    return expected
  }
  const limited = await signIn('boss')
  await same(limited, pb, 403, 'sso_session_limited')
  const opened = await limited.req('POST', `/p/${pa}/v1/data/graphql/production`, { query: '{ allPost { title } }' })
  assert.deepEqual([opened.status, opened.json.data?.allPost], [200, [{ title: 'ours' }]], opened.text)
  // Somebody outside B is told what everybody outside is told.
  await same((await h.sso(conn.id, { sub: 'eva', email: 'eva@acme.test' })).browser, pb, 404, 'not_found')

  const password = await h.signIn(ben.email), admin = await h.signIn(boss.email)
  app.sso.update(conn.id, { required: true })
  try {
    for (const b of [password, admin]) assert.equal((await same(b, pa, 403, 'sso_required')).details.start, `/v1/auth/sso/start?connection=${conn.id}`)
  } finally { app.sso.update(conn.id, { required: false }) }

  // A public dataset: the published content is everybody's, through both; drafts and the schema stay refused.
  app.admin.db.prepare("UPDATE datasets SET visibility = 'public' WHERE project_id = ?").run(pb)
  try {
    const again = await signIn('ben')
    const groq = await again.req('POST', `/p/${pb}/v1/data/query/production`, { query: '*[_type == "post"]{title}' })
    const graphql = await again.req('POST', `/p/${pb}/v1/data/graphql/production`, { query: '{ allPost { title } }' })
    assert.deepEqual([groq.status, graphql.status, graphql.json.data?.allPost], [200, 200, groq.json.result], graphql.text)
    for (const [m, p, body] of [['POST', `/p/${pb}/v1/data/query/production`, { query: '*', perspective: 'drafts' }], ['POST', `/p/${pb}/v1/data/graphql/production`, { query: '{ allPost { title } }', perspective: 'drafts' }],
      ['POST', `/p/${pb}/v1/data/graphql/production`, { query: '{ __schema { types { name } } }' }], ['GET', `/p/${pb}/v1/data/graphql/production/schema`]] as const) {
      const r = await again.req(m, p, body)
      assert.deepEqual([r.status, refusalOf(r.json).code], [403, 'sso_session_limited'], `${p} ${r.text.slice(0, 200)}`)
    }
  } finally { app.admin.db.prepare("UPDATE datasets SET visibility = 'private' WHERE project_id = ?").run(pb) }
})

test('live updates: closed to the other organization, and an open stream ends with the sign-in', async () => {
  const b = await signIn('ben')
  const stream = (x: Browser, pid: string) => h.http.request(`http://cms.test/p/${pid}/v1/data/live/production`, { headers: { cookie: [...x.jar].map(([k, v]) => `${k}=${v}`).join('; '), accept: 'text/event-stream' } })
  const other = await stream(b, pb)
  assert.notEqual(other.headers.get('content-type')?.includes('event-stream') && other.status === 200 && (await readSse(other, (e) => e.some((x) => x.event === 'mutation'), 150)).some((e) => JSON.stringify(e).includes('post-b')), true)
  const { recheckSession, sessionPrincipal } = await import('../src/auth/sso/reach.ts')
  const cookie = b.jar.get('separe_session')!
  const loaded = () => app.admin.session(cookie, { touch: false })!
  const p = sessionPrincipal(app, loaded(), null) as never
  assert.ok(recheckSession(app, p, loaded()))
  const row = loaded()
  app.sso.update(conn.id, { reauthDays: 1 })
  assert.equal(recheckSession(app, p, { ...row, session: { ...row.session, sso: { connectionId: conn.id, at: new Date(Date.now() - 2 * 86400e3).toISOString() } } }), null, 'too long ago')
  app.sso.update(conn.id, { enabled: false })
  assert.equal(recheckSession(app, p, row), null, 'turned off')
  app.sso.update(conn.id, { enabled: true, reauthDays: 30 })
})

test('previews, files and exports of the other organization', async () => {
  const b = await signIn('ben')
  for (const [m, p] of [['POST', `/v1/projects/${pb}/preview-links`], ['GET', `/v1/projects/${pb}/preview-links`], ['GET', `/v1/projects/${pb}/datasets/production/export`], ['GET', `/p/${pb}/v1/data/export/production`],
    ['GET', `/p/${pb}/v1/data/doc/production/post-b`], ['POST', `/v1/projects/${pb}/assets`], ['GET', `/v1/dashboards/project/${pb}`], ['GET', `/v1/dashboards/organization/${B.id}`]] as const) {
    const r = await b.req(m, p, m === 'POST' ? { document: 'post-b' } : undefined)
    assert.ok([401, 403, 404].includes(r.status), `${m} ${p} ${r.status} ${r.text.slice(0, 100)}`)
    assert.ok(!r.text.includes(secretDoc))
  }
})

test('links that share files: made, listed, extended and revoked only where the session reaches; the public page asks for no session', async () => {
  const upload = async (pid: string) => {
    const r = await h.call('POST', `/p/${pid}/v1/assets/files/production?filename=plan.txt&visibility=private`, { raw: new TextEncoder().encode(secretDoc) })
    assert.equal(r.status, 201, r.text)
    return r.json.document._id as string
  }
  const theirs = await upload(pb), ours = await upload(pa)
  const made = await h.call('POST', `/v1/projects/${pb}/preview-links`, { body: { files: [theirs] } })
  assert.equal(made.status, 201, made.text)
  const id = made.json.link.id as string, before = made.json.link.expiresAt as string
  const manage = (pid: string, link: string, file: string) => [
    ['GET', `/v1/projects/${pid}/preview-links?file=${file}`], ['GET', `/v1/projects/${pid}/preview-links/${link}`], ['POST', `/v1/projects/${pid}/preview-links`, { files: [file] }],
    ['PATCH', `/v1/projects/${pid}/preview-links/${link}`, { expiresInDays: 1, allowDownload: true }], ['POST', `/v1/projects/${pid}/preview-links/revoke`, { ids: [link] }], ['DELETE', `/v1/projects/${pid}/preview-links/${link}`],
  ] as [string, string, unknown?][]
  const refused = async (b: Browser, pid: string, link: string, file: string, code: string) => {
    for (const [m, p, body] of manage(pid, link, file)) { const r = await b.req(m, p, body); assert.deepEqual([r.status, r.json.error?.code], [403, code], `${m} ${p} ${r.text.slice(0, 200)}`) }
  }
  const b = await signIn('ben')
  await refused(b, pb, id, theirs, 'sso_session_limited')
  // The holder of the link needs no session, and a limited one does not get in the way: the page, the file, the archive.
  const path = new URL(made.json.url).pathname
  for (const who of [null, b]) for (const p of [path, `${path}/file/1?dl=1`, `${path}/file/all.zip`]) {
    const r = await h.http.request(`http://cms.test${p}`, { headers: who ? { cookie: [...who.jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {} })
    assert.equal(r.status, 200, `${p} ${who ? 'with' : 'without'} a session`)
    await r.arrayBuffer()
  }
  const now = (await h.call('GET', `/v1/projects/${pb}/preview-links/${id}`)).json.link
  assert.deepEqual([now.status, now.expiresAt], ['active', before], 'nothing changed')
  // In the own organization it works, and it closes with the organization.
  const own = await b.req('POST', `/v1/projects/${pa}/preview-links`, { files: [ours] })
  assert.equal(own.status, 201, own.text)
  const full = await h.signIn(ben.email)
  app.sso.update(conn.id, { required: true })
  try { await refused(full, pa, own.json.link.id, ours, 'sso_required') } finally { app.sso.update(conn.id, { required: false }) }
  // An agent the session makes is held to the same.
  const token = (await b.req('POST', '/v1/auth/agent-tokens', { label: 'links', permissions: ['content:read', 'preview:share'], currentPassword: PASSWORD })).json.secret as string
  assert.ok(token)
  const listed = (await mcp(token, 'list_preview_links', { project: pa })).text
  assert.ok(/"isError":false/.test(listed) && !listed.includes(own.json.link.id), `it lists in the own organization, without the link of a private file it may not read: ${listed.slice(0, 300)}`)
  for (const [name, args] of [['create_preview_link', { files: [theirs] }], ['update_preview_link', { id, expiresInDays: 1 }], ['list_preview_links', {}]] as const) {
    const r = await mcp(token, name, { project: pb, ...args })
    assert.ok(/project_not_allowed/.test(r.text) && !r.text.includes(id) && !r.text.includes('/preview/'), `${name} ${r.text.slice(0, 300)}`)
  }
})

const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { status: r.status, text: r.text }
}
const REDIRECT = 'http://127.0.0.1:43110/callback'
async function connectApp(b: Browser, approve: Record<string, unknown>) {
  const clientId = (await h.call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'App', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })).json.client_id as string
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', scope: 'content:read content:write', resource: 'http://cms.test/mcp' })
  const a = await h.call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  const request = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const ok = await b.req('POST', `/v1/oauth/requests/${encodeURIComponent(request)}/approve`, approve)
  if (ok.status !== 200) return { ok, token: '' }
  const t = await h.http.request('http://cms.test/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(ok.json.redirectTo).searchParams.get('code')!, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId }).toString() })
  return { ok, token: ((await t.json()) as { access_token: string }).access_token }
}

test('agents: a token or an app connected in the session reaches the organization only, by MCP too', async () => {
  const b = await signIn('ben')
  const made = await b.req('POST', '/v1/auth/agent-tokens', { label: 'mine', permissions: ['content:read'], currentPassword: PASSWORD })
  assert.equal(made.status, 201, made.text)
  const over = await b.req('POST', '/v1/auth/agent-tokens', { label: 'too far', permissions: ['content:read'], organizations: [{ organizationId: B.id }], currentPassword: PASSWORD })
  assert.ok(over.status >= 400, over.text)
  const appOf = await connectApp(b, { organizations: '*', permissions: ['content:read'], currentPassword: PASSWORD })
  assert.equal(appOf.ok.status, 200, appOf.ok.text)
  for (const token of [made.json.secret as string, appOf.token]) {
    const list = await mcp(token, 'list_projects')
    assert.ok(list.text.includes(pa) && !list.text.includes(pb), list.text.slice(0, 400))
    const q = await mcp(token, 'query', { project: pb, query: '*' })
    assert.ok(!q.text.includes(secretDoc), q.text.slice(0, 300))
    assert.ok((await mcp(token, 'query', { project: pa, query: '*' })).text.includes('ours'), 'the same call works in the own organization')
    assert.ok(!(await mcp(token, 'get_project_context', { project: pb })).text.includes('Globex site'))
  }
  // An earlier credential that reaches further is neither shown in full nor changed.
  const full = await h.signIn(ben.email)
  const wide = await full.req('POST', '/v1/auth/agent-tokens', { label: 'wide', permissions: ['content:read'], currentPassword: PASSWORD })
  assert.equal(wide.status, 201, wide.text)
  const wid = wide.json.token?.id ?? wide.json.id
  assert.ok((await mcp(wide.json.secret, 'list_projects')).text.includes(pb), 'a full session gives everything away')
  assert.ok((await mcp(wide.json.secret, 'query', { project: pb, query: '*' })).text.includes(secretDoc))
  assert.ok((await b.req('PATCH', `/v1/auth/agent-tokens/${wid}`, { label: 'x' })).status >= 400)
})

test('an instance admin limited by the provider makes no credential at all, and never a Server admin session', async () => {
  const b = await signIn('boss')
  for (const [m, p, body] of [['POST', '/v1/auth/agent-tokens', { label: 'x', permissions: ['content:read'] }], ['POST', '/v1/instance/tokens', { label: 'x' }], ['POST', '/v1/see-as', { userId: ben.id }], ['POST', '/v1/auth/2fa/setup', {}], ['PATCH', '/v1/auth/me', { password: 'another-password-1' }],
    ['POST', '/v1/auth/email', { email: 'x@y.test' }], ['DELETE', '/v1/auth/sessions', {}], ['POST', '/v1/organizations', { name: 'New' }]] as const) {
    const r = await b.req(m, p, { ...body, currentPassword: PASSWORD })
    assert.ok([403, 404].includes(r.status), `${m} ${p} → ${r.status} ${r.text.slice(0, 160)}`)
  }
  assert.ok((await connectApp(b, { organizations: '*', permissions: ['content:read'], currentPassword: PASSWORD })).ok.status >= 400)
  // Tokens and invitations of the own organization stay possible; an instance admin is made by nobody here.
  assert.ok((await b.req('POST', `/v1/projects/${pa}/tokens`, { label: 'site', permissions: ['content:read'] })).status < 300)
  assert.ok((await b.req('POST', `/v1/organizations/${B.id}/members`, { email: 'x@y.test', role: 'administrator' })).status >= 400)
  assert.ok((await b.req('POST', '/v1/instance/invitations', { email: 'x@y.test', instanceAdmin: true, currentPassword: PASSWORD })).status >= 400)
})

test('the write limit of a connected app: a session changes it only for an app that reaches no further than itself', async () => {
  const full = await h.signIn(ben.email), only = await signIn('ben')
  const grants = async (b: Browser) => (await b.req('GET', '/v1/auth/agent-access')).json.grants as { id: string; writeScope: unknown }[]
  const connect = async (b: Browser, choice: Record<string, unknown>) => {
    const before = new Set((await grants(full)).map((g) => g.id))
    const c = await connectApp(b, { ...choice, permissions: ['content:read', 'content:write'], currentPassword: PASSWORD })
    assert.equal(c.ok.status, 200, c.ok.text)
    return { token: c.token, id: (await grants(full)).find((g) => !before.has(g.id))!.id }
  }
  const limit = (b: Browser, id: string, writeScope: unknown) => b.req('PATCH', `/v1/auth/agent-grants/${id}`, { writeScope })
  const stored = async (id: string) => (await grants(full)).find((g) => g.id === id)!.writeScope
  const TITLE = { filter: null, fields: ['title'], locales: null }
  const inA = await connect(full, { projectId: pa }), inB = await connect(full, { projectId: pb }), all = await connect(full, { organizations: '*' })
  for (const g of [inA, inB, all]) assert.equal((await limit(full, g.id, { fields: ['title'] })).status, 200)

  // Acme's provider: Globex and "everything" are further than the session.
  for (const g of [inB, all]) for (const to of [null, { fields: ['title', 'text'] }]) {
    const r = await limit(only, g.id, to)
    assert.deepEqual([r.status, r.json.error?.code], [403, 'sso_session_limited'], r.text)
  }
  assert.equal((await limit(only, inA.id, null)).status, 200, 'inside the organization')
  assert.equal((await limit(only, inA.id, { fields: ['title'] })).status, 200)
  // A password while Acme requires single sign-on: the other way round.
  app.sso.update(conn.id, { required: true })
  for (const g of [inA, all]) {
    const r = await limit(full, g.id, null)
    assert.deepEqual([r.status, r.json.error?.code], [403, 'sso_required'], r.text)
  }
  assert.equal((await limit(full, inB.id, { fields: ['title'] })).status, 200)
  app.sso.update(conn.id, { required: false })
  for (const g of [inA, inB, all]) assert.deepEqual(await stored(g.id), TITLE)

  // A session without the rights of its instance admin changes no credential, as it makes none.
  const his = await h.signIn(boss.email)
  await connectApp(his, { projectId: pa, permissions: ['content:read', 'content:write'], currentPassword: PASSWORD })
  const own = (await grants(his))[0]
  assert.ok((await limit(await signIn('boss'), own.id, { fields: ['title'] })).status === 403)
  assert.equal((await limit(his, own.id, { fields: ['title'] })).status, 200)
})

test('a write limit and a recent sign-in both count, for a personal token and for connected apps', async () => {
  const full = await h.signIn(ben.email)
  const choice = { permissions: ['content:read', 'content:write'], currentPassword: PASSWORD }
  const pat = await full.req('POST', '/v1/auth/agent-tokens', { ...choice, label: 'limited', writeScope: { fields: ['title'] } })
  assert.equal(pat.status, 201, pat.text)
  const tokens = [pat.json.secret as string]
  for (const to of [{ projectId: pa }, { organizations: '*' }]) {
    const known = new Set(((await full.req('GET', '/v1/auth/agent-access')).json.grants as { id: string }[]).map((g) => g.id))
    tokens.push((await connectApp(full, { ...choice, ...to })).token)
    const made = ((await full.req('GET', '/v1/auth/agent-access')).json.grants as { id: string }[]).find((g) => !known.has(g.id))!
    assert.equal((await full.req('PATCH', `/v1/auth/agent-grants/${made.id}`, { writeScope: { fields: ['title'] } })).status, 200)
  }
  await signIn('ben')
  app.sso.update(conn.id, { required: true })
  let n = 0
  const edit = (token: string, field: string) => mcp(token, 'edit_document', { project: pa, id: 'post-a', set: { [field]: `ours ${++n}` } })
  for (const [i, token] of tokens.entries()) {
    const allowed = await edit(token, 'title')
    assert.ok(!/"isError":true|"error"/.test(allowed.text), `${i} ${allowed.text.slice(0, 300)}`)
    assert.match((await edit(token, 'body')).text, /field_not_writable/, `${i}: signed in, but the limit holds`)
  }
  const last = app.sso.identityIn(conn.id, ben.id)!.lastSignInAt
  app.admin.db.prepare("UPDATE sso_identities SET last_sign_in_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?").run(ben.id)
  for (const [i, token] of tokens.entries()) for (const field of ['title', 'body']) {
    const r = await edit(token, field)
    assert.ok(/sso_required|requires single sign-on/.test(r.text) && !/field_not_writable/.test(r.text), `${i} ${field}: ${r.status} ${r.text.slice(0, 300)}`)
  }
  app.admin.db.prepare('UPDATE sso_identities SET last_sign_in_at = ? WHERE user_id = ?').run(last, ben.id)
  app.sso.update(conn.id, { required: false })
})

test('the whole server: everything of the person, Server admin only after their own second factor', async () => {
  app.sso.update(conn.id, { reach: 'server' })
  const b = await signIn('boss')
  assert.equal((await b.req('GET', `/v1/organizations/${B.id}`)).status, 200)
  const r = await b.req('GET', '/v1/instance/users')
  assert.deepEqual([r.status, r.json.error.code], [403, 'sso_second_factor_required'])
  await h.secondFactor(await h.signIn(boss.email), boss.id)
  assert.notEqual((await b.req('GET', '/v1/instance/users')).status, 200, 'turning it on elsewhere does not lift this session')
  const s = await h.sso(conn.id, { sub: 'boss', email: boss.email })
  assert.ok(s.at.challenge)
  const done = await s.browser.req('POST', '/v1/auth/login/2fa', { challenge: s.at.challenge, code: h.codeOf(boss.id) })
  assert.equal(done.status, 200)
  assert.equal((await s.browser.req('GET', '/v1/instance/users')).status, 200)
  app.sso.update(conn.id, { reach: 'organization' })
  assert.equal((await s.browser.req('GET', '/v1/instance/users')).status, 403, 'a narrower reach holds at once')
})

test('required: no other session, no other organization\'s provider and no old credential opens the organization', async () => {
  const full = await h.signIn(ben.email)
  const pat = (await full.req('POST', '/v1/auth/agent-tokens', { label: 'pat', permissions: ['content:read'], currentPassword: PASSWORD })).json.secret as string
  const robot = await h.token(['content:read'], {}, pa)
  app.sso.update(conn.id, { required: true })
  // ben signed in with the provider in an earlier test: his agents still count. Take that away.
  app.admin.db.prepare('UPDATE sso_identities SET last_sign_in_at = NULL WHERE user_id = ?').run(ben.id)
  app.sso.unlink(conn.id, 'nobody')
  const { readCache } = await import('../src/store/read-cache.ts')
  void readCache(app.admin.db)
  for (const p of [`/v1/projects/${pa}`, `/v1/organizations/${A.id}`, `/p/${pa}/v1/data/doc/production/post-a`]) {
    const r = await full.req('GET', p)
    assert.deepEqual([r.status, r.json.error?.code], [403, 'sso_required'], `${p} ${r.text.slice(0, 200)}`)
    assert.equal(r.json.error.details.start, `/v1/auth/sso/start?connection=${conn.id}`)
  }
  const write = await full.req('POST', `/p/${pa}/v1/data/mutate/production`, { mutations: [{ create: { _type: 'post', title: 'x' } }] })
  assert.equal(write.json.error?.code, 'sso_required', write.text)
  assert.equal((await full.req('GET', `/v1/projects/${pb}`)).status, 200, 'the rest of the account is not touched')
  assert.deepEqual((await full.req('GET', '/v1/projects')).json.projects.map((p: { id: string }) => p.id), [pb])
  // The superadmin is no way around it either.
  assert.equal((await h.call('GET', `/v1/projects/${pa}`)).json.error?.code, 'sso_required')
  // Agents of the person stop there until the person signs in; robots go on.
  assert.match((await mcp(pat, 'query', { project: pa, query: '*' })).text, /sso_required/)
  assert.ok((await mcp(pat, 'query', { project: pb, query: '*' })).text.includes(secretDoc))
  assert.equal((await h.call('GET', `/p/${pa}/v1/data/doc/production/post-a`, { token: robot })).status, 200)
  const b = await signIn('ben')
  assert.equal((await b.req('GET', `/v1/projects/${pa}`)).status, 200)
  assert.ok((await mcp(pat, 'query', { project: pa, query: '*' })).text.includes('ours'), 'at once, after the sign-in')
  app.admin.db.prepare("UPDATE sso_identities SET last_sign_in_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?").run(ben.id)
  assert.match((await mcp(pat, 'query', { project: pa, query: '*' })).text, /sso_required/, 'and it ends again when the last sign-in is too old')
  // Another connection does not open it, not even one for the whole server.
  const c2 = h.connect(B.id, idp, { domains: ['globex.test'], reach: 'server' })
  app.sso.link({ connectionId: c2.id, issuer: idp.issuer, subject: 'ben-b', userId: ben.id, email: 'ben@globex.test' })
  const other = await h.sso(c2.id, { sub: 'ben-b', email: 'ben@globex.test' })
  assert.equal(other.signedIn, true)
  assert.equal((await other.browser.req('GET', `/v1/projects/${pa}`)).json.error?.code, 'sso_required')
  assert.equal((await other.browser.req('GET', `/v1/projects/${pb}`)).status, 200)
  app.sso.update(conn.id, { required: false })
})

test('the two-factor policy of the organization: met by the provider only when its administrator says so', async () => {
  const eva = { sub: 'eva', email: 'eva@acme.test' }
  const { sessionReach } = await import('../src/auth/sso/reach.ts')
  void sessionReach
  const set = await h.call('PATCH', `/v1/organizations/${A.id}/two-factor`, { body: { required: true, graceDays: 7 } })
  assert.ok(set.status < 300, set.text)
  const b = (await h.sso(conn.id, eva)).browser
  assert.equal((await b.req('GET', '/v1/auth/two-factor')).json.required, true)
  app.sso.update(conn.id, { providerMfa: true })
  assert.equal((await b.req('GET', '/v1/auth/two-factor')).json.required, false)
  assert.equal((await b.req('GET', `/v1/organizations/${A.id}`)).status, 200)
})

test('the account says what a limited session may not change, and the routes refuse exactly that', async () => {
  const closed = async (b: Browser) => (await b.req('GET', '/v1/auth/account')).json.closed
  assert.equal(await closed(await h.signIn(ben.email)), null, 'a session of their own changes everything')
  const b = await signIn('ben') // Ben is in both organizations
  assert.deepEqual(await closed(b), { password: true, twoFactorSetup: true })
  for (const [m, p, body] of [['PATCH', '/v1/auth/me', { password: 'another-password-1' }], ['POST', '/v1/auth/2fa/setup', {}]] as const) {
    const r = await b.req(m, p, { ...body, currentPassword: PASSWORD })
    assert.deepEqual([r.status, r.json.error?.code], [403, 'sso_session_limited'], r.text)
  }
})

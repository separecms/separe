// TES-1002: saved views, pins and filters (/v1/views/**) name their place in `scope`, not in the path. A session of
// single sign-on works with those of its own organization and gets the answer of a closed address for every other
// place; and what the Studio calls inside a project or an organization stays open to it in general.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ssoHarness } from './sso-helpers.ts'
import { organizationOfPath, sessionGate } from '../src/auth/sso/reach.ts'
import { withReach, type Principal } from '../src/auth/permissions.ts'

const h = await ssoHarness()
const { app, idp } = h
after(() => h.cleanup())
type Browser = ReturnType<typeof h.browser>
const A = h.organization('Acme'), B = h.organization('Globex')
const pa = h.project(A.id, 'Acme site'), pb = h.project(B.id, 'Globex site')
const conn = h.connect(A.id)
const everywhere = { [A.id]: 'administrator', [B.id]: 'administrator' } as const
const ana = h.account('ana@acme.test', { in: everywhere }), zoe = h.account('zoe@acme.test', { in: everywhere })
const boss = h.account('boss@acme.test', { instanceAdmin: true, in: { [A.id]: 'administrator' } })
for (const u of [ana, zoe, boss]) for (const p of [pa, pb]) app.admin.setMember(p, u.id, 'owner')
for (const u of [ana, boss]) app.sso.link({ connectionId: conn.id, issuer: idp.issuer, subject: u.id, userId: u.id, email: u.email })
const provider = async (u: { id: string; email: string }) => { const r = await h.sso(conn.id, { sub: u.id, email: u.email }); assert.equal(r.signedIn, true, JSON.stringify(r.at)); return r.browser }
type Reply = Awaited<ReturnType<Browser['req']>>
const ok = (r: Reply, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 300)); return r.json }
const limited = (r: Reply, what: string) => assert.deepEqual([r.status, r.json?.error?.code, r.json?.error?.details?.organizationId], [403, 'sso_session_limited', A.id], `${what}: ${r.text.slice(0, 200)}`)

const full = await h.signIn(ana.email)
for (const p of [pa, pb]) ok(await full.req('POST', `/v1/projects/${p}/schema/deploy`, { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } }))

/** Every kind with the places it knows, and a body that saves one. */
const KINDS = [
  { kind: 'documents', at: `project:${pa}`, body: (n: string) => ({ type: 'post', name: n, kind: 'table' }) },
  { kind: 'pin', at: `project:${pa}`, body: (n: string) => ({ target: 'tool:media', label: n }) },
  { kind: 'activity', at: `project:${pa}`, body: (n: string) => ({ name: n, query: { via: 'mcp' } }) },
  { kind: 'activity', at: `organization:${A.id}`, body: (n: string) => ({ name: n, query: { via: 'cli' } }) },
  { kind: 'analytics', at: `project:${pa}`, body: (n: string) => ({ name: n, query: { range: '7d' } }) },
]
const CLOSED = [`project:${pb}`, `organization:${B.id}`, 'instance', 'project:nope', `organization:${A.id}x`, 'somewhere', `project:${pa}\nproject:${pb}`, '']

test('a session of single sign-on: views, pins and filters of its own organization work, everything else stays closed', async () => {
  for (const who of [ana, boss]) { // an instance admin's session does not carry their rights
    const b = await provider(who)
    for (const { kind, at, body } of KINDS) {
      const base = `/v1/views/${kind}`, q = `scope=${encodeURIComponent(at)}`, what = `${who.name} ${kind} ${at}`
      const names = async () => (ok(await b.req('GET', `${base}?${q}&type=post`)).views as { id: string; name?: string; label?: string }[]).map((v) => v.name ?? v.label)
      const made = ok(await b.req('POST', `${base}?${q}`, { ...body('First'), id: kind === 'documents' ? `v-${who.name}` : undefined }), 201)
      const id = (made.view ?? made.pin).id as string
      assert.ok((await names()).includes('First'), what)
      const one = `${base}/${encodeURIComponent(id)}`
      ok(await b.req('GET', `${one}?${q}`))
      ok(await b.req('PUT', `${one}?${q}`, body('Second')))
      assert.ok((await names()).includes('Second'), what)
      const inBody = await b.req('PUT', one, { ...body('Third'), scope: at })
      if (kind === 'documents') assert.equal(inBody.json.error.code, 'view_invalid', 'open, and a view of documents has no "scope" key')
      else { ok(inBody); assert.ok((await names()).includes('Third'), what) }

      for (const scope of CLOSED) {
        const s = `scope=${encodeURIComponent(scope)}`
        for (const [m, p, x] of [['GET', base], ['GET', one], ['POST', base, body('No')], ['PUT', one, body('No')], ['DELETE', one]] as const) {
          limited(await b.req(m, scope ? `${p}?${s}` : p, x), `${what}: ${m} in ${JSON.stringify(scope)}`)
          // Named twice, or in the body too: the first one in the query is the one that is checked and used.
          if (scope) limited(await b.req(m, `${p}?${s}&${q}`, x && { ...x, scope: at }), `${what}: ${m} in ${JSON.stringify(scope)} and the own one`)
          if (x) limited(await b.req(m, p, { ...x, scope }), `${what}: ${m} in ${JSON.stringify(scope)} of the body`)
          if (x) limited(await b.req(m, p, { ...x, scope: [at] }), `${what}: ${m}, a scope that is no text`)
        }
      }
      // The own organization in the query wins over another one in the body, for the check and for the write.
      if (kind !== 'documents') {
        const mixed = ok(await b.req('PUT', `${one}?${q}`, { ...body('Mixed'), scope: `project:${pb}` }))
        assert.equal((mixed.view ?? mixed.pin).id, id)
        assert.ok((await names()).includes('Mixed'), what)
      }
      ok(await b.req('DELETE', `${one}?${q}`))
      assert.equal((await b.req('GET', `${one}?${q}`)).status, 404, what)
    }
  }
  const rows = app.admin.db.prepare('SELECT scope FROM saved_views').all() as { scope: string }[]
  assert.deepEqual(rows.filter((r) => ![`project:${pa}`, `organization:${A.id}`].includes(r.scope)), [], 'nothing was written elsewhere')
})

test('a limited session does not reach the person\'s own filter of another place by its id', async () => {
  const theirs = ok(await full.req('POST', `/v1/views/activity?scope=project:${pb}`, { name: 'Globex', query: { via: 'mcp' } }), 201).view.id
  const b = await provider(ana)
  for (const [m, x] of [['GET'], ['PUT', { name: 'Taken', query: {} }], ['DELETE']] as const) {
    assert.equal((await b.req(m, `/v1/views/activity/${theirs}?scope=project:${pa}`, x)).json.error.code, 'view_not_found', m)
    limited(await b.req(m, `/v1/views/activity/${theirs}`, x), m)
  }
  assert.equal(ok(await full.req('GET', `/v1/views/activity/${theirs}`)).view.name, 'Globex')
  ok(await full.req('DELETE', `/v1/views/activity/${theirs}`))
})

test('"See as": the limit of the admin\'s session holds for views, and a person\'s filter outside the mode\'s place is not deleted', async () => {
  const own = await h.signIn(zoe.email)
  const save = async (scope: string) => ok(await own.req('POST', `/v1/views/activity?scope=${scope}`, { name: scope, query: { via: 'mcp' } }), 201).view.id as string
  const inA = await save(`organization:${A.id}`), inB = await save(`organization:${B.id}`), inPb = await save(`project:${pb}`)
  // The administrator of Acme, in through its provider.
  const b = await provider(ana)
  ok(await b.req('POST', '/v1/see-as', { userId: zoe.id, organizationId: A.id }), 201)
  assert.deepEqual(ok(await b.req('GET', `/v1/views/activity?scope=organization:${A.id}`)).views.map((v: { id: string }) => v.id), [inA])
  for (const scope of CLOSED) limited(await b.req('GET', `/v1/views/activity${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`), scope)
  assert.equal((await b.req('DELETE', `/v1/views/activity/${inA}?scope=organization:${A.id}`)).json.error.code, 'see_as_read_only')
  ok(await b.req('PATCH', '/v1/see-as', { allowChanges: true }))
  for (const id of [inB, inPb]) limited(await b.req('DELETE', `/v1/views/activity/${id}`), 'without a scope')
  limited(await b.req('DELETE', `/v1/views/activity/${inB}?scope=organization:${B.id}`), 'in the other organization')
  await b.req('DELETE', '/v1/see-as')
  // A full session in the mode for one organization: no limit of the session, but the mode's.
  const all = await h.signIn(ana.email)
  ok(await all.req('POST', '/v1/see-as', { userId: zoe.id, organizationId: A.id }), 201)
  ok(await all.req('PATCH', '/v1/see-as', { allowChanges: true }))
  assert.deepEqual(ok(await all.req('GET', '/v1/views/activity')).views.map((v: { id: string }) => v.id), [inA])
  for (const id of [inB, inPb]) assert.ok([403, 404].includes((await all.req('DELETE', `/v1/views/activity/${id}`)).status), id)
  ok(await all.req('DELETE', `/v1/views/activity/${inA}`))
  await all.req('DELETE', '/v1/see-as')
  assert.deepEqual(ok(await own.req('GET', '/v1/views/activity')).views.map((v: { id: string }) => v.id).sort(), [inB, inPb].sort())
})

// ------------------------------------------------------------------------------------------------ the Studio in general
/**
 * Addresses outside a project and an organization that the Studio calls and a limited session may not use, by reason.
 * A new closed address fails the test below: either the session may have it (the LIMITED list in src/auth/sso/reach.ts,
 * after reading what the route answers), or its reason belongs here.
 */
const STAYS_CLOSED: Record<string, string[]> = {
  'the account itself, which reaches further than the organization: address, second factor, sessions, linked accounts': [
    'DELETE /v1/auth/sessions/:sid', 'DELETE /v1/auth/sso/account/:id', 'GET /v1/auth/sign-ins', 'POST /v1/auth/2fa/disable',
    'POST /v1/auth/2fa/recovery-codes', 'POST /v1/auth/email', 'POST /v1/auth/sessions/revoke-others', 'POST /v1/auth/sso/link',
  ],
  'chat accounts speak for the person in every organization': ['DELETE /v1/auth/chat-links/:id', 'GET /v1/auth/chat-links', 'POST /v1/auth/chat-link-codes'],
  'preferences, digests and conversations of the whole person, outside any project': [
    'DELETE /v1/auth/ai/instructions/:id', 'GET /v1/auth/ai/export', 'GET /v1/auth/ai/instructions', 'GET /v1/auth/digests', 'POST /v1/ai/assistant',
    'POST /v1/auth/ai/instructions', 'PUT /v1/auth/ai/instructions/:id', 'PUT /v1/auth/digests/:id/subscription',
  ],
  'only the server\'s own dashboard: a project\'s and an organization\'s are open (their address names the place)': ['GET /v1/dashboards/:scope/:id'],
}

test('what the Studio calls inside a project and an organization is open to a limited session', async () => {
  const user = withReach(app.admin.userById(ana.id)!, { only: A.id, closed: [], noAdmin: true })
  const p: Principal = { kind: 'user', user, csrf: '' }
  const closed = (method: string, path: string) => { try { sessionGate(app, p, method, path); return false } catch (e) { return (e as { code?: string }).code === 'sso_session_limited' } }
  const routes = h.http.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/v1/'))
  // 1. Every route of a project and of an organization, whatever its method.
  const inside = (r: { path: string }, project = pa, organization = A.id) => r.path.replace(':pid', project).replace(':oid', organization).replace(/:[a-zA-Z]+(\{[^}]*\})?/g, 'x').replace(/\*$/, 'x')
  const placed = routes.filter((r) => organizationOfPath(app, inside(r)))
  assert.ok(placed.length > 300, `${placed.length} routes`)
  assert.deepEqual(placed.filter((r) => closed(r.method, inside(r))).map((r) => `${r.method} ${r.path}`), [])
  assert.ok(placed.filter((r) => /:(pid|oid)/.test(r.path)).every((r) => closed(r.method, inside(r, pb, B.id))), 'and closed in another organization')
  // 2. The other addresses in the Studio's code, matched with the routes they reach.
  const used = new Set<string>()
  const studio = join(import.meta.dirname, '../admin/src')
  for (const file of (readdirSync(studio, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))) {
    for (const [, address] of readFileSync(join(studio, file), 'utf8').matchAll(/['"`](\/v1\/(?:\$\{[^}]*\}|[^'"`?\s$])*)/g)) {
      const parts = address.replace(/\$\{[^}]*\}/g, '\0').replace(/\/$/, '').split('/')
      if (parts[2].includes('\0')) continue // the whole address is put together elsewhere
      for (const r of routes) {
        const at = r.path.split('/')
        // The address itself, or one with an id after it (`${base}/${id}`).
        if ((at.length === parts.length || (at.length === parts.length + 1 && at.at(-1)!.startsWith(':'))) && at.every((s, i) => s === parts[i] || s.startsWith(':') || parts[i]?.includes('\0'))) used.add(`${r.method} ${r.path}`)
      }
    }
  }
  const outside = [...used].map((x) => x.split(' ') as [string, string]).filter(([, path]) => !organizationOfPath(app, inside({ path })))
  for (const x of ['GET /v1/auth/me', 'GET /v1/views/:kind', 'DELETE /v1/views/:kind/:id', 'GET /v1/auth/digests']) assert.ok(outside.some(([m, path]) => `${m} ${path}` === x), `${x} is found in the Studio's code`)
  const refused = outside.filter(([m, path]) => !path.startsWith('/v1/instance') && closed(m, inside({ path }))).map((x) => x.join(' ')).sort()
  assert.deepEqual(refused, Object.values(STAYS_CLOSED).flat().sort())
  // Server admin stays closed, but for which modules exist and are on: every signed-in person reads that.
  assert.deepEqual(outside.filter(([m, path]) => path.startsWith('/v1/instance') && !closed(m, inside({ path }))).map((x) => x.join(' ')), ['GET /v1/instance/modules'])
})

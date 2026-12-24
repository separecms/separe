// 0.18 (WS-O3): the organization boundary, checked route by route. The test walks every route registered on the HTTP
// app (Hono's route table, so a new route is covered the day it is added) and every MCP tool a credential is offered,
// and calls each one as a principal of organization A with organization B's identifiers. Nothing may succeed, no
// response may name anything of B that the request did not already name, and B's state must be unchanged afterwards.
// A route that has to answer B's ids on purpose (public delivery, sign-in) is listed in PUBLIC with the reason.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
const person = (email: string) => app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
const ok = <T extends { status: number; text: string }>(r: T, what: string): T => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${r.text.slice(0, 300)}`); return r }

// Every optional module on, so their routes are walked too (a module that is off answers 404 before any access check).
ok(await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: true, forms: true, automations: true, firewall: true, translation: true, analytics: true, profiles: false } } }), 'modules')
const A = app.admin.project(h.pid)!.organizationId
const PA = h.pid

// ---------------------------------------------------------------- organization B, with one of everything
const B = ok(await call('POST', '/v1/organizations', { body: { name: 'Bravo Secret Org', slug: 'bravo-secret' } }), 'org B').json.organization.id as string
const bBoss = person('boss@bravo-secret.test')
ok(await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'boss@bravo-secret.test', role: 'administrator' } }), 'B admin')
const bs = await h.login('boss@bravo-secret.test', PW)
const asB: CallOpts = { cookie: bs.cookie, csrf: bs.csrf }
const PB = ok(await call('POST', `/v1/organizations/${B}/projects`, { ...asB, body: { name: 'Bravo hidden project' } }), 'PB').json.project.id as string
ok(await call('PATCH', `/v1/projects/${PB}/datasets/production`, { ...asB, body: { visibility: 'private' } }), 'private dataset')
ok(await call('POST', `/v1/projects/${PB}/datasets`, { ...asB, body: { name: 'bravodata', visibility: 'private' } }), 'second dataset')
ok(await call('POST', `/v1/projects/${PB}/schema/deploy`, { ...asB, body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }), 'B schema')
ok(await call('POST', `/p/${PB}/v1/data/mutate/production`, { ...asB, body: { mutations: [{ create: { _id: 'bravo-doc-1', _type: 'post', title: 'Bravo confidential' } }] } }), 'B doc')
person('worker@bravo-secret.test')
ok(await call('POST', `/v1/projects/${PB}/members`, { ...asB, body: { email: 'worker@bravo-secret.test', role: 'editor' } }), 'B worker')
const bOrgToken = ok(await call('POST', `/v1/organizations/${B}/tokens`, { ...asB, body: { currentPassword: PW, label: 'Bravo robot', role: 'administrator' } }), 'B org token').json
const bProjectToken = ok(await call('POST', `/v1/projects/${PB}/tokens`, { ...asB, body: { label: 'Bravo website token', role: 'viewer' } }), 'B token').json
const bOrgInvite = ok(await call('POST', `/v1/organizations/${B}/members`, { ...asB, body: { email: 'invitee@bravo-secret.test' } }), 'B org invite').json.invitation.id as string
const bProjectInvite = ok(await call('POST', `/v1/projects/${PB}/members`, { ...asB, body: { email: 'pinvitee@bravo-secret.test', role: 'viewer' } }), 'B project invite').json
const bHook = ok(await call('POST', `/v1/projects/${PB}/hooks`, { ...asB, body: { name: 'Bravo hook', url: 'https://bravo-hook.example/x', events: ['published'] } }), 'B hook').json
const bHookId = (bHook.hook ?? bHook).id as string
const bPat = ok(await call('POST', '/v1/auth/agent-tokens', { ...asB, body: { currentPassword: PW, label: 'Bravo agent', organizations: [{ id: B }] } }), 'B pat').json
const bInviteId = (bProjectInvite.invitation?.id ?? '') as string

/** Everything of B that must never reach A unless A's request named it. */
const SECRETS = [B, PB, 'Bravo', 'bravo', bBoss.id, bOrgToken.token.id, bOrgToken.token.prefix, bProjectToken.token.id, bOrgInvite, bInviteId, bHookId, bPat.token?.id ?? bPat.id].filter(Boolean) as string[]
const leaks = (text: string, named: string) => SECRETS.filter((s) => text.includes(s) && !named.includes(s))

// ---------------------------------------------------------------- organization A's principals (none is the superadmin)
for (const e of ['admin@alpha.test', 'dev@alpha.test', 'member@alpha.test']) person(e)
ok(await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'admin@alpha.test', role: 'administrator' } }), 'A admin')
ok(await call('POST', `/v1/organizations/${A}/members`, { body: { email: 'dev@alpha.test', role: 'developer' } }), 'A dev')
ok(await call('POST', `/v1/projects/${PA}/members`, { body: { email: 'member@alpha.test', role: 'editor' } }), 'A member')
const s = { admin: await h.login('admin@alpha.test', PW), dev: await h.login('dev@alpha.test', PW), member: await h.login('member@alpha.test', PW) }
const asAdmin: CallOpts = { cookie: s.admin.cookie, csrf: s.admin.csrf }
const aOrgAdmin = ok(await call('POST', `/v1/organizations/${A}/tokens`, { ...asAdmin, body: { currentPassword: PW, label: 'Alpha robot', role: 'administrator' } }), 'A org token').json.secret as string
const aOrgDev = ok(await call('POST', `/v1/organizations/${A}/tokens`, { ...asAdmin, body: { currentPassword: PW, label: 'Alpha dev robot', role: 'developer' } }), 'A dev token').json.secret as string
const aPat = ok(await call('POST', '/v1/auth/agent-tokens', { ...asAdmin, body: { currentPassword: PW, label: 'alpha agent', organizations: [{ id: A }] } }), 'A pat').json.secret as string
const aProjectToken = await h.token(['admin'])

type Who = { label: string; opts: CallOpts }
const PRINCIPALS: Who[] = [
  { label: 'A administrator', opts: asAdmin },
  { label: 'A developer', opts: { cookie: s.dev.cookie, csrf: s.dev.csrf } },
  { label: 'A member', opts: { cookie: s.member.cookie, csrf: s.member.csrf } },
  { label: 'A organization token (administrator)', opts: { token: aOrgAdmin } },
  { label: 'A organization token (developer)', opts: { token: aOrgDev } },
  { label: 'A project token (admin)', opts: { token: aProjectToken } },
  { label: 'anonymous', opts: { anonymous: true } },
]

// ---------------------------------------------------------------- the walk
/** B's id for a route parameter, by the parameter and the segment before it. */
function fill(path: string, dataset = 'production'): string {
  const segs = path.split('/')
  const org = path.startsWith('/v1/organizations')
  return segs.map((seg, i) => {
    if (seg === '*') return 'x'
    const m = /^:([A-Za-z_]+)(\{.*\})?$/.exec(seg)
    if (!m) return seg
    const name = m[1], prev = segs[i - 1]
    if (name === 'pid') return PB
    if (name === 'oid') return B
    if (name === 'ver' || name === 'v') return 'v1'
    if (name === 'dataset') return dataset
    if (name === 'userId' || name === 'uid') return bBoss.id
    if (name === 'type') return 'post'
    if (name === 'docId') return 'bravo-doc-1'
    if (name === 'name' && prev === 'datasets') return 'bravodata'
    if (name === 'id') {
      if (prev === 'tokens') return org ? bOrgToken.token.id : bProjectToken.token.id
      if (prev === 'invitations') return org ? bOrgInvite : bInviteId
      if (prev === 'hooks') return bHookId
      if (prev === 'users') return bBoss.id
      if (prev === 'agent-tokens') return bPat.token?.id ?? 'x'
      return 'bravo-doc-1'
    }
    return 'x'
  }).join('/')
}

/** Routes that serve B's ids to everyone on purpose (no credential involved), with the reason. */
const PUBLIC: [RegExp, string][] = [
  [/^GET \/v1\/skills\/:name/, 'agent skills are public documentation'],
  [/^GET \/admin\//, 'the Studio SPA shell'],
  [/^GET \/v1\/auth\/sso\/callback\/:oid$/, 'the way back from a provider: without a sign-in of this browser it goes to the sign-in page, the same for every id (test/sso-protocol.test.ts)'],
]
const isPublic = (key: string) => PUBLIC.some(([re]) => re.test(key))

const routes = (() => {
  const seen = new Set<string>()
  const out: { method: string; path: string }[] = []
  for (const r of (h.http as unknown as { routes: { method: string; path: string }[] }).routes) {
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) || !r.path.includes(':')) continue
    const key = `${r.method} ${r.path}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r)
  }
  return out
})()

/** B's state as the superadmin sees it, for the before/after comparison. */
async function snapshotB() {
  const strip = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (k, v) => (['lastUsedAt', 'usage', 'apiRequestsThisMonth', 'updatedAt'].includes(k) ? undefined : v)))
  const get = async (p: string) => strip((await call('GET', p)).json)
  return JSON.stringify(await Promise.all([
    get(`/v1/organizations/${B}`), get(`/v1/organizations/${B}/members`), get(`/v1/organizations/${B}/tokens`), get(`/v1/organizations/${B}/projects?archived=include`),
    get(`/v1/projects/${PB}`), get(`/v1/projects/${PB}/members`), get(`/v1/projects/${PB}/tokens`), get(`/v1/projects/${PB}/hooks`),
    get(`/p/${PB}/v1/data/query/production?query=${encodeURIComponent('*[!(_id in path("_.**"))]{_id,_rev,title}')}&perspective=raw`),
    get(`/p/${PB}/v1/data/query/bravodata?query=${encodeURIComponent('count(*)')}`),
  ]))
}

test('the walk covers the route table', () => {
  assert.ok(routes.length > 300, `only ${routes.length} routes with parameters`)
  assert.ok(routes.some((r) => r.path.startsWith('/v1/organizations/:oid')))
  assert.ok(routes.some((r) => r.path.startsWith('/p/:pid/')))
})

test('every route, as every principal of A, with B\'s ids: refused, nothing of B in the answer, B unchanged', async () => {
  const before = await snapshotB()
  const problems: string[] = []
  // A plausible body and query, so routes that check their input before anything else get as far as the access check.
  const BODY = { query: '*', mutations: [{ create: { _id: 'walk-x', _type: 'post', title: 'walk' } }], actions: [{ actionType: 'sanity.action.document.publish', draftId: 'drafts.bravo-doc-1', publishedId: 'bravo-doc-1' }],
    url: 'https://walk.example/x.png', organizationId: A, name: 'walk', label: 'walk', email: 'walk@alpha.test', role: 'viewer', visibility: 'public', origin: 'https://walk.example', events: ['published'], enabled: [], ids: ['bravo-doc-1'] }
  for (const who of PRINCIPALS) {
    for (const r of routes) for (const dataset of r.path.includes(':dataset') ? ['production', 'nodataset'] : ['production']) {
      const key = `${r.method} ${r.path}`
      const path = fill(r.path, dataset) + (r.method === 'GET' ? '?query=*' : '')
      const res = await call(r.method, path, { ...who.opts, ...(r.method === 'GET' || r.method === 'DELETE' ? {} : { body: BODY }) })
      const leaked = leaks(res.text, path)
      if (process.env.WALK_STATS) console.log('WALK', /* WALK_STATS=1 prints every call, for reviewing new routes */ who.label, res.status, r.method, path, res.text.slice(0, 160).replace(/\n/g, ' '))
      if (leaked.length) problems.push(`${who.label}: ${r.method} ${path} → ${res.status} names ${leaked.join(', ')}: ${res.text.slice(0, 200)}`)
      // Only refusals: 401, 403, 404 and 405, or 400/422 for input checked before anything is looked up.
      if (res.status < 400 && !isPublic(key) && !/^(GET|POST) \/(v1\/skills|v1\/docs)/.test(key)) {
        // A route without B's ids in its path answers for A (e.g. /v1/skills/:name); only B-scoped paths must refuse.
        if (path.includes(PB) || path.includes(B) || SECRETS.some((x) => path.includes(x))) problems.push(`${who.label}: ${r.method} ${path} → ${res.status}: ${res.text.slice(0, 200)}`)
      }
    }
  }
  assert.deepEqual(problems, [])
  assert.equal(await snapshotB(), before, 'B changed during the walk')
})

test('every instance-level read (no ids in the path), as every principal of A, even when asked for B: nothing of B', async () => {
  const problems: string[] = []
  const reads = [...new Set((h.http as unknown as { routes: { method: string; path: string }[] }).routes
    .filter((r) => r.method === 'GET' && !r.path.includes(':') && !r.path.includes('*')).map((r) => r.path))]
  assert.ok(reads.length > 40, `${reads.length} instance-level reads`)
  for (const who of PRINCIPALS) {
    for (const path of reads) {
      // Filters a caller can pass: B's ids must not widen what A sees.
      for (const qs of ['', `?projectId=${PB}&organizationId=${B}&project=${PB}&limit=500`]) {
        const res = await call('GET', path + qs, who.opts)
        const leaked = leaks(res.text, qs)
        if (leaked.length) problems.push(`${who.label}: GET ${path}${qs} → ${res.status} names ${leaked.join(', ')}: ${res.text.slice(0, 200)}`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

test('the walk is not vacuous: B\'s own administrator gets answers on the same paths', async () => {
  for (const p of [`/v1/projects/${PB}`, `/v1/organizations/${B}/members`, `/v1/projects/${PB}/hooks`, `/v1/projects/${PB}/tokens`]) {
    const r = await call('GET', p, asB)
    assert.equal(r.status, 200, p)
    assert.ok(SECRETS.some((x) => r.text.includes(x) && !p.includes(x)), p)
  }
})

// ---------------------------------------------------------------- MCP: every tool, resource and prompt
test('MCP: every tool a credential of A is offered refuses B\'s project and organization', async () => {
  const problems: string[] = []
  for (const [label, secret] of [['org admin token', aOrgAdmin], ['org developer token', aOrgDev], ['personal agent token', aPat], ['project token', aProjectToken]] as const) {
    let n = 0
    const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: ++n, method, params } }))
    const list = await rpc('tools/list')
    const tools = (list.json.result?.tools ?? []) as { name: string; inputSchema: { properties?: Record<string, unknown> } }[]
    assert.ok(tools.length > 10, `${label}: ${tools.length} tools`)
    for (const t of tools) {
      // B's ids in every argument the tool takes (TES-526: a tool refuses arguments it does not have before it runs).
      const all = { projectId: PB, organizationId: B, organization: B, id: 'bravo-doc-1', dataset: 'production', path: `/v1/projects/${PB}`, query: '*', name: 'x', type: 'post' }
      const args = { project: PB, ...Object.fromEntries(Object.entries(all).filter(([k]) => k in (t.inputSchema.properties ?? {}))) }
      const named = JSON.stringify(args)
      const r = await rpc('tools/call', { name: t.name, arguments: args })
      if (process.env.WALK_STATS) console.log('MCPWALK', label, t.name, r.text.slice(0, 200).replace(/\n/g, ' '))
      const leaked = leaks(r.text, named)
      if (leaked.length) problems.push(`${label} ${t.name} names ${leaked.join(', ')}: ${r.text.slice(0, 200)}`)
      if (!r.json.error && r.json.result?.isError !== true && !['list_projects', 'list_organizations', 'describe_api'].includes(t.name)) {
        // Tools without a project argument run in A's default project; they must not have reached B.
        if (/bravo|Bravo/.test(r.text.replace(named, ''))) problems.push(`${label} ${t.name} succeeded with B's ids: ${r.text.slice(0, 200)}`)
      }
    }
    for (const uri of [`separe://${PB}/schema`, `separe://${PB}/llms.txt`, `separe://${PB}/doc/bravo-doc-1`]) {
      const r = await rpc('resources/read', { uri })
      if (!r.json.error) problems.push(`${label} resources/read ${uri} answered`)
      if (leaks(r.text, uri).length) problems.push(`${label} resources/read ${uri} leaks`)
    }
    const prompts = ((await rpc('prompts/list')).json.result?.prompts ?? []) as { name: string }[]
    for (const p of prompts) {
      const r = await rpc('prompts/get', { name: p.name, arguments: { project: PB } })
      if (!r.json.error) problems.push(`${label} prompts/get ${p.name} answered for B`)
    }
  }
  assert.deepEqual(problems, [])
})

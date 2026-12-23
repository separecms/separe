// TES-861: the role matrix (test/role-matrix.ts) over HTTP and MCP. Every person of the demo signs in (or is refused),
// and each check below compares what the server answers with the matrix: roles and permissions per project, what each
// person may open and change, whom they see and may mention, and what the agents acting for them may do. A refusal is
// always a machine-readable error with a hint.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file
import { AGENTS, AREAS, GRANTS, LISTED, PEOPLE, STUDIO_ONLY, permissionsIn, person, type Area, type Person, type ProjectKey } from './role-matrix.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-role-matrix-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir })
const http = createHttpApp(app)
const pids: Record<ProjectKey, string> = { demo: seeded.project.id, acme: seeded.organizations.acme!.projectId }
const oids: Record<ProjectKey, string> = { demo: seeded.organizations.demo!.id, acme: seeded.organizations.acme!.id }
const userId = (key: string) => app.admin.userByEmail(person(key).email)?.id

interface Res { status: number; json: any }
async function call(method: string, path: string, o: { cookie?: string; csrf?: string; token?: string; body?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = { accept: 'application/json, text/event-stream' }
  if (o.cookie) headers.cookie = o.cookie
  if (o.csrf) headers['x-csrf-token'] = o.csrf
  if (o.token) headers.authorization = `Bearer ${o.token}`
  if (o.body !== undefined) headers['content-type'] = 'application/json'
  const r = await http.request(`http://cms.test${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) })
  const text = await r.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: r.status, json }
}
/** A refusal: 403 or 404 with a stable code and a hint (the next step for the person or agent). */
function refused(r: Res, what: string) {
  assert.ok(r.status === 403 || r.status === 404, `${what}: expected 403 or 404, got ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`)
  assert.match(String(r.json?.error?.code), /^[a-z_]+$/, `${what}: a machine-readable code`)
  assert.ok(r.json?.error?.hint, `${what}: a hint (${JSON.stringify(r.json?.error)})`)
}
const allowed = (r: Res, what: string) => assert.ok(r.status < 300, `${what}: expected success, got ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`)

// Sessions, once per person.
const sessions = new Map<string, { cookie: string; csrf: string }>()
async function signIn(p: Person) {
  const r = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: p.email, password: 'demo' }) })
  const json = await r.json() as any
  return { status: r.status, json, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '' }
}
const active = PEOPLE.filter((p) => p.account === 'active')
for (const p of active) {
  const s = await signIn(p)
  assert.equal(s.status, 200, `${p.key} signs in: ${JSON.stringify(s.json)}`)
  sessions.set(p.key, { cookie: s.cookie, csrf: s.json.csrfToken })
}
const as = (key: string) => sessions.get(key)!
const fill = (path: string, project: ProjectKey = 'demo') => path.replace('{pid}', pids[project]).replace('{oid}', oids[project])

// A valid page draft, so publishing can be tried (as a dry run) by everyone.
assert.equal((await call('POST', `/p/${pids.demo}/v1/data/mutate/production`, { ...as('demo'), body: { mutations: [{ createOrReplace: { _id: 'drafts.role-matrix-page', _type: 'page', title: { en: 'Role matrix' }, slug: { _type: 'slug', current: 'role-matrix' } } }] } })).status, 200)

test('a disabled account and an invitation nobody accepted cannot sign in', async () => {
  for (const p of PEOPLE.filter((x) => x.account !== 'active')) {
    const s = await signIn(p)
    assert.equal(s.status, 401, `${p.key}: ${JSON.stringify(s.json)}`)
    assert.equal(s.json.error.code, 'invalid_credentials', 'the same answer as a wrong password: no hint whether the account exists')
  }
  // The disabled account is still a member (admins see its status); the invitation is listed for admins only.
  const members = (await call('GET', `/v1/projects/${pids.demo}/members`, as('priya'))).json.members
  assert.equal(members.find((m: any) => m.email === person('marek').email)?.status, 'disabled')
  assert.ok(!members.some((m: any) => m.email === person('new-writer').email))
  const inv = (await call('GET', `/v1/projects/${pids.demo}/invitations`, as('priya'))).json
  assert.ok(JSON.stringify(inv).includes(person('new-writer').email))
})

test('each person\'s role and permissions in each project', async () => {
  for (const p of active) {
    for (const project of ['demo', 'acme'] as const) {
      const r = await call('GET', `/v1/projects/${pids[project]}`, as(p.key))
      const place = p.projects[project]
      if (!place) { refused(r, `${p.key} opens the ${project} project`); assert.equal(r.status, 404, 'another organization\'s project does not exist for them'); continue }
      allowed(r, `${p.key} opens the ${project} project`)
      assert.equal(r.json.role, place.role, `${p.key} in ${project}: role`)
      assert.equal(r.json.customRole?.name ?? undefined, place.custom, `${p.key} in ${project}: custom role`)
      assert.equal(r.json.organizationRole ?? undefined, place.organizationRole, `${p.key} in ${project}: organization role`)
      assert.deepEqual([...r.json.permissions].filter((x: string) => x !== 'ai:use').sort(), [...GRANTS[place.custom ?? place.role]].sort(), `${p.key} in ${project}: permissions`)
      assert.deepEqual(r.json.scope.datasets, place.datasets ?? null, `${p.key} in ${project}: datasets`)
      assert.deepEqual(r.json.scope.types.read, place.readTypes ? [...place.readTypes, 'separe.privateMedia'] : null, `${p.key} in ${project}: readable types`)
    }
    // The projects list names the same places (the demo's use-case projects have their own members: demo-use-cases).
    const useCases = new Set(seeded.useCases.map((u) => u.projectId))
    const list = (await call('GET', '/v1/projects', as(p.key))).json.projects.map((x: any) => x.id).filter((id: string) => !useCases.has(id)).sort()
    assert.deepEqual(list, (Object.keys(p.projects) as ProjectKey[]).map((k) => pids[k]).sort(), `${p.key}: the projects they see`)
  }
})

/** May this person do this in the Demo site (and its organization)? */
const mayIn = (p: Person, a: Area) => a.perm ? permissionsIn(p, 'demo').includes(a.perm)
  : a.who === 'instance-admin' ? !!p.instanceAdmin : !!p.instanceAdmin || p.organizations.demo === 'administrator'

test('what each person may open and change over HTTP in the Demo site', async () => {
  for (const p of active) {
    for (const a of AREAS) {
      const r = await call(a.method, fill(a.path), { ...as(p.key), body: a.body })
      if (mayIn(p, a)) { allowed(r, `${p.key}: ${a.label}`); continue }
      refused(r, `${p.key}: ${a.label}`)
      // TES-902: outside the project (or its organization) the answer is the one for an unknown id; a member lacking the
      // permission gets 403 with the permission it lacks.
      if (a.who === 'instance-admin') assert.equal(r.status, 403, `${p.key}: ${a.label}`)
      else if (a.perm ? !p.projects.demo : !p.projects.demo && !p.organizations.demo) {
        assert.deepEqual([r.status, r.json.error.code], [404, a.perm ? 'not_found' : 'organization_not_found'], `${p.key} (outside): ${a.label}`)
      } else assert.equal(r.status, 403, `${p.key} (a member): ${a.label}: ${JSON.stringify(r.json?.error)}`)
    }
  }
})

test('what each person reads: private types, private fields, submissions and other datasets', async () => {
  const q = async (key: string, query: string, dataset = 'production') => call('GET', `/p/${pids.demo}/v1/data/query/${dataset}?perspective=raw&query=${encodeURIComponent(query)}`, as(key))
  for (const p of active.filter((x) => x.projects.demo)) {
    assert.equal((await q(p.key, 'count(*[_type == "handbook"]) > 0')).json.result, p.sees.handbook, `${p.key}: the private type handbook`)
    assert.equal((await q(p.key, '*[_type == "project"][0].budget != null')).json.result, p.sees.privateFields, `${p.key}: private fields`)
    const subs = await call('GET', `/p/${pids.demo}/v1/forms/production/submissions?pageSize=1`, as(p.key))
    assert.equal(subs.status === 200 && (subs.json.total ?? subs.json.submissions?.length ?? 0) > 0, p.sees.submissions, `${p.key}: form submissions ${JSON.stringify(subs.json).slice(0, 120)}`)
    // TES-865: GROQ answers the same (a reader without content:private-fields counts no submission).
    assert.equal((await q(p.key, 'count(*[_type == "contact"]) > 0')).json.result, p.sees.submissions, `${p.key}: form submissions over GROQ`)
    const datasets = p.projects.demo!.datasets
    const staging = await q(p.key, 'count(*)', 'staging')
    if (!datasets || datasets.includes('staging')) allowed(staging, `${p.key}: the staging dataset`)
    else refused(staging, `${p.key}: the staging dataset`)
  }
})

test('who sees whom: member lists, emails, account details and the organization', async () => {
  const demoMembers = new Set(LISTED.demoMembers.map(userId))
  for (const p of active) {
    const list = await call('GET', `/v1/projects/${pids.demo}/members`, as(p.key))
    if (!p.projects.demo) { refused(list, `${p.key}: the Demo site's members`); assert.equal(list.status, 404, `${p.key}: outside the Demo site`); continue }
    const ids = new Set(list.json.members.map((m: any) => m.id))
    for (const id of demoMembers) assert.ok(ids.has(id), `${p.key} sees every member of the Demo site`)
    for (const k of LISTED.notDemoMembers) assert.ok(!ids.has(userId(k)), `${p.key}: ${k} is not listed`)
    const withEmail = list.json.members.every((m: any) => typeof m.email === 'string')
    const withAccount = list.json.members.every((m: any) => 'status' in m && 'lastLoginAt' in m && 'twoFactor' in m)
    assert.equal(withEmail, p.sees.memberEmails, `${p.key}: members' emails`)
    assert.equal(withAccount, p.sees.memberAccounts, `${p.key}: members' account details`)
    if (!p.sees.memberAccounts) assert.ok(list.json.members.every((m: any) => !('status' in m) && !('lastLoginAt' in m) && !('isInstanceAdmin' in m)), `${p.key}: no account details at all`)
    // One member's page and the export say the same.
    const one = (await call('GET', `/v1/projects/${pids.demo}/members/${userId('marek')}`, as(p.key))).json.member
    assert.equal('email' in one, p.sees.memberEmails, `${p.key}: a member's page, email`)
    assert.equal('status' in one, p.sees.memberAccounts, `${p.key}: a member's page, account`)
    const exp = (await call('GET', `/v1/projects/${pids.demo}/members/export?format=json`, as(p.key))).json.members
    assert.equal(exp.every((m: any) => 'status' in m), p.sees.memberAccounts, `${p.key}: the export's account columns`)
  }
  // The organizations: administrators see everyone, the emails and the account status; others see the people they share a
  // project with and (TES-865) the organization's administrators, by name only.
  for (const p of active) {
    for (const org of ['demo', 'acme'] as const) {
      const r = await call('GET', `/v1/organizations/${oids[org]}/members`, as(p.key))
      const how = p.sees.orgMembers[org]
      if (!how) { refused(r, `${p.key}: the ${org} organization's members`); continue }
      allowed(r, `${p.key}: the ${org} organization's members`)
      assert.equal(r.json.visibility, how === 'all' ? 'all' : 'shared-projects', `${p.key} in the ${org} organization`)
      assert.equal(r.json.members.every((m: any) => 'status' in m), how === 'all', `${p.key}: account status in the ${org} organization`)
      assert.equal(r.json.members.every((m: any) => typeof m.email === 'string'), how === 'all', `${p.key}: emails in the ${org} organization`)
      if (how !== 'all') assert.ok(r.json.members.every((m: any) => !('email' in m)), `${p.key}: no email at all in the ${org} organization`)
      if (how !== 'all') assert.equal(r.json.invitations.length, 0, `${p.key}: no invitations outside administrators`)
      if (org === 'acme' && how === 'shared-projects') {
        const ids = new Set(r.json.members.map((m: any) => m.userId))
        for (const k of LISTED.acmeSharedProject) assert.ok(ids.has(userId(k)), `${p.key} sees ${k} (a shared project)`)
        for (const k of LISTED.acmeAdministrators) assert.ok(ids.has(userId(k)), `${p.key} sees ${k} (an administrator of the organization)`)
      }
    }
  }
})

test('whom each person may mention in a post', async () => {
  for (const p of active) {
    const r = await call('GET', `/p/${pids.demo}/v1/mentions/production/people?documentId=hello-world`, as(p.key))
    if (!p.mentions) { refused(r, `${p.key}: mention people`); continue }
    allowed(r, `${p.key}: mention people`)
    const ids = new Set(r.json.people.map((x: any) => x.id))
    for (const k of LISTED.mentionableInPost) assert.ok(ids.has(userId(k)), `${p.key} may mention ${k}`)
    for (const k of LISTED.notMentionableInPost) assert.ok(!ids.has(userId(k)), `${p.key} may not mention ${k}`)
    assert.equal(r.json.people.every((x: any) => typeof x.email === 'string'), p.sees.memberEmails, `${p.key}: emails in the mention picker`)
  }
})

// ---------------------------------------------------------------- agents acting for people
const tokens: Record<string, string> = { ...seeded.connections!.tokens, ...(seeded.connections!.oauth ? { [seeded.connections!.oauth.key]: seeded.connections!.oauth.accessToken } : {}) }
async function mcp(token: string, method: string, params?: unknown, path = '/mcp') { return call('POST', path, { token, body: { jsonrpc: '2.0', id: 1, method, params } }) }
async function tool(token: string, name: string, args: Record<string, unknown>) {
  const r = await mcp(token, 'tools/call', { name, arguments: args })
  const text = r.json?.result?.content?.[0]?.text ?? ''
  let data: any = text
  try { data = JSON.parse(text) } catch { /* text */ }
  return { ok: r.json?.result?.isError === false, data }
}
const toolRefused = (t: { ok: boolean; data: any }, code: string | RegExp, what: string) => {
  assert.equal(t.ok, false, `${what}: refused`)
  assert.match(String(t.data?.error?.code), code instanceof RegExp ? code : new RegExp(`^${code}$`), `${what}: ${JSON.stringify(t.data).slice(0, 200)}`)
  assert.ok(t.data?.error?.hint, `${what}: a hint`)
}

test('the seed has an OAuth grant for Freya and agent tokens for Mira, Leo and Priya', () => {
  assert.deepEqual(Object.keys(tokens).sort(), AGENTS.map((a) => a.key).sort())
})

test('agents acting for people: tools, calls allowed and refused, agent boundaries', async () => {
  const pid = pids.demo
  for (const a of AGENTS) {
    const t = tokens[a.key]
    const names: string[] = (await mcp(t, 'tools/list', undefined, `/mcp?project=${pid}`)).json.result.tools.map((x: any) => x.name)
    for (const n of a.tools.has) assert.ok(names.includes(n), `${a.key}'s ${a.kind} lists ${n}`)
    for (const n of a.tools.lacks) assert.ok(!names.includes(n), `${a.key}'s ${a.kind} does not list ${n}`)
    assert.ok((await tool(t, 'query', { project: pid, query: 'count(*[_type == "post"])' })).ok, `${a.key}: query`)
    const draft = await tool(t, 'create_document', { project: pid, type: 'page', id: `role-matrix-${a.key}`, attributes: { title: { en: `By ${a.key}'s agent` }, slug: { _type: 'slug', current: `role-matrix-${a.key}` } } })
    assert.ok(draft.ok, `${a.key}: a draft ${JSON.stringify(draft.data).slice(0, 200)}`)
    const pub = await tool(t, 'publish', { project: pid, ids: ['role-matrix-page'], dryRun: true })
    if (a.publish) assert.ok(pub.ok, `${a.key}: publish (dry run) ${JSON.stringify(pub.data).slice(0, 200)}`)
    else toolRefused(pub, 'forbidden', `${a.key}: publish`)
    const members = await tool(t, 'call_api', { project: pid, method: 'GET', path: `/v1/projects/${pid}/members` })
    if (a.listsMembers) assert.ok(members.ok && members.data.members.length > 0, `${a.key}: the members over call_api`)
    else toolRefused(members, 'forbidden', `${a.key}: the members over call_api`)
    // Agents never change members or the project's name, whatever the person's role.
    for (const s of STUDIO_ONLY) toolRefused(await tool(t, 'call_api', { project: pid, method: s.method, path: fill(s.path), body: s.body }), 'studio_only', `${a.key}: ${s.label}`)
    // Whom an agent may mention: the same people, without emails (emails are for people in the Studio).
    const ment = await tool(t, 'list_mentionable_people', { project: pid, documentId: 'hello-world' })
    assert.ok(ment.ok, `${a.key}: mentionable people ${JSON.stringify(ment.data).slice(0, 200)}`)
    assert.ok(ment.data.people.length > 0 && ment.data.people.every((x: any) => !x.email), `${a.key}: no emails for agents`)
    // The organization's members: no emails and no account status for an agent of a non-administrator.
    const org = await tool(t, 'call_api', { method: 'GET', path: `/v1/organizations/${oids.demo}/members` })
    assert.ok(org.ok, `${a.key}: the organization's members ${JSON.stringify(org.data).slice(0, 200)}`)
    assert.ok(org.data.members.length > 0 && org.data.members.every((m: any) => !('email' in m) && !('status' in m)), `${a.key}: no emails or status in the organization list`)
    // Another organization's project.
    const acme = await tool(t, 'query', { project: pids.acme, query: 'count(*)', perspective: 'raw' })
    if (a.reachesAcme) assert.ok(acme.ok, `${a.key}: the Acme website`)
    else {
      // TES-902: the same answer as for a project id nobody has (nothing tells the agent that the project exists).
      toolRefused(acme, 'project_not_allowed', `${a.key}: the Acme website`)
      const unknown = await tool(t, 'query', { project: 'zzzzzzzz', query: 'count(*)', perspective: 'raw' })
      assert.deepEqual(JSON.parse(JSON.stringify(acme.data).split(pids.acme).join('<id>')), JSON.parse(JSON.stringify(unknown.data).split('zzzzzzzz').join('<id>')), `${a.key}: the Acme website answers like an unknown project`)
    }
  }
})

test('TES-861, TES-865: an organization member list keeps account status and emails to administrators', async () => {
  const oid = oids.demo
  // A member in the Studio: names, no emails, no status; searching by an address finds nobody, by a name finds them.
  const mine = (await call('GET', `/v1/organizations/${oid}/members?q=${encodeURIComponent('mira@')}`, as('ines'))).json
  assert.equal(mine.members.length, 0, 'an address is not found by searching for it')
  const named = (await call('GET', `/v1/organizations/${oid}/members?q=Mira`, as('ines'))).json
  assert.equal(named.members.length, 1)
  assert.ok(!('email' in named.members[0]) && !('status' in named.members[0]) && !('twoFactor' in named.members[0]))
  // An administrator: the emails and the status of the disabled account; a search by email works.
  const admin = (await call('GET', `/v1/organizations/${oid}/members`, as('henrik'))).json
  assert.equal(admin.members.find((m: any) => m.userId === userId('marek'))?.status, 'disabled')
  assert.equal((await call('GET', `/v1/organizations/${oid}/members?q=${encodeURIComponent('mira@')}`, as('henrik'))).json.members.length, 1)
  // An agent acting for a member: no emails, and searching by an address finds nobody.
  const found = await tool(tokens.leo, 'call_api', { method: 'GET', path: `/v1/organizations/${oid}/members`, query: { q: 'mira@example.com' } })
  assert.ok(found.ok, JSON.stringify(found.data).slice(0, 200))
  assert.equal(found.data.members.length, 0, 'an address is not found by searching for it')
  const byName = await tool(tokens.leo, 'call_api', { method: 'GET', path: `/v1/organizations/${oid}/members`, query: { q: 'Mira' } })
  assert.equal(byName.data.members.length, 1)
  assert.ok(!('email' in byName.data.members[0]))
})

test('TES-865: settings.members.showEmails shows the members\' emails to every member in the Studio, never to agents', async () => {
  const patch = (body: unknown) => call('PATCH', `/v1/projects/${pids.demo}`, { ...as('priya'), body })
  const viewerSees = async () => (await call('GET', `/v1/projects/${pids.demo}/members`, as('ines'))).json.members.every((m: any) => typeof m.email === 'string')
  assert.equal(await viewerSees(), false, 'off by default: names only for a viewer')
  // A bad value is refused with a code and a hint, and changes nothing.
  for (const bad of [{ showEmails: 'yes' }, { everyone: true }, []]) {
    const r = await patch({ settings: { members: bad } })
    assert.equal(r.status, 400, JSON.stringify(r.json))
    assert.equal(r.json.error.code, 'invalid_member_settings')
    assert.ok(r.json.error.hint)
  }
  // Who sees people's emails is a person's decision: an admin's agent is refused (agent boundaries).
  toolRefused(await tool(tokens.priya, 'call_api', { project: pids.demo, method: 'PATCH', path: `/v1/projects/${pids.demo}`, body: { settings: { members: { showEmails: true } } } }), 'studio_only', 'an agent turns on member emails')
  allowed(await patch({ settings: { members: { showEmails: true } } }), 'turn on')
  try {
    assert.equal(await viewerSees(), true, 'on: a viewer sees the emails')
    const one = (await call('GET', `/v1/projects/${pids.demo}/members/${userId('marek')}`, as('leo'))).json.member
    assert.equal(typeof one.email, 'string', 'on: a contributor sees a member\'s email')
    assert.ok(!('status' in one), 'the account details stay with admins')
    const ment = await tool(tokens.leo, 'list_mentionable_people', { project: pids.demo, documentId: 'hello-world' })
    assert.ok(ment.ok && ment.data.people.every((x: any) => !x.email), 'agents get no emails, whatever the setting')
  } finally {
    allowed(await patch({ settings: { members: null } }), 'turn off')
  }
  assert.equal(await viewerSees(), false)
})

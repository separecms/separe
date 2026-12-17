// TES-450 (R3, review/access): access review regressions. Organizations, roles, tokens, OAuth and MCP, tasks, plugins,
// the firewall and the activity log, each with the denial case that was missing.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { securityHarness, type Res } from './security-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const flush = () => (app.admin.db as unknown as { flush?: () => void }).flush?.()

/** Read SSE frames until `until` returns true (or the time runs out). */
async function readSse(res: Response, until: (events: { event: string; data: any }[]) => boolean, ms = 3000) {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const events: { event: string; data: any }[] = []
  const deadline = Date.now() + ms
  while (Date.now() < deadline && !until(events)) {
    const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((done) => setTimeout(() => done({ done: true, value: undefined }), deadline - Date.now()))])
    if (r.done) break
    buf += dec.decode(r.value)
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      const e: any = { event: 'message' }
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) e.event = line.slice(7)
        else if (line.startsWith('data: ')) e.data = JSON.parse(line.slice(6))
      }
      if (e.data !== undefined) events.push(e)
    }
  }
  await reader.cancel()
  return events
}

// ------------------------------------------------------------------------------------------------ activity
test('activity: tokens with activity:read but no admin never get stored email addresses (list, detail, facets, export, live, archives)', async () => {
  ok(await call('POST', `/v1/projects/${pid}/invitations`, { body: { email: 'invitee@r3.test', role: 'viewer' } }), 201)
  const m = await h.member('member@r3.test', 'editor')
  app.admin.updateUser(m.user.id, { name: 'Mia Member' })
  ok(await call('PATCH', `/v1/projects/${pid}/members/${m.user.id}`, { body: { role: 'viewer' } }))
  // An old event of an agent acting for a person, archived below.
  const old = new Date(Date.now() - 200 * 864e5)
  const month = old.toISOString().slice(0, 7)
  app.activity.store.insert({ ts: old.toISOString(), firstTs: null, count: 1, projectId: pid, organizationId: app.identity.orgs.ofProject(pid), dataset: 'production',
    category: 'access', action: 'member.added', outcome: 'success', via: 'mcp', client: null, requestId: null, actor: { kind: 'agent', id: 'pat_old', label: 'Claude (member@r3.test)' },
    target: { type: 'user', id: m.user.id, label: 'member@r3.test' }, docType: null, revision: null, summary: 'Added member@r3.test', changes: null, ip: null, userAgent: null, details: { email: 'member@r3.test', role: 'viewer' } })
  flush()
  ok(await call('POST', `/v1/projects/${pid}/activity/archive/run`, { body: {} }))

  const reader = await h.token(['activity:read'], { label: 'Log reader' })
  const as = { token: reader }
  const noEmail = (v: unknown, what: string) => assert.ok(!/[a-z]+@r3\.test/.test(JSON.stringify(v)), `${what}: ${JSON.stringify(v).slice(0, 600)}`)

  // List and detail: details.email is the person's name (or hidden for an address without an account).
  const list = ok(await call('GET', `/v1/projects/${pid}/activity?category=access&pageSize=100`, as))
  assert.ok(list.events.some((e: any) => e.action === 'invite.created'), 'the invitation is listed')
  noEmail(list, 'list')
  const roleChange = list.events.find((e: any) => e.action === 'member.role_changed')
  assert.equal(roleChange.details.email, 'Mia Member', 'the name stands for the address')
  noEmail(ok(await call('GET', `/v1/projects/${pid}/activity/${roleChange.id}`, as)), 'detail')
  // Facets: the actor labels.
  noEmail(ok(await call('GET', `/v1/projects/${pid}/activity/facets`, as)), 'facets')
  // Export, every format.
  for (const format of ['csv', 'ndjson', 'json']) {
    const r = await call('GET', `/v1/projects/${pid}/activity/export?format=${format}`, as)
    assert.equal(r.status, 200, r.text)
    assert.ok(r.text.includes('invite.created'))
    noEmail(r.text, `export ${format}`)
  }
  // A search for an address is refused (no confirming an address by filtering).
  assert.equal((await call('GET', `/v1/projects/${pid}/activity?q=member@r3.test`, as)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/activity/export?q=member@r3.test`, as)).status, 403)
  // Archive download: filtered like a narrowed reader.
  const res = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/archives/${month}`, { headers: { authorization: `Bearer ${reader}` } }) as Response
  assert.equal(res.status, 200)
  const lines = gunzipSync(Buffer.from(await res.arrayBuffer())).toString()
  assert.ok(lines.includes('pat_old'))
  noEmail(lines, 'archive')
  // Live: the backlog after the beginning of time.
  const live = await h.http.request(`http://cms.test/v1/projects/${pid}/activity/live?after=0`, { headers: { authorization: `Bearer ${reader}` } }) as Response
  assert.equal(live.status, 200)
  const frames = await readSse(live, (ev) => ev.some((e) => e.event === 'activity' && e.data.action === 'invite.created'))
  assert.ok(frames.some((e) => e.event === 'activity' && e.data.action === 'invite.created'), 'the backlog arrived')
  noEmail(frames.filter((e) => e.event === 'activity'), 'live')

  // People and admin tokens still see the addresses.
  const admin = await h.token(['admin'], { label: 'Admin' })
  for (const opts of [{}, { token: admin }]) {
    const full = ok(await call('GET', `/v1/projects/${pid}/activity?category=access&pageSize=100`, opts))
    assert.ok(JSON.stringify(full).includes('invitee@r3.test'))
    assert.equal((await call('GET', `/v1/projects/${pid}/activity?q=invitee@r3.test`, opts)).status, 200)
  }
  const exp = await call('GET', `/v1/projects/${pid}/activity/export?format=ndjson`, { token: admin })
  assert.ok(exp.text.includes('invitee@r3.test'))
})

// ------------------------------------------------------------------------------------------------ tasks
let rpcId = 1
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })).json
  return JSON.parse(r.result.content[0].text)
}

test('tasks: held tool calls are listed only to people who may read their dataset and type; the rest see no arguments', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } }))
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'internal', visibility: 'private' } }), 201)
  const agent = ok(await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Held agent', role: 'editor', policy: { requireApproval: ['content.write'] } } }), 201).secret as string
  const inPrivate = await tool(agent, 'create_document', { type: 'post', id: 'held-1', dataset: 'internal', attributes: { title: 'Secret merger plan' } })
  assert.equal(inPrivate.status, 'approval_required', JSON.stringify(inPrivate))
  const ofMemo = await tool(agent, 'create_document', { type: 'memo', id: 'held-2', attributes: { title: 'Confidential memo text' } })
  assert.equal(ofMemo.status, 'approval_required', JSON.stringify(ofMemo))
  // A viewer of the public dataset, and a role that reads posts only.
  const prodRole = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Production reader', permissions: ['content:read'], datasets: ['production'] } }), 201).role.id
  const postRole = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Post reader', permissions: ['content:read'], types: { read: ['post'] } } }), 201).role.id
  const prod = await h.member('prod-reader@r3.test', prodRole)
  const posts = await h.member('post-reader@r3.test', postRole)
  const viewer = await h.member('viewer@r3.test', 'viewer')
  const listed = async (who: { cookie: string; csrf: string }) => ok(await call('GET', `/v1/projects/${pid}/tasks?kind=tool_call`, who))
  // The dataset reader never gets the call into the private dataset.
  const p = await listed(prod)
  assert.ok(!JSON.stringify(p).includes('Secret merger plan'), JSON.stringify(p).slice(0, 400))
  assert.equal(p.tasks.some((t: any) => t.id === `call:${inPrivate.approval.id}`), false)
  assert.equal((await call('GET', `/v1/projects/${pid}/tasks/call:${inPrivate.approval.id}`, prod)).status, 404)
  // The post reader may know a call waits, but not what a memo says.
  const q = await listed(posts)
  assert.ok(!JSON.stringify(q).includes('Confidential memo text'), JSON.stringify(q).slice(0, 400))
  assert.ok(!JSON.stringify(ok(await call('GET', `/v1/projects/${pid}/tasks/call:${ofMemo.approval.id}`, posts))).includes('Confidential memo text'))
  // A viewer (every dataset and type, no write) sees what waits; the owner, who decides, sees everything.
  assert.ok(JSON.stringify(await listed(viewer)).includes('Confidential memo text'))
  const own = await listed({ cookie: h.owner.cookie, csrf: h.owner.csrf })
  assert.ok(JSON.stringify(own).includes('Secret merger plan') && JSON.stringify(own).includes('Confidential memo text'))
})

// ------------------------------------------------------------------------------------------------ agent policies
test('agent policy: call_api judges upserts, CSV imports, clean-ups, calendar moves, project deletion and OAuth grants like the named tools', async () => {
  const P = `/p/${pid}/v1`
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } }))
  const publishing = ok(await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Careful publisher', role: 'editor', policy: { requireApproval: ['content.publish'] } } }), 201).secret as string
  const admin = ok(await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Careful admin', role: 'admin', policy: { requireApproval: ['admin', 'organizations'] } } }), 201).secret as string
  const waits = async (secret: string, args: Record<string, unknown>) => {
    const r = await tool(secret, 'call_api', args)
    assert.equal(r.status, 'approval_required', `${args.method} ${args.path}: ${JSON.stringify(r).slice(0, 300)}`)
  }
  const runs = async (secret: string, args: Record<string, unknown>) => {
    const r = await tool(secret, 'call_api', args)
    assert.notEqual(r.status, 'approval_required', `${args.method} ${args.path}: ${JSON.stringify(r).slice(0, 300)}`)
  }
  await waits(publishing, { method: 'POST', path: `${P}/data/upsert/production`, body: { type: 'post', documents: [{ title: 'Live by upsert' }], publish: true } })
  await waits(publishing, { method: 'POST', path: `${P}/data/upsert/production`, body: { type: 'post', csv: 'title\nLive by CSV', publish: true } })
  await waits(publishing, { method: 'POST', path: `${P}/data/integrity/production/clean`, body: { type: 'post', kinds: ['unknown_field'] } })
  await waits(publishing, { method: 'POST', path: `${P}/calendar/production/reschedule`, body: { entry: 'schedule:sch_x', to: '2030-01-01' } })
  // Draft writes and reads still run.
  await runs(publishing, { method: 'POST', path: `${P}/data/upsert/production`, body: { type: 'post', documents: [{ title: 'Draft by upsert' }] } })
  await runs(publishing, { method: 'POST', path: `${P}/data/integrity/production/clean`, body: { type: 'post', kinds: ['unknown_field'], versions: 'drafts' } })
  await runs(publishing, { method: 'POST', path: `${P}/data/integrity/production/check`, body: { documents: [{ _type: 'post', title: 'x' }] } })
  const published = ok(await call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[title match "Live*"]._id')}&perspective=published`)).result
  assert.deepEqual(published, [], 'nothing was published without a person')
  // Deleting the project and revoking OAuth grants are Studio only: refused to every agent, whatever its policy.
  for (const path of [`/v1/projects/${pid}`, `/v1/projects/${pid}/oauth/grants/grt_x`]) {
    const r = await tool(admin, 'call_api', { method: 'DELETE', path, confirm: true })
    assert.equal(r.error?.code ?? r.code, 'studio_only', `DELETE ${path}: ${JSON.stringify(r).slice(0, 300)}`)
    assert.match(r.error?.details?.url ?? r.details?.url, new RegExp(`/admin/p/${pid}/`))
  }
  assert.ok(app.admin.project(pid), 'the project is still there')
})

test('agent policy: an organization token with approvals is refused on HTTP writes to organization routes too (members Studio only, modules held)', async () => {
  const oid = app.identity.orgs.ofProject(pid)!
  const t = ok(await call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Org agent', role: 'administrator', policy: { requireApproval: ['admin', 'organizations'] } } }), 201)
  const as = { token: t.secret as string }
  // Reads still work.
  ok(await call('GET', `/v1/organizations/${oid}`, as))
  // An agent-tier organization write would skip the policy's approval: refused over HTTP.
  const project = await call('POST', `/v1/organizations/${oid}/projects`, { ...as, body: { name: 'Sneaky' } })
  assert.equal(project.status, 403, project.text)
  assert.equal(project.json.error.code, 'agent_policy_requires_mcp')
  // Members are Studio only for every agent (with or without a policy).
  const members = await call('POST', `/v1/organizations/${oid}/members`, { ...as, body: { email: 'someone@r3.test', role: 'administrator' } })
  assert.equal(members.status, 403, members.text)
  assert.equal(members.json.error.code, 'studio_only')
  assert.match(members.json.error.details.url, new RegExp(`/admin/organizations/${oid}/`))
  // Modules are the approval tier: the call waits for a person and changes nothing yet.
  const before = JSON.stringify((await call('GET', `/v1/organizations/${oid}/modules`)).json)
  const modules = await call('PATCH', `/v1/organizations/${oid}/modules`, { ...as, body: { modules: { forms: false } } })
  assert.equal(modules.status, 202, modules.text)
  assert.equal(modules.json.status, 'approval_required')
  assert.equal(JSON.stringify((await call('GET', `/v1/organizations/${oid}/modules`)).json), before, 'nothing changed yet')
  // Project routes (its per-project view): invitations are Studio only too.
  const inv = await call('POST', `/v1/projects/${pid}/invitations`, { ...as, body: { email: 'x@r3.test', role: 'viewer' } })
  assert.equal(inv.status, 403, inv.text)
  assert.equal(inv.json.error.code, 'studio_only')
})

// ------------------------------------------------------------------------------------------------ firewall
test('firewall: an instance read token cannot post website reports (it never writes); a project read token still can', async () => {
  ok(await call('PATCH', '/v1/instance/modules', { body: { modules: { firewall: true } } }))
  const it = ok(await call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', scope: 'read', expiresInDays: 30, label: 'Indexer' } }), 201).secret as string
  const report = { counters: [{ ruleId: 'r1', action: 'block', count: 5 }] }
  const r = await call('POST', `/v1/projects/${pid}/firewall/report`, { token: it, body: report })
  assert.equal(r.status, 403, r.text)
  const site = await h.token(['content:read'], { label: 'Website' })
  assert.equal(ok(await call('POST', `/v1/projects/${pid}/firewall/report`, { token: site, body: report })).accepted, 1)
})

// ------------------------------------------------------------------------------------------------ organizations
test('organizations: the project list names only the datasets a dataset-scoped member may use', async () => {
  const oid = app.identity.orgs.ofProject(pid)!
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'hr-secrets', visibility: 'private' } }), 201)
  const role = ok(await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Production only', permissions: ['content:read', 'content:write'], datasets: ['production'] } }), 201).role.id
  const m = await h.member('scoped@r3.test', role)
  const list = ok(await call('GET', `/v1/organizations/${oid}/projects`, m))
  const mine = list.projects.find((x: any) => x.id === pid)
  assert.deepEqual(mine.datasets, ['production'])
  assert.ok(!JSON.stringify(list).includes('hr-secrets'))
  // The owner sees every dataset.
  assert.ok(ok(await call('GET', `/v1/organizations/${oid}/projects`)).projects.find((x: any) => x.id === pid).datasets.includes('hr-secrets'))
})

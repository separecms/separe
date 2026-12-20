// TES-700: client details. Off by default (TES-888: the instance turns the forms and security areas on, a level below
// turns them off for itself); the IP never in full (truncated or
// hashed, capped by the instance); the three levels; retention and erasure; what agents read; the denial paths.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const trust = process.env.SEPARE_TRUSTED_PROXIES
process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // in-process requests are loopback peers: X-Forwarded-For counts
const { securityHarness } = await import('./security-helpers.ts')
const { buildMmdb } = await import('./mmdb-helpers.ts')
const { resetGeoip } = await import('../src/firewall/geoip.ts')
const { callApi } = await import('../src/mcp/dispatch.ts')
const { runClientRetention, parseScreen, keptIp } = await import('../src/client-details/record.ts')
const { effectiveClientDetails, mergeClientDetails } = await import('../src/client-details/settings.ts')

const h = await securityHarness()
const { app, call, pid } = h
const geo = join(h.dir, 'country.mmdb')
writeFileSync(geo, buildMmdb([['203.0.113.0', 24, 'SK'], ['198.51.100.0', 24, 'CZ']]))
process.env.SEPARE_GEOIP_DB = geo
resetGeoip()
after(() => {
  delete process.env.SEPARE_GEOIP_DB; resetGeoip()
  if (trust === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trust
  h.cleanup()
})

const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const from = (ip: string, ua = FIREFOX_WIN) => ({ 'x-forwarded-for': ip, 'user-agent': ua })
const settle = () => new Promise((r) => setTimeout(r, 20))
const owner = () => ({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }) as never
const submit = (body: Record<string, unknown>, ip = '203.0.113.77', ua = FIREFOX_WIN) => call('POST', `/p/${pid}/v1/forms/production/lead`, { anonymous: true, body, headers: from(ip, ua) })
const submissions = async () => (await call('GET', `/p/${pid}/v1/forms/production/lead/submissions`)).json.submissions as any[]
const byId = async (id: string) => (await submissions()).find((d) => d._id === id)
/** The server's two areas on (true) or back to their default, off (null). */
const setAreas = (on: boolean | null) => call('PATCH', '/v1/instance/client-details', { body: { forms: on, security: on } })

test('setup: a form', async () => {
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'lead', type: 'document', title: 'Leads', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
  ] } } })
  assert.equal(r.status, 200, r.text)
  const f = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { rateLimit: { perMinute: 1000, perHour: 10000 } } })
  assert.equal(f.status, 200, f.text)
})

test('off by default: a submission keeps what it always kept, the settings routes say both areas are off', async () => {
  const r = await submit({ email: 'a@b.test', _screen: '1440x900' })
  assert.equal(r.status, 201, r.text)
  await settle()
  const d = await byId(r.json.id)
  assert.equal(d._client, undefined, 'nothing more is recorded')
  assert.match(d._submission.ip, /^[0-9a-f]{32}$/, 'the keyed hash as before')
  assert.equal(Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM client_details').get() as { n: number }).n), 0)
  // TES-838: the settings are core (ip is every log's IP policy). TES-888: no module; the areas are the switches.
  for (const path of ['/v1/instance/client-details', `/v1/projects/${pid}/client-details`]) {
    const x = await call('GET', path)
    assert.equal(x.status, 200, path)
    assert.equal(x.json.module, undefined)
    assert.deepEqual([x.json.effective.forms, x.json.effective.security, x.json.defaults.forms, x.json.defaults.security], [false, false, false, false])
    assert.equal(x.json.effective.ip, 'truncated')
  }
})

test('TES-838: with both areas off, ip is set at the project and the organization and the logs follow it; a level below cannot turn an area on', async () => {
  const oid = app.admin.project(pid)!.organizationId!
  const record = async (ip: string, scope: { projectId?: string; organizationId?: string }) => {
    const id = `ip-${Math.random().toString(36).slice(2)}`
    app.activity.record({ action: 'project.updated', ...scope, ip, target: { type: 'project', id } })
    const r = await call('GET', `/v1/instance/activity?action=project.updated&pageSize=20`)
    const e = (r.json.events as any[]).find((x) => x.target?.id === id)
    assert.ok(e, `the event ${id} is in the log`)
    return e.ip ?? null
  }
  // The organization: Not kept. A project without its own choice follows it, and so do the organization's own events.
  const org = await call('PATCH', `/v1/organizations/${oid}/client-details`, { body: { ip: 'none' } })
  assert.equal(org.status, 200, org.text)
  assert.equal(org.json.effective.ip, 'none')
  assert.equal(await record('198.51.100.40', { projectId: pid }), null, 'a project event follows the organization')
  assert.equal(await record('198.51.100.40', { organizationId: oid }), null, 'an organization event follows it too')
  // The project: Hashed (a hash that changes every day in the logs).
  const proj = await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'hashed' } })
  assert.equal(proj.status, 200, proj.text)
  assert.equal(proj.json.effective.ip, 'hashed')
  assert.match(String(await record('198.51.100.40', { projectId: pid })), /^h:/)
  assert.deepEqual((await call('GET', `/v1/projects/${pid}/activity/settings`)).json.ip, { mode: 'hashed', follows: 'client_details' })
  // A dry run works too, and saves nothing.
  const dry = await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'none', dryRun: true } })
  assert.equal(dry.json.dryRun, true)
  assert.equal((await call('GET', `/v1/projects/${pid}/client-details`)).json.effective.ip, 'hashed')
  // The cap still holds: the server's hashed is the most any level may choose.
  assert.equal((await call('PATCH', '/v1/instance/client-details', { body: { ip: 'hashed' } })).status, 200)
  const above = await call('PATCH', `/v1/organizations/${oid}/client-details`, { body: { ip: 'truncated' } })
  assert.equal(above.json.error.code, 'invalid_client_details')
  assert.equal(above.json.error.details.max, 'hashed')
  // TES-888: an organization or a project turns an area off for itself, never on while the server keeps it off.
  for (const [path, area] of [[`/v1/projects/${pid}/client-details`, 'forms'], [`/v1/organizations/${oid}/client-details`, 'security']] as const) {
    const x = await call('PATCH', path, { body: { [area]: true } })
    assert.equal(x.status, 400, `${path}: ${x.text}`)
    assert.equal(x.json.error.code, 'invalid_client_details')
    assert.deepEqual([x.json.error.details.field, x.json.error.details.max], [area, false])
    assert.match(x.json.error.message, /Server admin › Client details/)
  }
  const offHere = await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { forms: false } })
  assert.equal(offHere.status, 200, 'turning an area off is always allowed')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { forms: null } })).status, 200)
  // Agents: update_settings reaches the section, with the same rule.
  let rpc = 0
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
    const out = JSON.parse(r.result.content[0].text)
    return r.result.isError ? { error: out.error } : out
  }
  const admin = await h.token(['admin'])
  const read = await tool(admin, 'get_settings', { section: 'clientDetails' })
  assert.equal(read.effective?.forms, false, JSON.stringify(read))
  const set = await tool(admin, 'update_settings', { section: 'clientDetails', value: { ip: 'none' } })
  assert.equal(set.effective?.ip, 'none', JSON.stringify(set))
  // TES-888: recording more waits for a person (the route refuses an area the server keeps off, above).
  const held = await tool(admin, 'update_settings', { section: 'clientDetails', value: { security: true } })
  assert.equal(held.status, 'approval_required', JSON.stringify(held))
  const reader = await h.token(['content:read'])
  const agentDenied = await tool(reader, 'update_settings', { section: 'clientDetails', value: { ip: 'truncated' } })
  assert.ok(agentDenied.error, JSON.stringify(agentDenied))
  // Denied: an editor changes nothing.
  const editor = await h.member('ed-off@sec.test', 'editor')
  const denied = await call('PATCH', `/v1/projects/${pid}/client-details`, { cookie: editor.cookie, csrf: editor.csrf, body: { ip: 'truncated' } })
  assert.equal(denied.status, 403, denied.text)
  const orgDenied = await call('PATCH', `/v1/organizations/${oid}/client-details`, { cookie: editor.cookie, csrf: editor.csrf, body: { ip: 'truncated' } })
  assert.ok([403, 404].includes(orgDenied.status), orgDenied.text)
  // Nothing else was recorded meanwhile.
  assert.equal(Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM client_details').get() as { n: number }).n), 0)
  for (const path of [`/v1/projects/${pid}/client-details`, `/v1/organizations/${oid}/client-details`, '/v1/instance/client-details']) {
    assert.equal((await call('PATCH', path, { body: { ip: null } })).status, 200, path)
  }
  assert.equal(effectiveClientDetails(app, { projectId: pid }).ip, 'truncated')
})

test('_screen is checked strictly whether the areas are on or not (422 invalid_screen)', async () => {
  for (const bad of ['1440', '1440x', 'x900', '1440×900', '0x900', '1440x900px', '99999x1', ' 1440x900', '1440x900\n']) {
    const r = await submit({ email: 'a@b.test', _screen: bad })
    assert.equal(r.status, 422, bad)
    assert.equal(r.json.error.code, 'invalid_screen')
  }
  assert.equal(parseScreen('390x844'), '390x844')
  assert.equal(parseScreen(undefined), null)
  assert.equal(parseScreen('16385x1'), 'invalid')
})

test('forms: browser, system, device, country, the truncated IP and the screen size; never the full address', async () => {
  assert.equal((await setAreas(true)).status, 200)
  const r = await submit({ email: 'c@d.test', _screen: '1440x900' })
  assert.equal(r.status, 201, r.text)
  await settle()
  const d = await byId(r.json.id)
  assert.deepEqual({ ...d._client, at: undefined }, { browser: 'Firefox', os: 'Windows', device: 'desktop', country: 'SK', ip: '203.0.113.0', screen: '1440x900', at: undefined })
  const raw = app.admin.db.prepare('SELECT * FROM client_details').all() as Record<string, unknown>[]
  assert.ok(!JSON.stringify(raw).includes('203.0.113.77'), 'the full address is stored nowhere')
  // IPv6: the last 80 bits dropped (a /48).
  const v6 = await submit({ email: 'e@f.test' }, '2001:db8:1234:5678::1', SAFARI_IPHONE)
  await settle()
  const d6 = await byId(v6.json.id)
  assert.equal(d6._client.ip, '2001:db8:1234::')
  assert.deepEqual([d6._client.browser, d6._client.os, d6._client.device, d6._client.country], ['Safari', 'iOS', 'mobile', null])
  // Test submissions come from the team, not a visitor.
  const t = await call('POST', `/p/${pid}/v1/forms/production/lead/test`, { body: { fields: { email: 't@t.test' } }, headers: from('203.0.113.5') })
  assert.equal(t.status, 201, t.text)
  await settle()
  assert.equal((await byId(t.json.id))._client, undefined)
})

test('a server-side post with a token: the forwarded visitor address and user agent (tokens only)', async () => {
  const tok = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  const r = await call('POST', `/p/${pid}/v1/forms/production/lead`, { token: tok, body: { email: 's@s.test', _screen: '390x844' },
    headers: { 'user-agent': 'node', 'x-separe-client-ip': '198.51.100.99', 'x-separe-client-user-agent': SAFARI_IPHONE } })
  assert.equal(r.status, 201, r.text)
  await settle()
  const c = (await byId(r.json.id))._client
  assert.deepEqual([c.browser, c.os, c.device, c.country, c.ip, c.screen], ['Safari', 'iOS', 'mobile', 'CZ', '198.51.100.0', '390x844'])
  assert.equal((await byId(r.json.id))._submission.userAgent, 'node', '_submission keeps what it always kept')
  // Anonymous posts cannot claim another browser.
  const a = await submit({ email: 'x@x.test' }, '203.0.113.5')
  await settle()
  assert.equal((await byId(a.json.id))._client.browser, 'Firefox')
})

test('export: CSV client columns and JSON _client; agents (in-process MCP calls) never get the address', async () => {
  const csv = await call('GET', `/p/${pid}/v1/forms/production/lead/export?format=csv`)
  assert.equal(csv.status, 200)
  const head = csv.text.replace(/^﻿/, '').split('\r\n')[0]
  assert.match(head, /client\.browser,client\.os,client\.device,client\.country,client\.ip,client\.screen$/)
  assert.match(csv.text, /Firefox,Windows,desktop,SK,203\.0\.113\.0,1440x900/)
  const json = await call('GET', `/p/${pid}/v1/forms/production/lead/export?format=json`)
  assert.ok((json.json as any[]).some((d) => d._client?.country === 'SK'))
  const viaAgent = await callApi(app, owner(), { method: 'GET', path: `/p/${pid}/v1/forms/production/lead/submissions` })
  const c = viaAgent.submissions.find((d: any) => d._client)._client
  assert.equal(c.country !== undefined && c.browser !== undefined, true)
  assert.equal('ip' in c, false, 'no address for agents')
})

test('settings: the instance caps the IP mode and the retention; organization and project choose within', async () => {
  const inst = await call('PATCH', '/v1/instance/client-details', { body: { ip: 'hashed', retentionDays: 60 } })
  assert.equal(inst.status, 200, inst.text)
  assert.deepEqual(inst.json.cap, { forms: true, security: true, ip: 'hashed', retentionDays: 60 })
  assert.equal(inst.json.geoip.database, true)
  const tooMuch = await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'truncated' } })
  assert.equal(tooMuch.status, 400)
  assert.equal(tooMuch.json.error.code, 'invalid_client_details')
  assert.equal(tooMuch.json.error.details.max, 'hashed')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { retentionDays: 61 } })).json.error.code, 'invalid_client_details')
  // TES-823: a project's days are set on Data retention (PATCH …/retention { clientDetails }), within the cap.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { retentionDays: 30 } })).json.error.details.key, 'clientDetails')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/retention`, { body: { clientDetails: 61 } })).json.error.code, 'invalid_retention')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'full' } })).json.error.code, 'invalid_client_details', 'the full address is no mode')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { nope: 1 } })).status, 400)
  // A dry run says what would be in effect and saves nothing.
  const dry = await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'none', dryRun: true } })
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.effective.ip, 'none')
  assert.equal((await call('GET', `/v1/projects/${pid}/client-details`)).json.effective.ip, 'hashed')
  // Hashed: the same address gives the same value in the project, and it is not the address.
  const a = await submit({ email: 'h1@x.test' }, '198.51.100.20'), b = await submit({ email: 'h2@x.test' }, '198.51.100.20')
  await settle()
  const [ca, cb] = [(await byId(a.json.id))._client, (await byId(b.json.id))._client]
  assert.match(ca.ip, /^h:[A-Za-z0-9_-]{22}$/)
  assert.equal(ca.ip, cb.ip)
  assert.equal(ca.country, 'CZ')
  assert.notEqual(keptIp(app, '198.51.100.20', 'hashed', 'project:other'), ca.ip, 'scoped per project')
  // A lowered cap reads stored values as the cap.
  assert.equal(mergeClientDetails({}, { ip: 'hashed' }, 'project', { forms: true, security: true, ip: 'hashed', retentionDays: 60 }).ip, 'hashed')
  assert.equal((await call('PATCH', '/v1/instance/client-details', { body: { ip: null, retentionDays: null } })).status, 200)
  assert.deepEqual(effectiveClientDetails(app, { projectId: pid }), { forms: true, security: true, ip: 'truncated', retentionDays: 90 })
})

test('TES-823: ip is the one IP policy: the activity log and the client details keep addresses by it; "none" keeps none', async () => {
  const record = async (ip: string) => {
    app.activity.record({ action: 'project.updated', projectId: pid, ip, target: { type: 'project', id: pid } })
    const r = await call('GET', `/v1/projects/${pid}/activity?action=project.updated&pageSize=1`)
    const e = (r.json.events ?? r.json.items)[0]
    assert.equal(e.action, 'project.updated')
    return e.ip ?? null
  }
  assert.equal(await record('198.51.100.33'), '198.51.100.0', 'truncated by default')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'hashed' } })).status, 200)
  assert.match(String(await record('198.51.100.33')), /^h:/)
  const none = await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: 'none' } })
  assert.equal(none.status, 200, none.text)
  assert.equal(none.json.effective.ip, 'none')
  assert.equal(await record('198.51.100.33'), null)
  const a = await submit({ email: 'none@x.test' }, '198.51.100.21')
  await settle()
  assert.equal((await byId(a.json.id))._client?.ip ?? null, null, 'the client details keep no address either')
  // The activity and analytics settings name the policy instead of a setting of their own.
  assert.deepEqual((await call('GET', `/v1/projects/${pid}/activity/settings`)).json.ip, { mode: 'none', follows: 'client_details' })
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { ip: null } })).status, 200)
})

test('denials: project settings need a project admin, the instance settings an instance admin, an organization its administrator', async () => {
  const editor = await h.member('ed@sec.test', 'editor')
  for (const [m, path] of [['GET', `/v1/projects/${pid}/client-details`], ['PATCH', `/v1/projects/${pid}/client-details`], ['GET', '/v1/instance/client-details'], ['PATCH', '/v1/instance/client-details']] as const) {
    const r = await call(m, path, { cookie: editor.cookie, csrf: editor.csrf, body: m === 'PATCH' ? { forms: false } : undefined })
    assert.equal(r.status, 403, `${m} ${path}: ${r.text}`)
  }
  const oid = app.admin.project(pid)!.organizationId
  const org = await call('PATCH', `/v1/organizations/${oid}/client-details`, { cookie: editor.cookie, csrf: editor.csrf, body: { forms: false } })
  assert.ok([403, 404].includes(org.status), org.text)
  const tok = await h.token(['content:read'])
  assert.equal((await call('GET', `/v1/projects/${pid}/client-details`, { token: tok })).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/client-details`, { anonymous: true })).status, 401)
  // The organization administrator (the owner here) may.
  const ok = await call('PATCH', `/v1/organizations/${oid}/client-details`, { body: { retentionDays: 30 } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.effective.retentionDays, 30)
  assert.equal((await call('PATCH', `/v1/organizations/${oid}/client-details`, { body: { retentionDays: null } })).status, 200)
  // Every change is in the activity log.
  const ev = ((await call('GET', '/v1/instance/activity?pageSize=100')).json.events as any[]).filter((e) => e.action === 'client_details.settings_updated')
  assert.ok(ev.length >= 1)
})

test('security: device and country on activity entries made in a request, a country on sessions, the client of token use', async () => {
  const r = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { timeZone: 'Europe/Bratislava' } }, headers: from('203.0.113.40', SAFARI_IPHONE) })
  assert.equal(r.status, 200, r.text)
  await settle()
  const ev = (await call('GET', `/v1/projects/${pid}/activity?pageSize=5`)).json.events.find((e: any) => e.action !== 'client_details.settings_updated' && e.clientDetails)
  assert.ok(ev, 'an entry with client details')
  assert.deepEqual([ev.clientDetails.browser, ev.clientDetails.os, ev.clientDetails.device, ev.clientDetails.country], ['Safari', 'iOS', 'mobile', 'SK'])
  assert.equal('ip' in ev.clientDetails, false, 'the entry keeps the activity log\'s own address')
  // Export: the client columns.
  const exp = await call('GET', `/v1/projects/${pid}/activity/export?format=csv`)
  assert.match(exp.text.split('\n')[0], /,browser,os,device,country,details/)

  // Sessions: the country of the sign-in (from the country database: no proxy header here).
  const login = await h.http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from('198.51.100.8') }, body: JSON.stringify({ email: 'owner@sec.test', password: 'owner-password-1' }) })
  assert.equal(login.status, 200)
  await settle()
  const sessions = (await call('GET', '/v1/auth/sessions')).json.sessions as any[]
  assert.ok(sessions.some((s) => s.country === 'CZ'), JSON.stringify(sessions.map((s) => s.country)))

  // Token use: the client of the last use, next to lastUsedAt.
  const tok = await h.token(['content:read'])
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*[0]`, { token: tok, headers: from('203.0.113.66', 'curl/8.4.0') })).status, 200)
  await settle()
  const list = (await call('GET', `/v1/projects/${pid}/tokens`)).json.tokens as any[]
  const used = list.find((t) => t.lastUsedClient)
  assert.ok(used, 'a token with its last client')
  assert.deepEqual([used.lastUsedClient.device, used.lastUsedClient.country, used.lastUsedClient.ip], ['script', 'SK', '203.0.113.0'])
  const agentView = await callApi(app, owner(), { method: 'GET', path: `/v1/projects/${pid}/tokens` })
  assert.equal('ip' in agentView.tokens.find((t: any) => t.lastUsedClient).lastUsedClient, false)
})

test('the security area off at the project: its entries get nothing; the instance still records sessions', async () => {
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { security: false } })).status, 200)
  const before = Number((app.admin.db.prepare("SELECT COUNT(*) AS n FROM client_details WHERE kind = 'activity' AND project_id = ?").get(pid) as { n: number }).n)
  await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { timeZone: 'Europe/Prague' } }, headers: from('203.0.113.41') })
  await settle()
  const now = Number((app.admin.db.prepare("SELECT COUNT(*) AS n FROM client_details WHERE kind = 'activity' AND project_id = ?").get(pid) as { n: number }).n)
  assert.equal(now, before)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { body: { security: null } })).status, 200)
})

test('retention and erasure: rows past their time go, and a deleted submission takes its details along', async () => {
  const r = await submit({ email: 'gone@x.test', _screen: '800x600' })
  await settle()
  const ref = `${app.admin.dataset(pid, 'production')!.id}:${r.json.id}`
  const count = (k: string) => Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM client_details WHERE kind = ? AND ref = ?').get('submission', k) as { n: number }).n)
  assert.equal(count(ref), 1)
  assert.equal((await call('POST', `/p/${pid}/v1/forms/production/lead/submissions/delete`, { body: { ids: [r.json.id] } })).status, 200)
  assert.equal(count(ref), 0, 'erased with the submission')
  // Retention: a row older than the retention in effect is deleted by the job, also after a shorter setting.
  app.admin.db.prepare("UPDATE client_details SET updated_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'submission'").run()
  assert.ok(runClientRetention(app) > 0)
  assert.equal(Number((app.admin.db.prepare("SELECT COUNT(*) AS n FROM client_details WHERE kind = 'submission'").get() as { n: number }).n), 0)
})

test('turning the areas off at the server stops recording; what was recorded is still shown until its retention ends', async () => {
  const kept = await submit({ email: 'k@x.test' })
  await settle()
  assert.equal((await setAreas(null)).status, 200)
  assert.equal((await byId(kept.json.id))._client?.country, 'SK')
  const after = await submit({ email: 'l@x.test' })
  await settle()
  assert.equal((await byId(after.json.id))._client, undefined)
})

// WS-F (TES-269): the instance firewall (Studio only for agents), `separe firewall pull` and bundled snapshots, curated-list updates
// without a release, and buckets/bans/settings shared between processes (SEPARE_FIREWALL_SHARED=sqlite).
// The whole file runs with the shared backend on: two App instances on one data directory stand in for two processes.
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
process.env.SEPARE_FIREWALL_SHARED = 'sqlite'
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { securityHarness } from './security-helpers.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { firewall } from '../src/firewall/index.ts'
import { validateListsDocument, httpsListsFetcher, compareDotted, PROTECTED_AGENTS } from '../src/firewall/lists.ts'
import { UA_LISTS, LISTS_VERSION, compileText } from '../sdk/firewall.js'
import { withSepareFirewall } from '../sdk/next/firewall.js'
import { firewallCli } from '../sdk/cli/firewall.ts'
import { pullCli } from '../sdk/cli/deploy.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
// A second "process" on the same data directory.
const appB = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' }))
const httpB = createHttpApp(appB)
test.after(() => { firewall(h.app).shared?.close(); firewall(appB).shared?.close(); h.cleanup() })

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const from = (ip: string, ua = BROWSER) => ({ 'x-forwarded-for': ip, 'user-agent': ua })
const query = `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`
const next = (v: string) => { const p = v.split('.').map(Number); p[p.length - 1]++; return p.join('.') }
const doc = (version: string, lists: Record<string, string[]>) => ({ format: 'separe-firewall-lists/1', version, lists })
const fwA = firewall(h.app)
const fwB = firewall(appB)
const syncAll = () => { fwA.syncShared(); fwB.syncShared(); fwA.syncShared() }

// ---------------------------------------------------------------- lists document validation
test('lists documents: schema, known lists, safe patterns, nothing that matches browsers or search engines', () => {
  const ok = validateListsDocument(doc(next(LISTS_VERSION), { 'ai-training': ['GPTBot', ' NewBot ', 'newbot'] }))
  assert.deepEqual(ok.lists['ai-training'], ['GPTBot', 'NewBot']) // trimmed, deduplicated case-insensitively
  const errs = (d: unknown) => { try { validateListsDocument(d); return [] } catch (e: any) { assert.equal(e.code, 'invalid_firewall_lists'); assert.ok(e.hint); return e.details.errors.map((x: any) => `${x.path}: ${x.message}`) as string[] } }
  assert.match(errs(doc('v2', { 'ai-training': ['x'] }))[0], /^version/)
  assert.match(errs(doc('2027.1.1', { nope: ['x'] }))[0], /lists\.nope: is not a list/)
  assert.match(errs(doc('2027.1.1', { tools: ['/(a+)+$/'] }))[0], /nested quantifiers/)
  assert.match(errs(doc('2027.1.1', { tools: ['Mozilla'] }))[0], /ordinary browser/)
  assert.match(errs(doc('2027.1.1', { 'ai-training': ['Googlebot'] }))[0], /search engine/)
  assert.match(errs({ ...doc('2027.1.1', { tools: ['x'] }), script: 'alert(1)' })[0], /script: is not a lists document field/)
  assert.match(errs({ version: '2027.1.1', lists: {} })[0], /needs at least one list/)
  assert.match(errs({ ...doc('2027.1.1', { tools: ['x'] }), format: 'other/1' })[0], /^format/)
  // The lists that ship with Separe pass their own check.
  assert.deepEqual(errs(doc(next(LISTS_VERSION), UA_LISTS as Record<string, string[]>)), [])
  for (const [name, list] of Object.entries(UA_LISTS)) for (const ua of PROTECTED_AGENTS) assert.ok(!compileText(list)!.test(ua), `${name} matches ${ua}`)
  // LinkedIn's link previews carry "Apache-HttpClient" inside their user agent; the tools list only matches the library.
  assert.ok(compileText(UA_LISTS.tools)!.test('Apache-HttpClient/4.5.13 (Java/11.0.20)'))
  assert.equal(compareDotted('2026.11.1', '2026.11.10'), -1)
  assert.equal(compareDotted('2027.1', '2026.12.9'), 1)
  assert.equal(compareDotted('2026.11.1', '2026.11.1.0'), 0)
})

test('the lists URL fetcher only speaks HTTPS and never reaches private addresses', async () => {
  const fetchLists = httpsListsFetcher('http://cms.test')
  await assert.rejects(fetchLists('http://lists.example.com/x.json'), (e: any) => e.code === 'firewall_lists_fetch_failed' && /https/.test(e.message))
  await assert.rejects(fetchLists('https://127.0.0.1/lists.json'), (e: any) => e.code === 'firewall_lists_fetch_failed' && /127\.0\.0\.1/.test(e.message))
  await assert.rejects(fetchLists('https://[::ffff:169.254.169.254]/lists.json'), (e: any) => e.code === 'firewall_lists_fetch_failed')
  await assert.rejects(fetchLists('not a url'), (e: any) => e.code === 'firewall_lists_fetch_failed')
})

// ---------------------------------------------------------------- lists over HTTP
test('lists API: instance admins only; dry run, update, outdated, force, reset; the snapshot and enforcement follow', async () => {
  const lists = '/v1/instance/firewall/lists'
  assert.equal((await h.call('GET', lists, { anonymous: true })).status, 401)
  const admin = await h.member('lists-admin@sec.test', 'admin')
  assert.equal((await h.call('GET', lists, { cookie: admin.cookie, csrf: admin.csrf })).status, 403)
  assert.equal((await h.call('POST', lists, { cookie: admin.cookie, csrf: admin.csrf, body: { reset: true } })).status, 403)
  assert.equal((await h.call('POST', lists, { token: await h.token(['admin']), body: { reset: true } })).status, 403) // instance routes need a signed-in instance admin (TES-749: 403 for a valid token)
  const g = await h.call('GET', lists)
  assert.equal(g.status, 200)
  assert.equal(g.json.lists.version, LISTS_VERSION); assert.equal(g.json.lists.source, 'builtin'); assert.equal(g.json.lists.urlConfigured, false)
  assert.equal(g.json.lists.lists, undefined)
  assert.ok((await h.call('GET', `${lists}?entries=1`)).json.lists.lists['ai-training'].includes('GPTBot'))

  // The project blocks AI crawlers; NewBot is not on the list yet.
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1'), body: { mode: 'enforce', presets: ['ai-training'] } })).status, 200)
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.40', 'NewBot/1.0') })).status, 200)
  const v = next(LISTS_VERSION)
  const body = doc(v, { 'ai-training': [...UA_LISTS['ai-training'], 'NewBot'] })
  const dry = await h.call('POST', lists, { body: { document: body, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true); assert.equal(dry.json.lists.version, v); assert.deepEqual(dry.json.diff['ai-training'], { added: ['NewBot'], removed: [] })
  assert.equal((await h.call('GET', lists)).json.lists.version, LISTS_VERSION) // nothing stored
  const up = await h.call('POST', lists, { body: { document: body } })
  assert.equal(up.status, 200, up.text)
  assert.equal(up.json.changed, true); assert.equal(up.json.lists.source, 'api'); assert.equal(up.json.previous.version, LISTS_VERSION)
  assert.deepEqual(up.json.lists.replaced, ['ai-training'])
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.40', 'NewBot/1.0') })).status, 403)
  // The website snapshot carries the new lists (and a new version, so helpers refetch).
  const tok = await h.token(['content:read'])
  const snap = await h.call('GET', `/v1/projects/${h.pid}/firewall/snapshot`, { token: tok })
  assert.equal(snap.json.listsVersion, v)
  assert.ok(snap.json.rules.find((r: any) => r.id === 'ai-training/ai-training').match.userAgent.includes('NewBot'))
  // The catalog shows the active version.
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall`)).json.catalog.lists.version, v)
  // Same version again: unchanged. Older, or same version with other entries: 409 unless force.
  assert.equal((await h.call('POST', lists, { body: { document: body } })).json.changed, false)
  const same = await h.call('POST', lists, { body: { document: doc(v, { tools: ['curl/'] }) } })
  assert.equal(same.status, 409); assert.equal(same.json.error.code, 'firewall_lists_outdated'); assert.match(same.json.error.hint, /higher version|force/)
  const old = await h.call('POST', lists, { body: { document: doc(LISTS_VERSION.replace(/^\d+/, (y) => String(Number(y) - 1)), { tools: ['curl/'] }) } })
  assert.equal(old.status, 409); assert.match(old.json.error.message, /older than the lists built into this release/)
  const forced = await h.call('POST', lists, { body: { document: doc(v, { 'ai-training': ['NewBot', 'OtherBot'] }), force: true } })
  assert.equal(forced.status, 200, forced.text); assert.equal(forced.json.changed, true)
  assert.equal((await h.call('POST', lists, { body: { document: 'x' } })).json.error.code, 'invalid_firewall_lists')
  assert.equal((await h.call('POST', lists, { body: { document: body, reset: true } })).json.error.code, 'invalid_firewall_lists')
  assert.equal((await h.call('POST', lists, { body: { url: 'https://evil.test' } })).json.error.code, 'invalid_firewall_lists')
  // Reset: back to the built-in lists.
  const reset = await h.call('POST', lists, { body: { reset: true } })
  assert.equal(reset.json.changed, true); assert.equal(reset.json.lists.source, 'builtin')
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.40', 'NewBot/1.0') })).status, 200)
  // Audited.
  const auditRows = h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'firewall.lists.update'").get() as { n: number } | undefined
  if (auditRows) assert.ok(auditRows.n >= 2)
  const resets = h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'firewall.lists.reset'").get() as { n: number } | undefined
  if (resets) assert.equal(resets.n, 1) // WS-R: resets are their own entry
  await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1'), body: { mode: 'off', presets: [] } })
})

test('lists from SEPARE_FIREWALL_LISTS_URL: missing URL, download (mocked), fetch failures keep the active lists', async () => {
  const lists = '/v1/instance/firewall/lists'
  const missing = await h.call('POST', lists, { body: {} })
  assert.equal(missing.status, 400); assert.equal(missing.json.error.code, 'firewall_lists_url_missing'); assert.ok(missing.json.error.hint)
  process.env.SEPARE_FIREWALL_LISTS_URL = 'https://lists.example.com/separe-firewall-lists.json'
  const original = fwA.listsFetcher
  const v = next(next(LISTS_VERSION))
  try {
    fwA.listsFetcher = async (url) => { assert.equal(url, process.env.SEPARE_FIREWALL_LISTS_URL); return doc(v, { scrapers: [...UA_LISTS.scrapers, 'FreshScraper'] }) }
    assert.equal((await h.call('GET', lists)).json.lists.urlConfigured, true)
    const r = await h.call('POST', lists, { body: {} })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.lists.source, 'url'); assert.equal(r.json.lists.url, process.env.SEPARE_FIREWALL_LISTS_URL); assert.equal(r.json.lists.version, v)
    fwA.listsFetcher = async () => { throw Object.assign(new Error('x'), {}) }
    fwA.listsFetcher = httpsListsFetcher('http://cms.test')
    process.env.SEPARE_FIREWALL_LISTS_URL = 'https://10.0.0.1/lists.json' // private: refused before connecting
    const bad = await h.call('POST', lists, { body: {} })
    assert.equal(bad.json.error.code, 'firewall_lists_fetch_failed'); assert.ok(bad.json.error.hint)
    assert.equal((await h.call('GET', lists)).json.lists.version, v) // still active
  } finally {
    fwA.listsFetcher = original
    delete process.env.SEPARE_FIREWALL_LISTS_URL
    fwA.resetLists()
  }
})

// ---------------------------------------------------------------- instance firewall: Studio only for agents
test('the instance firewall: no MCP tools, agents get studio_only (reads too); an instance admin in the Studio has dryRun, lockout, test and bans', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })).json.secret as string
  assert.ok(pat)
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, headers: from('192.0.2.210', 'claude-code/2.0'), body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { error: { code: `jsonrpc_${r.error.code}`, data: r.error.data }, data: null }
    const parsed = JSON.parse(r.result.content[0].text)
    return r.result.isError ? { error: parsed.error ?? parsed, data: null } : { error: null, data: parsed }
  }
  // No firewall tool exists, not even for an instance admin's agent.
  const names = ((await rpc(pat, 'tools/list')).result.tools as any[]).map((t) => t.name)
  for (const gone of ['get_firewall', 'update_firewall_lists', 'test_firewall', 'update_firewall', 'instance_firewall_get', 'instance_firewall_update']) {
    assert.ok(!names.includes(gone), gone)
    assert.equal((await call(pat, gone, { scope: 'instance' })).error?.data?.code, 'unknown_tool', gone)
  }
  assert.ok(!names.some((n) => n.startsWith('instance_firewall_')))
  // call_api: every instance firewall route is refused to agents, reads too; nothing changes.
  const I = '/v1/instance/firewall'
  const calls: { method: string; path: string; body?: unknown }[] = [
    { method: 'GET', path: I }, { method: 'GET', path: `${I}/events` }, { method: 'GET', path: `${I}/bans` }, { method: 'GET', path: `${I}/lists` },
    { method: 'PATCH', path: I, body: { mode: 'enforce' } }, { method: 'POST', path: `${I}/test`, body: { userAgent: 'curl/8.4' } },
    { method: 'POST', path: `${I}/bans`, body: { ip: '203.0.113.252', seconds: 60 } }, { method: 'POST', path: `${I}/lists`, body: { reset: true } },
  ]
  for (const c of calls) {
    const r = await call(pat, 'call_api', { ...c, confirm: true })
    assert.equal(r.error?.code, 'studio_only', `${c.method} ${c.path}: ${JSON.stringify(r)}`)
    assert.match(r.error.details.url, /\/admin\/instance\/firewall$/)
  }
  assert.equal(fwA.instanceSettings().mode, 'off')
  assert.ok(!fwA.bans('*').some((b) => b.ip === '203.0.113.252'))

  // The instance admin in the Studio: the status, the catalog, a dry run, the lockout guard, the test console and bans.
  const got = await h.call('GET', I, { headers: from('192.0.2.210') })
  assert.equal(got.status, 200, got.text)
  assert.equal(got.json.firewall.mode, 'off'); assert.equal(got.json.status.shared.backend, 'sqlite')
  assert.ok(got.json.catalog.presets.some((p: any) => p.id === 'protect-sign-in')) // instance-only preset
  assert.ok((await h.call('GET', `${I}/lists?entries=1`)).json.lists.lists.tools.includes('curl/'))
  const dry = await h.call('PATCH', I, { headers: from('192.0.2.210'), body: { mode: 'enforce', rules: [{ id: 'bad-net', action: 'block', match: { ip: ['203.0.113.0/24'] } }], dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(fwA.instanceSettings().mode, 'off')
  // Blocking sign-in from the admin's own address would lock the instance admins out.
  const lock = await h.call('PATCH', I, { headers: from('192.0.2.210'), body: { mode: 'enforce', rules: [{ id: 'no-login', action: 'block', match: { ip: ['192.0.2.210'], path: ['/v1/auth/'] } }] } })
  assert.equal(lock.json.error.code, 'firewall_self_lockout'); assert.ok(lock.json.error.hint)
  const ok = await h.call('PATCH', I, { headers: from('192.0.2.210'), body: { mode: 'monitor', presets: ['protect-sign-in'] } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.firewall.mode, 'monitor')
  assert.equal((await h.call('POST', `${I}/bans`, { headers: from('192.0.2.210'), body: { ip: '203.0.113.251', seconds: 60 } })).status, 201)
  assert.ok(fwA.bans('*').some((b) => b.ip === '203.0.113.251'))
  const t = await h.call('POST', `${I}/test`, { headers: from('192.0.2.210'), body: { method: 'POST', userAgent: 'curl/8.4', settings: { mode: 'enforce' } } })
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.scopes[0].scope, 'instance'); assert.equal(t.json.scopes[0].decision.ruleId, 'protect-sign-in/sign-in-tools'); assert.match(t.json.outcome, /^blocked/)
  assert.equal((await h.call('POST', `${I}/test`, { headers: from('192.0.2.210'), body: { layer: 'site' } })).json.error.code, 'invalid_firewall_test') // no website layer on the instance

  // Denied: project tokens (even admin), non-admin users' personal tokens, limited tokens, and an approval policy changes nothing.
  const projectAdmin = await h.token(['admin'])
  assert.ok(!(await rpc(projectAdmin, 'tools/list')).result.tools.some((x: any) => x.name.startsWith('instance_firewall_')))
  assert.notEqual((await call(projectAdmin, 'call_api', { method: 'PATCH', path: I, body: { mode: 'off' }, confirm: true })).error, null)
  const member = await h.member('fw-mcp-admin@sec.test', 'admin')
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { currentPassword: 'member-password-1', label: 'member agent' } })).json.secret as string
  assert.ok(memberPat)
  assert.notEqual((await call(memberPat, 'call_api', { method: 'GET', path: I })).error, null)
  const limited = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'content only', permissions: ['content:read'] } })).json.secret as string
  assert.ok(!(await rpc(limited, 'tools/list')).result.tools.some((x: any) => x.name.startsWith('instance_firewall_')))
  const ro = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ro', policy: { requireApproval: ['writes'] } } })).json.secret as string
  assert.ok(ro)
  assert.equal((await call(ro, 'call_api', { method: 'PATCH', path: I, body: { mode: 'off' }, confirm: true })).error?.code, 'studio_only', 'never queued: no person approves an agent\'s firewall change')
  assert.equal(fwA.instanceSettings().mode, 'monitor')
  fwA.saveInstanceSettings({ ...fwA.instanceSettings(), mode: 'off', presets: [], rules: [] })
  fwA.unban('*', '203.0.113.251')
})

// ---------------------------------------------------------------- shared state between processes
test('shared backend: rate limits hold across processes, nothing is written on the request path, busy syncs are carried over', async () => {
  const shared = new DatabaseSync(fwA.shared!.file)
  const rows = () => (shared.prepare('SELECT COUNT(*) AS n FROM buckets').get() as { n: number }).n
  syncAll()
  fwA.saveInstanceSettings({ ...fwA.instanceSettings(), mode: 'enforce', rules: [{ id: 'q5', action: 'rate_limit', match: { routeGroup: ['query'] }, rateLimit: { requests: 5, windowSeconds: 600, by: 'ip' } }] })
  // B learns about the new instance rules at its next sync (no restart).
  assert.equal(fwB.instanceSettings().mode, 'enforce') // stored …
  syncAll()
  const reqA = () => h.call('GET', query, { anonymous: true, headers: from('203.0.113.77') })
  const reqB = async () => { const r = await httpB.request(`http://cms.test${query}`, { headers: from('203.0.113.77') }); return r.status }
  const before = rows()
  for (let i = 0; i < 3; i++) assert.equal((await reqA()).status, 200)
  assert.equal(rows(), before) // the request path did not write
  syncAll()
  assert.ok(rows() > before)
  assert.equal(await reqB(), 200)
  assert.equal(await reqB(), 200)
  assert.equal(await reqB(), 429) // 3 on A + 2 on B = the limit of 5, across both processes
  syncAll()
  assert.equal((await reqA()).status, 429)
  // Another client is not affected.
  assert.equal((await httpB.request(`http://cms.test${query}`, { headers: from('203.0.113.78') })).status, 200)

  // A busy shared file skips the sync without blocking and carries the counts over.
  fwA.buckets.take('*|probe|i:1', 10, 60_000)
  const lock = new DatabaseSync(fwA.shared!.file)
  lock.exec('BEGIN IMMEDIATE')
  const t0 = performance.now()
  assert.equal(fwA.syncShared(), false)
  assert.ok(performance.now() - t0 < 1000)
  lock.exec('ROLLBACK'); lock.close()
  assert.equal(fwA.syncShared(), true)
  assert.equal((shared.prepare("SELECT tokens FROM buckets WHERE key = '*|probe|i:1'").get() as { tokens: number }).tokens, 9)
  assert.equal(fwA.sharedInfo().backend, 'sqlite')
  assert.ok((fwA.sharedInfo() as any).skipped >= 1)
  shared.close()
  fwA.saveInstanceSettings({ ...fwA.instanceSettings(), mode: 'off', rules: [] })
  syncAll()
  assert.equal(await reqB(), 200)
})

test('shared backend: bans, unbans and list updates reach the other process', async () => {
  syncAll()
  fwA.saveProjectSettings(h.pid, { ...fwA.projectSettings(h.pid), mode: 'enforce' })
  fwA.ban(h.pid, '203.0.113.90', 120, 'scraping')
  const reqB = async (ip: string, ua = BROWSER) => (await httpB.request(`http://cms.test${query}`, { headers: from(ip, ua) })).status
  syncAll()
  assert.ok(fwB.bans(h.pid).some((b) => b.ip === '203.0.113.90' && b.reason === 'scraping'))
  assert.equal(await reqB('203.0.113.90'), 403)
  assert.equal(await reqB('203.0.113.91'), 200)
  fwB.unban(h.pid, '203.0.113.90')
  syncAll()
  assert.ok(!fwA.bans(h.pid).some((b) => b.ip === '203.0.113.90'))
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.90') })).status, 200)
  // Lists: A updates, B recompiles.
  fwA.saveProjectSettings(h.pid, { ...fwA.projectSettings(h.pid), presets: ['ai-training'] })
  const v = next(LISTS_VERSION)
  fwA.applyListsDocument(doc(v, { 'ai-training': [...UA_LISTS['ai-training'], 'SharedBot'] }), { source: 'api', by: 'test' })
  assert.equal(await reqB('203.0.113.92', 'SharedBot/2'), 200) // B has not synced yet
  syncAll()
  assert.equal(fwB.lists.version, v)
  assert.equal(await reqB('203.0.113.92', 'SharedBot/2'), 403)
  fwA.resetLists()
  fwA.saveProjectSettings(h.pid, { ...fwA.projectSettings(h.pid), mode: 'off', presets: [] })
  syncAll()
  assert.equal(fwB.lists.version, LISTS_VERSION)
})

// ---------------------------------------------------------------- CLI and bundled snapshots
test('separe pull firewall writes the snapshot; withSepareFirewall uses it as a fallback while the CMS is unreachable', async () => {
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1'), body: { mode: 'enforce', presets: ['ai-training'] } })).status, 200)
  const tok = await h.token(['content:read'])
  const out = join(h.dir, 'separe.firewall.json')
  const realFetch = globalThis.fetch
  const write = process.stderr.write
  const logs: string[] = []
  process.stderr.write = ((t: string) => { logs.push(String(t)); return true }) as typeof process.stderr.write
  const deps = { cwd: h.dir, out: (t: string) => logs.push(t) }
  try {
    globalThis.fetch = ((url: string, init: RequestInit) => h.http.request(String(url).replace('https://cms.example', 'http://cms.test'), init)) as typeof fetch
    assert.equal(await pullCli(['firewall', '--url', 'https://cms.example', '--project', h.pid, '--token', tok, '--out', out], deps), 0, logs.join(''))
    assert.equal(await pullCli(['firewall', '--url', 'https://cms.example', '--project', h.pid, '--token', 'wrong', '--out', join(h.dir, 'x.json')], deps), 1)
  } finally { globalThis.fetch = realFetch; process.stderr.write = write }
  assert.match(logs[0].replace(/\s+/g, ' '), /Wrote .*separe\.firewall\.json: mode enforce, \d+ website rules?, lists /)
  assert.match(logs.join('\n'), /401/)
  const snap = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(snap.mode, 'enforce'); assert.ok(snap.version); assert.ok(snap.rules.some((r: any) => r.match.userAgent?.includes('GPTBot')))
  // Edge/static website: the CMS is down, the bundled rules apply from the first request (no wait).
  const warn = console.warn; console.warn = () => {}
  try {
    const proxy = withSepareFirewall(async () => new Response('page'), {
      fallbackSnapshot: snap, apiUrl: 'https://cms.example', projectId: h.pid, token: tok, timeoutMs: 5000, report: false, fetch: (async () => { throw new Error('offline') }) as typeof fetch,
    })
    const t0 = performance.now()
    assert.equal((await proxy(new Request('https://site.test/', { headers: { 'user-agent': 'GPTBot/1.2', 'x-forwarded-for': '203.0.113.5' } }))).status, 403)
    assert.ok(performance.now() - t0 < 1000)
    assert.equal((await proxy(new Request('https://site.test/', { headers: { 'user-agent': BROWSER } }))).status, 200)
  } finally { console.warn = warn }
  // With the CMS reachable, fresh rules replace the bundled ones.
  await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1'), body: { mode: 'off', presets: [] } })
  const live = withSepareFirewall(async () => new Response('page'), { fallbackSnapshot: snap, apiUrl: 'https://cms.test', projectId: h.pid, token: tok, report: false, revalidate: 0,
    fetch: ((url: string, init: RequestInit) => h.http.request(String(url).replace('https://', 'http://'), init)) as typeof fetch })
  await live(new Request('https://site.test/', { headers: { 'user-agent': BROWSER } }))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal((await live(new Request('https://site.test/', { headers: { 'user-agent': 'GPTBot/1.2' } }))).status, 200) // the CMS says off now
})

test('separe firewall update-lists --file / --reset / --dry-run on the data directory; the server picks it up', async () => {
  const file = join(h.dir, 'lists.json')
  const v = next(LISTS_VERSION)
  writeFileSync(file, JSON.stringify(doc(v, { 'ai-assistants': [...UA_LISTS['ai-assistants'], 'CliAssistant-User'] })))
  const prev = process.env.SEPARE_DATA_DIR
  process.env.SEPARE_DATA_DIR = h.dir
  const log = console.log, err = console.error
  const out: string[] = []
  console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
  console.error = (...a: unknown[]) => { out.push(a.join(' ')) }
  try {
    assert.equal(await firewallCli(['update-lists', '--file', file, '--dry-run']), 0)
    assert.match(out.join('\n'), /Dry run: would activate lists/)
    assert.equal(fwA.reloadLists(), false)
    assert.equal(await firewallCli(['update-lists', '--file', file]), 0)
    assert.match(out.join('\n'), /ai-assistants: \+1 -0/)
    assert.equal(await firewallCli(['update-lists', '--file', join(h.dir, 'missing.json')]), 1)
    writeFileSync(join(h.dir, 'bad.json'), JSON.stringify(doc('2099.1.1', { tools: ['Mozilla'] })))
    out.length = 0
    assert.equal(await firewallCli(['update-lists', '--file', join(h.dir, 'bad.json')]), 1)
    assert.match(out.join('\n'), /lists\.tools\[0\]/)
    out.length = 0
    assert.equal(await firewallCli(['update-lists']), 0) // no sources chosen and no lists URL: nothing to do
    assert.match(out.join('\n'), /nothing to update\.\s+Next: separe firewall update-lists --sources/)
    assert.equal(await firewallCli([]), 0)
  } finally { console.log = log; console.error = err; if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev }
  // The server notices the stored lists (the minute timer, or the shared sync right away).
  syncAll()
  assert.equal(fwA.lists.version, v)
  assert.equal(fwA.lists.source, 'file')
  assert.ok(fwA.lists.lists['ai-assistants'].includes('CliAssistant-User'))
  fwA.resetLists()
  syncAll()
})

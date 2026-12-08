// TES-417 (0.44): project hosts (the base domain of Server admin › Site address, like Sanity's <projectId>.api.sanity.io). The base domain as a
// setting (env lock, dry run, denials); the host rewrite (versions, query strings, unknown projects, private datasets,
// instance paths refused, cookies ignored, tokens, CORS preflight, own media only); Caddy's ask approvals; the project's
// API addresses in GET /v1/projects/:pid, llms.txt and MCP; the DNS check and the doctor; the SDK's URL building.
delete process.env.SEPARE_PUBLIC_URL
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { createHttpApp } from '../src/server/http.ts'
import { registerInternalHttp } from '../src/mcp/dispatch.ts'
import { baseDomainProblem, cleanBaseDomain } from '../src/config.ts'
import { checkBaseDomain, normalizeBaseDomain, projectHostLabel, readBaseDomain, setBaseDomain, applyBaseDomain } from '../src/setup/project-hosts.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { createClient, projectApiBase } from '../sdk/index.js'
import { createImageUrlBuilder } from '../sdk/image.js'

const h = await securityHarness({ publicUrl: 'http://cms.test' })
const { app, call, http, pid } = h
const PW = 'owner-password-1' // the harness owner's password: real changes ask for it (site address guard)
after(() => h.cleanup())
const BASE = 'api.localhost' // *.localhost: the DNS check needs no network
const host = (p = pid) => `http://${p}.${BASE}`

const withEnv = async (vars: Record<string, string | undefined>, fn: () => Promise<void> | void) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { await fn() } finally { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}

test('base domains are cleaned and validated', () => {
  assert.equal(cleanBaseDomain(' https://API.Example.com/ '), 'api.example.com')
  assert.equal(cleanBaseDomain('*.api.example.com.'), 'api.example.com')
  assert.equal(cleanBaseDomain(''), undefined)
  assert.equal(normalizeBaseDomain('api.example.com'), 'api.example.com')
  assert.equal(normalizeBaseDomain('localhost'), 'localhost')
  for (const bad of ['example', '203.0.113.7', 'api.example.com:8443', 'api.example.com/v1', 'exa mple.com', '-x.example.com']) {
    assert.ok(baseDomainProblem(cleanBaseDomain(bad)), bad)
    assert.throws(() => normalizeBaseDomain(bad), (e: any) => e.code === 'invalid_base_domain' && !!e.hint, bad)
  }
})

test('setting the base domain: instance admins only, dry run first, env lock, null turns it off', async () => {
  const editor = await h.member('editor@hosts.test', 'editor')
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: BASE }, anonymous: true })).status, 401)
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: BASE }, cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: {} })).json.error.code, 'invalid_base_domain')
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: '10.0.0.1' } })).status, 422)
  const dry = await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: BASE, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.changed, false)
  assert.equal(dry.json.check.wildcard, true)
  assert.equal(app.config.baseDomain, undefined, 'a dry run changes nothing')
  const r = await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: `https://${BASE}/`, currentPassword: PW } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.changed, true)
  assert.equal(r.json.to, BASE)
  assert.equal(app.config.baseDomain, BASE)
  assert.equal(readBaseDomain(app.admin.db)?.domain, BASE)
  const v = await call('GET', '/v1/instance/site-address')
  assert.deepEqual({ domain: v.json.projectHosts.domain, source: v.json.projectHosts.source, pattern: v.json.projectHosts.pattern, wildcard: v.json.projectHosts.wildcard },
    { domain: BASE, source: 'stored', pattern: `http://<projectId>.${BASE}`, wildcard: `*.${BASE}` })
  // TES-517: the environment has no say.
  await withEnv({ SEPARE_BASE_DOMAIN: 'api.env.test' }, async () => {
    const view = (await call('GET', '/v1/instance/site-address')).json.projectHosts
    assert.deepEqual([view.domain, view.source], [BASE, 'stored'])
  })
  // Off and on again (null), and the audit trail.
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: null, currentPassword: PW } })).json.to, null)
  assert.equal(app.config.baseDomain, undefined)
  assert.equal((await http.request(`${host()}/v1/data/query/production?query=count(*)`)).status, 404, 'off: the project host is unknown')
  assert.equal((await call('PUT', '/v1/instance/site-address/base-domain', { body: { baseDomain: BASE, currentPassword: PW } })).json.changed, true)
  const audit = app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'instance.base_domain_changed'").get() as { n: number } | undefined
  if (audit) assert.ok(audit.n >= 2)
})

test('the project host serves the project API as /p/<projectId>/v1, with versions and query strings', async () => {
  const d = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(d.status, 200, d.text)
  const w = await h.token(['content:read', 'content:write', 'content:publish'])
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token: w, body: { mutations: [{ create: { _id: 'hello', _type: 'post', title: 'Hello hosts' } }] } })
  assert.ok(m.status < 300, m.text)
  const q = encodeURIComponent('*[_id == $id][0].title')
  const viaPath = await call('GET', `/p/${pid}/v1/data/query/production?query=${q}&$id="hello"`, { anonymous: true })
  const viaHost = await http.request(`${host()}/v1/data/query/production?query=${q}&$id="hello"`)
  assert.equal(viaHost.status, 200)
  const body = await viaHost.json() as any
  assert.equal(body.result, 'Hello hosts')
  assert.equal(body.result, viaPath.json.result)
  const dated = await http.request(`${host()}/v2025-02-19/data/query/production?query=${q}&$id="hello"`, { headers: { host: `${pid}.${BASE}:4400` } })
  assert.equal(dated.status, 200, 'vYYYY-MM-DD and a port in the Host header')
  assert.equal(((await dated.json()) as any).result, 'Hello hosts')
  const post = await http.request(`${host()}/v1/data/query/production`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'count(*[_id == "hello"])' }) })
  assert.equal(((await post.json()) as any).result, 1, 'read-only POST queries')
  // Writes with a token work the same way.
  const write = await http.request(`${host()}/v1/data/mutate/production`, { method: 'POST', headers: { authorization: `Bearer ${w}`, 'content-type': 'application/json' }, body: JSON.stringify({ mutations: [{ patch: { id: 'hello', set: { title: 'Patched' } } }] }) })
  assert.ok(write.status < 300, await write.text())
  // The project guide names the project host.
  const llms = await (await http.request(`${host()}/v1/llms.txt`, { headers: { authorization: `Bearer ${w}` } })).text()
  assert.match(llms, new RegExp(`Project host \\(TES-417\\): http://${pid}\\.api\\.localhost/v1`))
  assert.match(llms, /useProjectHostname: true/)
})

test('unknown project ids, other labels and non-API paths answer 404 with a hint', async () => {
  const unknown = await http.request(`${host('nope')}/v1/data/query/production?query=count(*)`)
  assert.equal(unknown.status, 404)
  const u = await unknown.json() as any
  assert.equal(u.error.code, 'not_found')
  assert.match(u.error.message, /No project nope/)
  assert.ok(u.error.hint)
  assert.equal((await http.request(`http://a.b.${BASE}/v1/data/query/production?query=1`)).status, 404, 'two labels are not a project host')
  for (const path of ['/admin/', '/mcp', '/healthz', `/p/${pid}/v1/data/query/production?query=1`, '/v1x/data', '/llms.txt']) {
    const r = await http.request(`${host()}${path}`, { method: path === '/mcp' ? 'POST' : 'GET' })
    assert.equal(r.status, 404, path)
    const j = await r.json() as any
    assert.match(j.error.hint, /site address|http:\/\/cms\.test/, path)
  }
  // /v1/auth and the instance API are not project routes: 404 with the hint, never a session.
  for (const path of ['/v1/auth/me', `/v1/projects/${pid}`, '/v1/instance/site-address']) {
    const r = await http.request(`${host()}${path}`, { headers: { cookie: h.owner.cookie } })
    assert.equal(r.status, 404, path)
    const j = await r.json() as any
    assert.match(j.error.message, /on the project host/, path)
    assert.match(j.error.hint, /http:\/\/cms\.test/, path)
  }
  const login = await http.request(`${host()}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@sec.test', password: 'owner-password-1' }) })
  assert.equal(login.status, 404)
  assert.equal(login.headers.get('set-cookie'), null)
})

test('private datasets: the same denial as /p/<projectId>; session cookies are ignored, tokens work', async () => {
  const c = await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })
  assert.ok(c.status < 300, c.text)
  const viaPath = await call('GET', `/p/${pid}/v1/data/query/secret?query=count(*)`, { anonymous: true })
  const viaHost = await http.request(`${host()}/v1/data/query/secret?query=count(*)`)
  assert.equal(viaHost.status, viaPath.status)
  assert.ok(viaHost.status === 401 || viaHost.status === 403 || viaHost.status === 404) // TES-743: a private dataset answers like a missing one
  // The owner's session works on the site address, not on the project host (no cookies there).
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/secret?query=count(*)`)).status, 200)
  const cookie = await http.request(`${host()}/v1/data/query/secret?query=count(*)`, { headers: { cookie: h.owner.cookie } })
  assert.equal(cookie.status, viaPath.status, 'the cookie is not read')
  const drafts = await http.request(`${host()}/v1/data/query/production?query=count(*)&perspective=drafts`, { headers: { cookie: h.owner.cookie } })
  assert.ok(drafts.status === 401 || drafts.status === 403, 'drafts need a token there')
  const t = await h.token(['content:read'])
  const ok = await http.request(`${host()}/v1/data/query/secret?query=count(*)`, { headers: { authorization: `Bearer ${t}` } })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('set-cookie'), null)
  // A token of another project gets nothing here.
  const other = await call('POST', '/v1/projects', { body: { name: 'Other' } })
  assert.ok(other.status < 300, other.text)
  const otherToken = await h.token(['content:read'], {}, other.json.project?.id ?? other.json.id)
  const denied = await http.request(`${host()}/v1/data/query/secret?query=count(*)`, { headers: { authorization: `Bearer ${otherToken}` } })
  assert.ok(denied.status === 401 || denied.status === 403 || denied.status === 404, String(denied.status)) // TES-743
})

test('CORS on the project host: the project CORS list applies, preflights included; the Studio origin is foreign there', async () => {
  const origin = 'https://www.site.test'
  const pre = (o: string) => http.request(`${host()}/v1/data/query/production?query=1`, { method: 'OPTIONS', headers: { origin: o, 'access-control-request-method': 'GET' } })
  assert.equal((await pre(origin)).status, 403)
  assert.equal((await pre('http://cms.test')).status, 403, 'the site address is not the project host\'s own origin')
  const add = await call('POST', `/v1/projects/${pid}/cors`, { body: { origin } })
  assert.ok(add.status < 300, add.text)
  const ok = await pre(origin)
  assert.equal(ok.status, 204)
  assert.equal(ok.headers.get('access-control-allow-origin'), origin)
  const get = await http.request(`${host()}/v1/data/query/production?query=1`, { headers: { origin } })
  assert.equal(get.status, 200)
  assert.equal(get.headers.get('access-control-allow-origin'), origin)
  assert.match(get.headers.get('vary') ?? '', /Origin/)
  // The project host's own origin is same-origin.
  assert.equal((await http.request(`${host()}/v1/data/query/production?query=1`, { headers: { origin: host(), host: `${pid}.${BASE}` } })).status, 200)
})

test('media: the project\'s own public asset URLs only', async () => {
  const own = await http.request(`${host()}/images/${pid}/production/0000000000000000000000000000000000000000-1x1.png`, { method: 'OPTIONS' })
  assert.equal(own.status, 204)
  assert.equal(own.headers.get('access-control-allow-origin'), '*')
  const missing = await http.request(`${host()}/images/${pid}/production/0000000000000000000000000000000000000000-1x1.png`)
  assert.equal(missing.status, 404)
  assert.doesNotMatch(((await missing.json()) as any).error.message, /project host/, 'served by the media route')
  const foreign = await http.request(`${host()}/images/someoneelse/production/x-1x1.png`)
  assert.equal(foreign.status, 404)
  assert.match(((await foreign.json()) as any).error.message, /on the project host/)
})

test('the TLS ask endpoint approves <existing projectId>.<base> only', async () => {
  const ask = async (d: string) => (await http.request(`http://separe:4400/internal/tls/ask?domain=${encodeURIComponent(d)}`)).status
  assert.equal(await ask(`${pid}.${BASE}`), 200)
  assert.equal(await ask(`${pid.toUpperCase()}.${BASE}.`), 200, 'case and a trailing dot')
  assert.equal(await ask(`nope.${BASE}`), 404, 'not an arbitrary label (Let\'s Encrypt limits)')
  assert.equal(await ask(`x.${pid}.${BASE}`), 404)
  assert.equal(await ask(BASE), 404, 'the base domain itself is not a host of this instance')
  assert.equal((await http.request(`http://separe:4400/internal/tls/ask?domain=${pid}.${BASE}`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 404, 'never through a proxy')
})

test('host validation with SEPARE_ALLOWED_HOSTS allows project hosts; site and media hosts win over the pattern', async () => {
  await withEnv({ SEPARE_ALLOWED_HOSTS: 'cms.test' }, async () => {
    const strict = createHttpApp(app)
    assert.equal((await strict.request(`${host()}/v1/data/query/production?query=1`, { headers: { host: `${pid}.${BASE}` } })).status, 200)
    assert.equal((await strict.request('http://evil.test/v1/auth/me', { headers: { host: 'evil.test' } })).status, 403)
    registerInternalHttp(app, http) // createHttpApp() took over MCP's in-process dispatch: give it back
  })
  const before = app.config.publicUrl
  app.config.publicUrl = `http://${pid}.${BASE}`
  try { assert.equal(projectHostLabel(app, `${pid}.${BASE}`), null, 'the site address is never a project host') } finally { app.config.publicUrl = before }
  assert.equal(projectHostLabel(app, `${pid}.${BASE}`), pid)
  assert.equal(projectHostLabel(app, `under_score.${BASE}`), null)
})

test('the project API addresses: GET /v1/projects/:pid and MCP get_project_context', async () => {
  const r = await call('GET', `/v1/projects/${pid}`)
  assert.deepEqual(r.json.api, { url: `http://cms.test/p/${pid}/v1`, projectHost: { origin: host(), url: `${host()}/v1`, sdk: { apiHost: `http://${BASE}`, useProjectHostname: true } } })
  const admin = await h.token(['admin'])
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const init = await rpc('initialize', { protocolVersion: '2025-11-25' })
  assert.match(init.result.instructions, new RegExp(`Project API for websites: http://${pid}\\.api\\.localhost/v1`))
  const ctx = await rpc('tools/call', { name: 'get_project_context', arguments: { setup: false } })
  assert.equal(JSON.parse(ctx.result.content[0].text).api.projectHost.url, `${host()}/v1`)
  // The instance route through call_api is for instance admins' agents: a project token is refused (TES-712).
  const denied = await rpc('tools/call', { name: 'call_api', arguments: { method: 'PUT', path: '/v1/instance/site-address/base-domain', body: { baseDomain: BASE }, dryRun: true } })
  assert.ok(denied.result.isError, 'project tokens cannot set the base domain')
  assert.match(denied.result.content[0].text, /path_not_allowed/)
})

test('the DNS check: a wildcard record that points here is ok; none, or elsewhere, has a hint', async () => {
  await withEnv({ SEPARE_SERVER_IPS: '203.0.113.7' }, async () => {
    const yes = await checkBaseDomain(null, 'api.example.com', { resolve4: async () => ['203.0.113.7'], resolve6: async () => [] })
    assert.equal(yes.ok, true)
    assert.equal(yes.matches, true)
    assert.match(yes.probe, /^separe-check-[a-z0-9]+\.api\.example\.com$/)
    const none = await checkBaseDomain(null, 'api.example.com', { resolve4: async () => { throw new Error('ENOTFOUND') }, resolve6: async () => [] })
    assert.equal(none.ok, false)
    assert.equal(none.wildcard, false)
    assert.match(none.hint!, /\*\.api\.example\.com/)
    const elsewhere = await checkBaseDomain(null, 'api.example.com', { resolve4: async () => ['198.51.100.1'], resolve6: async () => [] })
    assert.equal(elsewhere.ok, false)
    assert.equal(elsewhere.matches, false)
    const dry = await setBaseDomain(app, 'api.example.com', { dryRun: true, deps: { resolve4: async () => [], resolve6: async () => [] } })
    assert.equal(dry.changed, false)
    assert.ok(dry.warnings.some((w) => /no DNS record/.test(w)))
  })
  const report = await runDoctor({ app: { ...app, config: { ...app.config, baseDomain: 'api.example.com' } } as never, only: ['project_hosts'], env: { SEPARE_SERVER_IPS: '203.0.113.7' }, dns: { resolve4: async () => [], resolve6: async () => [] } })
  assert.equal(report.checks[0].id, 'project_hosts')
  assert.equal(report.checks[0].status, 'warn')
  assert.match(report.checks[0].hint ?? '', /wildcard/)
  const off = await runDoctor({ app: { ...app, config: { ...app.config, baseDomain: undefined } } as never, only: ['project_hosts'], env: {} })
  assert.equal(off.checks[0].status, 'skip')
  const gone = await runDoctor({ only: ['config'], env: { SEPARE_BASE_DOMAIN: '10.0.0.1', SEPARE_DATA_DIR: h.dir } })
  assert.equal(gone.checks[0].status, 'warn')
  assert.match(gone.checks[0].message, /Unknown variables: SEPARE_BASE_DOMAIN/)
})

test('applyBaseDomain: the stored value replaces the configured one', async () => {
  app.config.baseDomain = 'stale.test'
  assert.equal(applyBaseDomain(app), true)
  assert.equal(app.config.baseDomain, BASE)
  app.config.baseDomain = BASE
})

test('SDK: useProjectHostname builds https://<projectId>.<apiHost host>/v<version>/…', async () => {
  assert.equal(projectApiBase({ apiHost: 'https://cms.example.com', projectId: 'w9zcn2uw', apiVersion: '2026-11-01' }), 'https://cms.example.com/p/w9zcn2uw/v2026-11-01')
  assert.equal(projectApiBase({ apiHost: 'https://api.example.com/', projectId: 'w9zcn2uw', apiVersion: 'v1', useProjectHostname: true }), 'https://w9zcn2uw.api.example.com/v1')
  const urls: string[] = []
  const client = createClient({ apiHost: 'https://api.example.com', useProjectHostname: true, projectId: 'w9zcn2uw', dataset: 'production', apiVersion: '2026-11-01',
    fetch: async (url: string) => { urls.push(url); return new Response(JSON.stringify({ result: 1, ms: 0 }), { headers: { 'content-type': 'application/json' } }) } })
  await client.fetch('count(*)', { a: 1 })
  assert.match(urls[0], /^https:\/\/w9zcn2uw\.api\.example\.com\/v2026-11-01\/data\/query\/production\?query=count/)
  assert.match(urls[0], /%24a=1|\$a=1/)
  assert.throws(() => createClient({ apiHost: 'https://api.example.com', useProjectHostname: true, projectId: 'Under_Score', dataset: 'production' }), /not a valid host name label/)
  const img = createImageUrlBuilder(client).image({ asset: { _ref: 'image-abc123-10x20-png' } }).url()
  assert.match(img, /^https:\/\/w9zcn2uw\.api\.example\.com\/images\/w9zcn2uw\/production\//)
  // Against this server: the same client shape reaches the project host.
  const live = createClient({ apiHost: `http://${BASE}`, useProjectHostname: true, projectId: pid, dataset: 'production', fetch: (u: string, i?: RequestInit) => http.request(u, i) as Promise<Response> })
  assert.equal(await live.fetch('*[_id == "hello"][0].title'), 'Patched')
})

test('MCP call_api PUT …/base-domain for an instance admin\'s agent: dry run, confirm, null turns it off', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'hosts agent' } })).json.secret as string
  let id = 0
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc('tools/call', { name, arguments: args })
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const put = (baseDomain: string | null, more: Record<string, unknown> = {}) => tool('call_api', { method: 'PUT', path: '/v1/instance/site-address/base-domain', body: { baseDomain }, ...more })
  assert.equal((await put('other.localhost')).data.code, 'confirmation_required')
  const dry = await put('other.localhost', { dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.data))
  assert.equal(dry.data.changed, false)
  assert.equal(app.config.baseDomain, BASE)
  const got = await tool('get_instance_status', { part: 'site_address' })
  assert.equal(got.data.site_address.projectHosts.domain, BASE)
  const off = await put(null, { confirm: true })
  assert.ok(off.ok, JSON.stringify(off.data))
  assert.equal(off.data.to, null)
  assert.equal(app.config.baseDomain, undefined)
  assert.equal((await put(BASE, { confirm: true })).data.to, BASE)
})

test('CLI: separe site-address base-domain against a data directory', async () => {
  const { spawnSync } = await import('node:child_process')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'separe-hosts-cli-'))
  try {
    const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'site-address', ...args], {
      encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: dir, SEPARE_PUBLIC_URL: '', SEPARE_SECRET_KEY: 'test-secret-key-for-project-hosts-cli-0123' }, timeout: 60_000,
    })
    const { siteAddressCli } = await import('../src/cli/site-address.ts')
    const { inProcess } = await import('./cli-helpers.ts')
    assert.equal((await inProcess(() => siteAddressCli(['base-domain']))).code, 2, 'a missing domain, before the data directory is opened')
    const dry = cli('base-domain', 'api.localhost', '--dry-run', '--json')
    assert.equal(dry.status, 0, dry.stderr + dry.stdout)
    assert.equal(JSON.parse(dry.stdout).changed, false)
    const set = cli('base-domain', 'api.localhost')
    assert.equal(set.status, 0, set.stderr + set.stdout)
    assert.match(set.stdout, /Project hosts: off → api\.localhost/)
    assert.match(cli('show').stdout, /Project hosts: http:\/\/<projectId>\.api\.localhost:4400\/v1/)
    assert.match(cli('base-domain', 'off').stdout, /api\.localhost → off/)
    const bad = cli('base-domain', '10.0.0.1', '--json')
    assert.equal(bad.status, 1)
    assert.equal(JSON.parse(bad.stdout).error.code, 'invalid_base_domain')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

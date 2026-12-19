// TES-344: `separe login | logout | whoami` against an in-process server: the OAuth flow (DCR, PKCE, loopback
// redirect, resource <url>/v1), the stored credential (0600 in a 0700 folder, never printed), the precedence of
// --token, the environment and the stored login, refresh with rotation, the HTTP API accepting API-resource tokens
// only (never MCP-resource ones, never the admin scope), and logout revoking the grant.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import { login, loginCli } from '../sdk/cli/login.ts'
import { storedLogin, saveLogin, credentialsFile, freshAccessToken, configDir } from '../sdk/cli/credentials.ts'
import { resolveRemote } from '../sdk/cli/remote.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-login-'))
const URL_ = 'http://cms.test'
const { app, seeded } = await seededDemo({ dataDir: join(dir, 'data'), publicUrl: URL_, secondOrganization: false })
const pid = seeded.project.id
const http = createHttpApp(app)
const admin = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
test.after(() => rmSync(dir, { recursive: true, force: true }))

/** fetch for the CLI: the server in-process, everything else (the loopback redirect) over the network. */
const fetchShim = (u: string, i?: RequestInit) => (u.startsWith(URL_) ? http.request(u, i) : globalThis.fetch(u, i)) as Promise<Response>
const env = { HOME: join(dir, 'home'), SEPARE_CONFIG_DIR: join(dir, 'home', '.config', 'separe'), PATH: '' }

/** The "browser": follows the authorization URL, approves as the admin with `choice`, then hits the loopback redirect. */
const approveAs = (choice: Record<string, unknown>) => async (authUrl: string) => {
  const r = await http.request(authUrl)
  assert.equal(r.status, 302)
  const id = new URL(r.headers.get('location')!, URL_).searchParams.get('request')!
  assert.ok(id, `consent redirect: ${r.headers.get('location')}`)
  const info = agents(app).oauth.requestInfo(id, admin.id)
  assert.ok(!info.requested.includes('admin'), 'the CLI never asks for admin')
  assert.equal(info.resource, `${URL_}/v1`)
  const out = agents(app).oauth.approve(id, admin.id, { permissions: ['content:read', 'content:write', 'schema:write'], ...choice } as never)
  await globalThis.fetch(out.redirectTo)
}

const api = (token: string, path: string, init: RequestInit = {}) => http.request(`${URL_}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })

let printed = ''
const print = (l: string) => { printed += l + '\n' }

test('login: browser OAuth with PKCE and a loopback redirect stores a 0600 credential and prints no secret', async () => {
  const l = await login(URL_, { fetch: fetchShim, env, print, open: approveAs({ projectId: pid }) })
  assert.match(l.accessToken, /^tso_/)
  assert.match(l.refreshToken!, /^tsr_/)
  assert.equal(l.user?.email, admin.email)
  assert.deepEqual(l.projects?.map((p) => p.id), [pid])
  const file = credentialsFile(env)
  assert.equal(file, join(env.SEPARE_CONFIG_DIR, 'credentials.json'))
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(configDir(env)).mode & 0o777, 0o700)
  }
  assert.equal(storedLogin(`${URL_}/`, env)?.accessToken, l.accessToken, 'keyed by the normalized URL')
  assert.ok(!printed.includes(l.accessToken) && !printed.includes(l.refreshToken!), 'no secret on the terminal')
  assert.match(printed, /oauth\/authorize\?/)
})

test('TES-750: login with --no-browser opens nothing and says to open the address on this machine', async () => {
  let out = ''
  let opened = false
  const followed: Promise<void>[] = []
  const l = await login(URL_, { fetch: fetchShim, env: { ...env, SEPARE_CONFIG_DIR: join(dir, 'home-nb') }, browser: false, open: () => { opened = true },
    print: (line) => {
      out += line + '\n'
      const url = /\n {2}(\S*\/oauth\/authorize\?\S+)/.exec(line)?.[1]
      if (url) followed.push(approveAs({ projectId: pid })(url)) // the person opens it by hand
    } })
  await Promise.all(followed)
  assert.equal(opened, false, 'no browser is opened')
  assert.ok(l.accessToken)
  assert.doesNotMatch(out, /Opening the browser/)
  assert.match(out, /open this address in a browser on this machine/)
  assert.match(out, /waits here for the answer on 127\.0\.0\.1:\d+/)
})

test('login: the API-resource token works on the project HTTP API with the granted scopes, not beyond', async () => {
  const l = storedLogin(URL_, env)!
  const schema = await api(l.accessToken, `/v1/projects/${pid}/schema`)
  assert.equal(schema.status, 200)
  const deploy = await api(l.accessToken, `/v1/projects/${pid}/schema/deploy`, { method: 'POST', body: JSON.stringify({ schema: (await schema.json() as any).schema, dryRun: true }) })
  assert.equal(deploy.status, 200, await deploy.clone().text())
  // No admin scope: member and token management are refused.
  assert.equal((await api(l.accessToken, `/v1/projects/${pid}/tokens`)).status, 403)
  // MCP works with the same token.
  const mcp = await api(l.accessToken, '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }) })
  const me = JSON.parse(((await mcp.json()) as any).result.content[0].text)
  assert.equal(me.auth.method, 'oauth')
  assert.equal(me.user.email, admin.email)
})

test('login: tokens issued for /mcp stay MCP-only, and the API resource never carries admin', async () => {
  // An ordinary MCP OAuth grant (resource /mcp) through the same endpoints.
  const reg = await (await http.request(`${URL_}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Some MCP client', redirect_uris: ['http://127.0.0.1/cb'], token_endpoint_auth_method: 'none' }) })).json() as { client_id: string }
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const q = (extra: Record<string, string>) => new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_challenge: challenge, code_challenge_method: 'S256', state: 's', ...extra })
  const r = await http.request(`${URL_}/oauth/authorize?${q({ scope: 'content:read' })}`)
  const id = new URL(r.headers.get('location')!, URL_).searchParams.get('request')!
  const code = new URL(agents(app).oauth.approve(id, admin.id, { projectId: pid, permissions: ['content:read'] }).redirectTo).searchParams.get('code')!
  const tok = await (await http.request(`${URL_}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: 'http://127.0.0.1:9/cb', client_id: reg.client_id, code_verifier: verifier }).toString() })).json() as { access_token: string }
  const denied = await api(tok.access_token, `/v1/projects/${pid}/schema`)
  assert.equal(denied.status, 401)
  // TES-875: a valid token in the wrong place says where it works (token_requires_mcp), not "unknown or expired".
  assert.equal(((await denied.json()) as any).error.code, 'token_requires_mcp')
  // admin for the API resource is refused at the authorization endpoint (back to the client with invalid_scope).
  const bad = await http.request(`${URL_}/oauth/authorize?${q({ scope: 'content:read admin', resource: `${URL_}/v1` })}`)
  assert.equal(new URL(bad.headers.get('location')!).searchParams.get('error'), 'invalid_scope')
  const meta = await (await http.request(`${URL_}/.well-known/oauth-protected-resource/v1`)).json() as { resource: string; scopes_supported: string[] }
  assert.equal(meta.resource, `${URL_}/v1`)
  assert.ok(!meta.scopes_supported.includes('admin'))
})

test('login: precedence is --token, then the environment, then the stored login', () => {
  const l = storedLogin(URL_, env)!
  const base = { values: { url: URL_ }, envOrder: { token: ['SEPARE_TOKEN'] } }
  assert.equal(resolveRemote({ ...base, values: { url: URL_, token: 'flag' }, env: { ...env, SEPARE_TOKEN: 'envtok' } })!.token, 'flag')
  const fromEnv = resolveRemote({ ...base, env: { ...env, SEPARE_TOKEN: 'envtok' } })!
  assert.equal(fromEnv.token, 'envtok')
  assert.equal(fromEnv.login, undefined)
  const fromLogin = resolveRemote({ ...base, env })!
  assert.equal(fromLogin.token, l.accessToken)
  assert.equal(fromLogin.login?.url, URL_)
  assert.match(fromLogin.tokenFrom, /separe login/)
  // Another instance has no login: no token, and the message names all three ways.
  const other = resolveRemote({ ...base, values: { url: 'http://other.test' }, env })!
  assert.equal(other.token, undefined)
  // An env object without a config location (unit tests of other commands) never reads stored logins.
  assert.equal(resolveRemote({ ...base, env: { SEPARE_URL: URL_ } })!.token, undefined)
})

test('login: an expiring access token is refreshed and the refresh token rotates', async () => {
  const l = storedLogin(URL_, env)!
  const oldRefresh = l.refreshToken!
  saveLogin({ ...l, expiresAt: new Date(Date.now() - 1000).toISOString() }, env)
  const stale = storedLogin(URL_, env)!
  const token = await freshAccessToken(stale, { fetch: fetchShim, env })
  assert.notEqual(token, l.accessToken)
  const saved = storedLogin(URL_, env)!
  assert.equal(saved.accessToken, token)
  assert.notEqual(saved.refreshToken, oldRefresh)
  if (process.platform !== 'win32') assert.equal(statSync(credentialsFile(env)).mode & 0o777, 0o600)
  assert.equal((await api(token, `/v1/projects/${pid}/schema`)).status, 200)
})

test('whoami and logout: live identity, then the grant is revoked on the server and the file removed', async () => {
  printed = ''
  assert.equal(await loginCli('whoami', ['--url', URL_, '--json'], { fetch: fetchShim, env, print }), 0)
  const me = JSON.parse(printed)
  assert.equal(me.user.email, admin.email)
  assert.equal(me.auth.method, 'oauth')
  assert.ok(me.projects.some((p: { id: string; permissions: string[] }) => p.id === pid && p.permissions.includes('schema:write')))
  const token = storedLogin(URL_, env)!.accessToken
  printed = ''
  assert.equal(await loginCli('logout', ['--url', URL_], { fetch: fetchShim, env, print }), 0)
  assert.match(printed, /revoked on the server/)
  assert.equal(storedLogin(URL_, env), undefined)
  assert.ok(!existsSync(credentialsFile(env)), 'the last login removes the file')
  assert.equal((await api(token, `/v1/projects/${pid}/schema`)).status, 401)
  printed = ''
  assert.equal(await loginCli('whoami', ['--url', URL_], { fetch: fetchShim, env, print: () => {} }), 1)
})

test('login: a grant over all projects acts as the user on project routes, and nowhere else', async () => {
  const l = await login(URL_, { fetch: fetchShim, env, print: () => {}, open: approveAs({ projects: '*' }) })
  assert.equal((await api(l.accessToken, `/v1/projects/${pid}/schema`)).status, 200)
  assert.equal((await api(l.accessToken, `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`)).status, 200)
  // Instance and user routes see no user session: a personal grant is not a Studio login.
  assert.ok([401, 403].includes((await api(l.accessToken, '/v1/instance/users')).status))
  // A grant with an approval policy is refused on the HTTP API (approvals only exist on MCP).
  const svc = agents(app)
  const pat = svc.credentials.personalForUser(admin.id).find((p) => p.kind === 'oauth' && p.label.startsWith('Separe CLI'))!
  svc.credentials.updatePersonal(pat.id, { policy: { requireApproval: ['content.publish'] } })
  const refused = await api(l.accessToken, `/v1/projects/${pid}/schema`)
  assert.equal(refused.status, 403)
  assert.equal(((await refused.json()) as any).error.code, 'agent_policy_requires_mcp')
  assert.equal(await loginCli('logout', ['--all'], { fetch: fetchShim, env, print: () => {} }), 0)
})

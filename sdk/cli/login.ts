// SPDX-License-Identifier: MIT

// TES-344: `separe login | logout | whoami`, a browser sign-in for the CLI like `sanity login`, and `separe mcp
// configure` (./mcp-configure.ts). The login is the server's own OAuth 2.1 flow (src/agent/oauth.ts): dynamic client
// registration, authorization code + PKCE S256 with a loopback redirect (RFC 8252: http://127.0.0.1:<random port>),
// `state` and `iss` checked, resource <instance>/v1 (RFC 8707) so the grant works on the HTTP API as well as /mcp. The
// user picks the project(s) or organization on the consent screen; the grant never has the admin scope. Tokens are
// stored per instance by ./credentials.ts (0600) and never printed.
// This module stays free of server code (the separe package ships it).
import { parseArgs } from './args.ts'
import { createServer, type Server } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { hostname } from 'node:os'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { CliError, printError, writeOut, Prompter, banner, reflow, outWidth, formatHelp, success, plural } from './tty.ts'
import { VERSION } from './version.ts'
import { envSources } from './env-file.ts'
import { brandPage } from './brand-page.ts'
import { instanceKey, listLogins, removeLogin, saveLogin, storedLogin, freshAccessToken, credentialsFile, type StoredLogin, type FetchLike } from './credentials.ts'
import { configureMcp, parseClients, type ConfigureResult } from './mcp-configure.ts'

/** TES-361: as remote.ts (CLI_CLIENT), without importing it here. */
const CLI_CLIENT = `separe-cli/${VERSION}`

/** Scopes `separe login` asks for: everything a website repository needs, never admin. */
export const LOGIN_SCOPES = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write']
const TIMEOUT_MS = 5 * 60_000

const b64url = (b: Buffer) => b.toString('base64url')
const sameText = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }

export interface LoginDeps {
  fetch?: FetchLike
  /** Opens the authorization URL (default: the system browser; tests follow it themselves). */
  open?: (url: string) => void | Promise<void>
  /** TES-750: false (--no-browser) prints the address to open instead of opening a browser. */
  browser?: boolean
  env?: Record<string, string | undefined>
  print?: (line: string) => void
  timeoutMs?: number
}

interface ServerMetadata { issuer: string; authorization_endpoint: string; token_endpoint: string; registration_endpoint?: string; revocation_endpoint?: string }

async function getJson<T>(f: FetchLike, url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  let res: Response
  try { res = await f(url, { ...init, headers: { accept: 'application/json', 'x-separe-client': CLI_CLIENT, ...(init?.headers ?? {}) } }) } catch (e) {
    throw new CliError(`Cannot reach ${new URL(url).origin}: ${(e as Error).message}`, { code: 'unreachable', hint: 'Check the URL (--url) and that the server runs' })
  }
  const text = await res.text()
  let body: T
  try { body = (text ? JSON.parse(text) : {}) as T } catch { throw new CliError(`${url} did not answer JSON (HTTP ${res.status})`, { code: 'not_separe', hint: 'Is this the address of a Separe server? Use the URL of the Studio without /admin' }) }
  return { status: res.status, body }
}

/** Opens a URL in the system browser without a shell; errors are ignored (the URL is printed too). */
export function openBrowser(url: string) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  try { spawn(cmd, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref() } catch { /* printed anyway */ }
}

const PAGE = brandPage // TES-380: the branded sign-in answer (./brand-page.ts)

/** Waits for the loopback redirect; resolves with the code. */
function waitForCode(server: Server, expect: { state: string; issuer: string }, timeoutMs: number): Promise<string> {
  return new Promise((resolveCode, reject) => {
    const timer = setTimeout(() => reject(new CliError('Timed out waiting for the browser sign-in', { code: 'timeout', hint: 'Run separe login again and approve the request in the browser within 5 minutes' })), timeoutMs)
    server.on('request', (req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return }
      const done = (status: number, title: string, text: string) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE(title, text))
      const state = u.searchParams.get('state') ?? ''
      if (!sameText(state, expect.state)) { done(400, 'Sign-in failed', 'This answer does not belong to the running separe login. Close this tab and run it again.'); return }
      const iss = u.searchParams.get('iss')
      clearTimeout(timer)
      if (iss && iss !== expect.issuer) { done(400, 'Sign-in failed', 'The answer came from another server.'); reject(new CliError(`The authorization answer came from ${iss}, not ${expect.issuer}`, { code: 'issuer_mismatch' })); return }
      const error = u.searchParams.get('error')
      if (error) { done(400, 'Sign-in cancelled', 'You can close this tab.'); reject(new CliError(`Sign-in ${error === 'access_denied' ? 'was denied' : `failed: ${error}`}${u.searchParams.get('error_description') ? ` (${u.searchParams.get('error_description')})` : ''}`, { code: error })); return }
      const code = u.searchParams.get('code')
      if (!code) { done(400, 'Sign-in failed', 'No authorization code.'); reject(new CliError('The redirect had no authorization code', { code: 'invalid_request' })); return }
      done(200, 'Signed in to Separe', 'The separe CLI has your sign-in. You can close this tab and go back to the terminal.')
      resolveCode(code)
    })
  })
}

/** Calls an MCP tool with a bearer token and returns its JSON result (whoami). */
export async function callTool(f: FetchLike, issuer: string, token: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const { status, body } = await getJson<any>(f, `${issuer}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  if (status === 401) throw new CliError('The server refused the login token (401)', { code: 'invalid_token', hint: `Sign in again: separe login --url ${issuer}` })
  if (body?.error) throw new CliError(`${name}: ${body.error.message}`, { code: 'mcp_error' })
  const text = body?.result?.content?.[0]?.text
  if (body?.result?.isError) throw new CliError(`${name}: ${text ?? 'failed'}`, { code: 'mcp_error' })
  try { return body?.result?.structuredContent ?? JSON.parse(text) } catch { return text }
}

/** The whole sign-in. Returns the stored login (without printing any secret). */
export async function login(url: string, deps: LoginDeps = {}): Promise<StoredLogin> {
  const f = deps.fetch ?? ((u, i) => globalThis.fetch(u, i))
  const print = deps.print ?? ((l: string) => writeOut(l + '\n'))
  const base = instanceKey(url)
  // RFC 8414 discovery; the endpoints must belong to the issuer.
  const meta = (await getJson<ServerMetadata>(f, `${base}/.well-known/oauth-authorization-server`)).body
  if (!meta?.issuer || !meta.authorization_endpoint || !meta.token_endpoint) throw new CliError(`${base} is not a Separe server (no OAuth metadata)`, { code: 'not_separe', hint: 'Pass the address of the server (the Studio is at <url>/admin/)' })
  const issuer = meta.issuer.replace(/\/+$/, '')
  for (const e of [meta.authorization_endpoint, meta.token_endpoint, meta.registration_endpoint].filter(Boolean) as string[]) {
    if (new URL(e).origin !== new URL(issuer).origin) throw new CliError(`The server's OAuth endpoint ${e} is not on ${issuer}`, { code: 'issuer_mismatch' })
  }
  if (new URL(issuer).protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(issuer).hostname)) print(`! ${issuer} uses plain http: tokens travel unencrypted. Use https for anything but a local server.`)
  if (issuer !== base) print(`! The server calls itself ${issuer} (SEPARE_PUBLIC_URL); signing in there.`)

  const server = createServer()
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => ok()) })
  try {
    const port = (server.address() as { port: number }).port
    const redirectUri = `http://127.0.0.1:${port}/callback`
    // A fresh public client per login (RFC 7591); its loopback redirect URI matches any port (RFC 8252 §7.3).
    let clientId: string
    {
      if (!meta.registration_endpoint) throw new CliError('This server does not allow dynamic client registration (SEPARE_OAUTH_DCR=0)', { code: 'registration_disabled', hint: 'Use a token instead: --token, or SEPARE_TOKEN in .env' })
      const reg = await getJson<{ client_id?: string; error_description?: string }>(f, meta.registration_endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: `Separe CLI (${hostname().slice(0, 60)})`, redirect_uris: ['http://127.0.0.1/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', software_id: 'separe-cli', software_version: VERSION, scope: LOGIN_SCOPES.join(' ') }),
      })
      if (!reg.body.client_id) throw new CliError(`Client registration failed: ${reg.body.error_description ?? `HTTP ${reg.status}`}`, { code: 'registration_failed' })
      clientId = reg.body.client_id
    }
    const verifier = b64url(randomBytes(32))
    const state = b64url(randomBytes(16))
    const auth = new URL(meta.authorization_endpoint)
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: LOGIN_SCOPES.join(' '), state, code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: `${issuer}/v1` })) auth.searchParams.set(k, v)
    const code = waitForCode(server, { state, issuer }, deps.timeoutMs ?? TIMEOUT_MS)
    if (deps.browser === false) {
      // TES-750: --no-browser opens nothing: say so, and that the answer comes back to this machine's loopback port.
      print(`To sign in to ${issuer}, open this address in a browser on this machine:\n\n  ${auth}\n\nChoose the project (or organization) this CLI may use. The CLI waits here for the answer on 127.0.0.1:${port}.`)
    } else {
      print(`Opening the browser to sign in to ${issuer}. If it does not open, visit:\n\n  ${auth}\n\nChoose the project (or organization) this CLI may use, then come back here.`)
      await (deps.open ?? openBrowser)(auth.toString())
    }
    const tok = await getJson<{ access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }>(f, meta.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: await code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: `${issuer}/v1` }).toString(),
    })
    if (!tok.body.access_token) throw new CliError(`The token exchange failed: ${tok.body.error_description ?? tok.body.error ?? `HTTP ${tok.status}`}`, { code: tok.body.error ?? 'token_failed' })
    const now = Date.now()
    const stored: StoredLogin = {
      url: base, issuer, clientId, accessToken: tok.body.access_token, refreshToken: tok.body.refresh_token,
      expiresAt: new Date(now + (tok.body.expires_in ?? 3600) * 1000).toISOString(), scope: tok.body.scope ?? LOGIN_SCOPES.join(' '), createdAt: new Date(now).toISOString(),
    }
    try {
      const me = await callTool(f, issuer, stored.accessToken, 'whoami')
      stored.user = me?.user ? { id: me.user.id, email: me.user.email, name: me.user.name ?? null } : null
      stored.organization = me?.organization ?? null
      stored.projects = Array.isArray(me?.projects) ? me.projects.map((p: { id: string; name: string; role: string | null }) => ({ id: p.id, name: p.name, role: p.role })) : []
    } catch { /* an older server without whoami: the login still works */ }
    const previous = storedLogin(base, deps.env)
    saveLogin(stored, deps.env)
    // Signing in again replaces the old grant: revoke it so it does not linger on the server (best effort).
    if (previous && previous.clientId !== clientId) {
      await f(`${previous.issuer}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: previous.refreshToken ?? previous.accessToken, client_id: previous.clientId }).toString() }).catch(() => undefined)
    }
    return stored
  } finally {
    server.close()
    server.closeAllConnections?.()
  }
}

const USAGE = `Usage:
  separe login [--url <instance>] [--no-browser] [--skills] [--mcp] [--json]
  separe logout [--url <instance> | --all] [--json]
  separe whoami [--url <instance>] [--json]
  separe mcp configure [--url <instance>] [--client <ids>|all] [--scope user|project] [--project <id>] [--name separe] [--force] [--dry-run] [--json]

  login     sign in through the browser (OAuth with PKCE); the CLI stores a per-instance login in
            ${credentialsFile().replace(process.env.HOME ?? '\0', '~')} (0600). Commands that talk to that server use it when
            neither --token nor a token variable (SEPARE_TOKEN, also from .env) is set. No admin scope.
            --skills installs the client skills into .claude/skills, --mcp runs mcp configure afterwards.
  logout    revokes the login on the server and deletes it (--all: every instance)
  whoami    who the stored login is, checked live against the server
  mcp configure
            adds <instance>/mcp to Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode and Windsurf
            (the ones installed, or --client). Only the URL is written: each client signs in with OAuth, once
            per server, and the connection reaches the projects you choose on the consent screen.
            --scope project writes the project files (.mcp.json, .cursor/mcp.json, .vscode/mcp.json, …), with
            the repository's project (projectId in separe.config.*) as the default: <instance>/mcp?project=<id>.
            --project <id> sets the default project yourself (with --scope user it applies everywhere).

  --url defaults to SEPARE_URL (also from .env.local and .env), then the only stored login.`

/** TES-446: the default project of a connection: --project, else (project scope) projectId of the repository's separe.config.*. */
async function defaultProject(flag: string | undefined, scope: string, cwd: string): Promise<{ id?: string; from?: 'flag' | 'config' }> {
  if (flag) return { id: flag, from: 'flag' }
  if (scope !== 'project') return {}
  try {
    const { loadSiteConfig } = await import('./remote.ts')
    const id = (await loadSiteConfig({}, cwd))?.config?.projectId
    return typeof id === 'string' && id ? { id, from: 'config' } : {}
  } catch { return {} } // a config that does not load: no default project (configure still works)
}

/** The instance a command is about: --url, SEPARE_URL, or the only stored login. */
function instanceOf(values: { url?: unknown }, env: Record<string, string | undefined>): string {
  const url = typeof values.url === 'string' && values.url ? values.url : env.SEPARE_URL
  if (url) return instanceKey(url)
  const all = listLogins(env)
  if (all.length === 1) return all[0].url
  const where = envSources()
  throw new CliError(all.length ? `Several logins are stored (${all.map((l) => l.url).join(', ')}); pass --url` : 'No server: pass --url <instance> (or set SEPARE_URL)', { code: 'bad_request', hint: `e.g. separe login --url https://cms.example.com${where && !all.length ? `. SEPARE_URL is read from ${where}` : ''}` })
}

function describeLogin(l: StoredLogin): string {
  const who = l.user ? `${l.user.name ? `${l.user.name} <${l.user.email}>` : l.user.email}` : 'unknown user'
  const where = l.organization ? `organization ${l.organization.name}` : l.projects?.length ? `${plural(l.projects.length, 'project')}: ${l.projects.slice(0, 5).map((p) => p.name).join(', ')}${l.projects.length > 5 ? ', …' : ''}` : ''
  return `${who} on ${l.issuer}${where ? `; ${where}` : ''}; scopes ${l.scope}`
}

/** `separe login | logout | whoami | mcp` (client and server CLI). */
export async function loginCli(cmd: 'login' | 'logout' | 'whoami' | 'mcp', argv: string[], deps: LoginDeps & { cwd?: string } = {}): Promise<number> {
  const env = deps.env ?? process.env
  const print = deps.print ?? ((l: string) => writeOut(reflow(l, outWidth()) + '\n')) // TES-811: wrapped to the terminal
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, 'no-browser': { type: 'boolean' }, skills: { type: 'boolean' }, mcp: { type: 'boolean' },
      all: { type: 'boolean' }, client: { type: 'string' }, scope: { type: 'string' }, name: { type: 'string' }, force: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
      project: { type: 'string' }, // TES-446: the connection's default project (?project=)
    } })
  } catch (e) { printError(e); return 1 }
  const { values, positionals } = parsed
  if (values.help) { print(formatHelp(USAGE)); return 0 }
  const json = !!values.json
  const fail = (e: unknown) => { printError(e, json ? { json: true, print } : {}); return 1 }
  try {
    if (cmd === 'login') {
      const url = instanceOf(values, env)
      const head = !json && !deps.print ? banner(VERSION, `Sign in to ${url}`, { compact: true }) : null // a terminal only
      if (head) print(`\n${head}\n`) // TES-811: a blank line before and after the mark
      const l = await login(url, { ...deps, env, print: json ? () => {} : print, browser: !values['no-browser'] })
      const follow: { skills?: unknown; mcp?: ConfigureResult[] } = {}
      let skills = !!values.skills, mcp = !!values.mcp
      if (!json && !skills && !mcp && process.stdin.isTTY && !deps.fetch) {
        const p = new Prompter()
        skills = await p.confirm('Install the Separe skills for coding agents into .claude/skills?', false)
        mcp = await p.confirm('Add this server to your coding agents (Claude Code, Cursor, VS Code, Codex …) over MCP?', false)
      }
      if (skills) {
        const { installSkills } = await import('./skills-lib.ts')
        follow.skills = installSkills(resolve(deps.cwd ?? process.cwd(), '.claude/skills'), { audience: 'client' }).map((r) => ({ name: r.name, status: r.status }))
      }
      if (mcp) follow.mcp = configureMcp({ mcpUrl: `${l.issuer}/mcp`, env, cwd: deps.cwd })
      if (json) print(JSON.stringify({ url: l.url, issuer: l.issuer, user: l.user ?? null, organization: l.organization ?? null, projects: l.projects ?? [], scope: l.scope, expiresAt: l.expiresAt, file: credentialsFile(env), ...follow }, null, 2))
      else {
        print(`\n${success(`Signed in as ${describeLogin(l)}`)}`)
        print(`  Stored in ${credentialsFile(env)} (only you can read it). separe schema deploy, typegen and the other commands use it for ${l.url}.`)
        if (follow.skills) for (const r of follow.skills as { name: string; status: string }[]) print(`  ✓ skill ${r.name}: ${r.status}`)
        if (follow.mcp) printConfigure(follow.mcp, print)
      }
      return 0
    }
    if (cmd === 'logout') {
      const targets = values.all ? listLogins(env) : (() => { const u = instanceOf(values, env); const l = storedLogin(u, env); return l ? [l] : [] })()
      const revoked: string[] = []
      for (const l of targets) {
        // RFC 7009: revoking the refresh token ends the whole grant on the server. Best effort: the local copy goes anyway.
        const f = deps.fetch ?? ((u: string, i?: RequestInit) => globalThis.fetch(u, i))
        try {
          const res = await f(`${l.issuer}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: l.refreshToken ?? l.accessToken, client_id: l.clientId }).toString() })
          if (res.ok) revoked.push(l.url)
        } catch { /* offline: removed locally, the grant expires on its own (refresh tokens after 30 days) */ }
        removeLogin(l.url, env)
      }
      if (json) print(JSON.stringify({ removed: targets.map((l) => l.url), revoked }, null, 2))
      else if (!targets.length) print('No stored login to remove.')
      else for (const l of targets) print(`✓ Signed out of ${l.url}${revoked.includes(l.url) ? ' (revoked on the server)' : ' (removed here; the server could not be reached, revoke it under Account › Connections)'}`)
      return 0
    }
    if (cmd === 'whoami') {
      const url = instanceOf(values, env)
      const l = storedLogin(url, env)
      if (!l) throw new CliError(`Not logged in to ${url}`, { code: 'not_logged_in', hint: `separe login --url ${url}` })
      const f = deps.fetch ?? ((u: string, i?: RequestInit) => globalThis.fetch(u, i))
      const token = await freshAccessToken(l, { fetch: f, env })
      const me = await callTool(f, l.issuer, token, 'whoami')
      if (json) { print(JSON.stringify({ url: l.url, ...me }, null, 2)); return 0 }
      const u = me?.user
      print(`${u ? `${u.name ? `${u.name} <${u.email}>` : u.email}` : me?.credential?.label ?? 'unknown'} on ${l.issuer} (Separe ${me?.server?.version ?? '?'})`)
      print(`  auth: ${me?.auth?.method ?? '?'}${me?.credential?.client ? ` · ${me.credential.client}` : ''}${me?.organization ? ` · organization ${me.organization.name}` : ''}`)
      for (const p of (me?.projects ?? []) as { id: string; name: string; role: string | null; permissions: string[] }[]) print(`  ${p.name} (${p.id}): ${p.role ?? 'no role'} · ${p.permissions.join(', ')}`)
      return 0
    }
    // mcp configure
    if (positionals[0] !== 'configure') { print(formatHelp(USAGE)); return 1 } // TES-467: a bare group (or an unknown subcommand) exits 1
    const scope = values.scope ?? 'user'
    if (scope !== 'user' && scope !== 'project') throw new CliError(`--scope must be user or project (got "${scope}")`, { code: 'bad_request' })
    const url = instanceOf(values, env)
    const issuer = storedLogin(url, env)?.issuer ?? url
    // TES-446: a repository's connection defaults to its project: --project, else projectId of separe.config.* (project scope).
    const project = await defaultProject(values.project, scope, deps.cwd ?? process.cwd())
    if (project.id && !/^[A-Za-z0-9_-]{1,64}$/.test(project.id)) throw new CliError(`"${project.id}" is not a project id`, { code: 'bad_request', hint: 'Project ids are letters, digits, - and _ (the Studio shows them under Settings › General)' })
    const mcpUrl = `${issuer}/mcp${project.id ? `?project=${encodeURIComponent(project.id)}` : ''}`
    const results = configureMcp({ mcpUrl, name: values.name, scope, clients: parseClients(values.client), dryRun: !!values['dry-run'], force: !!values.force, env, cwd: deps.cwd })
    if (json) print(JSON.stringify({ url: mcpUrl, scope, project: project.id ?? null, projectFrom: project.from ?? null, dryRun: !!values['dry-run'], results }, null, 2))
    else {
      if (project.id) print(`Default project: ${project.id}${project.from === 'config' ? ' (projectId in separe.config)' : ''}. Tools act there unless the agent names another project.\n`)
      printConfigure(results, print, !!values['dry-run'])
    }
    return results.some((r) => r.status === 'conflict') ? 1 : 0
  } catch (e) {
    const err = e as Error & { hint?: string; code?: string }
    return fail(err instanceof CliError ? err : new CliError(err.message, { code: err.code, hint: err.hint }))
  }
}

function printConfigure(results: ConfigureResult[], print: (l: string) => void, dryRun = false) {
  if (!results.length) { print('No coding agent found (Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode, Windsurf). Name one with --client.'); return }
  const mark = { added: '✓', updated: '✓', unchanged: '·', planned: '→', conflict: '✖', skipped: '!' } as const
  for (const r of results) print(`${mark[r.status]} ${r.label.padEnd(12)} ${r.status.padEnd(9)} ${r.target}${r.detail ? `\n    ${r.detail}` : ''}`)
  if (dryRun) print('\nDry run: nothing was written.')
  else if (results.some((r) => r.status === 'added' || r.status === 'updated')) print('\nEach agent asks you to sign in to Separe (OAuth) the first time it uses the server.')
}

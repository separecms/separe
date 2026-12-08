// SPDX-License-Identifier: MIT

// TES-344: the CLI's stored logins (`separe login`), one per Separe instance, in ~/.config/separe/credentials.json
// ($XDG_CONFIG_HOME/separe, %APPDATA%\separe on Windows, or $SEPARE_CONFIG_DIR). The folder is 0700 and the file 0600
// (written to a temporary file with that mode, then renamed), and a looser mode found on disk is tightened on read.
// A login is an OAuth grant for the instance's HTTP API (resource <url>/v1): a short-lived access token (refreshed
// here when it is about to expire, with rotation) and a refresh token. Secrets are never printed; `separe whoami`
// and `separe logout` show the identity only.
//
// Precedence for commands that talk to a server: --token, then the token variables of the environment (and .env /
// .env.local), then the stored login for that URL, then an error that names all three.
// This module stays free of server code (the separe package ships it).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

export interface StoredLogin {
  /** The instance as the user named it (normalized: origin + path, no trailing slash). */
  url: string
  /** The OAuth issuer the instance reported (its SEPARE_PUBLIC_URL). */
  issuer: string
  clientId: string
  accessToken: string
  refreshToken?: string
  /** ISO time the access token expires. */
  expiresAt: string
  scope: string
  /** Who approved the grant, from the whoami tool (no secrets). */
  user?: { id: string; email: string; name: string | null } | null
  organization?: { id: string; name: string } | null
  projects?: { id: string; name: string; role: string | null }[]
  createdAt: string
  refreshedAt?: string
}

interface CredentialsFile { version: 1; logins: Record<string, StoredLogin> }

/** The folder of the CLI's configuration. */
export function configDir(env: Record<string, string | undefined> = process.env): string {
  if (env.SEPARE_CONFIG_DIR) return env.SEPARE_CONFIG_DIR
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'separe')
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'separe')
}

export const credentialsFile = (env?: Record<string, string | undefined>) => join(configDir(env), 'credentials.json')

/** "https://cms.example.com/" → "https://cms.example.com" (the key of a login). Throws on anything but http(s). */
export function instanceKey(url: string): string {
  let u: URL
  try { u = new URL(url) } catch { throw Object.assign(new Error(`Not a URL: ${url}`), { hint: 'Pass the address of your Separe server, e.g. --url https://cms.example.com' }) }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw Object.assign(new Error(`Not an http(s) URL: ${url}`), { hint: 'Pass the address of your Separe server, e.g. --url https://cms.example.com' })
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

function readFile(env?: Record<string, string | undefined>): CredentialsFile {
  const file = credentialsFile(env)
  if (!existsSync(file)) return { version: 1, logins: {} }
  if (process.platform !== 'win32') {
    try { if (statSync(file).mode & 0o077) chmodSync(file, 0o600) } catch { /* not ours to fix */ }
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as CredentialsFile
    return parsed && typeof parsed.logins === 'object' && parsed.logins ? { version: 1, logins: parsed.logins } : { version: 1, logins: {} }
  } catch { return { version: 1, logins: {} } }
}

function writeFile(data: CredentialsFile, env?: Record<string, string | undefined>) {
  const file = credentialsFile(env)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') try { chmodSync(dirname(file), 0o700) } catch { /* shared parent: leave it */ }
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, file)
  if (process.platform !== 'win32') chmodSync(file, 0o600)
}

export function listLogins(env?: Record<string, string | undefined>): StoredLogin[] {
  return Object.values(readFile(env).logins)
}

/** The stored login for an instance, if any. */
export function storedLogin(url: string, env?: Record<string, string | undefined>): StoredLogin | undefined {
  let key: string
  try { key = instanceKey(url) } catch { return undefined }
  const logins = readFile(env).logins
  return logins[key] ?? Object.values(logins).find((l) => l.issuer === key)
}

export function saveLogin(login: StoredLogin, env?: Record<string, string | undefined>) {
  const data = readFile(env)
  data.logins[instanceKey(login.url)] = login
  writeFile(data, env)
}

/** Removes the login of an instance (or every login); returns what was removed. The file goes when it is empty. */
export function removeLogin(url: string | null, env?: Record<string, string | undefined>): StoredLogin[] {
  const data = readFile(env)
  const removed: StoredLogin[] = []
  for (const [k, l] of Object.entries(data.logins)) {
    if (url === null || k === instanceKey(url) || l.issuer === instanceKey(url)) { removed.push(l); delete data.logins[k] }
  }
  if (!removed.length) return removed
  if (Object.keys(data.logins).length) writeFile(data, env)
  else rmSync(credentialsFile(env), { force: true })
  return removed
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** Refresh margin: an access token that expires within this many seconds is refreshed first. */
const MARGIN_S = 60

/**
 * A usable access token of a stored login: as stored while it is valid, else refreshed (the refresh token rotates and
 * the new pair is saved). Throws with a `separe login` hint when the grant is gone (revoked, expired, user disabled).
 */
export async function freshAccessToken(login: StoredLogin, opts: { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: number } = {}): Promise<string> {
  const now = opts.now ?? Date.now()
  if (Date.parse(login.expiresAt) - MARGIN_S * 1000 > now) return login.accessToken
  if (!login.refreshToken) throw loginExpired(login.url)
  const f = opts.fetch ?? ((u, i) => globalThis.fetch(u, i))
  let res: Response
  try {
    res = await f(`${login.issuer}/oauth/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: login.refreshToken, client_id: login.clientId, resource: `${login.issuer}/v1` }).toString(),
    })
  } catch (e) {
    throw Object.assign(new Error(`Cannot reach ${login.issuer} to refresh the login: ${(e as Error).message}`), { code: 'unreachable', hint: 'Check that the server runs and the URL is right' })
  }
  const body = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string }
  if (!res.ok || !body.access_token) {
    if (body.error === 'invalid_grant') removeLogin(login.url, opts.env)
    throw loginExpired(login.url, body.error)
  }
  const next: StoredLogin = { ...login, accessToken: body.access_token, refreshToken: body.refresh_token ?? login.refreshToken, expiresAt: new Date(now + (body.expires_in ?? 3600) * 1000).toISOString(), scope: body.scope ?? login.scope, refreshedAt: new Date(now).toISOString() }
  saveLogin(next, opts.env)
  Object.assign(login, next)
  return next.accessToken
}

const loginExpired = (url: string, why?: string) => Object.assign(new Error(`The stored login for ${url} is no longer valid${why ? ` (${why})` : ''}`), { code: 'login_expired', hint: `Sign in again: npx separe login --url ${url}` })

/** The access token of the stored login for `url` (refreshed when needed), or undefined without a login. */
export async function loginToken(url: string, opts: { fetch?: FetchLike; env?: Record<string, string | undefined> } = {}): Promise<string | undefined> {
  const login = storedLogin(url, opts.env)
  return login ? freshAccessToken(login, opts) : undefined
}

// Shared harness for the WS-S security regression tests (test/security-*.test.ts): an in-process instance with an
// owner session, a project and helpers to call the HTTP API as different principals.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, type Config } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { BUILTIN_PLUGINS, OPTIONAL_FIRST_PARTY } from '../src/plugins/builtin.ts'
import { switchNames } from '../src/plugins/parts.ts'

export interface Res { status: number; json: any; text: string; headers: Headers }
export interface CallOpts { body?: unknown; token?: string; raw?: BodyInit; headers?: Record<string, string>; cookie?: string; csrf?: string; anonymous?: boolean }

/**
 * 0.121 (DEAD-6): a rich content model for the tests that measure the agent surface: a page tree type and a Notion-style
 * (document-mode) type, so the core list carries the page tools, plus a plain post type. TES-713: a taxonomy type and a
 * form type too, so the conditional tools (terms, submissions) are counted in every toolset.
 */
export const RICH_TYPES = [
  { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'handbook', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'wiki', type: 'document', tree: {}, editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }, { name: 'status', type: 'string', options: { list: ['draft', 'done'] } }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
]

export async function securityHarness(overrides: Partial<Config> = {}, opts: {
  /** WS-O3: plugins registered before the HTTP app is built */ plugins?: unknown[]
  /** 0.121 (DEAD-6): every bundled plugin loaded and on in the project, and RICH_TYPES deployed */ rich?: boolean
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'separe-sec-'))
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test', ...overrides }))
  app.setupToken = 'setup-sec'
  const bundled = opts.rich ? [...BUILTIN_PLUGINS, ...OPTIONAL_FIRST_PARTY].map((b) => ({ use: b.module, enabled: true })) : []
  if (opts.plugins?.length || bundled.length) await app.plugins.register([...bundled, ...(opts.plugins ?? [])] as never)
  const http = createHttpApp(app)
  const owner = { cookie: '', csrf: '' }

  async function call(method: string, path: string, opts: CallOpts = {}): Promise<Res> {
    const headers: Record<string, string> = { ...opts.headers }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`
    else if (!opts.anonymous) {
      const cookie = opts.cookie ?? owner.cookie
      const csrf = opts.csrf ?? owner.csrf
      if (cookie) { headers.cookie = cookie; if (csrf && !('x-csrf-token' in headers)) headers['x-csrf-token'] = csrf }
    }
    if (opts.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json'
    const url = path.startsWith('http') ? path : `http://cms.test${path}`
    const res = await http.request(url, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    return { status: res.status, json, text, headers: res.headers }
  }

  /** Log in (or set up) and return the session cookie + CSRF token. */
  async function login(email: string, password: string) {
    const res = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
    const json = await res.json() as any
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? ''
    return { cookie, csrf: json.csrfToken as string, json, status: res.status }
  }

  const setup = await http.request('http://cms.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: 'setup-sec', email: 'owner@sec.test', password: 'owner-password-1', projectName: 'Security' }) })
  const sj = await setup.json() as any
  owner.cookie = setup.headers.get('set-cookie')!.split(';')[0]
  owner.csrf = sj.csrfToken
  const pid: string = sj.project.id
  // The setup route stored a real hash; the confirmations of the tests ask for the same password again and again.
  app.admin.updateUser(sj.user.id, { passwordHash: quickPasswordHash('owner-password-1') })

  /** Create a user with a password and a role in `projectId` (built-in role name or custom role id). */
  async function member(email: string, role: string, projectId = pid) {
    const u = app.admin.createUser({ email, name: email, passwordHash: quickPasswordHash('member-password-1'), status: 'active' })
    const r = await call('POST', `/v1/projects/${projectId}/members`, { body: { email, role, currentPassword: 'owner-password-1' } }) // TES-596: owner and admin ask for the step-up
    if (r.status >= 300) throw new Error(`member ${email}: ${r.status} ${r.text}`)
    return { user: u, ...(await login(email, 'member-password-1')) }
  }

  async function token(permissions: string[], extra: Record<string, unknown> = {}, projectId = pid): Promise<string> {
    const r = await call('POST', `/v1/projects/${projectId}/tokens`, { body: { label: 'sec', permissions, currentPassword: 'owner-password-1', ...extra } }) // TES-596: an admin token asks for the step-up
    if (r.status !== 201) throw new Error(`token: ${r.status} ${r.text}`)
    return r.json.secret
  }

  if (opts.rich) {
    const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: RICH_TYPES } } })
    if (deployed.status >= 300) throw new Error(`rich schema: ${deployed.status} ${deployed.text}`)
    const on = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: Object.fromEntries(bundled.length ? [...app.plugins.plugins.values()].flatMap(switchNames).map((n) => [n, true]) : []) } })
    if (on.status >= 300) throw new Error(`plugins: ${on.status} ${on.text}`)
  }

  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  return { app, http, call, login, member, token, pid, owner, dir, cleanup }
}

/**
 * TES-517 (B8): the saved views URL of a database view from the dataset-relative form the view tests write:
 * `/v1/projects/<pid>/datasets/<ds>/views[/<id>][?query]` → `/v1/views/documents[/<id>]?scope=project:<pid>&dataset=<ds>[&query]`.
 * The rows and the export of a view keep the dataset path, and any other path is returned as it is.
 */
export function documentViewsUrl(path: string): string {
  const m = /^\/v1\/projects\/([^/]+)\/datasets\/([^/]+)\/views(\/[^/?]+)?(?:\?(.*))?$/.exec(path)
  return m ? `/v1/views/documents${m[3] ?? ''}?scope=project:${m[1]}&dataset=${m[2]}${m[4] ? `&${m[4]}` : ''}` : path
}

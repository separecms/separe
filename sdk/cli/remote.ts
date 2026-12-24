// SPDX-License-Identifier: MIT

// TES-313: the one HTTP client of the CLI. Every command that talks to a running server resolves its target in one
// order (siteRemote(): the flags, then the site config's `api` block and `projectId`, then SEPARE_URL,
// SEPARE_PROJECT_ID and SEPARE_TOKEN, then the stored `separe login`; serverRemote() for the server commands that go
// remote only with --url) and calls it with remoteJson()/remoteFetch(), which throw one CliError carrying the server's
// status, code, hint and details. apiTarget() adds the local alternative: the same API routes run in-process on this
// machine's data directory as the instance admin, so a command works the same with and without --url. The migration
// runner's remote adapter (src/cli/dataops.ts) and the `separe` backup target (src/dataops/targets/separe.ts) use the
// same client. Reference: docs/reference/cli.md#remote-and-local-targets.
import { resolve } from 'node:path'
import type { App } from '../../src/server/context.ts'
import type { LoadedConfig } from './config.ts'
import { CliError } from './tty.ts'
import { str } from './args.ts'
import { localServer, hasLocalServer } from './local-backend.ts'
import { storedLogin, freshAccessToken, type StoredLogin } from './credentials.ts' // TES-344
import { VERSION } from './version.ts'
import { envSources } from './env-file.ts'

/** TES-361: every CLI request names itself in `X-Separe-Client`, so Analytics shows it under the `cli` source. */
export const CLI_CLIENT = `separe-cli/${VERSION}`

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** The environment variables of a remote target (docs/reference/cli.md#remote-and-local-targets). */
export const REMOTE_ENV = { url: 'SEPARE_URL', project: 'SEPARE_PROJECT_ID', token: 'SEPARE_TOKEN', readToken: 'SEPARE_READ_TOKEN' } as const

/** Where a command looks for each value when its flag is absent, in order (siteRemote() and serverRemote() set it). */
export interface EnvOrder { url?: readonly string[]; project?: readonly string[]; token?: readonly string[] }

/** The `api` block and `projectId` of a site's separe.config.* (they win over the environment). */
export interface ApiConfig { url?: string; projectId?: string; tokenEnv?: string }

export interface Remote {
  /** Origin without a trailing slash. */
  url: string
  project?: string
  token?: string
  /** How to pass a token, for messages: "--token or SEPARE_TOKEN". */
  tokenFrom: string
  fetch: FetchLike
  /** TES-344: the stored `separe login` the token comes from (refreshed before each request when it is about to expire). */
  login?: StoredLogin
}

/**
 * The remote target of a command, or null when no URL is given (the command then runs locally). Values come from the
 * flags (`--url`, `--project`, `--token`), then `config`, then the environment variables of `envOrder`. A config's
 * `tokenEnv` replaces the token variables.
 */
export function resolveRemote(o: { values: Record<string, unknown>; config?: ApiConfig; envOrder?: EnvOrder; env?: Record<string, string | undefined>; fetch?: FetchLike }): Remote | null {
  const env = o.env ?? process.env
  const order = o.envOrder ?? {}
  const fromEnv = (names: readonly string[] | undefined) => names?.map((n) => env[n]).find((x): x is string => !!x)
  const url = str(o.values.url) ?? o.config?.url ?? fromEnv(order.url)
  if (!url) return null
  const tokenVars = o.config?.tokenEnv ? [o.config.tokenEnv] : order.token ?? []
  let token = str(o.values.token) ?? fromEnv(tokenVars)
  // TES-344: then the stored login of this instance. An explicit env object (tests) only counts when it names a config location.
  const login = token || (o.env && !o.env.HOME && !o.env.SEPARE_CONFIG_DIR && !o.env.XDG_CONFIG_HOME && !o.env.APPDATA) ? undefined : storedLogin(url, o.env)
  if (login) token = login.accessToken
  return {
    url: url.replace(/\/+$/, ''),
    project: str(o.values.project) ?? o.config?.projectId ?? fromEnv(order.project),
    token,
    tokenFrom: `${['--token', ...tokenVars].join(' or ')}, or run separe login`,
    fetch: o.fetch ?? ((u, i) => globalThis.fetch(u, i)),
    ...(login ? { login } : {}),
  }
}

/**
 * TES-313: the remote target of a command, in the one order of the CLI: the flags (`--url`, `--project`, `--token`),
 * then the site's separe.config.* (`api.url`, `projectId`, `api.tokenEnv`), then the environment (SEPARE_URL,
 * SEPARE_PROJECT_ID, SEPARE_TOKEN; with `read`, SEPARE_READ_TOKEN before SEPARE_TOKEN; with `read: 'fallback'` (commands
 * that read and write, like schema: a website often has only its read token) SEPARE_TOKEN, then SEPARE_READ_TOKEN;
 * `api.tokenEnv` replaces both),
 * then the stored `separe login` of that server (the token only). Null when no URL is found: the command runs locally.
 * `local` (an in-process app) ignores the URL of the config and of the environment; `--url` still counts.
 */
export function siteRemote(values: Record<string, unknown>, cfg: LoadedConfig | undefined, opts: { read?: boolean | 'fallback'; local?: boolean; env?: Record<string, string | undefined>; fetch?: FetchLike } = {}): Remote | null {
  const c = cfg?.config
  return resolveRemote({
    values, env: opts.env, fetch: opts.fetch,
    config: { url: opts.local ? undefined : c?.api?.url, projectId: c?.projectId, tokenEnv: c?.api?.tokenEnv },
    envOrder: { url: opts.local ? [] : [REMOTE_ENV.url], project: [REMOTE_ENV.project], token: opts.read === 'fallback' ? [REMOTE_ENV.token, REMOTE_ENV.readToken] : opts.read ? [REMOTE_ENV.readToken, REMOTE_ENV.token] : [REMOTE_ENV.token] },
  })
}

/**
 * TES-313: the remote target of a server command that works on this machine's data directory unless `--url` is given
 * (dataset, backup, migration, history, media): the URL and the project come from the flags only, so a server's own
 * environment never sends a maintenance command elsewhere; the token from `--token`, SEPARE_TOKEN or the stored login.
 */
export function serverRemote(values: Record<string, unknown>, opts: { env?: Record<string, string | undefined>; fetch?: FetchLike } = {}): Remote | null {
  return resolveRemote({ values, env: opts.env, fetch: opts.fetch, envOrder: { token: [REMOTE_ENV.token] } })
}

/** The remote's project; a CliError when it has none. */
export function remoteProject(r: Remote, hint = 'Pass --project <id>'): string {
  if (!r.project) throw new CliError('No project: remote mode needs --project', { code: 'bad_request', hint })
  return r.project
}

/** The remote's token; a CliError when it has none. */
export function remoteToken(r: Remote, hint?: string): string {
  const where = envSources()
  if (!r.token) throw new CliError(`No token: pass ${r.tokenFrom}`, { code: 'unauthorized', hint: hint ?? (where ? `Variables are read from ${where}` : undefined) })
  return r.token
}

/** `/v1/projects/<project><path>` */
export const projectPath = (r: Remote, path: string) => `/v1/projects/${encodeURIComponent(remoteProject(r))}${path}`

export interface RemoteRequest {
  /** JSON body. */
  body?: unknown
  /** Raw body (a stream or bytes) with its content type. */
  raw?: { body: BodyInit; type: string }
  query?: Record<string, string | number | boolean | undefined | null>
  headers?: Record<string, string>
  /** Hint for a generic 401 (it wins over the server's) or for a 401 or 403 without a hint of its own. */
  authHint?: string
  /** Statuses besides 2xx that resolve instead of throwing (a 404 that means "absent"). */
  ok?: number[]
}

/**
 * One request; resolves with the response when it is 2xx (or listed in `req.ok`), otherwise throws a CliError with the
 * server's error envelope. A network failure throws a CliError with code `unreachable` and the original error as cause.
 */
export async function remoteFetch(r: Remote, method: string, path: string, req: RemoteRequest = {}): Promise<Response> {
  if (r.login) {
    try { r.token = await freshAccessToken(r.login, { fetch: r.fetch }) } catch (e) { const err = e as Error & { code?: string; hint?: string }; throw new CliError(err.message, { code: err.code ?? 'login_expired', hint: err.hint }) }
  }
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
  const headers: Record<string, string> = { accept: 'application/json', 'x-separe-client': CLI_CLIENT, ...(r.token ? { authorization: `Bearer ${r.token}` } : {}), ...req.headers }
  let body: BodyInit | undefined
  if (req.raw) { body = req.raw.body; headers['content-type'] = req.raw.type } else if (req.body !== undefined) { body = JSON.stringify(req.body); headers['content-type'] = 'application/json' }
  let res: Response
  try {
    res = await r.fetch(`${r.url}${path}${qs.size ? `?${qs}` : ''}`, { method, headers, body, ...(req.raw ? { duplex: 'half' } as object : {}) })
  } catch (e) {
    throw new CliError(`Cannot reach ${r.url}: ${(e as Error).message}`, { code: 'unreachable', hint: 'Check --url (or SEPARE_URL) and that the server runs', cause: e })
  }
  // TES-856: a change the agent boundaries hold (modules, plugins, CORS, webhooks, settings imports) answers 202: it
  // waits for a person in the Studio and has not run, so the command stops instead of reporting it as done.
  if (res.status === 202 && !req.ok?.includes(202)) {
    const held = await res.clone().json().catch(() => null) as { status?: string; approval?: { id?: string; url?: string }; message?: string } | null
    if (held?.status === 'approval_required') {
      throw new CliError(held.message ?? 'Not run yet: the change waits for a person\'s approval in the Studio', { status: 202, code: 'approval_required',
        details: held.approval, hint: `A person approves it in the Studio (the project's Inbox${held.approval?.url ? `: ${held.approval.url}` : ''}); it runs then. Or a person makes the change in the Studio.` })
    }
  }
  if (res.ok || req.ok?.includes(res.status)) return res
  const text = await res.text()
  let e: { code?: string; message?: string; hint?: string; details?: unknown } = {}
  try { e = (JSON.parse(text) as { error?: typeof e }).error ?? {} } catch { e = { message: text.slice(0, 300) } }
  const code = typeof e.code === 'string' ? e.code : 'remote_error'
  // TES-531: a generic 401 (code unauthorized, or a hint-less one) is about how this CLI sends its credentials, so the
  // CLI's own hint (--token, separe login) wins over the server's HTTP-shaped one ("Send Authorization: Bearer …"). A
  // specific 401 keeps the server's hint (a revoked or expired instance token, a login that lost its scope). The
  // server's code is kept. A 403 keeps the server's hint (it names the missing permission).
  const generic401 = res.status === 401 && (code === 'unauthorized' || !e.hint)
  // TES-746: where the CLI looked for the token variables, so a token in the wrong file is found.
  const where = envSources()
  const hint = generic401 ? req.authHint ?? `Pass ${r.tokenFrom}${!r.token && where ? ` (variables are read from ${where})` : ''}` : e.hint ?? (res.status === 401 || res.status === 403 ? req.authHint : undefined)
  // TES-811: the message is the server's sentence; the status and the code are fields (printError shows them under it).
  throw new CliError(e.message || res.statusText || `HTTP ${res.status}`, { status: res.status, code, hint, details: e.details })
}

/** One request whose answer is JSON (an empty body is `{}`). */
export async function remoteJson<T = any>(r: Remote, method: string, path: string, req: RemoteRequest = {}): Promise<T> {
  const text = await (await remoteFetch(r, method, path, req)).text()
  try { return (text ? JSON.parse(text) : {}) as T } catch { throw new CliError(`${method} ${path}: the answer is not JSON`, { code: 'remote_error', details: { body: text.slice(0, 200) } }) }
}

// ------------------------------------------------------------------------------------------------ remote or local

/** A project API: over HTTP, or in-process as the instance admin. Paths are relative to `/v1/projects/:projectId`. */
export interface CliApi {
  project: string
  label: string
  call<T = any>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T>
  /** A request to an absolute API path (`/p/:projectId/v1/data/…`). */
  request<T = any>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T>
  /** TES-705: a request whose body is raw bytes (a file upload) to an absolute API path. */
  upload<T = any>(method: string, path: string, raw: RawBody, query?: Record<string, string | number | undefined>): Promise<T>
  close(): void
}

/** TES-977: a dataset and where it is, for a result line: `production on https://cms.example.com (project x)`. */
export const datasetIn = (dataset: string, api: Pick<CliApi, 'label'>): string => `${dataset} ${api.label.startsWith('local ') ? 'in the' : 'on'} ${api.label}`

/** A raw request body and its content type. */
export interface RawBody { body: Uint8Array; type: string }

export interface ApiTargetDeps {
  /** Local mode: use this App instead of opening the data directory (tests, embedders); createHttpApp() must have run. */
  app?: App
  /** Remote mode: fetch implementation (tests). */
  fetch?: FetchLike
}

/** The site's separe.config.* (`--config`, else found from `cwd`), for its `api` block, `projectId` and more. */
export async function loadSiteConfig(values: Record<string, unknown>, cwd: string): Promise<LoadedConfig | undefined> {
  const { findConfig, loadConfigFile } = await import('./config.ts')
  const file = str(values.config) ? resolve(cwd, str(values.config)!) : findConfig(cwd)
  if (!file) return undefined
  try { return await loadConfigFile(file) } catch (e) { throw new CliError((e as Error).message, { hint: (e as { hint?: string }).hint }) }
}

/**
 * The API a command drives: remote when siteRemote() finds a URL (`api.url` and SEPARE_URL count only without a
 * local app), else local on this machine's data directory, as the instance admin.
 */
export async function apiTarget(values: Record<string, unknown>, cfg: LoadedConfig | undefined, deps: ApiTargetDeps = {}, opts: {
  tokenHint?: string
  /** For the client CLI's message: "separe cors add". */
  command?: string
  /** A reading command: SEPARE_READ_TOKEN counts before SEPARE_TOKEN, and no token at all is fine (a public dataset answers; a private one says what it needs). */
  read?: boolean
} = {}): Promise<CliApi> {
  const remote = siteRemote(values, cfg, { local: !!deps.app, fetch: deps.fetch, read: opts.read })
  if (remote) {
    const project = remoteProject(remote, 'Pass --project or set projectId in separe.config.*')
    if (!opts.read) remoteToken(remote, opts.tokenHint)
    const send = (method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>) => remoteJson(remote, method, path, { body, query, authHint: opts.tokenHint })
    return {
      project, label: `${remote.url} (project ${project})`, close() {},
      call: (method, path, body, query) => send(method, `/v1/projects/${encodeURIComponent(project)}${path}`, body, query),
      request: send,
      upload: (method, path, raw, query) => remoteJson(remote, method, path, { raw: { body: raw.body as BodyInit, type: raw.type }, query, authHint: opts.tokenHint }),
    }
  }
  // TES-818: the separe package has no local data: say which server is missing, not that the server package is.
  if (!deps.app && !hasLocalServer()) {
    const where = envSources()
    throw new CliError(`No server: ${opts.command ?? 'this command'} needs the URL of your Separe server`, { code: 'bad_request',
      hint: `Pass --url <server> --project <id>, set api.url and projectId in separe.config.ts, or sign in once: separe login --url <server>${where ? ` (SEPARE_URL is read from ${where})` : ''}` })
  }
  const local = await localApi(values, cfg, deps, opts.command ? `${opts.command} without --url` : 'This command without --url')
  let project: string
  try { project = local.project() } catch (e) { local.close(); throw e }
  return {
    project, label: `local project ${project}`, close: local.close, request: local.request, upload: local.upload,
    call: (method, path, body, query) => local.request(method, `/v1/projects/${encodeURIComponent(project)}${path}`, body, query),
  }
}

/** The API of this machine's data directory, run in-process as the instance admin. */
export interface LocalApi {
  /** The project a path without one means: --project, the config's, SEPARE_PROJECT_ID, or the only project. Throws when it cannot tell. */
  project(): string
  request<T = any>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T>
  upload<T = any>(method: string, path: string, raw: RawBody, query?: Record<string, string | number | undefined>): Promise<T>
  close(): void
}

/** Local mode: the same routes and checks as over HTTP, without a server process. `what` names the command for the client CLI's message. */
export async function localApi(values: Record<string, unknown>, cfg: LoadedConfig | undefined, deps: ApiTargetDeps, what: string): Promise<LocalApi> {
  const { createHttpApp, callApi, App, loadConfig, localProjectId } = localServer(what)
  let app = deps.app
  let own = false
  if (!app) {
    app = new App(loadConfig())
    own = true
    // TES-703: the same plugins as the running server (config file, built-ins, installed), so /plugins/<name>/… answers.
    await app.plugins.loadFromEnv()
    createHttpApp(app)
  }
  const a = app
  const fail = (e: unknown): never => {
    const err = e as { message: string; code?: string; hint?: string; details?: unknown; status?: number }
    throw new CliError(err.message, { status: err.status, code: err.code, hint: err.hint, details: err.details }) // TES-811: no "400 code:" prefix
  }
  const close = () => { if (own) try { a.admin.db.close() } catch { /* already closed */ } }
  const user = a.admin.listUsers().find((u) => u.isInstanceAdmin)
  if (!user) { close(); throw new CliError('No instance admin in this data directory', { hint: 'Create one with separe users create --admin, or use --url with a token' }) }
  const principal = { kind: 'user' as const, user }
  return {
    close,
    project() {
      try { return localProjectId(a, str(values.project) ?? cfg?.config?.projectId ?? process.env[REMOTE_ENV.project], 'SEPARE_DATA_DIR selects the data directory; --url targets a remote server') } catch (e) { return fail(e) }
    },
    async request(method, path, body, query) {
      try { return await callApi(a, principal, { method: method as never, path, body, query }) } catch (e) { return fail(e) }
    },
    async upload(method, path, raw, query) {
      try { return await callApi(a, principal, { method: method as never, path, raw: raw.body, contentType: raw.type, query }) } catch (e) { return fail(e) }
    },
  }
}

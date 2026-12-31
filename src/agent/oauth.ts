// OAuth 2.1 authorization server for remote MCP clients (claude.ai connectors, Claude Desktop, Claude Code, …),
// following the MCP authorization spec: RFC 9728 protected resource metadata, RFC 8414 server metadata,
// RFC 7591 dynamic client registration (plus client ID metadata documents), authorization code + PKCE S256,
// RFC 8707 resource indicators, refresh token rotation with reuse detection and RFC 7009 revocation.
//
// A consented grant is backed by a scoped API token (api_tokens row), so every existing permission, dataset,
// rate-limit and type allow-list check applies unchanged. Access tokens are only accepted on /mcp (audience).
import { createHash } from 'node:crypto'
import { env } from '../config.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { safeEqual } from '../auth/crypto.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { AgentPolicy, ApiToken, Permission, User, WriteScope } from '../store/types.ts'
import type { Principal } from '../auth/permissions.ts'
import { normalizePolicy, isEmptyPolicy, addsApprovals, storedPolicy, POLICY_PRESETS } from '../mcp/policy.ts'
import { bindWriteScope, joinWriteScopes, writeScopeFromJson, writeScopeJson } from '../auth/write-scope.ts' // TES-583
import { AGENT_DEFAULT_PERMISSIONS, cappedPermissions, expand, intersectScope, tokenRolePermissions, typesFromJson, TOKEN_TYPES } from '../auth/permissions.ts'
import { newId, randomSecret, sha256, nowIso } from '../lib/ids.ts'
import { fetchUrl } from '../media/media.ts'
import { CredentialStore, type CredentialScope, type PartInput } from './credentials.ts'
import { projectsForUser, organizationsOf } from '../organizations/access.ts' // 0.18 (WS-O1)
import { reachOf, withReach } from '../auth/permissions.ts' // TES-582
import { assertMayMint, credentialBeyond, everythingFor } from '../auth/sso/reach.ts' // TES-582
import type { SepareError } from '../lib/errors.ts'
import { personalAgentAccessAllowed } from './reach.ts' // TES-446
import { liveServer, mayConnect, mcpServers, permissionsOf, serverUrl } from '../mcp-servers/access.ts' // TES-1012
import { describeServer, type McpServer } from '../mcp-servers/model.ts' // TES-1012
import { readCache } from '../store/read-cache.ts' // WS-X
import { stmt, runDeferred } from '../store/sqlite/db.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/** WS-O: personal token store on the same database (the AgentService owns another instance; both are stateless). */
const credentialStores = new WeakMap<App, CredentialStore>()
const agentsCredentials = (app: App) => { let s = credentialStores.get(app); if (!s) credentialStores.set(app, (s = new CredentialStore(app.admin.db))); return s }

type Row = Record<string, any>
/** A quoted-string parameter of WWW-Authenticate: printable ASCII without quotes or backslashes (RFC 6750 §3); a header holds nothing else. */
const quoteFree = (s: string) => s.replace(/…/g, '...').replace(/["\\]|[^\x20-\x7e]/g, '')

/**
 * Scopes are Separe permission names. WS-O: `admin` (project management over MCP) is grantable too, but only when the
 * user ticks it on the consent screen (it is never a default), and admin grants require approval for member, token and
 * instance tools unless the user opts out (see approve()).
 */
export const OAUTH_SCOPES: Permission[] = ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin']
/** WS-O: the policy an admin-scoped OAuth grant gets when the person ticks "Ask me before admin changes" on the consent screen
 * (opt-in, like Sanity and Notion: by default an agent does what the person's role allows). TES-856: the "Ask before admin
 * changes" preset itself (project, organization and server changes; reads run). */
const OAUTH_ADMIN_POLICY: AgentPolicy = { requireApproval: [...POLICY_PRESETS.admin.policy.requireApproval] }
const ACCESS_TTL_S = 3600
const REFRESH_TTL_S = 30 * 86400
const CODE_TTL_S = 60
const REQUEST_TTL_S = 600
/** TES-899: how long a 403 insufficient_scope of a connection says which scope it needs when the person reconnects. */
const STEP_UP_HINT_MS = 30 * 60_000
const PRIVATE_SCHEMES = new Set(['cursor', 'vscode', 'vscode-insiders', 'windsurf', 'claude', 'zed'])
const FORBIDDEN_SCHEMES = new Set(['javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'ftp', 'ws', 'wss'])

/** Requests per minute of an OAuth connection that has no limit of its own. */
export const OAUTH_RATE_LIMIT = 120

export class OAuthError extends Error {
  status: number
  error: string
  constructor(status: number, error: string, description: string) {
    super(description)
    this.status = status
    this.error = error
  }
  toJSON() { return { error: this.error, error_description: this.message } }
}

interface OAuthClient {
  id: string
  name: string
  redirectUris: string[]
  grantTypes: string[]
  authMethod: 'none' | 'client_secret_basic' | 'client_secret_post'
  scope: string | null
  clientUri: string | null
  logoUri: string | null
  softwareId: string | null
  softwareVersion: string | null
  source: 'dcr' | 'metadata'
  createdAt: string
  hasSecret: boolean
}

const toClient = (r: Row): OAuthClient => ({
  id: r.id, name: r.name, redirectUris: JSON.parse(r.redirect_uris), grantTypes: JSON.parse(r.grant_types), authMethod: r.auth_method,
  scope: r.scope, clientUri: r.client_uri, logoUri: r.logo_uri, softwareId: r.software_id, softwareVersion: r.software_version,
  source: r.source, createdAt: r.created_at, hasSecret: !!r.secret_hash,
})

const b64url = (buf: Buffer) => buf.toString('base64url')
const later = (s: number) => new Date(Date.now() + s * 1000).toISOString()
const parseUrl = (s: string) => { try { return new URL(s) } catch { return null } }

/** RFC 7591 / OAuth 2.1 redirect URI rules: https, http only on loopback, or a private-use scheme for native apps. */
export function checkRedirectUri(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri || uri.length > 2000) return 'redirect_uri must be a non-empty string (max 2000 characters)'
  const u = parseUrl(uri)
  if (!u) return `redirect_uri ${uri} is not an absolute URI`
  if (u.hash || uri.includes('#')) return 'redirect_uri must not contain a fragment'
  const scheme = u.protocol.slice(0, -1)
  if (scheme === 'https') return u.hostname ? null : 'https redirect_uri needs a host'
  if (scheme === 'http') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) ? null : 'http redirect URIs are only allowed for loopback hosts (localhost, 127.0.0.1, [::1]); use https'
  if (FORBIDDEN_SCHEMES.has(scheme)) return `redirect_uri scheme "${scheme}" is not allowed`
  if (/^[a-z][a-z0-9+.-]*$/.test(scheme) && (scheme.includes('.') || PRIVATE_SCHEMES.has(scheme))) return null
  return `redirect_uri scheme "${scheme}" is not allowed (use https, loopback http, or a reverse-domain private-use scheme)`
}

/**
 * Exact string match; RFC 8252 §7.3 allows any port for a loopback redirect (127.0.0.1, [::1]). `localhost` gets the
 * same rule: native clients such as Claude Code register `http://localhost/callback` and listen on a port they pick
 * at each sign-in. PKCE is required on every authorization, so a code that reaches another local port is useless.
 */
export function redirectMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true
  const u = parseUrl(uri)
  if (!u || u.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)) return false
  return registered.some((r) => {
    const x = parseUrl(r)
    return !!x && x.protocol === 'http:' && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search
  })
}

function parseScope(scope: unknown): Permission[] | null {
  if (scope === undefined || scope === null || scope === '') return []
  if (typeof scope !== 'string') return null
  const list = [...new Set(scope.split(/\s+/).filter(Boolean))]
  if (list.some((s) => !OAUTH_SCOPES.includes(s as Permission))) return null
  return list as Permission[]
}

interface AuthorizeOutcome {
  /** Send the browser here (consent screen or the client's redirect_uri with an error) */
  redirect?: string
  /** Show an error page; never redirect to an unverified redirect_uri */
  error?: { status: number; title: string; message: string }
}

/** TES-446: what the person chose on the consent screen (POST /v1/oauth/requests/:id/approve). */
export interface ApproveChoice {
  projectId?: string
  projects?: string[] | '*' | null
  /** "*" = every organization (and project) of the user, now and later; or one part per organization. */
  organizations?: '*' | { id: string; projects?: string[] | null; permissions?: string[] | null }[] | null
  permissions: string[]
  datasets?: string[] | null
  projectDatasets?: Record<string, string[]> | null
  requireApproval?: boolean
}

/** What an approved request issues. */
interface GrantInput { projectId: string | null; perms: Permission[]; datasets: string[] | null; projectDatasets?: Record<string, string[]> | null; policy: AgentPolicy | null; scope?: CredentialScope; organizations?: PartInput[] }
/** TES-596 (third review): an approval resolved and checked, not yet issued; `reach` is exactly what `grant` gives. */
export interface ApprovalPlan { requestId: string; userId: string; reach: { scope: CredentialScope; organizations: PartInput[]; permissions: Permission[] }; grant: GrantInput
  /** TES-899: the earlier connections of the same app and person that the new grant replaces once its token is issued. */
  replaces?: string[] }

/**
 * TES-899: the connection a person already gave the same app (the same client id, the same resource), as the consent
 * screen preselects it: what it may do, where it reaches, its datasets and whether admin changes wait for approval.
 */
export interface ExistingConnection {
  id: string
  createdAt: string
  lastUsedAt: string | null
  permissions: Permission[]
  /** all: every organization of the person (now and later); else the organizations, each with its projects or null (all). */
  reach: { all: boolean; organizations: { id: string; projects: string[] | null }[] }
  /** Dataset names in every project (null: every dataset the role can use), and per project. */
  datasets: string[] | null
  projectDatasets: Record<string, string[]> | null
  requireApproval: boolean
  /** TES-583: the limit on what the app changes; it stays when the app connects again. */
  writeScope: WriteScope | null
  /** How many connections of this app Allow replaces (more than one only for connections made before TES-899). */
  replaces: number
}

export class OAuthServer {
  app: App
  db: DatabaseSync
  /** Fetches client ID metadata documents (injectable for tests). */
  fetchMetadata: (url: string) => Promise<unknown> = async (url) => {
    const { bytes } = await fetchUrl(url, 64 * 1024, allowPrivateNetwork())
    return JSON.parse(new TextDecoder().decode(bytes))
  }
  #lastPurge = 0
  /** TES-899: the scopes a connection was lately refused for (403 insufficient_scope), by grant id; a hint for the consent screen only. */
  #wanted = new Map<string, { scopes: Set<Permission>; at: number }>()

  constructor(app: App) {
    this.app = app
    this.db = app.admin.db
  }

  get issuer() { return this.app.config.publicUrl }
  get resource() { return this.app.mcpUrl }
  get resourceMetadataUrl() { return `${this.issuer}/.well-known/oauth-protected-resource/mcp` }
  /**
   * TES-344: the HTTP API as an RFC 8707 resource (`separe login`). Tokens issued for it work on the project routes of
   * the API (as the grant, like a project token) as well as on /mcp; tokens for /mcp stay MCP-only. Such grants never
   * carry the admin scope, and a grant with an agent policy is refused on the API (approvals only exist on MCP).
   */
  get apiResource() { return `${this.app.config.publicUrl}/v1` }

  /**
   * TES-1012: a custom MCP server is a resource of its own (RFC 8707): a token issued for it works at its address only.
   * Found by the address, so a server's connections survive a new public URL.
   */
  serverOf(resource: unknown): McpServer | undefined {
    const m = typeof resource === 'string' ? /\/mcp\/([a-z0-9][a-z0-9-]{0,63})$/.exec(resource) : null
    return m ? mcpServers(this.app).byAddress(m[1]) : undefined
  }
  /** The scopes a person can grant for a server: what it does, as OAuth scopes. */
  serverScopes(s: McpServer): Permission[] { const p = permissionsOf(s.definition); return OAUTH_SCOPES.filter((x) => p.includes(x)) }
  serverChallenge(s: McpServer, error?: { code: string; description: string }) {
    return `Bearer resource_metadata="${this.issuer}/.well-known/oauth-protected-resource/mcp/${s.address}", scope="${this.serverScopes(s).join(' ')}"${error ? `, error="${error.code}", error_description="${quoteFree(error.description)}"` : ''}`
  }
  serverResourceMetadata(s: McpServer) {
    return { ...this.protectedResourceMetadata(), resource: serverUrl(this.app, s), resource_name: s.title, scopes_supported: this.serverScopes(s) }
  }

  /**
   * WWW-Authenticate challenge for 401s from /mcp (MCP authorization spec, RFC 9728 §5.1). TES-873: the scope names every
   * scope a person can grant. MCP clients authorize with exactly this scope, and the consent screen offers only what was
   * asked for, so a narrower challenge left schema changes and project management impossible to grant. The consent
   * screen still preselects read and drafts only (requestInfo().defaults); schema:write, publishing and admin are ticks.
   */
  challenge(error?: { code: string; description: string }) {
    let h = `Bearer resource_metadata="${this.resourceMetadataUrl}", scope="${OAUTH_SCOPES.join(' ')}"`
    if (error) h += `, error="${error.code}", error_description="${quoteFree(error.description)}"`
    return h
  }

  /**
   * TES-873: the RFC 6750 §3.1 challenge of a 403 from /mcp when an OAuth connection lacks a scope its person could grant
   * (MCP authorization spec, "Scope Challenge Handling"): the client re-authorizes with `scope` (step-up).
   */
  insufficientScopeChallenge(scope: readonly string[], description: string) {
    return `Bearer error="insufficient_scope", scope="${scope.join(' ')}", resource_metadata="${this.resourceMetadataUrl}", error_description="${quoteFree(description)}"`
  }

  /**
   * TES-899: remember that a connection was refused for want of `needed` (the 403 insufficient_scope), so a consent for the
   * same app and person preselects it even when the client asks for every scope again (a reconnect from /mcp). Only a
   * preselection: nothing is granted until the person ticks it and presses Allow.
   */
  noteStepUp(ref: { kind: 'token' | 'personal'; id: string }, needed: Permission) {
    const col = ref.kind === 'token' ? 'api_token_id' : 'personal_token_id'
    const g = this.db.prepare(`SELECT id FROM oauth_grants WHERE ${col} = ?`).get(ref.id) as Row | undefined
    if (!g) return
    const now = Date.now()
    const cur = this.#wanted.get(g.id)
    const scopes = cur && now - cur.at < STEP_UP_HINT_MS ? cur.scopes : new Set<Permission>()
    scopes.add(needed)
    this.#wanted.delete(g.id)
    this.#wanted.set(g.id, { scopes, at: now })
    if (this.#wanted.size > 1000) this.#wanted.delete(this.#wanted.keys().next().value!)
  }

  /**
   * TES-873: the scopes an MCP credential holds as an OAuth grant for the MCP resource (what the person ticked, before the
   * role's limits), or null when it is not one (API tokens, personal agent tokens, grants for the HTTP API resource).
   * `limited` (TES-583): the person limited what the app changes, so the scopes that do not go with a limit are no use to it.
   */
  mcpGrantScopes(ref: { kind: 'token' | 'personal'; id: string }): { scopes: Permission[]; limited: boolean } | null {
    const col = ref.kind === 'token' ? 'api_token_id' : 'personal_token_id'
    const r = this.db.prepare(`SELECT g.resource, COALESCE(t.permissions, pt.permissions) AS permissions, COALESCE(t.write_scope, pt.write_scope) AS write_scope FROM oauth_grants g
      LEFT JOIN api_tokens t ON t.id = g.api_token_id LEFT JOIN personal_tokens pt ON pt.id = g.personal_token_id WHERE g.${col} = ?`).get(ref.id) as Row | undefined
    if (!r || (r.resource ?? this.resource) !== this.resource) return null
    return { scopes: (JSON.parse(r.permissions ?? '[]') as Permission[]).filter((p) => OAUTH_SCOPES.includes(p)), limited: !!r.write_scope }
  }

  protectedResourceMetadata() {
    return {
      resource: this.resource,
      authorization_servers: [this.issuer],
      scopes_supported: OAUTH_SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Separe CMS (MCP)',
      resource_documentation: `${this.issuer}/llms.txt`,
    }
  }

  /** TES-344: RFC 9728 metadata of the HTTP API as a resource (`separe login`); no admin scope. */
  apiResourceMetadata() {
    return {
      resource: this.apiResource,
      authorization_servers: [this.issuer],
      scopes_supported: OAUTH_SCOPES.filter((x) => x !== 'admin'),
      bearer_methods_supported: ['header'],
      resource_name: 'Separe CMS (HTTP API)',
      resource_documentation: `${this.issuer}/llms.txt`,
    }
  }

  authorizationServerMetadata() {
    const i = this.issuer
    const auth = ['none', 'client_secret_basic', 'client_secret_post']
    return {
      issuer: i,
      authorization_endpoint: `${i}/oauth/authorize`,
      token_endpoint: `${i}/oauth/token`,
      registration_endpoint: this.dcrEnabled ? `${i}/oauth/register` : undefined,
      revocation_endpoint: `${i}/oauth/revoke`,
      scopes_supported: OAUTH_SCOPES,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: auth,
      revocation_endpoint_auth_methods_supported: auth,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
      service_documentation: `${i}/llms.txt`,
    }
  }

  get dcrEnabled() { return env.bool('SEPARE_OAUTH_DCR') }

  #purge() {
    if (Date.now() - this.#lastPurge < 60_000) return
    this.#lastPurge = Date.now()
    const now = nowIso()
    this.db.prepare('DELETE FROM oauth_requests WHERE expires_at < ?').run(now)
    this.db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(new Date(Date.now() - 86400e3).toISOString())
    this.db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').run(now)
    // Registered clients that never completed a grant are dropped after 30 days.
    this.db.prepare(`DELETE FROM oauth_clients WHERE created_at < ? AND id NOT IN (SELECT client_id FROM oauth_grants)`).run(new Date(Date.now() - 30 * 86400e3).toISOString())
  }

  // ------------------------------------------------------------------ clients
  client(id: string): OAuthClient | undefined {
    const r = this.db.prepare('SELECT * FROM oauth_clients WHERE id = ?').get(id) as Row | undefined
    return r && toClient(r)
  }

  /** RFC 7591 registration. Returns the RFC 7591 §3.2.1 response body. */
  register(body: any, ip: string): Record<string, unknown> {
    if (!this.dcrEnabled) throw new OAuthError(403, 'access_denied', 'Dynamic client registration is disabled on this server')
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OAuthError(400, 'invalid_client_metadata', 'Expected a JSON object')
    this.#purge()
    const uris = body.redirect_uris
    if (!Array.isArray(uris) || !uris.length || uris.length > 10) throw new OAuthError(400, 'invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs')
    for (const u of uris) { const err = checkRedirectUri(u); if (err) throw new OAuthError(400, 'invalid_redirect_uri', err) }
    const authMethod = body.token_endpoint_auth_method ?? 'none'
    if (!['none', 'client_secret_basic', 'client_secret_post'].includes(authMethod)) throw new OAuthError(400, 'invalid_client_metadata', `token_endpoint_auth_method ${authMethod} is not supported`)
    const grantTypes: string[] = body.grant_types ?? ['authorization_code', 'refresh_token']
    if (!Array.isArray(grantTypes) || !grantTypes.length || grantTypes.some((g) => !['authorization_code', 'refresh_token'].includes(g)) || !grantTypes.includes('authorization_code')) {
      throw new OAuthError(400, 'invalid_client_metadata', 'grant_types must include authorization_code and may include refresh_token')
    }
    const responseTypes = body.response_types ?? ['code']
    if (!Array.isArray(responseTypes) || responseTypes.some((t) => t !== 'code')) throw new OAuthError(400, 'invalid_client_metadata', 'response_types must be ["code"]')
    // TES-728: MCP 2026-07-28 clients name their application_type (OpenID Connect registration). It changes nothing
    // here (the redirect URI rules above are the same for both), so it is checked and returned, not stored.
    const applicationType = body.application_type
    if (applicationType !== undefined && applicationType !== 'native' && applicationType !== 'web') throw new OAuthError(400, 'invalid_client_metadata', 'application_type must be "native" or "web"')
    if (body.scope !== undefined && parseScope(body.scope) === null) throw new OAuthError(400, 'invalid_client_metadata', `scope must be a subset of: ${OAUTH_SCOPES.join(' ')}`)
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
    const httpUrl = (v: unknown, httpsOnly: boolean) => {
      const s = str(v, 2000)
      if (!s) return null
      const u = parseUrl(s)
      if (!u || (httpsOnly ? u.protocol !== 'https:' : !/^https?:$/.test(u.protocol))) throw new OAuthError(400, 'invalid_client_metadata', `${s} must be an ${httpsOnly ? 'https' : 'http(s)'} URL`)
      return s
    }
    const id = `tsc_${randomSecret(18)}`
    const secret = authMethod === 'none' ? null : `tss_${randomSecret(32)}`
    const now = nowIso()
    const name = str(body.client_name, 120) ?? 'MCP client'
    this.db.prepare(`INSERT INTO oauth_clients (id,secret_hash,name,redirect_uris,grant_types,auth_method,scope,client_uri,logo_uri,software_id,software_version,source,registered_ip,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'dcr',?,?,?)`).run(id, secret ? sha256(secret) : null, name, JSON.stringify(uris), JSON.stringify(grantTypes), authMethod,
      str(body.scope, 500), httpUrl(body.client_uri, false), httpUrl(body.logo_uri, true), str(body.software_id, 200), str(body.software_version, 100), ip, now, now)
    return {
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: name, redirect_uris: uris, grant_types: grantTypes, response_types: ['code'], token_endpoint_auth_method: authMethod,
      ...(body.scope ? { scope: body.scope } : {}),
      ...(applicationType ? { application_type: applicationType } : {}),
    }
  }

  /** Resolve a client_id: a registered client, or an https URL pointing at a client ID metadata document. */
  async resolveClient(clientId: string): Promise<OAuthClient | undefined> {
    const known = this.client(clientId)
    const isUrl = /^https:\/\/[^/]+\/.+/.test(clientId)
    if (!isUrl) return known
    const row = known && (this.db.prepare('SELECT updated_at FROM oauth_clients WHERE id = ?').get(clientId) as Row)
    if (known && Date.now() - Date.parse(row!.updated_at) < 3600e3) return known
    let doc: any
    try { doc = await this.fetchMetadata(clientId) } catch { return known }
    if (!doc || doc.client_id !== clientId || !Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length) return undefined
    if (doc.redirect_uris.some((u: unknown) => checkRedirectUri(u))) return undefined
    const method = doc.token_endpoint_auth_method ?? 'none'
    if (method !== 'none') return undefined // only public clients are supported via metadata documents
    const now = nowIso()
    const host = new URL(clientId).host
    this.db.prepare(`INSERT INTO oauth_clients (id,name,redirect_uris,grant_types,auth_method,scope,client_uri,logo_uri,source,created_at,updated_at)
      VALUES (?,?,?,?, 'none', ?, ?, ?, 'metadata', ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris, client_uri = excluded.client_uri, logo_uri = excluded.logo_uri, updated_at = excluded.updated_at`)
      .run(clientId, String(doc.client_name ?? host).slice(0, 120), JSON.stringify(doc.redirect_uris), JSON.stringify(['authorization_code', 'refresh_token']),
        typeof doc.scope === 'string' ? doc.scope : null, typeof doc.client_uri === 'string' ? doc.client_uri : null,
        typeof doc.logo_uri === 'string' && doc.logo_uri.startsWith('https://') ? doc.logo_uri : null, now, now)
    return this.client(clientId)
  }

  /**
   * Normalize/validate an RFC 8707 resource parameter: this server's MCP endpoint (or its origin), or its HTTP API (TES-344).
   * TES-446: a query string (/mcp?project=…&toolsets=…, the URL a repository's config names) is the same resource.
   */
  resourceOf(resource: unknown): string | null {
    if (resource === undefined || resource === null || resource === '') return this.resource
    if (typeof resource !== 'string') return null
    const r = resource.replace(/\?[^#]*$/, '').replace(/\/+$/, '')
    if (r === this.apiResource) return this.apiResource
    if (r.startsWith(`${this.resource}/`)) { const s = liveServer(this.app, this.serverOf(r)); return s ? serverUrl(this.app, s) : null } // TES-1012
    return r === this.resource || r === this.issuer ? this.resource : null
  }

  // ------------------------------------------------------------------ authorization endpoint
  async authorize(q: Record<string, string | undefined>): Promise<AuthorizeOutcome> {
    this.#purge()
    // TES-755: the person who clicked Connect reads this page: what happened and what to do first, the detail for the app's developer after.
    const bad = (message: string) => ({ error: { status: 400, title: 'This app cannot connect', message } })
    if (!q.client_id) return bad('The app did not say which app it is (client_id is missing). Start connecting again from the app; if this keeps happening, tell its developer.')
    const client = await this.resolveClient(q.client_id)
    if (!client) return bad('This server does not know the app. Start connecting again from the app. If this keeps happening, its developer needs to register it first (dynamic client registration) or use a valid client ID metadata document URL.')
    let redirect = q.redirect_uri
    if (!redirect) {
      if (client.redirectUris.length !== 1) return bad(`${client.name} did not say where to send you back (redirect_uri is required because it registered several addresses). Tell the app's developer.`)
      redirect = client.redirectUris[0]
    }
    if (!redirectMatches(client.redirectUris, redirect)) return bad(`${client.name} asked to send you back to ${redirect}, an address that is not registered for it (redirect_uri). Do not continue; start connecting again from the app.`)
    // From here on errors go back to the (verified) redirect_uri.
    const fail = (error: string, description: string) => ({ redirect: this.#withParams(redirect!, { error, error_description: description, state: q.state, iss: this.issuer }) })
    if (q.response_type !== 'code') return fail('unsupported_response_type', 'response_type must be "code"')
    if (q.state && q.state.length > 2048) return fail('invalid_request', 'state is too long')
    if (!q.code_challenge) return fail('invalid_request', 'PKCE is required: send code_challenge and code_challenge_method=S256')
    if ((q.code_challenge_method ?? 'plain') !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256')
    if (!/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) return fail('invalid_request', 'code_challenge must be a base64url SHA-256 (43 characters)')
    let scopes = parseScope(q.scope)
    if (scopes === null) return fail('invalid_scope', `Unknown scope. Supported: ${OAUTH_SCOPES.join(' ')}`)
    const resource = this.resourceOf(q.resource)
    if (!resource) return fail('invalid_target', `resource must be ${this.resource} (MCP) or ${this.apiResource} (HTTP API)`)
    if (resource === this.apiResource) {
      // TES-344: API grants (the CLI) never hold admin: member, token and settings changes stay with MCP (approvals) and the Studio.
      if (scopes.includes('admin')) return fail('invalid_scope', 'The admin scope cannot be granted for the HTTP API; use an admin token or MCP for administration')
      if (!scopes.length) scopes = OAUTH_SCOPES.filter((x) => x !== 'admin')
    }
    // TES-1012: a custom MCP server grants what it does, whatever else the client asks for.
    const server = this.serverOf(resource)
    if (server) { const able = this.serverScopes(server); scopes = scopes.length ? able.filter((p) => p === 'content:read' || scopes!.includes(p)) : able }
    const id = randomSecret(24)
    this.db.prepare('INSERT INTO oauth_requests (id_hash,client_id,redirect_uri,scope,state,code_challenge,resource,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(sha256(id), client.id, redirect, scopes.join(' '), q.state ?? null, q.code_challenge, resource, nowIso(), later(REQUEST_TTL_S))
    return { redirect: `/admin/oauth/consent?request=${encodeURIComponent(id)}` }
  }

  #withParams(uri: string, params: Record<string, string | undefined>) {
    const u = new URL(uri)
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, v)
    return u.toString()
  }

  #request(id: string): Row {
    const r = this.db.prepare('SELECT * FROM oauth_requests WHERE id_hash = ?').get(sha256(String(id))) as Row | undefined
    if (!r || r.expires_at < nowIso()) throw new OAuthError(404, 'invalid_request', 'This authorization request was answered already or has expired.')
    return r
  }

  /**
   * The person who answers a request. TES-582: the routes pass the session's user, which holds what the session opens
   * (src/auth/sso/reach.ts): a grant never reaches further. The stored account decides whether it is still active.
   */
  #person(who: string | User): User | undefined {
    const stored = this.app.admin.userById(typeof who === 'string' ? who : who.id)
    return stored && typeof who !== 'string' ? withReach(stored, reachOf(who)) : stored
  }

  /** Consent screen data: who asks for what, and which organizations and projects the signed-in user can grant. */
  requestInfo(id: string, who: string | User) {
    const r = this.#request(id)
    const client = this.client(r.client_id)!
    const user = this.#person(who)!
    // 0.18 (WS-O1): every project the user can open (organization administrators: all of their organizations' projects).
    // TES-446: organizations that turned off personal agent access are listed as unavailable, their projects left out.
    const server = this.serverOf(r.resource) // TES-1012: its own project, and only for who may connect to it
    const projects = projectsForUser(this.app, user).filter((p) => personalAgentAccessAllowed(this.app, p.organizationId) && (!server || (p.id === server.projectId && mayConnect(this.app, server, user.id)))).map((p) => ({ ...p, role: this.app.identity.userAccess(p.id, user)?.role ?? null }))
    const asked: Permission[] = r.scope ? r.scope.split(' ') : OAUTH_SCOPES
    // TES-899: the same app connected by this person before: its choices are preselected, and a request that adds scopes
    // is a step-up (the scopes it adds are marked; the ones it needs are ticked). First connections are unchanged.
    const existing = this.#reachedBy(user, r) ? this.#existing(r, user) : null // TES-582: a connection beyond the session is not shown
    const requested = this.#requested(r, user.id)
    const added = existing ? asked.filter((p) => p !== 'content:read' && !existing.permissions.includes(p)) : []
    const needed = added.length ? this.#needed(r, user.id, asked, added) : []
    const defaults = existing ? [...new Set([...existing.permissions, ...needed])] : requested.filter((p) => AGENT_DEFAULT_PERMISSIONS.includes(p))
    return {
      client: {
        id: client.id, name: client.name, clientUri: client.clientUri, logoUri: client.logoUri, source: client.source,
        verifiedHost: client.source === 'metadata' ? new URL(client.id).host : null,
        redirectHost: new URL(r.redirect_uri).host || r.redirect_uri, redirectUri: r.redirect_uri, registeredAt: client.createdAt,
      },
      requested,
      // TES-446: read and drafts (the contributor set); publishing and admin are ticked explicitly. TES-899: a connection
      // of this app made before keeps what it has, plus what a step-up needs.
      defaults: OAUTH_SCOPES.filter((p) => defaults.includes(p)),
      existing,
      stepUp: added.length ? { added, needed } : null,
      // WS-O: one grant may cover several projects, or all of them (including projects the user joins later).
      multiProject: !server,
      // TES-1012: the custom MCP server the app connects to: the consent screen says what it shows and changes.
      // Somebody who may not connect learns its title (its public metadata has it) and nothing about the content.
      server: server ? { id: server.id, title: server.title, projectId: server.projectId, access: server.definition.access, allowed: projects.length > 0,
        ...(projects.length ? { description: server.description, summary: describeServer(server.definition), types: Object.keys(server.definition.types),
          typeTitles: Object.fromEntries(Object.keys(server.definition.types).map((t) => [t, this.app.schemas.get(server.projectId).get(t)?.title ?? null])) } : { description: '', summary: '', types: [], typeTitles: {} }) } : null,
      resource: r.resource,
      expiresAt: r.expires_at,
      // TES-446: one grant may span organizations ("*" = all of them, including ones the user joins later).
      instanceAdmin: !!user.isInstanceAdmin,
      organizations: organizationsOf(this.app, { kind: 'user', user }).map(({ organization: o, role }) => ({ id: o.id, name: o.name, slug: o.slug, role: user.isInstanceAdmin ? 'administrator' : role,
        personalAgentAccess: personalAgentAccessAllowed(this.app, o.id) })),
      projects: projects.map((p) => ({
        id: p.id, name: p.name, role: p.role, organizationId: p.organizationId,
        // WS-B: effective access (custom roles included), not just the built-in role
        permissions: [...(this.app.identity.userAccess(p.id, user)?.perms ?? [])].filter((x) => OAUTH_SCOPES.includes(x)),
        // 0.11: only datasets the user's role may use (a grant can never cover more).
        datasets: (() => { const limit = this.app.identity.userAccess(p.id, user)?.datasets ?? null; return this.app.admin.datasets(p.id).filter((d) => !limit || limit.includes(d.name)).map((d) => ({ name: d.name, visibility: d.visibility })) })(),
      })),
    }
  }

  /**
   * TES-899: the grants this person gave this app (the same client id) for the same resource, newest first. A new grant
   * of the app replaces them all (#exchangeCode). Never another person's grants, never another client's.
   */
  #previous(userId: string, clientId: string, resource: string): Row[] {
    return this.db.prepare(`SELECT g.*, COALESCE(t.permissions, pt.permissions) AS permissions, t.datasets AS token_datasets, t.agent_policy AS token_policy, COALESCE(t.write_scope, pt.write_scope) AS write_scope, p.organization_id AS project_organization
      FROM oauth_grants g LEFT JOIN api_tokens t ON t.id = g.api_token_id LEFT JOIN personal_tokens pt ON pt.id = g.personal_token_id LEFT JOIN projects p ON p.id = g.project_id
      WHERE g.user_id = ? AND g.client_id = ? AND g.resource = ? AND ${notInTrash('g.project_id')} ORDER BY g.created_at DESC, g.id DESC`).all(userId, clientId, resource) as Row[]
  }

  /** TES-899: the newest connection of the request's app by this person, as the consent screen preselects it. */
  #existing(r: Row, user: User): ExistingConnection | null {
    const all = this.#previous(user.id, r.client_id, r.resource)
    const g = all[0]
    if (!g) return null
    const permissions = OAUTH_SCOPES.filter((p) => (JSON.parse(g.permissions ?? '[]') as string[]).includes(p))
    const base = { id: g.id as string, createdAt: g.created_at as string, lastUsedAt: (g.last_used_at ?? null) as string | null, permissions, replaces: all.length, writeScope: writeScopeFromJson((all.find((x) => x.write_scope) ?? g).write_scope) }
    if (g.project_id) {
      const ds = g.token_datasets ? JSON.parse(g.token_datasets) as string[] : null
      return { ...base, reach: { all: false, organizations: g.project_organization ? [{ id: g.project_organization, projects: [g.project_id] }] : [] },
        datasets: null, projectDatasets: ds ? { [g.project_id]: ds } : null, requireApproval: addsApprovals(storedPolicy(g.token_policy)) }
    }
    const c = agentsCredentials(this.app).personal(g.personal_token_id)
    if (!c) return null
    // Every organization (scope all or instance) unless a part narrows one or an organization revoked it: then the
    // organizations one by one, so a reconnect never reaches an organization that revoked this connection.
    const parts = c.organizations
    const reach = c.scope !== 'organizations' && !parts.some((p) => p.revokedAt || p.projects)
      ? { all: true, organizations: [] }
      : { all: false, organizations: c.scope === 'organizations'
          ? parts.filter((p) => !p.revokedAt).map((p) => ({ id: p.organizationId, projects: p.projects }))
          : organizationsOf(this.app, { kind: 'user', user }).flatMap(({ organization: o }) => {
              const part = parts.find((p) => p.organizationId === o.id)
              return part?.revokedAt ? [] : [{ id: o.id, projects: part?.projects ?? null }]
            }) }
    return { ...base, reach, datasets: c.datasets, projectDatasets: c.projectDatasets, requireApproval: addsApprovals(c.policy) }
  }

  /**
   * TES-899: what the person may grant on a request: what the client asked for, and what this person's newest connection
   * of the same app already has (a step-up asks only for what the grant holds and what the call needs, or for less: the
   * consent keeps the rest). Exactly what the client asked for on a first connection.
   */
  #requested(r: Row, userId: string): Permission[] {
    const asked: Permission[] = r.scope ? r.scope.split(' ') : OAUTH_SCOPES
    const prev = this.#previous(userId, r.client_id, r.resource)[0]
    if (!prev) return asked
    const had = JSON.parse(prev.permissions ?? '[]') as string[]
    return OAUTH_SCOPES.filter((p) => asked.includes(p) || (had.includes(p) && !(p === 'admin' && r.resource === this.apiResource)))
  }

  /**
   * TES-899: of the scopes a step-up adds, the ones the app needs: all of them when the client asked for a narrower set
   * than every scope (it follows the insufficient_scope challenge, which names what the grant holds and what the call
   * needs), else the ones a call of this app was refused for lately (a reconnect that asks for everything).
   */
  #needed(r: Row, userId: string, asked: Permission[], added: Permission[]): Permission[] {
    const every = r.resource === this.apiResource ? OAUTH_SCOPES.filter((x) => x !== 'admin') : OAUTH_SCOPES
    if (every.some((p) => !asked.includes(p))) return added
    const wanted = new Set<Permission>()
    for (const g of this.#previous(userId, r.client_id, r.resource)) {
      const w = this.#wanted.get(g.id)
      if (w && Date.now() - w.at < STEP_UP_HINT_MS) for (const p of w.scopes) wanted.add(p)
    }
    return added.filter((p) => wanted.has(p))
  }

  /** TES-582: do this person's earlier connections of the app stay inside what the session opens? A new one replaces them. */
  #reachedBy(user: User, r: Row): boolean { return !this.#beyond(user, r) }
  #beyond(user: User, r: Row): SepareError | null {
    if (!reachOf(user)) return null
    for (const g of this.#previous(user.id, r.client_id, r.resource)) {
      const c = g.project_id ? { scope: 'organizations' as const, organizations: [{ organizationId: String(g.project_organization) }] } : agentsCredentials(this.app).personal(g.personal_token_id)
      const e = c && credentialBeyond(this.app, user, c)
      if (e) return e
    }
    return null
  }

  /** Approve a request: plan it, then issue exactly that plan (one call). */
  approve(id: string, who: string | User, choice: ApproveChoice) { return this.issue(this.plan(id, who, choice)) }

  /**
   * TES-596 (third review): everything approve checks and resolves, without issuing: the grant's reach (scope, parts,
   * permissions) is what issue() writes, so a check of the reach (src/auth/credential-power.ts) can never disagree with it.
   */
  plan(id: string, who: string | User, choice: ApproveChoice): ApprovalPlan {
    const r = this.#request(id)
    const user = this.#person(who)
    if (!user || user.status !== 'active') throw new OAuthError(403, 'access_denied', 'Your account cannot approve access')
    const userId = user.id
    // TES-582: a session that leaves something out makes no connection beyond itself, and replaces none that is.
    assertMayMint(this.app, user)
    const beyond = this.#beyond(user, r)
    if (beyond) throw beyond
    // WS-O: several projects (or "*" = all of the user's projects, now and later) make a user-level grant.
    // TES-446: so does a choice of organizations (one grant spans organizations, one part per organization).
    const server = this.serverOf(r.resource)
    if (server) { // TES-1012: the server decides the project and the dataset; the person decides whether it may write
      if (!liveServer(this.app, server) || !mayConnect(this.app, server, userId)) throw new OAuthError(403, 'access_denied', 'You may not connect to this MCP server. Whoever manages it in Settings › API › MCP servers can add you')
      choice = { projectId: server.projectId, permissions: choice.permissions ?? [], datasets: [server.definition.dataset] }
    } else if (/\/mcp\/[^/]+$/.test(String(r.resource))) throw new OAuthError(404, 'invalid_target', 'The MCP server this app wants to connect to no longer exists')
    const multi = choice.organizations !== undefined && choice.organizations !== null || choice.projectId === '*' || choice.projects === '*' || (Array.isArray(choice.projects) && choice.projects.length > 1)
    if (multi) return { ...this.#approveMulti(r, user, choice), requestId: id, replaces: this.#previous(userId, r.client_id, r.resource).map((g) => g.id as string) }
    if (!choice.projectId && Array.isArray(choice.projects) && choice.projects.length === 1) choice = { ...choice, projectId: choice.projects[0] }
    // 0.11: the per-project form works for one project too.
    if (choice.projectDatasets) {
      const one = choice.projectId
      const keys = Object.keys(choice.projectDatasets)
      if (keys.some((k) => k !== one)) throw new OAuthError(400, 'invalid_request', 'projectDatasets may only name the chosen project')
      if (one && keys.length && !choice.datasets?.length) choice = { ...choice, datasets: choice.projectDatasets[one] }
    }
    if (!choice.projectId) throw new OAuthError(400, 'invalid_request', 'Choose a project (projectId), several (projects) or all ("*")')
    // WS-B: the user's effective access, so custom-role permissions and dataset scope apply to what they can grant.
    const project = this.app.admin.project(choice.projectId)
    const access = project ? this.app.identity.userAccess(choice.projectId, user) : null
    if (!access) throw new OAuthError(403, 'access_denied', 'You are not a member of that project')
    if (!personalAgentAccessAllowed(this.app, project!.organizationId)) throw new OAuthError(403, 'access_denied', 'The organization of that project turned off personal agent access; ask its administrators') // TES-446
    const role = access.customRole?.name ?? access.role
    const mine = access.perms
    const requested: string[] = this.#requested(r, user.id) // TES-899: with what the app's connection has
    const perms = [...new Set(['content:read', ...(choice.permissions ?? [])])] as Permission[]
    for (const p of perms) {
      if (!OAUTH_SCOPES.includes(p)) throw new OAuthError(400, 'invalid_scope', `Unknown permission ${p}`)
      if (!mine.has(p)) throw new OAuthError(403, 'access_denied', `Your role (${role}) does not have ${p}`)
      if (p !== 'content:read' && !requested.includes(p)) throw new OAuthError(400, 'invalid_scope', `The client did not request ${p}`)
    }
    let datasets: string[] | null = null
    if (choice.datasets?.length) {
      const names = new Set(this.app.admin.datasets(choice.projectId).map((d) => d.name))
      for (const d of choice.datasets) if (!names.has(d)) throw new OAuthError(400, 'invalid_request', `Unknown dataset ${d}`)
      datasets = [...new Set(choice.datasets)]
    }
    if (access.datasets) {
      if (datasets?.some((d) => !access.datasets!.includes(d))) throw new OAuthError(403, 'access_denied', `Your role is limited to: ${access.datasets.join(', ')}`)
      datasets ??= access.datasets
    }
    return { requestId: id, userId, reach: { scope: 'organizations', organizations: [{ organizationId: project!.organizationId, projects: [choice.projectId], permissions: null }], permissions: perms },
      grant: { projectId: choice.projectId, perms, datasets, policy: this.#consentPolicy(perms, choice.requireApproval) }, replaces: this.#previous(userId, r.client_id, r.resource).map((g) => g.id as string) }
  }

  /** Issue the code of a plan (the request must still be open). */
  /** TES-597: the name of the client behind a pending request (for the person's security notice). */
  requestClientName(id: string): string | undefined {
    return this.client(this.#request(id).client_id)?.name
  }

  issue(p: ApprovalPlan) {
    return this.#issueCode(this.#request(p.requestId), p.userId, p.grant)
  }

  /** WS-O: admin-scoped grants hold admin, organization and instance changes for approval only when the person asked for it. */
  #consentPolicy(perms: Permission[], requireApproval: boolean | undefined): AgentPolicy | null {
    return perms.includes('admin') && requireApproval === true ? OAUTH_ADMIN_POLICY : null
  }

  #issueCode(r: Row, userId: string, g: GrantInput) {
    const code = randomSecret(32)
    this.db.prepare(`INSERT INTO oauth_codes (code_hash,client_id,user_id,project_id,permissions,datasets,policy,redirect_uri,code_challenge,resource,created_at,expires_at,org_scope,organizations)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sha256(code), r.client_id, userId, g.projectId, JSON.stringify(g.perms),
      // 0.11: per-project datasets share the column: { "*": [...] | null, "<projectId>": [...] } (a list = every project).
      g.projectDatasets ? JSON.stringify({ '*': g.datasets, ...g.projectDatasets }) : g.datasets ? JSON.stringify(g.datasets) : null, g.policy ? JSON.stringify(g.policy) : null, r.redirect_uri, r.code_challenge, r.resource, nowIso(), later(CODE_TTL_S),
      g.scope ?? null, g.organizations ? JSON.stringify(g.organizations) : null) // TES-446
    this.db.prepare('DELETE FROM oauth_requests WHERE id_hash = ?').run(r.id_hash)
    return { redirectTo: this.#withParams(r.redirect_uri, { code, state: r.state ?? undefined, iss: this.issuer }) }
  }

  /**
   * WS-O: a grant over several projects. Permissions are checked against each project at use time (intersected with
   * the user's current access there, like personal tokens), so here they only need to be scopes the client asked for.
   * TES-446: one grant spans organizations: "*" (every organization of the user, now and later; an instance admin's
   * "*" keeps the instance scope), or one part per chosen organization (its projects or all, an optional permission cap).
   */
  #approveMulti(r: Row, user: User, choice: ApproveChoice): ApprovalPlan {
    const requested: string[] = this.#requested(r, user.id) // TES-899: with what the app's connection has
    const checkPerms = (list: unknown, where = '') => {
      const perms = [...new Set(['content:read', ...(Array.isArray(list) ? list.map(String) : [])])] as Permission[]
      for (const p of perms) {
        if (!OAUTH_SCOPES.includes(p)) throw new OAuthError(400, 'invalid_scope', `Unknown permission ${p}${where}`)
        if (p !== 'content:read' && !requested.includes(p)) throw new OAuthError(400, 'invalid_scope', `The client did not request ${p}${where}`)
      }
      return perms
    }
    const perms = checkPerms(choice.permissions)
    const orgsOfUser = new Set(organizationsOf(this.app, { kind: 'user', user }).map((o) => o.organization.id))
    const mineIn = (oid: string | null) => new Set(projectsForUser(this.app, user, oid).map((p) => p.id))
    let scope: CredentialScope = 'organizations'
    let parts: PartInput[] = []
    const all = choice.organizations === '*' || choice.projects === '*' || choice.projectId === '*'
    if (all) { const e = everythingFor(this.app, user); scope = e.scope; parts = e.organizations } // TES-582: never more than the session opens
    else if (Array.isArray(choice.organizations)) {
      if (!choice.organizations.length) throw new OAuthError(400, 'invalid_request', 'Choose at least one organization, or "*" for all of them')
      for (const o of choice.organizations) {
        const oid = typeof o?.id === 'string' ? o.id : ''
        if (!orgsOfUser.has(oid)) throw new OAuthError(403, 'access_denied', `You are not a member of organization ${oid || '(missing id)'}`)
        if (!personalAgentAccessAllowed(this.app, oid)) throw new OAuthError(403, 'access_denied', `Organization ${oid} turned off personal agent access; ask its administrators`)
        if (parts.some((p) => p.organizationId === oid)) throw new OAuthError(400, 'invalid_request', `Organization ${oid} is listed twice`)
        let projects: string[] | null = null
        if (Array.isArray(o.projects)) {
          const mine = mineIn(oid)
          projects = [...new Set(o.projects.map(String))]
          if (!projects.length) throw new OAuthError(400, 'invalid_request', `Choose at least one project in organization ${oid}, or leave projects out for all of them`)
          for (const pid of projects) if (!mine.has(pid)) throw new OAuthError(403, 'access_denied', `You are not a member of project ${pid} in organization ${oid}`)
        }
        parts.push({ organizationId: oid, projects, permissions: o.permissions == null ? null : checkPerms(o.permissions, ` (organization ${oid})`) })
      }
    } else if (Array.isArray(choice.projects)) {
      // Several projects: one part per organization of those projects.
      const mine = mineIn(null)
      for (const pid of new Set(choice.projects)) {
        if (!mine.has(pid)) throw new OAuthError(403, 'access_denied', `You are not a member of project ${pid}`)
        const oid = this.app.admin.project(pid)!.organizationId
        if (!personalAgentAccessAllowed(this.app, oid)) throw new OAuthError(403, 'access_denied', `The organization of project ${pid} turned off personal agent access; ask its administrators`)
        const part = parts.find((p) => p.organizationId === oid)
        if (part) part.projects!.push(pid)
        else parts.push({ organizationId: oid, projects: [pid], permissions: null })
      }
    }
    /** Is a project part of this grant? */
    const inGrant = (pid: string) => {
      const p = this.app.admin.project(pid)
      if (!p || !mineIn(null).has(pid)) return false
      if (all) return true
      const part = parts.find((x) => x.organizationId === p.organizationId)
      return !!part && (!part.projects || part.projects.includes(pid))
    }
    const datasets = choice.datasets?.length ? [...new Set(choice.datasets.map(String))] : null
    // 0.11: datasets per project, like personal agent tokens (credentials.projectDatasets). Each project must be part of
    // the grant, each name a dataset of it, and within what the user's role there may use: a grant never exceeds it.
    let projectDatasets: Record<string, string[]> | null = null
    if (choice.projectDatasets && Object.keys(choice.projectDatasets).length) {
      projectDatasets = {}
      for (const [pid, names] of Object.entries(choice.projectDatasets)) {
        if (!inGrant(pid)) throw new OAuthError(403, 'access_denied', `Project ${pid} is not part of this grant`)
        if (!Array.isArray(names) || !names.length) throw new OAuthError(400, 'invalid_request', `Choose at least one dataset in project ${pid}, or leave it out`)
        const known = new Set(this.app.admin.datasets(pid).map((d) => d.name))
        const list = [...new Set(names.map(String))]
        for (const d of list) if (!known.has(d)) throw new OAuthError(400, 'invalid_request', `Unknown dataset ${d} in project ${pid}`)
        const limit = this.app.identity.userAccess(pid, user)?.datasets
        if (limit && list.some((d) => !limit.includes(d))) throw new OAuthError(403, 'access_denied', `In project ${pid} your role is limited to: ${limit.join(', ')}`)
        projectDatasets[pid] = list
      }
    }
    return { requestId: '', userId: user.id, reach: { scope, organizations: parts, permissions: perms },
      grant: { projectId: null, perms, datasets, projectDatasets, policy: this.#consentPolicy(perms, choice.requireApproval), scope, organizations: parts } }
  }

  deny(id: string) {
    const r = this.#request(id)
    this.db.prepare('DELETE FROM oauth_requests WHERE id_hash = ?').run(r.id_hash)
    return { redirectTo: this.#withParams(r.redirect_uri, { error: 'access_denied', error_description: 'The user denied access', state: r.state ?? undefined, iss: this.issuer }) }
  }

  // ------------------------------------------------------------------ token endpoint
  /** Client authentication (RFC 6749 §2.3): public clients send client_id; confidential ones Basic or POST secrets. */
  #authenticateClient(p: Record<string, string | undefined>, authorization?: string): OAuthClient {
    let id = p.client_id
    let secret = p.client_secret
    let basic = false
    if (authorization?.startsWith('Basic ')) {
      const raw = Buffer.from(authorization.slice(6).trim(), 'base64').toString('utf8')
      const i = raw.indexOf(':')
      if (i < 0) throw new OAuthError(401, 'invalid_client', 'Malformed Basic credentials')
      id = decodeURIComponent(raw.slice(0, i)); secret = decodeURIComponent(raw.slice(i + 1)); basic = true
    }
    if (!id) throw new OAuthError(401, 'invalid_client', 'client_id is required')
    const row = this.db.prepare('SELECT * FROM oauth_clients WHERE id = ?').get(id) as Row | undefined
    if (!row) throw new OAuthError(401, 'invalid_client', 'Unknown client')
    if (row.auth_method !== 'none') {
      if (!secret || !row.secret_hash || !safeEqual(sha256(secret), row.secret_hash)) throw new OAuthError(401, 'invalid_client', 'Client authentication failed')
      if ((row.auth_method === 'client_secret_basic') !== basic) throw new OAuthError(401, 'invalid_client', `Use ${row.auth_method} to authenticate this client`)
    }
    runDeferred(this.db, 'UPDATE oauth_clients SET last_used_at = ? WHERE id = ?', nowIso(), id) // TES-460
    return toClient(row)
  }

  token(p: Record<string, string | undefined>, authorization?: string) {
    this.#purge()
    const client = this.#authenticateClient(p, authorization)
    if (p.grant_type === 'authorization_code') return this.#exchangeCode(client, p)
    if (p.grant_type === 'refresh_token') return this.#refresh(client, p)
    throw new OAuthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
  }

  #exchangeCode(client: OAuthClient, p: Record<string, string | undefined>) {
    if (!p.code) throw new OAuthError(400, 'invalid_request', 'code is required')
    const row = this.db.prepare(`SELECT * FROM oauth_codes WHERE code_hash = ? AND ${notInTrash()}`).get(sha256(p.code)) as Row | undefined
    if (!row || row.client_id !== client.id) throw new OAuthError(400, 'invalid_grant', 'Invalid authorization code')
    if (row.used_at) {
      // RFC 6749 §4.1.2: a replayed code revokes everything issued from it.
      if (row.grant_id) this.revokeGrant(row.grant_id)
      throw new OAuthError(400, 'invalid_grant', 'Authorization code was already used')
    }
    if (row.expires_at < nowIso()) throw new OAuthError(400, 'invalid_grant', 'Authorization code expired')
    if (!p.redirect_uri || p.redirect_uri !== row.redirect_uri) throw new OAuthError(400, 'invalid_grant', 'redirect_uri does not match the authorization request')
    const verifier = p.code_verifier ?? ''
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError(400, 'invalid_grant', 'code_verifier is missing or malformed')
    if (!safeEqual(b64url(createHash('sha256').update(verifier).digest()), row.code_challenge)) throw new OAuthError(400, 'invalid_grant', 'PKCE verification failed')
    if (p.resource !== undefined && this.resourceOf(p.resource) !== row.resource) throw new OAuthError(400, 'invalid_target', 'resource does not match the authorization request')
    // Mark used first (single use even if issuance fails).
    this.db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?').run(nowIso(), row.code_hash)
    // TES-899: the person's earlier connections of this app, replaced once the new grant has its token (below).
    const previous = this.#previous(row.user_id, client.id, row.resource)
    const perms = JSON.parse(row.permissions) as Permission[]
    const rate = OAUTH_RATE_LIMIT
    const policy = row.policy ? normalizePolicy(JSON.parse(row.policy)) : null
    const grantId = newId('grt')
    const server = this.serverOf(row.resource) // TES-1012
    if (!server && /\/mcp\/[^/]+$/.test(String(row.resource))) throw new OAuthError(400, 'invalid_grant', 'The MCP server no longer exists')
    if (row.project_id) {
      const { token } = this.app.admin.createToken({
        projectId: row.project_id, label: `${client.name} (OAuth)`, permissions: perms, datasets: row.datasets ? JSON.parse(row.datasets) : null,
        createdBy: row.user_id, secret: `tso_grant_${randomSecret(32)}`,
        // TES-1012: the row behind a server's connection names the server's types too. Its limits are applied on every use
        // (src/mcp-servers/access.ts); this keeps the row itself from ever being more.
        ...(server ? { types: { read: Object.keys(server.definition.types), write: Object.entries(server.definition.types).filter(([, t]) => t.write).map(([n]) => n) } } : {}),
        // WS-G (TES-208): approved by a person on the consent screen.
        origin: (() => { const u = this.app.admin.userById(row.user_id); return u ? { kind: 'user' as const, id: u.id, label: u.name || u.email } : null })(),
      })
      this.db.prepare('UPDATE api_tokens SET rate_limit = ?, agent_policy = ? WHERE id = ?').run(rate > 0 ? rate : null, policy && !isEmptyPolicy(policy) ? JSON.stringify(policy) : null, token.id)
      this.db.prepare('INSERT INTO oauth_grants (id,client_id,user_id,project_id,api_token_id,resource,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(grantId, client.id, row.user_id, row.project_id, token.id, row.resource, nowIso())
    } else {
      // WS-O: several or all projects: backed by a user-level credential (personal token of kind "oauth").
      const stored = row.datasets ? JSON.parse(row.datasets) : null
      const { '*': flat = null, ...perProject } = stored && !Array.isArray(stored) ? stored as Record<string, string[] | null> : { '*': stored as string[] | null }
      const { token } = agentsCredentials(this.app).createPersonal({
        userId: row.user_id, kind: 'oauth', label: `${client.name} (OAuth)`, permissions: perms,
        scope: (row.org_scope ?? 'organizations') as CredentialScope, organizations: row.organizations ? JSON.parse(row.organizations) as PartInput[] : [], // TES-446
        datasets: flat, projectDatasets: Object.keys(perProject).length ? perProject as Record<string, string[]> : null, policy, rateLimit: rate > 0 ? rate : null,
      })
      this.db.prepare('INSERT INTO oauth_grants (id,client_id,user_id,project_id,personal_token_id,resource,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(grantId, client.id, row.user_id, null, token.id, row.resource, nowIso())
    }
    // TES-583: a limit on the app's changes stays when it connects again.
    const limited = previous.find((g) => g.write_scope)
    if (limited) this.setGrantWriteScope(grantId, writeScopeFromJson(limited.write_scope))
    this.db.prepare('UPDATE oauth_codes SET grant_id = ? WHERE code_hash = ?').run(grantId, row.code_hash)
    const issued = this.#issue(grantId, perms, client.grantTypes.includes('refresh_token'))
    this.#replace(previous, grantId, client, row.user_id)
    return issued
  }

  /**
   * TES-899: one connection per app and person. After the new grant's tokens are issued, the earlier grants of the same
   * client, person and resource are revoked (their access and refresh tokens stop working now, not before), each recorded
   * as replaced. The grants of other people and of other clients are never touched (#previous).
   */
  #replace(previous: Row[], grantId: string, client: OAuthClient, userId: string) {
    if (!previous.length) return
    const u = this.app.admin.userById(userId)
    for (const g of previous) {
      this.revokeGrant(g.id)
      this.#wanted.delete(g.id)
      this.app.activity.record({ action: 'oauth.grant_replaced', projectId: g.project_id ?? null, actor: u ? { kind: 'user', id: u.id, label: u.name || u.email, email: u.email } : undefined,
        target: { type: 'oauth_grant', id: g.id, label: client.name }, details: { client: client.name, replacedBy: grantId } })
    }
  }

  #refresh(client: OAuthClient, p: Record<string, string | undefined>) {
    if (!p.refresh_token) throw new OAuthError(400, 'invalid_request', 'refresh_token is required')
    const row = this.db.prepare(`SELECT o.*, g.client_id, g.api_token_id, COALESCE(t.permissions, pt.permissions) AS permissions FROM oauth_tokens o JOIN oauth_grants g ON g.id = o.grant_id
      LEFT JOIN api_tokens t ON t.id = g.api_token_id LEFT JOIN personal_tokens pt ON pt.id = g.personal_token_id
      WHERE o.token_hash = ? AND o.kind = 'refresh' AND ${notInTrash('g.project_id')}`).get(sha256(p.refresh_token)) as Row | undefined
    if (!row || row.client_id !== client.id) throw new OAuthError(400, 'invalid_grant', 'Invalid refresh token')
    if (row.used_at) {
      // Rotation reuse detection (OAuth 2.1 §4.3.1): a stolen, already-rotated refresh token kills the grant.
      this.revokeGrant(row.grant_id)
      throw new OAuthError(400, 'invalid_grant', 'Refresh token was already used; the grant has been revoked')
    }
    if (row.expires_at < nowIso()) throw new OAuthError(400, 'invalid_grant', 'Refresh token expired')
    const perms = JSON.parse(row.permissions ?? '[]') as Permission[]
    if (p.scope) {
      const asked = parseScope(p.scope)
      if (!asked || asked.some((s) => !perms.includes(s))) throw new OAuthError(400, 'invalid_scope', 'A refresh cannot add scopes')
    }
    if (!this.#grantUserActive(row.grant_id)) { this.revokeGrant(row.grant_id); throw new OAuthError(400, 'invalid_grant', 'The user who approved this access no longer has it') }
    this.db.prepare('UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ?').run(nowIso(), row.token_hash)
    return this.#issue(row.grant_id, perms, true)
  }

  #issue(grantId: string, perms: Permission[], withRefresh: boolean) {
    const access = `tso_${randomSecret(32)}`
    const now = nowIso()
    this.db.prepare("INSERT INTO oauth_tokens (token_hash,grant_id,kind,created_at,expires_at) VALUES (?,?,'access',?,?)").run(sha256(access), grantId, now, later(ACCESS_TTL_S))
    let refresh: string | undefined
    if (withRefresh) {
      refresh = `tsr_${randomSecret(32)}`
      this.db.prepare("INSERT INTO oauth_tokens (token_hash,grant_id,kind,created_at,expires_at) VALUES (?,?,'refresh',?,?)").run(sha256(refresh), grantId, now, later(REFRESH_TTL_S))
    }
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, ...(refresh ? { refresh_token: refresh } : {}), scope: perms.join(' ') }
  }

  #grantUserActive(grantId: string): boolean {
    const r = this.db.prepare('SELECT g.project_id, u.id, u.status, u.is_instance_admin FROM oauth_grants g JOIN users u ON u.id = g.user_id WHERE g.id = ?').get(grantId) as Row | undefined
    if (!r || r.status !== 'active') return false
    if (!r.project_id) return true // WS-O: multi-project grants follow the user's memberships at use time
    return !!r.is_instance_admin || !!this.app.admin.membership(r.project_id, r.id)
  }

  /** RFC 7009: always 200; revoking either token revokes the whole grant. */
  revoke(p: Record<string, string | undefined>, authorization?: string) {
    const client = this.#authenticateClient(p, authorization)
    if (!p.token) throw new OAuthError(400, 'invalid_request', 'token is required')
    const row = this.db.prepare('SELECT o.grant_id, g.client_id FROM oauth_tokens o JOIN oauth_grants g ON g.id = o.grant_id WHERE o.token_hash = ?').get(sha256(p.token)) as Row | undefined
    if (row && row.client_id === client.id) this.revokeGrant(row.grant_id)
  }

  /** Deleting the backing API token cascades to the grant and all its tokens. */
  revokeGrant(grantId: string) {
    this.db.prepare('DELETE FROM api_tokens WHERE id = (SELECT api_token_id FROM oauth_grants WHERE id = ?)').run(grantId)
    this.db.prepare('DELETE FROM personal_tokens WHERE id = (SELECT personal_token_id FROM oauth_grants WHERE id = ?)').run(grantId) // WS-O
  }

  /**
   * TES-597: every OAuth connection a person approved ends (account recovery): each grant with its access and refresh
   * tokens, and the authorization codes not yet exchanged (a code issued a minute ago would otherwise become a new grant).
   * Returns the number of grants revoked.
   */
  revokeUser(userId: string): number {
    const grants = this.db.prepare('SELECT id FROM oauth_grants WHERE user_id = ?').all(userId) as Row[]
    for (const g of grants) this.revokeGrant(g.id)
    this.db.prepare('DELETE FROM oauth_codes WHERE user_id = ? AND used_at IS NULL').run(userId)
    return grants.length
  }

  // ------------------------------------------------------------------ resource server side
  /**
   * Resolve an OAuth access token to its scoped API token, or undefined. Permissions are intersected with the approving
   * user's current role, so demoting or removing the user narrows or ends the grant immediately.
   */
  resolveAccessToken(secret: string): ApiToken | undefined {
    if (!secret.startsWith('tso_') || secret.startsWith('tso_grant_')) return
    const r = this.db.prepare(`SELECT o.expires_at AS access_expires, g.id AS grant_id, g.user_id, g.last_used_at AS grant_used, t.id AS token_id
      FROM oauth_tokens o JOIN oauth_grants g ON g.id = o.grant_id JOIN api_tokens t ON t.id = g.api_token_id
      WHERE o.token_hash = ? AND o.kind = 'access' AND ${notInTrash('g.project_id')}`).get(sha256(secret)) as Row | undefined
    if (!r || r.access_expires < nowIso()) return
    const token = this.app.admin.tokens(this.#projectOfToken(r.token_id)).find((t) => t.id === r.token_id)
    if (!token) return
    const effective = this.effectiveToken(token, r.user_id)
    if (!effective) return
    if (!r.grant_used || Date.now() - Date.parse(r.grant_used) > 60e3) {
      const now = nowIso()
      runDeferred(this.db, 'UPDATE oauth_grants SET last_used_at = ? WHERE id = ?', now, r.grant_id) // WS-X: write-behind
      runDeferred(this.db, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?', now, token.id)
      this.app.admin.forgetTokenRow(token.projectId) // TES-680: the token list holds the row
    }
    return effective
  }

  /**
   * A token as it may act now: unchanged for plain API tokens; for tokens backing an OAuth grant, intersected with the
   * approving user's current access (undefined when that user is disabled or left the project).
   */
  effectiveToken(token: ApiToken, grantUserId?: string): ApiToken | undefined {
    const g = this.db.prepare('SELECT user_id, resource FROM oauth_grants WHERE api_token_id = ?').get(token.id) as Row | undefined
    const userId = grantUserId ?? g?.user_id
    if (!userId) return token
    // TES-1012: a connection to a custom MCP server is no project token: it is refused everywhere but at its server.
    if (g && String(g.resource).startsWith(`${this.resource}/`)) return { ...token, mcpServer: this.serverOf(g.resource)?.id ?? 'gone' }
    const user = this.app.admin.userById(userId)
    if (!user || user.status !== 'active') return
    // WS-B: intersect with the user's effective access (custom roles: permissions, datasets, type scope).
    const access = this.app.identity.userAccess(token.projectId, user)
    if (!access) return
    const allowed = access.perms
    // The token's permissions (its role's, which resolveAccess prefers over the list) intersected with the user's now. The
    // role stays only while nothing was taken away, or a demoted user's grant kept the role's permissions.
    const own = expand(token.role ? tokenRolePermissions(token.role) : token.permissions)
    // TES-583: the app's own write scope (identity() in it is the person) goes without what cannot go with one.
    const kept = token.writeScope ? new Set(cappedPermissions([...own], token.writeScope)) : own
    const permissions = [...kept].filter((p) => allowed.has(p))
    const role = token.role && permissions.length === own.size ? token.role : null
    return { ...token, role, permissions, datasets: intersectScope(token.datasets, access.datasets),
      // C15: the token's own scope (its private-content grants) and the user's, both apply.
      userTypes: access.types, writeScope: null, userWriteScopes: joinWriteScopes(bindWriteScope(token.writeScope, user.id), access.writeScopes) } // the user's limits always apply
  }

  /**
   * WS-O: the principal behind an OAuth access token: a project token principal (one-project grants, as before) or a
   * personal principal (multi-project grants), which /mcp turns into per-project access intersected with the user's.
   */
  /**
   * TES-344: the RFC 8707 resource an OAuth access token was issued for (`${publicUrl}/mcp` or `${publicUrl}/v1`), or
   * null for unknown or expired tokens. The HTTP API accepts only tokens of the API resource.
   */
  accessTokenResource(secret: string): string | null {
    if (!secret.startsWith('tso_') || secret.startsWith('tso_grant_')) return null
    const r = this.db.prepare(`SELECT g.resource, o.expires_at FROM oauth_tokens o JOIN oauth_grants g ON g.id = o.grant_id WHERE o.token_hash = ? AND o.kind = 'access' AND ${notInTrash('g.project_id')}`).get(sha256(secret)) as Row | undefined
    return r && r.expires_at >= nowIso() ? r.resource ?? this.resource : null
  }

  /** TES-1012: the grant behind an access token issued for this custom MCP server, with its person; undefined for every other token. */
  serverToken(secret: string, serverId: string): { token: ApiToken; userId: string } | undefined {
    const r = this.db.prepare(`SELECT o.expires_at, g.id AS grant_id, g.api_token_id, g.last_used_at FROM oauth_tokens o JOIN oauth_grants g ON g.id = o.grant_id WHERE o.token_hash = ? AND o.kind = 'access' AND g.api_token_id IS NOT NULL`).get(sha256(secret)) as Row | undefined
    if (!r || r.expires_at < nowIso()) return
    const g = this.serverGrant(r.api_token_id)
    if (!g || g.serverId !== serverId) return
    if (!r.last_used_at || Date.now() - Date.parse(r.last_used_at) > 60e3) runDeferred(this.db, 'UPDATE oauth_grants SET last_used_at = ? WHERE id = ?', nowIso(), r.grant_id)
    return g
  }
  /** TES-1012: the connection to a custom MCP server behind a token id, or undefined. */
  serverGrant(tokenId: string): { token: ApiToken; userId: string; serverId: string } | undefined {
    const g = this.db.prepare('SELECT user_id, project_id, resource FROM oauth_grants WHERE api_token_id = ?').get(tokenId) as Row | undefined
    const server = g?.project_id && this.serverOf(g.resource)
    const token = server ? this.app.admin.tokens(g.project_id).find((t) => t.id === tokenId) : undefined
    return token && server ? { token, userId: g!.user_id, serverId: server.id } : undefined
  }
  /** TES-1012: the people connected to a custom MCP server with their account. */
  serverConnections(s: McpServer) {
    return this.grants(s.projectId).filter((g) => g.server === s.id)
  }

  resolvePrincipal(secret: string): Principal | undefined {
    const token = this.resolveAccessToken(secret)
    if (token?.mcpServer) return // TES-1012: issued for a custom MCP server, which asks serverToken() itself
    if (token) return { kind: 'token', token }
    if (!secret.startsWith('tso_') || secret.startsWith('tso_grant_')) return
    const r = this.db.prepare(`SELECT o.expires_at AS access_expires, g.id AS grant_id, g.user_id, g.last_used_at AS grant_used, g.personal_token_id, c.name AS client_name
      FROM oauth_tokens o JOIN oauth_grants g ON g.id = o.grant_id JOIN oauth_clients c ON c.id = g.client_id
      WHERE o.token_hash = ? AND o.kind = 'access' AND g.personal_token_id IS NOT NULL`).get(sha256(secret)) as Row | undefined
    if (!r || r.access_expires < nowIso()) return
    const credential = agentsCredentials(this.app).personal(r.personal_token_id)
    const user = this.app.admin.userById(r.user_id)
    if (!credential || !user || user.status !== 'active') return
    if (!r.grant_used || Date.now() - Date.parse(r.grant_used) > 60e3) {
      runDeferred(this.db, 'UPDATE oauth_grants SET last_used_at = ? WHERE id = ?', nowIso(), r.grant_id) // WS-X: write-behind
      agentsCredentials(this.app).touchPersonal(credential.id)
    }
    return { kind: 'personal', user, credential, client: r.client_name }
  }

  /** WS-O: every OAuth grant a user approved (Account → Connections), one-project and multi-project alike. */
  userGrants(userId: string) {
    return (this.db.prepare(`SELECT g.*, c.name AS client_name, c.source, c.client_uri, c.logo_uri, p.name AS project_name, p.organization_id AS project_organization,
        COALESCE(t.permissions, pt.permissions) AS permissions, COALESCE(t.datasets, pt.datasets) AS datasets, COALESCE(t.write_scope, pt.write_scope) AS write_scope
      FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id LEFT JOIN projects p ON p.id = g.project_id
      LEFT JOIN api_tokens t ON t.id = g.api_token_id LEFT JOIN personal_tokens pt ON pt.id = g.personal_token_id
      WHERE g.user_id = ? AND ${notInTrash('g.project_id')} ORDER BY g.created_at DESC`).all(userId) as Row[]).map((r) => ({
      id: r.id, client: { id: r.client_id, name: r.client_name, source: r.source, clientUri: r.client_uri, logoUri: r.logo_uri },
      // TES-446: a user-level grant's organizations are those of its personal credential (tokens[] of GET /v1/auth/agent-access).
      scope: r.project_id ? { kind: 'project' as const, projectId: r.project_id, projectName: r.project_name, organizationId: r.project_organization ?? null } : { kind: 'user' as const },
      tokenId: r.api_token_id ?? null, personalTokenId: r.personal_token_id ?? null,
      permissions: JSON.parse(r.permissions ?? '[]'), datasets: r.datasets ? JSON.parse(r.datasets) : null, writeScope: writeScopeFromJson(r.write_scope), createdAt: r.created_at, lastUsedAt: r.last_used_at ?? null,
    }))
  }

  /** TES-583: the write scope of a connected app (null removes it), wherever its credential is kept. */
  setGrantWriteScope(grantId: string, scope: WriteScope | null): void {
    const v = writeScopeJson(scope)
    this.db.prepare('UPDATE api_tokens SET write_scope = ? WHERE id = (SELECT api_token_id FROM oauth_grants WHERE id = ?)').run(v, grantId)
    this.db.prepare('UPDATE personal_tokens SET write_scope = ? WHERE id = (SELECT personal_token_id FROM oauth_grants WHERE id = ?)').run(v, grantId)
  }

  /** WS-O: OAuth client name behind a personal (multi-project) credential. */
  clientNameForPersonal(personalTokenId: string): string | undefined {
    const r = this.db.prepare('SELECT c.name FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id WHERE g.personal_token_id = ?').get(personalTokenId) as Row | undefined
    return r?.name
  }

  #projectOfToken(tokenId: string): string {
    return (this.db.prepare('SELECT project_id FROM api_tokens WHERE id = ?').get(tokenId) as Row).project_id
  }

  /** TES-446: the one-project grants in an organization's projects (Organization settings › API). */
  organizationProjectGrants(organizationId: string) {
    return (this.db.prepare(`SELECT g.*, c.name AS client_name, u.email, u.name AS user_name, p.name AS project_name, t.permissions
      FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id JOIN users u ON u.id = g.user_id JOIN projects p ON p.id = g.project_id JOIN api_tokens t ON t.id = g.api_token_id
      WHERE p.organization_id = ? AND p.deleted_at IS NULL ORDER BY g.created_at DESC`).all(organizationId) as Row[]).map((r) => ({
      id: r.id, client: r.client_name as string, user: { id: r.user_id as string, email: r.email as string, name: (r.user_name ?? null) as string | null },
      project: { id: r.project_id as string, name: r.project_name as string }, permissions: JSON.parse(r.permissions) as Permission[], createdAt: r.created_at as string, lastUsedAt: (r.last_used_at ?? null) as string | null,
    }))
  }

  /** Connected apps of a project (Settings › API › Connections). */
  grants(projectId: string) {
    return (this.db.prepare(`SELECT g.*, c.name AS client_name, c.source, c.client_uri, c.logo_uri, u.email, u.name AS user_name, t.permissions, t.datasets, t.rate_limit, t.types, t.write_scope
      FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id JOIN users u ON u.id = g.user_id JOIN api_tokens t ON t.id = g.api_token_id
      WHERE g.project_id = ? ORDER BY g.created_at DESC`).all(projectId) as Row[]).map((r) => ({
      id: r.id, tokenId: r.api_token_id, client: { id: r.client_id, name: r.client_name, source: r.source, clientUri: r.client_uri, logoUri: r.logo_uri },
      server: this.serverOf(r.resource)?.id ?? null, // TES-1012
      user: { id: r.user_id, email: r.email, name: r.user_name }, permissions: JSON.parse(r.permissions), datasets: r.datasets ? JSON.parse(r.datasets) : null,
      rateLimit: r.rate_limit ?? null, types: typesFromJson(r.types, TOKEN_TYPES), writeScope: writeScopeFromJson(r.write_scope), createdAt: r.created_at, lastUsedAt: r.last_used_at ?? null,
    }))
  }

  grantProject(grantId: string): { projectId: string | null; userId: string } | undefined {
    const r = this.db.prepare('SELECT project_id, user_id FROM oauth_grants WHERE id = ?').get(grantId) as Row | undefined
    return r && { projectId: r.project_id ?? null, userId: r.user_id }
  }

  /** OAuth client name behind an API token (for agent tags), if it is an OAuth grant. */
  clientNameForToken(tokenId: string): string | undefined {
    // WS-X: asked several times per MCP call; cached until a grant or client changes (src/store/read-cache.ts).
    return readCache(this.db).get(`oauthClient:${tokenId}`, () => (stmt(this.db, 'SELECT c.name FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id WHERE g.api_token_id = ?').get(tokenId) as Row | undefined)?.name as string | undefined)
  }
}

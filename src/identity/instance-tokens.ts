// TES-475: instance tokens (tsi_…), service credentials for the whole instance without a person. Only instance admins
// create them, and only people (Server admin › Security › Tokens, `separe-server tokens create --instance`; TES-528: agents list and
// revoke them, never create one). Revoked and expired tokens are deleted 90 days later (startInstanceTokenRetention;
// their activity events stay). `lastUsedIp` is stored as the activity log's IP setting says (truncated by default). Guide:
// docs/guides/access-control/tokens.md#instance-tokens. Table: 000_baseline.sql (SQLite and Postgres).
//
// What a scope may do is decided in one place each, never per route:
// - project access (scope `read`): Identity.access (src/identity/service.ts) turns the token into a per-project read
//   token (instanceTokenView below), so every project route, GROQ and the MCP project tools apply their usual checks;
// - instance operations (scope `ops`): instancePermissions() (src/auth/permissions.ts) gives `instance:ops`, which the
//   read-only operations routes ask for with h.instanceOps() and the MCP ops tools with opsPrincipal().
// A later `admin` scope adds its permissions to INSTANCE_SCOPE_PERMISSIONS and its project view here.
import { BlockList, isIP } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import { newId, randomSecret, sha256, nowIso } from '../lib/ids.ts'
import { stmt, runDeferred } from '../store/sqlite/db.ts'
import { readCache } from '../store/read-cache.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import type { ApiToken, TypeScope } from '../store/types.ts'
import type { App } from '../server/context.ts'
import { parseTypeScope, typesFromJson, typesJson, TOKEN_TYPES, type Principal } from '../auth/permissions.ts'

type Row = Record<string, any>

export const INSTANCE_TOKEN_PREFIX = 'tsi_'
export const INSTANCE_TOKEN_SCOPES = ['read', 'ops'] as const
export type InstanceTokenScope = (typeof INSTANCE_TOKEN_SCOPES)[number]
export const isInstanceTokenScope = (v: unknown): v is InstanceTokenScope => typeof v === 'string' && (INSTANCE_TOKEN_SCOPES as readonly string[]).includes(v)

/** Instance-level permissions (not project permissions): `instance:ops` reads operations data, `instance:admin` is the instance admin. */
export type InstancePermission = 'instance:ops' | 'instance:admin'
/** What each scope grants at instance level (`read` acts in projects only). */
export const INSTANCE_SCOPE_PERMISSIONS: Record<InstanceTokenScope, InstancePermission[]> = { read: [], ops: ['instance:ops'] }

/** The expiry is required: 1 to 365 days (the Studio and the CLI default to 90). */
export const INSTANCE_TOKEN_MAX_DAYS = 365
export const INSTANCE_TOKEN_DEFAULT_DAYS = 90
const MAX_IPS = 50

export interface InstanceToken {
  id: string
  label: string
  description: string
  scope: InstanceTokenScope
  prefix: string
  /** Organization ids the token is narrowed to; null = every organization (now and later). */
  organizations: string[] | null
  /**
   * C15: the document types the `read` scope reads (src/auth/permissions.ts TypeScope; `write` is always null: it
   * never writes). Default `{ read: ["*"] }`: every type, no private content; name a private type to read it.
   */
  types: TypeScope
  /** IP addresses and CIDR ranges the token may be used from; null = any address. */
  allowedIps: string[] | null
  /** Requests per minute (null = unlimited). */
  rateLimit: number | null
  createdBy: string | null
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
  lastUsedIp: string | null
  revokedAt: string | null
  revokedBy: string | null
}

export type InstanceTokenStatus = 'active' | 'expired' | 'revoked'
export const instanceTokenStatus = (t: Pick<InstanceToken, 'expiresAt' | 'revokedAt'>, now = nowIso()): InstanceTokenStatus =>
  t.revokedAt ? 'revoked' : t.expiresAt <= now ? 'expired' : 'active'

const list = (v: unknown): string[] | null => { try { const x = typeof v === 'string' && v ? JSON.parse(v) : null; return Array.isArray(x) ? x.map(String) : null } catch { return null } }
const toToken = (r: Row): InstanceToken => ({
  id: r.id, label: r.label, description: r.description ?? '', scope: r.scope, prefix: r.token_prefix,
  organizations: list(r.organizations), types: typesFromJson(r.types, TOKEN_TYPES), allowedIps: list(r.allowed_ips),
  rateLimit: r.rate_limit === null || r.rate_limit === undefined ? null : Number(r.rate_limit),
  createdBy: r.created_by ?? null, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at ?? null, lastUsedIp: r.last_used_ip ?? null,
  revokedAt: r.revoked_at ?? null, revokedBy: r.revoked_by ?? null,
})
const json = (v: string[] | null | undefined) => (v && v.length ? JSON.stringify(v) : null)

// ---------------------------------------------------------------- input
export interface InstanceTokenInput {
  label: string
  description: string
  scope: InstanceTokenScope
  expiresAt: string
  organizations: string[] | null
  types: TypeScope
  allowedIps: string[] | null
  rateLimit: number | null
}

/**
 * Validate a create request (HTTP body, MCP arguments, CLI flags). `organizationExists` checks the narrowing.
 * Errors are 400 bad_request with the field in `details` and a hint.
 */
export function parseInstanceTokenInput(b: Record<string, unknown>, organizationExists: (id: string) => boolean, now = Date.now()): InstanceTokenInput {
  const allowed = ['label', 'description', 'scope', 'expiresInDays', 'organizations', 'types', 'allowedIps', 'rateLimit']
  const unknown = Object.keys(b).filter((k) => !allowed.includes(k))
  if (unknown.length) throw badRequest(`Unknown fields: ${unknown.join(', ')}`, { allowed }, 'Instance tokens take label, description, scope, expiresInDays, organizations, types, allowedIps and rateLimit')
  if (!isInstanceTokenScope(b.scope)) {
    throw new SepareError(400, 'unknown_scope', `Unknown instance token scope ${JSON.stringify(b.scope ?? null)}`, { details: { allowed: INSTANCE_TOKEN_SCOPES },
      hint: 'scope "read" reads the content of every project in reach; "ops" reads health, metrics, analytics, database statistics, backup status and updates' })
  }
  const scope = b.scope
  const days = b.expiresInDays
  if (days === undefined || days === null) {
    throw new SepareError(400, 'expiry_required', 'Instance tokens need an expiry', { details: { max: INSTANCE_TOKEN_MAX_DAYS },
      hint: `Pass "expiresInDays" from 1 to ${INSTANCE_TOKEN_MAX_DAYS} (${INSTANCE_TOKEN_DEFAULT_DAYS} is a good default); create a new token before it runs out` })
  }
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > INSTANCE_TOKEN_MAX_DAYS) {
    throw badRequest(`expiresInDays must be an integer from 1 to ${INSTANCE_TOKEN_MAX_DAYS}`, { expiresInDays: days, max: INSTANCE_TOKEN_MAX_DAYS }, `Instance tokens live at most ${INSTANCE_TOKEN_MAX_DAYS} days`)
  }
  const label = String(b.label ?? '').trim().slice(0, 200) || (scope === 'read' ? 'Instance read token' : 'Instance ops token')
  const description = typeof b.description === 'string' ? b.description.trim().slice(0, 500) : ''
  if (b.description !== undefined && b.description !== null && typeof b.description !== 'string') throw badRequest('description must be a string')
  const strings = (v: unknown, what: string, max: number): string[] | null => {
    if (v === undefined || v === null) return null
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw badRequest(`${what} must be an array of strings or null`)
    if (v.length > max) throw badRequest(`${what}: at most ${max} entries`)
    const out = [...new Set((v as string[]).map((x) => x.trim()).filter(Boolean))]
    return out.length ? out : null
  }
  const organizations = strings(b.organizations, 'organizations', 200)
  const missing = (organizations ?? []).filter((o) => !organizationExists(o))
  if (missing.length) throw new SepareError(404, 'organization_not_found', `Unknown organization: ${missing.join(', ')}`, { details: { organizations: missing }, hint: 'GET /v1/organizations (MCP list_organizations) lists the organizations' })
  // C15: the read scope's type scope (private types only when named); it never writes.
  if (b.types !== undefined && b.types !== null && scope !== 'read') throw badRequest('types is only for the read scope', { scope }, 'ops tokens read no content: leave types out')
  const types = parseTypeScope(b.types ?? undefined, TOKEN_TYPES)
  if ((b.types as { write?: unknown } | null | undefined)?.write != null) throw badRequest('types.write: instance tokens never write', { types: b.types }, 'Leave write out or null; types.read lists what the token reads')
  const scoped: TypeScope = { read: types.read, write: null }
  const allowedIps = strings(b.allowedIps, 'allowedIps', MAX_IPS)
  for (const e of allowedIps ?? []) if (!parseCidr(e)) throw badRequest(`allowedIps: ${JSON.stringify(e)} is not an IP address or CIDR range`, { allowedIps }, 'Use addresses and ranges such as 203.0.113.7, 10.0.0.0/8 or 2001:db8::/32')
  let rateLimit: number | null = null
  if (b.rateLimit !== undefined && b.rateLimit !== null) {
    if (typeof b.rateLimit !== 'number' || !Number.isInteger(b.rateLimit) || b.rateLimit < 1 || b.rateLimit > 100_000) throw badRequest('rateLimit must be an integer from 1 to 100000 requests per minute, or null', { rateLimit: b.rateLimit })
    rateLimit = b.rateLimit
  }
  return { label, description, scope, expiresAt: new Date(now + days * 864e5).toISOString(), organizations, types: scoped, allowedIps, rateLimit }
}

// ---------------------------------------------------------------- IP allowlist
/** An IP address or CIDR range as [address, prefix length, family], or null when it is neither. */
export function parseCidr(entry: string): [string, number, 'ipv4' | 'ipv6'] | null {
  const [addr, bits, ...rest] = entry.trim().split('/')
  if (rest.length) return null
  const fam = isIP(addr)
  if (!fam) return null
  const max = fam === 4 ? 32 : 128
  const n = bits === undefined ? max : /^\d{1,3}$/.test(bits) ? Number(bits) : NaN
  if (!Number.isInteger(n) || n < 0 || n > max) return null
  return [addr, n, fam === 4 ? 'ipv4' : 'ipv6']
}

/** An address as the allowlist compares it: IPv4-mapped IPv6 as IPv4; in-process requests (no socket) as 127.0.0.1. */
function normalizeIp(ip: string): string {
  if (ip === 'local') return '127.0.0.1'
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  return m ? m[1] : ip
}

/** May the token be used from `ip`? Tokens without an allowlist may be used from anywhere. */
export function ipAllowed(t: Pick<InstanceToken, 'allowedIps'>, ip: string): boolean {
  if (!t.allowedIps?.length) return true
  const addr = normalizeIp(ip)
  const fam = isIP(addr)
  if (!fam) return false
  const bl = new BlockList()
  for (const e of t.allowedIps) {
    const c = parseCidr(e)
    if (c) bl.addSubnet(c[0], c[1], c[2])
  }
  return bl.check(addr, fam === 4 ? 'ipv4' : 'ipv6')
}

// ---------------------------------------------------------------- reach
/** Does the token reach this organization (its narrowing)? */
export const instanceTokenReaches = (t: Pick<InstanceToken, 'organizations'>, organizationId: string | null | undefined): boolean =>
  !t.organizations || (!!organizationId && t.organizations.includes(organizationId))

/**
 * The per-project view of a `read` token: a read token of that project (content:read, every dataset, drafts too, the
 * private types it was granted). It holds no role, so a project's AI roles never give it ai:use. null for other scopes.
 */
export function instanceTokenView(t: InstanceToken, projectId: string, organizationId: string | null): ApiToken | null {
  if (t.scope !== 'read' || !instanceTokenReaches(t, organizationId)) return null
  return {
    id: t.id, projectId, label: t.label, prefix: t.prefix, role: null, permissions: ['content:read'], datasets: null,
    createdBy: t.createdBy, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, rateLimit: t.rateLimit,
    types: { read: t.types.read, write: null }, credential: 'instance', ...(organizationId ? { organizationId } : {}),
  }
}

// ---------------------------------------------------------------- errors (docs/reference/errors.md)
export const ipNotAllowed = () => new SepareError(403, 'ip_not_allowed', 'This instance token may not be used from this address', {
  hint: 'An instance admin can add the address under Server admin › Security › Tokens (the token\'s IP allowlist), or create a token without one',
})

/** The activity actor of an instance token (never its secret). */
export const instanceTokenActor = (t: Pick<InstanceToken, 'id' | 'label'>) => ({ kind: 'token' as const, id: t.id, label: t.label })

const denials = new Map<string, number>()
/**
 * Record a refused use of a known instance token (expired, revoked, outside its IP allowlist) in the activity log:
 * instance_token.denied, at most once a minute per token and reason (a misconfigured client must not flood the log).
 */
export function recordInstanceTokenDenial(app: App, t: InstanceToken, reason: 'expired' | 'revoked' | 'ip_not_allowed', path: string, ip: string | null = null) {
  const key = `${t.id}:${reason}`
  const now = Date.now()
  if ((denials.get(key) ?? 0) > now - 60e3) return
  if (denials.size > 10_000) denials.clear()
  denials.set(key, now)
  try {
    // The request context is not set yet while authenticating: the address is passed on (the activity IP setting applies).
    app.activity.record({ action: 'instance_token.denied', category: 'security', outcome: 'denied', actor: instanceTokenActor(t), ip,
      target: { type: 'instance_token', id: t.id, label: t.label }, details: { reason, scope: t.scope, prefix: t.prefix, path: path.slice(0, 200) } })
  } catch (e) { console.error('[separe activity] instance token denial', (e as Error).message) }
}

/**
 * Long-lived requests (live streams) check their credential again on every ping: is this instance token, or its
 * per-project view, still valid (not revoked or expired, the project still in reach)? Returns the principal or null.
 * Other principals are not this function's business: undefined.
 */
export function recheckInstancePrincipal(app: App, p: Principal, secret: string | null): Principal | null | undefined {
  const id = p.kind === 'instance' ? p.token.id : p.kind === 'token' && p.token.credential === 'instance' ? p.token.id : null
  if (!id) return undefined
  const t = secret ? app.identity.instanceTokens.bySecret(secret) : undefined
  if (!t || t.id !== id || instanceTokenStatus(t) !== 'active') return null
  if (p.kind === 'token' && !instanceTokenView(t, p.token.projectId, app.identity.orgs.ofProject(p.token.projectId) ?? null)) return null
  return p
}

/** TES-528 (TES-498): days a revoked or expired instance token stays in the list before the retention job deletes it. */
export const INSTANCE_TOKEN_RETENTION_DAYS = 90

/** Daily: delete instance tokens revoked or expired more than 90 days ago. The first pass runs two minutes after start. */
export function startInstanceTokenRetention(app: App, intervalMs = 86400e3): () => void {
  return app.jobs.every('instance-token-retention', { intervalMs, firstMs: 120_000, run: () => {
    const ids = app.identity.instanceTokens.purge()
    if (ids.length) app.activity.record({ action: 'instance_token.purged', actor: { kind: 'system', id: null, label: 'Instance token retention' }, target: { type: 'instance', id: 'instance' }, details: { count: ids.length, ids } })
  } })
}

// ---------------------------------------------------------------- store
export class InstanceTokenStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }

  create(input: InstanceTokenInput & { createdBy: string | null }): { token: InstanceToken; secret: string } {
    const id = newId('itk'); const secret = `${INSTANCE_TOKEN_PREFIX}${randomSecret(32)}`
    stmt(this.db, `INSERT INTO instance_tokens (id,label,description,scope,token_hash,token_prefix,organizations,types,allowed_ips,rate_limit,created_by,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.label, input.description, input.scope, sha256(secret), secret.slice(0, 12), json(input.organizations),
      typesJson(input.types), json(input.allowedIps), input.rateLimit, input.createdBy, nowIso(), input.expiresAt)
    return { token: this.get(id)!, secret }
  }
  /** Every token, newest first (revoked and expired ones too: the list shows their status). */
  list(): InstanceToken[] { return (stmt(this.db, 'SELECT * FROM instance_tokens ORDER BY created_at DESC, id DESC').all() as Row[]).map(toToken) }
  get(id: string): InstanceToken | undefined { const r = this.#get('SELECT * FROM instance_tokens WHERE id = ?', id); return r && toToken(r) }
  /** get() through the read cache (access checks of a token's per-project views; frozen). */
  cached(id: string): InstanceToken | undefined { return readCache(this.db).get(`instanceTokenId:${id}`, () => this.get(id), false) }
  /** Revoke at once (the row stays for the list and the activity log). False when unknown or already revoked. */
  revoke(id: string, by: string | null): boolean {
    return Number(stmt(this.db, 'UPDATE instance_tokens SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), by, id).changes) > 0
  }
  /**
   * The token row of a secret (tsi_…), whatever its status (the caller refuses expired and revoked ones and records the
   * attempt). Unknown secrets are not cached.
   */
  bySecret(secret: string): InstanceToken | undefined {
    if (!secret.startsWith(INSTANCE_TOKEN_PREFIX)) return
    const hash = sha256(secret)
    return readCache(this.db).get(`instanceToken:${hash}`, () => { const r = this.#get('SELECT * FROM instance_tokens WHERE token_hash = ?', hash); return r && toToken(r) }, false)
  }
  /**
   * TES-528 (TES-498): delete tokens revoked or expired more than INSTANCE_TOKEN_RETENTION_DAYS ago. Their activity
   * events stay (they name the token by id and label). Returns the ids deleted.
   */
  purge(now = Date.now()): string[] {
    const before = new Date(now - INSTANCE_TOKEN_RETENTION_DAYS * 86400e3).toISOString()
    const ids = (stmt(this.db, 'SELECT id FROM instance_tokens WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?').all(before, before) as { id: string }[]).map((r) => r.id)
    for (const id of ids) { stmt(this.db, 'DELETE FROM instance_tokens WHERE id = ?').run(id); this.#touched.delete(id) }
    return ids
  }
  /** Record a use (at most once a minute per token, or when the address changes; write-behind). `ip` comes masked by the caller. */
  touch(t: InstanceToken, ip: string | null) {
    // The cached row keeps the last_used_at of when it was cached (the column does not drop the cache): remember here.
    const last = this.#touched.get(t.id) ?? (t.lastUsedAt ? { at: Date.parse(t.lastUsedAt), ip: t.lastUsedIp } : null)
    if (last && Date.now() - last.at < 60e3 && last.ip === ip) return
    if (this.#touched.size > 10_000) this.#touched.clear()
    this.#touched.set(t.id, { at: Date.now(), ip })
    runDeferred(this.db, 'UPDATE instance_tokens SET last_used_at = ?, last_used_ip = ? WHERE id = ?', nowIso(), ip, t.id)
  }
  #touched = new Map<string, { at: number; ip: string | null }>()
}

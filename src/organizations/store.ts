// 0.18 (WS-O1): organization persistence. Tables come from 000_baseline.sql (SQLite and Postgres).
// Documented in docs/guides/organizations.md. Access rules live in ./access.ts, routes in
// src/server/routes/organizations.ts.
import { organizationLlmKey } from '../ai/instance.ts' // TES-864
import type { DatabaseSync } from 'node:sqlite'
import { newId, randomSecret, sha256, nowIso } from '../lib/ids.ts'
import { slugify as textSlug } from '../lib/text.ts'
import { stmt, runDeferred, tx } from '../store/sqlite/db.ts'
import { readCache } from '../store/read-cache.ts'
import { instanceSettings } from '../store/settings.ts'
import type { AgentPolicy } from '../store/types.ts'
import { forgetRemoved, noteRemoved } from '../auth/sso/removed.ts' // TES-582
import { HookList, aroundHooks, type AroundHook } from '../lib/hooks.ts' // TES-878

type Row = Record<string, any>

export const ORGANIZATION_ROLES = ['administrator', 'developer', 'member'] as const
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number]
export const isOrganizationRole = (v: unknown): v is OrganizationRole => typeof v === 'string' && (ORGANIZATION_ROLES as readonly string[]).includes(v)
export const ORGANIZATION_TOKEN_ROLES = ['administrator', 'developer'] as const
export type OrganizationTokenRole = (typeof ORGANIZATION_TOKEN_ROLES)[number]

/** Limits set by the superadmin. A missing key means no limit. */
export interface OrganizationQuotas { projects?: number; members?: number; storageBytes?: number; apiRequestsPerMonth?: number }
const QUOTA_KEYS = ['projects', 'members', 'storageBytes', 'apiRequestsPerMonth'] as const
export type QuotaKey = (typeof QUOTA_KEYS)[number]

export interface OrganizationSettings {
  /** TES-517 (B12): the modules and plugins this organization turns off for its projects: { "<name>": false } (src/lib/switches.ts). */
  modules?: Record<string, boolean>
  plugins?: Record<string, boolean>
  /** The organization role a user gets when they join one of its projects without being a member yet ("none" = no role). */
  defaultRole?: OrganizationRole | 'none'
  /** TES-446: false turns off personal agent access (personal agent tokens, OAuth connections) to the organization's projects. Default true. */
  personalAgentAccess?: boolean
  /** TES-777: the assistant's personas of this organization: its own, what it turns off, its default (src/ai/personas.ts). */
  personas?: { list?: unknown[]; enabled?: Record<string, boolean>; default?: string }
  /** TES-944: the built-in AI instructions this organization turns off for its projects (src/ai/writing-style.ts). */
  builtInInstructions?: Record<string, boolean>
  /** TES-890: the approval rules of the organization; they add to the server's and hold in all its projects (src/inbox/rules.ts). */
  approvals?: import('../inbox/rules.ts').ApprovalSettings
  /** TES-830: the organization's brand (src/branding/brand.ts); its projects fall back to it. */
  brand?: import('../branding/brand.ts').StoredBrand
  /** TES-817 (K3): the organization dashboard as its administrators arranged it (src/dashboards/definition.ts). */
  dashboard?: import('../dashboards/definition.ts').StoredDashboard | null
  /** TES-817 (K3): the dashboards the organization saved as templates (src/dashboards/saved-templates.ts). */
  dashboardTemplates?: import('../dashboards/saved-templates.ts').SavedDashboardTemplate[]
}

export interface Organization {
  id: string
  name: string
  slug: string
  createdAt: string
  updatedAt: string
  suspendedAt: string | null
  quotas: OrganizationQuotas
  settings: OrganizationSettings
}

interface OrganizationMember { userId: string; email: string; name: string; role: OrganizationRole; status: string; joinedAt: string; isInstanceAdmin: boolean; /** TES-835 */ twoFactor: boolean }

/** An organization token (tsg_…): the agents' master token for one organization. */
export interface OrganizationToken {
  id: string
  organizationId: string
  label: string
  role: OrganizationTokenRole
  prefix: string
  createdBy: string | null
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
  /** 0.20 (WS-V, R-05): which MCP tools wait for a person ({ requireApproval: [...] }); null = none. Like project tokens. */
  agentPolicy: AgentPolicy | null
  /** TES-532: requests per minute (REST and MCP); null = unlimited. Like project and instance tokens. */
  rateLimit: number | null
  /**
   * TES-819: never stored. An organization digest's channel copy is rendered as this read-only audience: in every
   * project of the organization, this role (below admin) in its public datasets, without private types (orgTokenView).
   */
  audience?: 'viewer' | 'contributor' | 'editor' | 'developer'
}

export const DEFAULT_ORGANIZATION_ID = 'org_default'
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

const parse = <T>(v: unknown, d: T): T => { try { return typeof v === 'string' && v ? JSON.parse(v) as T : d } catch { return d } }
const toOrg = (r: Row): Organization => ({
  id: r.id, name: r.name, slug: r.slug, createdAt: r.created_at, updatedAt: r.updated_at, suspendedAt: r.suspended_at ?? null,
  quotas: parse<OrganizationQuotas>(r.quotas, {}), settings: parse<OrganizationSettings>(r.settings, {}),
})
const toToken = (r: Row): OrganizationToken => ({
  id: r.id, organizationId: r.organization_id, label: r.label, role: r.role, prefix: r.token_prefix, createdBy: r.created_by ?? null,
  createdAt: r.created_at, expiresAt: r.expires_at ?? null, lastUsedAt: r.last_used_at ?? null,
  agentPolicy: parse<AgentPolicy | null>(r.agent_policy, null),
  rateLimit: r.rate_limit === null || r.rate_limit === undefined ? null : Number(r.rate_limit),
})

/** An organization's slug from its name: lowercase letters, digits and dashes, up to 64 characters. */
export const slugify = (name: string): string => textSlug(name, 64) || 'organization'

const policyColumn = (p: AgentPolicy | null | undefined) => (p && p.requireApproval.length ? JSON.stringify({ requireApproval: p.requireApproval }) : null)

/** "YYYY-MM" of a date (UTC). */
export const monthOf = (d = new Date()) => d.toISOString().slice(0, 7)

/**
 * The organization role a user gets when they join a project of the organization without an organization role yet
 * (project invitations, members added to a project). Users who already have a role keep it. Called by the stores that
 * write memberships, so every path keeps "project member ⇒ organization member" (unless defaultRole is "none").
 */
export function joinOrganizationOfProject(db: DatabaseSync, projectId: string, userId: string): void {
  const r = stmt(db, 'SELECT o.id, o.settings FROM projects p JOIN organizations o ON o.id = p.organization_id WHERE p.id = ?').get(projectId) as Row | undefined
  if (!r) return
  const role = parse<OrganizationSettings>(r.settings, {}).defaultRole ?? 'member'
  if (role === 'none') return
  // TES-350: the instance admin (superadmin) already has every organization; creating or joining a project there does
  // not make them a member, or the Studio would list them by that role and the organization would count as "their own".
  if ((stmt(db, 'SELECT is_instance_admin FROM users WHERE id = ?').get(userId) as Row | undefined)?.is_instance_admin) return
  // WS-O3 (O3-14): joining through a project never makes anyone administrator (a stored "administrator" from 0.18.0 counts as developer).
  const granted = role === 'administrator' ? 'developer' : isOrganizationRole(role) ? role : 'member'
  stmt(db, 'INSERT INTO organization_members (organization_id, user_id, role, created_at) VALUES (?,?,?,?) ON CONFLICT (organization_id, user_id) DO NOTHING')
    .run(r.id, userId, granted, nowIso())
  forgetRemoved(db, r.id, userId) // TES-582: added to a project again
}

export class OrganizationStore {
  db: DatabaseSync
  /** TES-878: what goes with a deleted organization besides its rows (brand files): before the delete, and what runs after it. */
  readonly deletion = new HookList<AroundHook<[id: string]>>()
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return stmt(this.db, sql).run(...p) }
  get #cache() { return readCache(this.db) }

  // ---------------------------------------------------------------- organizations
  /** Cached (read on every project access check); frozen. */
  get(id: string): Organization | undefined {
    return this.#cache.get(`org:${id}`, () => { const r = this.#get('SELECT * FROM organizations WHERE id = ?', id); return r && toOrg(r) }, false)
  }
  bySlug(slug: string): Organization | undefined { const r = this.#get('SELECT * FROM organizations WHERE slug = ?', slug); return r && toOrg(r) }
  list(): Organization[] { return this.#cache.get('orgs', () => this.#all('SELECT * FROM organizations ORDER BY created_at, id').map(toOrg)) }
  count(): number { return this.list().length }

  create(input: { name: string; slug: string; quotas?: OrganizationQuotas; settings?: OrganizationSettings; id?: string }): Organization {
    const id = input.id ?? newId('org'); const now = nowIso()
    this.#run('INSERT INTO organizations (id,name,slug,quotas,settings,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, input.name, input.slug, JSON.stringify(input.quotas ?? {}), JSON.stringify(input.settings ?? {}), now, now)
    return this.get(id)!
  }
  update(id: string, patch: { name?: string; slug?: string; quotas?: OrganizationQuotas; settings?: OrganizationSettings; suspended?: { at: string | null; by: string | null } }) {
    const cur = this.get(id)
    if (!cur) return
    this.#run('UPDATE organizations SET name = ?, slug = ?, quotas = ?, settings = ?, updated_at = ? WHERE id = ?', patch.name ?? cur.name, patch.slug ?? cur.slug,
      JSON.stringify(patch.quotas ?? cur.quotas), JSON.stringify(patch.settings ?? cur.settings), nowIso(), id)
    if (patch.suspended) this.#run('UPDATE organizations SET suspended_at = ?, suspended_by = ? WHERE id = ?', patch.suspended.at, patch.suspended.by, id)
  }
  delete(id: string) {
    aroundHooks(this.deletion, [id], () => {
      this.#run('DELETE FROM organizations WHERE id = ?', id)
      const prefix = `notice:quota:${id}:`
      this.#run('DELETE FROM meta WHERE substr(key, 1, ?) = ?', prefix.length, prefix) // TES-530: its open quota episodes (no LIKE: ids may hold _)
      this.#run('DELETE FROM meta WHERE key = ?', organizationLlmKey(id)) // TES-864: its AI connections and their keys
    })
  }

  /** The organization of a live project (cached through the project row). TES-925: null for one in the trash, as for an unknown one; so for every read below. */
  ofProject(projectId: string): string | null {
    return this.#cache.get(`orgOf:${projectId}`, () => (this.#get('SELECT organization_id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)?.organization_id as string | undefined) ?? null)
  }
  projectIds(organizationId: string): string[] {
    return this.#cache.get(`orgProjects:${organizationId}`, () => this.#all('SELECT id FROM projects WHERE organization_id = ? AND deleted_at IS NULL ORDER BY created_at', organizationId).map((r) => r.id as string))
  }
  projectCount(organizationId: string): number { return this.projectIds(organizationId).length }
  setProjectOrganization(projectId: string, organizationId: string) { this.#run('UPDATE projects SET organization_id = ?, updated_at = ? WHERE id = ?', organizationId, nowIso(), projectId) }

  /**
   * Startup, once on a new database: name the default organization the baseline creates after the instance (SEPARE_PUBLIC_URL's
   * host, or "Default" on localhost) unless someone renamed it already.
   */
  adoptInstanceName(publicUrl: string) {
    try {
      const settings = instanceSettings(this.db)
      if (settings.raw('organizations.default_name') === undefined) return
      let host = ''
      try { host = new URL(publicUrl).hostname } catch { /* keep Default */ }
      const name = host && !/^(localhost|127\.[\d.]+|\[?::1\]?)$/.test(host) ? host : 'Default'
      tx(this.db, () => {
        const org = this.get(DEFAULT_ORGANIZATION_ID)
        if (org && org.name === 'Default' && name !== 'Default') {
          const slug = slugify(name)
          this.#run('UPDATE organizations SET name = ?, slug = ?, updated_at = ? WHERE id = ?', name, this.bySlug(slug) ? org.slug : slug, nowIso(), org.id)
        }
        settings.delete('organizations.default_name')
      })
    } catch { /* meta table missing (tests with partial databases): nothing to do */ }
  }

  // ---------------------------------------------------------------- members
  /** A user's role in an organization (cached; read on every project access check). */
  role(organizationId: string, userId: string): OrganizationRole | undefined {
    return this.#cache.get(`orgRole:${organizationId}:${userId}`, () => this.#get('SELECT role FROM organization_members WHERE organization_id = ? AND user_id = ?', organizationId, userId)?.role as OrganizationRole | undefined)
  }
  members(organizationId: string): OrganizationMember[] {
    return this.#all(`SELECT m.role, m.created_at AS joined_at, u.id, u.email, u.name, u.status, u.is_instance_admin, (t.enabled_at IS NOT NULL) AS two_factor FROM organization_members m JOIN users u ON u.id = m.user_id
      LEFT JOIN user_totp t ON t.user_id = u.id WHERE m.organization_id = ? ORDER BY m.created_at, u.email`, organizationId)
      .map((r) => ({ userId: r.id, email: r.email, name: r.name, role: r.role, status: r.status, joinedAt: r.joined_at, isInstanceAdmin: !!r.is_instance_admin, twoFactor: !!r.two_factor }))
  }
  /** TES-507: cached (organization_members is a table of the read cache); the list of organizations asks once per organization. */
  memberCount(organizationId: string): number {
    return this.#cache.get(`orgMemberCount:${organizationId}`, () => Number((this.#get('SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ?', organizationId) as Row).n))
  }
  administratorCount(organizationId: string): number {
    return Number((this.#get("SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ? AND role = 'administrator'", organizationId) as Row).n)
  }
  setMember(organizationId: string, userId: string, role: OrganizationRole) {
    // TES-846: role_since, when the role changes (a two-factor policy of some roles counts from then).
    this.#run(`INSERT INTO organization_members (organization_id,user_id,role,created_at) VALUES (?,?,?,?) ON CONFLICT (organization_id,user_id) DO UPDATE SET role = excluded.role,
      role_since = CASE WHEN organization_members.role <> excluded.role THEN excluded.created_at ELSE organization_members.role_since END`,
      organizationId, userId, role, nowIso())
    forgetRemoved(this.db, organizationId, userId) // TES-582
  }
  /** Remove a member and their memberships in the organization's projects (those in the trash too: a restore never brings back access that was taken away); returns how many project memberships went. */
  removeMember(organizationId: string, userId: string): number {
    return tx(this.db, () => {
      noteRemoved(this.db, organizationId, userId) // TES-582: single sign-on does not bring them back
      const n = Number(this.#run('DELETE FROM memberships WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE organization_id = ?)', userId, organizationId).changes)
      this.#run('DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?', organizationId, userId)
      return n
    })
  }
  /** Organizations a user belongs to, with their role (null = only through project memberships). */
  forUser(userId: string): { organization: Organization; role: OrganizationRole | null }[] {
    const rows = this.#all(`SELECT o.*, m.role AS member_role FROM organizations o LEFT JOIN organization_members m ON m.organization_id = o.id AND m.user_id = ?
      WHERE m.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM memberships pm JOIN projects p ON p.id = pm.project_id WHERE pm.user_id = ? AND p.organization_id = o.id AND p.deleted_at IS NULL)
      ORDER BY o.created_at, o.id`, userId, userId)
    return rows.map((r) => ({ organization: toOrg(r), role: (r.member_role ?? null) as OrganizationRole | null }))
  }
  /** User ids that share at least one project of the organization with `userId` (plus the user). */
  peers(organizationId: string, userId: string): Set<string> {
    const rows = this.#all(`SELECT DISTINCT b.user_id FROM memberships a JOIN memberships b ON b.project_id = a.project_id JOIN projects p ON p.id = a.project_id
      WHERE a.user_id = ? AND p.organization_id = ? AND p.deleted_at IS NULL`, userId, organizationId)
    return new Set([userId, ...rows.map((r) => r.user_id as string)])
  }
  /** Project ids of the organization the user is a member of. */
  memberProjectIds(organizationId: string, userId: string): string[] {
    return this.#all('SELECT p.id FROM memberships m JOIN projects p ON p.id = m.project_id WHERE m.user_id = ? AND p.organization_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at', userId, organizationId).map((r) => r.id as string)
  }
  /** Users of the project who are not members of `organizationId` (a transfer adds them). */
  projectUsersOutside(projectId: string, organizationId: string): string[] {
    return this.#all(`SELECT m.user_id FROM memberships m WHERE m.project_id = ? AND NOT EXISTS
      (SELECT 1 FROM organization_members o WHERE o.organization_id = ? AND o.user_id = m.user_id)`, projectId, organizationId).map((r) => r.user_id as string)
  }

  // ---------------------------------------------------------------- tokens
  createToken(input: { organizationId: string; label: string; role: OrganizationTokenRole; createdBy: string | null; expiresAt?: string | null; agentPolicy?: AgentPolicy | null; rateLimit?: number | null }): { token: OrganizationToken; secret: string } {
    const id = newId('otk'); const secret = `tsg_${randomSecret(32)}`
    this.#run('INSERT INTO organization_tokens (id,organization_id,label,role,token_hash,token_prefix,created_by,created_at,expires_at,agent_policy,rate_limit) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, input.organizationId, input.label.slice(0, 200), input.role, sha256(secret), secret.slice(0, 12), input.createdBy, nowIso(), input.expiresAt ?? null, policyColumn(input.agentPolicy), input.rateLimit ?? null)
    return { token: this.token(input.organizationId, id)!, secret }
  }
  /**
   * 0.20 (WS-V, R-05): set or clear (null, or an empty requireApproval) a token's agent policy; TES-532: its rate limit
   * (null = unlimited). A key left out keeps its value.
   */
  updateToken(organizationId: string, id: string, patch: { policy?: AgentPolicy | null; rateLimit?: number | null }): boolean {
    const cur = this.token(organizationId, id)
    if (!cur) return false
    const policy = patch.policy !== undefined ? patch.policy : cur.agentPolicy
    const rate = patch.rateLimit !== undefined ? patch.rateLimit : cur.rateLimit
    return Number(this.#run('UPDATE organization_tokens SET agent_policy = ?, rate_limit = ? WHERE organization_id = ? AND id = ?', policyColumn(policy), rate, organizationId, id).changes) > 0
  }
  tokens(organizationId: string): OrganizationToken[] { return this.#all('SELECT * FROM organization_tokens WHERE organization_id = ? ORDER BY created_at', organizationId).map(toToken) }
  token(organizationId: string, id: string): OrganizationToken | undefined { const r = this.#get('SELECT * FROM organization_tokens WHERE organization_id = ? AND id = ?', organizationId, id); return r && toToken(r) }
  deleteToken(organizationId: string, id: string): boolean { return Number(this.#run('DELETE FROM organization_tokens WHERE organization_id = ? AND id = ?', organizationId, id).changes) > 0 }
  /** A token by its secret (tsg_…); expired tokens and unknown secrets are not cached. */
  tokenBySecret(secret: string): OrganizationToken | undefined {
    if (!secret.startsWith('tsg_')) return
    const hash = sha256(secret)
    const r = this.#cache.get(`orgToken:${hash}`, () => { const r = this.#get('SELECT * FROM organization_tokens WHERE token_hash = ?', hash); return r && toToken(r) }, false)
    if (!r || (r.expiresAt && r.expiresAt < nowIso())) return
    if (!r.lastUsedAt || Date.now() - Date.parse(r.lastUsedAt) > 60e3) {
      runDeferred(this.db, 'UPDATE organization_tokens SET last_used_at = ? WHERE id = ?', nowIso(), r.id)
      this.#cache.delete(`orgToken:${hash}`) // TES-680: the stamp drops this entry only (src/store/read-cache.ts)
    }
    return r
  }

  // ---------------------------------------------------------------- storage (0.20, WS-V, R-06)
  /**
   * The organization's asset documents as stored (fresh from the database, so other processes' commits count too):
   * project, dataset, document id, asset id, size and (TES-587) whether it is a private asset (form uploads, files of
   * private documents). src/organizations/usage.ts counts each asset once per project.
   */
  assetRows(organizationId: string): { projectId: string; datasetId: string; id: string; assetId: string | null; size: number; private: boolean }[] {
    const out: { projectId: string; datasetId: string; id: string; assetId: string | null; size: number; private: boolean }[] = []
    for (const r of this.#all(`SELECT s.project_id AS pid, s.id AS dsid, d.id AS id, d.type AS type, d.doc AS doc FROM documents d JOIN datasets s ON s.id = d.dataset_id
      JOIN projects p ON p.id = s.project_id WHERE p.organization_id = ? AND p.deleted_at IS NULL AND d.type LIKE 'separe.%Asset'`, organizationId)) {
      if (!String(r.type).startsWith('separe.') || !String(r.type).endsWith('Asset')) continue // LIKE is case-insensitive on Postgres
      const doc = parse<Record<string, unknown>>(r.doc, {})
      out.push({ projectId: r.pid, datasetId: String(r.dsid), id: r.id, assetId: typeof doc.assetId === 'string' ? doc.assetId : null, size: typeof doc.size === 'number' && Number.isFinite(doc.size) ? doc.size : 0, private: doc.private === true })
    }
    return out
  }
  /**
   * feat/comment-attachments: the comment files of the organization's projects (sent and pending), each stored file once
   * per project (blobs are content-addressed per project): project, file and size. TES-585: `scope` comments (files of
   * comments on documents) or discussions (files of discussion posts, no dataset; a file a comment also uses counts once,
   * under comments).
   */
  commentFileRows(organizationId: string, scope: 'comments' | 'discussions' = 'comments'): { projectId: string; file: string; size: number }[] {
    const where = scope === 'comments' ? 'a.dataset_id IS NOT NULL'
      : 'a.dataset_id IS NULL AND NOT EXISTS (SELECT 1 FROM comment_attachments b WHERE b.project_id = a.project_id AND b.file = a.file AND b.dataset_id IS NOT NULL)'
    return this.#all(`SELECT a.project_id AS pid, a.file AS file, MAX(a.size) AS size FROM comment_attachments a JOIN projects p ON p.id = a.project_id
      WHERE p.organization_id = ? AND p.deleted_at IS NULL AND ${where} GROUP BY a.project_id, a.file`, organizationId).map((r) => ({ projectId: String(r.pid), file: String(r.file), size: Number(r.size ?? 0) }))
  }
  /**
   * TES-925: the bytes the files of a project in the trash still take (each file once), which assetRows() and
   * commentFileRows() leave out: they count in no usage and no quota.
   */
  trashedFileBytes(projectId: string): number {
    const files = new Map<string, number>()
    for (const r of this.#all(`SELECT d.id AS id, d.type AS type, d.doc AS doc FROM documents d JOIN datasets s ON s.id = d.dataset_id WHERE s.project_id = ? AND d.type LIKE 'separe.%Asset'`, projectId)) {
      if (!String(r.type).endsWith('Asset')) continue
      const doc = parse<Record<string, unknown>>(r.doc, {})
      if (typeof doc.size === 'number' && Number.isFinite(doc.size)) files.set(`${doc.private === true}:${doc.assetId ?? r.id}`, doc.size)
    }
    for (const r of this.#all('SELECT file, MAX(size) AS size FROM comment_attachments WHERE project_id = ? GROUP BY file', projectId)) files.set(`comment:${r.file}`, Number(r.size ?? 0))
    return [...files.values()].reduce((a, b) => a + b, 0)
  }
  /** Bytes reserved by uploads in flight (expired reservations do not count). */
  reservedStorage(organizationId: string, now = nowIso()): number {
    return Number(this.#get('SELECT COALESCE(SUM(bytes), 0) AS n FROM organization_storage_reservations WHERE organization_id = ? AND expires_at > ?', organizationId, now)?.n ?? 0)
  }
  addStorageReservation(organizationId: string, bytes: number, ttlMs: number): string {
    const id = newId('srv'); const now = Date.now()
    this.#run('INSERT INTO organization_storage_reservations (id, organization_id, bytes, created_at, expires_at) VALUES (?,?,?,?,?)',
      id, organizationId, bytes, new Date(now).toISOString(), new Date(now + ttlMs).toISOString())
    return id
  }
  removeStorageReservation(id: string) { this.#run('DELETE FROM organization_storage_reservations WHERE id = ?', id) }
  pruneStorageReservations(now = nowIso()) { this.#run('DELETE FROM organization_storage_reservations WHERE expires_at <= ?', now) }
  /** Run `fn` in a write transaction (BEGIN IMMEDIATE: one writer at a time, across processes too; an advisory lock on Postgres). */
  transaction<T>(fn: () => T): T { return this.db.isTransaction ? fn() : tx(this.db, fn) }

  // ---------------------------------------------------------------- usage
  apiRequests(organizationId: string, month = monthOf()): number {
    return Number(this.#get('SELECT api_requests FROM organization_usage WHERE organization_id = ? AND month = ?', organizationId, month)?.api_requests ?? 0)
  }
  /** Add counted requests (write-behind; the in-memory counter in ./usage.ts batches them). */
  /** TES-831: the stored API requests per month from `fromMonth` (YYYY-MM) on, oldest first; months without requests are absent. */
  apiRequestsSince(organizationId: string, fromMonth: string): { month: string; requests: number }[] {
    return this.#all('SELECT month, api_requests FROM organization_usage WHERE organization_id = ? AND month >= ? ORDER BY month', organizationId, fromMonth)
      .map((r) => ({ month: r.month as string, requests: Number(r.api_requests) }))
  }
  addApiRequests(organizationId: string, month: string, n: number) {
    runDeferred(this.db, 'INSERT INTO organization_usage (organization_id, month, api_requests) VALUES (?,?,?) ON CONFLICT (organization_id, month) DO UPDATE SET api_requests = organization_usage.api_requests + excluded.api_requests',
      organizationId, month, n)
  }
}

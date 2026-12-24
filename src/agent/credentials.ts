// WS-O (TES-201..203): user-level agent credentials (personal access tokens, multi-project OAuth grants), agent
// policies of project tokens and approval requests. SQLite persistence (000_baseline.sql).
import type { DatabaseSync } from 'node:sqlite'
import type { AgentPolicy, Permission, TypeScope, WriteScope } from '../store/types.ts'
import { writeScopeFromJson, writeScopeJson } from '../auth/write-scope.ts' // TES-583
import { cappedPermissions, typesFromJson, typesJson, TOKEN_TYPES } from '../auth/permissions.ts' // C15
import { newId, nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { storedPolicy, isEmptyPolicy } from '../mcp/policy.ts'
import { runDeferred } from '../store/sqlite/db.ts' // WS-X

type Row = Record<string, any>

/**
 * TES-446: where a user-level credential reaches. `all`: every organization of its user, now and later; `organizations`:
 * only the organizations it has an active part for; `instance`: an instance admin's credential (every project and the
 * instance tools).
 */
export type CredentialScope = 'all' | 'organizations' | 'instance'

/**
 * TES-446: one organization's part of a credential. For the scopes `all` and `instance` an organization without a part
 * is reached in full; a part narrows it (projects, permission cap) or records that the organization revoked it.
 */
export interface OrganizationPart {
  organizationId: string
  /** Project ids in this organization; null = every project of the user there, including later ones. */
  projects: string[] | null
  /** At most these permissions in this organization (on top of the credential's own cap); null = no extra cap. */
  permissions: Permission[] | null
  createdAt: string
  /** Set when an administrator of the organization revoked this connection there. */
  revokedAt: string | null
  revokedBy: string | null
}

/** TES-446: the input form of an organization part (validated by the caller). */
export interface PartInput { organizationId: string; projects?: string[] | null; permissions?: Permission[] | null }

/** A user-level agent credential. null scopes mean "whatever the user has". */
export interface PersonalToken {
  id: string
  userId: string
  /** pat = personal access token (tsu_…); oauth = backs a multi-project OAuth grant (no usable secret) */
  kind: 'pat' | 'oauth'
  label: string
  prefix: string
  permissions: Permission[] | null
  /** TES-583: the permissions as they were granted. `permissions` leaves out what a write scope cannot go with (administration, the schema, automations). */
  granted: Permission[] | null
  /** TES-446: which organizations it reaches (see CredentialScope) and its per-organization parts. */
  scope: CredentialScope
  organizations: OrganizationPart[]
  /** Dataset names in every project without a projectDatasets entry ("*" of the input map); null = every dataset the user can use. */
  datasets: string[] | null
  /** WS-G (TES-206): per-project dataset names { projectId: [names] }; a listed project ignores `datasets`. */
  projectDatasets: Record<string, string[]> | null
  /**
   * C15: the document types it reads and writes, within its user's own scope (default: every type without private
   * content; WS-S, TES-217 R-01). read null = everything the user reads, private content included.
   */
  types: TypeScope
  /** TES-583: the documents, fields and languages it may change, within its user's own limits; null = no limit of its own. */
  writeScope: WriteScope | null
  policy: AgentPolicy
  rateLimit: number | null
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
}

/** TES-694: where a held call waits: a project's Tasks, an organization's Approvals, or Server admin › Approvals. */
export type ApprovalScope = 'project' | 'organization' | 'instance'

export interface ApprovalRequest {
  id: string
  /** The project of a project request; null for organization and instance requests (TES-694). */
  projectId: string | null
  /** TES-694: where it waits. */
  scope: ApprovalScope
  /** TES-694: the organization of an organization request (null otherwise). */
  organizationId: string | null
  credential: { kind: 'token' | 'personal'; id: string; label: string }
  userId: string | null
  tool: string
  args: Record<string, unknown>
  summary: string
  status: 'pending' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'expired'
  result: unknown
  decidedBy: string | null
  decidedAt: string | null
  createdAt: string
  expiresAt: string
}

const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v))
const parse = (v: unknown) => (typeof v === 'string' && v ? JSON.parse(v) : null)
/** The stored result of an approval: whole JSON, or a valid stand-in with a preview when it is too long to keep. */
const resultJson = (v: unknown) => {
  const s = JSON.stringify(v ?? null)
  return s.length <= 20_000 ? s : JSON.stringify({ truncated: true, length: s.length, preview: s.slice(0, 2_000) })
}
const toPart = (r: Row): OrganizationPart => ({
  organizationId: r.organization_id, projects: parse(r.projects), permissions: parse(r.permissions), createdAt: r.created_at, revokedAt: r.revoked_at ?? null, revokedBy: r.revoked_by ?? null,
})
const toPersonal = (r: Row, parts: OrganizationPart[]): PersonalToken => { const granted = parse(r.permissions) as Permission[] | null, writeScope = writeScopeFromJson(r.write_scope); return {
  id: r.id, userId: r.user_id, kind: r.kind, label: r.label, prefix: r.token_prefix, permissions: cappedPermissions(granted, writeScope), granted, writeScope,
  scope: (r.org_scope ?? 'organizations') as CredentialScope, organizations: parts, // TES-446
  datasets: parse(r.datasets), projectDatasets: parse(r.project_datasets), types: typesFromJson(r.types, TOKEN_TYPES), policy: storedPolicy(r.agent_policy),
  rateLimit: r.rate_limit ?? null, createdAt: r.created_at, expiresAt: r.expires_at ?? null, lastUsedAt: r.last_used_at ?? null,
} }
const toApproval = (r: Row): ApprovalRequest => ({
  id: r.id, projectId: r.project_id ?? null, scope: (r.scope ?? 'project') as ApprovalScope, organizationId: r.organization_id ?? null, credential: { kind: r.credential_kind, id: r.credential_id, label: r.credential_label }, userId: r.user_id ?? null,
  tool: r.tool, args: JSON.parse(r.args), summary: r.summary, status: r.status, result: parse(r.result), decidedBy: r.decided_by ?? null,
  decidedAt: r.decided_at ?? null, createdAt: r.created_at, expiresAt: r.expires_at,
})

/**
 * WS-O3 (O3-02): a credential with the instance scope (organizationId null) whose user is no longer an instance admin.
 * Only instance admins may hold the instance scope; after a demotion such a credential reaches nothing (it would
 * otherwise act in every organization of the user). The user creates a new one scoped to an organization.
 */
export function orphanedInstanceScope(t: Pick<PersonalToken, 'scope'>, user: { isInstanceAdmin?: boolean }): boolean {
  return t.scope === 'instance' && !user.isInstanceAdmin
}
export const ORPHANED_SCOPE_HINT = 'This agent credential has the instance scope, which only instance admins hold. Create a new one for your organizations (Account › Connections, POST /v1/auth/agent-tokens { "organizations": "*" }), or reconnect the OAuth app'

/** WS-G (TES-206): the dataset names a personal credential is limited to in one project (null = no limit of its own). */
export function datasetScope(t: Pick<PersonalToken, 'datasets' | 'projectDatasets'>, projectId: string): string[] | null {
  return t.projectDatasets?.[projectId] ?? t.datasets
}
const mapOrNull = (m: Record<string, string[]> | null | undefined) => (m && Object.keys(m).length ? JSON.stringify(m) : null)

/** Approval requests expire after this many days. */
const APPROVAL_TTL_DAYS = 7

export class CredentialStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  // ---------------------------------------------------------------- personal tokens
  createPersonal(input: {
    userId: string; kind?: 'pat' | 'oauth'; label: string; permissions?: Permission[] | null; datasets?: string[] | null
    projectDatasets?: Record<string, string[]> | null
    types?: TypeScope | null; writeScope?: WriteScope | null; policy?: AgentPolicy | null; rateLimit?: number | null; expiresAt?: string | null
    /** TES-446 */ scope: CredentialScope; organizations?: PartInput[]
  }): { token: PersonalToken; secret: string } {
    const id = newId('pat')
    const kind = input.kind ?? 'pat'
    // OAuth-backed rows get an unguessable secret nobody ever sees (their access tokens are the tso_ ones).
    const secret = kind === 'pat' ? `tsu_${randomSecret(32)}` : `tsu_oauth_${randomSecret(32)}`
    this.db.prepare(`INSERT INTO personal_tokens (id,user_id,kind,label,token_hash,token_prefix,permissions,org_scope,datasets,types,agent_policy,rate_limit,created_at,expires_at,write_scope)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.userId, kind, input.label.slice(0, 120), sha256(secret), secret.slice(0, 12),
      json(input.permissions ?? null), input.scope, json(input.datasets?.length ? input.datasets : null), typesJson(input.types ?? TOKEN_TYPES),
      isEmptyPolicy(input.policy) ? null : json(input.policy), input.rateLimit ?? null, nowIso(), input.expiresAt ?? null, writeScopeJson(input.writeScope))
    if (input.projectDatasets) this.db.prepare('UPDATE personal_tokens SET project_datasets = ? WHERE id = ?').run(mapOrNull(input.projectDatasets), id) // WS-G (TES-206)
    this.setParts(id, input.organizations ?? []) // TES-446
    return { token: this.personal(id)!, secret }
  }

  personal(id: string): PersonalToken | undefined {
    const r = this.db.prepare('SELECT * FROM personal_tokens WHERE id = ?').get(id) as Row | undefined
    return r && toPersonal(r, this.parts(r.id))
  }

  personalForUser(userId: string): PersonalToken[] {
    return (this.db.prepare('SELECT * FROM personal_tokens WHERE user_id = ? ORDER BY created_at DESC').all(userId) as Row[]).map((r) => toPersonal(r, this.parts(r.id)))
  }

  // ---------------------------------------------------------------- TES-446: organization parts
  parts(tokenId: string): OrganizationPart[] {
    return (this.db.prepare('SELECT * FROM personal_token_organizations WHERE token_id = ? ORDER BY created_at, organization_id').all(tokenId) as Row[]).map(toPart)
  }

  /**
   * Replace the active parts of a credential (the user's choice). Parts an organization revoked stay revoked: a user
   * cannot undo an administrator's revocation on the same credential (they connect again instead).
   */
  setParts(tokenId: string, parts: PartInput[]) {
    const revoked = new Set(this.parts(tokenId).filter((p) => p.revokedAt).map((p) => p.organizationId))
    this.db.prepare('DELETE FROM personal_token_organizations WHERE token_id = ? AND revoked_at IS NULL').run(tokenId)
    const now = nowIso()
    for (const p of parts) {
      if (revoked.has(p.organizationId)) continue
      this.db.prepare('INSERT INTO personal_token_organizations (token_id,organization_id,projects,permissions,created_at) VALUES (?,?,?,?,?)')
        .run(tokenId, p.organizationId, json(p.projects?.length ? p.projects : null), json(p.permissions?.length ? p.permissions : null), now)
    }
  }

  /** An organization administrator revokes a credential's part in their organization (a row is added for the scopes all and instance). */
  revokePart(tokenId: string, organizationId: string, by: string | null): boolean {
    const now = nowIso()
    const r = this.db.prepare('UPDATE personal_token_organizations SET revoked_at = ?, revoked_by = ? WHERE token_id = ? AND organization_id = ? AND revoked_at IS NULL').run(now, by, tokenId, organizationId)
    if (Number(r.changes) > 0) return true
    if (this.parts(tokenId).some((p) => p.organizationId === organizationId)) return false // already revoked
    this.db.prepare('INSERT INTO personal_token_organizations (token_id,organization_id,created_at,revoked_at,revoked_by) VALUES (?,?,?,?,?)').run(tokenId, organizationId, now, now, by)
    return true
  }

  /** Candidates for an organization's view: credentials with a part there, and the all/instance-scope credentials of these users. */
  personalReaching(organizationId: string, userIds: Set<string>): PersonalToken[] {
    const rows = this.db.prepare(`SELECT * FROM personal_tokens WHERE id IN (SELECT token_id FROM personal_token_organizations WHERE organization_id = ?)
      OR org_scope IN ('all', 'instance') ORDER BY created_at DESC`).all(organizationId) as Row[]
    const listed = new Set((this.db.prepare('SELECT token_id FROM personal_token_organizations WHERE organization_id = ?').all(organizationId) as Row[]).map((r) => r.token_id as string))
    return rows.filter((r) => listed.has(r.id) || userIds.has(r.user_id)).map((r) => toPersonal(r, this.parts(r.id)))
  }

  /** A personal access token by its secret (tsu_…); OAuth-backed rows never authenticate by secret. */
  personalBySecret(secret: string): PersonalToken | undefined {
    if (!secret.startsWith('tsu_') || secret.startsWith('tsu_oauth_')) return
    const r = this.db.prepare("SELECT * FROM personal_tokens WHERE token_hash = ? AND kind = 'pat'").get(sha256(secret)) as Row | undefined
    if (!r || (r.expires_at && r.expires_at < nowIso())) return
    this.touchPersonal(r.id, r.last_used_at)
    return toPersonal(r, this.parts(r.id))
  }

  touchPersonal(id: string, last?: string | null) {
    if (!last || Date.now() - Date.parse(last) > 60e3) runDeferred(this.db, 'UPDATE personal_tokens SET last_used_at = ? WHERE id = ?', nowIso(), id) // WS-X: write-behind
  }

  updatePersonal(id: string, patch: Partial<Pick<PersonalToken, 'label' | 'permissions' | 'scope' | 'datasets' | 'projectDatasets' | 'types' | 'writeScope' | 'policy' | 'rateLimit' | 'expiresAt'>> & { organizations?: PartInput[] }) {
    const cur = this.personal(id)
    if (!cur) return undefined
    const { organizations, ...rest } = patch
    const n = { ...cur, permissions: cur.granted, ...rest } // stored as granted, whatever the write scope leaves out now
    this.db.prepare(`UPDATE personal_tokens SET label = ?, permissions = ?, org_scope = ?, datasets = ?, types = ?, agent_policy = ?, rate_limit = ?, expires_at = ?, write_scope = ? WHERE id = ?`)
      .run(n.label.slice(0, 120), json(n.permissions), n.scope, json(n.datasets?.length ? n.datasets : null), typesJson(n.types),
        isEmptyPolicy(n.policy) ? null : json(n.policy), n.rateLimit ?? null, n.expiresAt ?? null, writeScopeJson(n.writeScope), id)
    this.db.prepare('UPDATE personal_tokens SET project_datasets = ? WHERE id = ?').run(mapOrNull(n.projectDatasets), id) // WS-G (TES-206)
    if (organizations) this.setParts(id, organizations) // TES-446
    return this.personal(id)
  }

  /** A project created by a credential limited to some projects joins its scope (TES-446: the part of its organization). */
  addProject(id: string, projectId: string, organizationId: string) {
    const part = this.parts(id).find((p) => p.organizationId === organizationId)
    if (!part || part.revokedAt || !part.projects || part.projects.includes(projectId)) return
    this.db.prepare('UPDATE personal_token_organizations SET projects = ? WHERE token_id = ? AND organization_id = ?').run(JSON.stringify([...part.projects, projectId]), id, organizationId)
  }

  deletePersonal(userId: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM personal_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes) > 0
  }

  // ---------------------------------------------------------------- project token policies
  setTokenPolicy(projectId: string, tokenId: string, policy: AgentPolicy | null): boolean {
    const r = this.db.prepare('UPDATE api_tokens SET agent_policy = ? WHERE project_id = ? AND id = ?').run(isEmptyPolicy(policy) ? null : JSON.stringify(policy), projectId, tokenId)
    return Number(r.changes) > 0
  }

  // ---------------------------------------------------------------- approval requests
  /**
   * A held call. A project request names its project; TES-694: an organization request (`scope: 'organization'`) its
   * organization and no project, an instance request (`scope: 'instance'`) neither.
   */
  createApproval(a: { projectId: string | null; scope?: ApprovalScope; organizationId?: string | null; credential: ApprovalRequest['credential']; userId: string | null; tool: string; args: Record<string, unknown>; summary: string }): ApprovalRequest {
    const id = newId('apr')
    const now = new Date()
    const scope: ApprovalScope = a.scope ?? 'project'
    this.db.prepare(`INSERT INTO agent_approvals (id,project_id,scope,organization_id,credential_kind,credential_id,credential_label,user_id,tool,args,summary,status,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(id, scope === 'project' ? a.projectId : null, scope, scope === 'organization' ? a.organizationId ?? null : null,
      a.credential.kind, a.credential.id, a.credential.label.slice(0, 120), a.userId, a.tool,
      JSON.stringify(a.args), a.summary.slice(0, 500), now.toISOString(), new Date(now.getTime() + APPROVAL_TTL_DAYS * 864e5).toISOString())
    return this.approval(id)!
  }

  approval(id: string): ApprovalRequest | undefined {
    this.#expire()
    const r = this.db.prepare('SELECT * FROM agent_approvals WHERE id = ?').get(id) as Row | undefined
    return r && toApproval(r)
  }

  approvals(projectId: string, opts: { status?: string; credentialId?: string; limit?: number } = {}): ApprovalRequest[] {
    this.#expire()
    const where = ['project_id = ?']
    const params: (string | number)[] = [projectId]
    if (opts.status) { where.push('status = ?'); params.push(opts.status) }
    if (opts.credentialId) { where.push('credential_id = ?'); params.push(opts.credentialId) }
    params.push(Math.min(Math.max(opts.limit ?? 50, 1), 200))
    return (this.db.prepare(`SELECT * FROM agent_approvals WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`).all(...params) as Row[]).map(toApproval)
  }

  /**
   * TES-694: the requests that wait outside projects, newest first. `organizationId`: one organization's; null: the
   * instance's; undefined: both levels (an agent's own requests, with `credentialId`). `statuses` narrows them.
   */
  approvalsOutside(opts: { organizationId?: string | null; statuses?: ApprovalRequest['status'][]; credentialId?: string; limit?: number } = {}): ApprovalRequest[] {
    this.#expire()
    const where = ['project_id IS NULL']
    const params: (string | number)[] = []
    if (opts.organizationId) { where.push("scope = 'organization'", 'organization_id = ?'); params.push(opts.organizationId) }
    else if (opts.organizationId === null) where.push("scope = 'instance'")
    if (opts.statuses?.length) { where.push(`status IN (${opts.statuses.map(() => '?').join(',')})`); params.push(...opts.statuses) }
    if (opts.credentialId) { where.push('credential_id = ?'); params.push(opts.credentialId) }
    params.push(Math.min(Math.max(opts.limit ?? 50, 1), 200))
    return (this.db.prepare(`SELECT * FROM agent_approvals WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`).all(...params) as Row[]).map(toApproval)
  }

  pendingCount(projectId: string): number {
    this.#expire()
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_approvals WHERE project_id = ? AND status = 'pending'").get(projectId) as Row).n
  }

  /** Move a pending request to its final state; false when it was no longer pending (double click, race). */
  decide(id: string, status: Exclude<ApprovalRequest['status'], 'pending'>, by: string | null, result?: unknown): boolean {
    const r = this.db.prepare("UPDATE agent_approvals SET status = ?, decided_by = ?, decided_at = ?, result = ? WHERE id = ? AND status = 'pending'")
      .run(status, by, nowIso(), result === undefined ? null : resultJson(result), id)
    return Number(r.changes) > 0
  }

  /** Record the outcome of an approved call (the status was already claimed by decide()). */
  setResult(id: string, status: 'approved' | 'failed', result: unknown) {
    this.db.prepare('UPDATE agent_approvals SET status = ?, result = ? WHERE id = ?').run(status, resultJson(result), id)
  }

  #expire() {
    this.db.prepare("UPDATE agent_approvals SET status = 'expired' WHERE status = 'pending' AND expires_at < ?").run(nowIso())
  }
}

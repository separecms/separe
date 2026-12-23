// Identity persistence (WS-B): custom roles, memberships with roles, invitations, tickets, sessions, TOTP, audit log.
// Lives next to AdminStore on the same database; tables come from 000_baseline.sql.
import { parseNameParts } from '../../identity/names.ts'
import type { DatabaseSync } from 'node:sqlite'
import { newId, randomSecret, sha256, nowIso } from '../../lib/ids.ts'
import { tx, stmt, runDeferred } from './db.ts'
import type { Permission, Role, User } from '../types.ts'
import type { OrganizationRole } from '../../organizations/store.ts'
import { writeScopeFromJson, writeScopeJson, type WriteScope } from '../../auth/write-scope.ts' // TES-583
import { typesFromJson, typesJson, UNRESTRICTED, type CustomRole, type Grant, type TypeScope } from '../../auth/permissions.ts'
import { readCache } from '../read-cache.ts' // WS-X
import { likeEscape, LIKE_ESCAPE } from '../like.ts'
import { DAY, idleWindow, sessionClock, sessionDeadline, type SessionEnd, type SessionLimits } from '../../auth/sessions.ts' // TES-429
import { joinOrganizationOfProject } from '../../organizations/store.ts' // 0.18 (WS-O1)
import { notInTrash } from '../live-projects.ts' // TES-925

type Row = Record<string, any>
/** TES-835: a person of a level, as a two-factor policy sees them (IdentityStore.twoFactorPeople). */
export interface TwoFactorPerson {
  id: string; email: string; name: string; status: string; isInstanceAdmin: boolean; createdAt: string; role: string | null; roleId: string | null; joinedAt: string
  /** TES-846: when the person's role there started (instance: when they became an instance admin); joinedAt when it never changed. */
  roleSince: string
  twoFactor: boolean; snoozedUntil: string | null; remindedAt: string | null; remindedBy: string | null
}
const json = <T>(v: string | null | undefined): T | null => (v ? JSON.parse(v) : null)
const list = (v: string[] | null | undefined) => (v && v.length ? JSON.stringify([...new Set(v)]) : null)

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired'
export interface Invitation {
  id: string
  projectId: string | null
  email: string
  role: Role
  roleId: string | null
  /** feat/org-roles: an organization role (of the project's organization) instead of a project role. */
  orgRoleId: string | null
  roleName: string | null
  instanceAdmin: boolean
  invitedBy: string | null
  invitedByName: string | null
  status: InvitationStatus
  createdAt: string
  expiresAt: string
  lastSentAt: string | null
  sendCount: number
  acceptedAt: string | null
  acceptedBy: string | null
  revokedAt: string | null
  /** 0.18 (WS-O1): set on organization invitations (projectId is then null). */
  organizationId: string | null
  organizationRole: OrganizationRole | null
  /** feat/org-roles: roles in projects of the organization an organization invitation also gives on acceptance. */
  projectGrants: ProjectGrant[]
}
/** feat/org-roles: a role in one project, given when an organization invitation is accepted. */
export interface ProjectGrant { projectId: string; role: Role; roleId: string | null; orgRoleId: string | null }
/** TES-429: `remember` marks a "Remember me" sign-in; `expiresAt` is when it ends without activity, `endsBy` which limit decides. */
export interface SessionInfo { id: string; createdAt: string; lastSeenAt: string; expiresAt: string; endsBy: SessionEnd; remember: boolean; ip: string | null; userAgent: string | null; current: boolean; stepUpUntil: string | null }
/**
 * A project member. `roleId` is the custom role (a project role, or an organization role: `roleSource`), null for a
 * built-in role.
 */
export interface MemberRow extends User { role: Role; roleId: string | null; roleName: string | null; roleSource: CustomRole['source'] | null; twoFactor: boolean; joinedAt: string }
/** feat/org-roles: an organization role with how often it is used. */
export interface OrgRoleRow extends CustomRole { members: number; projects: number; invitations: number }
/** feat/org-roles: where an organization role is assigned (the 409 of a delete lists it). */
export interface OrgRoleAssignment { projectId: string; projectName: string; userId: string; email: string; name: string }
/** A user's organization as the user list names it (TES-505). */
export interface UserOrganizationRef { id: string; name: string; role: OrganizationRole }
/** TES-791: how many projects a person holds with each built-in role (a custom role counts as its base role), highest role first. */
export interface UserProjectRoles { role: Role; count: number }
export interface UserRow extends User { twoFactor: boolean; projectCount: number; hasPassword: boolean; organizationCount: number; organizations: UserOrganizationRef[]; projectRoles: UserProjectRoles[] }
/** The built-in project roles, highest first. */
const ROLE_RANK: Role[] = ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer']
/** TES-364: sort keys of the user list (GET /v1/instance/users). */
export const USER_SORTS = ['name', 'email', 'status', 'projects', 'organizations', 'lastLogin', 'created'] as const
export type UserSort = typeof USER_SORTS[number]
const USER_SORT_SQL: Record<UserSort, string> = { name: "LOWER(COALESCE(NULLIF(u.name, ''), u.email))", email: 'u.email', status: 'u.status', projects: 'project_count', organizations: 'organization_count', lastLogin: 'u.last_login_at', created: 'u.created_at' }
/** Filter of the user list: `projectIds` and `organizationIds` match members of any of them (TES-505); both together, members of both. */
export interface UserFilter { q?: string; status?: string; admins?: boolean; projectIds?: string[]; organizationIds?: string[]; /** TES-835 */ twoFactor?: 'on' | 'off' }
const marks = (n: number) => Array.from({ length: n }, () => '?').join(',')

const toRole = (r: Row): CustomRole => ({
  id: r.id, source: 'project', projectId: r.project_id, organizationId: null, name: r.name, description: r.description, permissions: JSON.parse(r.permissions),
  datasets: json(r.datasets), types: typesFromJson(r.types, UNRESTRICTED), writeScope: writeScopeFromJson(r.write_scope), createdAt: r.created_at, updatedAt: r.updated_at,
})
/** feat/org-roles: an organization role; `p` is the column prefix when it comes from a join. */
const toOrgRole = (r: Row, p = ''): CustomRole => ({
  id: r[`${p}id`], source: 'organization', projectId: null, organizationId: r[`${p}organization_id`], name: r[`${p}name`], description: r[`${p}description`],
  permissions: JSON.parse(r[`${p}permissions`]), datasets: null, types: typesFromJson(r[`${p}types`], UNRESTRICTED), writeScope: writeScopeFromJson(r[`${p}write_scope`]), createdAt: r[`${p}created_at`], updatedAt: r[`${p}updated_at`],
})
/** The columns of an organization role joined as `o` (prefixed o_), for toOrgRole(r, 'o_'). */
const ORG_ROLE_COLS = 'o.id AS o_id, o.organization_id AS o_organization_id, o.name AS o_name, o.description AS o_description, o.permissions AS o_permissions, o.types AS o_types, o.write_scope AS o_write_scope, o.created_at AS o_created_at, o.updated_at AS o_updated_at'
/**
 * Joins of a membership `m` to its custom role: the project's own (`r`), or an organization role (`o`), which counts
 * only while the project is in that role's organization (a transferred project never keeps a role of its old one).
 */
const ROLE_JOINS = `LEFT JOIN roles r ON r.id = m.role_id
  LEFT JOIN projects mp ON mp.id = m.project_id LEFT JOIN organization_roles o ON o.id = m.org_role_id AND o.organization_id = mp.organization_id`
const grantsOf = (v: unknown): ProjectGrant[] => {
  if (typeof v !== 'string' || !v) return []
  try { const l = JSON.parse(v); return Array.isArray(l) ? l.filter((g) => g && typeof g.projectId === 'string') : [] } catch { return [] }
}
const namesOf = (r: Row) => { const n = parseNameParts(r.name_parts); return n ? { names: n } : {} } // 2026-12-04: only accounts with parts
const toUser = (r: Row): User => ({
  id: r.id, email: r.email, name: r.name, isInstanceAdmin: !!r.is_instance_admin, status: r.status, createdAt: r.created_at, lastLoginAt: r.last_login_at ?? null, emailVerifiedAt: r.email_verified_at ?? null, ...namesOf(r),
})
const toInvitation = (r: Row, now = nowIso()): Invitation => ({
  id: r.id, projectId: r.project_id, email: r.email, role: r.role, roleId: r.role_id ?? null, orgRoleId: r.org_role_id ?? null, roleName: r.role_name ?? null, instanceAdmin: !!r.instance_admin,
  invitedBy: r.invited_by, invitedByName: r.inviter_name || r.inviter_email || null,
  status: r.status === 'pending' && r.expires_at < now ? 'expired' : r.status,
  createdAt: r.created_at, expiresAt: r.expires_at, lastSentAt: r.last_sent_at, sendCount: r.send_count,
  acceptedAt: r.accepted_at, acceptedBy: r.accepted_by, revokedAt: r.revoked_at,
  organizationId: r.organization_id ?? null, organizationRole: r.organization_role ?? null, projectGrants: grantsOf(r.project_grants),
})
/** Public session id: a prefix of the stored SHA-256 (the cookie itself is never derivable from it). */
export const sessionPublicId = (idHash: string) => idHash.slice(0, 24)

const INVITE_SELECT = `SELECT i.*, COALESCE(r.name, o.name) AS role_name, u.name AS inviter_name, u.email AS inviter_email FROM invitations i
  LEFT JOIN roles r ON r.id = i.role_id LEFT JOIN organization_roles o ON o.id = i.org_role_id LEFT JOIN users u ON u.id = i.invited_by`

export class IdentityStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  #get(sql: string, ...p: any[]): Row | undefined { return stmt(this.db, sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]): Row[] { return stmt(this.db, sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return stmt(this.db, sql).run(...p) }

  // ---------------------------------------------------------------- custom roles
  roles(projectId: string): (CustomRole & { members: number })[] {
    return this.#all(`SELECT r.*, (SELECT COUNT(*) FROM memberships m WHERE m.role_id = r.id) AS members FROM roles r WHERE r.project_id = ? ORDER BY r.name`, projectId)
      .map((r) => ({ ...toRole(r), members: r.members }))
  }
  role(projectId: string, id: string): CustomRole | undefined {
    const r = this.#get('SELECT * FROM roles WHERE project_id = ? AND id = ?', projectId, id)
    return r && toRole(r)
  }
  roleByName(projectId: string, name: string): CustomRole | undefined {
    const r = this.#get('SELECT * FROM roles WHERE project_id = ? AND name = ?', projectId, name)
    return r && toRole(r)
  }
  createRole(projectId: string, input: { name: string; description?: string; permissions: Permission[]; datasets?: string[] | null; types?: TypeScope; writeScope?: WriteScope | null }): CustomRole {
    const id = newId('rol'); const now = nowIso()
    this.#run('INSERT INTO roles (id,project_id,name,description,permissions,datasets,types,write_scope,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, projectId, input.name, input.description ?? '', JSON.stringify([...new Set(input.permissions)]), list(input.datasets), typesJson(input.types ?? UNRESTRICTED), writeScopeJson(input.writeScope), now, now)
    return this.role(projectId, id)!
  }
  updateRole(projectId: string, id: string, patch: { name?: string; description?: string; permissions?: Permission[]; datasets?: string[] | null; types?: TypeScope; writeScope?: WriteScope | null }) {
    const cur = this.role(projectId, id)
    if (!cur) return
    const m = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as CustomRole
    this.#run('UPDATE roles SET name=?, description=?, permissions=?, datasets=?, types=?, write_scope=?, updated_at=? WHERE project_id=? AND id=?',
      m.name, m.description, JSON.stringify([...new Set(m.permissions)]), list(m.datasets), typesJson(m.types), writeScopeJson(m.writeScope), nowIso(), projectId, id)
  }
  /** Members on the role fall back to their base role ("viewer"); pending invitations too. */
  deleteRole(projectId: string, id: string, reassign?: { role: Role; roleId: string | null; orgRoleId?: string | null }) {
    tx(this.db, () => {
      if (reassign) this.#run('UPDATE memberships SET role = ?, role_id = ?, org_role_id = ?, role_since = ? WHERE project_id = ? AND role_id = ?', reassign.role, reassign.roleId, reassign.orgRoleId ?? null, nowIso(), projectId, id)
      this.#run('DELETE FROM roles WHERE project_id = ? AND id = ?', projectId, id)
    })
  }

  // ---------------------------------------------------------------- organization roles (feat/org-roles)
  /** The organization's roles, with the memberships, projects and pending invitations that use each. */
  orgRoles(organizationId: string): OrgRoleRow[] {
    return this.#all(`SELECT o.*,
        (SELECT COUNT(*) FROM memberships m JOIN projects p ON p.id = m.project_id WHERE m.org_role_id = o.id AND p.organization_id = o.organization_id AND p.deleted_at IS NULL) AS members,
        (SELECT COUNT(DISTINCT m.project_id) FROM memberships m JOIN projects p ON p.id = m.project_id WHERE m.org_role_id = o.id AND p.organization_id = o.organization_id AND p.deleted_at IS NULL) AS projects,
        (SELECT COUNT(*) FROM invitations i WHERE i.org_role_id = o.id AND i.status = 'pending' AND ${notInTrash('i.project_id')}) AS invitations
      FROM organization_roles o WHERE o.organization_id = ? ORDER BY o.name`, organizationId)
      .map((r) => ({ ...toOrgRole(r), members: Number(r.members), projects: Number(r.projects), invitations: Number(r.invitations) }))
  }
  orgRole(organizationId: string, id: string): CustomRole | undefined {
    const r = this.#get('SELECT * FROM organization_roles WHERE organization_id = ? AND id = ?', organizationId, id)
    return r && toOrgRole(r)
  }
  orgRoleByName(organizationId: string, name: string): CustomRole | undefined {
    const r = this.#get('SELECT * FROM organization_roles WHERE organization_id = ? AND name = ?', organizationId, name)
    return r && toOrgRole(r)
  }
  createOrgRole(organizationId: string, input: { name: string; description?: string; permissions: Permission[]; types?: TypeScope; writeScope?: WriteScope | null }): CustomRole {
    const id = newId('orl'); const now = nowIso()
    this.#run('INSERT INTO organization_roles (id,organization_id,name,description,permissions,types,write_scope,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, organizationId, input.name, input.description ?? '', JSON.stringify([...new Set(input.permissions)]), typesJson(input.types ?? UNRESTRICTED), writeScopeJson(input.writeScope), now, now)
    return this.orgRole(organizationId, id)!
  }
  updateOrgRole(organizationId: string, id: string, patch: { name?: string; description?: string; permissions?: Permission[]; types?: TypeScope; writeScope?: WriteScope | null }) {
    const cur = this.orgRole(organizationId, id)
    if (!cur) return
    const m = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as CustomRole
    this.#run('UPDATE organization_roles SET name=?, description=?, permissions=?, types=?, write_scope=?, updated_at=? WHERE organization_id=? AND id=?',
      m.name, m.description, JSON.stringify([...new Set(m.permissions)]), typesJson(m.types), writeScopeJson(m.writeScope), nowIso(), organizationId, id)
  }
  /**
   * The memberships in the organization's projects that use the role (a delete without a replacement is refused while
   * there are any). TES-925: those of a project in the trash count too, or its restore would find them on another role;
   * only organization administrators read this list, and they see the trash.
   */
  orgRoleAssignments(organizationId: string, id: string): OrgRoleAssignment[] {
    return this.#all(`SELECT p.id AS project_id, p.name AS project_name, u.id AS user_id, u.email, u.name FROM memberships m JOIN projects p ON p.id = m.project_id
      JOIN users u ON u.id = m.user_id WHERE m.org_role_id = ? AND p.organization_id = ? ORDER BY p.name, u.email`, id, organizationId)
      .map((r) => ({ projectId: r.project_id, projectName: r.project_name, userId: r.user_id, email: r.email, name: r.name ?? '' }))
  }
  /** Pending invitations that would give the role (project invitations, and organization invitations with project grants). */
  orgRoleInvitations(id: string): Invitation[] {
    return this.#all(`${INVITE_SELECT} WHERE i.status = 'pending' AND (i.org_role_id = ? OR i.project_grants LIKE ?)`, id, `%"${id}"%`).map((r) => toInvitation(r))
      .filter((i) => i.status === 'pending' && (i.orgRoleId === id || i.projectGrants.some((g) => g.orgRoleId === id)))
  }
  /**
   * Delete an organization role. `reassign` moves its memberships and pending project invitations to another role
   * first (a built-in role, or another organization role); without it, rows that still name it fall back to their base
   * role ("viewer") through ON DELETE SET NULL. Organization invitations drop it from their project grants (the
   * grant falls back to viewer, or takes the replacement).
   */
  deleteOrgRole(organizationId: string, id: string, reassign?: { role: Role; orgRoleId: string | null }) {
    tx(this.db, () => {
      const to = reassign ?? { role: 'viewer' as Role, orgRoleId: null }
      if (reassign) {
        // Archived projects are read-only: their memberships are not moved and fall back to the base role (viewer).
        this.#run('UPDATE memberships SET role = ?, role_id = NULL, org_role_id = ?, role_since = ? WHERE org_role_id = ? AND project_id IN (SELECT id FROM projects WHERE organization_id = ? AND archived_at IS NULL)', to.role, to.orgRoleId, nowIso(), id, organizationId)
        this.#run("UPDATE invitations SET role = ?, role_id = NULL, org_role_id = ? WHERE org_role_id = ? AND status = 'pending' AND project_id IN (SELECT id FROM projects WHERE organization_id = ? AND archived_at IS NULL)", to.role, to.orgRoleId, id, organizationId)
      }
      for (const inv of this.orgRoleInvitations(id).filter((i) => i.projectGrants.length)) {
        const next = inv.projectGrants.map((g) => (g.orgRoleId === id ? { ...g, role: to.role, roleId: null, orgRoleId: to.orgRoleId } : g))
        this.#run('UPDATE invitations SET project_grants = ? WHERE id = ?', JSON.stringify(next), inv.id)
      }
      this.#run('DELETE FROM organization_roles WHERE organization_id = ? AND id = ?', organizationId, id)
    })
  }

  // ---------------------------------------------------------------- memberships
  /** WS-X: cached until memberships or roles change (src/store/read-cache.ts); frozen. */
  grant(projectId: string, userId: string): Grant | undefined {
    return readCache(this.db).get(`grant:${projectId}:${userId}`, () => {
      // feat/org-roles: one grant for both sources. An organization role counts only while the project is in its
      // organization (ROLE_JOINS); otherwise the member has the fallback role ("viewer"), never more.
      const r = this.#get(`SELECT m.role AS m_role, r.*, ${ORG_ROLE_COLS} FROM memberships m ${ROLE_JOINS} WHERE m.project_id = ? AND m.user_id = ? AND mp.deleted_at IS NULL`, projectId, userId)
      if (!r) return
      return { role: r.m_role, custom: r.id ? toRole(r) : r.o_id ? toOrgRole(r, 'o_') : null }
    })
  }
  members(projectId: string): MemberRow[] {
    return this.#all(`SELECT u.*, m.role, r.id AS r_id, o.id AS o_id, m.created_at AS joined_at, COALESCE(r.name, o.name) AS role_name, (t.enabled_at IS NOT NULL) AS two_factor
      FROM memberships m JOIN users u ON u.id = m.user_id ${ROLE_JOINS} LEFT JOIN user_totp t ON t.user_id = u.id
      WHERE m.project_id = ? ORDER BY m.created_at`, projectId)
      .map((r) => ({ ...toUser(r), role: r.role, roleId: r.r_id ?? r.o_id ?? null, roleName: r.role_name ?? null, roleSource: r.r_id ? 'project' as const : r.o_id ? 'organization' as const : null,
        twoFactor: !!r.two_factor, joinedAt: r.joined_at }))
  }
  /** A membership with a built-in role, or a custom role (`roleId`: a project role; `orgRoleId`: an organization role) with `role` as its fallback. */
  setMember(projectId: string, userId: string, role: Role, roleId: string | null, orgRoleId: string | null = null) {
    // TES-846: role_since, when the role changes (a two-factor policy of some roles counts from then).
    this.#run(`INSERT INTO memberships (project_id,user_id,role,role_id,org_role_id,created_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (project_id,user_id) DO UPDATE SET role = excluded.role, role_id = excluded.role_id, org_role_id = excluded.org_role_id,
        role_since = CASE WHEN memberships.role <> excluded.role OR COALESCE(memberships.role_id, '') <> COALESCE(excluded.role_id, '') OR COALESCE(memberships.org_role_id, '') <> COALESCE(excluded.org_role_id, '')
          THEN excluded.created_at ELSE memberships.role_since END`, projectId, userId, role, roleId, orgRoleId ?? null, nowIso())
    joinOrganizationOfProject(this.db, projectId, userId) // 0.18 (WS-O1): project member ⇒ organization member
  }
  ownerCount(projectId: string): number {
    return (this.#get("SELECT COUNT(*) AS n FROM memberships WHERE project_id = ? AND role = 'owner' AND role_id IS NULL AND org_role_id IS NULL", projectId) as Row).n
  }
  userProjects(userId: string): { id: string; name: string; organizationId: string; role: Role; roleId: string | null; roleName: string | null; roleSource: CustomRole['source'] | null; joinedAt: string }[] {
    return this.#all(`SELECT p.id, p.name, p.organization_id, m.role, r.id AS r_id, o.id AS o_id, m.created_at, COALESCE(r.name, o.name) AS role_name FROM memberships m JOIN projects p ON p.id = m.project_id
      ${ROLE_JOINS} WHERE m.user_id = ? AND p.deleted_at IS NULL ORDER BY p.name`, userId)
      .map((r) => ({ id: r.id, name: r.name, organizationId: r.organization_id, role: r.role, roleId: r.r_id ?? r.o_id ?? null, roleName: r.role_name ?? null,
        roleSource: r.r_id ? 'project' as const : r.o_id ? 'organization' as const : null, joinedAt: r.created_at }))
  }

  // ---------------------------------------------------------------- users (admin views)
  /** TES-364: `sort` (USER_SORTS) and `order` page the list; default oldest first, as before. TES-505: project and organization filters, organizations per row. */
  searchUsers(f: UserFilter & { limit?: number; offset?: number; sort?: UserSort; order?: 'asc' | 'desc' } = {}): { users: UserRow[]; total: number } {
    const where: string[] = []; const p: any[] = []
    if (f.projectIds?.length) { where.push(`u.id IN (SELECT user_id FROM memberships WHERE project_id IN (${marks(f.projectIds.length)}))`); p.push(...f.projectIds) }
    if (f.organizationIds?.length) { where.push(`u.id IN (SELECT user_id FROM organization_members WHERE organization_id IN (${marks(f.organizationIds.length)}))`); p.push(...f.organizationIds) } // 0.18 (WS-O1)
    if (f.q) { where.push(`(u.email LIKE ? ${LIKE_ESCAPE} OR u.name LIKE ? ${LIKE_ESCAPE})`); const like = `%${likeEscape(f.q)}%`; p.push(like, like) }
    if (f.status) { where.push('u.status = ?'); p.push(f.status) }
    if (f.admins) where.push('u.is_instance_admin = 1')
    if (f.twoFactor) where.push(f.twoFactor === 'on' ? 'u.id IN (SELECT user_id FROM user_totp WHERE enabled_at IS NOT NULL)' : 'u.id NOT IN (SELECT user_id FROM user_totp WHERE enabled_at IS NOT NULL)') // TES-835
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = (this.#get(`SELECT COUNT(*) AS n FROM users u ${w}`, ...p) as Row).n
    const rows = this.#all(`SELECT u.*, (t.enabled_at IS NOT NULL) AS two_factor, (SELECT COUNT(*) FROM memberships m WHERE m.user_id = u.id AND ${notInTrash('m.project_id')}) AS project_count,
      (SELECT COUNT(*) FROM organization_members om WHERE om.user_id = u.id) AS organization_count
      FROM users u LEFT JOIN user_totp t ON t.user_id = u.id ${w} ORDER BY ${USER_SORT_SQL[f.sort ?? 'created']} ${f.order === 'desc' ? 'DESC' : 'ASC'}, u.created_at, u.id LIMIT ? OFFSET ?`, ...p, Math.min(f.limit ?? 100, 500), f.offset ?? 0)
    // The page's organizations in one read (names for the list's popover).
    const orgs = new Map<string, UserOrganizationRef[]>()
    const withOrgs = rows.filter((r) => r.organization_count > 0).map((r) => r.id as string)
    if (withOrgs.length) {
      for (const r of this.#all(`SELECT om.user_id, o.id, o.name, om.role FROM organization_members om JOIN organizations o ON o.id = om.organization_id
        WHERE om.user_id IN (${marks(withOrgs.length)}) ORDER BY LOWER(o.name), o.id`, ...withOrgs)) {
        const list = orgs.get(r.user_id) ?? []
        list.push({ id: r.id, name: r.name, role: r.role })
        orgs.set(r.user_id, list)
      }
    }
    // TES-791: the page's project roles in one read (the list's Role column).
    const roles = new Map<string, UserProjectRoles[]>()
    const withProjects = rows.filter((r) => Number(r.project_count) > 0).map((r) => r.id as string)
    if (withProjects.length) {
      for (const r of this.#all(`SELECT user_id, role, COUNT(*) AS n FROM memberships WHERE user_id IN (${marks(withProjects.length)}) AND ${notInTrash()} GROUP BY user_id, role`, ...withProjects)) {
        const list = roles.get(r.user_id) ?? []
        list.push({ role: r.role, count: Number(r.n) })
        roles.set(r.user_id, list)
      }
      for (const list of roles.values()) list.sort((a, b) => ROLE_RANK.indexOf(a.role) - ROLE_RANK.indexOf(b.role))
    }
    return { total, users: rows.map((r) => ({ ...toUser(r), twoFactor: !!r.two_factor, projectCount: r.project_count, hasPassword: !!r.password_hash,
      organizationCount: r.organization_count, organizations: orgs.get(r.id) ?? [], projectRoles: roles.get(r.id) ?? [] })) }
  }
  instanceAdminCount(): number { return (this.#get("SELECT COUNT(*) AS n FROM users WHERE is_instance_admin = 1 AND status = 'active'") as Row).n }
  /** TES-537: a new address is unverified until a link sent to it is used; `verified` when the change itself was confirmed by one. */
  setUserEmail(userId: string, email: string, o: { verified?: boolean } = {}) { const now = nowIso(); this.#run('UPDATE users SET email = ?, email_verified_at = ?, updated_at = ? WHERE id = ?', email.trim().toLowerCase(), o.verified ? now : null, now, userId) }

  // ---------------------------------------------------------------- invitations
  createInvitation(input: { projectId: string | null; email: string; role: Role; roleId?: string | null; orgRoleId?: string | null; instanceAdmin?: boolean; invitedBy: string | null; ttlMs: number; organizationId?: string | null; organizationRole?: OrganizationRole | null; projectGrants?: ProjectGrant[] }): { invitation: Invitation; ticket: string } {
    const id = newId('inv'); const ticket = randomSecret(32); const now = nowIso()
    this.#run(`INSERT INTO invitations (id,project_id,email,role,role_id,org_role_id,instance_admin,token_hash,invited_by,status,created_at,expires_at,last_sent_at,send_count,organization_id,organization_role,project_grants)
      VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?,?,1,?,?,?)`, id, input.projectId, input.email.trim().toLowerCase(), input.role, input.roleId ?? null, input.orgRoleId ?? null,
      input.instanceAdmin ? 1 : 0, sha256(ticket), input.invitedBy, now, new Date(Date.now() + input.ttlMs).toISOString(), now, input.organizationId ?? null, input.organizationRole ?? null,
      input.projectGrants?.length ? JSON.stringify(input.projectGrants) : null)
    return { invitation: this.invitation(id)!, ticket }
  }
  /** 0.18 (WS-O1): invitations to an organization (newest first). */
  organizationInvitations(organizationId: string, status?: InvitationStatus): Invitation[] {
    const out = this.#all(`${INVITE_SELECT} WHERE i.organization_id = ? AND i.project_id IS NULL ORDER BY i.created_at DESC LIMIT 500`, organizationId).map((r) => toInvitation(r))
    return status ? out.filter((i) => i.status === status) : out
  }
  pendingOrganizationInvitation(organizationId: string, email: string): Invitation | undefined {
    const r = this.#get(`${INVITE_SELECT} WHERE i.organization_id = ? AND i.project_id IS NULL AND i.email = ? AND i.status = 'pending' AND i.expires_at > ?`, organizationId, email.trim().toLowerCase(), nowIso())
    return r && toInvitation(r)
  }
  invitation(id: string): Invitation | undefined { const r = this.#get(`${INVITE_SELECT} WHERE i.id = ?`, id); return r && toInvitation(r) }
  invitationByTicket(ticket: string): Invitation | undefined {
    if (!ticket) return
    const r = this.#get(`${INVITE_SELECT} WHERE i.token_hash = ? AND ${notInTrash('i.project_id')}`, sha256(ticket))
    return r && toInvitation(r)
  }
  invitations(projectId: string | null, status?: InvitationStatus): Invitation[] {
    const rows = projectId === null ? this.#all(`${INVITE_SELECT} WHERE i.project_id IS NULL AND i.organization_id IS NULL ORDER BY i.created_at DESC LIMIT 500`)
      : this.#all(`${INVITE_SELECT} WHERE i.project_id = ? ORDER BY i.created_at DESC LIMIT 500`, projectId)
    const out = rows.map((r) => toInvitation(r))
    return status ? out.filter((i) => i.status === status) : out
  }
  pendingInvitation(projectId: string | null, email: string): Invitation | undefined {
    const r = projectId === null
      ? this.#get(`${INVITE_SELECT} WHERE i.project_id IS NULL AND i.organization_id IS NULL AND i.email = ? AND i.status = 'pending' AND i.expires_at > ?`, email.trim().toLowerCase(), nowIso())
      : this.#get(`${INVITE_SELECT} WHERE i.project_id = ? AND i.email = ? AND i.status = 'pending' AND i.expires_at > ?`, projectId, email.trim().toLowerCase(), nowIso())
    return r && toInvitation(r)
  }
  /** New ticket (the old link stops working) and a fresh expiry. */
  rotateInvitation(id: string, ttlMs: number): string {
    const ticket = randomSecret(32); const now = nowIso()
    this.#run(`UPDATE invitations SET token_hash = ?, status = 'pending', expires_at = ?, last_sent_at = ?, send_count = send_count + 1 WHERE id = ?`,
      sha256(ticket), new Date(Date.now() + ttlMs).toISOString(), now, id)
    return ticket
  }
  updateInvitationRole(id: string, role: Role, roleId: string | null, orgRoleId: string | null = null) { this.#run('UPDATE invitations SET role = ?, role_id = ?, org_role_id = ? WHERE id = ?', role, roleId, orgRoleId, id) }
  revokeInvitation(id: string) { this.#run("UPDATE invitations SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'pending'", nowIso(), id) }
  /** Atomic: only one request can accept a given invitation. */
  acceptInvitation(id: string, userId: string | null): boolean {
    const now = nowIso()
    return Number(this.#run("UPDATE invitations SET status = 'accepted', accepted_at = ?, accepted_by = ? WHERE id = ? AND status = 'pending' AND expires_at > ?", now, userId, id, now).changes) === 1
  }
  expireInvitations(): number { return Number(this.#run("UPDATE invitations SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?", nowIso()).changes) }

  // ---------------------------------------------------------------- tickets (reset / legacy invite)
  createTicket(userId: string, kind: 'invite' | 'reset', ttlMs: number): string {
    const token = randomSecret(32)
    this.#run('INSERT INTO user_tickets (token_hash,user_id,kind,expires_at,created_at) VALUES (?,?,?,?,?)', sha256(token), userId, kind, new Date(Date.now() + ttlMs).toISOString(), nowIso())
    return token
  }
  peekTicket(token: string, kind: 'invite' | 'reset'): { userId: string; expiresAt: string } | undefined {
    if (!token) return
    const r = this.#get('SELECT * FROM user_tickets WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?', sha256(token), kind, nowIso())
    return r && { userId: r.user_id, expiresAt: r.expires_at }
  }
  /** Atomic single use. */
  consumeTicket(token: string, kind: 'invite' | 'reset'): { userId: string } | undefined {
    if (!token) return
    const hash = sha256(token); const now = nowIso()
    const r = this.#get('SELECT user_id FROM user_tickets WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?', hash, kind, now)
    if (!r) return
    const ok = Number(this.#run('UPDATE user_tickets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL', now, hash).changes) === 1
    return ok ? { userId: r.user_id } : undefined
  }
  invalidateTickets(userId: string, kind: 'invite' | 'reset') { this.#run('UPDATE user_tickets SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL', nowIso(), userId, kind) }

  // ---------------------------------------------------------------- email change
  /** TES-597 (review): an account recovery ends a pending email change (its confirmation link stops working). */
  cancelEmailChanges(userId: string) { this.#run('UPDATE email_changes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', nowIso(), userId) }
  createEmailChange(userId: string, newEmail: string, ttlMs: number): string {
    const token = randomSecret(32)
    this.#run('UPDATE email_changes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', nowIso(), userId)
    this.#run('INSERT INTO email_changes (token_hash,user_id,new_email,created_at,expires_at) VALUES (?,?,?,?,?)', sha256(token), userId, newEmail.trim().toLowerCase(), nowIso(), new Date(Date.now() + ttlMs).toISOString())
    return token
  }
  consumeEmailChange(token: string): { userId: string; newEmail: string } | undefined {
    if (!token) return
    const hash = sha256(token); const now = nowIso()
    const r = this.#get('SELECT * FROM email_changes WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?', hash, now)
    if (!r) return
    const ok = Number(this.#run('UPDATE email_changes SET used_at = ? WHERE token_hash = ? AND used_at IS NULL', now, hash).changes) === 1
    return ok ? { userId: r.user_id, newEmail: r.new_email } : undefined
  }

  // ---------------------------------------------------------------- sessions
  tagSession(cookie: string, ip: string | null, userAgent: string | null) {
    runDeferred(this.db, 'UPDATE sessions SET ip = ?, user_agent = ? WHERE id_hash = ?', ip, userAgent?.slice(0, 300) ?? null, sha256(cookie)) // WS-X: write-behind
  }
  /** The user's sessions that have not ended under `limits` (TES-429), most recently active first. */
  sessions(userId: string, limits: SessionLimits, currentCookie?: string): SessionInfo[] {
    const cur = currentCookie ? sha256(currentCookie) : ''
    const now = sessionClock.now()
    return this.#all('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC', userId)
      .map((r) => ({ r, d: sessionDeadline({ createdAt: r.created_at, lastSeenAt: r.last_seen_at, remember: !!r.remember }, limits) }))
      .filter(({ d }) => d.at > now)
      .map(({ r, d }) => ({ id: sessionPublicId(r.id_hash), createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: new Date(d.at).toISOString(), endsBy: d.by,
        remember: !!r.remember, ip: r.ip ?? null, userAgent: r.user_agent ?? null, current: r.id_hash === cur,
        // TES-693: until when this session's sensitive changes need no new password or code ("Don't ask again").
        stepUpUntil: r.step_up_until && Date.parse(r.step_up_until) > now ? r.step_up_until as string : null }))
  }
  revokeSession(userId: string, publicId: string): boolean {
    if (!/^[0-9a-f]{24}$/.test(publicId)) return false
    return Number(this.#run('DELETE FROM sessions WHERE user_id = ? AND substr(id_hash, 1, 24) = ?', userId, publicId).changes) > 0
  }
  /**
   * Revoke all sessions of a user, optionally keeping the current one. The person's calendar feeds go too: a feed URL is
   * a credential of its own, and every caller (a password change or reset, sign out everywhere, 2FA turned on or reset,
   * an administrator ending the sessions or disabling the account) means "nothing signed in before this keeps access".
   */
  revokeSessions(userId: string, exceptCookie?: string): number {
    this.#run('DELETE FROM calendar_feeds WHERE user_id = ?', userId)
    if (exceptCookie) {
      // TES-693: the session that stays is asked to confirm again (src/auth/step-up-remember.ts; callers log the end).
      this.#run('UPDATE sessions SET step_up_until = NULL WHERE user_id = ? AND step_up_until IS NOT NULL', userId)
      return Number(this.#run('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?', userId, sha256(exceptCookie)).changes)
    }
    return Number(this.#run('DELETE FROM sessions WHERE user_id = ?', userId).changes)
  }
  /**
   * TES-429: delete sessions that ended more than a day ago under `limits` (an ended session is kept for a day so a
   * request with its cookie is told why it ended). Returns how many were deleted.
   */
  pruneSessions(limits: SessionLimits): number {
    const cut = (ms: number) => new Date(sessionClock.now() - ms - DAY).toISOString()
    return Number(this.#run('DELETE FROM sessions WHERE created_at <= ? OR (remember = 1 AND last_seen_at <= ?) OR (remember = 0 AND last_seen_at <= ?)',
      cut(limits.maxMs), cut(idleWindow(true, limits)), cut(idleWindow(false, limits))).changes)
  }

  // ---------------------------------------------------------------- TOTP + recovery codes
  totp(userId: string): { secret: string; enabledAt: string | null; lastStep: number } | undefined {
    const r = this.#get('SELECT * FROM user_totp WHERE user_id = ?', userId)
    return r && { secret: r.secret, enabledAt: r.enabled_at, lastStep: r.last_step }
  }
  /** Start (or restart) enrolment; an enabled factor is never replaced this way. */
  startTotp(userId: string, sealedSecret: string): boolean {
    const cur = this.totp(userId)
    if (cur?.enabledAt) return false
    this.#run('INSERT INTO user_totp (user_id,secret,enabled_at,last_step,created_at) VALUES (?,?,NULL,0,?) ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, enabled_at = NULL, last_step = 0, created_at = excluded.created_at',
      userId, sealedSecret, nowIso())
    return true
  }
  enableTotp(userId: string, step: number, recoveryHashes: string[]) {
    tx(this.db, () => {
      this.#run('UPDATE user_totp SET enabled_at = ?, last_step = ? WHERE user_id = ?', nowIso(), step, userId)
      this.#replaceRecovery(userId, recoveryHashes)
    })
  }
  disableTotp(userId: string) {
    tx(this.db, () => {
      this.#run('DELETE FROM user_totp WHERE user_id = ?', userId)
      this.#run('DELETE FROM recovery_codes WHERE user_id = ?', userId)
    })
  }
  /** Atomically advance last_step: false when the step was already used (replay or a concurrent request). */
  claimTotpStep(userId: string, step: number): boolean {
    return Number(this.#run('UPDATE user_totp SET last_step = ? WHERE user_id = ? AND last_step < ?', step, userId, step).changes) === 1
  }
  #replaceRecovery(userId: string, hashes: string[]) {
    this.#run('DELETE FROM recovery_codes WHERE user_id = ?', userId)
    const now = nowIso()
    for (const h of hashes) this.#run('INSERT INTO recovery_codes (user_id,code_hash,created_at) VALUES (?,?,?)', userId, h, now)
  }
  replaceRecoveryCodes(userId: string, hashes: string[]) { tx(this.db, () => this.#replaceRecovery(userId, hashes)) }
  /** Atomic single use. */
  useRecoveryCode(userId: string, hash: string): boolean {
    return Number(this.#run('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', nowIso(), userId, hash).changes) === 1
  }
  recoveryCodesLeft(userId: string): number { return (this.#get('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', userId) as Row).n }

  // ---------------------------------------------------------------- TES-835: required two-factor authentication
  /** The person's prompt state: "Remind me tomorrow" and the last reminder an administrator sent. */
  twoFactorPrompt(userId: string): { snoozedUntil: string | null; remindedAt: string | null; remindedBy: string | null } | undefined {
    const r = this.#get('SELECT * FROM two_factor_prompts WHERE user_id = ?', userId)
    return r && { snoozedUntil: r.snoozed_until ?? null, remindedAt: r.reminded_at ?? null, remindedBy: r.reminded_by ?? null }
  }
  snoozeTwoFactor(userId: string, until: string) {
    this.#run('INSERT INTO two_factor_prompts (user_id,snoozed_until,updated_at) VALUES (?,?,?) ON CONFLICT (user_id) DO UPDATE SET snoozed_until = excluded.snoozed_until, updated_at = excluded.updated_at', userId, until, nowIso())
  }
  noteTwoFactorReminder(userId: string, by: string | null) {
    const now = nowIso()
    this.#run('INSERT INTO two_factor_prompts (user_id,reminded_at,reminded_by,updated_at) VALUES (?,?,?,?) ON CONFLICT (user_id) DO UPDATE SET reminded_at = excluded.reminded_at, reminded_by = excluded.reminded_by, updated_at = excluded.updated_at', userId, now, by, now)
  }
  /**
   * The organizations of the person whose settings hold a two-factor policy, with the person's role, when they joined
   * and (TES-846) when their role there started.
   */
  twoFactorOrgMemberships(userId: string): { id: string; name: string; settings: string; role: string; joinedAt: string; roleSince: string }[] {
    return this.#all(`SELECT o.id, o.name, o.settings, m.role, m.created_at, m.role_since FROM organization_members m JOIN organizations o ON o.id = m.organization_id
      WHERE m.user_id = ? AND o.settings LIKE '%"twoFactor"%'`, userId).map((r) => ({ id: r.id, name: r.name, settings: r.settings, role: r.role, joinedAt: r.created_at, roleSince: r.role_since ?? r.created_at }))
  }
  /** The projects (not archived) of the person whose settings hold a two-factor policy, with the person's role. */
  twoFactorProjectMemberships(userId: string): { id: string; name: string; settings: string; role: string; roleId: string | null; joinedAt: string; roleSince: string }[] {
    return this.#all(`SELECT p.id, p.name, p.settings, m.role, m.role_id, m.org_role_id, m.created_at, m.role_since FROM memberships m JOIN projects p ON p.id = m.project_id
      WHERE m.user_id = ? AND p.archived_at IS NULL AND p.deleted_at IS NULL AND p.settings LIKE '%"twoFactor"%'`, userId)
      .map((r) => ({ id: r.id, name: r.name, settings: r.settings, role: r.role, roleId: r.role_id ?? r.org_role_id ?? null, joinedAt: r.created_at, roleSince: r.role_since ?? r.created_at }))
  }
  /** TES-846: when the person last became an instance admin (their account's creation when they always were one). */
  twoFactorAdminSince(userId: string): string | null {
    const r = this.#get('SELECT admin_since, created_at FROM users WHERE id = ?', userId)
    return r ? r.admin_since ?? r.created_at : null
  }
  /**
   * The people of a level (every account that is not disabled, an organization's members, a project's members) with
   * what a two-factor policy needs: their role there, when they joined, whether two-factor authentication is on and
   * the prompt state.
   */
  twoFactorPeople(level: 'instance' | 'organization' | 'project', id?: string): TwoFactorPerson[] {
    const cols = `u.id, u.email, u.name, u.status, u.is_instance_admin, u.created_at AS user_created, (t.enabled_at IS NOT NULL) AS two_factor, f.snoozed_until, f.reminded_at, f.reminded_by`
    // TES-846: role_since, when the role there started (instance: when the person became an instance admin).
    const joins = 'LEFT JOIN user_totp t ON t.user_id = u.id LEFT JOIN two_factor_prompts f ON f.user_id = u.id'
    const rows = level === 'instance'
      ? this.#all(`SELECT ${cols}, NULL AS role, NULL AS role_id, u.created_at AS joined_at, u.admin_since AS role_since FROM users u ${joins} WHERE u.status <> 'disabled' ORDER BY LOWER(u.email)`)
      : level === 'organization'
        ? this.#all(`SELECT ${cols}, m.role, NULL AS role_id, m.created_at AS joined_at, m.role_since FROM organization_members m JOIN users u ON u.id = m.user_id ${joins} WHERE m.organization_id = ? AND u.status <> 'disabled' ORDER BY LOWER(u.email)`, id)
        : this.#all(`SELECT ${cols}, m.role, COALESCE(m.role_id, m.org_role_id) AS role_id, m.created_at AS joined_at, m.role_since FROM memberships m JOIN users u ON u.id = m.user_id ${joins} WHERE m.project_id = ? AND u.status <> 'disabled' ORDER BY LOWER(u.email)`, id)
    return rows.map((r) => ({ id: r.id, email: r.email, name: r.name ?? '', status: r.status, isInstanceAdmin: !!r.is_instance_admin, createdAt: r.user_created, role: r.role ?? null, roleId: r.role_id ?? null,
      joinedAt: r.joined_at, roleSince: r.role_since ?? r.joined_at, twoFactor: !!r.two_factor, snoozedUntil: r.snoozed_until ?? null, remindedAt: r.reminded_at ?? null, remindedBy: r.reminded_by ?? null }))
  }

}

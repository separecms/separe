// TES-446: where a user-level agent credential (personal agent token, multi-project OAuth grant) reaches. One
// connection spans organizations; each organization keeps control of its part: its administrators see the connections
// that reach it and revoke them there, and the setting `personalAgentAccess: false` turns all of them off at once.
import type { App } from '../server/context.ts'
import type { Permission, User } from '../store/types.ts'
import type { CredentialStore, PersonalToken } from './credentials.ts'
import { SepareError } from '../lib/errors.ts'
import { organizationsOf } from '../organizations/access.ts'
import { personalAccessFresh, staleSignIn } from '../auth/sso/reach.ts' // TES-582

/** Does the organization allow personal agent access (settings.personalAgentAccess, default true)? */
export function personalAgentAccessAllowed(app: App, organizationId: string | null | undefined): boolean {
  if (!organizationId) return true
  return app.identity.orgs.get(organizationId)?.settings.personalAgentAccess !== false
}

/** TES-582: `sso`: the organization requires single sign-on, and the person's last sign-in with its provider is too long ago (or never was). */
export type PartStatus = 'active' | 'revoked' | 'disabled' | 'sso'

/** Why a credential does not reach an organization: not part of the grant, revoked there, or turned off there; null = it does. */
export function partDenial(app: App, pat: Pick<PersonalToken, 'scope' | 'organizations' | 'userId'>, organizationId: string): 'not_granted' | Exclude<PartStatus, 'active'> | null {
  const part = pat.organizations.find((p) => p.organizationId === organizationId)
  if (!part && pat.scope === 'organizations') return 'not_granted'
  if (part?.revokedAt) return 'revoked'
  if (!personalAgentAccessAllowed(app, organizationId)) return 'disabled'
  if (!personalAccessFresh(app, pat.userId, organizationId)) return 'sso'
  return null
}

/** The active part of a credential in an organization (projects null = all of the user's there), or null. */
export function activePart(app: App, pat: Pick<PersonalToken, 'scope' | 'organizations' | 'userId'>, organizationId: string): { projects: string[] | null; permissions: Permission[] | null } | null {
  if (partDenial(app, pat, organizationId)) return null
  const part = pat.organizations.find((p) => p.organizationId === organizationId)
  return { projects: part?.projects ?? null, permissions: part?.permissions ?? null }
}

export interface OrganizationReach {
  id: string
  name: string
  slug: string
  /** The user's organization role (null: only through project memberships). */
  role: string | null
  status: PartStatus
  /** Project ids this part is limited to; null = every project of the user there. */
  projects: string[] | null
  permissions: Permission[] | null
  revokedAt: string | null
}

/** Every organization the credential is meant to reach (by its scope and parts), with the status of its part there. */
export function credentialReach(app: App, user: User, pat: Pick<PersonalToken, 'scope' | 'organizations' | 'userId'>): OrganizationReach[] {
  const out: OrganizationReach[] = []
  for (const { organization: o, role } of organizationsOf(app, { kind: 'user', user })) {
    const part = pat.organizations.find((p) => p.organizationId === o.id)
    const denial = partDenial(app, pat, o.id)
    if (denial === 'not_granted') continue
    out.push({ id: o.id, name: o.name, slug: o.slug, role: user.isInstanceAdmin ? 'administrator' : role, status: denial ?? 'active',
      projects: part?.projects ?? null, permissions: part?.permissions ?? null, revokedAt: part?.revokedAt ?? null })
  }
  return out
}

/** The machine-readable error when a credential's organization part is unavailable (MCP tool calls, ?project=). */
export function partUnavailable(app: App, organizationId: string, why: Exclude<PartStatus, 'active'>, projectId?: string): SepareError {
  const org = app.identity.orgs.get(organizationId)
  const name = org?.name ?? organizationId
  const where = projectId ? `project ${projectId} (organization "${name}")` : `organization "${name}"`
  if (why === 'sso') return staleSignIn(app, organizationId, where, projectId)
  return why === 'disabled'
    ? new SepareError(403, 'personal_agent_access_disabled', `The administrators of "${name}" turned off personal agent access: this connection cannot act in ${where}`, {
      details: { organizationId, ...(projectId ? { projectId } : {}) },
      hint: 'Use a project agent token or an organization token for that organization, or ask one of its administrators to allow personal agent access (Organization settings › API)',
    })
    : new SepareError(403, 'agent_access_revoked', `An administrator of "${name}" revoked this connection there: it cannot act in ${where}`, {
      details: { organizationId, ...(projectId ? { projectId } : {}) },
      hint: 'Ask an administrator of the organization why, then connect again (npx separe agents mcp, or a new token under Account › Connections)',
    })
}

/** TES-446: one agent connection that reaches an organization, as its administrators see it. */
export interface OrganizationConnection {
  /** The id to revoke it with (a personal credential's id, or an OAuth grant's id for one-project grants). */
  id: string
  /** personal_token (tsu_…), oauth (an OAuth app connected for several projects or all) or project_grant (an OAuth app connected to one project). */
  kind: 'personal_token' | 'oauth' | 'project_grant'
  user: { id: string; email: string; name: string | null }
  client: string | null
  label: string
  status: PartStatus
  /** Projects of this organization it is limited to (names included); null = every project of the user here. */
  projects: { id: string; name: string }[] | null
  /** At most these permissions here (the credential's cap and the organization part's); null = the user's role. */
  permissions: Permission[] | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
  revokedBy: string | null
}

interface GrantSource {
  clientNameForPersonal(id: string): string | undefined
  organizationProjectGrants(oid: string): { id: string; client: string; user: { id: string; email: string; name: string | null }; project: { id: string; name: string }; permissions: Permission[]; createdAt: string; lastUsedAt: string | null }[]
}

/** TES-446: every personal agent credential and OAuth grant that reaches an organization (Organization settings › API). */
export function organizationConnections(app: App, organizationId: string, store: CredentialStore, oauth: GrantSource): OrganizationConnection[] {
  const db = app.admin.db
  const userIds = new Set((db.prepare(`SELECT user_id AS id FROM organization_members WHERE organization_id = ?
    UNION SELECT m.user_id AS id FROM memberships m JOIN projects p ON p.id = m.project_id WHERE p.organization_id = ? AND p.deleted_at IS NULL
    UNION SELECT id FROM users WHERE is_instance_admin = 1`).all(organizationId, organizationId) as { id: string }[]).map((r) => r.id))
  const name = (pid: string) => app.admin.project(pid)?.name ?? pid
  const email = (uid: string | null) => (uid ? app.admin.userById(uid)?.email ?? uid : null)
  const out: OrganizationConnection[] = []
  for (const t of store.personalReaching(organizationId, userIds)) {
    const user = app.admin.userById(t.userId)
    if (!user) continue
    const r = credentialReach(app, user, t).find((o) => o.id === organizationId)
    const part = t.organizations.find((p) => p.organizationId === organizationId)
    if (!r && !part?.revokedAt) continue
    const caps = [t.permissions, part?.permissions ?? null].filter((x): x is Permission[] => !!x)
    out.push({
      id: t.id, kind: t.kind === 'oauth' ? 'oauth' : 'personal_token', user: { id: user.id, email: user.email, name: user.name || null },
      client: t.kind === 'oauth' ? oauth.clientNameForPersonal(t.id) ?? null : null, label: t.label,
      status: r?.status ?? 'revoked', projects: part?.projects ? part.projects.map((id) => ({ id, name: name(id) })) : null,
      permissions: caps.length ? caps.reduce((a, b) => a.filter((p) => b.includes(p))) : null,
      createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, expiresAt: t.expiresAt, revokedAt: part?.revokedAt ?? null, revokedBy: email(part?.revokedBy ?? null),
    })
  }
  const allowed = personalAgentAccessAllowed(app, organizationId)
  for (const g of oauth.organizationProjectGrants(organizationId)) {
    out.push({ id: g.id, kind: 'project_grant', user: g.user, client: g.client, label: `${g.client} (OAuth)`, status: !allowed ? 'disabled' : personalAccessFresh(app, g.user.id, organizationId) ? 'active' : 'sso', projects: [g.project],
      permissions: g.permissions, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt, expiresAt: null, revokedAt: null, revokedBy: null })
  }
  return out.sort((a, b) => (b.lastUsedAt ?? b.createdAt).localeCompare(a.lastUsedAt ?? a.createdAt))
}

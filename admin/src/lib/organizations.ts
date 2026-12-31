// 0.18 (WS-O2): organizations in the Studio. A typed client for the organizations API (contract: docs/guides/organizations.md and docs/reference/http-api.md,
// "Contract: organizations"), the query keys and hooks the switcher, the project list, the organization settings and
// Server admin › Organizations share, who may see what, and the friendly texts for quota and suspension errors.
// A server without organizations answers 404 on GET /v1/organizations: the Studio then hides every organization UI.
import { useQuery } from '@tanstack/react-query'
import { DatabaseBackup, Blocks, Fingerprint, FolderKanban, Gauge, Hand, History, IdCard, KeyRound, Mail, LogIn, Settings2, ShieldCheck, Sparkles, Users, BellRing, Trash2 } from 'lucide-react'
import { api, ApiError } from './api'
import { useAuth } from './auth'
import { storage } from './hooks'
import type { NavEnv, NavNode, NavTree } from './nav-tree'
import { create } from '@/components/app/store'
import type { AgentPolicy, DerivedTokens } from './agent'
import type { WriteScope } from './types'
import type { ActivityEvent } from './activity'
import type { BuiltinRole, BulkInviteResult, MemberPlan, OrgRoleDef } from './identity'
import type { TypeScope } from './types'

export type OrgRole = 'administrator' | 'developer' | 'member'
export const ORG_ROLES: OrgRole[] = ['administrator', 'developer', 'member']
export const ORG_ROLE_INFO: Record<OrgRole, { title: string; description: string }> = {
  administrator: { title: 'Administrator', description: 'Admin of every project in the organization. Manages members, projects, organization tokens, modules and plugins.' },
  developer: { title: 'Developer', description: 'Creates projects in the organization and moves projects into it.' },
  member: { title: 'Member', description: 'Opens the projects they are a member of and sees the organization\'s usage.' },
}

/** A short reference to an organization, as `GET /v1/projects/:pid` returns it. */
export interface OrgRef { id: string; name: string; slug: string; suspended?: boolean; suspendedAt?: string | null }
/** One row of `GET /v1/organizations`: the caller's organizations (all of them for the superadmin). */
export interface OrgSummary { id: string; name: string; slug: string; role: OrgRole | null; /** false for the superadmin in an organization they do not belong to */ member?: boolean; projectCount: number; memberCount: number; suspended: boolean; /** TES-830: the effective brand (the switcher shows the mark) */ brand?: import('./branding').BrandSummary | null }
/** Limits set by the superadmin. Missing or null = no limit. */
export interface OrgQuotas { projects?: number | null; members?: number | null; storageBytes?: number | null; apiRequestsPerMonth?: number | null }
/** `plugins` and `modules` are read here and changed with setPlugins and setModules (TES-677: PATCH refuses them). */
/** modules and plugins: what the organization turns off for its projects, { "<name>": false } (the same shape at every level). */
export interface OrgSettings { modules?: Record<string, boolean> | null; plugins?: Record<string, boolean> | null; defaultRole?: OrgRole | 'none' | null; /** TES-446 */ personalAgentAccess?: boolean; /** TES-830: the display name (images: lib/branding.ts) */ brand?: { name?: string | null } | null }
export interface Organization { id: string; name: string; slug: string; createdAt: string; suspended?: boolean; suspendedAt?: string | null; quotas: OrgQuotas; settings: OrgSettings; projectCount?: number; memberCount?: number; /** TES-830 */ brand?: import('./branding').BrandView }
export interface OrgUsageValues { projects: number; members: number; storageBytes: number; apiRequestsThisMonth: number
  /** feat/comment-attachments: storage by where the files come from. */
  /** TES-587: bytes by source: `assets` (the media library), `comments`, `forms`, `private` and plugin sources. */
  storageBySource?: Record<string, number> }
/** TES-831: one project of the organization read's `usageDetail`. `ai` (administrators only) is null where the AI module is off. */
export interface OrgUsageProject {
  id: string; name: string; archived: boolean; storageBytes: number; storageBySource: Record<string, number>
  ai?: { monthUsd: number; monthCalls: number; budget: { limitUsd: number; period: 'day' | 'week' | 'month'; spentUsd: number; over: boolean; resetsAt: string } | null } | null
}
/** `GET /v1/organizations/:oid?usage=detail`, flattened: the usage page in one read. History, AI spend and invitations are null where the caller may not see them. */
export interface OrgUsage {
  quotas: OrgQuotas; usage: OrgUsageValues & { apiRequestsThisMonth: number | null; scope?: 'projects' }
  members: { byRole: Record<OrgRole, number>; pendingInvitations: number | null }
  projects: OrgUsageProject[]
  apiRequestsByMonth: { month: string; requests: number }[] | null
  ai: { month: string; projects: number; monthUsd: number; monthCalls: number } | null
  limitedTo?: string[]
}
export interface OrgDetail { organization: Organization; role: OrgRole | null; usage?: OrgUsageValues }
export interface OrgMember { userId: string; email: string; name: string; role: OrgRole; status?: string
  /** TES-835: administrators only. */ twoFactor?: boolean; twoFactorRequired?: { state: import('./two-factor').TwoFactorState; deadline: string | null } }
export interface OrgInvitation { id: string; email: string; role: OrgRole; status?: string; createdAt?: string; expiresAt?: string }
export interface OrgProject { id: string; name: string; createdAt?: string; archivedAt?: string | null; organizationId?: string; role?: string | null; settings?: { defaultDataset?: string } }
export interface OrgToken { id: string; label: string; role: 'administrator' | 'developer'; prefix: string; createdAt: string; lastUsedAt: string | null; createdBy?: string | null
  /** 0.20 (WS-V): which MCP tools wait for a person (null = none), and its one-line summary. */
  agentPolicy?: AgentPolicy | null; policySummary?: string
  /** TES-532: requests per minute (REST and MCP); null = unlimited. */
  rateLimit?: number | null }
export interface OrgTokenCreated { token: OrgToken; secret: string; mcp?: { url?: string; claudeCode?: string } }
export interface InviteMemberResult { member?: OrgMember; invitation?: OrgInvitation; inviteUrl?: string; emailSent?: boolean }
/** `POST /v1/projects/:pid/transfer`. The dry run says what would change; the fields beyond from/to are optional. */
export interface TransferResult {
  dryRun: boolean
  project?: { id: string; name: string }
  from?: { id: string; name: string }
  to?: { id: string; name: string }
  /** Plain-language effects of the transfer (who gains or loses access, modules, tokens). */
  effects?: string[]
  warnings?: { code?: string; message: string }[]
}

/** TES-416: a project as the organization home's overview names it. */
export interface OrgProjectRef { id: string; name: string; dataset: string }
export interface OrgProjectStatus { done: number; total: number; next: { id: string; title: string; description: string; href: string } | null; health?: { status: 'ok' | 'warning' | 'error' | 'setup'; issues: { id: string; level: 'warning' | 'error'; title: string; detail: string; href: string }[] } }
/** TES-416: `GET /v1/organizations/:oid/overview`, the organization home in one read. Every part follows the caller's access. */
export interface OrgOverview {
  organization: { id: string; name: string; slug: string; createdAt: string; suspended: boolean; suspendedAt: string | null }
  role: OrgRole | null; superadmin: boolean; member: boolean
  can: { createProject: boolean; invite: boolean; manageSettings: boolean; readActivity: boolean }
  projects: {
    total: number; active: number; archived: number
    /** `unknown`: projects whose health only their admins see. */
    health: { healthy: number; warning: number; error: number; setup: number; unknown: number }
    setup: { complete: number; done: number; total: number }
    items: (OrgProjectRef & { status?: OrgProjectStatus })[]
    /** More active projects than the overview computes (100). */
    partial: boolean
  }
  /** `pendingInvitations`: administrators only (null for others). */
  members: { count: number; pendingInvitations: number | null }
  quotas: OrgQuotas
  usage: OrgUsageValues
  activity: { scope: 'organization' | 'projects' | 'none'; events: (ActivityEvent & { project: OrgProjectRef | null })[] }
  tasks: { open: number; /** TES-890: agents' calls that wait at the organization (part of `open`). */ outside: number; byProject: { project: OrgProjectRef; open: number }[]; /** TES-791: one row per document; `count` tasks of `kinds` (several about one document share a row). */
    items: { id: string; kind: string; kinds?: string[]; count?: number; title: string; summary: string; createdAt: string; project: OrgProjectRef; document?: { id: string; type: string; dataset: string; title: string } }[] }
  submissions: { unread: number; byProject: { project: OrgProjectRef; unread: number }[] }
}

const enc = encodeURIComponent
const base = (oid: string) => `/v1/organizations/${enc(oid)}`

export const orgApi = {
  list: () => api<{ organizations: OrgSummary[] }>('/v1/organizations').then((r) => r.organizations),
  /** TES-364: one page of organizations (`q` searches name and slug), with the total. */
  page: (q: { q?: string; page: number; pageSize: number; sort?: string; order: 'asc' | 'desc' }) => api<{ organizations: OrgSummary[]; total: number }>('/v1/organizations', { query: q }),
  create: (body: { name: string; slug?: string; administratorEmail?: string; currentPassword?: string; code?: string }) => api<{ organization: Organization }>('/v1/organizations', { body }),
  get: (oid: string) => api<OrgDetail>(base(oid)),
  overview: (oid: string) => api<OrgOverview>(`${base(oid)}/overview`), // TES-416
  patch: (oid: string, patch: { name?: string; slug?: string; settings?: Partial<OrgSettings>; quotas?: OrgQuotas; suspended?: boolean }) =>
    api<{ organization: Organization }>(base(oid), { method: 'PATCH', body: patch }),
  remove: (oid: string) => api(base(oid), { method: 'DELETE' }),
  members: (oid: string) => api<{ members: OrgMember[]; invitations?: OrgInvitation[] }>(`${base(oid)}/members`),
  invite: (oid: string, email: string, role: OrgRole, proof: { currentPassword?: string; code?: string } = {}) => api<InviteMemberResult>(`${base(oid)}/members`, { body: { email, role, ...proof } }),
  revokeInvitation: (oid: string, id: string) => api(`${base(oid)}/invitations/${enc(id)}`, { method: 'DELETE' }),
  setRole: (oid: string, userId: string, role: OrgRole, proof: { currentPassword?: string; code?: string } = {}) => api(`${base(oid)}/members/${enc(userId)}`, { method: 'PATCH', body: { role, ...proof } }), // TES-596: proof = the step-up
  removeMember: (oid: string, userId: string) => api(`${base(oid)}/members/${enc(userId)}`, { method: 'DELETE' }),
  projects: (oid: string) => api<{ projects: OrgProject[] }>(`${base(oid)}/projects`).then((r) => r.projects),
  createProject: (oid: string, body: { name: string; dataset?: string }) => api<{ project: { id: string; name: string } }>(`${base(oid)}/projects`, { body }),
  transfer: (pid: string, organizationId: string, dryRun: boolean) => api<TransferResult>(`/v1/projects/${enc(pid)}/transfer`, { body: { organizationId, dryRun } }),
  tokens: (oid: string) => api<{ tokens: OrgToken[] }>(`${base(oid)}/tokens`).then((r) => r.tokens),
  createToken: (oid: string, body: { label: string; role: OrgToken['role']; policy?: AgentPolicy | null; rateLimit?: number | null; currentPassword?: string; code?: string }) => api<OrgTokenCreated>(`${base(oid)}/tokens`, { body }),
  /** The agent policy and (TES-532) the rate limit of a token; a key left out keeps its value. */
  updateToken: (oid: string, id: string, patch: { policy?: AgentPolicy | null; rateLimit?: number | null; currentPassword?: string; code?: string }) => api<{ token: OrgToken }>(`${base(oid)}/tokens/${enc(id)}`, { method: 'PATCH', body: patch }),
  revokeToken: (oid: string, id: string, derived = false) => api(`${base(oid)}/tokens/${enc(id)}${derived ? '?derived=true' : ''}`, { method: 'DELETE' }),
  /** TES-976: the project tokens it created (a dry run of revoking it). */
  derivedTokens: (oid: string, id: string) => api<DerivedTokens>(`${base(oid)}/tokens/${enc(id)}?dryRun=true`, { method: 'DELETE' }),
  /** TES-831: the organization read with ?usage=detail: quotas, usage, per project storage and AI spend, members by role, API requests per month. */
  usage: async (oid: string): Promise<OrgUsage> => {
    const d = await api<OrgDetail & { usageDetail: Omit<OrgUsage, 'quotas' | 'usage' | 'limitedTo'>; limitedTo?: string[] }>(`${base(oid)}?usage=detail`)
    return { quotas: d.organization.quotas, usage: d.usage as OrgUsage['usage'], ...d.usageDetail, ...(d.limitedTo ? { limitedTo: d.limitedTo } : {}) }
  },
  setModules: (oid: string, modules: Record<string, boolean>) => api(`${base(oid)}/modules`, { method: 'PATCH', body: { modules } }),
  setPlugins: (oid: string, plugins: Record<string, boolean>) => api(`${base(oid)}/plugins`, { method: 'PATCH', body: { plugins } }),
  // feat/org-roles: organization roles (offered in every project of the organization), bulk role changes and invitations.
  roles: (oid: string) => api<{ roles: OrgRoleDef[]; builtin: BuiltinRole[]; permissions: string[] }>(`${base(oid)}/roles`),
  /** One role; `assignments` (where it is used) for administrators. */
  role: (oid: string, id: string) => api<{ role?: OrgRoleDef; assignments?: { projectId: string; projectName: string; userId: string; email: string; name: string }[] }>(`${base(oid)}/roles/${enc(id)}`),
  saveRole: (oid: string, id: string | null, body: { name: string; description: string; permissions: string[]; types: TypeScope; writeScope: WriteScope | null }) =>
    api<{ role: OrgRoleDef }>(id ? `${base(oid)}/roles/${enc(id)}` : `${base(oid)}/roles`, { method: id ? 'PATCH' : 'POST', body }),
  deleteRole: (oid: string, id: string, reassign?: string) => api<{ ok: true; moved: number; invitations: number }>(`${base(oid)}/roles/${enc(id)}`, { method: 'DELETE', query: reassign ? { reassign } : undefined }),
  /** Set one role (or remove) for people in some or all of the organization's projects; per-project results. */
  bulkMembers: (oid: string, body: { userIds: string[]; projectIds: string[] | 'all'; dryRun?: boolean; currentPassword?: string; code?: string } & ({ role: string } | { remove: true })) =>
    api<{ dryRun: boolean; changed: boolean; results: MemberPlan[]; summary: { projects: number; ok: number; failed: number } }>(`${base(oid)}/members`, { method: 'PATCH', body }),
  /** Invite several addresses to the organization, optionally with a role in some of its projects. */
  bulkInvite: (oid: string, body: { emails: string[]; role: OrgRole; projectIds?: string[] | 'all'; projectRole?: string; dryRun?: boolean; currentPassword?: string; code?: string }) =>
    api<BulkInviteResult>(`${base(oid)}/members`, { body }),
}

export const orgKeys = {
  list: ['organizations'] as const,
  detail: (oid: string) => ['organization', oid] as const,
  overview: (oid: string) => ['organization', oid, 'overview'] as const, // TES-416
  members: (oid: string) => ['organization', oid, 'members'] as const,
  projects: (oid: string) => ['organization', oid, 'projects'] as const,
  tokens: (oid: string) => ['organization', oid, 'tokens'] as const,
  usage: (oid: string) => ['organization', oid, 'usage'] as const,
  roles: (oid: string) => ['organization', oid, 'roles'] as const, // feat/org-roles
}

/** True when the server has no organizations API (before 0.18): the list route is missing. */
export const orgsUnsupported = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405) && e.code !== 'organization_not_found'

/**
 * The caller's organizations. `supported` is false on a server without organizations, so screens
 * hide the organization UI instead of showing an error.
 */
export function useOrganizations() {
  const { me } = useAuth()
  const enabled = !!me
  const q = useQuery({
    queryKey: orgKeys.list,
    queryFn: async () => { try { return await orgApi.list() } catch (e) { if (orgsUnsupported(e)) return null; throw e } },
    enabled, staleTime: 30_000,
  })
  const orgs = q.data ?? []
  return { ...q, orgs, supported: enabled && q.data !== null && q.data !== undefined, superadmin: !!me?.user.isInstanceAdmin }
}

/** The role to show: "Superadmin" where the instance admin is not a member, "Project member" for role null. */
export const orgRoleLabel = (o: Pick<OrgSummary, 'role' | 'member'>) => (o.member === false ? 'Superadmin' : o.role ? ORG_ROLE_INFO[o.role].title : 'Project member')

/**
 * The organization switcher shows when the person has several organizations to choose from. The superadmin's list is
 * every organization of the server, so on a server with one organization (TES-624, single-organization mode) it is gone.
 */
export const showOrgSwitcher = (orgs: OrgSummary[]) => orgs.length > 1

/**
 * TES-624: single-organization mode. While the server has exactly one organization, the Studio hides the switcher and All
 * organizations, Account opens on Profile, and an instance admin finds the organization's sections in Server admin
 * (/instance/organization/<section>). It follows the live count: the server's (GET /v1/auth/me `singleOrganization`), and
 * for the superadmin the list of every organization, so creating a second one brings the usual shape back at once.
 * `org`: the one organization (for the superadmin; others get their own summary when they belong to it).
 */
export function useSingleOrganization(): { single: boolean; org: OrgSummary | undefined; loading: boolean } {
  const { me } = useAuth()
  const o = useOrganizations()
  const single = o.superadmin && o.data ? o.orgs.length === 1 : !!me?.singleOrganization
  return { single: single && o.data !== null, org: single ? o.orgs[0] : undefined, loading: o.isLoading }
}

/** TES-624: an organization section inside Server admin (single-organization mode). */
export const adminOrgPath = (section?: string, sub?: string) => `/instance/organization${section ? `/${section}` : ''}${section && sub ? `/${sub}` : ''}`

const lastOrgTick = create(0)
/** The last organization this person worked in (per user, in this browser; storage wraps localStorage in try/catch). */
export const lastOrgStore = {
  get: (userId: string | undefined) => (userId ? storage.get<string | null>(`lastOrganization.${userId}`, null) : null),
  set: (userId: string | undefined, oid: string) => {
    if (!userId || lastOrgStore.get(userId) === oid) return
    storage.set(`lastOrganization.${userId}`, oid)
    lastOrgTick.set((n) => n + 1)
  },
}

/**
 * The organizations plus the current one: `preferred` (the open project's organization, or the one in the URL), else
 * the last one used, else the first. Re-renders when the switcher changes the last one.
 */
export function useCurrentOrg(preferred?: string) {
  const { me } = useAuth()
  lastOrgTick.use()
  const o = useOrganizations()
  return { ...o, current: pickCurrentOrg(o.orgs, lastOrgStore.get(me?.user.id), preferred), userId: me?.user.id }
}

/** The organization a project belongs to, from whichever field the server sends. */
export const projectOrgId = (p: { organizationId?: string | null; organization?: { id: string } | null } | undefined) => p?.organizationId ?? p?.organization?.id ?? undefined

/**
 * The current organization outside a project: the last one used if the person still belongs to it, else the first
 * they are a member of (TES-416: the superadmin's own organization, not whichever one sorts first), else the first.
 */
export function pickCurrentOrg(orgs: OrgSummary[], last: string | null, preferred?: string): OrgSummary | undefined {
  return orgs.find((o) => o.id === preferred) ?? orgs.find((o) => o.id === last) ?? orgs.find((o) => o.member !== false) ?? orgs[0]
}

/** What the person may do in an organization. The superadmin may do everything. */
export interface OrgAccess { role: OrgRole | null; superadmin: boolean; admin: boolean; developer: boolean; member: boolean }
export function orgAccess(role: OrgRole | null | undefined, superadmin: boolean): OrgAccess {
  const r = role ?? null
  const admin = superadmin || r === 'administrator'
  // role null: the person belongs only through project memberships; they still see the organization's projects and usage.
  return { role: r, superadmin, admin, developer: admin || r === 'developer', member: true }
}
/** May the person create projects in the organization (and move projects into it)? */
export const canCreateIn = (o: Pick<OrgSummary, 'role' | 'suspended'>, superadmin: boolean) => !o.suspended && orgAccess(o.role, superadmin).developer

export type OrgSectionId = 'general' | 'members' | 'roles' | 'projects' | 'tokens' | 'approvals' | 'two-factor' | 'single-sign-on' | 'sign-ins' | 'modules' | 'email' | 'usage' | 'activity' | 'ai' | 'client-details' | 'backups' | 'notifications' | 'deleted-projects'
/**
 * TES-881: the Server admin page that is the same thing at the server level (Email, API, AI…). While the server has one
 * organization the two are one page there: the server's part, then the organization's (single-organization mode).
 * `subs`: the organization page's own tabs that are sub-pages of the server item too (AI › Instructions), with `home`
 * the one its default page is; other sub-pages of the organization's page (an email), and an item of a shared one (a digest), stay its own.
 */
export interface OrgServerPair { item: string; subs?: string[]; home?: string
  /** The server sub-pages that carry the organization's part, when not all of `subs` (Activity: only Settings; its events are the server's). */
  partOn?: string[] }
/** TES-881: does the server page /instance/<item>[/<sub>] carry the organization's part of this pair? */
export const pairPartOn = (pair: OrgServerPair, sub: string | undefined) =>
  pair.subs ? !!sub && (pair.partOn ?? pair.subs).includes(sub) : !sub
export interface OrgNode extends NavNode {
  id: OrgSectionId
  /** The role that opens it (`administrator`, `developer`); without it, everyone in the organization has it. */ perm?: 'administrator' | 'developer'
  /** Its name in Server admin's list (one organization), where `label` is taken. */ adminLabel?: string
  /** TES-881: one of the organization's tools, in its sidebar (like a project's tools); the rest are its Settings. */ tool?: boolean
  /** TES-881: the same thing at the server level (see OrgServerPair). */ server?: OrgServerPair
}
/**
 * What decides which of an organization's pages a person has: their role in it, and its modules.
 * `moduleOn`: whether a module is on for the organization (TES-823); without it (not known yet, or the sidebar's few
 * links) the pages of modules show, and their screens say when the module is off.
 */
export const orgEnv = (a: OrgAccess, moduleOn: (name: string) => boolean = () => true): NavEnv => ({ can: (role) => (role === 'administrator' ? a.admin : a.developer), moduleOn })
/**
 * The pages of an organization (/organizations/:oid/settings/<section>), one tree (lib/nav-tree.ts) read by its sidebar, its
 * settings, Server admin with one organization and the assistant's location. Adding a page: an entry here, and its
 * screen in screens/organizations/sections.tsx. Administrators see everything; developers see General (read-only),
 * Projects and Usage; members see Projects (the ones they can open) and Usage.
 */
export const ORGANIZATION: NavTree<NavEnv, OrgNode> = {
  label: 'Organization settings',
  groups: ['Organization', 'Access', 'Resources'].map((g) => ({ id: g, label: g })),
  opensOn: (n) => !n.tool,
  nodes: [
    { id: 'general', label: 'General', icon: Settings2, group: 'Organization', hint: 'Name, slug and the default role for new users', perm: 'developer' },
    { id: 'projects', label: 'Projects', icon: FolderKanban, group: 'Organization', hint: 'The organization\'s projects: create and transfer', tool: true },
    { id: 'usage', label: 'Usage', icon: Gauge, group: 'Organization', hint: 'Quotas and what the organization uses', tool: true },
    // 0.34 (TES-365). TES-881: with one organization, Server admin › Activity lists its events; Archive and Settings are one page there.
    { id: 'activity', label: 'Activity', icon: History, group: 'Organization', hint: 'Who did what in the organization and its projects', perm: 'administrator', tool: true, server: { item: 'activity', subs: ['archive', 'settings'], partOn: ['settings'] } },
    // TES-925: the trash of projects. With one organization, Server admin › Deleted projects lists the same projects (no part of its own there).
    { id: 'deleted-projects', label: 'Deleted projects', icon: Trash2, group: 'Organization', hint: 'Projects that were deleted: restore one, or delete it for good', perm: 'administrator', server: { item: 'deleted-projects', subs: [] } },
    { id: 'members', label: 'Members', icon: Users, group: 'Access', hint: 'People in the organization and their roles', perm: 'administrator' },
    // feat/org-roles: custom roles for every project of the organization (administrators edit; everyone else reads them).
    { id: 'roles', label: 'Roles', icon: ShieldCheck, group: 'Access', hint: 'Custom roles offered in every project of the organization' },
    // TES-517 (B13): organization tokens and the agents people connected with their account (TES-446) on one page.
    // TES-881: "API" at every level (a project's Settings › API, Server admin › API).
    { id: 'tokens', label: 'API', icon: KeyRound, group: 'Access', hint: 'Organization tokens, and the agents people connected with their own account', perm: 'administrator', server: { item: 'tokens' } },
    // TES-890: the organization's approval rules; its projects can add to them. What waits is in the Inbox.
    { id: 'approvals', label: 'Approvals', icon: Hand, group: 'Access', hint: 'Rules for every project of the organization: who must approve what, how many people, and which calls of agents wait', perm: 'administrator', server: { item: 'approvals' } },
    // TES-835: required two-factor authentication for the organization's members.
    { id: 'two-factor', label: 'Two-factor', icon: ShieldCheck, group: 'Access', hint: 'Require two-factor authentication of members or some roles', perm: 'administrator' },
    // TES-582: the organization's own identity provider.
    { id: 'single-sign-on', label: 'Single sign-on', icon: IdCard, group: 'Access', hint: 'Let members sign in with Google Workspace, Microsoft Entra ID, Okta or another provider', perm: 'administrator', keywords: 'sso oidc openid google workspace microsoft entra azure okta keycloak identity provider login' },
    // The members' part of the server's security log. No `server` pair: Server admin › Live traffic › Sign-ins is everybody's.
    { id: 'sign-ins', label: 'Sign-ins', adminLabel: 'Member sign-ins', icon: LogIn, group: 'Access', hint: 'Sign-ins and failed attempts of the organization\'s members', perm: 'administrator' },
    { id: 'modules', label: 'Modules & plugins', icon: Blocks, group: 'Resources', hint: 'Optional modules and plugins for the organization\'s projects', perm: 'administrator', server: { item: 'modules' } },
    { id: 'email', label: 'Email', icon: Mail, group: 'Resources', hint: 'The email transport of the organization\'s projects and invitations', perm: 'administrator', server: { item: 'email' } }, // 0.22 (TES-333)
    // TES-925: one backup policy for every project. No `server` pair: Server admin › Backups is the whole server's archives.
    { id: 'backups', label: 'Backups', adminLabel: 'Project backups', icon: DatabaseBackup, group: 'Resources', hint: 'Back up every project of the organization by one policy, and see how it goes', perm: 'administrator' },
    // TES-823: the client details settings, and the IP policy of every log, for the organization's projects.
    { id: 'client-details', label: 'Client details', icon: Fingerprint, group: 'Resources', hint: 'What the organization\'s projects record about the client, and how every log keeps IP addresses', perm: 'administrator', server: { item: 'client-details' } }, // TES-838: the IP policy of every log; TES-888: the areas are its switches
    // The notifications module: the organization's rules, channels and digests (while the module is on for it).
    { id: 'notifications', label: 'Notifications', icon: BellRing, group: 'Resources', hint: 'Send activity of the organization and its projects to a team chat, email addresses or phones, as it happens or as a scheduled digest', perm: 'administrator', module: 'notifications', server: { item: 'notifications', subs: ['rules', 'channels', 'digests', 'log'], home: 'rules' } },
    // TES-551 (W-G2): instructions for every project of the organization (everyone who sees it reads them; administrators write).
    { id: 'ai', label: 'AI', icon: Sparkles, group: 'Resources', hint: 'Instructions, personas, agents and AI connections of the organization\'s projects: their voice, binding policy, the agents\' kill switch, providers and keys', server: { item: 'ai', subs: ['instructions', 'personas', 'agents'], home: 'instructions' } },
  ],
}
/** Is a module on for the organization: on for the server and not switched off by the organization. */
export const orgModuleOn = (settings: OrgSettings | undefined | null, instanceOn: (name: string) => boolean) => (name: string) => instanceOn(name) && settings?.modules?.[name] !== false
/**
 * TES-881, single-organization mode: where an organization page is in Server admin. A section with a server pair is
 * the pair's page (its default page, or the shared tab), marked #organization; the rest is /instance/organization/….
 */
export function adminOrgHref(section?: string, sub?: string): string {
  const pair = ORGANIZATION.nodes.find((s) => s.id === section)?.server
  if (!pair) return adminOrgPath(section, sub)
  if (sub && !pair.subs?.includes(sub)) return adminOrgPath(section, sub) // the organization's own sub-page (an email)
  const page = sub ?? pair.home
  return `/instance/${pair.item}${page ? `/${page}` : ''}${pairPartOn(pair, page) ? '#organization' : ''}`
}
export const orgSettingsPath = (oid: string, section?: OrgSectionId) => `/organizations/${enc(oid)}/settings${section ? `/${section}` : ''}`
/** TES-416: the organization's home (overview and its projects). */
export const orgHomePath = (oid: string) => `/organizations/${enc(oid)}`
/** TES-416: every organization the person can open, with their projects. */
export const ALL_ORGANIZATIONS_PATH = '/organizations'
/** TES-416: an organization by the id or the slug in a URL. */
export const findOrg = (orgs: OrgSummary[], key: string | undefined) => (key ? orgs.find((o) => o.id === key) ?? orgs.find((o) => o.slug === key) : undefined)

export { formatQuotaValue, quotaMessage } from './quota'

/** The texts for `423 organization_suspended` and for the suspended banner. */
export const SUSPENDED_TEXT = {
  title: 'This organization is suspended',
  description: 'Its projects are read-only: you can read, query and export content, but not change it. Administrators can still take access away: revoke tokens, connections, invitations and preview links, and remove people. The instance administrator can lift the suspension.',
}
export const isLastAdminError = (e: unknown) => e instanceof ApiError && e.code === 'last_administrator'
export const isSlugTaken = (e: unknown) => e instanceof ApiError && e.code === 'slug_taken'

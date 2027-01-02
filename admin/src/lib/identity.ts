// Identity (WS-B) wire types and small API helpers: roles, invitations, account, users admin, action labels.
import { sentenceCase } from './labels'
import { api } from './api'
import type { HandedOver, HandOverInput } from './handover'
import { saveBlob } from './download'
import type { Role, TypeScope, WriteScope, User } from './types'

export const PERMISSION_INFO: { id: string; label: string; desc: string }[] = [
  { id: 'content:read', label: 'Read', desc: 'Read drafts, history and validation issues' },
  { id: 'content:write', label: 'Write drafts', desc: 'Create, edit, discard and restore drafts' },
  { id: 'content:publish', label: 'Publish', desc: 'Publish, unpublish and delete documents' },
  { id: 'assets:write', label: 'Assets', desc: 'Upload and edit media' },
  { id: 'schema:write', label: 'Schema', desc: 'Change the content model (project-wide)' },
  { id: 'analytics:read', label: 'Analytics', desc: 'Traffic, latency, queries and the request log' }, // WS-N
  { id: 'activity:read', label: 'Activity', desc: 'The activity log: who did what, when and how (everyone sees their documents\' activity in History)' }, // 0.34 (TES-365)
  { id: 'firewall:write', label: 'Firewall', desc: 'Change the firewall: mode, rules, presets and bans' }, // TES-257
  { id: 'automations:read', label: 'Automations', desc: 'Read automations, versions and run history' }, // TES-281
  { id: 'automations:write', label: 'Build automations', desc: 'Save, enable and disable automations; manage their secrets' }, // TES-281
  { id: 'automations:run', label: 'Run automations', desc: 'Run automations by hand, retry and cancel runs' }, // TES-281
  { id: 'email:read', label: 'Email log', desc: 'Read the email log, email settings and suppressions' }, // WS-N
  { id: 'email:manage', label: 'Manage email', desc: 'Change email settings, send test emails, resend emails, manage suppressions' }, // WS-N
  { id: 'files:manage', label: 'Attachments', desc: 'Media › Attachments: comment attachments, form uploads and other files outside the library; download, delete, copy to the library' }, // TES-587
  { id: 'dictionary:register', label: 'Register strings', desc: 'Add missing UI strings to the dictionary; never changes existing ones' }, // WS-I 0.15
  { id: 'discussions:read', label: 'Read discussions', desc: 'Read the project\'s discussions and their posts (Discussions in the Workspace module)' }, // TES-585
  { id: 'discussions:write', label: 'Take part in discussions', desc: 'Start discussions, reply, edit and trash your own posts, react and follow' }, // TES-585
  { id: 'content:private-fields', label: 'Private fields', desc: 'Read and write personal data: the private fields of documents (internal notes, budgets, contacts) and form submissions; websites and viewers never see them' }, // TES-858, TES-865
  { id: 'mcp:manage', label: 'Manage MCP servers', desc: 'Make and change the project\'s MCP servers and their tokens that read; a token that writes needs an admin' }, // TES-1012
  { id: 'preview:share', label: 'Share preview links', desc: 'Share a draft or a release with someone without an account as a read-only page, and manage those links' }, // TES-561
  { id: 'ai:use', label: 'Use AI', desc: 'AI actions, the assistant and AI translation while the project may use the server\'s models (roles listed in Settings › AI get it too)' }, // 0.37 (TES-372)
  { id: 'admin', label: 'Admin', desc: 'Settings, datasets, members, tokens, webhooks' },
]
/** TES-820: a permission as people read it (its PERMISSION_INFO label), never the raw `content:write`. */
export const permissionLabel = (id: string): string => PERMISSION_INFO.find((x) => x.id === id)?.label ?? (id === 'content:create' ? 'Create only' : sentenceCase(id.replace(/:/g, ' ')))
export const permissionDescription = (id: string): string | undefined => PERMISSION_INFO.find((x) => x.id === id)?.desc

export interface CustomRole {
  id: string; projectId: string | null; name: string; description: string; permissions: string[]
  datasets: string[] | null; /** C15 */ types: TypeScope; /** TES-583 */ writeScope?: WriteScope | null; /** TES-583: writeScope in words */ writeLimit?: string
  createdAt: string; updatedAt: string; members?: number
  /** feat/org-roles: who defines the role: the project, or its organization (offered in all its projects; organizationId set). */
  source?: RoleSource; organizationId?: string | null
}
export type RoleSource = 'project' | 'organization'
/** feat/org-roles: an organization role, with how often it is used (GET /v1/organizations/:oid/roles). */
export interface OrgRoleDef extends CustomRole { source: 'organization'; organizationId: string; members: number; projects: number; invitations: number }
/** GET /v1/projects/:pid/roles: the built-in roles, the project's own and (feat/org-roles) its organization's. */
export interface ProjectRolesResponse { builtin: BuiltinRole[]; roles: CustomRole[]; organizationRoles?: CustomRole[] }
/** A role value of the Studio's selects: a built-in name, or a custom role id (rol_… project, orl_… organization). */
export const isCustomRoleId = (v: string) => v.startsWith('rol_') || v.startsWith('orl_')
/** The body that sets a role: { roleId } for a custom role, { role } for a built-in one. */
export const roleBody = (v: string) => (isCustomRoleId(v) ? { roleId: v } : { role: v })
export interface BuiltinRole { id: Role; name: Role; builtin: true; permissions: string[]; datasets: null; types: TypeScope }
export interface MemberRow extends User { role: Role; roleId: string | null; roleName: string | null; /** feat/org-roles */ roleSource?: RoleSource | null; twoFactor: boolean; joinedAt: string
  /** TES-835: a policy requires two-factor authentication and the member lacks it (admins only). */ twoFactorRequired?: { state: import('./two-factor').TwoFactorState; deadline: string | null }
  /** 2026-12-04: whether the profile is public on the project's websites; only while the profiles module is on. */ profilePublic?: boolean }

// ---------------------------------------------------------------- feat/org-roles: bulk role changes and bulk invitations
/** One person in a bulk role change (src/identity/bulk-members.ts MemberChange). */
export interface MemberChange { userId: string; email: string | null; name: string | null; action: 'change' | 'add' | 'remove' | 'unchanged' | 'skip'; from: string | null; to: string | null; reason?: 'not_activated' }
export interface PlanProblem { status: number; code: string; message: string; hint?: string; userId?: string }
/** The plan of one project: who gets what, and the problems that block it (all or nothing per project). */
export interface MemberPlan {
  project: { id: string; name: string; organizationId: string }
  ok: boolean; role: { label: string; source: 'builtin' | RoleSource; id: string | null } | null
  changes: MemberChange[]; problems: PlanProblem[]; counts: Record<MemberChange['action'], number>
  /** TES-985: a removal with `handOver`. */ handedOver?: HandedOver[]
}
/** PATCH /v1/projects/:pid/members. */
export interface BulkMembersResult extends MemberPlan { dryRun: boolean; changed: boolean }
/** One address of a bulk invitation. */
export interface InviteLine {
  email: string; status: 'invite' | 'add' | 'member' | 'invited' | 'invalid' | 'disabled' | 'rate_limited'; retryAfter?: number
  invitation?: unknown; member?: unknown; emailSent?: boolean; inviteUrl?: string; error?: { code: string; message: string }
}
/** POST …/invitations (project) or …/members (organization) with `emails`. */
export interface BulkInviteResult {
  dryRun: boolean; results: InviteLine[]; summary: Record<string, number>
  role: unknown; projects?: { projectId: string; name: string; role: string }[]
}
/** The project bulk routes (the Studio's Settings › Members and Admin › Users). */
/** 2026-12-04: one member (GET …/members/:uid): the list row plus the role in the project's organization. */
export interface MemberDetail extends Omit<MemberRow, 'names'> { names: import('./names').NameParts | null; emailVerifiedAt: string | null; organization: { id: string; name: string; role: string | null } | null }
export const memberKey = (pid: string, uid: string) => ['members', pid, 'one', uid] as const
export const membersApi = {
  one: (pid: string, uid: string) => api<{ member: MemberDetail }>(`/v1/projects/${encodeURIComponent(pid)}/members/${encodeURIComponent(uid)}`).then((r) => r.member),
  /**
   * The export (GET …/members/export), downloaded as a file: every member (with `role`, `profile` and `twoFactor`, the
   * members the list's filters show) or the selected ones (`ids`), with the profile fields the caller may see.
   */
  async download(pid: string, opts: { format: 'csv' | 'json'; ids?: string[]; role?: string; profile?: 'public' | 'private'; twoFactor?: 'on' | 'off' }): Promise<number> {
    const path = `/v1/projects/${encodeURIComponent(pid)}/members/export`
    const text = await api<string>(path, { query: { format: opts.format, ids: opts.ids?.length ? opts.ids.join(',') : undefined, role: opts.role, profile: opts.profile, twoFactor: opts.twoFactor }, text: true })
    const name = `members-${pid}-${new Date().toISOString().slice(0, 10)}.${opts.format}`
    saveBlob(text, name, opts.format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json')
    return opts.format === 'json' ? (JSON.parse(text).count as number) : Math.max(0, text.trim().split('\r\n').length - 1)
  },
  bulk: (pid: string, body: { userIds: string[]; dryRun?: boolean; currentPassword?: string; code?: string } & ({ role?: string; roleId?: string } | { remove: true; handOver?: HandOverInput })) =>
    api<BulkMembersResult>(`/v1/projects/${encodeURIComponent(pid)}/members`, { method: 'PATCH', body }),
  bulkInvite: (pid: string, body: { emails: string[]; role?: string; roleId?: string; dryRun?: boolean; currentPassword?: string; code?: string }) =>
    api<BulkInviteResult>(`/v1/projects/${encodeURIComponent(pid)}/invitations`, { body }),
}
/** Addresses from a pasted list: separated by commas, semicolons, spaces or new lines; lower case, without duplicates. */
export function parseEmailList(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((x) => x.trim().replace(/^<|>$/g, '').toLowerCase()).filter(Boolean))]
}
/** At most this many addresses per bulk invitation (the server's cap). */
export const MAX_BULK_INVITES = 100

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired'
export interface Invitation {
  id: string; projectId: string | null; email: string; role: Role; roleId: string | null; roleName: string | null; roleLabel: string
  instanceAdmin: boolean; invitedBy: string | null; invitedByName: string | null; status: InvitationStatus
  createdAt: string; expiresAt: string; lastSentAt: string | null; sendCount: number; acceptedAt: string | null
}
export interface InviteResult { invitation: Invitation; inviteUrl?: string; emailSent: boolean; emailError?: string }
export interface InvitePreview { status: InvitationStatus; email: string; expiresAt: string; role: string; project: { id: string; name: string } | null; invitedBy: string | null; accountExists: boolean
  /** 0.18 */ organization?: { id: string; name: string } | null
  /** TES-830: the inviting project's brand (or its organization's), else the organization's */ brand?: import('./branding').BrandSummary | null }

/** TES-377: a device parsed from a user agent by the server (src/identity/device.ts). */
export interface DeviceInfo { browser: string; os: string | null; type: 'desktop' | 'mobile' | 'tablet' | 'script' | 'unknown' }
export interface SessionInfo {
  id: string; createdAt: string; lastSeenAt: string; expiresAt: string; ip: string | null; userAgent: string | null; current: boolean
  /** TES-429: a "Remember me" sign-in, and which limit ends it (idle: without activity; max: the absolute maximum). */
  remember?: boolean; endsBy?: 'idle' | 'max'
  /** TES-377: the device, and the country and method of the sign-in that opened the session (null when unknown). */
  device?: DeviceInfo; country?: string | null; method?: string | null
  /** TES-693: until when this session's sensitive changes need no new password or code ("Don't ask again"), or null. */
  stepUpUntil?: string | null
}

/** TES-377: one entry of a sign-in history (GET /v1/instance/users/:id/sign-ins, GET /v1/auth/sign-ins). */
export interface SignIn {
  id: string; ts: string; outcome: 'success' | 'failed'; result: 'signed_in' | 'failed' | 'blocked' | 'two_factor_failed' | 'locked'
  method: string | null; reason: string | null; ip: string | null; userAgent: string | null; device: DeviceInfo; country: string | null; session: string | null
}
export interface SignInPage { signIns: SignIn[]; total: number; page: number; pageSize: number; pages: number }
export interface AccountInfo { user: User; hasPassword: boolean; twoFactor: { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number }; sessions: SessionInfo[]
  /** TES-1008: what a session limited to one organization may not change here; null in every other session. */
  closed?: { password: boolean; twoFactorSetup: boolean } | null }

export interface UserRow extends User { twoFactor: boolean; /** TES-835 */ twoFactorRequired?: { state: import('./two-factor').TwoFactorState; deadline: string | null }; projectCount: number; hasPassword: boolean
  /** TES-505: the organizations the person belongs to (sorted by name). */
  organizationCount: number; organizations: { id: string; name: string; role: OrganizationRole }[]
  /** TES-791: how many projects the person holds with each role, highest role first (the Role column). */
  projectRoles?: { role: Role; count: number }[] }
export interface UserDetail {
  user: User; hasPassword: boolean; twoFactor: boolean; projects: { id: string; name: string; role: Role; roleId: string | null; roleName: string | null; roleSource?: RoleSource | null; organizationId?: string; joinedAt: string }[]; sessions: number
  /** TES-597: the personal agent tokens and connected apps the user holds (Sign out everywhere revokes them). */
  agentAccess?: AgentAccessRevoked
  /** 0.18 (WS-O1): the user's organizations with the organization role. */
  organizations: { id: string; name: string; slug: string; role: OrganizationRole }[]
}
export type OrganizationRole = 'administrator' | 'developer' | 'member'


/** TES-597: what an account recovery revoked: personal agent tokens and connected apps (OAuth). */
export interface AgentAccessRevoked { tokens: number; apps: number }
/** TES-597 (review): a project, organization or instance token the person created; recovery keeps it and lists it. */
export interface CreatedToken { kind: 'project' | 'organization' | 'instance'; id: string; label: string; prefix: string; where: string; createdAt: string; url: string }
/** What a recovery answers. */
export interface RecoveryAnswer { agentAccessRevoked?: AgentAccessRevoked; createdTokens?: CreatedToken[] }
/** "1 agent token and 2 connected apps revoked; 1 token you created still works (see the email)" (null when nothing to say). */
export function revokedText(r: RecoveryAnswer | undefined): string | null {
  const a = r?.agentAccessRevoked
  const parts = a ? [a.tokens ? `${a.tokens} agent token${a.tokens === 1 ? '' : 's'}` : '', a.apps ? `${a.apps} connected app${a.apps === 1 ? '' : 's'}` : ''].filter(Boolean) : []
  const kept = r?.createdTokens?.length ?? 0
  const out = [parts.length ? `${parts.join(' and ')} revoked` : '', kept ? `${kept} project, organization or instance token${kept === 1 ? '' : 's'} kept (listed in the email)` : ''].filter(Boolean)
  return out.length ? out.join('; ') : null
}

export const accountApi = {
  get: () => api<AccountInfo>('/v1/auth/account'),
  revokeSession: (id: string) => api(`/v1/auth/sessions/${id}`, { method: 'DELETE' }),
  revokeOthers: () => api<{ revoked: number } & RecoveryAnswer>('/v1/auth/sessions/revoke-others', { method: 'POST' }),
  update: (body: { name?: string; /** 2026-12-04: the name in parts */ names?: Record<string, string | null> | null; password?: string; currentPassword?: string; code?: string; /** TES-597 */ revokeAgentAccess?: boolean }) => api<{ user: User } & RecoveryAnswer>('/v1/auth/me', { method: 'PATCH', body }),
  changeEmail: (email: string, proof: { currentPassword?: string; code?: string }) => api<{ ok: true; emailSent: boolean }>('/v1/auth/email', { body: { email, ...proof } }), // TES-537: a step-up confirmation
  setup2fa: (proof: { currentPassword?: string; code?: string }) => api<{ secret: string; otpauthUrl: string }>('/v1/auth/2fa/setup', { body: proof }),
  enable2fa: (code: string) => api<{ recoveryCodes: string[] }>('/v1/auth/2fa/enable', { body: { code } }),
  disable2fa: (code: string) => api('/v1/auth/2fa/disable', { body: /^\d{6}$/.test(code.trim()) ? { code: code.trim() } : { recoveryCode: code } }),
  regenerateCodes: (code: string) => api<{ recoveryCodes: string[] }>('/v1/auth/2fa/recovery-codes', { body: { code } }),
}

/** Human labels for activity actions ("member.role_changed" → "Member role changed"), for summaries the server did not write. */
export function actionLabel(a: string): string {
  const MAP: Record<string, string> = {
    'auth.login': 'Signed in', 'auth.login_failed': 'Failed sign-in', 'auth.logout': 'Signed out',
    'auth.password.changed': 'Password changed', 'auth.password.reset_requested': 'Password reset requested', 'auth.password.reset': 'Password reset',
    'auth.email.change_requested': 'Email change requested', 'auth.email.changed': 'Email changed', 'auth.session.revoked': 'Session revoked',
    'auth.2fa.enabled': '2FA enabled', 'auth.2fa.disabled': '2FA disabled', 'auth.2fa.reset': '2FA reset by admin', 'auth.2fa.recovery_used': 'Recovery code used', 'auth.2fa.recovery_regenerated': 'Recovery codes regenerated',
    // 0.34 (TES-365): content and media events of the activity log (they were content.published, … in the audit log).
    'document.created': 'Created', 'document.edited': 'Edited', 'document.published': 'Published', 'document.unpublished': 'Unpublished',
    'document.deleted': 'Deleted', 'document.discarded': 'Discarded', 'document.restored': 'Restored', 'document.duplicated': 'Duplicated',
    'document.translated': 'Translated', 'document.bulk': 'Changed documents', 'document.purged': 'Deleted permanently', // 0.40 (TES-387)
    'asset.uploaded': 'Uploaded', 'asset.replaced': 'Replaced', 'asset.updated': 'Updated', 'asset.deleted': 'Deleted', 'asset.restored': 'Restored', 'asset.purged': 'Deleted permanently',
    'mcp.tool': 'MCP tool call', 'request.denied': 'Denied request', 'agent.action': 'AI action', 'agent.review_approved': 'Approved', 'agent.review_rejected': 'Rejected',
    'activity.exported': 'Activity exported', 'activity.archived': 'Activity archived', 'activity.purged': 'Activity deleted after retention', 'activity.settings_updated': 'Activity settings changed',
    'schema.saved': 'Schema saved', 'user.reset_link': 'Reset link created',
    'analytics.settings_updated': 'Analytics settings changed', 'analytics.erased': 'Analytics data erased', 'analytics.alert_tested': 'Test alert sent', // WS-A
    'project.archived': 'Project archived', 'project.unarchived': 'Project unarchived', // WS-G (TES-209)
  }
  if (MAP[a]) return MAP[a]
  const s = a.replace(/[._]/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Short device description ("Chrome on macOS") from the server's parsed device, or from a user agent string. */
export function deviceOf(ua: string | null, device?: DeviceInfo | null): string {
  if (device && device.type !== 'unknown') return device.os ? `${device.browser} on ${device.os}` : device.browser
  if (!ua) return 'Unknown device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|undici/i.test(ua) ? 'Script' : 'Browser'
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

/** TES-377: desktop, mobile or tablet, from the server's parsed device or a user agent. */
export function deviceKind(ua: string | null, device?: DeviceInfo | null): DeviceInfo['type'] {
  if (device) return device.type
  if (!ua) return 'unknown'
  return /iPad|Tablet/.test(ua) ? 'tablet' : /Mobi|iPhone|Android/.test(ua) ? 'mobile' : 'desktop'
}

const regionNames = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }) } catch { return null } })()
/** TES-377: "Slovakia" for "SK" (the code itself when the browser has no names). */
export function countryName(code: string | null | undefined): string | null {
  if (!code) return null
  try { return regionNames?.of(code) ?? code } catch { return code }
}

/** TES-377: how someone signed in, in words. */
export function signInMethodLabel(m: string | null | undefined): string {
  const MAP: Record<string, string> = { password: 'Password', 'password+totp': 'Password + 2FA', 'password+recovery_code': 'Password + recovery code', invitation: 'Invitation', setup: 'First-run setup' }
  return m ? MAP[m] ?? m : 'Unknown'
}

/**
 * Read the ticket of a link the server sent (#ticket=…: invitation, reset, email change, sign-in and step-up links) and
 * drop it from the address bar. TES-680: the fragment never reaches a server, an access log or a Referer.
 */
const taken = new Map<string, string>()
export function takeTicket(): string | null {
  const url = new URL(window.location.href)
  const t = new URLSearchParams(url.hash.replace(/^#/, '')).get('ticket') ?? taken.get(url.pathname) ?? null
  if (t) {
    taken.set(url.pathname, t) // survives StrictMode double mounts and re-renders
    url.hash = ''
    try { window.history.replaceState(window.history.state, '', url.pathname + url.search) } catch { /* ignore */ }
  }
  return t
}

/** TES-583: a limit on changes in words without a project (an organization role, a credential for several projects): the names as they are written. */
export const plainLimit = (s: WriteScope | null | undefined): string | undefined => (!s ? undefined : s.unreadable ? 'nothing: the limit cannot be read'
  : [s.filter && `documents where ${s.filter}`, s.fields && `only the field${s.fields.length === 1 ? '' : 's'} ${s.fields.join(', ')}`,
    s.locales && `only the language${s.locales.length === 1 ? '' : 's'} ${s.locales.join(', ')}`].filter(Boolean).join(', '))

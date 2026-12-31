import type { TypeScope } from '../store/types.ts'
import type { AgentTag, ApiToken, Permission, Role, TokenRole, User } from '../store/types.ts'
import { PERMISSIONS, TOKEN_ROLES } from '../store/types.ts'
import { NO_WRITE_SCOPES, WRITE_SCOPE_EXCLUDES, bindWriteScope, joinWriteScopes, reportedWriteScopesOf, writeScopesWithin, type BoundWriteScope, type WriteScope } from './write-scope.ts'
import type { ReadLimit } from './read-limit.ts' // TES-1012
import { SepareError, forbidden, unauthorized } from '../lib/errors.ts'
import type { PersonalToken } from '../agent/credentials.ts'
import type { OrganizationRole, OrganizationToken } from '../organizations/store.ts'
import { INSTANCE_SCOPE_PERMISSIONS, type InstancePermission, type InstanceToken } from '../identity/instance-tokens.ts'

export type Principal =
  /**
   * WS-O: `agent` is set when an agent credential acts as this user (instance-level MCP tools); see src/mcp/credential.ts.
   * 0.18 (WS-O1): `organizationScope` limits such a principal to some organizations (TES-446: the organizations its
   * agent credential reaches); projects and organizations elsewhere are out of reach. `organizationExcluded` removes
   * organizations from an unscoped principal (an instance admin's credential that an organization revoked or turned off).
   * `organizationReadOnly` refuses organization writes (true, or the organizations where the credential's permissions
   * do not include admin). TES-714: `organizationProjects` limits it, per organization, to some projects (the part of an
   * agent credential limited to projects): those projects only, and organization reads filtered to them (OrgCaller.projects).
   */
  | { kind: 'user'; user: User; csrf?: string; agent?: AgentTag; organizationScope?: string[] | null; organizationExcluded?: string[]; organizationReadOnly?: boolean | string[]
    organizationProjects?: Record<string, string[]>
    /**
     * TES-493: "See as another user" (src/identity/see-as.ts). `user` is the person being seen as; `seeAs` names the
     * admin who really acts (the activity log records "<admin> as <user>") and the limits of the mode. `projectScope`
     * limits the principal to some projects (a project admin sees as a member inside that project only); a see-as
     * started by an organization administrator uses `organizationScope`.
     */
    seeAs?: SeeAsTag; projectScope?: string[] }
  /** WS-O: `via` tags writes made through an internal MCP dispatch ('mcp'); default 'api' */
  | { kind: 'token'; token: ApiToken; via?: string }
  /** WS-O: a user-level agent credential (personal access token or multi-project OAuth grant). Only accepted on /mcp,
   *  where it is turned into a per-project token principal; everywhere else it has no permissions. */
  | { kind: 'personal'; user: User; credential: PersonalToken; client?: string }
  /**
   * 0.18 (WS-O1): an organization token (tsg_…), the agents' master token for one organization. On project routes it
   * becomes a per-project token principal (src/organizations/access.ts orgTokenView); on organization routes it acts
   * with its role inside its organization only.
   */
  | { kind: 'organization'; token: OrganizationToken; via?: string }
  /**
   * TES-475: an instance token (tsi_…), a service credential for the whole instance. Scope `read`: on project routes it
   * becomes a per-project read token (src/identity/instance-tokens.ts instanceTokenView, through Identity.access);
   * scope `ops`: instance operations only (instancePermissions below). Expiry, revocation and the IP allowlist are
   * checked when the secret is resolved (src/server/http.ts).
   */
  | { kind: 'instance'; token: InstanceToken; via?: string }
  | { kind: 'anonymous' }

/**
 * 0.37 (TES-372): `ai:use` is never part of a role's list: resolveAccess grants it per project from settings.ai
 * (see withAi below), so the lists here are the permissions without it.
 */
const ROLE_BASE: Permission[] = PERMISSIONS.filter((p) => p !== 'ai:use')

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ROLE_BASE,
  admin: ROLE_BASE,
  // 0.17 (WS-C): everything but `admin` (members, tokens, webhooks, CORS, datasets and project settings stay with admins).
  // The write-only permissions (form intake, dictionary registration) are for special tokens, not roles.
  // 0.34 (TES-365): the activity log (activity:read) stays with admins unless a custom role grants it.
  developer: ROLE_BASE.filter((p) => p !== 'admin' && p !== 'content:create' && p !== 'dictionary:register' && p !== 'activity:read' && p !== 'files:manage' && p !== 'mcp:manage'), // TES-587: Attachments stays with admins too
  editor: ['content:read', 'content:write', 'content:publish', 'assets:write', 'automations:read', 'automations:run', 'discussions:read', 'discussions:write', 'preview:share', 'content:private-fields'], // TES-281: editors see and start automations; TES-561: whoever may publish may share a preview
  // 0.17 (WS-C): Sanity's contributor: drafts and assets, never publish (agents draft, humans publish).
  // TES-585: project members take part in the project's discussions; viewers read them.
  // TES-858: the people who edit content read and write its private fields; viewers (and read tokens, the websites') do not.
  // TES-865: the same permission reads form submissions (visitors' personal data; src/content/visibility.ts scopeReadsIn).
  contributor: ['content:read', 'content:write', 'assets:write', 'discussions:read', 'discussions:write', 'content:private-fields'],
  viewer: ['content:read', 'discussions:read'],
}

/** Agent tokens by default: the contributor role (read + draft writes + assets, no publish). */
export const AGENT_DEFAULT_PERMISSIONS: Permission[] = ROLE_PERMISSIONS.contributor

/** TES-493: who really acts while a session sees Separe as another user, and the limits of that mode. */
export interface SeeAsTag {
  id: string
  admin: { id: string; name: string; email: string }
  scope: 'instance' | 'organization' | 'project'
  scopeId: string | null
  readOnly: boolean
  startedAt: string
  expiresAt: string
}
/** TES-493: does a user principal reach this project (see-as sessions of project admins are limited to their project)? */
export function inProjectScope(p: Principal, projectId: string): boolean {
  return p.kind !== 'user' || !p.projectScope || p.projectScope.includes(projectId)
}

/**
 * TES-582: what a Studio session reaches, when that is less than its person does (src/auth/sso/reach.ts decides it).
 * It travels on the session's `user` object, not beside it, because that object is what the code hands on: whoever
 * asks for the access of "this user" later (a stream that checks again, a file link, a lookup by role) asks with the
 * limit still on it. A symbol, so it is never part of a JSON answer.
 */
export interface SessionReach {
  /** the one organization a session of single sign-on opens; null: every organization of the person */
  only: string | null
  /** organizations that ask for single sign-on, which this session does not have */
  closed: readonly string[]
  /** the session does not carry the person's instance admin rights */
  noAdmin: boolean
}
const SESSION_REACH = Symbol('separe.sessionReach')
/** The limit of the session this user object came from, or null (a full session, or a user read from the store). */
export const reachOf = (user: object | null | undefined): SessionReach | null => (user as { [SESSION_REACH]?: SessionReach } | null | undefined)?.[SESSION_REACH] ?? null
/** The same user as a session with this reach sees them. */
export function withReach<U extends { isInstanceAdmin: boolean }>(user: U, reach: SessionReach | null): U {
  if (!reach) return user
  return { ...user, isInstanceAdmin: user.isInstanceAdmin && !reach.noAdmin, [SESSION_REACH]: reach } as U
}
/** Does the session of this user object open the organization? Always true for a user without a limit. */
export function userReaches(user: object | null | undefined, organizationId: string | null | undefined): boolean {
  const r = reachOf(user)
  if (!r) return true
  if (organizationId && r.closed.includes(organizationId)) return false
  return !r.only || r.only === organizationId
}

/** TES-446: does a user principal (an agent credential acting as its user) reach this organization? */
export function inOrganizationScope(p: { user?: object; organizationScope?: string[] | null; organizationExcluded?: string[] }, organizationId: string | null | undefined): boolean {
  if (!userReaches(p.user, organizationId)) return false // TES-582
  if (organizationId && p.organizationExcluded?.includes(organizationId)) return false
  return !p.organizationScope || (!!organizationId && p.organizationScope.includes(organizationId))
}
/**
 * TES-714: the projects of an organization a user principal is limited to (an agent credential whose part there names
 * projects), or null when it has no such limit there.
 */
export function projectLimitIn(p: Principal, organizationId: string | null | undefined): string[] | null {
  if (p.kind !== 'user' || !p.organizationProjects || !organizationId) return null
  return p.organizationProjects[organizationId] ?? null
}
/**
 * Does a principal reach this project: its organization scope (TES-446), a see-as session's project scope (TES-493) and
 * a credential's project limit in the organization (TES-714)? Non-user principals are judged elsewhere (true here).
 */
export function reachesProject(p: Principal, project: { id: string; organizationId: string | null | undefined }): boolean {
  if (p.kind !== 'user') return true
  if (!inOrganizationScope(p, project.organizationId) || !inProjectScope(p, project.id)) return false
  const limit = projectLimitIn(p, project.organizationId)
  return !limit || limit.includes(project.id)
}
/** TES-446: may the principal change this organization (agent credentials without admin there may not)? */
export function organizationReadOnlyIn(p: { organizationReadOnly?: boolean | string[] }, organizationId: string): boolean {
  return Array.isArray(p.organizationReadOnly) ? p.organizationReadOnly.includes(organizationId) : !!p.organizationReadOnly
}

/** 0.17 (WS-C): the built-in role whose permissions equal `perms` exactly (owner never), or null for a custom list. */
export function roleForPermissions(perms: readonly Permission[]): TokenRole | null {
  const want = [...expand([...perms])].sort().join(' ')
  for (const r of TOKEN_ROLES) if ([...expand(ROLE_PERMISSIONS[r])].sort().join(' ') === want) return r
  return null
}

/** The permission list a token role stands for (admin: just `admin`, which expands to everything). */
export const tokenRolePermissions = (r: TokenRole): Permission[] => (r === 'admin' ? ['admin'] : ROLE_PERMISSIONS[r])

/** The permissions a token holds: its role's, or its custom list. */
const tokenPermissions = (t: Pick<ApiToken, 'role' | 'permissions'>): Permission[] => (t.role ? tokenRolePermissions(t.role) : t.permissions)

/** Permissions a custom role may grant ("admin" stays with the built-in roles: it is project-wide by nature). */
export const CUSTOM_ROLE_PERMISSIONS: Permission[] = PERMISSIONS.filter((p) => p !== 'admin')

/**
 * A custom role (TES-030). null scopes mean "unrestricted". `source` says who defines it: the project (`projectId`
 * set), or its organization (feat/org-roles: `organizationId` set, offered in every project of that organization, no
 * dataset scope). Both resolve through the same path: a membership's Grant carries it and resolveAccess applies it.
 */
export interface CustomRole {
  id: string
  source: 'project' | 'organization'
  /** The project of a project role; null for an organization role. */
  projectId: string | null
  /** The organization of an organization role; null for a project role. */
  organizationId: string | null
  name: string
  description: string
  permissions: Permission[]
  /** Datasets the role applies to. */
  datasets: string[] | null
  /** C15: the document types the role reads and writes (`write` always within `read`; see TypeScope). */
  types: TypeScope
  /** TES-583: the documents and fields the role may change (inside `types.write`); null = no limit. */
  writeScope: WriteScope | null
  createdAt: string
  updatedAt: string
}

/** What a membership resolves to: a built-in role, optionally overridden by a custom role. */
export interface Grant { role: Role; custom?: CustomRole | null }

/** Permissions that grant no read access on their own (form intake tokens, dictionary key registration). */
const WRITE_ONLY_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(['content:create', 'dictionary:register'])

/**
 * TES-816: the permissions that work on content and so include reading it. Every other permission (analytics, the
 * email log, automations, activity, the firewall, other files, AI, discussions, preview links) reads only its own area:
 * a credential needs `content:read` itself to read drafts, private datasets, history or the schema.
 */
const CONTENT_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(['content:write', 'content:publish', 'assets:write', 'schema:write'])

export function expand(perms: Permission[]): Set<Permission> {
  const s = new Set(perms)
  if (s.has('admin')) for (const p of PERMISSIONS) s.add(p)
  // WS-I (0.15): whoever may edit the dictionary may also register missing keys in it.
  if (s.has('content:publish')) s.add('dictionary:register')
  // TES-585: whoever may write in discussions may read them.
  if (s.has('discussions:write')) s.add('discussions:read')
  // TES-816: only content permissions imply reading content (never analytics:read, email:read, … on their own).
  if ([...s].some((p) => CONTENT_PERMISSIONS.has(p))) s.add('content:read')
  return s
}

/**
 * TES-816: does the access read anything at all (content, or the area of a module permission such as analytics:read)?
 * False for write-only credentials (content:create, dictionary:register) and for no access.
 */
export const readsAnything = (a: Pick<Access, 'perms'>): boolean => [...a.perms].some((p) => !WRITE_ONLY_PERMISSIONS.has(p))

export interface Access {
  principal: Principal
  projectId: string
  role?: Role
  /** Set when the member's role is a custom role: the project's own, or an organization role (`source`). */
  customRole?: { id: string; name: string; source: CustomRole['source'] }
  perms: Set<Permission>
  /** null = all datasets */
  datasets: string[] | null
  /** C15: the document types this principal reads and writes (one scope for roles, tokens and agent credentials). */
  types: TypeScope
  /**
   * C15: the scope of the person an agent credential acts for (a personal agent token, an OAuth grant), when that
   * person's custom role limits types. Reads and writes stay within both scopes. Absent for everyone else.
   */
  userTypes?: TypeScope
  /**
   * TES-583: the write scopes this access is held to: the role's or the token's own, the person's an agent credential
   * acts for, the agent's a token acts as. Every one must allow a write; empty = no limit. Required, so that whoever
   * builds an access has to say it (src/content/write-scope.ts applies them).
   */
  writeScopes: readonly BoundWriteScope[]
  /** TES-534: more type scopes that also apply (a plugin job never reads or writes more than the context that scheduled it). */
  extraTypes?: TypeScope[]
  /** TES-1012: the documents that exist for the callers of a custom MCP server (src/auth/read-limit.ts); absent = no such limit. */
  readLimit?: ReadLimit
  /**
   * TES-850: more principals whose restricted documents also bound this access (an agent run reads and changes no
   * restricted or locked document its starter could not): `admin` sees every one, else `person` (null: a token
   * without a person) is held to the lists like any member. src/sharing/service.ts applies them.
   */
  sharingCap?: { admin: boolean; person: string | null }[]
  author: string
  /** WS-D: tag stored on revisions written by this principal (tokens/agents) */
  agent?: AgentTag
  /** 0.18 (WS-O1): the organization of the project (set by Identity.access). */
  organizationId?: string | null
  /** 0.18 (WS-O1): set when the access comes from the caller's organization role (administrators are admin of every project). */
  organizationRole?: OrganizationRole | null
}

/**
 * The built-in role an access acts with, for people and agents to read: a member's role, else a project token's role
 * (viewer … admin); null for a token with a custom permission list (a custom role is in `customRole`).
 */
export function roleOf(a: Access): string | null {
  return a.role ?? (a.principal.kind === 'token' ? a.principal.token.role ?? null : null)
}

/**
 * 0.37 (TES-372): what decides `ai:use` in a project (src/ai/access.ts aiAccessContext): settings.ai.enabled, the roles
 * allowed to use AI (built-in role names and custom role ids), and whether the project has an LLM at all.
 */
export interface AiAccessContext { enabled: boolean; roles: string[]; provider: boolean }

/**
 * 0.37 (TES-372): `ai:use` per project. Never from a role list or `admin` alone:
 * - instance admins: always, when the project has an LLM (also while the project has AI off);
 * - members: when AI is on and their role (built-in name, or custom role id) is in settings.ai.roles, or their custom
 *   role grants ai:use;
 * - tokens: when AI is on and the token was given ai:use, or its role is in settings.ai.roles; the per-project view of
 *   a personal credential carries its user's ai:use (already decided for the user).
 * Without a context (callers that never use AI) nobody holds it.
 */
function withAi(perms: Set<Permission>, ai: AiAccessContext | null | undefined, o: { instanceAdmin?: boolean; explicit?: boolean; role?: string | null; inherited?: boolean }): Set<Permission> {
  perms.delete('ai:use')
  if (!ai?.provider) return perms
  if (o.instanceAdmin || (o.inherited && o.explicit) || (ai.enabled && (o.explicit || (!!o.role && ai.roles.includes(o.role))))) perms.add('ai:use')
  return perms
}

/** TES-583: a write scope is refused together with these permissions when it is saved; one that got there anyway does not have them. */
function withoutExcluded(perms: Set<Permission>, limited: unknown): Set<Permission> {
  if (limited) for (const p of WRITE_SCOPE_EXCLUDES) perms.delete(p)
  return perms
}
/** The permission cap of a personal credential under its own write scope: `granted` (null = everything its person has) without them. */
export const cappedPermissions = (granted: Permission[] | null, scope: WriteScope | null | undefined): Permission[] | null =>
  (scope ? [...withoutExcluded(expand(granted ?? PERMISSIONS), true)] : granted)

export function resolveAccess(principal: Principal, projectId: string, roleOf: (userId: string) => Role | Grant | undefined, ai?: AiAccessContext | null): Access {
  if (principal.kind === 'user') {
    if (principal.user.isInstanceAdmin) return { principal, projectId, role: 'owner', perms: withAi(expand(PERMISSIONS), ai, { instanceAdmin: !principal.organizationScope }), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: principal.user.id }
    const g = roleOf(principal.user.id)
    const grant: Grant | undefined = typeof g === 'string' ? { role: g } : g
    if (grant?.custom) {
      // One path for project roles and organization roles: the definition's permissions without `admin` (never granted
      // by a custom role), its datasets (none for organization roles) and its type scope. Nothing else widens it.
      const r = grant.custom
      return {
        principal, projectId, role: grant.role, customRole: { id: r.id, name: r.name, source: r.source },
        perms: withoutExcluded(withAi(expand(r.permissions.filter((p) => p !== 'admin')), ai, { explicit: r.permissions.includes('ai:use'), role: r.id }), r.writeScope), datasets: r.datasets, types: withPrivateMedia(normalizeTypes(r.types)),
        writeScopes: bindWriteScope(r.writeScope, principal.user.id),
        author: principal.user.id,
      }
    }
    const role = grant?.role
    return { principal, projectId, role, perms: withAi(expand(role ? ROLE_PERMISSIONS[role] : []), ai, { role: role ?? null }), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: principal.user.id }
  }
  if (principal.kind === 'token') {
    if (principal.token.projectId !== projectId || (principal.token.mcpServer && !principal.token.readLimit)) return { principal, projectId, perms: new Set(), datasets: [], types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: principal.token.id }
    const listed = tokenPermissions(principal.token)
    const writeScopes = joinWriteScopes(bindWriteScope(principal.token.writeScope, principal.token.userId ?? principal.token.id), principal.token.userWriteScopes ?? NO_WRITE_SCOPES)
    const perms = withoutExcluded(withAi(expand(listed), ai, {
      explicit: listed.includes('ai:use'), role: principal.token.role ?? (listed.includes('admin') ? 'admin' : null), inherited: principal.token.credential === 'personal',
    }), writeScopes.length)
    const own = normalizeTypes(principal.token.types ?? TOKEN_TYPES)
    const user = isUnrestricted(principal.token.userTypes) ? undefined : normalizeTypes(principal.token.userTypes!)
    return { principal, projectId, perms, datasets: principal.token.datasets, author: principal.token.id,
      // WS-S (TES-217 R-01): tokens read private content only of the types their scope names; admin tokens are
      // project-wide (they can download backups anyway), so their "*" reads private content too.
      types: perms.has('admin') && own.read?.includes(ANY_TYPE) ? { read: null, write: own.write } : own, ...(user ? { userTypes: user } : {}), writeScopes,
      ...(principal.token.readLimit ? { readLimit: principal.token.readLimit } : {}), ...(principal.token.extraTypes?.length ? { extraTypes: principal.token.extraTypes.map(normalizeTypes) } : {}),
      ...(principal.token.sharingCap?.length ? { sharingCap: principal.token.sharingCap } : {}), // TES-1012
      agent: { kind: 'token', tokenId: principal.token.id, label: principal.token.label, via: principal.via ?? 'api', ...(principal.token.userId ? { userId: principal.token.userId } : {}) } }
  }
  return { principal, projectId, perms: new Set(), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: 'anonymous' }
}

/** A stable in-memory key for the caller (rate limits, connection caps, proposals); null for anonymous callers. */
export function principalKey(p: Principal): string | null {
  if (p.kind === 'token') return `token:${p.token.id}`
  if (p.kind === 'user') return `user:${p.user.id}`
  if (p.kind === 'personal') return `personal:${p.credential.id}`
  if (p.kind === 'organization') return `org:${p.token.id}`
  if (p.kind === 'instance') return `token:${p.token.id}` // TES-475: the same key as its per-project views
  return null
}

/**
 * TES-486, TES-487: the person a caller is ("me"): a signed-in user, or the user a personal agent credential or OAuth
 * grant acts for (the credential itself, or its per-project view). Project tokens and anonymous callers are nobody
 * (null). TES-680: the one answer to "which user is behind this principal", for access checks and attribution alike
 * (the AI log, automations); pass `{ principal }` when there is no Access.
 */
export function personOf(a: Pick<Access, 'principal'>): string | null {
  const p = a.principal
  if (p.kind === 'user' || p.kind === 'personal') return p.user.id
  if (p.kind === 'token') return p.token.userId ?? null
  return null
}

/**
 * WS-O3: the superadmin: an instance admin as a person, or their instance-scope agent credential (not one scoped to an
 * organization). `notSeeAs`: not while they see as someone else. `notAgent`: the person only, not an agent credential.
 * `fresh`: the user as stored now, for checks that outlive the request (a stream re-checks it).
 */
export function isSuperadmin(p: Principal, opts: { notSeeAs?: boolean; notAgent?: boolean; fresh?: (userId: string) => { isInstanceAdmin?: boolean } | null | undefined } = {}): boolean {
  if (p.kind !== 'user' || p.organizationScope) return false
  if ((opts.notSeeAs && p.seeAs) || (opts.notAgent && p.agent)) return false
  if (reachOf(p.user)?.noAdmin) return false // TES-582: also for `fresh`, which reads the user without the session's limit
  return !!(opts.fresh ? opts.fresh(p.user.id) : p.user)?.isInstanceAdmin
}

/**
 * TES-475: what a principal may do at instance level (not in a project). The instance admin (a person, or their
 * instance-scope agent credential) holds everything; an instance token what its scope grants. Routes ask with
 * h.instanceOps() (`instance:ops`) or h.instanceAdmin() (`instance:admin`).
 */
export function instancePermissions(p: Principal): Set<InstancePermission> {
  if (isSuperadmin(p)) return new Set<InstancePermission>(['instance:ops', 'instance:admin'])
  if (p.kind === 'instance') return new Set(INSTANCE_SCOPE_PERMISSIONS[p.token.scope] ?? [])
  return new Set()
}

/** May the principal use this dataset at all (its dataset scope; null = every dataset)? */
export const inDatasetScope = (a: Pick<Access, 'datasets'> | null | undefined, dataset: string) => !a?.datasets || a.datasets.includes(dataset)

/** Intersection of two optional scopes (null = unrestricted). */
export function intersectScope(a: string[] | null | undefined, b: string[] | null | undefined): string[] | null {
  if (!a) return b ?? null
  if (!b) return a
  return a.filter((x) => b.includes(x))
}

// ---------------------------------------------------------------- C15: the type scope
/**
 * C15: which document types a principal reads and writes. One shape for custom roles, project tokens, personal agent
 * tokens, OAuth grants and instance tokens, stored and in the API.
 *  - `read`: null = every type, private content included. A list = the named types, all of their documents (private
 *    ones too); the entry "*" adds every other type, but only its documents that are not private. So private content
 *    (a document of a private type such as form submissions, a private document of a type with per-document
 *    visibility, a page under a private page) is read only when its type is named, or when `read` is null.
 *  - `write`: null = every type, or the named types. Writes stay within `read`: normalizeTypes adds written types to
 *    a read list without "*", and turns a write list of null into that read list.
 * Asset documents (`separe.*`) are governed by assets:write and by the documents that use them, never by this scope.
 */
export type { TypeScope }

/** C15: the read-list entry that stands for every type it does not name, without their private content. */
export const ANY_TYPE = '*'

/**
 * TES-982: the read-list entry for the private files of the media library. They are no document type of the schema, so
 * they have a name of their own: a token reads them only when its `read` names it (or is null). Members always do.
 */
export const PRIVATE_MEDIA = 'separe.privateMedia'

/** Every type, private content included (members with a built-in role, instance admins, server-internal access). */
export const UNRESTRICTED: TypeScope = Object.freeze({ read: null, write: null }) as TypeScope

/**
 * C15: the scope of a token or agent credential created without one: it reads every type but no private content
 * (WS-S, TES-217 R-01: private types only when granted), and writes every type its permissions allow.
 */
export const TOKEN_TYPES: TypeScope = Object.freeze({ read: [ANY_TYPE], write: null }) as TypeScope

export const isUnrestricted = (s: TypeScope | null | undefined): boolean => !s || (s.read === null && s.write === null)

/**
 * C15: a scope with `write` within `read`: duplicates removed, written types added to a read list without "*", and a
 * write list of null turned into that read list (a role that reads three types writes at most those three). "*" is
 * only a read entry. Never refuses: callers validate names first (checkTypeScope).
 */
export function normalizeTypes(s: TypeScope): TypeScope {
  const uniq = (l: string[] | null) => (Array.isArray(l) ? [...new Set(l)] : null)
  let read = uniq(s.read)
  let write = uniq(s.write)?.filter((t) => t !== ANY_TYPE && t !== PRIVATE_MEDIA) ?? null
  if (read && !read.includes(ANY_TYPE)) {
    if (write === null) write = read.filter((t) => t !== PRIVATE_MEDIA)
    else read = [...new Set([...read, ...write])]
  }
  return { read, write }
}

/** The scopes an access is held to: its own, and the scope of the person an agent credential acts for. */
const scopesOf = (a: Pick<Access, 'types' | 'userTypes'> & { extraTypes?: TypeScope[] }): TypeScope[] => [a.types, ...(a.userTypes ? [a.userTypes] : []), ...(a.extraTypes ?? [])]

/** TES-982: the scope of a member with a custom role: whoever may read content sees private files too. */
const withPrivateMedia = (s: TypeScope): TypeScope => (s.read && !s.read.includes(PRIVATE_MEDIA) ? { read: [...s.read, PRIVATE_MEDIA], write: s.write } : s)

/** System document types (assets) are governed by assets:write; type scopes say only whether private files are read (PRIVATE_MEDIA). */
export const isSystemType = (type: string) => type.startsWith('separe.')
/** The files of the media library, by their type or by the read-list entry of the private ones. */
export const isMediaType = (type: string) => type === PRIVATE_MEDIA || type === 'separe.imageAsset' || type === 'separe.fileAsset'

/**
 * C15: the type scope alone (no permission, dataset or schema): does it let the principal read documents of `type`?
 * `privateContent`: the question is about private content (a document of a private type, a private document of a
 * type with per-document visibility). Readers do not call this: they ask ContentService.canRead / canReadType, which
 * add the permission, the dataset, the document's own visibility and private assets.
 */
export function scopeReads(a: Pick<Access, 'types' | 'userTypes'>, type: string, privateContent = false): boolean {
  if (isSystemType(type)) return !privateContent || !isMediaType(type) || scopesOf(a).every((s) => s.read === null || s.read.includes(PRIVATE_MEDIA))
  return scopesOf(a).every((s) => s.read === null || s.read.includes(type) || (!privateContent && s.read.includes(ANY_TYPE)))
}

/** C15: does the type scope let the principal write documents of `type` (asset documents are not covered)? */
export function scopeWrites(a: Pick<Access, 'types' | 'userTypes'>, type: string): boolean {
  return scopesOf(a).every((s) => s.write === null || s.write.includes(type))
}

/** C15: does the scope limit which types are read at all (a read list without "*")? Then public content is filtered by type too. */
export const limitsTypes = (a: Pick<Access, 'types' | 'userTypes'>): boolean => scopesOf(a).some((s) => s.read !== null && !s.read.includes(ANY_TYPE))

/** TES-456: does the scope name the types the principal may write (a write list)? */
export const limitsTypeWrites = (a: Pick<Access, 'types' | 'userTypes'>): boolean => scopesOf(a).some((s) => s.write !== null)

/** C15: does the scope limit reads in any way (any read list: private content then needs its type named)? */
export const limitsReads = (a: Pick<Access, 'types' | 'userTypes'>): boolean => scopesOf(a).some((s) => s.read !== null)

/** C15: the type names the scopes name (read or write), for questions that must enumerate types. */
export const namedTypes = (a: Pick<Access, 'types' | 'userTypes'>): string[] =>
  [...new Set(scopesOf(a).flatMap((s) => [...(s.read ?? []), ...(s.write ?? [])]).filter((t) => t !== ANY_TYPE))]

/** A cache key part for the type scope (views and query results are cached per scope). */
export const typesKey = (a: Pick<Access, 'types' | 'userTypes'>): string =>
  scopesOf(a).map((s) => `${s.read ? [...s.read].sort().join(',') : '-'}/${s.write ? [...s.write].sort().join(',') : '-'}`).join('|')

/**
 * C15: one scope that covers what `a` reads and writes, as GET /v1/projects/:pid and MCP get_project_context report
 * it. Exact for a single scope. With several (an agent credential acting for a type-limited person, a token held to
 * the agent it acts as): the types all of them allow (private content: the types all of them name; MCP
 * get_project_context lists the private types it reads separately).
 */
export function reportedTypes(a: Pick<Access, 'types' | 'userTypes'> & { extraTypes?: TypeScope[] }): TypeScope {
  const scopes = scopesOf(a)
  const reads = scopes.filter((s) => s.read !== null)
  const writes = scopes.filter((s) => s.write !== null)
  const names = scopes.length > 1 ? namedTypes(a) : []
  const only = (list: TypeScope[], key: keyof TypeScope): string[] | null | undefined => (list.length > 1 ? undefined : list[0]?.[key] ?? null)
  const read = only(reads, 'read')
  const write = only(writes, 'write')
  return {
    read: read !== undefined ? read : limitsTypes(a) ? names.filter((t) => scopeReads(a, t)) : [ANY_TYPE, ...names.filter((t) => scopeReads(a, t, true))],
    write: write !== undefined ? write : names.filter((t) => scopeWrites(a, t)),
  }
}

/**
 * C15: is everything `inner` reads or writes also read or written by `outer` (write scopes included, TES-583)? `types` are the schema's type names;
 * types nobody names (added later) follow "*" and null. `privateCapable`: the types that can hold private documents
 * (src/content/visibility.ts privacyOf(schema).any); without it every type is treated as one. For credentials a
 * principal picks or creates for itself.
 */
export function scopeWithin(inner: Pick<Access, 'types' | 'userTypes' | 'writeScopes'>, outer: Pick<Access, 'types' | 'userTypes' | 'writeScopes'>, types: Iterable<string>, privateCapable?: Iterable<string>): boolean {
  if (!writeScopesWithin(inner.writeScopes, outer.writeScopes)) return false // TES-583
  const later = '\u0000later' // stands for a type added to the schema later
  const priv = privateCapable ? new Set(privateCapable) : null
  for (const t of new Set([PRIVATE_MEDIA, ...types, ...namedTypes(inner), ...namedTypes(outer), later])) {
    if (scopeReads(inner, t) && !scopeReads(outer, t)) return false
    if ((!priv || priv.has(t) || t === later || t === PRIVATE_MEDIA) && scopeReads(inner, t, true) && !scopeReads(outer, t, true)) return false
    if (scopeWrites(inner, t) && !scopeWrites(outer, t)) return false
  }
  return true
}

/** The dataset, type and write scope of an access, as GET /v1/projects/:pid and MCP get_project_context return it (`null` = unrestricted). */
export const accessScope = (a: Pick<Access, 'datasets' | 'types' | 'userTypes' | 'writeScopes'>, nameOf?: (id: string) => string | null | undefined) =>
  ({ datasets: a.datasets, types: reportedTypes(a), writeScopes: reportedWriteScopesOf(a.writeScopes, nameOf) })

/**
 * True when the access is limited to some datasets or document types. A read list of "*" plus named private types
 * limits private content, not types (such a token can still hold `admin`).
 */
export function isScopedAccess(a: Pick<Access, 'datasets' | 'types' | 'userTypes'>): boolean {
  return !!a.datasets || limitsTypes(a) || scopesOf(a).some((s) => s.write !== null)
}

export function can(a: Access, perm: Permission, dataset?: string, type?: string): boolean {
  if (!a.perms.has(perm)) return false
  // WS-S (TES-211): `admin` is project-wide (members, tokens, webhooks, datasets, settings). A credential limited to some
  // datasets or types never holds it, or it could mint an unscoped token or invite an unscoped admin for itself.
  // TES-583: nor does one with a write scope.
  if ((perm === 'admin' || perm === 'firewall:write') && (isScopedAccess(a) || a.writeScopes.length)) return false // WS-W: the firewall is project-wide too
  if (dataset && a.datasets && !a.datasets.includes(dataset)) return false
  // C15: the type scope. For content:read this is the type (any of its documents); private content and the document's
  // own visibility are ContentService.canRead's.
  if (type && !isSystemType(type) && !(perm === 'content:read' ? scopeReads(a, type) : scopeWrites(a, type))) return false
  return true
}

// ---------------------------------------------------------------- WS-I: write-only access
/**
 * True when the principal may create (never read or change) documents of `type`: `content:create` plus the
 * token's write list (C15 `types.write`). A write-only token without an explicit list creates nothing.
 */
export function canCreateOnly(a: Access, type: string, dataset?: string): boolean {
  // can() with the type applies every scope (scopeWrites: the token's and the person's an agent acts for).
  return can(a, 'content:create', dataset, type) && !!a.types.write?.includes(type)
}
/** A principal that holds `content:create` but no read permission (a "write-only" form/server token). */
export function isWriteOnly(a: Access): boolean {
  return a.perms.has('content:create') && !a.perms.has('content:read')
}

// ---------------------------------------------------------------- C15: stored and API forms of the type scope
/** C15: a stored type scope (the `types` JSON column of roles and tokens); a missing or unreadable value is `fallback`. */
export function typesFromJson(raw: unknown, fallback: TypeScope): TypeScope {
  if (typeof raw !== 'string' || !raw) return { ...fallback }
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...fallback }
    // Only an explicit null means "every type"; a missing or unreadable key never widens: it is the principal's default.
    const list = (key: 'read' | 'write'): string[] | null => {
      const l = v[key]
      if (l === null) return null
      return Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string') : fallback[key]
    }
    return normalizeTypes({ read: list('read'), write: list('write') })
  } catch { return { ...fallback } }
}
/** C15: the stored form of a type scope (normalized). Always a full scope: a missing key must never mean "every type". */
export const typesJson = (s: TypeScope): string => { const n = normalizeTypes(s); return JSON.stringify({ read: n.read, write: n.write }) }

const TYPE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_SCOPE_TYPES = 500

/**
 * C15: read a `types` input of the HTTP API or an MCP tool: `{ read?, write? }`, each null (every type) or a list of
 * type names ("*" in `read`: every other type without its private content). A key left out keeps `base` (the current
 * scope on an update, the default on create). The result is normalized (write within read), never refused for that.
 */
export function parseTypeScope(value: unknown, base: TypeScope, field = 'types'): TypeScope {
  if (value === undefined) return normalizeTypes(base)
  const bad = (msg: string): never => {
    throw new SepareError(400, 'bad_request', `${field}: ${msg}`, { hint: `Send ${field}: { "read": ["post", "author"] | ["*", "lead"] | null, "write": ["post"] | null }. null = every type; "*" in read = every other type without its private content` })
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad('must be an object { read, write }')
  const v = value as Record<string, unknown>
  const unknown = Object.keys(v).filter((k) => k !== 'read' && k !== 'write')
  if (unknown.length) bad(`unknown key ${unknown.join(', ')} (only read and write)`)
  const list = (key: 'read' | 'write'): string[] | null => {
    if (!(key in v)) return base[key]
    const l = v[key]
    if (l === null) return null
    if (!Array.isArray(l) || l.some((t) => typeof t !== 'string')) return bad(`${key} must be a list of type names or null`)
    if (l.length > MAX_SCOPE_TYPES) bad(`${key} names more than ${MAX_SCOPE_TYPES} types`)
    for (const t of l as string[]) {
      if (t === PRIVATE_MEDIA && key === 'write') bad(`"${PRIVATE_MEDIA}" is only for read (assets:write changes files)`)
      if (t !== PRIVATE_MEDIA && (t === ANY_TYPE ? key === 'write' : !TYPE_NAME_RE.test(t))) bad(t === ANY_TYPE ? '"*" is only for read (write: null writes every type)' : `invalid type name ${JSON.stringify(t)}`)
    }
    return l as string[]
  }
  return normalizeTypes({ read: list('read'), write: list('write') })
}

/** C15: a token's type scope names document types of the project (`known`); 400 with the list otherwise. */
export function assertKnownTypes(scope: TypeScope, known: string[]): void {
  const unknown = [...new Set([...(scope.read ?? []), ...(scope.write ?? [])])].filter((t) => t !== ANY_TYPE && t !== PRIVATE_MEDIA && !known.includes(t))
  if (unknown.length) throw new SepareError(400, 'bad_request', `Unknown document types: ${unknown.join(', ')}`, { details: { known }, hint: `Name document types of the project (get_schema lists them), or "*" in read for every other type; "${PRIVATE_MEDIA}" in read adds the private files of the media library` })
}

/**
 * C15: no escalation through credentials and roles: a principal grants (on a token, an agent credential, a custom role
 * or a run-as credential) only a scope within its own. `types`: the project's type names.
 */
export function assertTypesWithin(scope: TypeScope, granter: Pick<Access, 'types' | 'userTypes' | 'writeScopes'>, types: Iterable<string>, privateCapable?: Iterable<string>): void {
  if (scopeWithin({ types: scope, writeScopes: NO_WRITE_SCOPES }, granter, types, privateCapable)) return
  throw new SepareError(403, 'type_not_allowed', 'You cannot grant document types, or private content, outside your own type scope', {
    details: { types: scope, yours: reportedTypes(granter) }, hint: 'Grant at most the types you read and write yourself (GET /v1/projects/<id> shows your scope), or ask a project admin',
  })
}

/** Security review (notes-pages): who an upload belongs to: the person (also through their agent credential), else the token or "anonymous". */
export const uploaderKey = (a: Pick<Access, 'principal' | 'author'>): string => personOf(a) ?? a.author

/**
 * TES-672: the one permission check of routes and services. Passes when `can(a, perm, dataset, type)`; else 401 for an
 * anonymous caller (it has to sign in, not ask for a permission), the scoped-admin hint for a credential that has
 * `admin` but is limited to datasets or types, and 403 `forbidden` naming the permission otherwise.
 */
export function assertCan(a: Access, perm: Permission, dataset?: string, type?: string): void {
  if (can(a, perm, dataset, type)) return
  if (a.principal?.kind === 'anonymous') throw unauthorized()
  if (perm === 'admin' && a.perms.has('admin') && (isScopedAccess(a) || a.writeScopes.length)) {
    throw new SepareError(403, 'forbidden', 'Missing permission: admin', { details: { required: 'admin' }, hint: 'admin needs a credential that is not limited to datasets or document types' })
  }
  throw forbidden(perm)
}

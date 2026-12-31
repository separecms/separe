// TES-1012: what a caller of a custom MCP server may do: the server's definition, inside what its owner may do today,
// inside what the person behind the credential may do today (who made the token, or who signed in with OAuth). The
// result is an ordinary project token that is never stored, so every tool, the write pipeline, approvals and the
// activity log work as they do for any token. The limits travel on the token itself: whoever resolves its access again
// (a tool that calls a route in process, a held call that runs later) gets them too.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { can, expand, resolveAccess } from '../auth/permissions.ts'
import { readLimit } from '../auth/read-limit.ts'
import { joinWriteScopes, type BoundWriteScope } from '../auth/write-scope.ts'
import type { AgentPolicy, ApiToken, Permission, User } from '../store/types.ts'
import type { McpCredential } from '../mcp/credential.ts'
import { SepareError } from '../lib/errors.ts'
import { ipAllowed } from '../identity/instance-tokens.ts'
import { moduleEnabled } from '../modules.ts'
import { personalAgentAccessAllowed } from '../agent/reach.ts'
import { personalAccessFresh } from '../auth/sso/reach.ts'
import { seesAllRestricted } from '../sharing/service.ts'
import { describeServer, type McpServer, type ServerDefinition } from './model.ts'
import { McpServerStore, SERVER_TOKEN_PREFIX, type ServerToken } from './store.ts'
import { offeredTools } from './tool-names.ts'
import { routePathOf } from '../lib/route-path.ts'

const stores = new WeakMap<App, McpServerStore>()
export const mcpServers = (app: App): McpServerStore => { let s = stores.get(app); if (!s) stores.set(app, (s = new McpServerStore(app.admin.db))); return s }

/** The address of a server, as clients use it and as the OAuth resource. */
export const SERVER_PATH = /^\/mcp\/([a-z0-9][a-z0-9-]{0,63})$/
export const serverUrl = (app: App, s: Pick<McpServer, 'address'>): string => `${app.config.publicUrl}/mcp/${s.address}`

/** Why nobody can use a server although it is on. */
export type ServerStop = 'owner_gone' | 'owner_access' | 'no_types'

/** The permissions a definition gives. */
export const permissionsOf = (d: ServerDefinition): Permission[] => [
  'content:read', ...(d.privateFields ? ['content:private-fields' as const] : []),
  ...(d.access === 'read' ? [] : ['content:write' as const]), ...(d.access === 'publish' ? ['content:publish' as const] : []),
]
const policyOf = (d: ServerDefinition): AgentPolicy => ({ requireApproval: d.approval === 'writes' ? ['writes'] : d.approval === 'publish' ? ['content.publish'] : [] })

/** The person's access in the server's project today, or null (gone, disabled, not a member any more). */
function personIn(app: App, projectId: string, userId: string | null): { user: User; access: Access } | null {
  const user = userId ? app.admin.userById(userId) : undefined
  if (!user || user.status !== 'active') return null
  const access = app.identity.userAccess(projectId, user)
  return access && access.perms.has('content:read') ? { user, access } : null
}

/** Is a server without anybody's credential in working order? The reason when it is not. */
export function serverStop(app: App, s: McpServer): ServerStop | null {
  if (!app.admin.userById(s.ownerId ?? '')) return 'owner_gone'
  const o = personIn(app, s.projectId, s.ownerId)
  if (!o || (o.access.datasets && !o.access.datasets.includes(s.definition.dataset))) return 'owner_access'
  const ds = app.admin.dataset(s.projectId, s.definition.dataset)
  return ds && Object.keys(s.definition.types).some((t) => can(o.access, 'content:read', ds.name, t)) ? null : 'no_types'
}

/** What a server gives before anybody's own limits: for the checks of whoever saves it or makes a token. */
interface Who { /** the credential's id: the author of its writes */ id: string; label: string; /** the people whose access bounds it besides the owner */ people: string[]; /** the person it acts for (OAuth); a token acts for nobody */ actsFor: string | null; readOnly: boolean; permissions?: readonly Permission[] | null }

/** The token a caller of the server acts with, or null while the server or its people do not allow any. */
export function serverToken(app: App, s: McpServer, who: Who): ApiToken | null {
  const owner = personIn(app, s.projectId, s.ownerId)
  const people = [...new Set(who.people)].map((id) => personIn(app, s.projectId, id))
  if (!owner || people.some((p) => !p)) return null
  return boundToken(s, who, [owner, ...(people as NonNullable<typeof owner>[]).filter((p) => p.user.id !== owner.user.id)].map((p) => ({ access: p.access, person: p.user.id })))
}
/** The same bound by these accesses alone: a preview is what the server shows inside what its author may read. */
export function boundToken(s: McpServer, who: Who, all: { access: Access; person: string | null }[]): ApiToken | null {
  const d = who.readOnly ? { ...s.definition, access: 'read' as const } : s.definition
  if (all.some((p) => p.access.datasets && !p.access.datasets.includes(d.dataset))) return null
  const given = who.permissions ? expand([...who.permissions]) : null
  const types = Object.entries(s.definition.types)
  // Permissions that say what is read are the server's: an OAuth scope names what an app may do, not whose data it is.
  const permissions = permissionsOf(d).filter((p) => all.every((x) => x.access.perms.has(p)) && (!given || given.has(p) || p === 'content:private-fields'))
  const writes = d.access === 'read' ? [] : types.filter(([, t]) => t.write).map(([n]) => n)
  const filters: BoundWriteScope[] = types.filter(([n, t]) => t.filter && writes.includes(n)).map(([type, t]) => ({ type, filter: t.filter, fields: null, locales: null, identity: null }))
  const languages: BoundWriteScope[] = d.access !== 'read' && s.definition.locales ? [{ filter: null, fields: null, locales: s.definition.locales, identity: null }] : []
  return {
    id: who.id, projectId: s.projectId, label: who.label, prefix: SERVER_TOKEN_PREFIX, role: null, permissions, datasets: [d.dataset], createdBy: s.ownerId, createdAt: s.createdAt, lastUsedAt: null,
    rateLimit: s.definition.perMinute,
    types: { read: types.map(([n]) => n), write: writes },
    extraTypes: all.flatMap((p) => [p.access.types, ...(p.access.userTypes ? [p.access.userTypes] : []), ...(p.access.extraTypes ?? [])]),
    writeScope: null, userWriteScopes: joinWriteScopes(filters, languages, ...all.map((p) => p.access.writeScopes)),
    // A restricted document takes everybody behind the credential; a token acts for nobody, so it reads none.
    sharingCap: all.map((p) => ({ admin: seesAllRestricted(p.access), person: p.person })),
    readLimit: readLimit({ published: s.definition.perspective === 'published', media: s.definition.media, types: new Map(types.map(([n, t]) => [n, { filter: t.filter, private: t.private }])) }),
    agentPolicy: policyOf(s.definition), mcpServer: s.id, ...(who.actsFor ? { userId: who.actsFor } : {}),
  }
}

/** A server that answers now: on, in a project that is there, with the module on. */
export const liveServer = (app: App, s: McpServer | undefined): McpServer | undefined => (s?.enabled && app.admin.project(s.projectId) && moduleEnabled(app, 'mcp_servers', s.projectId) ? s : undefined)

const refused = (message: string, hint: string) => new SepareError(401, 'invalid_token', message, { hint })

/** The principal behind a bearer token at a server's address. Throws the 401 or 403 that says why there is none. */
export function serverPrincipal(app: App, s: McpServer, secret: string, ip: string, oauth: (secret: string, serverId: string) => { token: ApiToken; userId: string } | undefined): Principal {
  if (secret.startsWith('tso_')) {
    const g = oauth(secret, s.id)
    const token = g && grantToken(app, s, g.token, g.userId)
    if (token) return { kind: 'token', token, via: 'mcp' }
    throw refused('This connection is not for this MCP server, has expired, or its person may not use the server any more', 'Connect the client again: it opens the sign-in for this address')
  }
  const t = mcpServers(app).tokenBySecret(secret)
  if (!t || t.serverId !== s.id) throw refused('Unknown token for this MCP server', 'A server takes its own tokens only (tsm_…): Settings › API › MCP servers makes one')
  if (t.expiresAt <= new Date().toISOString()) throw refused('This token has expired', 'Make a new one in Settings › API › MCP servers')
  if (!ipAllowed(t, ip)) throw new SepareError(403, 'ip_not_allowed', 'This token may not be used from this address', { hint: 'The token has a list of addresses it works from: call from one of them, or make a token without the list' })
  const token = tokenOf(app, s, t)
  if (!token) throw refused('This token does not work any more: the owner of the MCP server, or whoever made the token, has no access to its content', 'Somebody who manages MCP servers takes the server over in Settings › API › MCP servers: they then answer for its tokens too')
  mcpServers(app).touchToken(t)
  return { kind: 'token', token, via: 'mcp' }
}
const tokenOf = (app: App, s: McpServer, t: ServerToken): ApiToken | null =>
  serverToken(app, s, { id: t.id, label: `${s.title} · ${t.label}`, people: t.createdBy ? [t.createdBy] : [''], actsFor: null, readOnly: t.access === 'read' })

/** May this person connect to the server with their account (the server's list, their membership, the organization's rules)? */
export function mayConnect(app: App, s: McpServer, userId: string): boolean {
  if (s.definition.people !== 'members' && !s.definition.people.includes(userId)) return false
  const oid = app.admin.project(s.projectId)?.organizationId ?? null
  return !!personIn(app, s.projectId, userId) && personalAgentAccessAllowed(app, oid) && personalAccessFresh(app, userId, oid)
}
const grantToken = (app: App, s: McpServer, grant: ApiToken, userId: string): ApiToken | null =>
  (mayConnect(app, s, userId) ? serverToken(app, s, { id: grant.id, label: `${s.title} · ${grant.label}`, people: [userId], actsFor: userId, readOnly: false, permissions: grant.permissions }) : null)

/** The server and the credential behind an id, for a call that runs later (an approval): null when either ended. */
export function serverCredentialById(app: App, id: string, grant?: { token: ApiToken; userId: string; serverId: string }): McpCredential | null {
  if (grant) {
    const s = liveServer(app, mcpServers(app).byId(grant.serverId))
    const token = s && grantToken(app, s, grant.token, grant.userId)
    return token ? serverCredential(app, token) : null
  }
  const t = mcpServers(app).token(id)
  const s = t && t.expiresAt > new Date().toISOString() ? liveServer(app, mcpServers(app).byId(t.serverId)) : undefined
  const token = s && tokenOf(app, s, t!)
  return token ? serverCredential(app, token) : null
}

/** The MCP credential of a server's token: one project, the server's tools, nothing outside the project. */
export function serverCredential(app: App, token: ApiToken): McpCredential | null {
  const s = token.mcpServer && token.readLimit ? liveServer(app, mcpServers(app).byId(token.mcpServer)) : undefined
  if (!s) return null
  const user = token.userId ? app.admin.userById(token.userId) ?? null : null
  const label = token.label
  return {
    kind: 'token', id: token.id, label, user, client: null, multi: false, policy: token.agentPolicy ?? { requireApproval: [] },
    server: { id: s.id, title: s.title, description: s.description, instructions: s.instructions, summary: describeServer(s.definition), definition: s.definition, tools: offeredTools({ ...s.definition, access: token.permissions.includes('content:write') ? s.definition.access : 'read' }) },
    projects: () => [app.project(s.projectId)],
    access: (pid) => (pid === s.projectId ? { ...resolveAccess({ kind: 'token', token, via: 'mcp' }, pid, () => undefined, null), organizationId: app.admin.project(pid)?.organizationId ?? null,
      agent: { kind: 'token', tokenId: token.id, label, via: 'mcp', ...(token.userId ? { userId: token.userId } : {}) } } : null),
    defaultProjectId: () => s.projectId,
    instancePrincipal: () => null,
    organizationPrincipal: () => null,
    organizationId: app.admin.project(s.projectId)?.organizationId ?? null,
    ref: { kind: 'token', id: token.id },
  }
}

/** 403 `person_required`: a server is owned by a person, whose access bounds it; a project token is nobody. */
export const personRequired = (): SepareError => new SepareError(403, 'person_required', 'An MCP server belongs to a person, whose access bounds it', { hint: 'Do it signed in to the Studio, or with a personal agent token or an OAuth connection: a project token is nobody' })
/** Does this tool call make a server (which needs a person behind the credential)? Asked before the call waits for an approval. */
export const makesServer = (tool: string, args: Record<string, unknown>): boolean =>
  (tool === 'upsert_mcp_server' && !args.id) || (tool === 'call_api' && String(args.method).toUpperCase() === 'POST' && /^\/v1\/projects\/[^/]+\/mcp-servers\/?$/.test(routePathOf(args.path)))

/**
 * Whoever takes a server over answers for its tokens too: the ones of the owner before, and of anybody else who lost
 * their access. A token of somebody who still has it stays theirs.
 */
export function adoptTokens(app: App, s: McpServer, to: string): void {
  for (const t of mcpServers(app).tokens(s.id)) if (t.createdBy !== to && (t.createdBy === s.ownerId || !personIn(app, s.projectId, t.createdBy))) mcpServers(app).adoptToken(t.id, to)
}

/**
 * Nobody puts more into a server than they have: 403 `mcp_server_beyond_access` when the person saving the definition
 * (or making a token for it) could not read or change something it gives.
 */
export function assertWithinPerson(app: App, projectId: string, d: ServerDefinition, a: Access): void {
  const no = (what: string, details: Record<string, unknown>): never => { throw new SepareError(403, 'mcp_server_beyond_access', `The server would give ${what}, which you do not have yourself`, { details, hint: 'Leave it out of the server, or ask a project admin to set the server up' }) }
  if (a.datasets && !a.datasets.includes(d.dataset)) no(`the dataset "${d.dataset}"`, { dataset: d.dataset })
  for (const p of permissionsOf(d)) if (!can(a, p, d.dataset)) no(p, { permission: p })
  const project = app.project(projectId), ds = app.dataset(project, d.dataset)
  for (const [type, t] of Object.entries(d.types)) {
    if (!app.content.canReadType({ access: a, project, ds }, type)) no(`"${type}"`, { type })
    if (t.private && !app.content.canReadType({ access: a, project, ds }, type, 'private')) no(`private documents of "${type}"`, { type, private: true })
    if (t.write && !can(a, 'content:write', d.dataset, type)) no(`changes to "${type}"`, { type, write: true })
  }
}

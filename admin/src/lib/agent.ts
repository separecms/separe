// WS-D: Studio client for agent actions, the review queue, the activity feed, OAuth consent and token governance.
import { useQuery } from '@tanstack/react-query'
import { tasksApi, type Task } from './tasks' // 0.17 (WS-C)
import { api, type ProjectApi } from './api'
import { sentenceCase } from './labels'
import { andList } from './format'
import type { CredentialOrigin, Token, TypeScope, ValidationIssue, WriteScope } from './types'
import type { DiffRefs } from '@/components/app/FieldDiff'
import type { ClientDetails } from '@/components/client-details/ClientSummary' // TES-700

export type AgentActionName = 'generate' | 'transform' | 'translate' | 'altText' | 'summarize' | 'seo' | 'points' | 'describeImage'
export interface AgentTag { kind: 'token' | 'llm'; tokenId?: string; label?: string; via?: string; client?: string; action?: string; provider?: string; model?: string; userId?: string
  /** The automation that made the write (via 'automation'). */ automation?: string }
/**
 * GET …/agent/status. 0.37 (TES-372/374): per caller. `enabled` (= `canUse`): this person may use AI here now (ai:use,
 * the project's AI switch, the budget); `available`: the project has a model at all; `reason`: why not
 * (llm_not_configured, ai_disabled, ai_forbidden, ai_budget_exceeded); `assistant`: the assistant panel's state.
 */
export interface AgentStatus {
  enabled: boolean; provider: string | null; model: string | null; actions: AgentActionName[]; limits: { actionsPerMinute: number }
  available?: boolean; canUse?: boolean; reason?: string | null; message?: string | null; hint?: string | null
  assistant?: { enabled: boolean; name: string }
  /** TES-551 (W-G2): the built-in actions agent; while it is off the AI actions answer ai_agent_disabled. */
  actionsAgent?: { enabled: boolean; name: string }
  /** TES-457: whether this person can transcribe audio and video here (the project's Transcription model), else why not. */
  transcribe?: { canUse: boolean; available: boolean; provider: string | null; model: string | null; reason: string | null; message: string | null; hint: string | null }
  /** TES-457, TES-549: datasets whose media is not sent to the AI provider (private, while settings.ai.privateMedia is off). */
  mediaBlockedDatasets?: string[]
}
export interface FieldChange { documentId: string; path: string; label: string; before: unknown; after: unknown }
export interface AgentActionResult {
  action: AgentActionName
  dryRun: boolean
  documentId: string | null
  documents: { id: string; type: string; created: boolean }[]
  changes: FieldChange[]
  proposalId?: string
  /** altText on an asset, describeImage (TES-837; the fields of `paths`): a suggestion for the asset, nothing written. */
  suggestion?: { assetId: string; altText?: string; title?: string; description?: string; tags?: string[]; hotspot?: { x: number; y: number; width: number; height: number } }
  validation: { valid: boolean; errors: ValidationIssue[]; warnings: ValidationIssue[] }
  model: string
  provider: string
  usage: { inputTokens?: number; outputTokens?: number }
}
export interface AgentActionRequest {
  action: AgentActionName
  type?: string
  documentId?: string
  instruction?: string
  paths?: string[]
  locale?: string
  from?: string
  to?: string[]
  assetId?: string
  path?: string
  dryRun?: boolean
}
/** A draft an AI agent changed (details of a draft_review task; src/agent/draft-review.ts reviewItem). */
export interface ReviewDetails {
  id: string; type: string; typeTitle: string; title: string; status: 'draft' | 'changed'; changedFields: string[]
  /** TES-791: the changed fields by their schema titles, in the order of changedFields. */
  changedFieldTitles?: string[]; errors: number; warnings: number
  agent: AgentTag; proposedBy: string; edits: number; humanEdited: boolean; createdAt: string; updatedAt: string; rev: string
  /** TES-931: only what the agent changed, against the draft before it; `edited`: somebody changed the field after it. */
  changes: { path: string; label: string; before: unknown; after: unknown; edited?: true }[]
  /** The agent created the document; `recorded` false: a review from before its change was recorded (changes: the whole draft). */
  created: boolean; recorded: boolean
  /** Fields the agent changed that the viewer may not see. */
  hiddenFields: number
  /** What Publish makes public (every field that differs from the published version), and what Reject does. */
  publishes: string[]; reject: { does: 'undo' | 'discard' | 'trash' | 'delete' | 'none'; text: string }
  problems: { path: string; label: string; message: string }[]; refs?: DiffRefs
  /** TES-935: does a person's approval settle where the text comes from, or why not; `texts`: what the before and after of a field leave out. */
  private?: boolean
  review?: { counts: boolean; reason?: string; texts: { path: string; label: string; texts: string[] }[] }
}
export interface ReviewItem extends ReviewDetails { task: Task }
export interface OAuthGrant {
  id: string; tokenId: string; client: { id: string; name: string; source: 'dcr' | 'metadata'; clientUri: string | null; logoUri: string | null }
  user: { id: string; email: string; name: string }; permissions: string[]; datasets: string[] | null; rateLimit: number | null; types: TypeScope
  createdAt: string; lastUsedAt: string | null
}
export interface GovernedToken extends Token { rateLimit: number | null; effectiveRateLimit: number | null; oauth: { grantId: string; client: string; user: string } | null; agentPolicy?: AgentPolicy | null
  /** The server's words for the policy (describePolicy). */
  policySummary?: string }

// ---------------------------------------------------------------- WS-O: agent policies, personal tokens, approvals
/** Mirrors src/mcp/policy.ts (0.17): the tools that wait for a person. Entries: tool names, group names or "writes". */
export interface AgentPolicy { requireApproval: string[] }
export const EMPTY_POLICY: AgentPolicy = { requireApproval: [] }
/** TES-982: the one group that asks unless this entry turns it off (src/mcp/policy.ts). */
export const PUBLIC_MEDIA = 'media.public'
export const PUBLIC_MEDIA_RUNS = '!media.public'
export interface ToolGroup { name: string; title: string; description: string }
export interface PolicyPreset { title: string; description: string; policy: AgentPolicy }
/** TES-713 (mirrors src/mcp/toolsets.ts toolsetCatalog): a toolset, the one name that selects tools in ?toolsets= and an agent's toolsets. */
export interface Toolset { name: string; title: string; description: string; plugin?: true }
/** The special toolsets: the default list and every tool. */
export const SPECIAL_TOOLSETS: Toolset[] = [{ name: 'core', title: 'Core tools', description: 'The default list: read, write drafts, publish, assets, settings and the HTTP API.' }, { name: 'all', title: 'Every tool', description: 'Every tool the role allows.' }]
export interface CatalogTool { name: string; title: string; group: string; toolset: string; perm: string; readOnly: boolean; destructive: boolean; confirm: boolean }
/** TES-446: one organization a user-level credential reaches, with the status of its part there. */
export interface CredentialOrg {
  id: string; name: string; slug: string; role: string | null
  /** active; revoked by the organization's administrators; disabled (the organization turned off personal agent access) */
  status: 'active' | 'revoked' | 'disabled'
  projects: string[] | null; projectNames: string[] | null; permissions: string[] | null; revokedAt: string | null; revokedBy: string | null
}
export type CredentialScope = 'all' | 'organizations' | 'instance'
export interface PersonalToken {
  id: string; kind: 'pat' | 'oauth'; label: string; prefix: string; permissions: string[] | null
  /** TES-446: every organization of the user (now and later), the chosen ones, or the instance (instance admins). */
  scope: CredentialScope; organizations: CredentialOrg[]
  datasets: string[] | null; /** WS-G (TES-206) */ projectDatasets?: Record<string, string[]> | null; /** C15 */ types: TypeScope; policy: AgentPolicy; policySummary: string; rateLimit: number | null
  /** TES-583: the permissions as they were chosen; `permissions` leaves out what a write limit takes away. */ granted?: string[] | null; writeScope?: WriteScope | null
  createdAt: string; expiresAt: string | null; lastUsedAt: string | null; oauth: { client: string | null } | null
  /** TES-700: the client of the last use (client details) */ lastUsedClient?: ClientDetails | null
}
export interface UserGrant {
  id: string; client: { id: string; name: string; source: 'dcr' | 'metadata'; clientUri: string | null; logoUri: string | null }
  scope: { kind: 'project'; projectId: string; projectName: string; organizationId: string | null } | { kind: 'user' }
  tokenId: string | null; personalTokenId: string | null; permissions: string[]; datasets: string[] | null; createdAt: string; lastUsedAt: string | null; /** TES-583 */ writeScope?: WriteScope | null
  /** TES-700 */ lastUsedClient?: ClientDetails | null
}
export interface AgentAccessOrg { id: string; name: string; slug: string; role: string | null; personalAgentAccess: boolean }
export interface AgentAccess {
  tokens: PersonalToken[]; grants: UserGrant[]; projects: { id: string; name: string; archived?: boolean; organizationId: string | null; datasets?: string[] }[]
  organizations: AgentAccessOrg[]; instanceScope: boolean; mcpUrl: string
}
/** TES-446: where a credential reaches: "*" (everything, now and later) or one part per organization. */
export type OrganizationsInput = '*' | { id: string; projects?: string[] | null; permissions?: string[] | null }[]
export interface PersonalTokenInput {
  label?: string; permissions?: string[] | null; organizations?: OrganizationsInput; datasets?: Record<string, string[]> | null; projectDatasets?: Record<string, string[]> | null; types?: Partial<TypeScope>; writeScope?: WriteScope | null; policy?: AgentPolicy; rateLimit?: number | null; expiresInDays?: number | null
}
/** TES-446: an agent connection of a person that reaches an organization (Organization settings › API). */
export interface OrgAgentConnection {
  id: string; kind: 'personal_token' | 'oauth' | 'project_grant'; user: { id: string; email: string; name: string | null }; client: string | null; label: string
  status: 'active' | 'revoked' | 'disabled'; projects: { id: string; name: string }[] | null; permissions: string[] | null
  createdAt: string; lastUsedAt: string | null; expiresAt: string | null; revokedAt: string | null; revokedBy: string | null
}
export const orgAgentApi = {
  list: (oid: string) => api<{ connections: OrgAgentConnection[]; personalAgentAccess: boolean }>(`/v1/organizations/${encodeURIComponent(oid)}/agent-connections`),
  revoke: (oid: string, id: string, derived = false) => api(`/v1/organizations/${encodeURIComponent(oid)}/agent-connections/${encodeURIComponent(id)}${derived ? '?derived=true' : ''}`, { method: 'DELETE' }),
  /** TES-976: the project tokens it created in this organization (a dry run of revoking it). */
  derived: (oid: string, id: string) => api<DerivedTokens>(`/v1/organizations/${encodeURIComponent(oid)}/agent-connections/${encodeURIComponent(id)}?dryRun=true`, { method: 'DELETE' }),
  setAllowed: (oid: string, allowed: boolean) => api(`/v1/organizations/${encodeURIComponent(oid)}`, { method: 'PATCH', body: { settings: { personalAgentAccess: allowed } } }),
}
/** TES-1012: another MCP server than the whole one: a custom server's address and its name in a client's settings. */
export interface McpTarget { url: string; name: string }
/** TES-446: the account connection for coding agents: one MCP server per Separe server, optionally with a default project. */
export function accountConnection(origin: string, projectId?: string) {
  const url = `${origin}/mcp${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`
  return { ...connectionSnippets({ url, name: 'separe' }, projectId ? ' --scope project' : ''), configure: `npx separe agents mcp --url ${origin}${projectId ? ` --scope project --project ${projectId}` : ''}` }
}
/** The Claude Code command and the JSON config of an MCP server a person signs in to. */
export const connectionSnippets = ({ url, name }: McpTarget, flags = '') => ({
  url,
  claudeCode: `claude mcp add --transport http${flags} ${name} ${url}`,
  json: JSON.stringify({ mcpServers: { [name]: { type: 'http', url } } }, null, 2),
})

/** The clients that take a token; claude.ai, Claude Desktop and ChatGPT sign in with an account only. */
export const TOKEN_CLIENTS = [{ id: 'claude', label: 'Claude Code' }, { id: 'cursor', label: 'Cursor' }, { id: 'codex', label: 'Codex' }, { id: 'other', label: 'Other' }] as const
/** A secret as it is shown: enough to tell it from another one, never enough to use it ("tsm_tPIV…tperRw"). */
export const shortSecret = (secret: string) => (secret.length > 20 ? `${secret.slice(0, 8)}…${secret.slice(-6)}` : secret)
/**
 * One client's setup with a token: `code` is what is shown (the token shortened, a long command broken with
 * backslashes), `copy` what the Copy button gives (the whole token; a command in one line, for any shell).
 */
export function tokenClientSetup(id: (typeof TOKEN_CLIENTS)[number]['id'], { url, name }: McpTarget, secret: string): { label: string; lang: string; code: string; copy: string; note: string } {
  const both = (of: (token: string) => string) => ({ code: of(shortSecret(secret)), copy: of(secret) })
  // The header in one line: JSON.stringify gives it three.
  const json = both((token) => JSON.stringify({ mcpServers: { [name]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2).replace(/\{\s+("Authorization": "[^"]+")\s+\}/, '{ $1 }'))
  switch (id) {
    case 'claude': {
      const parts = (token: string) => [`claude mcp add --transport http ${name}`, url, `--header "Authorization: Bearer ${token}"`]
      return { label: 'In a terminal', lang: 'bash', code: parts(shortSecret(secret)).join(' \\\n  '), copy: parts(secret).join(' '), note: 'Run it once. Claude Code remembers the server.' }
    }
    case 'cursor': return { label: '.cursor/mcp.json', lang: 'json', ...json, note: 'Add it to this file in your project, and keep the file out of the repository.' }
    case 'codex': return { label: '~/.codex/config.toml', lang: 'toml', ...both((token) => `[mcp_servers.${name}]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`), note: 'Add it at the end of this file.' }
    default: return { label: 'JSON config', lang: 'json', ...json, note: 'Most clients read this form. claude.ai and ChatGPT take no token: people connect them with their account.' }
  }
}
/** TES-778: the clients the "Connect your agent" step offers, in its order. */
export const AGENT_CLIENTS = [
  { id: 'claude', label: 'Claude' }, { id: 'cursor', label: 'Cursor' }, { id: 'codex', label: 'Codex' },
  { id: 'chatgpt', label: 'ChatGPT' }, { id: 'other', label: 'Other' },
] as const
export type AgentClientId = (typeof AGENT_CLIENTS)[number]['id']
/** One part of a client's setup: a snippet to copy, or a link that installs the server in one click. */
export type AgentClientPart = { kind: 'code'; label: string; code: string; lang?: string } | { kind: 'link'; label: string; href: string }
/**
 * TES-778: the exact setup per client, from the same account connection as accountConnection() (OAuth, no secret), and
 * the formats `separe agents mcp` writes (sdk/cli/mcp-configure.ts). `remote`: the client connects from its own
 * servers, so the MCP URL must be public HTTPS. TES-1012: `server` is a custom MCP server instead of the whole one; the
 * `separe agents mcp` command sets up only the whole one, so it is left out there.
 */
export function agentClientSetup(id: AgentClientId, origin: string, projectId?: string, server?: McpTarget): { parts: AgentClientPart[]; note: string; remote: boolean } {
  const name = server?.name ?? 'separe'
  const own = accountConnection(origin, projectId)
  const c = server ? connectionSnippets(server) : own
  switch (id) {
    case 'claude': return {
      parts: [{ kind: 'code', label: 'Claude Code, in a terminal', code: c.claudeCode, lang: 'bash' }, { kind: 'code', label: 'claude.ai and Claude Desktop: MCP server URL', code: c.url }],
      note: 'In claude.ai or Claude Desktop: Settings › Connectors › Add custom connector, then paste the URL.', remote: true,
    }
    case 'cursor': return {
      parts: [
        { kind: 'link', label: 'Add to Cursor', href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${name}&config=${btoa(JSON.stringify({ type: 'http', url: c.url }))}` },
        { kind: 'code', label: '.cursor/mcp.json', code: c.json, lang: 'json' },
      ],
      note: 'The link opens Cursor and asks to add the server. Or add the JSON to .cursor/mcp.json in your project.', remote: false,
    }
    case 'codex': return {
      // Codex has no project scope (sdk/cli/mcp-configure.ts): the URL's ?project= makes this project the default.
      parts: [...(server ? [] : [{ kind: 'code' as const, label: 'In a terminal', code: `npx separe agents mcp --url ${origin} --client codex`, lang: 'bash' }]), { kind: 'code', label: '~/.codex/config.toml', code: `[mcp_servers.${name}]\nurl = "${c.url}"`, lang: 'toml' }],
      note: `Then sign in once with: codex mcp login ${name}`, remote: false,
    }
    case 'chatgpt': return {
      parts: [{ kind: 'code', label: 'MCP server URL', code: c.url }],
      note: 'In ChatGPT, turn on developer mode in the settings of apps and connectors, then create a connector with this URL.', remote: true,
    }
    default: return {
      parts: [
        ...(server ? [] : [{ kind: 'code' as const, label: 'In a terminal: sets up Claude Code, Cursor, VS Code, Codex and others', code: own.configure, lang: 'bash' }]),
        { kind: 'code', label: 'MCP server URL', code: c.url }, { kind: 'code', label: 'JSON config (.mcp.json, .cursor/mcp.json and similar)', code: c.json, lang: 'json' },
      ],
      note: `${projectId ? 'Run the command in the website\'s repository. ' : ''}Any client that speaks MCP over HTTP with OAuth works. Most take the URL; some read the JSON. No secret to copy.`, remote: false,
    }
  }
}
export interface ApprovalRequest {
  id: string; projectId: string | null; credential: { kind: 'token' | 'personal'; id: string; label: string }; userId: string | null; tool: string; args: Record<string, unknown>
  summary: string; status: 'pending' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'expired'; result: unknown; decidedBy: string | null; decidedAt: string | null; createdAt: string; expiresAt: string
  /** TES-450: the caller may not read what the call changes: no arguments or result. */
  hidden?: boolean
  /** TES-699: what the call would do, in words (absent when the tool or its credential is gone). */
  preview?: CallPreview
}
/** TES-699: the server's preview of a held call (src/agent/call-preview.ts). */
export interface CallPreview {
  title: string; about: string; effect: 'read' | 'change' | 'destructive'; external: boolean
  facts: { name: string; label: string; value: string }[]
  headline?: string; subject?: { label: string; to?: string[] }; points?: string[]
  /** TES-933: what it means in one sentence; the call is a dry run; the documents it acts on (`title` null: gone, or not yours to read). */
  consequence?: string; dryRun?: true
  documents?: { id: string; dataset: string; title: string | null; type: string | null; typeTitle: string | null }[]
  /** What the description leaves out (shortened values, unknown arguments). */
  notes?: string[]
  /** The dry run Separe made before it asked. */
  check?: { ok: boolean; text: string; problems: string[] }
}

/** "Ops agent (API token)" style label for an origin. */
export function originLabel(o?: CredentialOrigin | null): string {
  if (!o) return 'Unknown'
  if (o.kind === 'user') return o.label
  return `${o.client ? `${o.client} · ` : ''}${o.label}`
}

export const accessKeys = { all: ['agent-access'] as const, groups: ['agent-tool-groups'] as const }

/** TES-976: the live project tokens a credential created: those the caller may revoke, and how many more there are elsewhere. */
export interface DerivedTokens {
  derivedTokens: { id: string; label: string; prefix: string; project: { id: string; name: string }; role: string | null; createdAt: string; lastUsedAt: string | null; automations: { id: string; title: string }[] }[]
  otherDerivedTokens: number
}

/** Account → Connections (personal agent tokens and connected apps of the signed-in user). */
export type PersonalTokenCreated = { token: PersonalToken; secret: string; mcp: { claudeCode?: string; json?: unknown } & Record<string, unknown> }
export const agentAccessApi = {
  get: () => api<AgentAccess>('/v1/auth/agent-access'),
  create: (body: PersonalTokenInput) => api<PersonalTokenCreated>('/v1/auth/agent-tokens', { body }),
  update: (id: string, body: PersonalTokenInput) => api<{ token: PersonalToken }>(`/v1/auth/agent-tokens/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  revoke: (id: string, derived = false) => api(`/v1/auth/agent-tokens/${encodeURIComponent(id)}${derived ? '?derived=true' : ''}`, { method: 'DELETE' }),
  /** TES-976: the project tokens it created (a dry run of revoking it). */
  derived: (id: string) => api<DerivedTokens>(`/v1/auth/agent-tokens/${encodeURIComponent(id)}?dryRun=true`, { method: 'DELETE' }),
  /** TES-583: a limit of its own on a connected app (null: none). */
  limitApp: (id: string, writeScope: WriteScope | null, proof?: object) => api(`/v1/auth/agent-grants/${encodeURIComponent(id)}`, { method: 'PATCH', body: { writeScope, ...proof } }),
  disconnect: (id: string, derived = false) => api(`/v1/auth/agent-grants/${encodeURIComponent(id)}${derived ? '?derived=true' : ''}`, { method: 'DELETE' }),
  disconnectDerived: (id: string) => api<DerivedTokens>(`/v1/auth/agent-grants/${encodeURIComponent(id)}?dryRun=true`, { method: 'DELETE' }),
  groups: () => api<{ groups: ToolGroup[]; toolsets: Toolset[]; presets: Record<string, PolicyPreset> }>('/v1/agent/tool-groups'),
}

/** TES-791: the same words as POLICY_WORDS in src/mcp/policy.ts; other groups use their title. */
const POLICY_WORDS: Record<string, { noun: string; act: string }> = {
  admin: { noun: 'project administration', act: 'project administration' },
  'admin.members': { noun: 'members', act: 'managing members' },
  'admin.tokens': { noun: 'tokens', act: 'managing tokens' },
  instance: { noun: 'the server', act: 'server administration' },
  organizations: { noun: 'organizations', act: 'organization administration' },
  'content.write': { noun: 'drafts', act: 'writing drafts' },
  'content.publish': { noun: 'published content', act: 'publishing' },
  [PUBLIC_MEDIA]: { noun: 'private media', act: 'making media public' },
  schema: { noun: 'the content model', act: 'changing the content model' },
  'ops.copy': { noun: 'copies to another server', act: 'copying to another server' },
  'ops.backups': { noun: 'backups', act: 'backups and restores' },
}
/**
 * Human-readable policy summary, the same wording as the server's describePolicy (src/mcp/policy.ts): plain words,
 * never group keys. `groups` (GET /v1/agent/tool-groups) gives the titles of the groups without words of their own.
 */
export function describePolicy(p?: AgentPolicy | null, groups?: { name: string; title: string }[]): string {
  const list = p?.requireApproval ?? []
  const free = list.includes(PUBLIC_MEDIA_RUNS) ? ', and makes private media public' : ''
  if (!list.some((e) => e !== PUBLIC_MEDIA_RUNS)) return `Runs every tool its role allows${free}`
  const words = (g: string) => POLICY_WORDS[g] ?? (() => { const t = groups?.find((x) => x.name === g)?.title ?? sentenceCase(g.replace(/\./g, ' ')); const n = t.charAt(0).toLowerCase() + t.slice(1); return { noun: n, act: `using ${n}` } })()
  const parts: string[] = []
  const changes: string[] = []
  for (const e of list) {
    if (e === PUBLIC_MEDIA_RUNS) continue
    if (e === 'writes') parts.push('every change')
    else if (e === '*') parts.push('every tool')
    else if (e.startsWith('writes:')) changes.push(words(e.slice('writes:'.length)).noun)
    else parts.push(words(e).act)
  }
  if (changes.length) parts.push(`changes to ${andList([...new Set(changes)])}`)
  const covered = list.some((e) => ['writes', '*', 'media', 'writes:media', PUBLIC_MEDIA].includes(e))
  return `Asks a person before ${andList([...new Set(parts)])}${covered ? '' : free}`
}
export interface ConsentInfo {
  client: { id: string; name: string; clientUri: string | null; logoUri: string | null; source: 'dcr' | 'metadata'; verifiedHost: string | null; redirectHost: string; redirectUri: string; registeredAt: string }
  requested: string[]
  defaults: string[]
  resource: string
  expiresAt: string
  projects: { id: string; name: string; role: string; organizationId: string; permissions: string[]; datasets: { name: string; visibility: string }[] }[]
  /** WS-O: one grant may cover several projects or all of them */
  multiProject?: boolean
  /** TES-446: the user's organizations (a grant spans them); ones that turned off personal agent access are not grantable. */
  organizations: AgentAccessOrg[]
  instanceAdmin?: boolean
  /** TES-899: this person's connection of the same app (Allow replaces it once the app has its new token); null on a first connection. */
  existing: {
    id: string; createdAt: string; lastUsedAt: string | null; permissions: string[]
    reach: { all: boolean; organizations: { id: string; projects: string[] | null }[] }
    datasets: string[] | null; projectDatasets: Record<string, string[]> | null; requireApproval: boolean; replaces: number
    /** TES-583: the limit the person set on the app; a new connection keeps it. */ writeScope?: WriteScope | null
  } | null
  /** TES-1012: the custom MCP server the app connects to: the only thing it opens. `allowed`: whether this person may connect. */
  server?: { id: string; title: string; description: string; projectId: string; summary: string; access: 'read' | 'draft' | 'publish'; types: string[]; typeTitles?: Record<string, string | null>; allowed: boolean } | null
  /** TES-899: the request asks for scopes the existing connection lacks: `added` (marked), `needed` (ticked). */
  stepUp: { added: string[]; needed: string[] } | null
}

export const agentKeys = {
  status: (pid: string) => ['agent-status', pid] as const,
  reviews: (pid: string, ds: string) => ['agent-reviews', pid, ds] as const,
  grants: (pid: string) => ['oauth-grants', pid] as const,
  tokens: (pid: string) => ['agent-tokens', pid] as const,
  approvals: (pid: string, status: string) => ['agent-approvals', pid, status] as const,
  catalog: (pid: string) => ['agent-tool-catalog', pid] as const,
}

export function agentApi(papi: ProjectApi) {
  return {
    status: () => api<AgentStatus>(`${papi.base}/agent/status`),
    run: (ds: string, req: AgentActionRequest) => api<AgentActionResult>(`${papi.base}/agent/action/${ds}`, { body: req }),
    /** TES-815: `paths` applies some of the suggestion's fields (one edited document only). */
    apply: (ds: string, proposalId: string, paths?: string[]) => api<AgentActionResult>(`${papi.base}/agent/action/${ds}`, { body: { apply: proposalId, ...(paths ? { paths } : {}) } }),
    discard: (ds: string, proposalId: string) => api(`${papi.base}/agent/action/${ds}`, { body: { discard: proposalId } }).catch(() => undefined),
    // 0.17: agent drafts are tasks of the Tasks queue (kind draft_review, ids review:<dataset>:<documentId>).
    reviews: (ds: string) => tasksApi(papi.pid).list({ kind: ['draft_review'], dataset: ds, limit: 500 }).then((r) => r.tasks.map((t): ReviewItem => ({ ...(t.details as unknown as ReviewDetails), task: t }))),
    grants: () => papi.get<{ grants: OAuthGrant[] }>('/oauth/grants').then((r) => r.grants),
    revokeGrant: (id: string, derived = false) => papi.send(`/oauth/grants/${id}${derived ? '?derived=true' : ''}`, { method: 'DELETE' }),
    grantDerived: (id: string) => papi.send<DerivedTokens>(`/oauth/grants/${id}?dryRun=true`, { method: 'DELETE' }),
    tokens: () => papi.get<{ tokens: GovernedToken[]; defaults: { tokenRateLimit: number | null; oauthRateLimit: number | null; actionsPerMinute: number } }>('/tokens'),
    setGovernance: (tokenId: string, patch: { rateLimit?: number | null; types?: Partial<TypeScope>; writeScope?: WriteScope | null }) => papi.send(`/tokens/${tokenId}`, { method: 'PATCH', body: patch }),
    setPolicy: (tokenId: string, policy: AgentPolicy | null, proof: { currentPassword?: string; code?: string } = {}) => papi.send(`/tokens/${tokenId}`, { method: 'PATCH', body: { policy, ...proof } }), // TES-596: proof = the step-up
    /** TES-551: link the token to a custom agent (it acts as the agent), or null to remove the link (an admin token: a step-up). */
    setAgent: (tokenId: string, agentId: string | null, proof: { currentPassword?: string; code?: string } = {}) => papi.send(`/tokens/${tokenId}`, { method: 'PATCH', body: { agentId, ...proof } }),
    catalog: () => papi.get<{ groups: ToolGroup[]; toolsets: Toolset[]; presets: Record<string, PolicyPreset>; tools: CatalogTool[] }>('/agent/tools'),
    // 0.17: tool calls waiting for approval are tasks of the Tasks queue (kind tool_call, ids call:<id>).
  }
}

export const oauthApi = {
  request: (id: string) => api<ConsentInfo>(`/v1/oauth/requests/${encodeURIComponent(id)}`),
  approve: (id: string, body: { projectId?: string; organizations?: OrganizationsInput; permissions: string[]; datasets: string[] | null; projectDatasets?: Record<string, string[]> | null; requireApproval?: boolean }) => api<{ redirectTo: string }>(`/v1/oauth/requests/${encodeURIComponent(id)}/approve`, { body }),
  deny: (id: string) => api<{ redirectTo: string }>(`/v1/oauth/requests/${encodeURIComponent(id)}/deny`, { body: {} }),
}

export const useAgentStatus = (papi: ProjectApi, pid: string) =>
  useQuery({ queryKey: agentKeys.status(pid), queryFn: () => agentApi(papi).status(), staleTime: 5 * 60_000, retry: false })

/** "Claude Code · MCP" style label for an agent tag. */
export function agentLabel(tag?: AgentTag | null, fallback = 'Agent'): string {
  if (!tag) return fallback
  const who = tag.client ?? tag.label ?? (tag.kind === 'llm' ? 'AI assist' : fallback)
  const via = tag.via === 'mcp' ? 'MCP' : tag.via === 'studio' ? 'Studio' : tag.via === 'api' ? 'API' : ''
  return via ? `${who} · ${via}` : who
}

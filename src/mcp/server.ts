// MCP over Streamable HTTP, stateless JSON-RPC (POST /mcp). Tools are generated per request from the token's project,
// so tool descriptions always carry the current content model.
import { runApprovedBy, isPerson } from '../ai/provenance.ts' // TES-560
import { effectiveActivity } from '../activity/settings.ts' // TES-485
import { loggingLimits } from '../activity/limits.ts' // TES-485
import { createHash } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES, WRITE_SCOPE_EXCLUDES } from '../auth/write-scope.ts' // TES-583
import { can, expand, instancePermissions, personOf, readsAnything, scopeReads, UNRESTRICTED, userReaches } from '../auth/permissions.ts'
import { SepareError, forbidden, clientError, isSqliteBusy } from '../lib/errors.ts'
import { providerErrorFor } from '../ai/provider-errors.ts' // TES-934
import { writePause, maintenanceInProgress } from '../store/maintenance/pause.ts' // TES-460
import { assertWritable } from '../content/archive.ts' // WS-O3 (O3-09)
import { hidesForms, privacyOf } from '../content/visibility.ts' // TES-865
import type { Permission, Project } from '../store/types.ts'
import './tools/index.ts'
import { planListen, acknowledgement, completion, type ListenPlan } from './subscriptions.ts' // TES-728
import { listResources, resourceTemplates, readResource, listPrompts, getPrompt, actionPrompts, splitResourceUri, type ResourceScope } from './resources.ts'
import { VERSION } from '../version.ts'
import { moduleOff, moduleEnabled } from '../modules.ts' // 0.17: optional modules
import { instructionDataset, mcpInstructions } from '../ai/compiler.ts' // TES-551
import { handleTasks, handleModernTasks, modernTask, taskOf, TASK_TOOLS, TASKS_PROTOCOL } from './tasks.ts' // TES-551 (M2 leftover): MCP tasks for start_ai_run
import { RunStore } from '../ai/runtime/store.ts'
import { promptUser } from '../ai/memory.ts' // TES-551 (M4): a person's preferences in their agent's instructions
import { refusalCode, CACHE, LEGACY, LEGACY_ONLY, META, MODERN, SUPPORTED, TASKS_EXTENSION, checkHeaders, declaresTasks, declaresVersion, modernResult, requestEra, tasksRequired, type CacheHint, type Era } from './protocol.ts' // TES-726

/** WS-G (TES-207): resources per resources/list page (clients follow nextCursor); tests may lower it. */
export const mcpLimits = { resourcePage: 100, /** Requests in one JSON-RPC batch (POST /mcp with an array). */ batch: 50 }

import { onSurface, type ToolSurface, type ApiLimit } from './registry.ts' // TES-551
import { apiGroups } from './api.ts' // TES-711
import { toolsetOf, toolsetForGroup, unknownToolsets, validToolsets } from './toolsets.ts' // TES-708, TES-713
import { ToolOutput } from '../ai/runtime/output.ts'
import { providers, globalProviders, toolCallObservers, checkRequiredArgs, checkUnknownArgs, type Tool, type GlobalTool, type ToolAnnotations } from './registry.ts'
export type { Tool, ToolContext, ToolProvider } from './registry.ts'
export { registerToolProvider, toolHelpers } from './registry.ts'
import type { McpCredential } from './credential.ts'
import { serverTools } from '../mcp-servers/tools.ts' // TES-1012
import { makesServer, mcpServers, personRequired } from '../mcp-servers/access.ts' // TES-1012
import { credentialFromRef, fromToken, mcpCredential } from './credential.ts'
import { covers, decide, describePolicy } from './policy.ts'
import { CORE, coreToolsFor, globalListed, inToolsets, moduleOf, offModuleOf, parseToolsets, projectDigest, projectTools as tools, normalizeTool, policyTool, listingFacts, AGENT_CORE_EXTRA } from './toolsets.ts' // TES-644
export { CORE_TOOLS, CORE_LIST_BUDGET, CORE_TOOL_MAX, AGENT_CORE_EXTRA, PAGE_CORE_TOOLS, coreToolsFor, moduleOf, parseToolsets, inToolsets } from './toolsets.ts'
import { projectApi } from '../setup/project-hosts.ts' // TES-417
import { agents } from '../agent/index.ts'
import { OAUTH_SCOPES } from '../agent/oauth.ts' // TES-873
import type { ApprovalRequest } from '../agent/credentials.ts'
import { approvalHome, approvalUnavailable, type ApprovalHome, INBOX_LABEL, outsideInboxUrl, outsideRulePlace } from '../agent/approvals.ts' // TES-694
import { holdingRules, projectPlace, type HoldReason } from '../inbox/rules.ts' // TES-890: the one evaluator
import { outsideChanged } from '../inbox/live.ts'
import { notifyAgentCallWaiting } from '../email/notices.ts' // TES-694
import { redact, redactText } from '../lib/redact.ts'
import { toolBoundary, toolIds, studioOnly } from '../auth/agent-boundaries.ts' // TES-856
import { runInCallScope, callScope, type CallScope } from '../activity/scope.ts' // 0.34 (TES-365): one activity event per tool call
import { recordCallWrites } from '../activity/content.ts'
import { currentRequest } from '../identity/request.ts'
import { countApiRequest, apiRequestsThisMonth } from '../organizations/usage.ts' // 0.18 (WS-O1)
import { organizationsOf, quotaExceeded } from '../organizations/access.ts' // 0.18 (WS-O1); TES-873
import { routePathOf } from '../lib/route-path.ts'
import { FOLDER_ID } from '../media/fields.ts'
import { pictureOf } from './picture.ts'

/**
 * TES-551: the project's compiled instructions for MCP clients (surface mcp, at most 12,000 characters; the rest is in
 * separe://<project>/instructions and get_project_context), with the on-request ones listed as skills. Empty when the
 * project has none. Nothing depends on initialize: the same text is in the resource and get_project_context.
 */
function serverInstructionsOf(app: App, project: Project, access: Access): string {
  if (!moduleEnabled(app, 'ai', project.id)) return ''
  const m = mcpInstructions(app, project, instructionDataset(app, project, access), promptUser(access)) // TES-551 (M4): the person's preferences
  if (!m.short && !m.skills.length) return ''
  // SIZE-1 (0.121): Claude Code keeps the first 4,096 characters of the instructions. Short admin instructions come
  // whole; longer ones start here and continue in get_project_context (instructions) and the resource.
  const text = m.short.length > INSTRUCTIONS_INLINE ? `${m.short.slice(0, m.short.lastIndexOf(' ', INSTRUCTIONS_INLINE))} … (continued in get_project_context: instructions)` : m.short
  const skills = m.skills.length ? `On-request instructions (list_ai_instructions with the slug, or the resource): ${m.skills.map((x) => `${x.slug} (${x.title}${x.description ? `: ${x.description}` : ''})`).join('; ')}.\n` : ''
  return `Instructions of this project (from its admins; follow them where they apply; all of them: get_project_context or separe://${project.id}/instructions):\n${text ? `${text}\n` : ''}${skills}`
}
/** CON-6 (0.121): what a write-only token (content:create only) hears on /mcp. */
const WRITE_ONLY = { message: 'This token is write-only: it creates documents over HTTP and has no MCP tools.', hint: 'Use it from the website (POST /p/<project>/v1/data/mutate/<dataset> with create mutations of the types it may create); for an agent, ask a project admin for a token that reads (a contributor token), or connect with OAuth' }
/** TES-816: what a credential with module permissions but no content:read (analytics:read, email:read, …) hears on /mcp. */
const NO_CONTENT = 'This credential does not read content (no content:read): tools/list shows the tools its permissions allow (such as analytics or the email log). To read documents, the schema or history, ask a project admin for a credential with content:read.'
/**
 * TES-816: tools whose work is checked by what they reach (call_api: the route; call_tool: the tool it runs; get_settings:
 * each section's route; describe_api: only the route list). Any credential that reads something may call them, also
 * one with only module permissions (analytics:read, email:read, …); every other tool needs its own permission.
 */
const ROUTER_TOOLS: ReadonlySet<string> = new Set(['call_api', 'call_tool', 'get_settings', 'describe_api'])
/** May this access call the tool (its permission, or any reading permission for a router tool)? */
const mayUse = (a: Access, t: { name: string; perm?: string }): boolean => ROUTER_TOOLS.has(t.name) ? readsAnything(a) : can(a, (t.perm ?? 'content:read') as never)
/** What every MCP server of an instance calls itself; the title says which one it is. */
const SERVER_NAME = 'separe'
/** SIZE-1: the most characters of the admins' instructions that initialize carries itself. */
const INSTRUCTIONS_INLINE = 1_200
/** SIZE-1: the most characters of the initialize instructions (Claude Code cuts at 4,096). */
const INSTRUCTIONS_MAX = 4_000


/** TES-453: what the project's core set adds to CORE_TOOLS, for the server instructions. */
function coreNote(app: App, projectId: string): string {
  const extra = [...coreToolsFor(app, projectId)].filter((n) => !CORE.has(n))
  return extra.length ? ` (with ${extra.join(', ')} for this project's page trees and Notion-style pages)` : ''
}
/** TES-713: the toolsets of the connection that are not toolsets, never silent: they list nothing. */
function unknownNote(app: App, toolsets: Set<string>): string {
  const unknown = unknownToolsets(app, toolsets)
  return unknown.length ? ` Not toolsets (they list nothing): ${unknown.map((u) => `"${u.name}"${u.closest ? ` (did you mean "${u.closest}"?)` : ''}`).join(', ')}.` : ''
}

/**
 * TES-551: the registry tools of an agent surface (the Studio assistant, M2's agent runs), normalized like MCP tools
 * (group, title, annotations), for the module switches of the project. The caller's permissions decide what it may run.
 */
export function surfaceTools(app: App, project: Project, access: Access, surface: Exclude<ToolSurface, 'mcp'>): Tool[] {
  const list = providers.flatMap((p) => p({ app, project, access, digest: '' })).filter((t) => onSurface(t, surface))
  for (const t of list) normalizeTool(t)
  return list.filter((t) => { const m = moduleOf(t); return !m || moduleEnabled(app, m, project.id) })
}

/**
 * TES-551 (M2): tools a custom agent never gets: decide_task approves and publishes drafts and decides automation steps
 * under another policy group, so an agent could pass its own checkpoints with it. TES-711: call_api is no longer here:
 * agents get a limited one (reads, and writes in the groups of their toolsets: ToolContext.apiLimit).
 */
export const NEVER_FOR_AGENTS = new Set(['decide_task'])
/**
 * TES-708: MCP-only tools the agent runtime never offers (the assistant loads toolsets, custom agents have theirs).
 * TES-815: ask_assistant is a person's own connection talking to the assistant; the assistant and agents never get it.
 */
const MCP_ONLY = new Set(['call_tool', 'ask_assistant'])
/** TES-551 (M2): most tools a custom agent's run offers the model (selection gets worse beyond a few dozen). */
export const MAX_AGENT_TOOLS = 80

/**
 * TES-711: a limit whose groups are computed once, when the first call asks (the tool list is built by then). TES-713:
 * `every` gives the project tools the refusal's hint names a toolset from (the one that writes in the group).
 */
function lazyLimit(surface: ApiLimit['surface'], compute: () => Set<string>, every: () => readonly Tool[]): ApiLimit {
  let groups: Set<string> | null = null
  return { surface, groups: () => (groups ??= compute()), toolsetFor: (g) => toolsetForGroup(every(), g) }
}

/**
 * TES-551 (M2): the tools of a custom agent's background run: the project's MCP tools in its toolsets (plus `allow`,
 * minus `deny`) that its credential may call, and the agent-run tools (proposals, read_instruction). Sorted by name,
 * at most MAX_AGENT_TOOLS. Global tools (projects, instance users) are never offered. TES-711, TES-713: its call_api
 * reads every route and writes in the policy groups of these tools' writes (src/mcp/api.ts apiGroups).
 */
export function agentRunTools(app: App, project: Project, access: Access, spec: { toolsets: string[]; allow?: string[]; deny?: string[] }): Tool[] {
  return agentToolList(app, project, access, spec).tools
}
/** TES-935: does an agent's Never allow list (tool names and policy groups) cover this tool? */
const denies = (deny: readonly string[] | undefined, t: Tool, args: Record<string, unknown> = {}): boolean => !!deny?.length && (deny.includes(t.name) || deny.some((e) => covers(e, policyTool(t, args))))
/**
 * TES-713: the tools a custom agent is offered (agentRunTools) and the names its toolsets, allow and deny would add
 * beyond MAX_AGENT_TOOLS (cut by name). The agent's read reports them and the Studio warns, so the cut is never silent.
 */
export function agentToolList(app: App, project: Project, access: Access, spec: { toolsets: string[]; allow?: string[]; deny?: string[] }): { tools: Tool[]; leftOut: string[] } {
  const toolsets = new Set(spec.toolsets.length ? spec.toolsets : ['core'])
  const core = new Set([...coreToolsFor(app, project.id), ...AGENT_CORE_EXTRA])
  const allow = new Set(spec.allow ?? [])
  let list: Tool[] = []
  let every: Tool[] = []
  const limit = lazyLimit('agent', () => apiGroups(list), () => every)
  every = tools(app, project, access, fromAccess(app, access), undefined, limit)
  const mcp = every.filter((t) => !NEVER_FOR_AGENTS.has(t.name) && !MCP_ONLY.has(t.name) && (inToolsets(toolsets, t, core) || allow.has(t.name)))
  const own = surfaceTools(app, project, access, 'agent_run').filter((t) => !mcp.some((x) => x.name === t.name))
  const sorted = [...mcp, ...own].filter((t) => !denies(spec.deny, t) && mayUse(access, t)).sort((a, b) => a.name.localeCompare(b.name))
  list = sorted.slice(0, MAX_AGENT_TOOLS)
  return { tools: list, leftOut: sorted.slice(MAX_AGENT_TOOLS).map((t) => t.name) }
}
/**
 * 2026-11-24 (assistant tools): every project MCP tool the Studio assistant may offer a person, in every toolset: the
 * same assembly as agentRunTools (the module switches, the person's permissions and scopes, NEVER_FOR_AGENTS left out).
 * The assistant offers the core set and loads the other toolsets on demand (src/ai/assistant/toolsets.ts). TES-711:
 * `groups` gives the groups its call_api writes in (the conversation's tools: src/ai/assistant/toolsets.ts toolbox).
 */
export function personTools(app: App, project: Project, access: Access, groups?: () => Set<string>): Tool[] {
  let list: Tool[] = []
  // Asked on every call: load_tools adds toolsets mid-turn.
  const limit: ApiLimit | undefined = groups ? { surface: 'assistant', groups, toolsetFor: (g) => toolsetForGroup(list, g) } : undefined
  list = tools(app, project, access, fromAccess(app, access), undefined, limit).filter((t) => !NEVER_FOR_AGENTS.has(t.name) && !MCP_ONLY.has(t.name) && mayUse(access, t))
  return list
}
/**
 * TES-781: the tools outside projects the instance-scope Studio assistant may offer a person: the global tools their
 * credential (src/mcp/credential.ts fromStudioPerson) lists, with the module switches; NEVER_FOR_AGENTS left out.
 */
export function personGlobalTools(app: App, cred: McpCredential): GlobalTool[] {
  return globalTools(app, cred).filter((t) => !NEVER_FOR_AGENTS.has(t.name) && !MCP_ONLY.has(t.name))
}
/**
 * TES-1000: read_docs for the assistant inside a project. It belongs to no project, so personTools leaves it out;
 * search_knowledge points to it for a docs section, and Craft reads the topic files of its skill with it.
 */
export const docsTool = (app: App, access: Access): Tool | undefined => globalTools(app, fromAccess(app, access)).find((t) => t.name === 'read_docs') as Tool | undefined
/** TES-711, TES-713: the call_api groups of the assistant: those of the write tools a conversation offers. */
export const assistantGroups = (offered: Tool[]) => apiGroups(offered)
/**
 * TES-711: the project tools of an MCP credential: a token linked to a custom agent gets the agent's limited call_api
 * (the groups of agentRunTools, as in its runs).
 */
function credTools(app: App, project: Project, access: Access, cred: McpCredential, toolsets?: Set<string>): Tool[] {
  if (cred.server) { const own = serverTools(app, project, access, cred.server); for (const t of own) normalizeTool(t); return own } // TES-1012: its own tools, no others
  const spec = cred.agent?.tools
  let every: Tool[] = []
  const limit = spec ? lazyLimit('agent', () => apiGroups(agentRunTools(app, project, access, spec)), () => every) : undefined
  every = tools(app, project, access, cred, toolsets, limit)
  return every
}
/** Does this call need confirm: true (always for the tool, or for these arguments)? */
export const needsConfirm = (t: Tool, args: Record<string, unknown>) => needsConfirmation(t, args)
/** TES-551 (M2): the policy facts of one call (call-dependent groups: update_settings by its section). */
export const callFacts = (t: Tool, args: Record<string, unknown>) => policyTool(t, args)
/** TES-890: every policy group a call counts as (the approval rules look at them); none for a call that only reads. */
export function groupsOf(t: Tool | GlobalTool, args: Record<string, unknown>): string[] {
  const f = policyTool(t, args)
  return f.readOnly ? [] : [f.group, ...(f.also ?? [])]
}
/** Does a tool wait for a person as it is listed, before its arguments are known (the note in its description)? */
const holdsListed = (app: App, cred: McpCredential, project: Project | null, t: Tool | GlobalTool): boolean =>
  holdingRules(app, project ? projectPlace(project.id) : { scope: 'instance' }, 'agent', listingFacts(t), { boundary: toolBoundary(t.name).tier === 'approval', policy: cred.policy }).length > 0
/**
 * TES-711: the error a tool's `check` refuses one call with (an agent's call_api outside its toolsets), or null. The
 * agent runtime asks before it decides the call, so a refused call is never held for a person.
 */
export function callRefusal(t: Tool, args: unknown, app?: App, projectId?: string | null): SepareError | null {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
  // TES-856: a Studio-only call of the agent boundaries is refused outright (never held for a person who cannot let it through).
  const b = toolBoundary(t.name, a, app, projectId)
  if (b.tier === 'studio' && app) return studioOnly(app, b.area!, toolIds(t.name, a, projectId ?? null, null), { read: policyTool(t, a).readOnly })
  if (!t.check) return null
  try { t.check(a); return null } catch (e) {
    return e instanceof SepareError ? e : new SepareError(400, 'invalid_arguments', (e as Error)?.message ?? String(e), { hint: `Check the arguments against ${t.name}'s inputSchema` })
  }
}
/**
 * TES-711: the hints of one call for the agent runtime's floor: the tool's annotations with this call's read-only flag
 * and, where the tool knows it per call (call_api), its destructiveness.
 */
export const callAnnotations = (t: Tool, facts: { readOnly: boolean; destructive?: boolean }): ToolAnnotations =>
  ({ ...t.annotations, readOnlyHint: facts.readOnly, ...(facts.destructive !== undefined ? { destructiveHint: facts.destructive } : {}) })
/**
 * TES-551 (security review): every permission a person needs to make this call themselves: the tool's own, the
 * permission of the policy group the call acts in (run_document_actions that publishes or deletes: content:publish;
 * a schema change: schema:write; …) and of the groups its writes also count as, and content:publish for a call that
 * destroys data. The same facts the floor decides by, so an approver never needs less than the call does.
 */
export function callPermissions(t: Tool, args: Record<string, unknown>, o: { destroys?: boolean } = {}): string[] {
  const facts = policyTool(t, args)
  const out = new Set<string>([t.perm ?? 'content:read'])
  if (!facts.readOnly) {
    out.add(PERM_OF_GROUP(facts.group))
    for (const g of facts.also ?? []) out.add(PERM_OF_GROUP(g))
  }
  if (o.destroys) out.add('content:publish')
  return [...out]
}

/** WS-O: tools that work without a project (list_projects, create_project, instance users, …). */
function globalTools(app: App, credential: McpCredential): GlobalTool[] {
  if (credential.server) return [] // TES-1012
  // WS-I: write-only credentials get no tools at all (not even list_projects). TES-816: a credential that reads only a
  // module's area (analytics:read, …) keeps them.
  const reader = credential.projects().some((p) => { const a = credential.access(p.id); return !!a && readsAnything(a) })
  if (!reader && !credential.instancePrincipal() && !credential.organizationPrincipal() && !credential.opsPrincipal?.()) return [] // 0.18: an organization token of an empty organization can still create projects; TES-475: an ops instance token reads instance operations
  const list: GlobalTool[] = []
  for (const p of globalProviders) list.push(...p({ app, credential }))
  for (const t of list) normalizeTool(t)
  return list.filter((t) => globalOn(app, t))
}
/**
 * TES-621: a global tool that names its module (`module`) is not listed or run while the module is off at the
 * instance. Only the explicit field counts: the AI preference tools (group "ai", no module) stay, so people can still
 * read and delete their stored preferences.
 */
const globalOn = (app: App, t: GlobalTool) => !t.module || moduleEnabled(app, t.module)

// ---------------------------------------------------------------------------------------------------------------- WS-O
// Tool listing and execution for one credential. Every tools/call goes through runTool → execute, the single place
// where permissions, the agent policy, confirmations, limits, approvals and the audit entry are applied.

/** Union of enum values (so a multi-project tool accepts every project's types), recursively over properties/items. */
function mergeSchema(a: any, b: any): any {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a
  const out = { ...a }
  if (Array.isArray(a.enum) && Array.isArray(b.enum)) out.enum = [...new Set([...a.enum, ...b.enum])]
  if (a.properties && b.properties) {
    out.properties = { ...a.properties }
    for (const [k, v] of Object.entries(b.properties)) out.properties[k] = k in a.properties ? mergeSchema(a.properties[k], v) : v
  }
  if (a.items && b.items) out.items = mergeSchema(a.items, b.items)
  return out
}

const APPROVAL_NOTE = '\n\nRequires human approval: the call is queued and returns status "approval_required".'
type Listed = { name: string; title?: string; description: string; inputSchema: any; annotations?: ToolAnnotations }

/** Tools the credential may call in a project (permissions + policy), with approval notes in their descriptions. */
function allowedTools(app: App, project: Project, access: Access, cred: McpCredential, toolsets: Set<string>): Listed[] {
  const out: Listed[] = []
  const core = coreToolsFor(app, project.id)
  for (const t of credTools(app, project, access, cred, toolsets)) {
    // WS-I: tools without an explicit perm are read tools and need content:read (write-only tokens get none).
    if (!mayUse(access, t)) continue
    if (!cred.server && !inToolsets(toolsets, t, core)) continue
    if (cred.agent && !agentOffers(cred, t, new Set([...core, ...AGENT_CORE_EXTRA]))) continue // TES-551 (M3): a token linked to an agent lists the agent's tools only
    const description = holdsListed(app, cred, project, t) ? `${t.description}${APPROVAL_NOTE}` : t.description
    out.push({ name: t.name, title: t.title, description, inputSchema: t.inputSchema, annotations: t.annotations })
  }
  return out
}

function listTools(app: App, cred: McpCredential, toolsets: Set<string>): Listed[] {
  const projects = cred.projects()
  const multi = projects.length > 1
  const byName = new Map<string, Listed>()
  for (const project of projects) {
    const access = cred.access(project.id)
    if (!access) continue
    for (const t of allowedTools(app, project, access, cred, toolsets)) {
      const cur = byName.get(t.name)
      byName.set(t.name, cur ? { ...cur, inputSchema: mergeSchema(cur.inputSchema, t.inputSchema) } : { ...t, inputSchema: structuredClone(t.inputSchema) })
    }
  }
  const ids = projects.map((p) => p.id)
  // 0.17: only multi-project credentials get a "project" argument (single-project calls may still pass it).
  // TES-446: with a default project (/mcp?project=…) it is optional and defaults to that project.
  const pinned = cred.pinned ? cred.defaultProjectId() : null
  const projectProp = pinned
    ? { type: 'string', enum: ids, description: `Project id; default: ${pinned} (this connection's project). This credential can act in ${ids.length} projects (see list_projects); pass another id to act there.` }
    : { type: 'string', enum: ids, description: `Project id. This credential can act in ${ids.length} projects (see list_projects); descriptions show the first project's content model.` }
  const out: Listed[] = []
  for (const t of byName.values()) {
    if (multi) {
      const schema = t.inputSchema
      schema.properties = { project: projectProp, ...(schema.properties ?? {}) }
      // TES-517: a scoped tool needs no project for scope "instance" or "organization", so "project" is optional there
      // (a project-scoped call without it answers project_required).
      // TES-712: nor for call_api, whose instance and organization paths need no project.
      if (!pinned && !schema.properties.scope && t.name !== 'call_api') schema.required = [...new Set(['project', ...(schema.required ?? [])])]
    }
    out.push(t)
  }
  for (const g of globalTools(app, cred)) {
    // TES-517: a scoped tool is listed as the project tool; without projects, for credentials that act at the instance or in an organization.
    if (g.scoped && (projects.length || !(cred.instancePrincipal() || cred.organizationPrincipal()))) continue
    // Without a project the default listing would hold nothing to start with: the tools that make the first project
    // are listed in every toolset (a client can only call what tools/list shows).
    // TES-875: an account keeps list_projects, list_organizations and create_project with a project (globalListed).
    if (!globalListed(cred, g, toolsets, projects.length)) continue
    const d = decide(cred.policy, policyTool(g))
    if (!d.ok) continue
    out.push({ name: g.name, title: g.title, description: d.approval ? `${g.description}${APPROVAL_NOTE}` : g.description, inputSchema: g.inputSchema, annotations: g.annotations })
  }
  return out
}

interface ToolOutcome { result?: unknown; error?: { code: string; message: string; details?: unknown; hint?: string }; unknownTool?: boolean }

/** 0.18 (WS-O1): count an MCP project tool call as an API request of the organization; 429 quota_exceeded past its quota. */
function countOrganizationRequest(app: App, organizationId: string, superadmin: boolean) {
  const limit = app.identity.orgs.get(organizationId)?.quotas.apiRequestsPerMonth
  if (limit !== undefined && limit !== null && !superadmin) {
    const used = apiRequestsThisMonth(app, organizationId)
    if (used >= limit) throw quotaExceeded('apiRequestsPerMonth', limit, used, 429)
  }
  countApiRequest(app, organizationId)
}

type RunOpts = { approvalId?: string; /** TES-560: the person who approved the held call, and when it was held */ approvedBy?: string; heldAt?: string
  /** TES-694: an approved call that was held outside projects runs as the global tool it was (never in a project). */ global?: boolean
  /** TES-713: the toolsets of the connection (get_project_context reports them). */ toolsets?: Set<string> }
type Resolved = { global: GlobalTool } | { project: Project; access: Access; tool: Tool } | { outcome: ToolOutcome }

/** Resolve the project of a call and run the tool. Used by tools/call, by approved requests and by call_tool. */
async function runTool(app: App, cred: McpCredential, name: string, rawArgs: unknown, opts: RunOpts = {}): Promise<ToolOutcome> {
  const args: Record<string, any> = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {}
  if (name === CALL_TOOL) return runByName(app, cred, args, opts) // TES-708
  const r = resolveTool(app, cred, name, args, opts.global, opts.toolsets)
  if ('outcome' in r) return withheldOr(app, cred, name, r.outcome)
  if ('global' in r) return execute(app, cred, null, null, r.global, args, opts)
  return execute(app, cred, r.project, r.access, r.tool, args, opts)
}

/** TES-875: an unknown tool that exists outside projects, but not for this credential, answers why (withheldGlobal). */
function withheldOr(app: App, cred: McpCredential, name: string, outcome: ToolOutcome): ToolOutcome {
  const held = outcome.unknownTool ? withheldGlobal(app, cred, name) : null
  return held ? { error: held } : outcome
}

/**
 * The tool a call names as this credential sees it: a global tool, or a project tool with its project and access (the
 * project argument is resolved and removed from `args`), or the outcome that refuses it (unknown tool, a project that
 * is required or out of reach, a module that is off, an agent token's tool outside the agent's).
 */
function resolveTool(app: App, cred: McpCredential, name: string, args: Record<string, any>, forceGlobal = false, toolsets?: Set<string>): Resolved {
  const g = globalTools(app, cred).find((t) => t.name === name)
  const projects = cred.projects()
  const projectArg = typeof args.project === 'string' && args.project ? args.project : undefined
  // TES-446: a connection with a default project (/mcp?project=…) uses it when the call names none.
  const pid = projectArg ?? (cred.pinned ? cred.defaultProjectId() ?? undefined : projects.length === 1 ? projects[0].id : undefined)
  // TES-517: a scoped tool runs without a project when the credential has none, or when the call names none and acts
  // outside projects (scope "instance" or "organization"; TES-712: call_api on an instance or organization path);
  // otherwise it is the project tool below.
  if (g && (forceGlobal || !g.scoped || !projects.length || (!pid && (args.scope === 'instance' || args.scope === 'organization' || !!g.heldOutside?.(args))))) { delete args.project; return { global: g } }
  if (forceGlobal) return { outcome: { unknownTool: true } }
  delete args.project
  if (!pid) {
    // TES-475: a credential that reaches no project (an ops instance token, an organization token of an empty
    // organization) has no project tools: an unknown tool, not a 404 for the whole request.
    if (!projects.length && !cred.defaultProjectId()) return { outcome: { unknownTool: true } }
    const known = tools(app, projects[0] ?? app.project(cred.defaultProjectId() ?? ''), cred.access(projects[0]?.id ?? '') ?? emptyAccess(), cred).some((t) => t.name === name)
    if (!known && projects.length) return { outcome: { unknownTool: true } }
    return { outcome: { error: { code: 'project_required', message: `${name} needs a project: this credential can act in ${projects.length} projects`, details: { projects: projects.map((p) => ({ id: p.id, name: p.name })) }, hint: 'Pass "project" with one of the listed ids (list_projects shows them with your role), or connect with a default project: …/mcp?project=<id>' } } }
  }
  const access = projects.some((p) => p.id === pid) ? cred.access(pid) : null
  if (!access) {
    // TES-446: the project's organization revoked this connection or turned off personal agent access: say so.
    const why = cred.denial?.(pid)
    if (why) return { outcome: { error: { code: why.code, message: why.message, details: why.details, hint: why.hint } } }
    return { outcome: { error: { code: 'project_not_allowed', message: `This credential cannot act in project ${pid}`, details: { projects: projects.map((p) => p.id) }, hint: 'Call list_projects for the projects you can use' } } }
  }
  const project = app.project(pid)
  const tool = credTools(app, project, access, cred, toolsets).find((t) => t.name === name)
  if (!tool) {
    if (cred.server) return { outcome: { unknownTool: true } } // TES-1012: what else the project has is not this caller's to know
    // 0.121: a tool of a module that is off in this project: 404 module_disabled with how to turn it on.
    const off = offModuleOf(app, project, access, name)
    if (off) return { outcome: { error: moduleOff(app, off, project.id).toJSON().error as ToolOutcome['error'] } }
    const held = withheldTool(app, project, access, name)
    if (held) return { outcome: { error: held } }
    return { outcome: { unknownTool: true } }
  }
  // TES-935: a denied group also covers a tool that acts in it only with these arguments (run_document_actions that publishes).
  if (!agentOffers(cred, tool, new Set([...coreToolsFor(app, project.id), ...AGENT_CORE_EXTRA])) || (cred.agent && denies(cred.agent.tools.deny, tool, args))) {
    return { outcome: { error: { code: 'tool_not_allowed', message: `${name} is not one of the tools of the ${cred.agent!.name} agent this token acts as`, details: { agent: cred.agent!.slug },
      hint: 'Use the agent\'s tools (tools/list), or ask a project admin to add the tool or its toolset to the agent (Settings › AI › Agents)' } } }
  }
  return { project, access, tool }
}

/**
 * TES-742: a project tool that exists, but not for this credential: its permission or its type scope does not grant
 * it (a read token and list_submissions, which needs the form types' private content). 403 tool_not_granted names what
 * is missing, where unknown_tool would send the caller to check the spelling. Only tools an administrator of this
 * project would get count: a tool of a module or plugin that is off here stays unknown_tool. Only on the error path.
 */
function withheldTool(app: App, project: Project, access: Access, name: string): ToolOutcome['error'] | null {
  const full: Access = { principal: access.principal, projectId: project.id, perms: expand(['admin']), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: access.author }
  const t = tools(app, project, full, undefined, new Set(['core'])).find((x) => x.name === name)
  if (!t) return null
  const toolset = toolsetOf(t).name
  // TES-865: the forms tools work on submissions, which need content:private-fields as well: named when the type scope
  // already names a form (else the scope is what to change first).
  const privacy = privacyOf(app.schemas.get(project.id))
  const pii = t.group === 'forms' && hidesForms(access, privacy) && [...privacy.forms].some((f) => scopeReads(access, f, true))
  const perm = t.perm && !can(access, t.perm as never) ? t.perm : pii ? 'content:private-fields' : null
  return {
    code: 'tool_not_granted',
    message: perm ? `${name} needs the ${perm} permission, which this credential does not have` : `${name} works on document types this credential may not read`,
    details: { tool: name, toolset, ...(perm ? { permission: perm } : {}) },
    hint: perm
      ? `It is a tool of the "${toolset}" toolset. A project admin can give the token or its role ${perm} (Settings › API › Tokens, or Settings › Roles); get_project_context { tools: true } lists the tools you may call`
      : `It is a tool of the "${toolset}" toolset. Its types are outside this credential's type scope; private types (form submissions are private) need naming in the scope: types.read ["*", "<type>"]. A project admin can create a token that grants them (Settings › API › Tokens); get_project_context { tools: true } lists the tools you may call`,
  } as ToolOutcome['error']
}

/** TES-873: an OAuth connection to ask for more scopes (an MCP step-up, RFC 6750 §3.1). */
interface StepUp { needed: Permission; scope: Permission[]; message: string; hint: string }
/** The consent screen's labels (admin/src/components/agent/AccessChooser.tsx PERMISSIONS). */
const SCOPE_LABEL: Partial<Record<Permission, string>> = { 'content:write': 'Create and edit drafts', 'content:publish': 'Publish, unpublish and delete documents', 'assets:write': 'Upload and edit images and files', 'schema:write': 'Change the content model', admin: 'Manage the project' }

/**
 * TES-873: a tools/call an OAuth connection may not make because its grant lacks a scope that the person who approved it
 * holds (their role in the project, or their organization or instance role for a tool outside projects): the scopes to
 * authorize again with, so the client can step up (MCP authorization spec, "Scope Challenge Handling"). null for every
 * other refusal: other credentials, a person who lacks the permission themselves (consent could not grant it), a
 * one-project grant and a tool outside projects (only a grant over the person's projects acts there). Only on the error
 * path. The step-up grants nothing by itself: the consent screen checks the role again and the person ticks the scope.
 */
function scopeStepUp(app: App, cred: McpCredential, name: string, rawArgs: unknown, r: ToolOutcome): StepUp | null {
  if (!cred.user || cred.server || (cred.kind !== 'token' && cred.kind !== 'personal')) return null
  const grant = agents(app).oauth.mcpGrantScopes(cred.ref)
  if (!grant) return null
  const granted = grant.scopes
  const has = expand(granted)
  const args: Record<string, unknown> = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs as Record<string, unknown> : {}
  // call_tool { name, arguments, project }: the tool it ran.
  const inner = name === 'call_tool' && typeof args.name === 'string'
  const tool = inner ? args.name as string : name
  const targetArgs = inner ? { ...(args.arguments && typeof args.arguments === 'object' ? args.arguments as Record<string, unknown> : {}), ...(args.project !== undefined ? { project: args.project } : {}) } : args
  const user = cred.user
  const orgRole = (roles: string[]) => user.isInstanceAdmin || organizationsOf(app, { kind: 'user', user }).some((o) => !!o.role && roles.includes(o.role) && !o.organization.suspendedAt)
  let needed: Permission | null = null
  let eligible = false
  const details = (r.error?.details ?? {}) as { required?: unknown; permission?: unknown }
  const required = r.error?.code === 'forbidden' ? details.required : r.error?.code === 'tool_not_granted' ? details.permission : undefined
  // A tool outside projects the grant does not offer: unknown, or (TES-875, withheldGlobal) tool_not_granted with the credential's kind.
  const offGrant = !!r.unknownTool || (r.error?.code === 'tool_not_granted' && (r.error.details as { credential?: unknown } | undefined)?.credential !== undefined)
  if (typeof required === 'string' && OAUTH_SCOPES.includes(required as Permission)) {
    needed = required as Permission
    const projects = cred.projects()
    const pid = typeof targetArgs.project === 'string' && targetArgs.project ? targetArgs.project : cred.defaultProjectId() ?? (projects.length === 1 ? projects[0].id : null)
    eligible = !!pid && projects.some((p) => p.id === pid) && !!app.identity.userAccess(pid, user)?.perms.has(needed)
  } else if (cred.kind === 'personal' && (required === 'instance:admin' || required === 'organization administrator' || required === 'organization:developer' || offGrant)) {
    // Tools outside projects (create_project, organization and instance tools) need admin in the grant; without it they
    // are refused, or not offered at all (unknown_tool).
    let global: GlobalTool | undefined
    if (offGrant) for (const p of globalProviders) { global ??= p({ app, credential: cred, catalog: true }).find((t) => t.name === tool && t.perm === 'admin') }
    if (offGrant && !global) return null
    needed = 'admin'
    eligible = required === 'instance:admin' || global?.toolset === 'instance' ? !!user.isInstanceAdmin
      : required === 'organization administrator' ? orgRole(['administrator']) : orgRole(['administrator', 'developer'])
  }
  if (!needed || !eligible || has.has(needed) || (grant.limited && WRITE_SCOPE_EXCLUDES.includes(needed))) return null // TES-583: granting it would change nothing while the app has a write limit
  // The scopes the grant holds and the one it needs: a client that replaces its scope with the challenge's keeps the rest.
  const scope = OAUTH_SCOPES.filter((p) => p === needed || granted.includes(p))
  const label = SCOPE_LABEL[needed] ?? needed
  return {
    needed, scope,
    message: `${tool} needs the ${needed} scope, which you did not grant to ${cred.client ?? 'this app'} when you connected it`,
    // TES-899: the consent screen of the step-up opens on Custom with the connection's choices and this scope ticked.
    hint: `Authorize again: the consent screen opens on Custom with this connection's choices and "${label}" (${needed}) ticked, and the person confirms with Allow access. MCP clients that follow WWW-Authenticate (error="insufficient_scope") open it themselves. Otherwise reconnect: in Claude Code run /mcp, choose this server and authenticate again. The new connection replaces this one.`,
  }
}

/**
 * TES-875: a tool without a project (create_project, the instance and organization tools) that exists on this server,
 * but not for this credential: 403 tool_not_granted with the reason and what works, where unknown_tool would send the
 * caller to check the spelling. Tools of a module that is off stay unknown (globalOn). Only on the error path.
 */
function withheldGlobal(app: App, cred: McpCredential, name: string): ToolOutcome['error'] | null {
  if (cred.server) return null // TES-1012: unknown, like any other name
  let t: GlobalTool | undefined
  for (const p of globalProviders) {
    t = p({ app, credential: cred, catalog: true }).find((x) => x.name === name)
    if (t) break
  }
  if (!t || t.scoped) return null
  normalizeTool(t)
  if (!globalOn(app, t)) return null
  // TES-900: a one-project OAuth grant (a project token with a client) is a person's connection: it reconnects with more reach.
  const grant = cred.kind === 'token' && !!cred.client
  const kind = grant ? 'a connection to one project' : { token: 'a project token', organization: 'an organization token', instance: 'an instance token', personal: 'a personal agent credential', local: 'this caller' }[cred.kind]
  const why = name === 'create_project'
    ? 'creating projects needs an organization token, or a personal agent token or account connection (with admin permission) of an organization administrator or developer'
    : t.toolset === 'instance'
      ? 'instance tools need a personal agent token or account connection of an instance admin (admin permission, no organization scope)'
      : t.toolset === 'organizations'
        ? 'organization tools need an organization token, or a personal agent token or account connection of a member of the organization'
        : 'it acts outside projects, for a person\'s own agent credential (a personal agent token or an account connection)'
  return {
    code: 'tool_not_granted',
    message: `${name} exists, but not for ${kind}: ${why}`,
    details: { tool: name, toolset: t.toolset, credential: cred.kind },
    hint: grant
      ? `Tell the user that this connection reaches one project only. To use ${name}, connect again: in Claude Code run /mcp, choose this server and authenticate again; on the consent screen choose Custom, pick "All my projects"${name === 'create_project' || t.toolset === 'instance' ? ' and tick "Manage the project" (admin is never preselected)' : ''}. get_project_context { tools: true } lists the tools this connection may call`
      : `Tell the user that ${name} needs another credential. A person creates one in the Studio (Account › Connections for a personal agent token, Organization settings › API for an organization token), or connects with \`npx separe agents mcp\`; get_project_context { tools: true } lists the tools this credential may call`,
  } as ToolOutcome['error']
}

/** TES-708: the core tool that runs another tool by name (src/mcp/tools/core.ts declares it for tools/list). */
const CALL_TOOL = 'call_tool'
const CALL_TOOL_ARGS = new Set(['name', 'arguments', 'describe', 'project'])

/**
 * TES-708: call_tool { name, arguments?, describe? }. It runs the named tool through runTool, the path of a direct
 * tools/call, so that tool's permission check, agent policy and approval, confirm and dry run, argument checks against
 * its inputSchema, activity record and analytics apply unchanged, and nothing a direct call could not reach is reached
 * (an unknown or refused tool answers as it would directly). call_tool itself must be one of the connection's tools.
 * describe: true answers the tool's description, inputSchema and annotations instead of running it.
 */
async function runByName(app: App, cred: McpCredential, args: Record<string, any>, opts: RunOpts): Promise<ToolOutcome> {
  const self = resolveTool(app, cred, CALL_TOOL, { project: args.project })
  if ('outcome' in self) return self.outcome
  if ('global' in self) return { unknownTool: true }
  const bad = (message: string, hint: string) => ({ error: { code: 'invalid_arguments', message: `call_tool: ${message}`, details: { tool: CALL_TOOL }, hint } })
  if (!mayUse(self.access, self.tool)) return { error: forbidden(self.tool.perm ?? 'content:read').toJSON().error as ToolOutcome['error'] }
  const unknown = Object.keys(args).filter((k) => !CALL_TOOL_ARGS.has(k))
  if (unknown.length) return bad(`unknown argument${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => `"${k}"`).join(', ')}`, `call_tool takes name, arguments and describe; put the tool's own arguments (confirm and dryRun too) inside "arguments": call_tool { name: "<tool>", arguments: { ${unknown.map((k) => `${k}: …`).join(', ')} } }`)
  const name = args.name
  if (typeof name !== 'string' || !name.trim()) return bad('missing required argument "name"', 'Pass the tool\'s name: call_tool { name: "restore_revision", arguments: { … } }; get_project_context { tools: true } lists the tools')
  if (name === CALL_TOOL) return bad('call_tool runs other tools, not itself', 'Pass the name of the tool to run')
  if (args.arguments !== undefined && args.arguments !== null && (typeof args.arguments !== 'object' || Array.isArray(args.arguments))) return bad('"arguments" must be an object', `Pass the tool's arguments as an object: call_tool { name: "${name}", arguments: { … } }; call_tool { name: "${name}", describe: true } gives its inputSchema`)
  const targetArgs: Record<string, unknown> = { ...(args.arguments ?? {}), ...(args.project !== undefined ? { project: args.project } : {}) }
  const notFound = { error: { code: 'unknown_tool', message: `Unknown tool ${name}`, details: { tool: name }, hint: 'get_project_context { tools: true } names every tool you may call; check the spelling' } }
  if (args.describe === true) {
    const r = resolveTool(app, cred, name, targetArgs)
    if ('outcome' in r) { const o = withheldOr(app, cred, name, r.outcome); return o.unknownTool ? notFound : o }
    const t = 'global' in r ? r.global : r.tool
    if (!('global' in r) && !mayUse(r.access, t)) return { error: forbidden(t.perm ?? 'content:read').toJSON().error as ToolOutcome['error'] }
    const approval = holdsListed(app, cred, 'global' in r ? null : r.project, t)
    const confirm = t.confirm ? 'always' : 'confirmFor' in t && t.confirmFor ? 'for some arguments' : 'never'
    return { result: { name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations, toolset: toolsetOf(t).name,
      dryRun: supportsDryRun(t), confirm, requiresApproval: approval,
      hint: `Run it with call_tool { name: "${t.name}", arguments: { … } }${supportsDryRun(t) ? ', dryRun: true inside arguments first for a change' : ''}${confirm !== 'never' ? ', and confirm: true inside arguments when it needs it' : ''}.` } }
  }
  const r = await runTool(app, cred, name, targetArgs, opts)
  return r.unknownTool ? notFound : r
}

/**
 * TES-551 (M3): may a credential linked to a custom agent use this tool? The agent's toolsets (plus allow, minus deny),
 * never decide_task (NEVER_FOR_AGENTS); TES-711: its call_api is the agent's limited one (credTools). Credentials
 * without an agent may use every tool.
 */
function agentOffers(cred: McpCredential, t: Tool, core: Set<string>): boolean {
  const a = cred.agent
  if (!a) return true
  if (NEVER_FOR_AGENTS.has(t.name) || denies(a.tools.deny, t)) return false
  return inToolsets(new Set(a.tools.toolsets.length ? a.tools.toolsets : ['core']), t, core) || !!a.tools.allow?.includes(t.name)
}
function fromAccess(app: App, a: Access): McpCredential {
  if (a.principal.kind === 'token') return fromToken(app, a.principal.token)
  return { kind: 'local', id: a.author, label: a.author, user: null, client: null, policy: { requireApproval: [] },
    multi: false, projects: () => [app.project(a.projectId)], access: (pid) => (pid === a.projectId ? a : null), defaultProjectId: () => a.projectId, instancePrincipal: () => null,
    organizationPrincipal: () => null, organizationId: a.organizationId ?? null, ref: { kind: 'token', id: a.author } }
}
const emptyAccess = (): Access => ({ principal: { kind: 'anonymous' }, projectId: '', perms: new Set(), datasets: [], types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: 'anonymous' })

/** 0.18 (TES-323): a tool's sensitive arguments (prompts, keys) as their length and a hash, for the audit log. */
function maskSensitive(args: Record<string, any>, keys: string[] | undefined): Record<string, any> {
  if (!keys?.length || !args || typeof args !== 'object') return args
  const mask = (v: unknown) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return { redacted: true, chars: s.length, sha256: createHash('sha256').update(s).digest('hex').slice(0, 16) } }
  const out = { ...args }
  for (const k of keys) {
    // TES-517: "value.apiKey" masks one key of an object argument (update_settings keeps the rest of the value readable).
    const dot = k.indexOf('.')
    if (dot > 0) {
      const [arg, key] = [k.slice(0, dot), k.slice(dot + 1)]
      const o = out[arg]
      if (o && typeof o === 'object' && !Array.isArray(o) && o[key] !== undefined && o[key] !== null) out[arg] = { ...o, [key]: mask(o[key]) }
      continue
    }
    if (out[k] === undefined) continue
    out[k] = mask(out[k])
  }
  return out
}

/** 0.34 (TES-365): ids and switches of an argument list, kept as they are in the activity log. */
const ARG_IDS = new Set(['id', 'ids', 'type', 'dataset', 'document', 'documentId', 'documentIds', 'releaseId', 'release', 'perspective', 'lang', 'locale', 'site', 'dryRun', 'confirm', 'force', 'method', 'path', 'tool', 'instructionId', 'fingerprint', 'format'])
/**
 * 0.34 (TES-365): the arguments of a content, media or forms tool call as the activity log keeps them: ids and switches
 * as given, everything else as its shape (the keys of an object, the length of a list or text), never content values.
 * Other tools' arguments are kept (secrets redacted, sensitive ones masked by the caller).
 */
function activityArgs(group: string | undefined, args: Record<string, any>): Record<string, any> {
  const g = group ?? ''
  if (!(g.startsWith('content') || g === 'media' || g === 'forms' || g === 'api')) return args
  const shape = (v: unknown): unknown => typeof v === 'string' ? `[${v.length} characters]` : Array.isArray(v) ? `[${v.length} items]` : v && typeof v === 'object' ? (v as { redacted?: boolean }).redacted ? v : { keys: Object.keys(v).slice(0, 50) } : v
  const out: Record<string, any> = {}
  const media = mediaCall(group, args)
  for (const [k, v] of Object.entries(args ?? {})) {
    if (media && k === 'path' && g === 'api') out[k] = routePathOf(v).replace(FOLDER_REF, (all, before: string, ref: string) => (FOLDER_ID.test(ref) ? all : `${before}[folder]`))
    else if (media && k === 'query' && g === 'api') out[k] = v && typeof v === 'object' ? activityArgs('media', v) : shape(v)
    else out[k] = ARG_IDS.has(k) ? v : g === 'api' && k !== 'body' ? v : shape(v)
  }
  return out
}
/**
 * TES-982: a call of the media library names folders by id or by path ("Legal/Merger"), and its errors quote them. The
 * activity log is read by people who may not see private folders, so it keeps ids and never a name.
 */
const mediaCall = (group: string | undefined, args: Record<string, any>): boolean => group === 'media' || (group === 'api' && /^\/p\/[^/]+\/v1\/assets(\/|$)/.test(routePathOf(args?.path)))
const FOLDER_REF = /^(\/p\/[^/]+\/v1\/assets\/[^/]+\/folders\/)([^/]+)/

/**
 * 0.121 (H): what the activity event keeps of a failed or denied call, so a person can tell why: the message and the
 * hint the agent got (secret-looking values redacted, each cut at 300 characters; the recorder redacts again) and the
 * HTTP status. Never the arguments' values or a response body.
 */
function activityFailure(err: { message?: string; hint?: string }, e: unknown, media = false): Record<string, unknown> {
  const quoted = (t: string) => (media ? t.replace(/"[^"]*"/g, '"…"') : t) // TES-982: a folder's name
  const cut = (t: unknown) => (typeof t === 'string' && t.trim() ? redactText(quoted(t.trim())).slice(0, 300) : undefined)
  const out: Record<string, unknown> = {}
  const message = cut(err.message), hint = cut(err.hint)
  if (message) out.message = message
  if (hint) out.hint = hint
  if (e instanceof SepareError) out.status = e.status
  return out
}

/** 0.34 (TES-365): the activity category of a tool's policy group (content.write → content, media → media, …). */
function categoryOfGroup(group: string | undefined): 'content' | 'media' | 'schema' | 'access' | 'settings' | 'plugins' | 'automations' | 'data' | 'security' | 'agents' {
  const g = group ?? ''
  if (g.startsWith('content') || g === 'forms' || g === 'reviews') return 'content'
  if (g === 'media') return 'media'
  if (g === 'schema' || g === 'admin.schema') return 'schema'
  if (g.startsWith('automations')) return 'automations'
  if (g.startsWith('plugins')) return 'plugins'
  if (g.endsWith('firewall')) return 'security'
  if (g === 'admin.members' || g === 'admin.tokens' || g === 'organizations') return 'access'
  if (g.startsWith('ops.') || g === 'admin.audit') return 'data'
  if (g.startsWith('admin') || g === 'settings' || g === 'structure' || g === 'instance' || g === 'analytics' || g.startsWith('email')) return 'settings'
  return 'agents'
}

/** WS-O3 (O3-09): tools that work on read-only (archived, suspended) projects: the HTTP guard, lifecycle, and taking work or access away. */
const WRITABLE_WHILE_LOCKED = new Set(['call_api', 'set_project_archived', 'cancel_automation_run', 'decide_task', 'test_automation', 'revoke_preview_links'])
/**
 * TES-517: calls that stay usable on a read-only project: the tools above, turning an automation off, and a scoped
 * tool acting outside the project (scope "instance" or "organization": the route of that scope decides).
 */
const writableWhileLocked = (t: Tool | GlobalTool, args: Record<string, any>) => WRITABLE_WHILE_LOCKED.has(t.name) || (t.name === 'set_automation_enabled' && args.enabled === false) ||
  ((args.scope === 'instance' || args.scope === 'organization') && !!(t.inputSchema as { properties?: Record<string, unknown> }).properties?.scope)

/** Does the tool take a dryRun argument (its inputSchema lists one)? Only then may dryRun: true stand in for confirm and approval. */
export const supportsDryRun = (t: Tool | GlobalTool) => !!(t.inputSchema as { properties?: Record<string, unknown> }).properties?.dryRun
/** Does this call need confirm: true (always for the tool, or for these arguments)? */
const needsConfirmation = (t: Tool | GlobalTool, args: Record<string, any>) => !!t.confirm || ('confirmFor' in t && !!t.confirmFor?.(args))

/**
 * Where a call acts outside its project, when it does: an instance or organization route (heldOutside, TES-712), or
 * (TES-890) a scoped tool on another organization than its project's, which that organization's people decide.
 */
function outsideOf(app: App, project: Project | null, tool: Tool | GlobalTool, args: Record<string, any>): ApprovalHome | null {
  const own = tool.heldOutside?.(args) ?? null
  if (own || !project || args.scope !== 'organization') return own
  const oid = typeof args.organizationId === 'string' ? args.organizationId : ''
  return oid && oid !== project.organizationId && app.identity.orgs.get(oid) ? { scope: 'organization', organizationId: oid } : null
}

async function execute(app: App, cred: McpCredential, project: Project | null, access: Access | null, tool: Tool | GlobalTool, args: Record<string, any>, opts: { approvalId?: string; approvedBy?: string; heldAt?: string }): Promise<ToolOutcome> {
  const svc = agents(app)
  const t0 = performance.now()
  let outcome = 'ok'
  let errorCode: string | undefined
  let failure: Record<string, unknown> = {} // 0.121 (H): the error's message, hint and HTTP status for the activity event
  let approvalId = opts.approvalId
  let heldIn: string | null = null // TES-694: the organization a call without a project waits in (its activity event belongs there)
  // 0.34 (TES-365): a write tool call is one activity event; its content writes are collected in the call scope.
  const readOnly = tool.annotations.readOnlyHint === true
  const scope: CallScope = { tool: tool.name, client: cred.client ?? currentRequest().meta?.().client ?? null, credential: { kind: cred.kind, id: cred.id, label: cred.label }, writes: [], events: 0, closed: false,
    args: readOnly ? undefined : activityArgs(tool.group, maskSensitive(args, tool.sensitiveArgs)),
    // TES-856: a call a person approved (and the calls it makes: call_tool, in-process routes) passes the approval tier.
    ...(opts.approvalId || callScope()?.approved ? { approved: true } : {}) }
  try {
    const result = await runInCallScope(scope, () => (async () => {
      // 1. permission (project tools) or instance rights (global tools check their own principal)
      if (access && !mayUse(access, tool)) throw forbidden(tool.perm ?? 'content:read')
      // WS-O3 (O3-09): archived projects and the projects of suspended organizations are read-only for MCP too. Tools
      // that write outside the content pipeline (redirects, dictionary, structure, glossary, plugin tools)
      // never reached the store backstop; call_api goes through the HTTP guard, and the lifecycle tools stay usable.
      if (project && tool.annotations.readOnlyHint !== true && !writableWhileLocked(tool, args)) assertWritable(app.admin, project.id)
      // 0.18 (WS-O1): project tool calls count toward the organization's API requests (and its monthly quota).
      if (project) countOrganizationRequest(app, project.organizationId, !!cred.user?.isInstanceAdmin)
      // 2. agent policy (0.17: only which tools wait for a person; call_api and update_settings by the group they act in)
      // TES-551 (M3, security review 3): a read that reaches outside Separe (egress, open-world) is judged as a write, so
      // a "writes" entry or its group in requireApproval holds it, as the agent runtime does (src/ai/autonomy.ts).
      const pf = policyTool(tool, args)
      const judged = pf.readOnly && (tool.egress || tool.annotations.openWorldHint === true) ? { ...pf, readOnly: false } : pf
      // TES-348: required arguments (and their basic types) before confirmation, approval or the tool itself
      checkRequiredArgs(tool, args)
      // A dry run skips the confirmation and the approval below, so it must be one: a tool without a dryRun argument
      // would ignore the flag and run for real (unconfirmed, unapproved). Refused before anything else happens.
      if (args.dryRun === true && !supportsDryRun(tool)) {
        throw new SepareError(400, 'dry_run_unsupported', `${tool.name} has no dry run`, { hint: `Call ${tool.name} without dryRun${needsConfirmation(tool, args) ? ' and with confirm: true' : ''}; tools that can check a change without saving list a dryRun argument in their inputSchema` })
      }
      // 0.121: confirm: true is the server's own argument (step 3 below reads it); a tool that needs no confirmation
      // accepts and ignores it, so an agent's habit of confirming never fails a call (update_dataset refused it before).
      if (args.confirm === true && !(tool.inputSchema as { properties?: Record<string, unknown> }).properties?.confirm && !needsConfirmation(tool, args)) delete args.confirm
      // TES-526: a closed inputSchema takes no other top-level argument (refused, not ignored)
      checkUnknownArgs(tool, args)
      // TES-711: a call the tool refuses outright (an agent's call_api outside its toolsets) is never queued for approval.
      if ('check' in tool) tool.check?.(args)
      // TES-856: the agent boundaries (src/auth/agent-boundaries.ts). A Studio-only call is refused before anything else
      // decides it; an approval-tier call waits for a person whatever the policy says (its dry run does not).
      const boundary = toolBoundary(tool.name, args, app, project?.id)
      if (boundary.tier === 'studio') throw studioOnly(app, boundary.area!, toolIds(tool.name, args, project?.id ?? null, cred.organizationId), { read: pf.readOnly })
      // TES-890: one evaluator for every reason a call waits: the boundary, the agent's own policy, and the rules of the
      // server, the organization and the project. The calls an approved call makes were part of what the person approved.
      const outside = outsideOf(app, project, tool, args)
      const why: HoldReason[] = holdingRules(app, project && !outside ? projectPlace(project.id) : outsideRulePlace(app, cred, args, outside), 'agent', { ...judged, args }, { boundary: boundary.tier === 'approval', policy: cred.policy })
        .filter((x) => x.by === 'policy' || !scope.approved)
      if (args.dryRun !== true && why.some((x) => x.by === 'boundary')) assertMayHold(app, cred, project, access, tool, args)
      // 3. confirmation: a tool that declares confirm (destructive, or hard to take back like set_schema_owner; TES-747:
      // the message no longer calls every such tool destructive, its annotations say what it does)
      if (needsConfirmation(tool, args) && args.dryRun !== true && args.confirm !== true) {
        throw new SepareError(400, 'confirmation_required', `${tool.name} runs only with confirm: true`, { hint: 'Run it with dryRun: true first when the tool supports it, show the result to the user, then call again with confirm: true' })
      }
      // 4. approval: queue the call for a human instead of running it (dry runs never need approval)
      if (why.length && !opts.approvalId && args.dryRun !== true) {
        const summary = `${tool.title ?? tool.name}: ${JSON.stringify(redact(maskSensitive(args, tool.sensitiveArgs))).slice(0, 300)}`
        const credential = { kind: cred.ref.kind, id: cred.id, label: cred.client ? `${cred.client} · ${cred.label}` : cred.label }
        // A project call waits in the project's Tasks; so does any call of a project token (it always has its project).
        // TES-712: a call that acts at the instance or in an organization (call_api) waits there instead.
        const pid = outside ? null : project?.id ?? (cred.kind === 'token' ? cred.defaultProjectId() : null)
        if (pid) {
          const a = svc.credentials.createApproval({ projectId: pid, credential, userId: cred.user?.id ?? null, tool: tool.name, args: project ? args : { ...args }, summary })
          outcome = 'approval_required'
          approvalId = a.id
          notifyAgentCallWaiting(app, a, tool.title ?? tool.name) // TES-719: the people who may decide it in the project's Tasks
          return {
            status: 'approval_required', approval: { id: a.id, scope: 'project', tool: tool.name, project: pid, summary: a.summary, expiresAt: a.expiresAt },
            message: `Not run yet: ${tool.name} needs a person's approval. It waits in the Studio's Inbox (All tasks).`,
            hint: cred.server ? 'Say what you asked for and that a person decides it. Do not retry the same call; get_document shows later whether it happened.' : 'Tell the user what you asked for; check the decision later with list_tasks. Do not retry the same call.',
          }
        }
        // TES-694: a call outside projects waits at its organization, or at the instance (src/agent/approvals.ts).
        const home = outside ?? approvalHome(app, cred, args)
        const nobody = approvalUnavailable(app, home, tool, args)
        if (nobody) throw nobody
        const organizationId = home.scope === 'organization' ? home.organizationId : null
        // TES-712: a project tool's call keeps its project in the arguments, so the approved call runs there again.
        const a = svc.credentials.createApproval({ projectId: null, scope: home.scope, organizationId, credential, userId: cred.user?.id ?? null, tool: tool.name, args: { ...args, ...(project ? { project: project.id } : {}) }, summary })
        outcome = 'approval_required'
        approvalId = a.id
        heldIn = organizationId
        notifyAgentCallWaiting(app, a, tool.title ?? tool.name)
        outsideChanged(app)
        return {
          status: 'approval_required',
          approval: { id: a.id, scope: home.scope, ...(organizationId ? { organization: organizationId } : {}), tool: tool.name, summary: a.summary, expiresAt: a.expiresAt, url: outsideInboxUrl(app, a.id) },
          message: `Not run yet: ${tool.name} needs a person's approval. It waits in the Studio's Inbox (${INBOX_LABEL}) of the people who may decide it.`,
          hint: `Tell the user what you asked for and where to decide it (the url); check the decision later with list_tasks { scope: "${home.scope}", id: "call:${a.id}" } (an approved call has its result there). Do not retry the same call.`,
        }
      }
      if (!project || !access) return (tool as GlobalTool).run(args)
      let dsx = app.dataset(project, typeof args.dataset === 'string' ? args.dataset : undefined)
      if (access.datasets && !access.datasets.includes(dsx.name)) {
        // Tools without a dataset argument (project settings, tokens, …) run in the first dataset the credential may use.
        const takesDataset = !!(tool.inputSchema as { properties?: Record<string, unknown> }).properties?.dataset
        const first = access.datasets.map((n) => app.admin.dataset(project.id, n)).find(Boolean)
        if (takesDataset || !first) throw forbidden(`dataset:${dsx.name}`)
        dsx = first
      }
      const run = () => (tool as Tool).run(args, { project, ds: dsx, access })
      // TES-560: the writes of a held call a person approved carry that approval (the content was in its arguments).
      return opts.approvalId && opts.approvedBy && opts.heldAt && access.agent ? runApprovedBy({ userId: opts.approvedBy, tag: access.agent, heldAt: opts.heldAt, task: `call:${opts.approvalId}` }, run) : run()
    })())
    // TES-551: a tool shared with the agent runtime may return data with a summary; MCP clients get the data.
    if (result instanceof ToolOutput) return { result: result.data }
    return { result }
  } catch (e) {
    // TES-460: a write that found the SQLite file locked while heavy maintenance pauses saving: maintenance_in_progress
    // with retryAfter, as the HTTP routes answer (an MCP tool writes through the services, not through a route).
    const pause = isSqliteBusy(e) ? writePause(app) : null
    const err = (pause?.database === 'main' ? maintenanceInProgress(pause).toJSON().error : clientError(providerErrorFor(e, access), `MCP tool ${tool.name}`)) as ToolOutcome['error'] // WS-Y (Y-08): no SQL or paths in tool results
    errorCode = err!.code
    failure = activityFailure(err!, e, mediaCall(tool.group, args))
    outcome = e instanceof SepareError && (e.status === 403 || e.status === 401) ? 'denied' : 'error'
    return { error: err }
  } finally {
    // 0.34 (TES-365): write tool calls are activity events (reads are not: they are in analytics). A call that wrote
    // content is one content event with its documents; one that changed something else is that module's event; a
    // call that changed nothing recorded (dry runs, approvals, tools without their own event) and every failed or
    // denied write attempt is an mcp.tool event with the outcome and error code.
    scope.closed = true
    if (!readOnly) {
      const actor = access ?? cred.instancePrincipal() ?? { kind: 'agent' as const, id: cred.id, label: cred.label }
      const details = { tool: tool.name, title: tool.title ?? tool.annotations.title, group: tool.group, outcome, ...(errorCode ? { error: errorCode, ...failure } : {}), credential: { kind: cred.kind, id: cred.id, label: cred.label, ...(cred.client ? { client: cred.client } : {}) },
        ...(cred.user ? { user: cred.user.email } : {}), ...(args.dryRun === true ? { dryRun: true } : {}), ...(approvalId ? { approval: approvalId } : {}), args: activityArgs(tool.group, maskSensitive(args, tool.sensitiveArgs)) }
      try {
        if (scope.writes.length) recordCallWrites(app, scope, actor, { details: { group: tool.group, ...(errorCode ? { error: errorCode } : {}) } })
        if (outcome !== 'ok' || (!scope.writes.length && !scope.events)) {
          app.activity.record({
            action: 'mcp.tool', category: categoryOfGroup(tool.group), via: 'mcp', client: scope.client, outcome: outcome === 'denied' ? 'denied' : outcome === 'error' ? 'failed' : 'success',
            projectId: project?.id ?? null, ...(heldIn ? { organizationId: heldIn } : {}), dataset: typeof args.dataset === 'string' ? args.dataset : null, actor, target: { type: 'tool', id: tool.name }, details,
          })
        }
      } catch (e) { console.error('[separe activity] MCP call', tool.name, (e as Error).message) }
    } else if (project) {
      // TES-485: a project that records agents' reads (settings.activity.agentReads) gets one mcp.read event per read
      // tool call: the tool, the arguments' shape (activityArgs), the outcome; never what the tool returned.
      try {
        if (effectiveActivity(project.settings?.activity, loggingLimits(app.admin.db)).agentReads) {
          const actor = access ?? cred.instancePrincipal() ?? { kind: 'agent' as const, id: cred.id, label: cred.label }
          app.activity.record({
            action: 'mcp.read', category: 'agents', via: 'mcp', client: scope.client, outcome: outcome === 'denied' ? 'denied' : outcome === 'error' ? 'failed' : 'success',
            projectId: project.id, dataset: typeof args.dataset === 'string' ? args.dataset : null, actor, target: { type: 'tool', id: tool.name },
            details: { tool: tool.name, title: tool.title ?? tool.annotations.title, group: tool.group, outcome, ...(errorCode ? { error: errorCode, ...failure } : {}), credential: { kind: cred.kind, id: cred.id, label: cred.label, ...(cred.client ? { client: cred.client } : {}) },
              args: activityArgs(tool.group, maskSensitive(args, tool.sensitiveArgs)) },
          })
        }
      } catch (e) { console.error('[separe activity] MCP read', tool.name, (e as Error).message) }
    }
    if (cred.server) mcpServers(app).countCall(cred.server.id, outcome === 'error' || outcome === 'denied') // TES-1012
    // WS-N: analytics (calls per tool and credential, errors, denials, approvals).
    for (const o of toolCallObservers) {
      try { o({ projectId: project?.id ?? null, tool: tool.name, group: tool.group, outcome, error: errorCode, ms: performance.now() - t0, dryRun: args.dryRun === true, credential: { kind: cred.kind, id: cred.id, label: cred.label, client: cred.client } }) } catch { /* observers never break a call */ }
    }
  }
}

/**
 * TES-856: an agent's HTTP call of an approval-tier route (src/auth/agent-boundaries.ts) waits for a person like the
 * same call over MCP: it is held as call_api of the caller's credential (in the project's Tasks, or the organization's
 * or the server's Approvals), and runs as that credential once approved. Null: the credential has no MCP form.
 */
export async function holdApiCall(app: App, principal: Principal, call: { method: string; path: string; query?: Record<string, string>; body?: unknown }): Promise<ToolOutcome | null> {
  const cred = mcpCredential(app, principal)
  if (!cred) return null
  const pid = /^\/(?:v1\/projects|p)\/([^/]+)/.exec(call.path)?.[1]
  return runTool(app, cred, 'call_api', {
    method: call.method, path: call.path, ...(call.query && Object.keys(call.query).length ? { query: call.query } : {}), ...(call.body !== undefined ? { body: call.body } : {}),
    ...(pid ? { project: decodeURIComponent(pid) } : {}),
    confirm: true, // the request itself is the caller's explicit call: a DELETE waits for the person, not for a confirm
  })
}

/**
 * WS-O: run a request a person approved. The call runs as the agent credential (re-checked now: a revoked or narrowed
 * credential fails), skipping only the approval step; the approver must hold the tool's permission themselves.
 */
export async function runApprovedCall(app: App, approval: ApprovalRequest, approver: Access | null): Promise<ToolOutcome> {
  const cred = credentialFromRef(app, approval.credential, approval.projectId, approval.organizationId)
  if (!cred) return { error: { code: 'credential_gone', message: 'The agent credential no longer exists or its user lost access' } }
  // TES-694: a call held outside projects runs as the global tool it was (the people who decide it check their level).
  // TES-712: a project tool's call held there (call_api on an instance or organization route) runs in its project again.
  if (!approval.projectId) return runTool(app, cred, approval.tool, { ...approval.args }, { approvalId: approval.id, heldAt: approval.createdAt, global: !heldProjectTool(app, cred, approval) })
  const approvedBy = approver && isPerson(approver) && approver.principal.kind === 'user' ? approver.principal.user.id : undefined
  return runTool(app, cred, approval.tool, { ...approval.args, project: approval.projectId }, { approvalId: approval.id, approvedBy, heldAt: approval.createdAt })
}

/**
 * TES-712: a call held outside projects that a project tool made (call_api on an instance or organization route): it
 * names its project in the arguments (a global tool's call never does: the project argument is not its own).
 */
function heldProjectTool(app: App, cred: McpCredential, approval: ApprovalRequest): boolean {
  return !approval.projectId && typeof approval.args?.project === 'string' && !!approval.args.project
}

/** The permission a tool needs in a project (for approvers), or null when the tool is unknown there. */
/** TES-699: the tool a held call names, as its credential sees it now (null: the credential or the tool is gone). */
export function approvalTool(app: App, approval: ApprovalRequest): { tool: Tool | GlobalTool; global: boolean } | null {
  const cred = credentialFromRef(app, approval.credential, approval.projectId, approval.organizationId)
  if (!cred) return null
  const g = globalTools(app, cred).find((t) => t.name === approval.tool)
  if (!approval.projectId && heldProjectTool(app, cred, approval)) { // TES-712: call_api held at the instance or the organization
    const pid = String(approval.args.project)
    const access = cred.access(pid)
    const t = access ? credTools(app, app.project(pid), access, cred).find((x) => x.name === approval.tool) : undefined
    return t ? { tool: t, global: false } : null
  }
  if (!approval.projectId) return g ? { tool: g, global: true } : null // TES-694
  if (g && (!g.scoped || !cred.access(approval.projectId))) return { tool: g, global: true }
  const access = cred.access(approval.projectId)
  if (!access) return null
  const t = credTools(app, app.project(approval.projectId), access, cred).find((x) => x.name === approval.tool)
  return t ? { tool: t, global: false } : null
}
/** TES-890: the policy groups of a held call, for the approval rules (none when the tool is gone). */
export function approvalGroups(app: App, approval: ApprovalRequest): string[] {
  const found = approvalTool(app, approval)
  return found ? groupsOf(found.tool, approval.args ?? {}) : []
}
export function toolPermission(app: App, approval: ApprovalRequest): { perm: string; group: string } | null {
  const found = approvalTool(app, approval)
  if (!found) return null
  if (found.global) return { perm: 'admin', group: found.tool.group }
  const t = found.tool as Tool
  // 0.17: call_api and update_settings act in the group of the route or section they call; the approver needs that
  // group's permission (approving a call never grants more than the person may do).
  if (t.policyFor) {
    try {
      const p = t.policyFor(approval.args ?? {})
      if (p) return { perm: p.readOnly ? 'content:read' : PERM_OF_GROUP(p.group), group: p.group }
    } catch { /* fall through */ }
  }
  return { perm: t.perm ?? 'content:read', group: t.group }
}
/**
 * TES-856: an approval-tier call waits only when its caller could run it once a person approves: a credential without
 * the permission the call needs (the route group's, or the instance or organization admin it acts as) is refused now,
 * as the route would refuse it, and never fills a person's queue with a call that cannot run.
 */
function assertMayHold(app: App, cred: McpCredential, project: Project | null, access: Access | null, tool: Tool | GlobalTool, args: Record<string, any>) {
  let perm = tool.perm ?? 'content:read'
  const pf = 'policyFor' in tool && tool.policyFor ? tool.policyFor(args) : null
  if (pf) perm = pf.readOnly ? 'content:read' : PERM_OF_GROUP(pf.group)
  // A scoped tool (update_settings, update_plugin_settings) acts at the level its scope names.
  const named = typeof args.organizationId === 'string' ? args.organizationId : typeof args.organization === 'string' ? args.organization : project?.organizationId ?? cred.organizationId
  const outside = tool.heldOutside?.(args) ?? (args.scope === 'instance' ? { scope: 'instance' as const } : args.scope === 'organization' && named ? { scope: 'organization' as const, organizationId: named } : null)
  if (outside?.scope === 'instance') {
    const p = cred.instancePrincipal()
    if (!p || !instancePermissions(p).has('instance:admin')) throw forbidden('instance:admin')
  } else if (outside?.scope === 'organization') {
    const p = cred.organizationPrincipal()
    const admin = !!p && (p.kind === 'organization' ? p.token.organizationId === outside.organizationId && p.token.role === 'administrator'
      : 'user' in p && !!p.user && userReaches(p.user, outside.organizationId) && (p.user.isInstanceAdmin || app.identity.orgs.role(outside.organizationId, p.user.id) === 'administrator'))
    if (!admin) throw forbidden('organization administrator')
  } else if (access && !can(access, perm as never)) throw forbidden(perm)
  else if (access && makesServer(tool.name, args)) { // TES-1012: a server is a person's; whoever may not make one hears that first
    if (!can(access, 'mcp:manage')) throw forbidden('mcp:manage')
    if (!personOf(access)) throw personRequired()
  }
}

/** The permission a person needs to do what a policy group's writes do. */
function PERM_OF_GROUP(group: string): string {
  const exact: Record<string, string> = { 'content.read': 'content:read', 'content.write': 'content:write', 'content.publish': 'content:publish', media: 'assets:write', 'media.public': 'content:publish', 'media.files': 'files:manage', schema: 'schema:write',
    forms: 'content:publish', 'email.read': 'email:read', 'email.manage': 'email:manage', analytics: 'admin', 'admin.firewall': 'firewall:write', 'automations.read': 'automations:read',
    'automations.write': 'automations:write', 'automations.manage': 'automations:write', 'automations.run': 'automations:run' }
  return exact[group] ?? 'admin'
}

/** Catalog for the Studio (every tool of the project and the instance-level ones). */
export function catalogFor(app: App, project: Project, access: Access) {
  const cred = fromAccess(app, access)
  const list: (Tool | GlobalTool)[] = [...tools(app, project, access, cred)]
  for (const p of globalProviders) for (const t of p({ app, credential: cred, catalog: true })) { normalizeTool(t); if (globalOn(app, t)) list.push(t) }
  return list.map((t) => ({ name: t.name, title: t.title, group: t.group, toolset: t.toolset, perm: t.perm ?? 'content:read', readOnly: t.annotations.readOnlyHint === true, destructive: t.annotations.destructiveHint === true, confirm: !!t.confirm }))
}

/**
 * TES-446: the default project of a connection (/mcp?project=<id> or the X-MCP-Project header) on a credential: null
 * when it is one of the credential's projects (or absent), else the error to answer with (checked on every request).
 */
export function defaultProjectError(cred: McpCredential, projectId: string): SepareError | null {
  const projects = cred.projects()
  // TES-551 (M3): a project it reaches may still be closed to it now (a linked agent that is off or paused).
  if (projects.some((p) => p.id === projectId)) return cred.denial?.(projectId) ?? null
  return cred.denial?.(projectId) ?? new SepareError(403, 'project_not_allowed', `The default project ${projectId} of this connection is not one this credential can act in`, {
    details: { project: projectId, projects: projects.slice(0, 50).map((p) => ({ id: p.id, name: p.name })) },
    hint: projects.length
      ? 'Fix ?project= in the MCP URL (or the X-MCP-Project header): use one of the listed ids, or reconnect and include that project on the consent screen'
      : 'This credential reaches no project: reconnect and choose projects on the consent screen, or ask for access',
  })
}


/**
 * What the server says about itself to a credential: its identity, the instructions (initialize of the handshake
 * revisions, server/discover of 2026-07-28) and whether the project capabilities (resources, prompts, tasks) apply.
 */
function describeServer(app: App, cred: McpCredential, toolsets: Set<string>): { serverInfo: { name: string; title: string; version: string }; instructions: string; full: boolean } {
  if (cred.server) { // TES-1012: what the server is for, in the words of whoever made it
    const s = cred.server
    return { serverInfo: { name: SERVER_NAME, title: s.title, version: VERSION }, full: false,
      instructions: `${[s.title, s.description, `${s.summary}. Call get_project_context first.`, s.instructions].filter(Boolean).join('\n')}`.slice(0, INSTRUCTIONS_MAX) }
  }
  const projects = cred.projects()
  const defaultPid = cred.defaultProjectId()
  const project = defaultPid ? app.project(defaultPid) : null
  const access = defaultPid ? cred.access(defaultPid) : null
  const reader = !!access && can(access, 'content:read')
  const serverInfo = { name: SERVER_NAME, title: projects.length > 1 && !cred.pinned ? `Separe CMS · ${projects.length} projects` : `Separe CMS · ${project?.name ?? 'no project'}`, version: VERSION }
  if (!project || !access) {
    const off = (cred.organizations?.() ?? []).filter((o) => o.status !== 'active')
    return { serverInfo, full: false,
      instructions: 'This credential has no project yet. Call list_projects; organization administrators and developers can call create_project. From then on the project tools work by name: call get_project_context { project } first, and tools/list again to see them (this server does not push tools/list_changed).' +
        (off.length ? ` Organizations that ${off.map((o) => `${o.name} (${o.status === 'revoked' ? 'revoked this connection' : 'turned off personal agent access'})`).join(', ')} are out of reach.` : '') }
  }
  if (!reader) return { serverInfo, full: false, instructions: readsAnything(access) ? NO_CONTENT : WRITE_ONLY.message + ' ' + WRITE_ONLY.hint }
  const policyNote = describePolicy(cred.policy)
  const orgs = cred.organizations?.() ?? []
  const orgNote = orgs.length > 1 ? `Organizations: ${orgs.filter((o) => o.status === 'active').map((o) => `${o.name} (${o.id})`).join(', ')}. Projects belong to one organization each; list_projects shows it.\n` : ''
  const off = orgs.filter((o) => o.status !== 'active')
  const offNote = off.length ? `Not available: ${off.map((o) => `${o.name} (${o.status === 'revoked' ? 'revoked this connection' : 'turned off personal agent access'})`).join(', ')}.\n` : ''
  const intro = projects.length > 1 && cred.pinned
    ? `You are connected to Separe CMS as "${cred.label}"${cred.user ? ` (acting as ${cred.user.email})` : ''}. This connection's project is "${project.name}" (${project.id}): project tools act there unless you pass "project". ` +
      `You can also reach ${projects.length - 1} other project(s) (list_projects); never change another project unless the user asks for it. Call get_project_context first.\n` + orgNote + offNote
    : projects.length > 1
    ? `You are connected to Separe CMS as "${cred.label}"${cred.user ? ` (acting as ${cred.user.email})` : ''} with access to ${projects.length} projects: ${projects.slice(0, 20).map((p) => `${p.name} (${p.id})`).join(', ')}${projects.length > 20 ? ', …' : ''}.\n` + orgNote + offNote +
      'Every project tool takes a "project" argument. Call list_projects and get_project_context first. The types below are those of the first project; call get_schema for the others. ' +
      'In a code repository, connect with the repository\'s project as the default: …/mcp?project=<id>.\n'
    : `You are connected to the Separe CMS project "${project.name}" (${project.id}). Content is drafted first and published separately. Call get_project_context first.\n` + offNote
  const host = projectApi(app, project.id).projectHost // TES-417
  const hostNote = host ? `Project API for websites: ${host.url} (project host; also ${app.config.publicUrl}/p/${project.id}/v1). JS client: createClient({ apiHost: "${host.sdk.apiHost}", useProjectHostname: true, projectId: "${project.id}", dataset }).\n` : ''
  const lead = intro + hostNote + (policyNote !== 'No extra restrictions' ? `Agent policy: ${policyNote}.\n` : '') +
    // TES-708: clients that call only listed tools (Claude Code) reach the others through call_tool.
    `Tools loaded: ${[...toolsets].join(', ')}${toolsets.has('core') ? coreNote(app, project.id) : ''}.${unknownNote(app, toolsets)} More tools: call_tool { name, arguments } runs any tool you may use (get_project_context { tools: true } lists them, call_tool { name, describe: true } gives one's inputSchema), or add toolsets to the MCP URL (?toolsets=core,<toolset>) to list them; toolsets: ${validToolsets(app).filter((n) => n !== 'core').join(', ')}. call_api reaches the HTTP routes (describe_api finds them).\n`
  const own = serverInstructionsOf(app, project, access)
  // SIZE-1: the short digest (src/schema/digest.ts instructionsDigest, at most 1,800 characters); the whole is cut at 4,000.
  return { serverInfo, full: true, instructions: (lead + own + projectDigest(app, project, access)).slice(0, INSTRUCTIONS_MAX) }
}

/** The request headers of the Streamable HTTP transport (absent when an embedder calls handleMcp directly). */
export interface McpHttp { header(name: string): string | undefined }
/** One answer of the MCP endpoint: a JSON body, an SSE body (2026-07-28 subscriptions/listen) or 202 without one. */
export interface McpResponse { status: number; json?: unknown; sse?: unknown[]; /** TES-728: an open subscription; the transport streams it (listenResponse). */ listen?: ListenPlan; /** TES-873: response headers (the step-up WWW-Authenticate of a 403). */ headers?: Record<string, string> }
type One = { body: unknown; status?: number; sse?: unknown[]; listen?: ListenPlan; headers?: Record<string, string> } | undefined

// TES-728: the three lists of a credential, built once for the list methods and for the signatures a
// subscriptions/listen stream compares (src/mcp/subscriptions.ts).
const readableIn = (cred: McpCredential, pid: string) => { const a = cred.projects().some((p) => p.id === pid) ? cred.access(pid) : null; return a && can(a, 'content:read') ? a : null }
function toolList(app: App, cred: McpCredential, toolsets: Set<string>) {
  return listTools(app, cred, toolsets).map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }))
}
function resourceList(app: App, cred: McpCredential) {
  const projects = cred.projects()
  const multi = projects.length > 1
  const scopes: ResourceScope[] = projects.filter((p) => !multi || !p.archivedAt)
    .flatMap((p) => { const a = readableIn(cred, p.id); return a ? [{ project: p, access: a, qualified: multi }] : [] })
  return listResources(app, scopes, { docsPerProject: multi ? 10 : 50 })
}
function promptList(app: App, cred: McpCredential) {
  const projects = cred.projects()
  const live = projects.filter((p) => !p.archivedAt && readableIn(cred, p.id))
  return listPrompts(projects.length > 1 ? live : [], actionPrompts(app, live.map((p) => ({ project: p, access: readableIn(cred, p.id)! }))))
}

/**
 * `cred` may also be a per-project Access (embedders and older tests): it is wrapped as a one-project credential.
 * TES-726: every request is served by its own protocol revision (src/mcp/protocol.ts); `http` gives the headers the
 * 2026-07-28 transport checks against the body.
 */
export async function handleMcp(app: App, credOrAccess: McpCredential | Access, body: any, opts: { toolsets?: string | null; http?: McpHttp } = {}): Promise<McpResponse> {
  const cred: McpCredential = 'principal' in credOrAccess ? fromAccess(app, credOrAccess) : credOrAccess
  const toolsets = parseToolsets(opts.toolsets)
  if (Array.isArray(body)) {
    // 2026-07-28: one JSON-RPC message per POST. Batches are served for the handshake revisions only.
    if (body.some(declaresVersion)) return { status: 400, json: { jsonrpc: '2.0', id: null, error: { code: -32600, message: `A ${MODERN} request is one JSON-RPC message per POST, not a batch`, data: { code: 'batch_not_allowed', hint: 'Send each request in its own POST' } } } }
    const out: unknown[] = []
    for (const req of body) {
      const res = await handleOne(app, cred, req, toolsets, opts.http)
      if (res !== undefined) out.push(res.body)
    }
    return out.length ? { status: 200, json: out } : { status: 202 }
  }
  const res = await handleOne(app, cred, body, toolsets, opts.http)
  if (res === undefined) return { status: 202 }
  if (res.listen) return { status: 200, listen: res.listen }
  return res.sse ? { status: 200, sse: res.sse } : { status: res.status ?? 200, json: res.body, ...(res.headers ? { headers: res.headers } : {}) }
}

const SERVER_METHODS: ReadonlySet<string> = new Set(['initialize', 'server/discover', 'tools/list', 'tools/call'])
const rpcError = (id: unknown, code: number, message: string, data?: unknown) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } })

async function handleOne(app: App, cred: McpCredential, req: any, toolsets: Set<string>, http?: McpHttp): Promise<One> {
  const id = req?.id ?? null
  if (!req || typeof req !== 'object' || Array.isArray(req) || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return { body: rpcError(id, -32600, 'Invalid request'), ...(declaresVersion(req) ? { status: 400 } : {}) }
  }
  // TES-726: the revision of this request (its _meta), or the error that refuses it.
  const e = requestEra(req, http?.header('mcp-protocol-version'))
  if ('error' in e) return { body: rpcError(id, e.error.code, e.error.message, e.error.data), status: e.error.status }
  const era: Era = e.era
  if (req.method.startsWith('notifications/')) return undefined
  if (era.modern) {
    const h = http ? checkHeaders(req, http.header) : null
    if (h) return { body: rpcError(id, h.code, h.message, h.data), status: h.status }
    if (typeof req.id !== 'string' && typeof req.id !== 'number') return { body: rpcError(null, -32600, 'Invalid request: a request has a string or integer id'), status: 400 }
    if (LEGACY_ONLY.has(req.method)) {
      return { body: rpcError(id, -32601, `Method not found: ${req.method}`, { code: 'method_not_in_revision', hint: `Protocol ${MODERN} has no ${req.method}${req.method === 'initialize' ? ': call server/discover, or any method with the version and capabilities in params._meta' : req.method === 'tasks/result' ? ': tasks/get returns the result of a completed task' : ''}; server/discover lists the revisions this server speaks (${SUPPORTED.join(', ')})` }), status: 404 }
    }
  }
  const reply = (result: Record<string, unknown>, o: { cache?: CacheHint; resultType?: string } = {}): One => ({ body: { jsonrpc: '2.0', id, result: era.modern ? modernResult(result, o) : result } })
  const fail = (code: number, message: string, data?: unknown): One => ({ body: { jsonrpc: '2.0', id, error: { code, message, data } }, ...(era.modern && code === -32601 ? { status: 404 } : {}) })
  const refuse = (err: { code: number; message: string; data?: unknown; status: number }): One => ({ body: rpcError(id, err.code, err.message, err.data), status: err.status })
  if (!era.modern && req.method === 'ping') return reply({})
  const projects = cred.projects()
  const defaultPid = cred.defaultProjectId()
  const project = defaultPid ? app.project(defaultPid) : null
  const access = defaultPid ? cred.access(defaultPid) : null
  // WS-I: write-only (content:create) tokens read nothing over MCP: no schema digest, resources or prompts.
  const reader = !!access && can(access, 'content:read')
  // WS-G (TES-207): resources and prompts cover every project of the credential that it may read.
  const readableAccess = (pid: string) => { const a = projects.some((p) => p.id === pid) ? cred.access(pid) : null; return a && can(a, 'content:read') ? a : null }
  const multi = projects.length > 1
  if (!reader && !(multi && projects.some((p) => readableAccess(p.id))) && /^(resources|prompts)\//.test(req.method)) return fail(refusalCode(era.modern, 'forbidden'), 'Forbidden: this token cannot read content (write-only)')
  /** The project a resource URI or prompt names (null = not one of the credential's readable projects). */
  const scopeFor = (pid: string | null | undefined): { project: Project; access: Access } | null => {
    if (!pid) return project && reader ? { project, access: access! } : null
    const a = readableAccess(pid)
    return a ? { project: projects.find((p) => p.id === pid)!, access: a } : null
  }
  // TES-1012: a custom MCP server has tools and nothing else: resources, prompts, tasks and subscriptions are the project's.
  if (cred.server && !SERVER_METHODS.has(req.method)) return fail(-32601, `Method not found: ${req.method}`)
  switch (req.method) {
    case 'initialize': {
      // The handshake revisions (a 2026-07-28 request never gets here): the newest one the client and the server share.
      const asked = req.params?.protocolVersion
      const protocolVersion = (LEGACY as readonly string[]).includes(asked) ? asked : LEGACY[0]
      const d = describeServer(app, cred, toolsets)
      if (!d.full) return reply({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: d.serverInfo, instructions: d.instructions })
      return reply({
        protocolVersion,
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false },
          // TES-551 (M2 leftover): MCP tasks (experimental in 2025-11-25) for start_ai_run (src/mcp/tasks.ts).
          ...(protocolVersion === TASKS_PROTOCOL ? { tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } } } : {}) },
        serverInfo: d.serverInfo,
        instructions: d.instructions,
      })
    }
    case 'server/discover': {
      // TES-726: what initialize says, without a session: the revisions, the capabilities of 2026-07-28 (the Tasks
      // extension for start_ai_run) and the instructions. Answered in the 2026-07-28 shape whatever the request's era.
      const d = describeServer(app, cred, toolsets)
      const capabilities = d.full
        ? { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true }, prompts: { listChanged: true }, extensions: { [TASKS_EXTENSION]: {} } }
        : { tools: { listChanged: true } }
      const result = modernResult({ supportedVersions: [...SUPPORTED], capabilities, instructions: d.instructions }, { cache: CACHE.discover })
      return { body: { jsonrpc: '2.0', id, result: { ...result, _meta: { [META.serverInfo]: d.serverInfo } } } }
    }
    case 'tools/list':
      // 2026-07-28 has no execution.taskSupport: the server decides per call (the Tasks extension).
      return reply({ tools: toolList(app, cred, toolsets).map((t) => ({ ...t, ...(!era.modern && TASK_TOOLS.has(t.name) ? { execution: { taskSupport: 'optional' } } : {}) })) }, { cache: CACHE.toolsList })
    case 'tools/call': {
      const name = req.params?.name
      // TES-551 (M2 leftover): a task-augmented call of 2025-11-25 (src/mcp/tasks.ts): only tools that declare task support.
      // TES-726: in 2026-07-28 the client does not ask for a task; a client that declares the Tasks extension gets one
      // for start_ai_run.
      const asTask = era.modern ? declaresTasks(era) && TASK_TOOLS.has(String(name ?? '')) : req.params?.task !== undefined && req.params?.task !== null
      if (!era.modern && asTask && !TASK_TOOLS.has(String(name ?? ''))) return fail(-32602, `${String(name)} does not run as a task`, { code: 'task_unsupported', hint: `Call it without "task"; tools with execution.taskSupport in tools/list (${[...TASK_TOOLS].join(', ')}) run as tasks` })
      const r = await runTool(app, cred, String(name ?? ''), req.params?.arguments ?? {}, { toolsets })
      // TES-873: an OAuth connection without a scope its person holds: 403 with the step-up challenge, not a tool error.
      const up = r.unknownTool || r.error ? scopeStepUp(app, cred, String(name ?? ''), req.params?.arguments, r) : null
      if (up) {
        agents(app).oauth.noteStepUp(cred.ref, up.needed) // TES-899: the consent of a reconnect preselects it
        return { body: rpcError(id, refusalCode(era.modern, 'forbidden'), up.message, { code: 'insufficient_scope', details: { tool: String(name ?? ''), required: [up.needed], scope: up.scope }, hint: up.hint }),
          status: 403, headers: { 'WWW-Authenticate': agents(app).oauth.insufficientScopeChallenge(up.scope, up.message) } }
      }
      if (asTask && !r.unknownTool && !r.error) {
        const runId = (r.result as { run?: { id?: unknown } } | undefined)?.run?.id
        const run = typeof runId === 'string' ? new RunStore(app.admin.db).get(runId) : null
        if (run) return era.modern ? reply(modernTask(run), { resultType: 'task' }) : reply({ task: taskOf(run) })
      }
      // CON-6 (0.121): a write-only token (content:create, a website's form intake) has no read tools: say so, not
      // "unknown tool" (a dictionary:register token still runs its one tool).
      if ((r.unknownTool || r.error?.code === 'forbidden' || r.error?.code === 'tool_not_granted') && !reader && projects.length && !projects.some((p) => { const a = cred.access(p.id); return !!a && readsAnything(a) })) { const body = { error: { code: 'write_only_token', ...WRITE_ONLY } }; return reply({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body, isError: true }) }
      // TES-453; 0.121: a credential that reaches no project has only the tools that make or find one.
      if (r.unknownTool) return fail(-32602, `Unknown tool ${name}`, { code: 'unknown_tool', hint: cred.server ? 'tools/list shows the tools of this server' : projects.length || cred.defaultProjectId()
        ? 'tools/list shows the loaded tools and get_project_context { tools: true } every tool you may call (call_tool { name, arguments } runs one that is not listed); check the spelling'
        : 'This credential reaches no project yet, so it has no project tools: tools/list shows what it can call (list_projects, create_project, whoami). After create_project, project tools work by name and get_project_context is the place to start' })
      // TES-747: an error carries the same object as structuredContent, like a success (the spec allows it with isError;
      // no tool declares an outputSchema it would have to match).
      if (r.error) return reply({ content: [{ type: 'text', text: JSON.stringify({ error: r.error }) }], structuredContent: { error: r.error }, isError: true })
      const { result, image } = pictureOf(r.result)
      const text = typeof result === 'string' ? result : JSON.stringify(result)
      return reply({ content: [{ type: 'text', text }, ...(image ? [image] : [])], ...(typeof result === 'object' && result !== null && !Array.isArray(result) ? { structuredContent: result } : {}), isError: false })
    }
    // WS-D (TES-053) resources and prompts; WS-G (TES-207): of every project a multi-project credential can read,
    // as separe://<project>/… (archived projects are not listed but stay readable), paginated with a cursor.
    case 'resources/list': {
      const all = resourceList(app, cred)
      const cursor = req.params?.cursor
      const offset = cursor === undefined ? 0 : Number(Buffer.from(String(cursor), 'base64url').toString())
      if (!Number.isInteger(offset) || offset < 0 || offset > all.length) return fail(-32602, 'Invalid cursor')
      const page = all.slice(offset, offset + mcpLimits.resourcePage)
      return reply({ resources: page, ...(offset + mcpLimits.resourcePage < all.length ? { nextCursor: Buffer.from(String(offset + mcpLimits.resourcePage)).toString('base64url') } : {}) }, { cache: CACHE.resourcesList })
    }
    case 'resources/templates/list':
      return reply({ resourceTemplates }, { cache: CACHE.resourceTemplates })
    case 'resources/read': {
      const uri = String(req.params?.uri ?? '')
      const split = splitResourceUri(uri)
      // Projects outside the credential look exactly like projects that do not exist.
      const sc = scopeFor(split?.project)
      // TES-726: resource not found is -32602 (Invalid params) in 2026-07-28, -32002 in the handshake revisions.
      const notFound = era.modern ? -32602 : -32002
      if (!split || !sc) return fail(notFound, `Unknown resource ${uri}`, { uri, hint: 'list_projects shows the projects this credential can read; use separe://<project>/schema, …/llms.txt or …/doc/<id>' })
      try { return reply({ contents: readResource(app, sc.project, sc.access, uri) }, { cache: CACHE.resourcesRead }) } catch (e) {
        if (e instanceof SepareError && e.status === 404) return fail(notFound, e.message, { uri: req.params?.uri })
        { const err = clientError(e, 'MCP resources/read'); return fail(-32603, err.message, err) } // WS-Y (Y-08)
      }
    }
    case 'prompts/list':
      // TES-551 (M2): the saved AI actions the credential sees are prompts too (action_<id>).
      return reply({ prompts: promptList(app, cred) }, { cache: CACHE.promptsList })
    case 'prompts/get': {
      try {
        const { project: pid, ...args } = (req.params?.arguments ?? {}) as Record<string, string>
        const sc = scopeFor(typeof pid === 'string' && pid ? pid : null)
        if (!sc) return fail(-32602, `Unknown project ${pid}`, { hint: 'Pass "project" with an id from list_projects' })
        const p = getPrompt(app, sc.project, sc.access, String(req.params?.name ?? ''), args)
        return p ? reply(p as Record<string, unknown>) : fail(-32602, `Unknown prompt ${req.params?.name}`)
      } catch (e) { return fail(e instanceof SepareError ? -32602 : -32603, clientError(e, 'MCP prompts/get').message) } // WS-Y (Y-08)
    }
    case 'tasks/get': case 'tasks/update': case 'tasks/cancel': case 'tasks/result': case 'tasks/list': {
      if (era.modern) {
        // TES-726: the Tasks extension of 2026-07-28 (tasks/result and tasks/list were refused above).
        if (!declaresTasks(era)) return refuse(tasksRequired(req.method))
        const t = await handleModernTasks(app, cred, req.method, req.params)
        return 'error' in t ? fail(t.error.code, t.error.message, t.error.data) : reply(t.result as Record<string, unknown>)
      }
      if (req.method === 'tasks/update') return fail(-32601, `Method not found: ${req.method}`)
      const t = await handleTasks(app, cred, req.method, req.params)
      return 'error' in t ? fail(t.error.code, t.error.message, t.error.data) : reply(t.result as Record<string, unknown>)
    }
    case 'subscriptions/listen': {
      // TES-728: change notifications of 2026-07-28 (src/mcp/subscriptions.ts): the acknowledgement names what the
      // server honours, and the stream stays open while there is something to report. A filter the server honours
      // nothing of is acknowledged and completed at once. The handshake revisions have no stream here (stateless).
      if (!era.modern) return fail(-32601, `Method not found: ${req.method}`)
      const n = req.params?.notifications
      if (n && typeof n === 'object' && !Array.isArray(n) && n.taskIds !== undefined && !declaresTasks(era)) return refuse(tasksRequired('A subscription to task status (notifications.taskIds)'))
      const plan = planListen(app, cred, id, n, { tools: (c) => toolList(app, c, toolsets), prompts: (c) => promptList(app, c), resources: (c) => resourceList(app, c) })
      if ('error' in plan) return { body: rpcError(id, -32602, plan.error), status: 400 }
      return plan.open ? { body: null, listen: plan } : { body: null, sse: [acknowledgement(plan), completion(plan)] }
    }
    default:
      return fail(-32601, `Method not found: ${req.method}`)
  }
}

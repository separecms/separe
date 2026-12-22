// TES-644: the assembly of a project's MCP tools (every provider, normalized, the module switches applied) and the
// toolsets that list them. No imports from server.ts or from tools/*.ts: the tool files import this module (the core
// file's get_project_context lists the tools), and server.ts loads the tool files.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { inDatasetScope } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import type { McpCredential } from './credential.ts'
import { instructionsDigest, schemaDigest, digestContext } from '../schema/digest.ts'
import { moduleEnabled, type ModuleName } from '../modules.ts'
import { editorOptions } from '../editor/expand.ts' // TES-453: the core set follows the content model
import { isPageType } from '../ai/knowledge.ts'
import { projectAiSettings } from '../ai/access.ts'
import { SepareError } from '../lib/errors.ts'
import { closestName } from '../schema/fields/check.ts' // TES-713: the closest toolset of a mistaken name
import { providers, toolHelpers, onSurface, type Tool, type GlobalTool, type ApiLimit } from './registry.ts'

/**
 * 0.17: the default tool list (toolset "core"); TES-713: every tool is also in its one toolset (TOOLSETS). TES-551
 * (M3): the core list (tools/list of one project with every core tool) stays under CORE_LIST_BUDGET characters and
 * each core tool under CORE_TOOL_MAX (test/agent-surface.test.ts): many clients offer the model only
 * the listed tools, and every call carries them. A new core tool fits the budget, or a rarely used one moves to its
 * toolset first (releases, media and reviews did in 0.93: ?toolsets=core,releases lists them; any tool is callable by
 * name, and TES-708: call_tool runs one for clients that call only listed tools). The list:
 * docs/reference/mcp-tools.md#toolsets.
 */
export const CORE_TOOLS = ['get_project_context', 'describe_api', 'list_projects', 'whoami', 'search_docs', 'read_docs', 'get_schema', 'upsert_type', 'query', 'search_documents', 'get_document', 'get_history', 'validate_documents',
  'create_document', 'edit_document', 'publish', 'unpublish', 'discard_draft', 'delete_document', 'run_document_actions',
  'list_assets', 'upload_asset', 'get_settings', 'update_settings', 'list_tasks', 'call_api', 'call_tool']
/** TES-551 (M3): characters of the core tools/list (JSON) and of one core tool in it. */
export const CORE_LIST_BUDGET = 45_400 // 0.121 (SIZE-2): measured on a rich content model (page tree and Notion-style types, test/agent-surface.test.ts): 41,358; 36,842 without the page tree tools, 7,500 kept free. 0.122 (TES-708): call_tool joins the core set (+817), the budget with it
export const CORE_TOOL_MAX = 3_500
/**
 * TES-551 (M3): tools that left the MCP core list in 0.93 but stay in the core set of the Studio assistant and of
 * custom agents (their own tool lists, with their own limits: MAX_ASSISTANT_TOOLS, MAX_AGENT_TOOLS). decide_task is
 * never an agent's tool.
 */
export const AGENT_CORE_EXTRA = ['list_releases', 'create_release', 'add_to_release', 'get_asset', 'update_assets']
export const CORE = new Set(CORE_TOOLS)
/**
 * TES-453: tools that join the core set when the content model has page trees or Notion-style pages, because most
 * clients (Claude Code, claude.ai, Cursor) only offer the model the listed tools. 0.121 (SIZE-2): only the page tree
 * tools, so the core list stays within CORE_LIST_BUDGET on any content model (test/agent-surface.test.ts measures a
 * rich one); a page as text is get_document { format: "text" }; saved views and the knowledge search are in the toolset
 * "pages".
 */
export const PAGE_CORE_TOOLS = ['get_page_tree', 'get_backlinks', 'move_page', 'list_mentionable_people'] // TES-901: mentions in page text
/** The core set of a project: CORE_TOOLS plus the page tree tools when its content model has pages. */
export function coreToolsFor(app: App, projectId: string): Set<string> {
  const types = app.schemas.get(projectId).documentTypes().filter((t) => !t.name.startsWith('separe.'))
  const pages = types.some((t) => editorOptions(t)?.mode === 'document' || isPageType(t)) || projectAiSettings(app, projectId).knowledge.sources.length > 0
  return new Set([...CORE_TOOLS, ...(pages ? PAGE_CORE_TOOLS : [])])
}

/** 0.17: the optional module a tool belongs to (its tools are not offered while the module is off). TES-644: the tool declares it. */
export const moduleOf = (t: { module?: ModuleName }): ModuleName | null => t.module ?? null

/**
 * TES-713: the toolsets, one axis. Every tool declares exactly one (Tool.toolset): one of these, or for a plugin's
 * tools the plugin's name. `?toolsets=`, a custom agent's `tools.toolsets` and the assistant's load_tools select tools
 * by it alone, plus "core" (the default list, CORE_TOOLS and the page tree tools: a core tool is listed in its own
 * toolset as well) and "all". Policy groups (src/mcp/policy.ts) and modules are not toolset names: groups decide
 * approvals, allow and deny and the limited call_api's writes; modules switch tools on and off. The list:
 * docs/reference/mcp-tools.md#toolsets.
 */
export const TOOLSETS: readonly { name: string; title: string; description: string }[] = [
  { name: 'content', title: 'Content', description: 'Documents beyond the core tools: raw mutations, revisions and their diffs, corrections, redirects and routes, embeds and addresses, previews, search everywhere, live changes, profiles and the calendar.' },
  { name: 'pages', title: 'Pages and views', description: 'Notion-style pages and the knowledge base: the page tree, backlinks, moving pages, page structure sync, saved views and CSV export, templates, synced blocks and taxonomy terms.' },
  { name: 'data', title: 'Data and imports', description: 'Import, export and upkeep of documents: Notion and archive imports, dataset export, upserts by a unique field, bulk actions, the trash, data integrity checks and clean-up.' },
  { name: 'releases', title: 'Releases and schedules', description: 'Content releases (create, add documents, validate) and scheduled publishing.' },
  { name: 'media', title: 'Media', description: 'The media library: upload, edit, replace and delete assets, folders, similar images, image warming, stats, and the other files outside the library.' },
  { name: 'schema', title: 'Schema and structure', description: 'Content types and fields (create, change, delete, rename), the desk structure, the schema owner and type locks.' },
  { name: 'i18n', title: 'Translation and localization', description: 'Translation jobs, work and reviews, the dictionary of interface strings, copying locale values, translation sync and status.' },
  { name: 'collaboration', title: 'Collaboration', description: 'Comments, discussions, notes, mentionable people, the task queue with its reviews and approvals, and the person\'s Inbox (its notifications).' },
  { name: 'forms', title: 'Forms', description: 'Forms (create, change) and their submissions.' },
  { name: 'automations', title: 'Automations', description: 'Automations: step types, definitions, drafts and test runs, enabling, runs, retries and hook keys.' },
  { name: 'email', title: 'Email', description: 'The email log, suppressions, the domain check, test emails and resending, and the digests administrators define (notifications module).' },
  { name: 'analytics', title: 'Analytics and dashboards', description: 'Traffic, queries, requests, usage and alerts, and the dashboards with their widget data.' },
  { name: 'ai', title: 'AI', description: 'The AI governance, instructions, AI actions, custom agents with their runs and evals, feedback, preferences, usage and the AI call log.' },
  { name: 'admin', title: 'Project administration', description: 'Members and roles, tokens, datasets, project settings and archiving, the activity log, the firewall, snapshots and promotion, the search index, plugin settings and jobs.' },
  { name: 'instance', title: 'Server administration', description: 'Instance admins: users and their sessions, server backups, the site address and base domain, the instance firewall, database maintenance, the plugin catalog and AI models.' },
  { name: 'organizations', title: 'Organizations', description: 'Organizations and agent connections in them, creating and transferring projects, personal agent access.' },
]
export const TOOLSET_NAMES: readonly string[] = TOOLSETS.map((t) => t.name)
/** The names that are not a toolset of tools: the default list and everything. */
export const SPECIAL_TOOLSETS = ['core', 'all'] as const

/** Toolsets a client asked for: "core" (default), "all", toolset names. Unknown names are kept (get_project_context reports them). */
export function parseToolsets(v: string | null | undefined): Set<string> {
  const list = (v ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  return new Set(list.length ? list : ['core'])
}
/** TES-713: a tool is listed when "all" is loaded, "core" and it is a core tool, or its toolset. */
export const inToolsets = (toolsets: ReadonlySet<string>, t: { name: string; toolset: string }, core: Set<string> = CORE) =>
  toolsets.has('all') || (toolsets.has('core') && core.has(t.name)) || toolsets.has(t.toolset)

/**
 * Listed for a credential without projects, whatever its toolsets: how an agent gets its first project, and (TES-694)
 * how it follows a call that waits for a person's approval outside projects.
 */
export const STARTER_TOOLS = new Set(['create_project', 'list_organizations', 'list_tasks'])
/**
 * TES-875: the tools of an account (a personal agent credential or an organization token): where it can act and how it
 * makes a project. They stay in the default list with a project too (one project, or a default one), because the
 * credential can still find and create others; a project token has none of them to offer (list_projects shows its one
 * project and is left out).
 */
export const ACCOUNT_TOOLS = new Set(['list_projects', 'list_organizations', 'create_project'])
export const actsAsAccount = (cred: McpCredential): boolean => cred.kind === 'personal' || cred.kind === 'organization'
/** Is a tool without a project in the connection's list (tools/list and get_project_context agree)? */
export function globalListed(cred: McpCredential, g: { name: string; toolset: string }, toolsets: ReadonlySet<string>, projectCount: number): boolean {
  if (!projectCount && STARTER_TOOLS.has(g.name)) return true
  if (actsAsAccount(cred) && ACCOUNT_TOOLS.has(g.name) && toolsets.has('core')) return true
  if (!inToolsets(toolsets, g)) return false
  return !(g.name === 'list_projects' && projectCount === 1 && !toolsets.has('all'))
}

/** The plugins with MCP tools on this server: their names are toolsets too. */
export const pluginToolsets = (app: App): string[] => [...app.plugins.plugins.values()].filter((p) => !!p.def.mcpTools).map((p) => p.name).sort()
/** Every name a toolset list may hold on this server: core, all, the toolsets and the plugins with tools. */
export const validToolsets = (app: App): string[] => [...SPECIAL_TOOLSETS, ...TOOLSET_NAMES, ...pluginToolsets(app)]
/** The title of a toolset ("Plugin seo" for a plugin's). */
export const toolsetTitle = (name: string): string =>
  name === 'core' ? 'Core tools' : name === 'all' ? 'Every tool' : TOOLSETS.find((t) => t.name === name)?.title ?? `Plugin ${name}`
/** The toolsets with their titles for pickers and listings: the fixed ones, then the plugins with tools. */
export const toolsetCatalog = (app: App): { name: string; title: string; description: string; plugin?: true }[] =>
  [...TOOLSETS, ...pluginToolsets(app).map((name) => ({ name, title: `Plugin ${name}`, description: `The tools of the ${name} plugin.`, plugin: true as const }))]

/**
 * TES-713: the toolset a mistaken name most likely means: a near miss ("contnet"), the part before a dot ("content.read"
 * → content), else the first toolset whose title or description names it ("translation" → i18n, "notes" →
 * collaboration). Undefined when nothing fits.
 */
export function closestToolset(word: string, valid: readonly string[]): string | undefined {
  const w = word.toLowerCase().trim()
  const head = w.split('.')[0]
  const near = closestName(w, valid) ?? closestName(head, valid)
  if (near) return near
  if (head.length < 3) return undefined
  const re = new RegExp(`\\b${head.replace(/[^a-z0-9]/g, '')}`, 'i')
  return TOOLSETS.find((t) => re.test(t.title) || re.test(t.description))?.name
}
/** Names in `names` that are not toolsets on this server, each with the closest valid one. */
export function unknownToolsets(app: App, names: Iterable<string>): { name: string; closest?: string }[] {
  const valid = validToolsets(app)
  return [...names].filter((n) => !valid.includes(n)).map((name) => { const c = closestToolset(name, valid); return c ? { name, closest: c } : { name } })
}
/**
 * TES-713: refuse a stored toolset list (a custom agent's) with a name that is not a toolset: 422 unknown_toolset, the
 * valid names and the closest one in the hint.
 */
export function assertKnownToolsets(app: App, names: readonly string[], field = 'tools.toolsets'): void {
  const unknown = unknownToolsets(app, names)
  if (!unknown.length) return
  const valid = validToolsets(app)
  const first = unknown[0]
  const message = `${field}: ${unknown.map((u) => `"${u.name}"`).join(', ')} ${unknown.length > 1 ? 'are not toolsets' : 'is not a toolset'}`
  const hint = `${first.closest ? `Did you mean "${first.closest}"? ` : ''}Toolsets: ${valid.join(', ')}. A single tool goes in tools.allow; get_project_context { tools: true } lists each toolset's tools.`
  throw new SepareError(422, 'unknown_toolset', message, { details: { field, unknown: unknown.map((u) => u.name), valid }, hint })
}

/** The one toolset of a tool, with its title (get_project_context, call_tool describe). */
export function toolsetOf(t: { toolset: string }): { name: string; title: string } {
  return { name: t.toolset, title: toolsetTitle(t.toolset) }
}
/** get_project_context's toolsets.available: the tools to add, each under its one toolset, in TOOLSETS order. */
export function availableToolsets(tools: { name: string; toolset: string }[]): { name: string; title: string; tools: string[] }[] {
  const out = new Map<string, { name: string; title: string; tools: string[] }>()
  for (const t of tools) {
    const ts = toolsetOf(t)
    if (!out.has(ts.name)) out.set(ts.name, { ...ts, tools: [] })
    out.get(ts.name)!.tools.push(t.name)
  }
  const rank = (n: string) => { const i = TOOLSET_NAMES.indexOf(n); return i < 0 ? TOOLSET_NAMES.length : i }
  return [...out.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
}

/**
 * TES-713: the toolset that offers write tools of a policy group, for the hint of a refused call_api write: the toolset
 * to load or add. The toolset named like the group (content.write → content, automations.manage → automations) when it
 * writes there, else the one with the most write tools in it. Undefined when no tool writes in the group.
 */
export function toolsetForGroup(tools: readonly { toolset: string; group: string; also?: string[]; annotations: { readOnlyHint?: boolean } }[], group: string): string | undefined {
  const n = new Map<string, number>()
  for (const t of tools) if (t.annotations.readOnlyHint !== true && (t.group === group || t.also?.includes(group))) n.set(t.toolset, (n.get(t.toolset) ?? 0) + 1)
  const named = group.split('.')[0]
  if (n.has(named)) return named
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/**
 * The content model for agents, with document counts as this principal sees them. Without a budget, the short form of
 * the server instructions (0.121, SIZE-1: clients keep 4,096 characters of them); with one, the digest of get_schema.
 */
export function projectDigest(app: App, project: Project, access: Access, budget?: number): string {
  let counts: Record<string, number> = {}
  try {
    // TES-217: counts as the principal sees them (dataset and type scope, private types); TES-192: memoized per view.
    const ds0 = app.dataset(project)
    if (inDatasetScope(access, ds0.name)) counts = app.content.typeCountsFor({ project, ds: ds0, access }, 'drafts')
  } catch { /* no default dataset, or not readable */ }
  const ctx = { ...digestContext(project.settings, { dataset: project.settings.defaultDataset, counts }), comments: moduleEnabled(app, 'workspace.comments', project.id) } // TES-521
  return budget === undefined ? instructionsDigest(app.schemas.get(project.id), ctx) : schemaDigest(app.schemas.get(project.id), ctx, budget)
}

/** Every MCP tool of a project, normalized; tools of modules that are off and tools of other surfaces left out. */
export function projectTools(app: App, project: Project, access: Access, credential?: McpCredential, toolsets: Set<string> = new Set(['core']), apiLimit?: ApiLimit): Tool[] {
  // The digest counts the dataset's documents as this principal sees them, and only plugin tools read it: worked out
  // on first use (a tool call after a write paid for the counts of every type, 30% of a create at 50,000 documents).
  let digest: string | undefined
  const tc = { app, project, access, get digest() { return digest ??= projectDigest(app, project, access) }, credential, toolsets, ...(apiLimit ? { apiLimit } : {}) }
  const list: Tool[] = []
  for (const p of providers) list.push(...p(tc))
  for (const t of list) normalizeTool(t)
  // Optional modules that are off offer no tools (src/modules.ts). TES-551: tools of other surfaces (the assistant's) are not MCP tools.
  return list.filter((t) => { const m = moduleOf(t); return onSurface(t, 'mcp') && (!m || moduleEnabled(app, m, project.id)) })
}

/** 0.121: the module (off in this project) of a project tool that is not offered because of it, so a call says so. */
export function offModuleOf(app: App, project: Project, access: Access, name: string): ModuleName | null {
  for (const p of providers) {
    const t = p({ app, project, access, digest: '' }).find((x) => x.name === name)
    if (!t) continue
    const m = moduleOf(t)
    return m && onSurface(t, 'mcp') && !moduleEnabled(app, m, project.id) ? m : null
  }
  return null
}

/**
 * Fill in the title and keep the hints in one order, so every tool is described to clients the same way. TES-644: the
 * group, module and hints come from the tool's own definition.
 */
export function normalizeTool(t: Tool | GlobalTool) {
  const a = t.annotations
  t.title ??= a.title ?? t.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
  // 0.17: MCP has a top-level title; no copy inside the annotations
  t.annotations = { readOnlyHint: a.readOnlyHint, destructiveHint: a.destructiveHint, idempotentHint: a.idempotentHint, openWorldHint: a.openWorldHint }
  // A tool that needs confirm: true (always, or for some arguments) must declare it, or clients that enforce the schema can't send it.
  if (t.confirm || ('confirmFor' in t && t.confirmFor)) {
    const schema = t.inputSchema as { properties?: Record<string, unknown> }
    schema.properties ??= {}
    schema.properties.confirm ??= toolHelpers.confirm
  }
}

/**
 * The facts the agent policy judges. call_api is judged per call by the policy group of its route (src/mcp/api.ts):
 * without arguments (listing) it counts as a read in group "api".
 */
export const policyTool = (t: Tool | GlobalTool, args?: Record<string, unknown>) => {
  if (args && 'policyFor' in t && t.policyFor) {
    try { const p = t.policyFor(args); if (p) return { name: t.name, ...p } } catch { /* invalid calls fail in the tool itself */ }
  }
  return { name: t.name, group: t.group, readOnly: t.annotations.readOnlyHint === true || t.name === 'call_api', also: 'also' in t ? t.also : undefined }
}
/**
 * For listing: call_api is offered when the policy allows at least reading through it (each call is judged by its
 * route), and TES-708 call_tool likewise (each call is judged as the tool it runs).
 */
export const listingFacts = (t: Tool | GlobalTool) => (t.name === 'call_api' || t.name === 'call_tool' ? { name: t.name, group: 'content.read', readOnly: true } : policyTool(t))

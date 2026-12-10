// 2026-11-24 (assistant tools): the Studio assistant reaches every project MCP tool the person may use
// (src/mcp/server.ts personTools), without offering ~300 tool definitions on every model call. Each request offers:
//
//   - the assistant's own tools (surface "assistant": get_schema, query, get_documents, the knowledge tools, the
//     proposal tools, load_tools, read_instruction);
//   - the MCP core toolset (CORE_TOOLS), without the tools the assistant has its own version of (same name, or
//     SUPERSEDED: get_document → get_documents, create_document / edit_document → the proposals, upsert_type →
//     propose_schema_change; those stay loadable with their toolset). The page and view tools coreToolsFor adds for
//     MCP clients (which only offer listed tools) stay loadable too: the assistant has its own page tools, and the view
//     tools' definitions alone are ~16,000 characters;
//   - the toolsets the conversation loaded with load_tools, newest last, within MAX_ASSISTANT_TOOLS.
//
// TES-713: the toolsets are MCP's own (src/mcp/toolsets.ts TOOLSETS, or a plugin's name): the catalog lists each tool
// that is not in the core set under its one toolset. A single tool can be loaded by its name too. Read-only people (no
// content:write in the dataset) are offered read tools only.
import type { Tool } from '../../mcp/registry.ts'
import type { Ctx } from '../../content/service.ts'
import type { App } from '../../server/context.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { toolsetTitle } from '../../mcp/toolsets.ts'
import { AGENT_CORE_EXTRA, CORE_TOOLS, assistantGroups, inToolsets, personTools } from '../../mcp/server.ts'

/**
 * Most tools one model call of the assistant is offered (its own, the core set and the loaded toolsets): the custom
 * agents' MAX_AGENT_TOOLS. A literal, not an import: this module can load while src/mcp/server.ts is still loading.
 */
export const MAX_ASSISTANT_TOOLS = 80
/** Core MCP tools the assistant has a better tool for; they stay loadable with their toolset. */
export const SUPERSEDED = new Set(['get_document', 'create_document', 'edit_document', 'upsert_type'])
/**
 * Tools whose dry run (dryRun: true) only checks a change through the content or schema write pipeline: nothing is
 * saved, nothing is started (runs, jobs, automations) and nothing leaves Separe. In the assistant such a dry run runs
 * without a card, unless the fixed floor, egress or a destroying call holds it (src/ai/runtime/loop.ts). Every other
 * dry run waits for the click like the call itself: a dry run elsewhere may still send a test email (update_settings
 * with testTo), connect to a server (verify) or start a background run (start_ai_run). Add a tool here only when its
 * dry run is known to have no side effect.
 */
export const DRY_RUN_SAFE: ReadonlySet<string> = new Set(['create_document', 'edit_document', 'mutate', 'publish', 'unpublish', 'discard_draft', 'delete_document',
  'run_document_actions', 'add_to_release', 'upsert_type', 'delete_type'])
/** Names load_tools refuses: "all" would offer everything at once, "core" is always there. */
const NOT_LOADABLE = new Set(['all', 'core'])

/** One loadable toolset: its name (what load_tools takes), a title and its tools (beyond the core set). */
export interface ToolsetEntry { name: string; title: string; tools: Tool[] }

/** The assistant's tools for one person in one dataset. */
export interface Toolbox {
  /** The assistant's own tools (they win over an MCP tool of the same name). */
  own: Tool[]
  /** The person's MCP tools, without names the assistant has its own tool for. */
  mcp: Tool[]
  /** Names of the MCP tools offered on every call. */
  core: Set<string>
  /** Toolsets of the MCP tools outside the core set, by name. */
  catalog: ToolsetEntry[]
}

/** Is this tool a read for every call (its annotation, or its call-dependent policy without arguments)? */
export function readTool(t: Tool): boolean {
  if (t.annotations?.readOnlyHint === true) return true
  try { return !!t.policyFor?.({})?.readOnly } catch { return false }
}

/** TES-713: the catalog name of a tool outside the core set: its one toolset. */
export const toolsetOf = (t: Tool): string => t.toolset

/**
 * The person's toolbox: `own` are the assistant's surface tools the person may use (src/ai/assistant/service.ts).
 * TES-711, TES-713: `loaded` gives the conversation's loaded toolsets when a call runs: call_api writes only in the
 * policy groups of the write tools the conversation offers (the core set and those toolsets).
 */
export function toolbox(app: App, ctx: Ctx, own: Tool[], loaded: () => readonly string[] = () => []): Toolbox {
  const writer = can(ctx.access, 'content:write', ctx.ds.name)
  const mine = new Set(own.map((t) => t.name))
  let box: Toolbox | undefined
  const groups = () => {
    if (!box) return new Set<string>()
    const offered = offeredTools({ ...box, own: [] }, loaded())
    return assistantGroups(offered)
  }
  const mcp = personTools(app, ctx.project, ctx.access, groups)
    .filter((t) => !mine.has(t.name) && can(ctx.access, (t.perm ?? 'content:read') as never, ctx.ds.name) && (writer || readTool(t)))
    .map(projectOnly)
  const coreNames = new Set([...CORE_TOOLS, ...AGENT_CORE_EXTRA]) // TES-551 (M3): the assistant keeps release and asset tools in its core set
  box = boxOf(own, mcp, new Set([...coreNames].filter((n) => !SUPERSEDED.has(n))))
  return box
}

/**
 * A toolbox from the assistant's own tools, the person's other tools and the names offered on every call: the tools
 * outside the core set are listed by their toolset (the catalog load_tools describes). TES-781: the project toolbox
 * above and the instance-scope one (src/ai/assistant/instance.ts) are built here.
 */
export function boxOf(own: Tool[], mcp: Tool[], coreNames: ReadonlySet<string>): Toolbox {
  const core = new Set(mcp.filter((t) => coreNames.has(t.name)).map((t) => t.name))
  const by = new Map<string, Tool[]>()
  for (const t of mcp) {
    if (core.has(t.name)) continue
    const k = toolsetOf(t)
    by.set(k, [...(by.get(k) ?? []), t])
  }
  const catalog = [...by.entries()].map(([name, tools]) => ({ name, title: toolsetTitle(name), tools: tools.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { own, mcp, core, catalog }
}

/**
 * TES-781: inside a project the assistant works on the project: a scoped tool (update_settings, get_firewall, …) with
 * scope "instance" is refused before any card, also for an instance admin. The server's settings are the
 * instance-scope assistant's (Server admin), with the instance rules for them.
 */
function projectOnly(t: Tool): Tool {
  const props = (t.inputSchema as { properties?: Record<string, { enum?: unknown[] }> }).properties
  if (!props?.scope?.enum?.includes('instance')) return t
  const own = t.check
  return { ...t, check: (a: Record<string, unknown>) => {
    if (a?.scope === 'instance') {
      throw new SepareError(403, 'assistant_instance_scope', 'Inside a project the assistant does not change the server\'s settings', { details: { tool: t.name, scope: 'instance' },
        hint: 'For server settings, open the assistant in Server admin (outside the project): it explains them first and asks before each change' })
    }
    own?.(a)
  } }
}

/** The MCP tools (outside the core set) one load_tools name stands for: a tool's own name, or an MCP toolset. */
export function toolsOfName(box: Toolbox, name: string): Tool[] {
  if (NOT_LOADABLE.has(name)) return []
  const one = box.mcp.find((t) => t.name === name && !box.core.has(t.name))
  if (one) return [one]
  const set = new Set([name])
  return box.mcp.filter((t) => !box.core.has(t.name) && inToolsets(set, t))
}

/** The tools of one request: the assistant's own, the core set and the loaded entries (oldest first), at most MAX_ASSISTANT_TOOLS. */
export function offeredTools(box: Toolbox, loaded: readonly string[]): Tool[] {
  const out = new Map<string, Tool>()
  for (const t of box.own) out.set(t.name, t)
  for (const t of box.mcp) if (box.core.has(t.name)) out.set(t.name, t)
  for (const name of loaded) {
    const more = toolsOfName(box, name).filter((t) => !out.has(t.name))
    if (out.size + more.length > MAX_ASSISTANT_TOOLS) continue
    for (const t of more) out.set(t.name, t)
  }
  return [...out.values()]
}

export interface LoadResult {
  /** The loaded entries after the call, oldest first (stored with the conversation). */
  loaded: string[]
  /** Names this call loaded, the tools they added, names nobody knows and entries dropped to make room. */
  added: string[]; tools: string[]; unknown: string[]; dropped: string[]; tooLarge: string[]
}

/**
 * Load toolsets or tools into a conversation's state. A name loaded again moves to the end (newest). When the tools
 * would be more than MAX_ASSISTANT_TOOLS, the oldest loaded entries are dropped first (never the ones of this call); an
 * entry that does not fit even then is refused (load its tools one by one instead).
 */
export function loadInto(box: Toolbox, loaded: readonly string[], names: readonly string[]): LoadResult {
  const unknown: string[] = [], tooLarge: string[] = [], added: string[] = []
  // A stored entry that loads nothing now (a toolset name that no longer exists, a module turned off) leaves the state.
  let state = loaded.filter((n) => toolsOfName(box, n).length > 0)
  const before = new Set(offeredTools(box, state).map((t) => t.name))
  const base = box.own.length + box.core.size
  for (const raw of names) {
    const name = String(raw ?? '').trim()
    if (!name) continue
    const tools = toolsOfName(box, name)
    if (!tools.length) { if (!box.core.has(name) && !box.own.some((t) => t.name === name)) unknown.push(name); continue }
    if (base + tools.length > MAX_ASSISTANT_TOOLS) { tooLarge.push(name); continue }
    state = [...state.filter((x) => x !== name), name]
    added.push(name)
  }
  // Make room: drop the oldest entries this call did not ask for until everything fits.
  const dropped: string[] = []
  const size = (s: string[]) => new Set([...box.own.map((t) => t.name), ...box.core, ...s.flatMap((n) => toolsOfName(box, n).map((t) => t.name))]).size
  while (size(state) > MAX_ASSISTANT_TOOLS) {
    const i = state.findIndex((x) => !added.includes(x))
    if (i < 0) { const last = state.pop()!; added.splice(added.indexOf(last), 1); tooLarge.push(last); continue }
    dropped.push(...state.splice(i, 1))
  }
  const tools = offeredTools(box, state).map((t) => t.name).filter((n) => !before.has(n))
  return { loaded: state, added, tools, unknown, dropped, tooLarge }
}

/** The catalog as load_tools describes it: each toolset with its tools' names (loaded ones marked). */
export function catalogText(box: Toolbox, loaded: readonly string[]): string {
  if (!box.catalog.length) return 'Every tool you may use is loaded.'
  const on = new Set(loaded)
  const lines = box.catalog.map((e) => `- ${e.name} (${e.title})${on.has(e.name) ? ' [loaded]' : ''}: ${e.tools.map((t) => t.name).join(', ')}`)
  return `Toolsets you can load (name (title): its tools):\n${lines.join('\n')}`
}

/** The loaded entries of a conversation: the newest load_tools step that recorded them (src/ai/assistant/store.ts StepView.toolsets). */
export function loadedOf(messages: { steps: { tool: string; toolsets?: string[] }[] }[]): string[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const steps = messages[i].steps
    for (let j = steps.length - 1; j >= 0; j--) if (steps[j].tool === 'load_tools' && Array.isArray(steps[j].toolsets)) return [...steps[j].toolsets!]
  }
  return []
}

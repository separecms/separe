// MCP tool registry (no imports from server.ts, to keep module evaluation order safe).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import type { Project } from '../store/types.ts'
import type { McpCredential } from './credential.ts'
import { SepareError } from '../lib/errors.ts'
import type { ModuleName } from '../modules.ts'
import type { ToolRunEnv, ToolSurface } from '../ai/runtime/types.ts'

export type { ToolRunEnv, ToolSurface }
/** TES-551: characters of a tool result the agent runtime passes to a model (structured truncation, src/ai/runtime/truncate.ts). */
export const DEFAULT_MAX_RESULT_CHARS = 12_000

/** MCP tool annotations (hints for clients, e.g. whether to ask before running). */
export interface ToolAnnotations { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
/** TES-644: the four MCP hints every tool declares: an ANN preset, optionally with an override and its title. */
export type ToolHints = Required<Omit<ToolAnnotations, 'title'>> & { title?: string }
/** TES-699: what one held call would do, in a person's words, for the approver (Tasks › Requests). */
export interface ToolExplain {
  /** The call in one line, as an order: 'Turn on the automation “Lead routing”'. Names from data go in quotes (`quoted`, src/agent/call-preview.ts). */
  headline?: string
  /** What it means, in one sentence: 'Readers of the website see it at once.' */
  consequence?: string
  /** What it acts on; `to` are the Studio path segments under the project's dataset (["automations", "lead-routing"]). */
  subject?: { label: string; to?: string[] }
  /** What happens after approval, one short line each. */
  points?: string[]
  /** Arguments the points and the headline say in full: the card does not repeat them. */
  covers?: string[]
  /** Something the points left out or cut: the card says that the details show more. */
  cut?: boolean
}
export interface Tool {
  name: string
  title?: string
  description: string
  inputSchema: object
  perm?: string
  /** TES-644: declared by every tool, from an ANN preset ({ title, ...ANN.read }). */
  annotations: ToolHints
  /** WS-O: the policy group (src/mcp/policy.ts TOOL_GROUPS). TES-644: declared by every tool (test/mcp-tool-metadata.test.ts). */
  group: string
  /**
   * TES-893: write routes ("POST /v1/projects/:pid/…") whose work the tool does without calling them (it uses the
   * services directly) or only with a particular value. test/agent-paths.test.ts sees the routes a tool dispatches by
   * itself; what it cannot see is declared here, and it fails on a route that does not exist.
   */
  covers?: string[]
  /** WS-O: the call must pass confirm: true (or dryRun: true when the tool supports it); enforced by the server. */
  confirm?: boolean
  /** 0.17: the optional module the tool belongs to (src/modules.ts); its tools are hidden while it is off. TES-644: declared, never derived. */
  module?: ModuleName
  /** TES-528: further policy groups every write of the tool counts as (update_assets: also content.publish). */
  also?: string[]
  /**
   * 0.17: the policy group and read-only flag of one call, when they depend on the arguments (call_api, update_settings).
   * TES-711: `destructive`, when the call's own destructiveness differs from the tool's annotation (call_api: a DELETE
   * or a destructive POST is, a glossary entry is not); the agent runtime's floor reads it instead of the annotation.
   */
  policyFor?: (args: any) => { group: string; readOnly: boolean; also?: string[]; destructive?: boolean } | undefined
  /**
   * TES-713: the one toolset that lists the tool (src/mcp/toolsets.ts TOOLSETS; a plugin's tools: the plugin's name).
   * `?toolsets=`, an agent's toolsets and the assistant's load_tools select tools by it alone; the core set adds to it.
   */
  toolset: string
  /** 0.17: whether one call needs confirm: true, when it depends on the arguments (call_api: DELETE and destructive POSTs). */
  confirmFor?: (args: any) => boolean
  /**
   * TES-711: refuses one call before anything decides it (a confirmation, an approval or a hold, the run): throws a
   * SepareError. The limited call_api of the assistant and custom agents refuses a write outside their toolsets here,
   * so such a call never waits for a person only to be refused.
   */
  check?: (args: any) => void
  /**
   * TES-712: where one held call waits when it acts outside the project (call_api on an instance or organization
   * route): at the instance or the organization, decided by the people of that level (src/agent/approvals.ts), as the
   * instance and organization tools are. null or absent: the project's Tasks.
   */
  heldOutside?: (args: any) => { scope: 'instance' } | { scope: 'organization'; organizationId: string } | null
  /** 0.18 (TES-323): arguments kept out of the audit log and approval summaries (prompts, keys): stored as length + hash. */
  sensitiveArgs?: string[]
  /**
   * TES-699: describe one call for the person who approves it (src/agent/call-preview.ts). Optional: every tool already
   * gets its title, what it does and its arguments; a tool adds what only it knows (the automation's steps, the member).
   * It only reads, and must not throw for arguments it does not understand (return undefined).
   */
  explain?: (args: any) => ToolExplain | undefined
  /**
   * TES-551: where the tool is offered: "mcp" (the default) lists it for MCP clients; "assistant" gives it to the Studio
   * assistant; "agent_run" to custom agents (M2). A tool on several surfaces has one definition for all of them.
   */
  surfaces?: ToolSurface[]
  /** TES-551: characters of a result the agent runtime passes to a model (default DEFAULT_MAX_RESULT_CHARS). */
  maxResultChars?: number
  /** TES-551: the tool only stores a proposal a person applies; it writes no content (autonomy "suggest" may run it). */
  proposes?: boolean
  /**
   * TES-551 (design §10.3, M3): its output is untrusted (form submissions, outsiders' comments, notes and discussions of
   * others, fetched URLs, imports, analytics requests, the activity log, email): a run that called it is tainted
   * (src/ai/runtime/taint.ts; docs/guides/custom-agents.md#untrusted-content lists the tools).
   */
  /**
   * TES-935: 'documents': it returns documents and reports each one to the read tracker, so who wrote them decides
   * (src/ai/runtime/taint.ts taintOf). Only for a tool whose whole answer comes from documents.
   */
  untrustedOutput?: boolean | 'documents'
  /**
   * TES-947: it answers with the content model alone (types, fields, where they are listed), which only people with
   * schema:write change: a type's name in it is not a document of that type, so its output is not searched for one
   * (src/ai/runtime/taint.ts taintOf). What it reads still counts. Never for a tool that can return content.
   */
  modelOnly?: true
  /** TES-551 (design §10.3): it can send data out of Separe: in a tainted run it always waits for a person (so does openWorldHint). */
  egress?: boolean
  /** `env`: set when the agent runtime runs the tool (the run, the step, citations, proposals); MCP calls pass none. */
  run: (args: any, ctx: Ctx, env?: ToolRunEnv) => unknown | Promise<unknown>
}
/** TES-551: does the tool belong to a surface? (no `surfaces`: MCP only) */
export const onSurface = (t: Pick<Tool, 'surfaces'>, surface: ToolSurface) => (t.surfaces ?? ['mcp']).includes(surface)
/** Context for tool providers: build tools per request so descriptions can embed live project state. */
export interface ToolContext {
  app: App; project: Project; access: Access; digest: string; credential?: McpCredential
  /** The toolsets of the connection (get_project_context reports what is loaded); absent outside MCP listings. */
  toolsets?: Set<string>
  /**
   * TES-711: set for the Studio assistant and custom agents (their runs and their linked MCP tokens): call_api reads
   * every route it reaches and writes only in the policy groups of their toolsets, and describe_api lists only those
   * routes (src/mcp/api.ts). Absent for other MCP clients, whose call_api reaches every route.
   */
  apiLimit?: ApiLimit
}
/** TES-711: the limit of an agent's call_api (src/mcp/api.ts limitError enforces it when a call runs). */
export interface ApiLimit {
  /** Who calls: the refusal's hint tells the assistant to load a toolset, and a custom agent's admin to add one. */
  surface: 'assistant' | 'agent'
  /**
   * The policy groups it may write in: the groups of the write tools its toolsets give it (TES-713). Asked when a call
   * runs: the assistant loads toolsets during a turn.
   */
  groups(): ReadonlySet<string>
  /** TES-713: the toolset whose tools write in a policy group, for the refusal's hint (load it, or add it to the agent). */
  toolsetFor?(group: string): string | undefined
}
export type ToolProvider = (tc: ToolContext) => Tool[]
export const providers: ToolProvider[] = []
/** Feature modules register extra tools here (see src/mcp/tools/index.ts). */
export function registerToolProvider(p: ToolProvider) { providers.push(p) }

/** WS-O: tools that do not belong to one project (list_projects, create_project, instance users). */
export interface GlobalTool extends Omit<Tool, 'run'> {
  run: (args: any) => unknown | Promise<unknown>
  /**
   * TES-517: the project-less variant of a scoped tool (tools/_scope.ts). It is listed only for credentials that reach
   * no project, and runs a call that names no project and acts outside one (scope "instance" or "organization").
   */
  scoped?: boolean
}
/** `catalog` is set when the Studio lists every tool (providers then include tools the credential could not use). */
export interface GlobalToolContext { app: App; credential: McpCredential; catalog?: boolean }
type GlobalToolProvider = (gc: GlobalToolContext) => GlobalTool[]
export const globalProviders: GlobalToolProvider[] = []
export function registerGlobalToolProvider(p: GlobalToolProvider) { globalProviders.push(p) }

export const toolHelpers = { obj: (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false }),
  dataset: { type: 'string', description: 'Dataset name (default: the project default dataset)' }, dryRun: { type: 'boolean', description: 'Validate and return the result without saving' },
  confirm: { type: 'boolean', description: 'Must be true to run this destructive operation (review a dryRun first when the tool offers one)' } }

const TYPE_OK: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string', number: (v) => typeof v === 'number' && Number.isFinite(v), integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean', array: Array.isArray, object: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
}

/**
 * TES-348: every `required` argument of the tool's inputSchema is present (not null) and of its declared basic type.
 * MCP clients do not always enforce the schema; the server checks it before any tool runs, so tools can rely on it.
 */
export function checkRequiredArgs(tool: Pick<Tool, 'name' | 'inputSchema'>, args: Record<string, unknown>): void {
  const schema = tool.inputSchema as { properties?: Record<string, { type?: unknown; description?: string }>; required?: unknown }
  if (!Array.isArray(schema.required) || !schema.required.length) return
  const missing: string[] = []
  const invalid: { argument: string; expected: string }[] = []
  for (const name of schema.required) {
    if (typeof name !== 'string') continue
    const v = args[name]
    const type = schema.properties?.[name]?.type
    if (v === undefined || v === null) missing.push(name)
    else if (typeof type === 'string' && TYPE_OK[type] && !TYPE_OK[type](v)) invalid.push({ argument: name, expected: type })
  }
  if (!missing.length && !invalid.length) return
  const describe = (n: string) => { const d = schema.properties?.[n]?.description; return d ? `${n} (${d})` : n }
  const message = missing.length
    ? `${tool.name}: missing required argument${missing.length > 1 ? 's' : ''} ${missing.map((n) => `"${n}"`).join(', ')}`
    : `${tool.name}: ${invalid.map((x) => `"${x.argument}" must be ${x.expected === 'array' || x.expected === 'object' || x.expected === 'integer' ? 'an' : 'a'} ${x.expected}`).join(', ')}`
  throw new SepareError(400, 'invalid_arguments', message, { // CON-5 (0.121): one code for argument errors (missing, wrong type, unknown)
    details: { tool: tool.name, ...(missing.length ? { missing } : {}), ...(invalid.length ? { invalid } : {}) },
    hint: `Call ${tool.name} again with ${[...missing, ...invalid.map((x) => x.argument)].map(describe).join('; ')}. Its inputSchema (tools/list) lists every argument.`,
  })
}

/**
 * TES-526: a tool whose inputSchema is a closed object (`additionalProperties: false`, with a properties list) takes no
 * other top-level argument. An unknown one (a typo, or an argument the tool no longer has) is refused instead of
 * ignored, so an agent never believes it filtered or changed something it did not. Nested values (a mutation's
 * document, call_api's body) and open schemas (plugin tools without additionalProperties: false) are not checked.
 */
export function checkUnknownArgs(tool: Pick<Tool, 'name' | 'inputSchema'>, args: Record<string, unknown>): void {
  const schema = tool.inputSchema as { properties?: unknown; additionalProperties?: unknown }
  if (schema.additionalProperties !== false || !schema.properties || typeof schema.properties !== 'object') return
  const properties = schema.properties as Record<string, unknown>
  const unknown = Object.keys(args).filter((k) => !Object.hasOwn(properties, k))
  if (!unknown.length) return
  const known = Object.keys(properties)
  const list = (names: string[]) => names.map((n) => `"${n}"`).join(', ')
  throw new SepareError(400, 'invalid_arguments', `${tool.name}: unknown argument${unknown.length > 1 ? 's' : ''} ${list(unknown)}`, {
    details: { tool: tool.name, unknown, known },
    hint: known.length
      ? `${tool.name} takes ${list(known)}. Remove ${list(unknown)} (check the spelling); tools/list shows its inputSchema.`
      : `${tool.name} takes no arguments. Call it with {}.`,
  })
}

/**
 * WS-O, TES-644: the annotation presets every tool declares (`annotations: { title, ...ANN.read }`). A tool that reaches
 * outside Separe adds `openWorldHint: true`. Draft writes are not destructive (every draft change is a revision and can
 * be restored); publishing, unpublishing, deleting and schema changes are.
 */
export const ANN = {
  /** Reads only. */
  read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  /** Adds something (a draft, a record); calling it twice adds two. */
  write: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  /** Sets something to a value; calling it twice changes nothing more. */
  update: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  /** Changes or removes live data (publish, delete, replace); repeating it changes nothing more. */
  destructive: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  /** Changes or removes live data, and each call acts again (a transaction, a merge, a decision). */
  destructiveWrite: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
} satisfies Record<string, ToolHints>

/** WS-N: one finished tools/call, reported to observers (analytics). Observers must not throw or do I/O. */
export interface ToolCallEvent {
  projectId: string | null
  tool: string
  group?: string
  /** ok | error | denied | approval_required */
  outcome: string
  error?: string
  ms: number
  dryRun: boolean
  credential: { kind: string; id: string; label: string; client?: string | null }
}
export const toolCallObservers: ((e: ToolCallEvent) => void)[] = []

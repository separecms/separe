// TES-781: the Studio assistant outside every project (the instance scope: the project list, organization screens,
// Account, Server admin). The same panel, conversations, runs and held-call cards as the project assistant
// (src/ai/assistant/service.ts); here are what differs: who may use it, the model it runs on, and its tools.
//
//   - The gate: a signed-in person (no agent credential), the AI module on at the instance, and a model in Server
//     admin › AI (the instance chain of the "assistant" purpose). There is no project budget outside projects; the
//     calls are recorded in the AI log without a project.
//   - The tools: the project-less MCP tools (src/mcp/server.ts personGlobalTools) of the person's own credential
//     (src/mcp/credential.ts fromStudioPerson): the routes they call check the person's role there, as for any
//     request. On top of that the toolbox follows the person's role on the server (instanceRole): everyone gets the
//     documentation, their own projects and organizations; organization administrators the organization tools; instance
//     admins the instance tools too. Tools for what cannot be undone (deleting a backup, revoking a token, deciding an
//     approval) are never offered, and call_api refuses deletions and destructive calls: the assistant tells the
//     person where to do it in the Studio.
import type { App } from '../../server/context.ts'
import type { Principal } from '../../auth/permissions.ts'
import { isSuperadmin, userReaches } from '../../auth/permissions.ts'
import { outsideProjectsClosed } from '../../auth/sso/reach.ts' // TES-582
import type { GlobalTool, Tool } from '../../mcp/registry.ts'
import { SepareError } from '../../lib/errors.ts'
import { routePathOf } from '../../lib/route-path.ts'
import { moduleDisabled, moduleEnabled } from '../../modules.ts'
import { agents } from '../../agent/index.ts'
import { providerForPurpose } from '../instance.ts'
import { LLM_HINT, type LlmProvider } from '../provider.ts'
import { ASSISTANT_LIMITS, CRAFT_LIMITS, type AgentProfile } from '../agents.ts'
import { fromStudioPerson } from '../../mcp/credential.ts'
import { personGlobalTools } from '../../mcp/server.ts'
import type { InstanceRole } from '../platform.ts'
import { LOAD_TOOLS } from './tools.ts'
import { boxOf, type Toolbox } from './toolsets.ts'
import { assertSurface, SET_CRAFT_PLAN, type AssistantSurface } from './craft.ts' // TES-1000

export type { InstanceRole } from '../platform.ts'
type Person = Extract<Principal, { kind: 'user' }>

/** Everyone signed in: the documentation, who they are, their own projects and organizations, what waits for them. */
const PERSON_TOOLS = ['whoami', 'search_docs', 'read_docs', 'list_projects', 'list_organizations', 'get_organization', 'search_everywhere', 'list_my_ai_preferences', 'list_tasks']
/** Organization administrators: the organization tools (each route checks that they administer that organization). */
const ORGANIZATION_TOOLS = ['get_settings', 'update_settings', 'list_members', 'list_roles', 'list_activity', 'get_activity_event',
  'get_plugin_settings', 'update_plugin_settings', 'list_tokens', 'create_project', 'list_plugin_catalog', 'get_plugin', 'call_api', 'get_dashboard', 'get_widget_data', 'list_email_messages', 'get_email_message']
/**
 * Never offered: what cannot be undone or hands out access (the person does it in the Studio), and decisions that
 * are a person's (approvals). Deleting people and organizations, restoring a backup and purging have no tool at all.
 */
export const INSTANCE_NEVER = new Set(['delete_my_ai_preference', 'decide_task'])
/** Offered on every call; the rest of the person's tools are loaded with load_tools. */
const CORE: Record<InstanceRole, string[]> = {
  member: ['whoami', 'search_docs', 'read_docs', 'list_projects', 'list_organizations', 'get_organization'],
  organization_admin: ['whoami', 'search_docs', 'read_docs', 'list_projects', 'list_organizations', 'get_organization', 'get_settings', 'update_settings'],
  instance_admin: ['whoami', 'search_docs', 'read_docs', 'list_projects', 'list_organizations', 'get_organization', 'get_settings', 'update_settings', 'get_instance_status'],
}
/** call_api paths the assistant never calls, whatever the method: they restore, purge or erase. */
const IRREVERSIBLE_PATH = /\/(restore|purge|erase|wipe|reset)(\/|$|\?)/i

/** The person's role outside projects: an instance admin, an administrator of some organization, or a member. */
export function instanceRole(app: App, p: Person): InstanceRole {
  if (isSuperadmin(p)) return 'instance_admin'
  return app.identity.orgs.forUser(p.user.id).some((x) => x.role === 'administrator' && userReaches(p.user, x.organization.id)) ? 'organization_admin' : 'member'
}

const signedIn = () => new SepareError(403, 'forbidden', 'The assistant is a Studio feature for signed-in people', { hint: 'Agents use the MCP server with their own token' })

/** The signed-in person behind a request, or 403 forbidden (anonymous callers, tokens, agent credentials). */
export function personOf(p: Principal | null | undefined): Person {
  if (!p || p.kind !== 'user' || p.agent) throw signedIn()
  return p
}

/** The model of the instance scope: the server's chain for the assistant (Server admin › AI), or null. */
function instanceProvider(app: App): LlmProvider | null {
  const svc = agents(app)
  if (svc.hasOverride) return svc.provider
  try { return providerForPurpose(app, 'assistant') } catch { return null }
}

/** Why the instance-scope assistant is not available to this person, or null. */
function refusal(app: App, p: Principal | null | undefined, surface: AssistantSurface): SepareError | null {
  if (!p || p.kind !== 'user' || p.agent) return signedIn()
  if (!moduleEnabled(app, 'ai')) return moduleDisabled('ai')
  try { assertSurface(app, surface) } catch (e) { return e as SepareError } // TES-1000: the switch of the server
  // TES-582: these conversations are about the whole server and everything of the person, more than such a session opens.
  const closed = outsideProjectsClosed(app, p.user)
  if (closed) return closed
  const provider = instanceProvider(app)
  if (!provider) return new SepareError(409, 'llm_not_configured', 'This server has no LLM configured', { hint: LLM_HINT })
  if (typeof provider.chat !== 'function') return new SepareError(422, 'llm_chat_unavailable', 'The configured model does not support chat', { hint: 'Add an Anthropic, OpenAI, OpenRouter or OpenAI-compatible model in Server admin › AI' })
  return null
}

/**
 * The instance-scope assistant's built-in profile: the project assistant's limits and autonomy ("suggest": every
 * change waits for the person's click). It has no row (ai_agents rows belong to a project). TES-1000: in Craft it is
 * Craft's agent, with Craft's limits; the module's switch of the server turns it off.
 */
export function instanceAgent(surface: AssistantSurface = 'assistant'): AgentProfile {
  const craft = surface === 'craft'
  const now = new Date(0).toISOString()
  return { id: surface, projectId: '', slug: surface, name: craft ? 'Craft' : 'Assistant', description: craft ? 'Craft outside projects' : 'The Studio assistant outside projects', icon: null, kind: 'assistant', enabled: true,
    identity: 'delegated', credentialId: null, tools: { toolsets: ['assistant'] }, scope: {}, models: null, autonomy: 'suggest', requireApproval: [], budget: null, limits: craft ? CRAFT_LIMITS : ASSISTANT_LIMITS,
    version: 1, createdAt: now, updatedAt: now, role: null, ownerId: null, paused: null, template: null, trust: {}, quietHours: null }
}

/** May this person use the assistant outside projects? Its model, profile and their role, or throws (with a hint). */
export function instanceGate(app: App, p: Principal | null | undefined, surface: AssistantSurface = 'assistant'): { provider: LlmProvider; agent: AgentProfile; person: Person; role: InstanceRole } {
  const err = refusal(app, p, surface)
  if (err) throw err
  const person = p as Person
  return { provider: instanceProvider(app)!, agent: instanceAgent(surface), person, role: instanceRole(app, person) }
}

/** Like instanceGate, for the status route: never throws. */
export function instanceStatus(app: App, p: Principal | null | undefined, surface: AssistantSurface = 'assistant') {
  const err = refusal(app, p, surface)
  const person = p && p.kind === 'user' && !p.agent ? p : null
  const role = person ? instanceRole(app, person) : null
  const agent = instanceAgent(surface)
  if (err) return { available: false as const, scope: 'instance' as const, name: agent.name, role, model: null, reason: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } }
  return { available: true as const, scope: 'instance' as const, name: agent.name, role, model: instanceProvider(app)!.model }
}

/** The names of the tools a role may be offered (null: every listed tool but INSTANCE_NEVER). */
const allowedFor = (role: InstanceRole): Set<string> | null => (role === 'instance_admin' ? null : new Set([...PERSON_TOOLS, ...(role === 'organization_admin' ? ORGANIZATION_TOOLS : [])]))

/**
 * One project-less tool as the instance-scope assistant runs it: no project context, the person's role checked
 * before any card (scope "instance" is for instance admins), and call_api limited to changes that can be undone.
 */
function asInstanceTool(g: GlobalTool, role: InstanceRole): Tool {
  const own = g.check
  const check = (a: Record<string, unknown>) => {
    if (a && a.scope === 'instance' && role !== 'instance_admin') {
      throw new SepareError(403, 'forbidden', 'Settings of the whole server are for its admins', { details: { required: 'instance:admin' }, hint: 'Ask an admin of this server; scope "organization" reaches the organizations you administer' })
    }
    if (g.name === 'call_api') {
      const method = String(a?.method ?? 'GET').toUpperCase()
      const path = routePathOf(a?.path)
      if (method === 'DELETE' || IRREVERSIBLE_PATH.test(path) || g.confirmFor?.(a)) {
        throw new SepareError(403, 'assistant_irreversible', 'The assistant does not make deletions or other changes that cannot be undone', { details: { method, path }, hint: 'Tell the person where to do it in the Studio (Server admin, the organization\'s settings)' })
      }
    }
    own?.(a)
  }
  return { ...g, check, run: (args) => g.run(args) } as Tool
}

/**
 * The instance-scope toolbox of a person: load_tools plus their project-less tools for their role (the core set
 * offered on every call, the rest loadable). `p` is the principal the tools run as (the person with the assistant's
 * tag): the routes the tools call see an AI agent acting for them.
 */
export function instanceToolbox(app: App, p: Person, role: InstanceRole, surface: AssistantSurface = 'assistant'): Toolbox {
  const allowed = allowedFor(role)
  const mcp = personGlobalTools(app, fromStudioPerson(app, p))
    .filter((t) => !INSTANCE_NEVER.has(t.name) && (!allowed || allowed.has(t.name)) && t.name !== LOAD_TOOLS.name)
    .map((t) => asInstanceTool(t, role))
  return boxOf(surface === 'craft' ? [LOAD_TOOLS, SET_CRAFT_PLAN] : [LOAD_TOOLS], mcp, new Set(CORE[role]))
}

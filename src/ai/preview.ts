// TES-551 (M1, design §4.6): what a model receives on one surface, part by part, with the source, level and version of
// each part. POST /v1/projects/:pid/ai/prompt/preview and the MCP tool preview_ai_prompt. The assistant's preview is
// the prompt of a real turn (the same function), and so is a custom agent's (agent_run, agentRunPrompt); the
// single-shot surfaces show their platform rules with sample values.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { projectAiSettings } from './access.ts'
import { getAgent, builtinAgent, type AgentProfile } from './agents.ts'
import { assistant } from './assistant/service.ts'
import { parseLocation } from './assistant/location.ts'
import { compile, mcpInstructions, systemText, type CompiledPrompt } from './compiler.ts'
import { actionPlatform, classifyPlatform, translationPlatform } from './platform.ts'
import { SURFACES, type Surface } from './instructions/model.ts'
import { promptUser, withoutUse } from './memory.ts'
import { requireModule } from '../modules.ts'
import { agentAccess } from './custom-agents.ts'
import { agentRunPrompt, credentialMissing } from './runtime/runner.ts'
import { agentRunTools } from '../mcp/server.ts'
import type { Dataset, Project } from '../store/types.ts'

export interface PreviewInput { surface?: unknown; agent?: unknown; dataset?: unknown; documentId?: unknown; asUser?: unknown; /** TES-776: assistant: where the person is */ location?: unknown }

const bad = (message: string, hint: string) => new SepareError(400, 'bad_request', message, { hint })

/**
 * The preview of one surface for `access` (a project admin; asUser: as that member would get it). TES-551 (M4): a
 * preview is no use of an instruction (lastUsedAt stays), and another person's preferences show as their count only.
 */
export function previewPrompt(app: App, access: Access, input: PreviewInput) {
  return withoutUse(() => previewOf(app, access, input))
}

function previewOf(app: App, access: Access, input: PreviewInput) {
  const surface = (input.surface ?? 'assistant') as Surface
  if (!(SURFACES as readonly unknown[]).includes(surface)) throw bad(`surface must be one of ${SURFACES.join(', ')}`, 'For example { "surface": "assistant" } or { "surface": "action" }')
  const project = app.project(access.projectId)
  const dataset = app.dataset(project, typeof input.dataset === 'string' && input.dataset ? input.dataset : undefined)
  if (surface === 'agent_run') return agentRunPreview(app, project, dataset, input)
  let as = access
  if (input.asUser !== undefined && input.asUser !== null && input.asUser !== '') {
    // TES-551 review: one answer whether the account does not exist or is no member, so the preview tells nothing about accounts elsewhere.
    const notMember = () => new SepareError(404, 'not_found', `No member ${JSON.stringify(input.asUser)} in this project`, { hint: 'asUser takes the user id or email address of a member of the project (GET /v1/projects/<project>/members)' })
    const user = typeof input.asUser === 'string' ? app.admin.userById(input.asUser) ?? app.admin.userByEmail(input.asUser) : undefined
    if (!user) throw notMember()
    as = app.identity.access({ kind: 'user', user } as never, project.id)
    if (!as.perms.has('content:read')) throw notMember()
  }
  const agent: AgentProfile | null = typeof input.agent === 'string' && input.agent ? getAgent(app, project.id, input.agent)
    : surface === 'assistant' ? builtinAgent(app, project.id, 'assistant') : surface === 'action' ? builtinAgent(app, project.id, 'actions') : null
  const ctx = { project, ds: dataset, access: as }
  let compiled: CompiledPrompt
  let tools: { name: string; title?: string; group?: string }[] = []
  const locale = project.settings.i18n.defaultLanguage
  if (surface === 'assistant') {
    if (agent && agent.kind !== 'assistant') throw bad(`${agent.slug} is not the assistant`, 'The assistant surface previews the assistant agent')
    const p = assistant(app).prompt(ctx, projectAiSettings(app, project.id), { documentId: typeof input.documentId === 'string' && input.documentId ? input.documentId : null, location: parseLocation(input.location) }, new Date(), [], null, false, agent?.slug === 'craft' ? 'craft' : 'assistant') // TES-1000: { agent: "craft" } previews Craft
    compiled = as === access ? p.compiled : privateUser(p.compiled)
    tools = compiled.tools
  } else if (surface === 'mcp') {
    const m = mcpInstructions(app, project, dataset.name)
    compiled = compile({ app, project, surface, dataset: dataset.name, platform: { text: '(MCP clients get the instructions below; their own model brings its own system prompt.)' }, catalog: true })
    return { ...shape(compiled, tools), mcp: { chars: m.chars, initialize: m.short.length, skills: m.skills } }
  } else {
    const other = project.settings.i18n.languages.map((l) => l.id).find((l) => l !== locale) ?? locale
    const platform = surface === 'action' ? actionPlatform({ projectName: project.name, locale, language: project.settings.i18n.languages.find((l) => l.id === locale)?.title ?? locale })
      : surface === 'automation' ? classifyPlatform()
      : surface === 'translation' ? translationPlatform({ sourceLocale: locale, targetLocale: other, glossary: '' })
      : '(The plugin\'s own system prompt.)'
    compiled = compile({ app, project, surface, dataset: dataset.name, agent, platform: { text: platform, source: surface === 'plugin' ? { level: 'plugin', id: 'plugin' } : undefined },
      user: surface === 'action' ? promptUser(as) : null })
    if (as !== access) compiled = privateUser(compiled)
  }
  return shape(compiled, tools, agent)
}

/**
 * A custom agent's run: its instructions (the agent level included), its role's tools from its toolsets, the content
 * model as its role sees it; the same compiler call as the runner (agentRunPrompt). The run's task goes with the message.
 */
function agentRunPreview(app: App, project: Project, dataset: Dataset, input: PreviewInput) {
  requireModule(app, 'agents', project.id)
  if (typeof input.agent !== 'string' || !input.agent) throw bad('The agent_run surface previews one custom agent: agent is required', 'For example { "surface": "agent_run", "agent": "<slug>" }; GET /v1/projects/<project>/ai/agents (MCP list_ai_agents) lists them')
  if (input.asUser !== undefined && input.asUser !== null && input.asUser !== '') throw bad('A custom agent runs with its own role, not as a member: asUser does not apply to agent_run', 'Leave asUser out')
  const agent = getAgent(app, project.id, input.agent)
  if (agent.kind !== 'custom') throw bad(`${agent.slug} is a built-in agent`, 'Preview the built-in agents on the assistant or action surface')
  const acc = agentAccess(app, agent)
  if (!acc) throw credentialMissing(agent)
  const tools = agentRunTools(app, project, acc, agent.tools)
  const { compiled, offered } = agentRunPrompt(app, agent, { project, ds: dataset, access: acc }, tools, new Date())
  return shape(compiled, offered.map((t) => ({ name: t.name, title: t.title, group: t.group })), agent)
}

/** TES-551 (M4): another person's preferences are theirs: the preview names how many apply, never the text. */
function privateUser(c: CompiledPrompt): CompiledPrompt {
  const segments = c.segments.map((s) => (s.id !== 'user' ? s : { ...s, text: `(${s.sources.length} preference${s.sources.length === 1 ? '' : 's'} of this person: private, only they read them)`, sources: s.sources.map((x) => ({ level: x.level })) }))
  return { ...c, segments }
}

function shape(c: CompiledPrompt, tools: { name: string; title?: string; group?: string }[], agent?: AgentProfile | null) {
  const system = systemText(c)
  return {
    surface: c.surface, agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null,
    segments: c.segments, context: c.context, tools, totals: c.totals, warnings: c.warnings, prefixVersion: c.prefixVersion,
    // TES-551 (W-G2): what the request reaches but leaves out, and why (the Studio's preview lists them).
    dropped: c.dropped, hidden: c.hidden,
    system, chars: system.length,
  }
}

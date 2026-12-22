// TES-551 (M1): Instructions and the prompt preview over MCP (the agents and their runs: ./ai-agents.ts). 0.121: one read
// tool (list_ai_instructions: the list, one, its versions, the proposals). TES-856: writing, restoring and deciding
// instructions are Studio only (agents propose with propose_instruction). The read tools
// map onto the routes of src/server/routes/ai-instructions.ts (in-process, as the agent), so the route decides who may
// do what: instance instructions need an instance admin, organization ones an organization administrator, the
// project's levels a project admin. DUP-10 (0.121): list_ai_instructions also reads one by slug (the on-request loader for
// MCP clients); read_instruction stays the loader of the Studio assistant and custom agents, whose tool lists stay small.
// The person's own preferences keep list_my_ai_preferences and delete_my_ai_preference (./ai-memory.ts): they answer while
// the AI module is off (TES-621).
import { registerToolProvider, ANN, toolHelpers, type Tool, type ToolContext } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { SURFACES } from '../../ai/instructions/model.ts'
import { instructionBySlug } from '../../ai/instructions/resolve.ts'
import { projectRows, instructionView } from '../../ai/instructions/service.ts'

import { ToolOutput } from '../../ai/runtime/output.ts'
import { enc, str, bool } from './_api.ts'
import { instanceAs, organizationAs } from './_scope.ts'
import type { Principal } from '../../auth/permissions.ts'

const { obj } = toolHelpers
const LEVELS = ['instance', 'organization', 'project', 'dataset', 'agent']
const level = { type: 'string', enum: LEVELS, description: 'The level: instance and organization have their own routes; project (default), dataset and agent belong to this project' }
/**
 * 0.121: who calls a level's routes: the instance routes need the instance principal of an instance admin's credential,
 * the organization routes its organization principal; the project's levels the caller in the project.
 */
function asOf(tc: ToolContext, lv: unknown): Principal {
  const env = { app: tc.app, project: tc.project, access: tc.access, credential: tc.credential }
  return lv === 'instance' ? instanceAs(env) : lv === 'organization' ? organizationAs(env) : tc.access.principal
}

/** The route prefix of a level (instance, the project's organization, or the project). */
function prefixOf(tc: ToolContext, lv: unknown): string {
  if (lv === 'instance') return '/v1/instance/ai/instructions'
  if (lv === 'organization') {
    if (!tc.project.organizationId) throw new SepareError(422, 'no_organization', 'This project belongs to no organization', { hint: 'Use level project, or instance for an instance admin' })
    return `/v1/organizations/${enc(tc.project.organizationId)}/ai/instructions`
  }
  return `/v1/projects/${tc.project.id}/ai/instructions`
}


export const registerInstructionTools = () => registerToolProvider((tc: ToolContext): Tool[] => {
  const P = `/v1/projects/${tc.project.id}`
  return [
    {
      // 0.121: one read tool: the list, one instruction (id), its versions (versions) and the proposals (status pending).
      name: 'list_ai_instructions', toolset: 'ai', untrustedOutput: true, title: 'List instructions', group: 'ai', perm: 'content:read', module: 'ai', annotations: { title: 'List instructions', ...ANN.read },
      // Reading an on-request instruction by slug is context, as the assistant's read_instruction; the person's own preferences are settings.
      policyFor: (a) => (typeof a.slug === 'string' && a.slug ? { group: 'context', readOnly: true } : undefined),
      description: 'Instructions: the layered guidance every AI surface of Separe compiles into its prompt (the assistant, AI actions, automation steps, translation, plugins and MCP). ' +
        'Without level: this project\'s own instructions (levels project, dataset and agent; dataset and agent narrow them) and what it inherits (instance and its organization), each with its state (active, replaced, switched_off, disabled). ' +
        'level instance or organization lists that level (instance admins; organization members read, administrators write). Each has a slug, title, body, activation (always, auto, on_request), appliesTo, locked, replaces and version. ' +
        'status pending: only the proposals agents made (project admins: who proposed it, why, when it expires); a person accepts or rejects one in the Studio. ' +
        'id: that one instruction; with versions: true its saved versions instead, newest first (at most 100, full content; admins of its level); a person restores one in the Studio. ' +
        'builtIn: the instructions Separe brings ("write-like-a-person", how AI writes text for the site), on or off here and by which level. templates: true returns ready-made instructions instead (tone of voice, plain language, SEO, product texts, news, translation, accessibility, legal caution): propose one with propose_instruction. ' +
        'slug: the full text of the instruction with that slug that applies here (on-request instructions are listed by title and description only: read one when it helps).',
      inputSchema: obj({ id: str('One instruction (ins_…)'), slug: str('The instruction that applies here with this slug, e.g. "press-release"'), level, dataset: str('Only the instructions this dataset sees'), agent: str('Only the instructions of this agent (assistant, actions)'),
        status: str('pending: only the proposals (project admins); active: the others', { enum: ['active', 'pending'] }), versions: bool('With id: its saved versions (admins of the level)'), templates: bool('Ready-made instructions instead of the list') }),
      run: (a, ctx) => {
        if (typeof a.slug === 'string' && a.slug) {
          const i = instructionBySlug(projectRows(tc.app, ctx.project.id), { projectId: ctx.project.id, organizationId: ctx.project.organizationId ?? null, dataset: ctx.ds.name, agentId: null }, a.slug, 'mcp')
          if (!i) throw new SepareError(404, 'ai_instruction_not_found', `No instruction "${a.slug}" applies here`, { hint: 'The on-request instructions are listed in the server instructions, separe://<project>/instructions and get_project_context' })
          const v = instructionView(i)
          return { slug: v.slug, title: v.title, description: v.description, level: v.level, version: v.version, body: v.body }
        }
        if (typeof a.id === 'string' && a.id) return callApi(tc.app, asOf(tc, a.level), { method: 'GET', path: `${prefixOf(tc, a.level)}/${enc(a.id)}${a.versions === true ? '/versions' : ''}` })
        if (a.versions === true) throw new SepareError(400, 'bad_request', 'versions needs id', { hint: 'Pass the id of the instruction whose versions you want' })
        if (a.templates === true) return callApi(tc.app, asOf(tc, a.level), { method: 'GET', path: `${prefixOf(tc, a.level)}/templates` })
        if (a.level === 'instance' || a.level === 'organization') return callApi(tc.app, asOf(tc, a.level), { method: 'GET', path: prefixOf(tc, a.level) })
        return callApi(tc.app, tc.access.principal, { method: 'GET', path: `${P}/ai/instructions`, query: Object.fromEntries([['dataset', a.dataset], ['agent', a.agent], ['level', a.level], ['status', a.status]].filter(([, v]) => typeof v === 'string' && v)) })
      },
    },
    {
      // The on-request loader of the Studio assistant and custom agents (MCP clients: list_ai_instructions { slug }).
      name: 'read_instruction', toolset: 'ai', title: 'Read an instruction', group: 'context', perm: 'content:read', module: 'ai', surfaces: ['assistant', 'agent_run'],
      annotations: { title: 'Read an instruction', ...ANN.read },
      description: 'Read the full text of an instruction of this project by its slug: the on-request instructions (skills) are listed by title and description only (in the instructions, separe://<project>/instructions and get_project_context); read one when it helps with the task.',
      inputSchema: obj({ slug: str('The instruction slug, e.g. "press-release"') }, ['slug']),
      run: (a, ctx, env) => {
        const agentId = env ? env.agent.id : null
        const i = instructionBySlug(projectRows(tc.app, ctx.project.id), { projectId: ctx.project.id, organizationId: ctx.project.organizationId ?? null, dataset: ctx.ds.name, agentId }, String(a.slug ?? ''), env ? env.surface === 'agent_run' ? 'agent_run' : 'assistant' : 'mcp')
        if (!i) throw new SepareError(404, 'ai_instruction_not_found', `No instruction "${String(a.slug)}" applies here`, { hint: 'The catalog of on-request instructions lists the slugs you can read' })
        const v = instructionView(i)
        return new ToolOutput({ slug: v.slug, title: v.title, description: v.description, level: v.level, version: v.version, body: v.body }, i.title)
      },
    },
    {
      name: 'preview_ai_prompt', toolset: 'ai', title: 'Preview an AI prompt', group: 'ai', perm: 'admin', module: 'ai', annotations: { title: 'Preview an AI prompt', ...ANN.read },
      description: 'What a model receives on one surface of this project, part by part: segments (platform rules, binding policy, the agent\'s instructions, inherited instructions, the on-request catalog, the content model) and the context of the newest message (auto instructions, the person\'s location in the Studio, the open document, today), ' +
        'each with its source (level, id, slug, version, locked), characters and estimated tokens; the totals against the 24,000-character always-on budget; warnings; and the prefix version (it changes when the cached part changes). ' +
        'A summary by default; text: true adds the texts. surface: assistant (default), agent_run (a custom agent\'s run: pass agent; its instructions, its toolsets\' tools and its role\'s content model), action, automation, translation, plugin or mcp. asUser: as that member would get it (admins; no private data is read; not for agent_run). Calls no model.',
      inputSchema: obj({ surface: { type: 'string', enum: [...SURFACES] }, agent: str('The agent: assistant or actions, or a custom agent\'s slug or id (required for agent_run)'), dataset: str('The dataset (default the project default)'), documentId: str('assistant: the open document'), location: { type: 'object', description: 'assistant: where the person is in the Studio, as the Studio sends it: { path, screen: { id, label }, params?, selection?: { ids, count? } }' }, asUser: str('A member\'s user id or email'), text: bool('Also the text of each part and the whole system prompt (large)') }),
      // SIZE-8 (0.121): a summary by default (each part's source and size); text: true adds the texts and the whole system prompt.
      run: async (a) => {
        const { text, ...body } = a
        const r = await callApi<Record<string, unknown>>(tc.app, tc.access.principal, { method: 'POST', path: `${P}/ai/prompt/preview`, body })
        if (text === true) return r
        const noText = (list: unknown) => (Array.isArray(list) ? list.map((x) => { const { text: _t, ...rest } = x as Record<string, unknown>; return rest }) : list)
        const { system: _s, segments, context, ...rest } = r
        return { ...rest, segments: noText(segments), context: noText(context) }
      },
    },
  ]
})

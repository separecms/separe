// TES-551 (M6, design §5.4): workflow recipes. A recipe is data: the custom agents of a common team (a researcher, a writer,
// a reviewer, an editor in chief that delegates to them) and, where it fits, an automation that runs them one after the
// other with an approval at the end. Installing one creates what the project does not have yet, through the ordinary
// paths (createAgent, the automation service), so every rule of those holds: the agents start off and never reach more
// than the person who installs them, and the automation is saved as a draft (off) for a person to enable. What exists
// already (an agent or automation with the same slug or id) is kept as it is and reported.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { moduleEnabled, requireModule } from '../modules.ts'
import { automations } from '../automations/service.ts'
import type { AutomationDefinition } from '../automations/definition/types.ts'
import { listAgents } from './agents.ts'
import { agentTokenOf, createAgent } from './custom-agents.ts'

export interface RecipeAgent {
  slug: string; name: string; description: string; role: 'viewer' | 'contributor' | 'editor'; instructions: string
  tools: { toolsets: string[]; allow?: string[]; deny?: string[] }; limits: Record<string, number>
}
export interface Recipe {
  id: string; title: string; description: string
  /** What it shows, in steps a person reads before installing. */
  steps: string[]
  agents: RecipeAgent[]
  automation: AutomationDefinition | null
}

const NO_PUBLISH = ['publish', 'unpublish', 'delete_document']

const RESEARCHER: RecipeAgent = {
  slug: 'researcher', name: 'Researcher', role: 'viewer',
  description: 'Reads the project\'s content on a topic and reports the facts, with the documents they come from.',
  instructions: 'You research a topic in this project\'s own content. Search the documents (search_documents, query), read the relevant ones and report: the key facts, each with the id and title of the document it comes from, and what is missing or contradictory. Never invent facts or sources. You change nothing.',
  tools: { toolsets: ['core'] }, limits: { maxRunUsd: 0.2, maxSteps: 8, maxDelegations: 0 },
}
const WRITER: RecipeAgent = {
  slug: 'writer', name: 'Writer', role: 'contributor',
  description: 'Writes a draft from a brief and the research it is given. Never publishes.',
  instructions: 'You write drafts. Read the brief and the research in the input, find the right document type with get_schema, and create one draft with create_document: a clear title, a short introduction and sections. Use only the facts in the research. Never publish. Report the id of the draft and what is still open.',
  tools: { toolsets: ['core'], deny: NO_PUBLISH }, limits: { maxRunUsd: 0.3, maxSteps: 10, maxWritesPerRun: 5, maxDelegations: 0 },
}
const REVIEWER: RecipeAgent = {
  slug: 'reviewer', name: 'Reviewer', role: 'viewer',
  description: 'Reviews a draft against the house style and the research, and lists what to fix.',
  instructions: 'You review a draft. Read the document the input names, compare it with the research and the project\'s instructions, and report: what is wrong (facts without a source, style, length, missing SEO fields), each with the field it is in, and whether it is ready for an editor. You change nothing.',
  tools: { toolsets: ['core'] }, limits: { maxRunUsd: 0.2, maxSteps: 6, maxDelegations: 0 },
}
const CHIEF: RecipeAgent = {
  slug: 'editor-in-chief', name: 'Editor in chief', role: 'contributor',
  description: 'Plans a piece and hands the work to the researcher, the writer and the reviewer, then reports.',
  instructions: 'You run a small editorial team with delegate_to_agent. For a topic: (1) delegate the research to the researcher agent; (2) delegate the draft to the writer agent, with the research as its input; (3) delegate the review to the reviewer agent, with the draft\'s id. Do not write content yourself. Report the draft\'s id, the reviewer\'s findings and what a person should decide.',
  tools: { toolsets: ['core'], deny: NO_PUBLISH }, limits: { maxRunUsd: 0.6, maxSteps: 10, maxDelegations: 3 },
}

export const RECIPES: Recipe[] = [
  {
    id: 'research-write-review', title: 'Research, write, review',
    description: 'Three agents and an automation: the researcher collects the facts on a topic, the writer drafts a piece from them, the reviewer checks it, and an editor approves it in Tasks.',
    steps: ['Researcher: the facts and their sources', 'Writer: a draft from the research (never published)', 'Reviewer: what to fix', 'An editor decides in Tasks'],
    agents: [RESEARCHER, WRITER, REVIEWER],
    automation: {
      id: 'research-write-review', title: 'Research, write, review',
      description: 'Run it with a topic: three agents work one after the other, and an editor approves the draft in Tasks. Installed from a recipe.',
      trigger: { type: 'manual', on: ['automation'], input: { type: 'object', required: ['topic'], properties: { topic: { type: 'string', title: 'Topic', maxLength: 500 } } } },
      steps: [
        { id: 'research', type: 'ai.agent', title: 'Research the topic', with: { agent: 'researcher', task: { expr: '"Research this topic in the project\'s content: " + $trigger.input.topic' } } },
        { id: 'write', type: 'ai.agent', title: 'Write a draft', with: { agent: 'writer', task: { expr: '"Write a draft about: " + $trigger.input.topic' }, input: { research: { expr: '$steps.research.answer' } } } },
        { id: 'review', type: 'ai.agent', title: 'Review the draft', with: { agent: 'reviewer', task: { expr: '"Review the draft about: " + $trigger.input.topic' }, input: { draft: { expr: '$steps.write.answer' }, research: { expr: '$steps.research.answer' } } } },
        { id: 'approve', type: 'approval', title: 'An editor approves', with: { title: { expr: '"Review the AI draft about " + $trigger.input.topic' }, description: { expr: 'coalesce($steps.review.answer, "")' }, assignees: { roles: ['editor'] }, timeout: 'P7D', onTimeout: 'reject' } },
      ],
    } as unknown as AutomationDefinition,
  },
  {
    id: 'editor-in-chief', title: 'Editor in chief',
    description: 'An agent that delegates: the editor in chief hands the research, the draft and the review to three agents and reports back. Start it from its agent page, an automation or start_ai_run.',
    steps: ['Editor in chief: plans the piece', 'Delegates to the researcher, the writer and the reviewer', 'Reports the draft and what a person should decide'],
    agents: [RESEARCHER, WRITER, REVIEWER, CHIEF],
    automation: null,
  },
]

export function getRecipe(id: string): Recipe {
  const r = RECIPES.find((x) => x.id === id)
  if (!r) throw new SepareError(404, 'ai_recipe_not_found', `No workflow recipe "${id}"`, { details: { id }, hint: `One of: ${RECIPES.map((x) => x.id).join(', ')} (GET …/ai/recipes)` })
  return r
}

/** A recipe as the routes show it, with what the project has already. */
export function recipeView(app: App, projectId: string, r: Recipe) {
  const have = new Set(listAgents(app, projectId).map((a) => a.slug))
  const autoExists = !!r.automation && moduleEnabled(app, 'automations', projectId) && automationExists(app, projectId, r.automation.id)
  return {
    id: r.id, title: r.title, description: r.description, steps: r.steps,
    agents: r.agents.map((a) => ({ slug: a.slug, name: a.name, role: a.role, description: a.description, exists: have.has(a.slug) })),
    automation: r.automation ? { id: r.automation.id, title: r.automation.title, exists: autoExists } : null,
  }
}

function automationExists(app: App, projectId: string, id: string): boolean {
  return !!automations(app).store.automation(projectId, id)
}

/**
 * Install a recipe: create its agents (off) and its automation (a draft, off) where the project has none of that slug or
 * id. Project admins (and automations:write when it has an automation). The dry run checks every part and creates
 * nothing; a real install checks first too, so a refused part leaves the project unchanged.
 */
export function installRecipe(app: App, access: Access, id: string, o: { dryRun?: boolean } = {}) {
  requireModule(app, 'agents', access.projectId)
  if (agentTokenOf(access)) throw new SepareError(403, 'self_modification', 'An AI agent cannot install agents or automations', { hint: 'A person installs a recipe' })
  const r = getRecipe(id)
  if (r.automation) {
    requireModule(app, 'automations', access.projectId)
    if (!can(access, 'automations:write')) throw new SepareError(403, 'forbidden', 'Installing this recipe saves an automation, which needs automations:write', { details: { permission: 'automations:write' }, hint: 'Ask a project admin to install it' })
  }
  const have = new Set(listAgents(app, access.projectId).map((a) => a.slug))
  const project = app.project(access.projectId)
  const ctx = { project, ds: app.dataset(project), access }
  const body = (a: RecipeAgent) => ({ slug: a.slug, name: a.name, description: a.description, role: a.role, instructions: a.instructions, tools: a.tools, limits: a.limits, autonomy: 'approve', enabled: false })
  const autoHave = !!r.automation && automationExists(app, access.projectId, r.automation.id)
  // Check everything first (createAgent and save with dryRun), then write.
  for (const a of r.agents) if (!have.has(a.slug)) createAgent(app, access, body(a), { dryRun: true })
  if (r.automation && !autoHave) automations(app).save(ctx, r.automation, { dryRun: true })
  const agents = r.agents.map((a) => {
    if (have.has(a.slug)) return { slug: a.slug, status: 'exists' as const }
    if (o.dryRun) return { slug: a.slug, status: 'created' as const }
    const made = createAgent(app, access, body(a))
    return { slug: a.slug, status: 'created' as const, id: made.agent.id }
  })
  let automation: { id: string; status: 'created' | 'exists'; enabled: false } | null = null
  if (r.automation) {
    if (!autoHave && !o.dryRun) automations(app).save(ctx, r.automation)
    automation = { id: r.automation.id, status: autoHave ? 'exists' : 'created', enabled: false }
  }
  const created = agents.filter((a) => a.status === 'created').map((a) => a.slug)
  if (!o.dryRun) {
    app.activity.record({ action: 'ai.recipe_installed', category: 'settings', projectId: access.projectId, actor: access, target: { type: 'ai_recipe', id: r.id, label: r.title },
      summary: `Installed the ${r.title} recipe`, details: { recipe: r.id, created, kept: agents.filter((a) => a.status === 'exists').map((a) => a.slug), automation: automation?.status === 'created' ? automation.id : null } })
  }
  return {
    recipe: r.id, installed: !o.dryRun, ...(o.dryRun ? { dryRun: true } : {}), agents, automation,
    next: [
      'The agents are off: check their access, budget and limits (Settings › AI › Agents), then turn them on.',
      ...(agents.some((a) => a.status === 'exists') ? ['Agents that existed were kept as they are: their role must cover what the recipe asks of them. One that delegated work reaches works within the delegating agent\'s access, even with a higher role.'] : []),
      ...(automation ? ['The automation is a draft: review it in Automations and enable it.'] : []),
    ],
  }
}

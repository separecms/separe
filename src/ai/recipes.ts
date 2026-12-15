// TES-551 (M6, design §5.4): workflow recipes. A recipe is data: the custom agents of a common team (a researcher, a writer,
// a reviewer, an editor in chief that delegates to them) and, where it fits, an automation that runs them one after the
// other with an approval at the end. Installing one creates what the project does not have yet, through the ordinary
// paths (createAgent, the automation service), so every rule of those holds: the agents start off and never reach more
// than the person who installs them, and the automation is saved as a draft (off) for a person to enable. What exists
// already (an agent or automation with the same slug or id) is kept as it is and reported.
// TES-774: the automation templates (src/automations/templates.ts) are recipes without agents: their automation is built
// from parameters with defaults from the project. Settings › AI › Agents lists the recipes with agents; the Automations
// gallery (GET …/automations/templates) lists every recipe that has an automation. One catalog, one installer.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { moduleEnabled, requireModule } from '../modules.ts'
import { automations } from '../automations/service.ts'
import type { AutomationDefinition } from '../automations/definition/types.ts'
import { listAgents } from './agents.ts'
import { agentTokenOf, createAgent } from './custom-agents.ts'
import { AUTOMATION_TEMPLATES, resolveParams, type AutomationTemplate } from '../automations/templates.ts'
import type { DryRunInput } from '../automations/definition/types.ts'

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
  /** TES-774: an automation template: the automation is built from its parameters (agents is empty). */
  template?: AutomationTemplate
  category?: AutomationTemplate['category']
  /** Modules it needs besides automations (and agents, when it has agents). */
  modules?: string[]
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

const TEAMS: Recipe[] = [
  {
    id: 'research-write-review', title: 'Research, write, review', category: 'ai', modules: ['ai'],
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

export const RECIPES: Recipe[] = [
  ...TEAMS,
  ...AUTOMATION_TEMPLATES.map((t): Recipe => ({ id: t.id, title: t.title, description: t.description, steps: t.steps, agents: [], automation: null, template: t, category: t.category, ...(t.modules ? { modules: t.modules } : {}) })),
]
/** Recipes with agents (Settings › AI › Agents › From a recipe). */
export const TEAM_RECIPES = RECIPES.filter((r) => r.agents.length > 0)
/** TES-774: recipes that make an automation (the Automations template gallery). */
export const AUTOMATION_RECIPES = RECIPES.filter((r) => r.automation || r.template)

export function getRecipe(id: string): Recipe {
  const r = RECIPES.find((x) => x.id === id)
  if (!r) throw new SepareError(404, 'ai_recipe_not_found', `No workflow recipe "${id}"`, { details: { id }, hint: `One of: ${RECIPES.map((x) => x.id).join(', ')} (GET …/ai/recipes)` })
  return r
}

/** The modules a recipe needs that are off in the project. */
function missingModules(app: App, projectId: string, r: Recipe): string[] {
  const need = [...(r.agents.length ? ['agents'] : []), ...(r.automation || r.template ? ['automations'] : []), ...(r.modules ?? [])]
  return [...new Set(need)].filter((m) => !moduleEnabled(app, m as never, projectId))
}

/**
 * What a template's parameters are resolved against: the project, its document types, the caller's email and (TES-845)
 * how many documents of each type the project's default dataset has (the most used type is the default when the
 * template prefers none). TES-844: the agent templates use the same.
 */
export function templateEnv(app: App, access: Access | null) {
  const project = app.project(access?.projectId ?? '')
  const email = access?.principal.kind === 'user' ? access.principal.user.email : null
  let counts: Map<string, number> | null = null
  const count = (type: string) => {
    if (!counts) {
      counts = new Map()
      const seen = new Set<string>()
      for (const d of app.store.load(app.dataset(project)).values()) {
        const id = d._id.replace(/^drafts\./, '')
        if (seen.has(id) || id.includes('.')) continue
        seen.add(id)
        counts.set(String(d._type), (counts.get(String(d._type)) ?? 0) + 1)
      }
    }
    return counts.get(type) ?? 0
  }
  return { project, types: app.schemas.get(project.id).documentTypes(), email, count }
}

/** TES-774: a template's parameters for this project, and the automation they build. */
function templateParts(app: App, access: Access | null, r: Recipe, given?: Record<string, unknown>) {
  const p = resolveParams(r.template!, templateEnv(app, access), given)
  return { ...p, definition: p.issues.length ? null : r.template!.build(p.values) }
}

/** A recipe as the routes show it, with what the project has already (TES-774: and a template's parameters). */
export function recipeView(app: App, projectId: string, r: Recipe, access?: Access) {
  const have = r.agents.length ? new Set(listAgents(app, projectId).map((a) => a.slug)) : new Set<string>()
  const autoId = r.automation?.id ?? r.template?.id
  const autoExists = !!autoId && moduleEnabled(app, 'automations', projectId) && automationExists(app, projectId, autoId)
  const missing = missingModules(app, projectId, r)
  const params = r.template && access && !missing.length ? templateParts(app, access, r).params : r.template?.params
  return {
    id: r.id, title: r.title, description: r.description, steps: r.steps, kind: r.agents.length ? 'team' as const : 'automation' as const,
    ...(r.category ? { category: r.category } : {}), modules: r.modules ?? [], available: !missing.length, ...(missing.length ? { missingModules: missing } : {}),
    agents: r.agents.map((a) => ({ slug: a.slug, name: a.name, role: a.role, description: a.description, exists: have.has(a.slug) })),
    automation: autoId ? { id: autoId, title: r.automation?.title ?? r.template!.title, exists: autoExists } : null,
    ...(params ? { params } : {}),
  }
}

function automationExists(app: App, projectId: string, id: string): boolean {
  return !!automations(app).store.automation(projectId, id)
}

/** What to install: a template's parameters and, for any recipe, the automation's id and title (TES-774). */
export interface InstallOptions { dryRun?: boolean; params?: Record<string, unknown>; id?: string; title?: string }

/** A free automation id: the base, or base-2, base-3, … when the project has it. */
function freeAutomationId(app: App, projectId: string, base: string): string {
  if (!automationExists(app, projectId, base)) return base
  for (let i = 2; i < 100; i++) { const id = `${base.slice(0, 60)}-${i}`; if (!automationExists(app, projectId, id)) return id }
  return base
}

/**
 * Install a recipe: create its agents (off) and its automation (a draft, off) where the project has none of that slug or
 * id. Agents need project admin; the automation needs automations:write. The dry run checks every part and creates
 * nothing; a real install checks first too, so a refused part leaves the project unchanged.
 * TES-774: a template (a recipe without agents) builds its automation from `params` (defaults from the project) and
 * saves it under `id` (default: the template's id, or a free one next to it), with a version note naming the template.
 * The result has the definition and its validation, so a dry run is the preview.
 */
export function installRecipe(app: App, access: Access, id: string, o: InstallOptions = {}) {
  const r = getRecipe(id)
  if (r.agents.length) {
    requireModule(app, 'agents', access.projectId)
    if (agentTokenOf(access)) throw new SepareError(403, 'self_modification', 'An AI agent cannot install agents or automations', { hint: 'A person installs a recipe' })
    assertCan(access, 'admin')
  }
  const auto = !!(r.automation || r.template)
  if (auto) {
    requireModule(app, 'automations', access.projectId)
    if (!can(access, 'automations:write')) throw new SepareError(403, 'forbidden', 'Installing this recipe saves an automation, which needs automations:write', { details: { permission: 'automations:write' }, hint: 'Ask a project admin to install it' })
  }
  for (const m of r.modules ?? []) requireModule(app, m as never, access.projectId)
  const project = app.project(access.projectId)
  const ctx = { project, ds: app.dataset(project), access }
  const svc = automations(app)
  // The automation: the recipe's, or the template's built from its parameters; under the id asked for.
  let def: AutomationDefinition | null = r.automation
  let params: ReturnType<typeof templateParts>['params'] | undefined
  if (r.template) {
    const t = templateParts(app, access, r, o.params)
    params = t.params
    if (t.issues.length) {
      throw new SepareError(422, 'invalid_template_params', `${t.issues[0].message}`, { details: { issues: t.issues, params: t.params }, hint: t.issues[0].hint ?? 'GET …/automations/templates lists each parameter with its options' })
    }
    def = t.definition
  } else if (o.params && Object.keys(o.params).length) throw new SepareError(422, 'invalid_template_params', `The recipe ${r.id} has no parameters`, { details: { issues: [{ param: Object.keys(o.params)[0], message: 'Unknown parameter' }] } })
  if (def && (o.id !== undefined || o.title !== undefined || r.template)) {
    if (o.id !== undefined && automationExists(app, access.projectId, o.id)) throw new SepareError(409, 'automation_exists', `An automation ${o.id} exists`, { hint: 'Pick another id, or leave it out for a free one' })
    def = { ...def, id: o.id ?? (r.template ? freeAutomationId(app, access.projectId, def.id) : def.id), ...(o.title?.trim() ? { title: o.title.trim().slice(0, 200) } : {}) }
  }
  const have = r.agents.length ? new Set(listAgents(app, access.projectId).map((a) => a.slug)) : new Set<string>()
  const body = (a: RecipeAgent) => ({ slug: a.slug, name: a.name, description: a.description, role: a.role, instructions: a.instructions, tools: a.tools, limits: a.limits, autonomy: 'approve', enabled: false })
  const autoHave = !!def && automationExists(app, access.projectId, def.id)
  // Check everything first (createAgent and save with dryRun), then write.
  for (const a of r.agents) if (!have.has(a.slug)) createAgent(app, access, body(a), { dryRun: true })
  if (def && !autoHave) svc.save(ctx, def, { dryRun: true })
  const agents = r.agents.map((a) => {
    if (have.has(a.slug)) return { slug: a.slug, status: 'exists' as const }
    if (o.dryRun) return { slug: a.slug, status: 'created' as const }
    const made = createAgent(app, access, body(a))
    return { slug: a.slug, status: 'created' as const, id: made.agent.id }
  })
  let automation: { id: string; title: string; status: 'created' | 'exists'; enabled: false } | null = null
  if (def) {
    if (!autoHave && !o.dryRun) svc.save(ctx, def, { note: `From the template “${r.title}”` })
    automation = { id: def.id, title: def.title, status: autoHave ? 'exists' : 'created', enabled: false }
  }
  const created = agents.filter((a) => a.status === 'created').map((a) => a.slug)
  if (!o.dryRun && r.agents.length) {
    app.activity.record({ action: 'ai.recipe_installed', category: 'settings', projectId: access.projectId, actor: access, target: { type: 'ai_recipe', id: r.id, label: r.title },
      summary: `Installed the ${r.title} recipe`, details: { recipe: r.id, created, kept: agents.filter((a) => a.status === 'exists').map((a) => a.slug), automation: automation?.status === 'created' ? automation.id : null } })
  }
  if (!o.dryRun && automation?.status === 'created') {
    app.activity.record({ action: 'automation.created_from_template', projectId: access.projectId, actor: access, target: { type: 'automation', id: automation.id, label: automation.title },
      details: { template: r.id, templateTitle: r.title, title: automation.title, ...(r.template ? { params: templateParts(app, access, r, o.params).values } : {}) } })
  }
  return {
    recipe: r.id, installed: !o.dryRun, ...(o.dryRun ? { dryRun: true } : {}), agents, automation,
    ...(def ? { definition: def, validation: svc.validate(ctx, def) } : {}), ...(params ? { params } : {}),
    next: [
      ...(r.agents.length ? ['The agents are off: check their access, budget and limits (Settings › AI › Agents), then turn them on.'] : []),
      ...(agents.some((a) => a.status === 'exists') ? ['Agents that existed were kept as they are: their role must cover what the recipe asks of them. One that delegated work reaches works within the delegating agent\'s access, even with a higher role.'] : []),
      ...(automation ? [o.dryRun ? 'Nothing was saved: install it without dryRun to save the automation as a draft.' : 'The automation is a draft: test it, then enable it (Automations, or set_automation_enabled).'] : []),
    ],
  }
}

/**
 * TES-774: install (or preview) a recipe and test its automation: `test` is a dry run of the automation (a document,
 * a sample or an input), of the unsaved definition in a preview and of the saved draft after an install.
 */
export async function installAndTest(app: App, access: Access, id: string, o: InstallOptions & { test?: DryRunInput } = {}) {
  const { test, ...rest } = o
  const out = installRecipe(app, access, id, rest)
  if (!test || !out.definition) return out
  const project = app.project(access.projectId)
  const ctx = { project, ds: app.dataset(project), access }
  // An empty test runs on this project's own data: the newest document (or submission) the trigger is about.
  const input = Object.keys(test).length ? test : sampleDocument(app, ctx, out.definition)
  const run = await automations(app).dryRun(ctx, out.dryRun || out.automation?.status !== 'created' ? out.definition : out.automation.id, input)
  return { ...out, test: run }
}

/** The newest published document of the type a trigger is about (its first type, or its form), readable by the caller. */
function sampleDocument(app: App, ctx: { project: { id: string }; ds: Parameters<App['store']['load']>[0]; access: Access }, def: AutomationDefinition): DryRunInput {
  const t = def.trigger as { types?: string[]; form?: string }
  const type = t.types?.[0] ?? t.form
  if (!type) return {}
  let best: { id: string; at: string } | null = null
  for (const d of app.store.load(ctx.ds).values()) {
    if (d._type !== type || d._id.includes('.') || !app.content.canRead(ctx as never, d)) continue // no drafts or versions
    const at = String(d._updatedAt ?? '')
    if (!best || at > best.at) best = { id: d._id, at }
  }
  return best ? { documentId: best.id } : {}
}

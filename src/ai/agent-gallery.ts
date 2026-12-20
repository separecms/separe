// TES-844: the agent template gallery. A built-in agent template is a ready custom agent for a common job (an SEO
// reviewer, a translator, a copy editor …), built from a few parameters whose defaults come from the project (the
// document type that fits, the project's languages) with the automation templates' parameter resolver, so the
// preview is the agent this project would get. Creating one goes through createAgent like any other agent: it starts
// off, never reaches more than the person who creates it, and a dry run saves nothing. The organization's own agent
// templates (src/ai/agent-templates.ts) sit next to these in the same gallery and the same route.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { requireModule } from '../modules.ts'
import { listAgents } from './agents.ts'
import { createAgent } from './custom-agents.ts'
import { templateEnv } from './recipes.ts'
import { resolveParams, type TemplateParam } from '../automations/templates.ts'

export interface AgentGalleryTemplate {
  id: string
  title: string
  description: string
  /** An icon name for the gallery card. */
  icon: string
  category: 'seo' | 'editorial' | 'translation' | 'media' | 'quality'
  /** What the agent does, in steps a person reads before creating it. */
  steps: string[]
  params: TemplateParam[]
  /** The agent's fields (POST …/ai/agents) from the parameter values. */
  build: (p: Record<string, any>) => Record<string, unknown>
}

const NO_PUBLISH = ['publish', 'unpublish', 'delete_document']
const TYPE = (prefer: string[]): TemplateParam => ({ name: 'type', title: 'Document type', kind: 'type', prefer, description: 'The agent reads every type and writes only this one.' })
/** Reads every type, writes only the chosen one. */
const writeOnly = (type: string) => ({ types: { read: ['*'], write: [type] } })

export const AGENT_TEMPLATES: AgentGalleryTemplate[] = [
  {
    id: 'seo-reviewer', title: 'SEO reviewer', icon: 'search-check', category: 'seo',
    description: 'Checks titles, slugs and meta descriptions of a document type and proposes fixes for a person to approve.',
    steps: ['Reads the documents of the type', 'Checks title length, meta description and slug', 'Proposes each fix in the Inbox (nothing changes until a person applies it)'],
    params: [TYPE(['post', 'article', 'page', 'news'])],
    build: (p) => ({
      slug: 'seo-reviewer', name: 'SEO reviewer', icon: 'search-check', role: 'contributor', autonomy: 'suggest', scope: writeOnly(p.type),
      description: `Checks the SEO fields of ${p.type} documents and proposes fixes.`,
      tools: { toolsets: ['core'], deny: NO_PUBLISH }, limits: { maxRunUsd: 0.2, maxSteps: 12, maxWritesPerRun: 10, maxDelegations: 0 },
      instructions: `You review the SEO of ${p.type} documents. For each document you are given (or the newest ones when none is named), check: a title of 30 to 60 characters, a meta description of 70 to 160 characters that matches the content, and a short, readable slug. Propose a fix with propose_edit for each problem, one document at a time, and say why in the summary. Never publish. Report what you checked and what you proposed.`,
    }),
  },
  {
    id: 'copy-editor', title: 'Copy editor', icon: 'spell-check', category: 'editorial',
    description: 'Fixes spelling, grammar and house style in drafts of a document type, as proposals a person reviews.',
    steps: ['Reads the draft it is given', 'Fixes spelling, grammar and the house style from the project\'s instructions', 'Proposes the changes (the meaning stays as it is)'],
    params: [TYPE(['post', 'article', 'page', 'news'])],
    build: (p) => ({
      slug: 'copy-editor', name: 'Copy editor', icon: 'spell-check', role: 'contributor', autonomy: 'suggest', scope: writeOnly(p.type),
      description: `Fixes spelling, grammar and style in ${p.type} documents, as proposals.`,
      tools: { toolsets: ['core'], deny: NO_PUBLISH }, limits: { maxRunUsd: 0.3, maxSteps: 10, maxWritesPerRun: 10, maxDelegations: 0 },
      instructions: `You copy-edit ${p.type} documents. Read the document you are given, then fix spelling, grammar, punctuation and the house style described in the project's instructions. Keep the meaning, the facts and the structure. Propose the changes with propose_edit, with a one-line summary of what you changed. Never publish.`,
    }),
  },
  {
    id: 'translator', title: 'Translator', icon: 'languages', category: 'translation',
    description: 'Drafts translations of a document type into the project\'s other languages, for a person to review and publish.',
    steps: ['Reads the document in the source language', 'Writes a draft in each target language', 'Never publishes: a person reviews each translation'],
    params: [
      TYPE(['post', 'article', 'page']),
      { name: 'from', title: 'From', kind: 'locale' },
      { name: 'to', title: 'Into', kind: 'locales' },
    ],
    build: (p) => ({
      slug: 'translator', name: 'Translator', icon: 'languages', role: 'contributor', autonomy: 'approve', scope: writeOnly(p.type),
      description: `Drafts translations of ${p.type} documents from ${p.from} into ${(p.to as string[]).join(', ')}.`,
      tools: { toolsets: ['core', 'i18n'], deny: NO_PUBLISH }, limits: { maxRunUsd: 0.5, maxSteps: 12, maxWritesPerRun: 10, maxDelegations: 0 },
      instructions: `You translate ${p.type} documents from ${p.from} into ${(p.to as string[]).join(', ')}. Read the document you are given, then write a draft of it in each target language with the project's translation tools (or create_document for a document per language). Translate every text field, keep references, numbers and names, and follow the project's dictionary and instructions. Never publish. Report the drafts you wrote and anything you were not sure about.`,
    }),
  },
  {
    id: 'freshness-reviewer', title: 'Freshness reviewer', icon: 'calendar-clock', category: 'quality',
    description: 'Finds documents of a type that have not changed for a long time and reports what may be out of date.',
    steps: ['Lists the documents not changed for six months', 'Reads them for dates, prices and claims that may be stale', 'Reports what to check; it changes nothing'],
    params: [TYPE(['page', 'post', 'article'])],
    build: (p) => ({
      slug: 'freshness-reviewer', name: 'Freshness reviewer', icon: 'calendar-clock', role: 'viewer', autonomy: 'suggest',
      description: `Reports ${p.type} documents that may be out of date.`,
      tools: { toolsets: ['core'] }, limits: { maxRunUsd: 0.2, maxSteps: 10, maxDelegations: 0 },
      instructions: `You look for stale ${p.type} documents. Query the published ${p.type} documents whose _updatedAt is more than six months ago, newest first, at most 20. Read each and list what may be out of date: dates in the past, prices, version numbers, people and claims that change. Report the documents with their ids and titles and what to check in each. You change nothing.`,
    }),
  },
  {
    id: 'link-checker', title: 'Link checker', icon: 'link-2', category: 'quality',
    description: 'Checks the project for broken references and links to documents that are gone or unpublished, and reports them.',
    steps: ['Runs the project\'s integrity check', 'Reads the documents with broken references', 'Reports each one and how to fix it; it changes nothing'],
    params: [],
    build: () => ({
      slug: 'link-checker', name: 'Link checker', icon: 'link-2', role: 'viewer', autonomy: 'suggest',
      description: 'Reports broken references and links to documents that are gone.',
      tools: { toolsets: ['core', 'data'] }, limits: { maxRunUsd: 0.1, maxSteps: 8, maxDelegations: 0 },
      instructions: 'You check the project for broken links. Run check_data_integrity, then read the documents it names. Report each broken reference or internal link: the document (id and title), the field, what it points to and how to fix it (another document, or removing the link). You change nothing.',
    }),
  },
  {
    id: 'alt-text-writer', title: 'Alt text writer', icon: 'image', category: 'media',
    description: 'Finds images without alt text and proposes a short description for each, for a person to approve.',
    steps: ['Lists the images without alt text', 'Describes each in one short sentence', 'Proposes the alt text (nothing changes until a person applies it)'],
    params: [],
    build: () => ({
      slug: 'alt-text-writer', name: 'Alt text writer', icon: 'image', role: 'contributor', autonomy: 'suggest',
      description: 'Proposes alt text for images that have none.',
      tools: { toolsets: ['core', 'media'], deny: NO_PUBLISH }, limits: { maxRunUsd: 0.3, maxSteps: 12, maxWritesPerRun: 20, maxDelegations: 0 },
      instructions: 'You write alt text. Find the image assets without alt text (at most 20 at a time), describe each in one short sentence of what it shows (no "image of"), in the project\'s default language, and propose it. Skip decorative images and say which. Never publish.',
    }),
  },
]

export function getAgentTemplate(id: string): AgentGalleryTemplate | null {
  return AGENT_TEMPLATES.find((t) => t.id === id) ?? null
}

/** The first free slug: the template's, else `<slug>-2`, `-3` … */
function freeSlug(app: App, projectId: string, base: string): string {
  const taken = new Set(listAgents(app, projectId).map((a) => a.slug))
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i++) { const s = `${base.slice(0, 36)}-${i}`; if (!taken.has(s)) return s }
  return base
}

/** A gallery card: the template with its parameters filled from this project, and the agent they build (when they are valid). */
export function agentTemplateView(app: App, access: Access, t: AgentGalleryTemplate) {
  const r = resolveParams(t, templateEnv(app, access))
  const agent = r.issues.length ? null : t.build(r.values)
  return {
    id: t.id, title: t.title, description: t.description, icon: t.icon, category: t.category, steps: t.steps, params: r.params, issues: r.issues,
    ...(agent ? { agent: { role: agent.role, autonomy: agent.autonomy, toolsets: (agent.tools as { toolsets: string[] }).toolsets, writes: ((agent.scope as { types?: { write?: string[] } } | undefined)?.types?.write) ?? (agent.role === 'viewer' ? [] : ['*']) } } : {}),
  }
}

export function listAgentTemplates(app: App, access: Access) {
  return AGENT_TEMPLATES.map((t) => agentTemplateView(app, access, t))
}

/**
 * Create a custom agent from a built-in template: its parameters (omitted: this project's defaults), then createAgent
 * with the agent they build. slug (default: the template's, or the next free one), name and enabled override the
 * template's. dryRun saves nothing and returns the agent it would create. 422 invalid_template_params names each bad
 * parameter.
 */
export function createFromAgentTemplate(app: App, access: Access, t: AgentGalleryTemplate, b: { params?: unknown; slug?: unknown; name?: unknown; enabled?: unknown }, o: { dryRun?: boolean } = {}) {
  requireModule(app, 'agents', access.projectId)
  if (b.params !== undefined && (b.params === null || typeof b.params !== 'object' || Array.isArray(b.params))) throw new SepareError(400, 'bad_request', 'params must be an object', { hint: `The parameters of ${t.id}: ${t.params.map((p) => p.name).join(', ') || '(none)'}` })
  const r = resolveParams(t, templateEnv(app, access), (b.params ?? {}) as Record<string, unknown>)
  if (r.issues.length) {
    throw new SepareError(422, 'invalid_template_params', `${r.issues.length === 1 ? 'A parameter is' : 'Parameters are'} not valid: ${r.issues.map((i) => i.message).join('; ')}`, {
      details: { template: t.id, issues: r.issues }, hint: r.issues[0].hint ?? 'GET …/ai/agent-templates lists each parameter with its options and this project\'s default',
    })
  }
  const built = t.build(r.values)
  const body = { ...built, slug: b.slug ?? freeSlug(app, access.projectId, String(built.slug)), ...(b.name !== undefined ? { name: b.name } : {}), enabled: b.enabled ?? false }
  const created = createAgent(app, access, body, { dryRun: o.dryRun })
  if (!o.dryRun) {
    app.activity.record({ action: 'ai.agent_template_copied', category: 'settings', projectId: access.projectId, actor: access, target: { type: 'ai_agent', id: created.agent.id, label: created.agent.name },
      details: { template: t.id, builtIn: true, agent: created.agent.slug, params: r.values } })
  }
  return { ...created, template: { id: t.id, source: 'built-in' as const, title: t.title }, params: r.values }
}

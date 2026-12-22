// MCP resources and prompts (TES-053). Resources: separe://schema, separe://llms.txt, separe://doc/{id},
// separe://skill/{name} (TES-270: agent skills) and separe://docs/{path} (the documentation skills link to).
// Prompts are parameterized task templates that point the agent at the right tools and house rules.
import { localeList } from '../content/i18n.ts'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { llmsTxt, schemaDigest, digestContext, guideContext } from '../schema/digest.ts'
import { documentTitle } from '../schema/title.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { listPluginSkills, listSkills, renderSkillFile, skillDir } from '../skills/index.ts'
import { resolveDocPath } from '../server/routes/docs.ts'
import { readFileSync, existsSync } from 'node:fs'
import { projectApi } from '../setup/project-hosts.ts' // TES-417
import { moduleEnabled } from '../modules.ts' // TES-521
import { instructionDataset, mcpInstructions } from '../ai/compiler.ts' // TES-551
import { promptUser } from '../ai/memory.ts' // TES-551 (M4)
import { instructionBySlug } from '../ai/instructions/resolve.ts'
import { projectRows } from '../ai/instructions/service.ts'
import { can, inDatasetScope } from '../auth/permissions.ts' // TES-551 (M2): saved actions as prompts
import { getVisible, listActions, type SavedAction } from '../ai/saved-actions.ts'

interface McpResource { uri: string; name: string; title?: string; description?: string; mimeType: string; annotations?: { audience?: string[]; priority?: number; lastModified?: string } }

const ctxFor = (app: App, project: Project, access: Access, dataset?: string) => {
  const ds = app.dataset(project, dataset)
  if (access.datasets && !access.datasets.includes(ds.name)) throw forbidden(`dataset:${ds.name}`)
  return { project, ds, access }
}

/** WS-G (TES-207): one project a credential may read, and whether its URIs carry the project id. */
export interface ResourceScope { project: Project; access: Access; qualified: boolean }

/** URI of a project resource: separe://<project>/<path> for multi-project credentials, separe://<path> otherwise. */
const projectUri = (scope: Pick<ResourceScope, 'project' | 'qualified'>, path: string) => (scope.qualified ? `separe://${scope.project.id}/${path}` : `separe://${path}`)

/** Paths that are never project ids (the unqualified resources of the default project). */
const RESERVED = /^(schema|llms\.txt|doc|skill|docs)(\/|$|\?)/

/** Split separe://<project>/<path>; `project` is null for unqualified URIs (the default project, skills, docs). */
export function splitResourceUri(uri: string): { project: string | null; path: string } | null {
  const m = /^separe:\/\/(.+)$/.exec(uri ?? '')
  if (!m) return null
  if (RESERVED.test(m[1])) return { project: null, path: m[1] }
  const slash = m[1].indexOf('/')
  if (slash <= 0) return { project: null, path: m[1] }
  return { project: m[1].slice(0, slash), path: m[1].slice(slash + 1) }
}

/** Resources of every project in `scopes` (skills once), most useful first. Callers paginate the result. */
export function listResources(app: App, scopes: ResourceScope[], opts: { docsPerProject?: number } = {}): McpResource[] {
  const multi = scopes.some((s) => s.qualified)
  const out: McpResource[] = []
  for (const sc of scopes) {
    const { project } = sc
    const label = multi ? `${project.name}: ` : ''
    out.push(
      { uri: projectUri(sc, 'schema'), name: multi ? `${project.id}/schema` : 'schema', title: `${label}Content model (JSON)`, description: 'All document and object types with fields, validation and locales.', mimeType: 'application/json', annotations: { audience: ['assistant'], priority: 0.9 } },
      { uri: projectUri(sc, 'llms.txt'), name: multi ? `${project.id}/llms.txt` : 'llms.txt', title: `${label}Agent guide`, description: `How to query and write content in ${multi ? `project "${project.name}" (${project.id})` : 'this project'}: GROQ-lite, mutations, assets, conventions.`, mimeType: 'text/markdown', annotations: { audience: ['assistant'], priority: 1 } },
    )
    // TES-551: the project's compiled instructions, and its on-request instructions as skills (always qualified URIs).
    if (moduleEnabled(app, 'ai', project.id)) {
      const m = mcpInstructions(app, project, instructionDataset(app, project, sc.access))
      out.push({ uri: `separe://${project.id}/instructions`, name: `${project.id}/instructions`, title: `${label}Instructions`, description: `How to write and work in ${multi ? `project "${project.name}"` : 'this project'}: the instructions of its server, organization and project admins (${m.chars} characters).`, mimeType: 'text/markdown', annotations: { audience: ['assistant'], priority: 1 } })
      for (const k of m.skills) out.push({ uri: k.uri, name: `${project.id}/skill/${k.slug}`, title: `${label}Skill: ${k.title}`, description: k.description, mimeType: 'text/markdown', annotations: { audience: ['assistant'], priority: 0.85 } })
    }
  }
  // TES-747: the docs are a template (separe://docs/{path}); list their index, so a client that only lists resources finds them.
  out.push({ uri: 'separe://docs/README.md', name: 'docs/README.md', title: 'Documentation index', description: 'Every Separe documentation page; read one as separe://docs/<path> (search_docs finds pages by words)', mimeType: 'text/markdown' })
  // TES-270: skills, step-by-step procedures for whole tasks (modeling, Next.js, content ops, schema deploys, …)
  out.push(...listSkills().map((s): McpResource => ({ uri: s.uri, name: `skill/${s.name}`, title: `Skill: ${s.name}${s.audience === 'client' ? ' (client: for a website or plugin repository)' : ''}`, description: s.description, mimeType: 'text/markdown', annotations: { audience: ['assistant'], priority: s.audience === 'server' ? 0.8 : 0.6 } })))
  // TES-344: the topic files a skill's Quick Reference links (references/*.md), loaded on demand.
  out.push(...listSkills().flatMap((s) => s.files.filter((f) => f.startsWith('references/')).map((f): McpResource => ({ uri: `${s.uri}/${f}`, name: `skill/${s.name}/${f}`, title: `Skill ${s.name}: ${f.slice(11, -3)}`, description: `A topic of the ${s.name} skill; its SKILL.md says when to read it.`, mimeType: 'text/markdown', annotations: { audience: ['assistant'], priority: 0.4 } }))))
  // TES-323: skills of the plugins enabled in these projects.
  const sources = scopes.flatMap((sc) => app.plugins.skillSources(sc.project)).filter((x, i, all) => all.findIndex((y) => y.plugin === x.plugin) === i)
  out.push(...listPluginSkills(sources).map((s): McpResource => ({ uri: s.uri, name: `skill/${s.name}`, title: `Skill: ${s.name} (plugin ${s.plugin})`, description: s.description, mimeType: 'text/markdown', annotations: { audience: ['assistant'], priority: 0.7 } })))
  // The most recently edited documents, so clients can attach them as context.
  for (const sc of scopes) {
    try {
      const { project, access } = sc
      const ctx = ctxFor(app, project, access)
      const schema = app.schemas.get(project.id)
      const docs = app.content.viewFor(ctx, 'drafts').all().filter((d) => !String(d._type).startsWith('separe.')) // TES-217: the principal's view
        .sort((a, b) => String(b._updatedAt).localeCompare(String(a._updatedAt))).slice(0, opts.docsPerProject ?? 50)
      for (const d of docs) {
        const t = schema.get(d._type)
        const title = documentTitle(t, d, project.settings.i18n.defaultLanguage) || d._id
        out.push({ uri: projectUri(sc, `doc/${d._id}`), name: `${multi ? `${project.id}/` : ''}${d._type}/${d._id}`, title: `${multi ? `${project.name}: ` : ''}${t?.title ?? d._type}: ${title}`, mimeType: 'application/json', annotations: { audience: ['user', 'assistant'], priority: 0.5, lastModified: String(d._updatedAt) } })
      }
    } catch { /* no default dataset or not readable */ }
  }
  return out
}

export const resourceTemplates = [
  { uriTemplate: 'separe://doc/{id}', name: 'document', title: 'Document by id', description: 'Published and draft versions, status, validation and inbound references. Add ?dataset=<name> for another dataset.', mimeType: 'application/json' },
  { uriTemplate: 'separe://skill/{name}', name: 'skill', title: 'Agent skill', description: 'A step-by-step procedure for a Separe task (SKILL.md, Agent Skills format). resources/list names every skill.', mimeType: 'text/markdown' },
  { uriTemplate: 'separe://skill/{name}/references/{file}', name: 'skill-reference', title: 'Agent skill topic', description: 'A topic file of a skill (references/<topic>.md), linked from its Quick Reference; read only the ones the task needs.', mimeType: 'text/markdown' },
  { uriTemplate: 'separe://docs/{path}', name: 'docs', title: 'Documentation page', description: 'A Separe documentation page by path, e.g. separe://docs/guides/content-modeling/deploying.md#deploying-the-schema (skills link to these). separe://docs/README.md is the index. The text is the file as written: front matter with updated (YYYY-MM-DD, the last content change), then the Markdown.', mimeType: 'text/markdown' },
  // WS-G (TES-207): every project of a multi-project credential (list_projects gives the ids).
  { uriTemplate: 'separe://{project}/schema', name: 'project-schema', title: 'Content model of a project', description: 'The schema of one of your projects (JSON). separe://schema is the default project\'s.', mimeType: 'application/json' },
  { uriTemplate: 'separe://{project}/llms.txt', name: 'project-llms', title: 'Agent guide of a project', description: 'llms.txt of one of your projects: content model, GROQ-lite cheat sheet, mutation rules.', mimeType: 'text/markdown' },
  { uriTemplate: 'separe://{project}/doc/{id}', name: 'project-document', title: 'Document of a project', description: 'A document of one of your projects. Add ?dataset=<name> for another dataset.', mimeType: 'application/json' },
]
const RESOURCE_HINT = 'Resources: separe://schema, separe://llms.txt, separe://doc/{id}, separe://{project}/schema, separe://{project}/llms.txt, separe://{project}/doc/{id}, separe://skill/{name}, separe://docs/{path}'

/**
 * The agent guide (llms.txt) of a project: one build for GET /p/:pid/llms.txt, and separe://llms.txt (describe_api points agents there).
 * `schema` is the schema the reader may see (the anonymous view passes the public schema).
 */
export function agentGuide(app: App, project: Project, schema: SchemaIndex = app.schemas.get(project.id)): string {
  return llmsTxt(schema, guideContext(project, app.config.publicUrl, app.admin.datasets(project.id), { mediaUrl: app.config.mediaUrl, projectHost: projectApi(app, project.id).projectHost?.url }))
}

/** Read a resource of `project` (the caller resolved separe://<project>/… to it; unqualified URIs are the default project's). */
export function readResource(app: App, project: Project, access: Access, uri: string): { uri: string; mimeType: string; text: string }[] {
  const split = splitResourceUri(uri)
  const u = split && /^([^?]+)(?:\?(.*))?$/.exec(split.path)
  if (!u) throw new SepareError(404, 'not_found', `Unknown resource ${uri}`, { hint: RESOURCE_HINT })
  const q = new URLSearchParams(u[2] ?? '')
  const path = u[1]
  const s = project.settings
  if (path === 'schema') {
    const schema = app.schemas.get(project.id)
    return [{ uri, mimeType: 'application/json', text: JSON.stringify({ version: schema.version, locales: localeList(s), defaultLocale: s.i18n.defaultLanguage, types: schema.def.types }) }]
  }
  if (path === 'llms.txt') {
    return [{ uri, mimeType: 'text/markdown', text: agentGuide(app, project) }]
  }
  // TES-551: separe://<project>/instructions and separe://<project>/skill/<slug> (an on-request instruction, SKILL.md form).
  if (path === 'instructions' && split!.project) {
    const m = mcpInstructions(app, project, instructionDataset(app, project, access), promptUser(access)) // TES-551 (M4)
    const skills = m.skills.length ? `\n\n## On request\n\nRead these with list_ai_instructions { slug } (or the skill resource) when they help:\n${m.skills.map((k) => `- ${k.slug}: ${k.title}${k.description ? ` — ${k.description}` : ''} (${k.uri})`).join('\n')}` : ''
    return [{ uri, mimeType: 'text/markdown', text: `# Instructions of ${project.name}\n\n${m.text || '(No instructions.)'}${skills}\n` }]
  }
  const own = split!.project ? /^skill\/([a-z0-9-]+)$/.exec(path) : null
  if (own) {
    const i = instructionBySlug(projectRows(app, project.id), { projectId: project.id, organizationId: project.organizationId ?? null, dataset: instructionDataset(app, project, access), agentId: null }, own[1], 'mcp')
    if (i && i.activation === 'on_request') return [{ uri, mimeType: 'text/markdown', text: `---\nname: ${i.slug}\ndescription: ${JSON.stringify(i.description)}\n---\n\n# ${i.title}\n\n${i.body.trim()}\n` }]
  }
  const skill = /^skill\/([a-z0-9-]+)(?:\/(.+))?$/.exec(path)
  if (skill) { const dir = skillDir(skill[1], app.plugins.skillSources(project)); return [{ uri, mimeType: 'text/markdown', text: renderSkillFile(skill[1], skill[2] ?? 'SKILL.md', dir, { served: true, docsBase: app.config.publicUrl }) }] }
  const page = /^docs\/(.+)$/.exec(path)
  if (page) {
    // Documentation ships with the server and is not secret; any principal that may read resources may read it.
    const r = resolveDocPath(decodeURIComponent(page[1].split('#')[0]))
    if (!r || !existsSync(r.file)) throw new SepareError(404, 'not_found', `No documentation page ${uri}`, { hint: 'separe://docs/README.md lists every page' })
    return [{ uri, mimeType: 'text/markdown', text: readFileSync(r.file, 'utf8') }]
  }
  const doc = /^doc\/(.+)$/.exec(path)
  if (doc) {
    const ctx = ctxFor(app, project, access, q.get('dataset') ?? undefined)
    return [{ uri, mimeType: 'application/json', text: JSON.stringify(app.content.documentInfo(ctx, decodeURIComponent(doc[1]))) }]
  }
  throw new SepareError(404, 'not_found', `Unknown resource ${uri}`, { hint: RESOURCE_HINT })
}

// ------------------------------------------------------------------ prompts
interface PromptDef {
  name: string
  title: string
  description: string
  arguments: { name: string; description: string; required?: boolean }[]
  render: (args: Record<string, string>, c: { app: App; project: Project; access: Access }) => string
}

const canPublish = (a: Access) => a.perms.has('content:publish')
const closing = (a: Access) => canPublish(a)
  ? 'Leave the result as a draft unless I explicitly ask you to publish.'
  : 'You cannot publish: leave the result as a draft for a human to review and publish.'

const PROMPTS: PromptDef[] = [
  {
    name: 'write_blog_post', title: 'Write a blog post', description: 'Draft a new article that follows the content model and the house rules.',
    arguments: [{ name: 'topic', description: 'What the post is about', required: true }, { name: 'type', description: 'Document type (default: the first type that looks like a post)' }, { name: 'locale', description: 'Locale to write in' }],
    render: (a, { app, project, access }) => {
      const types = app.schemas.get(project.id).documentTypes()
      const type = a.type || types.find((t) => /post|article|blog|news/i.test(t.name))?.name || types[0]?.name || 'post'
      return `Write a new ${type} about: ${a.topic}\n\n` +
        `1. Read the content model with get_schema (type "${type}") and follow every field description and validation rule.\n` +
        `2. Look at two or three existing ${type} documents with query to match tone, structure and length.\n` +
        `3. Use upload_asset (url) only for images I provide; never invent image URLs.\n` +
        `4. Create the draft with create_document${a.locale ? ` in locale ${a.locale}` : ''}. Portable Text fields accept Markdown.\n` +
        `5. Fix any validation errors it reports, then show me the draft id and a short summary.\n${closing(access)}`
    },
  },
  {
    name: 'translate_document', title: 'Translate a document', description: 'Translate a document into another locale (field-level or document-level i18n).',
    arguments: [{ name: 'id', description: 'Document id', required: true }, { name: 'to', description: 'Target locale(s), comma-separated', required: true }, { name: 'from', description: 'Source locale (default: the project default)' }],
    render: (a, { project, access }) => `Translate document ${a.id} from ${a.from || project.settings.i18n.defaultLanguage} into ${a.to}.\n\n` +
      `Prefer the run_agent_action tool with action "translate" (documentId "${a.id}", to [${a.to.split(',').map((x) => JSON.stringify(x.trim())).join(', ')}]) when it is available; it validates the output against the schema.\n` +
      `Otherwise read the document with get_document (and with format: "text" for its rich text as Markdown), translate every localized field, and write the values with edit_document using paths like "title.${a.to.split(',')[0].trim()}".\n` +
      `Keep product names, URLs and Markdown structure intact. ${closing(access)}`,
  },
  {
    name: 'improve_seo', title: 'Improve SEO metadata', description: 'Write or improve the meta title and description of a document.',
    arguments: [{ name: 'id', description: 'Document id', required: true }],
    render: (a, { access }) => `Improve the SEO metadata of document ${a.id}.\n\nRead it with get_document { format: "text" }. Write a meta title (max 60 characters) and a meta description (120–158 characters) that match the content. ` +
      `Use run_agent_action with action "seo" when available, otherwise edit_document on the SEO fields the schema defines. ${closing(access)}`,
  },
  {
    name: 'review_drafts', title: 'Review open drafts', description: 'List drafts with unpublished changes and their validation problems.',
    arguments: [{ name: 'type', description: 'Limit to one document type' }],
    render: (a) => `Give me an overview of unpublished work${a.type ? ` for type ${a.type}` : ''}.\n\n` +
      `Use query with perspective "raw" on *[_id in path("drafts.**")${a.type ? ` && _type == "${a.type}"` : ''}]{_id, _type, _updatedAt} and validate_documents for their issues. ` +
      `Group the result by type, show what blocks publishing, and suggest concrete fixes. Do not change anything.`,
  },
  {
    name: 'fill_missing_fields', title: 'Fill missing fields', description: 'Complete the empty fields of a document from its existing content.',
    arguments: [{ name: 'id', description: 'Document id', required: true }],
    render: (a, { access }) => `Complete document ${a.id}.\n\nRead it with get_document and find empty fields, especially required ones reported by validation. ` +
      `Use run_agent_action with action "generate" and documentId "${a.id}" when available; otherwise write the values with edit_document. Do not invent facts. ${closing(access)}`,
  },
]

/** TES-551 (M2): a saved AI action as an MCP prompt: action_<id>. */
const ACTION_PREFIX = 'action_'
const ACTION_ARGS = [{ name: 'documentId', description: 'The document to run the action on', required: true }, { name: 'locale', description: 'The language to write (default: the document\'s)' }]

/** TES-551 (M2): the saved AI actions the caller sees in a project's default dataset (shared, and its own), as prompts. */
export function actionPrompts(app: App, scopes: { project: Project; access: Access }[]): { name: string; title: string; description: string; arguments: { name: string; description: string; required?: boolean }[] }[] {
  const out = []
  for (const { project, access } of scopes) {
    if (!moduleEnabled(app, 'ai', project.id) || !can(access, 'content:read')) continue
    const ds = app.admin.dataset(project.id, project.settings.defaultDataset)
    if (!ds || !inDatasetScope(access, ds.name)) continue
    let list: ReturnType<typeof listActions>['actions'] = []
    try { list = listActions(app, { project, ds: app.dataset(project, ds.name), access }).actions } catch { continue }
    for (const a of list.slice(0, 50)) {
      out.push({ name: `${ACTION_PREFIX}${a.id}`, title: a.title, description: `Saved AI action for ${a.type}${a.path ? ` (${a.path})` : ''}${a.visibility === 'private' ? ', yours' : ''}: ${a.prompt.replace(/\s+/g, ' ').slice(0, 160)}`,
        arguments: [...ACTION_ARGS, ...(a.needsInput ? [{ name: 'input', description: 'The text the action asks for ({{input}})', required: true }] : [])] })
    }
  }
  return out
}

/** WS-G (TES-207): multi-project credentials get a `project` argument on every prompt (default: the default project). */
export function listPrompts(projects: Project[] = [], actions: ReturnType<typeof actionPrompts> = []) {
  const projectArg = projects.length > 1
    ? [{ name: 'project', description: `Project id (default: ${projects[0].id}). Yours: ${projects.slice(0, 20).map((p) => `${p.id} (${p.name})`).join(', ')}${projects.length > 20 ? ', …' : ''}` }]
    : []
  return [...PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: [...args, ...projectArg] })),
    ...actions.map((a) => ({ ...a, arguments: [...a.arguments, ...projectArg] }))]
}

/** TES-551 (M2): a saved action's prompt: run it with run_ai_action (dry run first), as the action describes. */
function actionPrompt(app: App, project: Project, access: Access, id: string, args: Record<string, string>) {
  if (!moduleEnabled(app, 'ai', project.id)) return null
  const ds = app.admin.dataset(project.id, project.settings.defaultDataset)
  if (!ds || !inDatasetScope(access, ds.name)) return null
  let a: SavedAction
  try { a = getVisible(app, { project, ds: app.dataset(project, ds.name), access }, id) } catch { return null }
  const needsInput = /\{\{\s*input\s*\}\}/.test(a.prompt)
  const missing = [...ACTION_ARGS.filter((x) => x.required).map((x) => x.name), ...(needsInput ? ['input'] : [])].filter((n) => !String(args[n] ?? '').trim())
  if (missing.length) throw new SepareError(400, 'bad_request', `Missing prompt arguments: ${missing.join(', ')}`)
  const call = { id: a.id, documentId: args.documentId, ...(args.locale ? { locale: args.locale } : {}), ...(needsInput ? { input: args.input } : {}) }
  return {
    description: `Saved AI action: ${a.title}`,
    messages: [{ role: 'user', content: { type: 'text', text: `Run the saved AI action "${a.title}" on document ${args.documentId}${args.locale ? ` in ${args.locale}` : ''}.\n\n` +
      `1. Call run_ai_action with ${JSON.stringify({ ...call, dryRun: true })} and show me the proposed change (each field before and after).\n` +
      `2. When I agree, call it again without dryRun: the change goes into the draft; nothing is published.\n\n` +
      `What the action does (written by the people of this project):\n${a.prompt.slice(0, 4000)}` } }],
  }
}

export function getPrompt(app: App, project: Project, access: Access, name: string, args: Record<string, string> = {}) {
  if (name.startsWith(ACTION_PREFIX)) return actionPrompt(app, project, access, name.slice(ACTION_PREFIX.length), args)
  const p = PROMPTS.find((x) => x.name === name)
  if (!p) return null
  const missing = p.arguments.filter((a) => a.required && !String(args[a.name] ?? '').trim()).map((a) => a.name)
  if (missing.length) throw new SepareError(400, 'bad_request', `Missing prompt arguments: ${missing.join(', ')}`)
  const digest = schemaDigest(app.schemas.get(project.id), { ...digestContext(project.settings), comments: moduleEnabled(app, 'workspace.comments', project.id) }, 2500) // TES-521
  const ins = moduleEnabled(app, 'ai', project.id) ? mcpInstructions(app, project, instructionDataset(app, project, access), promptUser(access)).short : '' // TES-551: the project's instructions (M4: and the person's preferences)
  return {
    description: p.description,
    messages: [{ role: 'user', content: { type: 'text', text: `${p.render(args, { app, project, access })}\n\nProject "${project.name}" content model:\n${digest}${ins ? `\n\nInstructions of this project:\n${ins}` : ''}` } }],
  }
}

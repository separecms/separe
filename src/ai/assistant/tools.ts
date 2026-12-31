// 0.37 (A1, TES-373), TES-551: the assistant's tools, defined in the MCP tool registry (src/mcp/registry.ts) with
// `surfaces: ["assistant"]`: the agent runtime (src/ai/runtime/loop.ts) runs them, MCP clients do not list them (they
// have their own query, get_document, search_knowledge, read_page and get_page_tree with other limits; search_documents
// and search_knowledge run the same search as their MCP namesakes, with the same arguments: TES-675). Every tool runs
// with the caller's own Access (dataset scope, read types, private types, write types); reads go through the same
// content service paths as the HTTP API and MCP. Writes are proposals only (stored in ai_proposals, applied or
// discarded by AssistantService.decide): no publish, unpublish or delete tool exists.
import { randomUUID } from 'node:crypto'
import type { Action, Ctx } from '../../content/service.ts'
import { aiExcluded } from '../../agent/actions.ts'
import { can } from '../../auth/permissions.ts'
import { parsePath, getPath } from '../../content/paths.ts'
import { pathTitle } from '../../schema/builtins.ts'
import { documentTitle } from '../../schema/title.ts'
import { baseOf } from '../../lib/names.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { registerToolProvider, ANN, type Tool, type ToolContext, type ToolRunEnv } from '../../mcp/registry.ts'
import { knowledgeSources, pageTree, readPage, searchDocsSections, searchKnowledge, studioPath, DOCS_HITS, KNOWLEDGE_HITS, MAX_KNOWLEDGE_HITS, NOT_FOUND_NOTE, PAGE_TREE_MAX_PAGE_SIZE } from '../knowledge.ts'
import { search, readSearchInput, SORTS, MAX_QUERY_CHARS, MAX_EXPRESSION_CHARS } from '../../search/service.ts' // TES-675
import { ToolOutput } from '../runtime/output.ts'
import { cleanDoc, displayValue, schemaSummary, withReferences } from './prompt.ts'
import { DOCS_DATASET, type Citation, type ProposalView } from './store.ts'
import { buildSchemaProposal, MAX_SCHEMA_OPS, SCHEMA_OPS, withoutImpact, type SchemaCard, type SchemaOp } from '../schema-change.ts'
import { BUILD_FIELD_KINDS, BUILD_KINDS } from '../schema-build.ts'
import { RunStore } from '../runtime/store.ts'
import { proposalStore, type StoredProposal } from '../proposals.ts' // TES-931
import { continuesFrom } from '../runtime/continue.ts' // TES-932
import { READ_RESULT_PAGE } from '../runtime/results.ts'
import { noteMark } from '../runtime/taint.ts'

export const MAX_TOOL_RESULT_CHARS = 12_000
export const MAX_QUERY_ROWS = 50

const str = (description: string, extra: Obj = {}) => ({ type: 'string', description, ...extra })
const obj = (properties: Obj, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const PROPOSE = { ...ANN.write }

/** The runtime env, or 400: these tools only run inside an agent run. */
function envOf(env: ToolRunEnv | undefined): ToolRunEnv {
  if (!env) throw new SepareError(400, 'bad_request', 'This tool belongs to the Studio assistant', { hint: 'Over MCP use query, get_document, search_knowledge, read_page and get_page_tree' })
  return env
}

/** A short, safe summary of tool arguments for the UI and activity (no values longer than 80 characters). */
export function argsSummary(args: Record<string, unknown>): string {
  const parts: string[] = []
  for (const [k, v] of Object.entries(args)) {
    if (k === 'set' || k === 'attributes') { parts.push(`${k}: ${isObj(v) ? Object.keys(v).join(', ') : '…'}`); continue }
    const s = typeof v === 'string' ? v : JSON.stringify(v)
    parts.push(`${k}: ${s.length > 80 ? `${s.slice(0, 80)}…` : s}`)
  }
  return parts.join(' · ').slice(0, 300)
}

/**
 * TES-675: the arguments of the assistant's search_documents: those of the MCP tool (the same names and schemas, a
 * test compares them) that a person's question needs. It searches the open dataset, so there is no `dataset`; site,
 * terms, facets, projection, typos and visibility stay with the endpoint and MCP (each argument is sent to the model
 * on every turn).
 */
const SEARCH_ARGS = ['q', 'perspective', 'types', 'lang', 'filter', 'params', 'updatedFrom', 'updatedTo', 'dateField', 'dateFrom', 'dateTo', 'page', 'pageSize', 'sort', 'order', 'passages'] as const

function searchDocumentsSchema(tc: ToolContext) {
  const languages = tc.project.settings.i18n.languages.map((l) => l.id)
  const strs = (description: string, extra: Obj = {}) => ({ type: 'array', items: { type: 'string', ...extra }, description })
  const int = (description: string, extra: Obj = {}) => ({ type: 'integer', description, ...extra })
  return obj({
    q: str('The words to search for (as a person would type them)', { minLength: 1, maxLength: MAX_QUERY_CHARS }),
    perspective: str('drafts (default: drafts over published) or published', { enum: ['drafts', 'published'] }),
    types: strs('Only these document types'),
    lang: str(`Only documents in this language (${languages.join(', ')})`, { enum: languages }),
    filter: str('A GROQ-lite filter each match must pass, e.g. publishedAt > "2026-01-01" (uses params)', { maxLength: MAX_EXPRESSION_CHARS }),
    params: { type: 'object', description: 'Parameters of filter and projection' },
    updatedFrom: str('Last changed on or after: a date (2026-01-31) or a datetime with a zone'),
    updatedTo: str('Last changed on or before (a date counts its whole day)'),
    dateField: str('A date field for dateFrom/dateTo, e.g. publishedAt, _createdAt', { maxLength: 200 }),
    dateFrom: str('dateField on or after'),
    dateTo: str('dateField on or before'),
    page: int('Page, from 1; pages reach the first 10,000 matches', { minimum: 1 }),
    pageSize: int('Hits per page (default 20, max 100)', { minimum: 1, maximum: 100 }),
    sort: str('relevance (default), updatedAt or title', { enum: [...SORTS] }),
    order: str('desc (default) or asc', { enum: ['asc', 'desc'] }),
    passages: { type: 'boolean', description: 'With passages' }, // TES-763: as the MCP tool's
  }, ['q'])
}

const sv = (v: unknown, n: string) => { if (typeof v !== 'string' || !v.trim()) throw new SepareError(400, 'bad_request', `${n} is required`); return v.trim() }

/** The assistant's tools (the registry builds them per request; the runtime keeps those the caller may use). */
/**
 * 2026-11-24 (assistant tools): the assistant reaches every MCP tool the person may use; the core set is offered on
 * every call, the rest is loaded here (src/ai/assistant/toolsets.ts). The service adds the person's catalog to the
 * description. It changes nothing, so it runs without a card. TES-781: it needs no project (the instance-scope
 * assistant offers it too: src/ai/assistant/instance.ts).
 */
export const LOAD_TOOLS: Tool = {
  surfaces: ['assistant'], module: 'ai', perm: 'content:read', name: 'load_tools', toolset: 'content', title: 'Load tools', group: 'context', annotations: ANN.read, maxResultChars: 6_000,
  description: 'Load more tools into this conversation: toolsets by name (collaboration, pages, data, releases, i18n, forms, media, automations, analytics, admin, …) or single tools by their name, from the list below. ' +
    'They are offered from your next step on and stay loaded for the rest of the conversation. When a question needs a feature whose tools you do not have, load them first; never say a feature does not exist before you checked this list. ' +
    'Load only what the task needs: when too many tools are loaded, the oldest toolsets are dropped.',
  inputSchema: obj({ names: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' }, description: 'Toolset names or tool names, e.g. ["collaboration", "list_redirects"]' } }, ['names']),
  run: (a, _ctx, e) => {
    const ts = envOf(e).toolsets
    if (!ts) throw new SepareError(400, 'bad_request', 'This agent cannot load more tools here', { hint: 'Use the tools you have' })
    const names = Array.isArray(a.names) ? a.names.filter((n: unknown): n is string => typeof n === 'string') : []
    if (!names.length) throw new SepareError(400, 'bad_request', 'names is required', { hint: 'Pass toolset or tool names from the list in this tool\'s description' })
    const r = ts.load(names)
    const out = { loaded: r.added, newTools: r.tools, ...(r.unknown.length ? { unknown: r.unknown, hint: 'Use a toolset or tool name from the list in load_tools\' description' } : {}),
      ...(r.dropped.length ? { unloaded: r.dropped } : {}), ...(r.tooLarge.length ? { tooLarge: r.tooLarge, tooLargeHint: 'This toolset has too many tools to load at once: load the tools you need by their names' } : {}),
      toolsets: r.loaded }
    return new ToolOutput(out, r.added.length ? `Loaded ${r.added.join(', ')} (${r.tools.length} new tool${r.tools.length === 1 ? '' : 's'})` : r.unknown.length ? `Unknown: ${r.unknown.join(', ')}` : 'Nothing new to load')
  },
}

export function assistantTools(tc: ToolContext): Tool[] {
  const { app } = tc
  const base = { surfaces: ['assistant' as const], module: 'ai' as const, group: 'content.read', perm: 'content:read', annotations: ANN.read, maxResultChars: MAX_TOOL_RESULT_CHARS }
  return [
    { ...base, modelOnly: true, name: 'get_schema', toolset: 'content', title: 'Content model', description: 'The content model: every document type you can read with its fields, or one type in full (fields with their options and validation).',
      inputSchema: obj({ type: str('One document type name (optional)') }),
      run: (a, ctx) => {
        if (typeof a.type === 'string' && a.type) {
          const t = app.schemas.get(ctx.project.id).get(a.type)
          if (!t || t.type !== 'document' || t.name.startsWith('separe.') || !can(ctx.access, 'content:read', ctx.ds.name, t.name)) throw new SepareError(404, 'not_found', `Type ${a.type} not found`)
          return new ToolOutput({ name: t.name, title: t.title, singleton: !!t.singleton, fields: t.fields.filter((f) => f.hidden !== true) }, `Type ${t.name}`)
        }
        return new ToolOutput(schemaSummary(app, ctx), 'Content model')
      } },
    { ...base, name: 'query', toolset: 'content', title: 'Query', description: `Run a GROQ-lite query on the open dataset (drafts overlaid on published unless perspective is "published"). Returns at most ${MAX_QUERY_ROWS} rows. Examples: *[_type == "post"] | order(_updatedAt desc)[0...10]{_id, title} · count(*[_type == "post" && !defined(seo.metaDescription)])`,
      inputSchema: obj({ query: str('The GROQ-lite query'), params: { type: 'object', description: 'Query parameters ($name)' }, perspective: str('drafts (default) or published', { enum: ['drafts', 'published'] }) }, ['query']),
      run: (a, ctx, e) => {
        const env = envOf(e)
        const schema = app.schemas.get(ctx.project.id)
        const locale = ctx.project.settings.i18n.defaultLanguage
        const r = app.content.query(ctx, sv(a.query, 'query'), isObj(a.params) ? a.params : {}, a.perspective === 'published' ? 'published' : 'drafts')
        let result = r.result
        let note: string | undefined
        if (Array.isArray(result) && result.length > MAX_QUERY_ROWS) { note = `${result.length} rows; showing the first ${MAX_QUERY_ROWS}`; result = result.slice(0, MAX_QUERY_ROWS) }
        // Rows with an _id are citable (looked up in the caller's own view, so a projection without _type works too).
        const view = app.content.viewFor(ctx, 'drafts')
        for (const d of Array.isArray(result) ? result : [result]) {
          if (!isObj(d) || typeof d._id !== 'string') continue
          const doc = view.byId(d._id.replace(/^drafts\./, ''))
          const t = doc ? schema.get(doc._type) : undefined
          if (doc && t) env.cite({ id: d._id.replace(/^drafts\./, ''), dataset: ctx.ds.name, type: doc._type, title: documentTitle(t, doc, locale) || d._id, path: studioPath(ctx.project.id, ctx.ds.name, doc._type, d._id) })
        }
        return new ToolOutput({ result, ...(note ? { note } : {}) }, Array.isArray(r.result) ? `${r.result.length} row${r.result.length === 1 ? '' : 's'}` : 'Result')
      } },
    { ...base, name: 'get_documents', toolset: 'content', title: 'Documents', description: 'Up to 10 documents by id from the open dataset: the current version (draft over published), status and validation issues.',
      inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Document ids' } }, ['ids']),
      run: (a, ctx, e) => {
        const env = envOf(e)
        const schema = app.schemas.get(ctx.project.id)
        const locale = ctx.project.settings.i18n.defaultLanguage
        const ids = (Array.isArray(a.ids) ? a.ids : []).filter((x: unknown): x is string => typeof x === 'string').slice(0, 10)
        if (!ids.length) throw new SepareError(400, 'bad_request', 'ids is required')
        const out = ids.map((id: string) => {
          try {
            const info = app.content.documentInfo(ctx, id)
            const cur = (info.draft ?? info.published) as Obj
            const t = schema.get(String(cur._type))
            env.cite({ id: info.id, dataset: ctx.ds.name, type: String(cur._type), title: documentTitle(t, cur as never, locale) || info.id, path: studioPath(ctx.project.id, ctx.ds.name, String(cur._type), info.id) })
            return { id: info.id, status: info.status, document: cleanDoc(cur), issues: info.validation.errors.length }
          } catch { return { id, error: 'not_found' } }
        })
        return new ToolOutput(out, `${out.filter((x: Obj) => !('error' in x)).length} of ${ids.length} found`)
      } },
    // TES-675: the search of MCP search_documents (src/mcp/tools/search.ts) with its argument names, on the open dataset;
    // test/ai-search-tools.test.ts compares the two schemas and answers.
    { ...base, name: 'search_documents', toolset: 'content', title: 'Search documents',
      description: 'Full-text search over the open dataset\'s documents, ranked by relevance (titles weigh most). The last word matches as a prefix, the others as whole words, without accents and with English stems; ' +
        'when nothing matches, typos are corrected (matched: "typos", corrections lists them), then words inside words (matched: "substring"). ' +
        'Returns hits { id, type, lang, title, score, highlights: [{ path, snippet with <mark> }] } and the paging fields; `indexing` while the index is being built (results may be incomplete). ' +
        'Use it to find documents by their text; use query for structured filters.',
      inputSchema: searchDocumentsSchema(tc),
      run: (a, ctx, e) => {
        const env = envOf(e)
        const input: Record<string, unknown> = {}
        for (const k of SEARCH_ARGS) if (a[k] !== undefined) input[k === 'lang' ? 'language' : k] = a[k]
        const answer = search(app).search(ctx, readSearchInput({ ...input, perspective: input.perspective ?? 'drafts' }))
        for (const h of answer.hits) env.cite({ id: h.id, dataset: ctx.ds.name, type: h.type, title: h.title || h.id, path: studioPath(ctx.project.id, ctx.ds.name, h.type, h.id) })
        return new ToolOutput(answer, `${answer.total}${answer.capped ? '+' : ''} match${answer.total === 1 ? '' : 'es'}`)
      } },
    { ...base, name: 'search_knowledge', toolset: 'pages', title: 'Search the knowledge base',
      description: 'Search the project knowledge base (its knowledge source datasets and the open dataset) by words, with the engine of search_documents (stems, typos corrected when nothing matches), and the Separe docs. ' +
        'Use it for questions about how things work, policies or facts the content should follow, and how Separe works. Returns hits best first with a plain-text snippet and the page\'s breadcrumb (score compares hits of one dataset only), ' +
        'docs sections (read one with read_docs { path, anchor }) and found: false when nothing matched. Read a hit in full with read_page.',
      inputSchema: obj({ q: str('The words to search for (as a person would type them)', { minLength: 1, maxLength: MAX_QUERY_CHARS }), limit: { type: 'integer', minimum: 1, maximum: MAX_KNOWLEDGE_HITS, description: `Hits to return (default ${KNOWLEDGE_HITS})` },
        docs: { type: 'boolean', description: `false: leave out the Separe docs (default: up to ${DOCS_HITS} sections)` } }, ['q']),
      run: (a, ctx, e) => {
        const env = envOf(e)
        const q = sv(a.q, 'q')
        const { hits, indexing } = searchKnowledge(app, ctx.access, q, { sources: knowledgeSources(env.knowledge, [ctx.ds.name]), limit: typeof a.limit === 'number' ? a.limit : undefined })
        for (const h of hits) env.cite({ id: h.id, dataset: h.dataset, type: h.type, title: h.title, path: h.path, ...(h.breadcrumb.length ? { breadcrumb: h.breadcrumb } : {}) })
        // TES-770: the Separe docs answer "how does Separe …" next to the project's own pages; cited as docs:<path>.
        const docs = a.docs === false ? [] : searchDocsSections(q)
        for (const d of docs) env.cite({ id: d.path, dataset: DOCS_DATASET, type: 'separe.docs', title: d.title, path: d.path })
        const found = hits.length + docs.length > 0
        return new ToolOutput({ hits: hits.map(({ path: _p, ...h }) => h), ...(docs.length ? { docs } : {}), found, ...(found ? {} : { note: NOT_FOUND_NOTE }), ...(indexing ? { indexing } : {}) },
          `${hits.length} match${hits.length === 1 ? '' : 'es'}${docs.length ? ` · ${docs.length} in the docs` : ''}`)
      } },
    ...(['read_page', 'list_child_pages'] as const).map((name): Tool => ({ ...base, name, toolset: 'pages', title: name === 'read_page' ? 'Read a page' : 'Child pages',
      description: name === 'read_page' ? 'Read one page or document in full as text, with its breadcrumb (ancestors) and child pages.' : 'The child pages of a page (pages whose parent is it), or the top-level pages of a dataset when id is left out.',
      inputSchema: name === 'read_page' ? obj({ id: str('Document id'), dataset: str('Dataset (default: the open dataset; or a knowledge source dataset)') }, ['id'])
        : obj({ id: str('Parent page id (optional)'), dataset: str('Dataset (default: the open dataset)') }),
      run: (a, ctx, e) => {
        const env = envOf(e)
        const dataset = typeof a.dataset === 'string' && a.dataset ? a.dataset : ctx.ds.name
        const allowed = new Set([ctx.ds.name, ...env.knowledge.map((x) => x.dataset)])
        if (!allowed.has(dataset)) throw new SepareError(403, 'forbidden', `Dataset ${dataset} is not the open dataset or a knowledge source`, { hint: `Use one of: ${[...allowed].join(', ')}` })
        if (name === 'read_page') {
          const p = readPage(app, ctx.access, { id: sv(a.id, 'id'), dataset })
          env.cite({ id: p.id, dataset: p.dataset, type: p.type, title: p.title, path: p.path, ...(p.breadcrumb.length ? { breadcrumb: p.breadcrumb } : {}) })
          const { path: _p, ...rest } = p
          return new ToolOutput(rest, p.title)
        }
        const t = pageTree(app, ctx.access, { dataset, rootId: typeof a.id === 'string' && a.id ? a.id : null, pageSize: PAGE_TREE_MAX_PAGE_SIZE })
        const crumb = t.root ? [...t.root.ancestors.map((x) => x.title), t.root.title] : []
        for (const p of t.pages) env.cite({ id: p.id, dataset: p.dataset, type: p.type, title: p.title, path: p.path, ...(crumb.length ? { breadcrumb: crumb } : {}) })
        return new ToolOutput({ parent: t.root ? { id: t.root.id, title: t.root.title } : null, pages: t.pages.map(({ path: _p, ...p }) => p) }, `${t.pages.length} page${t.pages.length === 1 ? '' : 's'}`)
      } })),
    { ...base, surfaces: ['assistant', 'agent_run'], name: 'propose_edit', toolset: 'content', title: 'Propose an edit', group: 'content.write', perm: 'content:write', annotations: PROPOSE, proposes: true,
      description: 'Propose changes to fields of an existing document. The person reviews the diff and applies it to the draft or discards it; nothing is written until then. ' +
        'set: { "<path>": value } with paths like "title", "seo.metaDescription", "title.en" (localized), "body" (Portable Text accepts a Markdown string). unset: paths to clear. Put every change to a document in one proposal: a newer one replaces the undecided one before it.',
      inputSchema: obj({ documentId: str('The document id'), set: { type: 'object', description: 'Field path → new value' }, unset: { type: 'array', items: { type: 'string' } }, summary: str('One sentence: what this proposal changes and why') }, ['documentId', 'summary']),
      run: (a, ctx, e) => propose(tc, ctx, envOf(e), 'propose_edit', a) },
    { ...base, surfaces: ['assistant', 'agent_run'], name: 'propose_create', toolset: 'content', title: 'Propose a document', group: 'content.write', perm: 'content:write', annotations: PROPOSE, proposes: true,
      description: 'Propose a new draft document. The person reviews it and creates the draft or discards it. attributes follow the type\'s fields (Portable Text accepts Markdown; references accept a plain id, also the documentId of a document you proposed before). To correct a proposal that still waits, pass replaces with all fields again.',
      inputSchema: obj({ type: str('Document type'), attributes: { type: 'object', description: 'Field values' }, summary: str('One sentence: what this document is'), replaces: str('The proposalId this one corrects') }, ['type', 'attributes', 'summary']),
      run: (a, ctx, e) => propose(tc, ctx, envOf(e), 'propose_create', a) },
    // TES-456: a schema change as a proposal. Whoever may propose edits may propose one (the card says who can apply
    // it); the server builds it on the stored schema, so the model never writes the schema.
    { ...base, surfaces: ['assistant', 'agent_run'], modelOnly: true, name: 'propose_schema_change', toolset: 'schema', title: 'Propose a schema change', group: 'schema', perm: 'content:write', annotations: PROPOSE, proposes: true,
      description: 'Propose a change to the content model: new types and taxonomies, their fields, and changes to stored ones. Everything one task needs goes into one proposal: a field may point at a type the same proposal makes, in any order. The server builds it on the schema as stored and shows the person a card: what changes in plain words, the documents it affects and the server\'s check. ' +
        'Nothing changes until a person with schema:write applies it (on a schema managed in code they copy the code and deploy), unless the status says it is applied already. Read a stored type with get_schema first. ' +
        'changes: add_type { type, title, description?, kind?, maxDepth?, private?, translation?, dates?, featuredImage?, fields: [field] } (kind: standard, a collection; singleton, one document; tree, pages that nest; notion, pages with an icon, a cover and a document body. private: true, never given to the website. translation: field, a value per language in its texts; document, a document per language. dates: true, publishing dates. featuredImage: true, one image that stands for the document) · ' +
        'add_group { type, title, description?, translation?, fields } (a reusable group of fields: a part several types share, or a section of a page builder) · ' +
        'add_taxonomy { type, title, description?, hierarchical?, maxDepth?, fields?, terms? } (a term has a title, slug, code, description, parent and order already; each of terms: { title, slug?, children?: terms below it }; connect it with an add_field of kind taxonomy) · update_type { type, title?, description? } · add_field { type, path?: parent ("" for the type, "seo" for a group, "steps[]" for list items), field } · ' +
        'update_field { type, path, title?, description?, required?, options?: the full new list of choices, validation?: { min, max, length, regex, unique, integer } (null removes one), kind?: a new kind (changes stored values), targets?: reference types } · ' +
        'remove_field { type, path } · rename_field { type, path, to } (values move to the new name; never remove + add). ' +
        `field: { title, name (camelCase), kind (${BUILD_FIELD_KINDS.join(', ')}), description, required, options (select, multiSelect), to (reference, references: type names; taxonomy, group: one name, or seo for the SEO plugin's fields; sections, a page builder: the names of its groups), fields (object, list) }.`,
      inputSchema: obj({
        summary: str('One sentence: what the change does and why'),
        changes: { type: 'array', minItems: 1, maxItems: MAX_SCHEMA_OPS, description: 'The operations, applied in order', items: { type: 'object', required: ['op', 'type'], properties: {
          op: { type: 'string', enum: [...SCHEMA_OPS] }, type: str('The type name'), path: str('The field path, or for add_field the parent path'),
          field: { type: 'object', description: 'add_field: { title, name, kind, description, required, options, to, fields }' },
          fields: { type: 'array', items: { type: 'object' }, description: 'add_type, add_group, add_taxonomy: its fields' },
          hierarchical: { type: 'boolean', description: 'add_taxonomy: terms nest' }, maxDepth: { type: 'integer', minimum: 1, maximum: 20, description: 'How deep terms or pages nest' },
          private: { type: 'boolean' }, translation: { type: 'string', enum: ['none', 'field', 'document'] }, dates: { type: 'boolean' }, featuredImage: { type: 'boolean' },
          terms: { type: 'array', items: { type: 'object' }, description: 'add_taxonomy: the first terms, written when the change is applied' },
          title: str('add_type, add_group, add_taxonomy, update_type, update_field: the title'), description: str('The description ("" removes it)'), required: { type: 'boolean' },
          options: { type: 'array', items: { type: 'string' }, description: 'update_field: every choice of a select or multi-select' },
          validation: { type: 'object', description: 'update_field: plain rules to set (null removes one)' },
          kind: str(`add_type: ${BUILD_KINDS.join(', ')}; update_field: a new kind`), targets: { type: 'array', items: { type: 'string' }, description: 'update_field: the types a reference points at' }, to: str('rename_field: the new name'),
        } } },
      }, ['summary', 'changes']),
      run: (a, ctx, e) => proposeSchema(tc, ctx, envOf(e), a) },
    LOAD_TOOLS,
    // TES-551 (M3, design §9.3): a result over its tool's limit is stored whole as a run artifact; the model got its
    // head and the ref, and reads the rest here in pages. Only the run that stored it reads it, or a later turn of the
    // same person's same conversation (the head with the ref is in its history); to anyone else the ref does not exist.
    { ...base, surfaces: ['assistant', 'agent_run'], name: 'read_result', toolset: 'content', title: 'Read a stored result', group: 'context', annotations: ANN.read, maxResultChars: READ_RESULT_PAGE + 600,
      description: `Read a tool result that was too long to show in full: its ref ("res_…") is in the shortened result. Returns up to ${READ_RESULT_PAGE} characters from offset, and the next offset while there is more. Ask the original tool for less (a narrower query, a projection) when you need only part of it.`,
      inputSchema: obj({ ref: str('The stored result (res_…)'), offset: { type: 'integer', minimum: 0, description: 'Character to start at (default 0)' } }, ['ref']),
      run: (a, ctx, e) => {
        const env = envOf(e)
        const text = readStoredResult(app, ctx, env, sv(a.ref, 'ref'), a.offset)
        return new ToolOutput(text.text, text.summary)
      } },
  ]
}

/**
 * TES-551 (M3): one page of a stored result, for the run that may read it: the run that stored it, or a run of the same
 * conversation by the same person (an assistant thread), or a run that goes on with it. 404 result_not_found otherwise, the same as for a ref that
 * does not exist.
 */
export function readStoredResult(app: ToolContext['app'], ctx: Ctx, env: ToolRunEnv, ref: string, offset: unknown): { text: string; summary: string } {
  const runs = new RunStore(app.admin.db)
  const notFound = () => new SepareError(404, 'result_not_found', `No stored result ${ref} in this run`, { hint: 'Use the ref of a shortened result of this run, or call the original tool again' })
  const art = /^res_[A-Za-z0-9]+$/.test(ref) ? runs.artifact(ref) : null
  const own = runs.get(env.runId)
  const of = art ? runs.get(art.runId) : null
  if (!art || !own || !of || art.projectId !== ctx.project.id || of.projectId !== own.projectId) throw notFound()
  const sameRun = continuesFrom(runs, own, of) // TES-932: a continued run reads what the run it goes on with stored
  const sameThread = !!own.threadId && of.threadId === own.threadId && own.starter === of.starter && !!own.userId && own.userId === of.userId
  if (!sameRun && !sameThread) throw notFound()
  // TES-551 (M3, security review): a stored result that was untrusted taints its reader too (the read tracker).
  if (art.taint) noteMark(art.taint)
  if (offset !== undefined && (!Number.isInteger(offset) || (offset as number) < 0)) throw new SepareError(400, 'bad_request', 'offset must be a whole number from 0', { hint: 'Start at 0 and use the next offset the previous page returned' })
  const from = Math.min((offset as number | undefined) ?? 0, art.chars)
  const page = art.content.slice(from, from + READ_RESULT_PAGE)
  const next = from + page.length < art.chars ? from + page.length : null
  const head = `[${art.id}: the result of ${art.tool}, characters ${from}–${from + page.length} of ${art.chars}${next === null ? ', the end' : `; next offset ${next}`}]`
  return { text: `${head}\n${page}`, summary: `${art.tool} result, ${from}–${from + page.length} of ${art.chars}` }
}
export const registerAssistantTools = () => registerToolProvider(assistantTools)

/** The status of a proposal that waits although the conversation says Do it. */
const waits = (why: string) => `proposed: waiting for the person to apply it or dismiss it. ${why}`

/** The card of a schema change as a proposal shows it: its title, the generic change list (Tasks, activity) and the schema card. */
export function schemaProposalView(card: SchemaCard, summary: string, dataset: string): Omit<ProposalView, 'id' | 'status'> {
  const first = card.types[0]
  const title = card.types.length === 1 ? `${first.created ? 'New type' : 'Schema'}: ${first.title}` : `Schema: ${card.types.map((t) => t.title).join(', ')}`
  // One line per field change and rename.
  const changes = card.types.flatMap((t) => [
    ...t.renames.map((r) => ({ path: `${t.name}.${r.from}`, label: r.label, before: r.from, after: `Renamed to ${r.to}` })),
    ...t.changes.map((c) => ({ path: c.path, label: c.label, before: c.before ?? null, after: c.after ?? c.text })),
  ])
  return { documentId: `schema:${first.name}`, dataset, type: first.name, typeTitle: first.title, title, created: card.types.some((t) => t.created),
    changes, summary, valid: !card.problems.length, errors: card.problems.length, kind: 'schema', schema: card }
}

/** TES-456: build a schema change (src/ai/schema-change.ts) and store it as a proposal of the turn or run. */
async function proposeSchema(tc: ToolContext, ctx: Ctx, env: ToolRunEnv, a: Record<string, unknown>): Promise<ToolOutput> {
  const summary = typeof a.summary === 'string' ? a.summary.trim().slice(0, 300) : ''
  const { plan, card } = await buildSchemaProposal(tc.app, ctx.access, { ops: (Array.isArray(a.changes) ? a.changes : []) as SchemaOp[] })
  const shown = schemaProposalView(card, summary, ctx.ds.name)
  const made = env.propose({ documentId: shown.documentId, actions: [], idempotencyKey: env.idempotencyKey, schema: plan, view: shown })
  const view = await env.settle?.(made.id) ?? made // TES-945
  const stored = proposalStore(tc.app.admin.db).get(view.id)
  const replaced = stored ? proposalStore(tc.app.admin.db).replacedBy(stored).length : 0
  const lines = card.types.flatMap((t) => [...t.renames.map((r) => `${t.name}.${r.from}: renamed to ${r.to}`), ...t.changes.map((c) => `${c.path}: ${c.text}${c.destructive ? ' (destructive)' : ''}`)])
  return new ToolOutput({
    proposalId: view.id,
    status: view.auto ? 'applied: the content model is saved (the person said Do it). Go on with the task' : view.asks && card.owner !== 'code' && card.apply.can ? waits(view.asks.text) : card.owner === 'code' ? 'proposed: the schema is managed in code; the person copies the code and deploys it' : card.apply.can ? 'proposed: waiting for the person to apply it or dismiss it' : `proposed: this person cannot apply it. ${card.apply.who}`,
    valid: !card.problems.some((p) => !p.data), ...(card.problems.some((p) => !p.data) ? { problems: card.problems.filter((p) => !p.data).slice(0, 8).map((p) => `${p.path}: ${p.message}`) } : {}),
    ...(replaced ? { replaced: 'This replaced your earlier undecided proposal that makes the same type. Only this one counts: propose again if it leaves out a change of the earlier one that is still wanted' } : {}),
    // TES-456 review: the model gets the diff and the check only, never what documents hold (counts, ids, what would fail).
    changes: lines.slice(0, 30), inWords: withoutImpact(card).words, destructive: card.destructive,
    ...(view.outcome?.terms.length ? { terms: view.outcome.terms } : {}),
  }, `${shown.title} (${lines.length} change${lines.length === 1 ? '' : 's'})`)
}

async function propose(tc: ToolContext, ctx: Ctx, env: ToolRunEnv, name: string, a: Record<string, unknown>): Promise<ToolOutput> {
  const { app } = tc
  if (!env.canPropose) throw new SepareError(403, 'forbidden', 'This person may not write in this dataset', { hint: 'Explain the change instead of proposing it' })
  const schema = app.schemas.get(ctx.project.id)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const summary = typeof a.summary === 'string' ? a.summary.slice(0, 300) : ''
  let action: Action, type, current: Obj | null = null, docId: string, created: boolean
  const set: Obj = {}
  const unset: string[] = []
  if (name === 'propose_edit') {
    if (typeof a.documentId !== 'string' || !a.documentId) throw new SepareError(400, 'bad_request', 'documentId is required')
    const info = app.content.documentInfo(ctx, a.documentId)
    current = (info.draft ?? info.published) as Obj
    type = schema.get(String(current._type))
    docId = info.id
    created = false
    for (const [k, v] of Object.entries(isObj(a.set) ? a.set : {})) if (!k.startsWith('_')) set[k] = v
    for (const p of Array.isArray(a.unset) ? a.unset : []) if (typeof p === 'string' && !p.startsWith('_')) unset.push(p)
    if (!Object.keys(set).length && !unset.length) throw new SepareError(400, 'bad_request', 'Nothing to change: pass set and/or unset')
    action = { actionType: 'edit', id: docId, patch: { ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } }
  } else {
    type = schema.get(String(a.type ?? ''))
    if (!type || type.type !== 'document' || type.name.startsWith('separe.')) throw new SepareError(422, 'unknown_type', `"${String(a.type)}" is not a document type`, { hint: `Document types: ${schema.documentTypes().filter((t) => !t.name.startsWith('separe.')).map((t) => t.name).join(', ')}` })
    for (const [k, v] of Object.entries(isObj(a.attributes) ? a.attributes : {})) if (!k.startsWith('_')) set[k] = v
    docId = type.singleton ? type.name : (earlierCreate(app, env, ctx.ds.name, type.name, set, a.replaces) ?? randomUUID())
    created = true
    action = { actionType: 'create', type: type.name, id: docId, attributes: set }
  }
  if (!type) throw new SepareError(422, 'unknown_type', 'The document has no schema type')
  if (aiExcluded(type as { options?: Record<string, unknown> })) throw new SepareError(422, 'ai_excluded', `AI is turned off for ${type.name} documents (options.aiAssist.exclude)`)
  if (!can(ctx.access, 'content:write', ctx.ds.name, type.name)) throw new SepareError(403, 'type_not_allowed', `This person may not write "${type.name}" documents`)
  const dry = app.content.actions(ctx, [action], { dryRun: true, strict: false, agent: env.tag })
  const v = dry.validation[0] ?? { valid: true, errors: [], warnings: [] }
  const written = dry.documents?.find((d) => baseOf(d._id) === docId) as Obj | undefined
  const label = (path: string) => pathTitle(schema, type!.fields, path)
  const changes = [
    ...Object.entries(set).map(([path, after]) => ({ path, label: label(path), before: displayValue(current ? safeGet(current, path) : undefined) ?? null, after: displayValue(written ? withReferences(after, safeGet(written, path)) : after) })),
    ...unset.map((path) => ({ path, label: label(path), before: displayValue(current ? safeGet(current, path) : undefined) ?? null, after: null })),
  ]
  const title = current ? documentTitle(type, current as never, locale) : typeof set.title === 'string' ? set.title : isObj(set.title) && typeof set.title[locale] === 'string' ? String(set.title[locale]) : ''
  const made = env.propose({ documentId: docId, actions: [action], idempotencyKey: env.idempotencyKey, view: { documentId: docId, dataset: ctx.ds.name, type: type.name, typeTitle: type.title ?? type.name,
    title: title || (created ? `New ${type.title ?? type.name}` : docId), created, changes, summary, valid: v.valid, errors: v.errors.length } })
  const view = await env.settle?.(made.id) ?? made // TES-945: applied at once when the person said Do it
  if (!created) env.cite({ id: docId, dataset: ctx.ds.name, type: type.name, title: title || docId, path: studioPath(ctx.project.id, ctx.ds.name, type.name, docId) } satisfies Citation)
  // TES-931: the older proposal is closed; the model hears what only that one changed, so nothing gets lost.
  const stored = proposalStore(app.admin.db).get(view.id)
  const lost = stored ? [...new Set(proposalStore(app.admin.db).replacedBy(stored).flatMap(pathsOf))].filter((p) => !changes.some((c) => c.path === p)) : null
  const replaced = stored && proposalStore(app.admin.db).replacedBy(stored).length ? `This replaced your earlier undecided proposal for the document.${lost?.length ? ` Only that one changed ${lost.join(', ')}: propose again with every change if they are still wanted.` : ''}` : null
  const status = view.auto ? 'applied: the draft is saved (the person said Do it). Go on with the task' : view.asks ? waits(view.asks.text) : 'proposed: waiting for the person to apply it to the draft or discard it'
  return new ToolOutput({ proposalId: view.id, status, documentId: view.documentId, valid: v.valid, ...(replaced ? { replaced } : {}),
    ...(v.errors.length ? { validationErrors: (v.errors as { path: string; message: string }[]).slice(0, 8).map((e) => `${e.path}: ${e.message}`) } : {}) },
  `${created ? 'New' : 'Edit'} ${type.name}${changes.length ? ` (${changes.length} field${changes.length === 1 ? '' : 's'})` : ''}`)
}

/** The fields a stored proposal shows on its card. */
const pathsOf = (p: StoredProposal): string[] => {
  const a = p.actions[0] as unknown as { patch?: { set?: Obj; unset?: string[] }; attributes?: Obj } | undefined
  return a?.attributes ? Object.keys(a.attributes) : [...Object.keys(a?.patch?.set ?? {}), ...(a?.patch?.unset ?? [])]
}
/**
 * TES-931: the document id of an undecided proposal for the same new document, in the same conversation or run: the one
 * the model says it corrects (`replaces`), else one of the same type with the same title. The corrected proposal takes
 * its id, so it replaces it as a newer proposal for the same document does.
 */
function earlierCreate(app: ToolContext['app'], env: ToolRunEnv, dataset: string, type: string, attributes: Obj, replaces: unknown): string | null {
  const run = new RunStore(app.admin.db).get(env.runId)
  const scope = env.surface === 'assistant' ? (run?.threadId ? { conversationId: run.threadId } : null) : { runId: env.runId }
  if (!scope) return null
  const key = (o: Obj | undefined) => { const t = o?.title ?? o?.name; return t === undefined || t === '' ? null : JSON.stringify(t).toLowerCase() }
  const created = proposalStore(app.admin.db).undecided(scope).filter((p) => { const a = p.actions[0] as unknown as Obj | undefined; return p.dataset === dataset && a?.actionType === 'create' && a.type === type })
  const attrs = (p: StoredProposal) => (p.actions[0] as unknown as { attributes?: Obj }).attributes
  return (created.find((p) => p.id === replaces) ?? created.find((p) => key(attributes) !== null && key(attrs(p)) === key(attributes)))?.documentId ?? null
}

function safeGet(doc: Obj, path: string): unknown {
  try { return getPath(doc, parsePath(path)) } catch { return undefined }
}

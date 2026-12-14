// TES-432: full-text search for agents: search_documents (the engine of GET/POST /p/:pid/v1/search/:dataset, with the
// agent's own access) and refresh_search_index (POST /v1/projects/:pid/search/reindex, admins: starts the rebuild and
// answers with the status; 0.121: the status alone is GET /v1/projects/:pid/search/status, through call_api).
import { registerToolProvider, registerGlobalToolProvider, toolHelpers, ANN, type Tool, type GlobalTool, type ToolContext } from '../registry.ts'
import { knowledgeSources, searchDocsSections, searchKnowledge, MAX_KNOWLEDGE_HITS, NOT_FOUND_NOTE } from '../../ai/knowledge.ts'
import { projectAiSettings } from '../../ai/access.ts'
import { limitsReads, scopeReads, type Access } from '../../auth/permissions.ts'
import { privateTypes } from '../../content/visibility.ts'
import { SepareError } from '../../lib/errors.ts'
import type { Ctx } from '../../content/types.ts'
import type { App } from '../../server/context.ts'
import type { Project } from '../../store/types.ts'
import { apiTool, str, strs, int, bool } from './_api.ts'
import { search, readSearchInput, SORTS, MAX_QUERY_CHARS, MAX_EXPRESSION_CHARS } from '../../search/service.ts'
import { FACETS } from '../../search/engine.ts'
import { passages, PASSAGE_LIMITS } from '../../knowledge/passages.ts' // TES-763
import { readEverywhereInput, searchEverywhere, GROUP_SIZE, MAX_GROUP_SIZE, MAX_TARGETS } from '../../search/everywhere.ts' // TES-664

const { obj, dataset } = toolHelpers

/** TES-664: the date range arguments of both search tools. */
const DATE_PROPS = {
  updatedFrom: str('Last changed on or after: a date (2026-01-31) or a datetime with a zone'),
  updatedTo: str('Last changed on or before (a date counts its whole day)'),
  dateField: str('A date field for dateFrom/dateTo, e.g. publishedAt, _createdAt', { maxLength: 200 }),
  dateFrom: str('dateField on or after'),
  dateTo: str('dateField on or before'),
}

/** TES-763: search_documents { files: true }, the text of the dataset's files (exact words; files not read yet are queued). */
function fileSearch(tc: ToolContext, ctx: Ctx, a: Record<string, unknown>) {
  const extra = Object.keys(a).filter((k) => !['q', 'dataset', 'pageSize', 'files'].includes(k) && a[k] !== undefined)
  if (extra.length) throw new SepareError(400, 'bad_request', `files: true takes q, dataset and pageSize (got ${extra.join(', ')})`, { details: { unexpected: extra }, hint: 'Leave files out to search documents with filters, facets and paging' })
  const { hits, pending } = passages(tc.app).searchFiles(ctx, String(a.q), { limit: typeof a.pageSize === 'number' ? Math.min(a.pageSize, PASSAGE_LIMITS.hits) : undefined })
  return { query: String(a.q), hits, found: hits.length > 0, ...(pending ? { pending, note: `${pending} file${pending === 1 ? ' is' : 's are'} still being read: ask again in a moment for every match` } : {}),
    ...(hits.length ? {} : { hint: 'File text matches exact words (the last one as a prefix). Try other or fewer words, or search the documents without files' }) }
}

/** Arguments the knowledge search takes; the others belong to the dataset search. */
const KNOWLEDGE_ARGS = new Set(['q', 'dataset', 'types', 'pageSize', 'knowledge', 'docs'])

/**
 * DUP-4 (0.121): search_documents { knowledge: true }, the project's knowledge sources (Settings › AI › Knowledge; the
 * default dataset when none are set, or only `dataset`), each searched with the caller's own access and merged by rank.
 */
function knowledgeSearch(tc: ToolContext, ctx: Ctx, a: Record<string, unknown>) {
  const { app, project } = tc
  const extra = Object.keys(a).filter((k) => !KNOWLEDGE_ARGS.has(k) && a[k] !== undefined)
  if (extra.length) throw new SepareError(400, 'bad_request', `knowledge: true takes q, dataset, types, pageSize and docs (got ${extra.join(', ')})`, { details: { unexpected: extra }, hint: 'Leave knowledge out to search one dataset with filters, facets and paging' })
  const types = Array.isArray(a.types) ? a.types as string[] : undefined
  const configured = projectAiSettings(app, project.id).knowledge.sources
  const sources = typeof a.dataset === 'string' && a.dataset ? [{ dataset: ctx.ds.name }] : configured.length ? knowledgeSources(configured) : [{ dataset: ctx.ds.name }]
  const { hits, indexing } = searchKnowledge(app, ctx.access, String(a.q), { sources, types, limit: typeof a.pageSize === 'number' ? Math.min(a.pageSize, MAX_KNOWLEDGE_HITS) : undefined })
  const studio = (path: string) => `${app.config.publicUrl}/admin${path}`
  // TES-770: docs: true adds the Separe docs (sections to read with read_docs), for questions about how Separe works.
  const docs = a.docs === true ? searchDocsSections(String(a.q)).map((d) => ({ ...d, uri: `separe://docs/${d.path}${d.anchor ? `#${d.anchor}` : ''}` })) : null
  const found = hits.length + (docs?.length ?? 0) > 0
  return {
    sources: [...sources.map((s) => s.dataset), ...(docs ? ['docs'] : [])],
    hits: hits.map(({ path, ...h }) => ({ ...h, studioUrl: studio(path) })),
    ...(docs ? { docs } : {}),
    found,
    ...(indexing ? { indexing } : {}),
    ...(found ? {} : { note: NOT_FOUND_NOTE, hint: 'Nothing matched, typos and words inside words included. Try other or fewer words, or browse with get_page_tree.', ...ungrantedHint(app, project, ctx.access, types?.length ? types : configured.flatMap((x) => x.types ?? [])) }),
  }
}

/**
 * TES-453: private types this credential was not granted (they never show in its results), named in the hint of an
 * empty answer, so an agent asks for the grant instead of concluding the knowledge base is empty.
 */
export function ungrantedHint(app: App, project: Project, access: Access, only?: string[]): Record<string, string> {
  if (!limitsReads(access)) return {}
  const schema = app.schemas.get(project.id)
  const names = [...privateTypes(schema)].filter((t) => !app.content.canReadType({ access, project }, t, 'private') && (!only?.length || only.includes(t)) && scopeReads(access, t))
  return names.length ? { hint: `${names.join(', ')} ${names.length === 1 ? 'is a private type' : 'are private types'} this credential may not read, so ${names.length === 1 ? 'its' : 'their'} pages never show. ` +
    'Ask a project admin to grant it: project tokens under Settings › API › Tokens (types.read, MCP update_token), OAuth connections under Settings › API › Connections, personal agent tokens under Account › Connections (Read private data).' } : {}
}

registerToolProvider((tc): Tool[] => {
  const { app, project } = tc
  const languages = project.settings.i18n.languages.map((l) => l.id)
  const sites = (project.settings.sites ?? []).map((s) => s.id)
  return [
    {
      name: 'search_documents', toolset: 'content', title: 'Search documents', group: 'content.read', annotations: { title: 'Search documents', ...ANN.read },
      description: 'Full-text search over the dataset\'s documents you may read, ranked by relevance (titles weigh most; options.search sets field weights). ' +
        'The last word matches as a prefix, the others as whole words, without accents, with English stems; when nothing matches, typos are corrected ' +
        '(matched: "typos"), then words inside words (matched: "substring"). Returns hits { id, type, lang, title, score, highlights: [{ path, snippet with <mark> }] }, paging and, on request, facets; ' +
        '`indexing` while the index catches up. Structured filters: query. Form submissions: list_submissions. ' +
        'knowledge: true searches the AI knowledge sources (or dataset) instead: hits with snippet, breadcrumb and studioUrl (pageSize at most 25). ' +
        'passages: true gives each hit the passage that matched { key, path, heading, rev, snippet, text } (cite it; get_passages reads it again). files: true searches the text of the dataset\'s uploaded files (PDF, DOCX, HTML, Markdown, text) instead: hits { id, title, mimeType, passage { key, page, snippet } } by exact words, `pending` files are still being read.',
      inputSchema: obj({
        q: str('The words to search for (as a person would type them)', { minLength: 1, maxLength: MAX_QUERY_CHARS }),
        dataset,
        perspective: str('drafts (default: drafts over published) or published', { enum: ['drafts', 'published'] }),
        visibility: str('public: only public, published documents', { enum: ['public'] }),
        types: strs('Only these document types'),
        lang: str(`Only documents in this language (${languages.join(', ')})`, { enum: languages }),
        ...(sites.length ? { site: str('Only documents of this site (documents that are not site scoped belong to every site)', { enum: sites }) } : {}),
        terms: strs('Only documents referencing all these taxonomy term ids'),
        filter: str('A GROQ-lite filter each match must pass, e.g. publishedAt > "2026-01-01" (uses params)', { maxLength: MAX_EXPRESSION_CHARS }),
        projection: str('A GROQ-lite projection of each hit\'s document, e.g. {_id, title, "slug": slug.current}', { maxLength: MAX_EXPRESSION_CHARS }),
        params: { type: 'object', description: 'Parameters of filter and projection' },
        facets: strs(`Counts per value of: ${FACETS.join(', ')}`, { enum: FACETS }),
        typos: bool('false: no typo corrections'),
        ...DATE_PROPS,
        page: int('Page, from 1; pages reach the first 10,000 matches', { minimum: 1 }),
        pageSize: int('Hits per page (default 20, max 100)', { minimum: 1, maximum: 100 }),
        sort: str('relevance (default), updatedAt or title', { enum: [...SORTS] }),
        order: str('desc (default) or asc', { enum: ['asc', 'desc'] }),
        knowledge: bool('Search the knowledge sources'),
        docs: bool('With knowledge: also the Separe docs'),
        passages: bool('Each hit with the passage that matched'),
        files: bool('Search the text of uploaded files instead'),
      }, ['q']),
      run: (a, ctx) => {
        const { dataset: _ds, knowledge, lang, ...rest } = a as Record<string, unknown>
        if (knowledge === true) return knowledgeSearch(tc, ctx, a)
        if (rest.files === true) return fileSearch(tc, ctx, a)
        delete rest.files
        if (rest.docs !== undefined) throw new SepareError(400, 'bad_request', 'docs belongs to the knowledge search', { hint: 'Pass knowledge: true with docs: true, or search_docs for the docs alone' })
        return search(app).search(ctx, readSearchInput({ ...rest, language: lang, perspective: rest.perspective ?? (rest.visibility === 'public' ? 'published' : 'drafts') }))
      },
    },
    apiTool(tc, {
      name: 'refresh_search_index', toolset: 'admin', title: 'Rebuild the search index', group: 'admin', perm: 'admin', ann: 'update',
      description: 'Start rebuilding the search index of one dataset (or of every dataset of the project) from its documents, in place: searches keep finding every document meanwhile. Rarely needed: every write updates the index, ' +
        'and a schema change that affects search rebuilds it by itself. Use it after restoring a database by hand, or when search results look stale. Returns at once with the status of every index (state, progress); call_api GET /v1/projects/<project>/search/status reads it again.',
      props: { dataset: str('The dataset to rebuild (default: every dataset of the project)') },
      call: (a, pid) => ({ method: 'POST', path: `/v1/projects/${pid}/search/reindex`, body: a.dataset ? { dataset: a.dataset } : {} }),
    }),
  ]
})

// TES-664: one search of every project and dataset this credential may read (POST /v1/search for HTTP callers).
registerGlobalToolProvider(({ credential: cred, app }): GlobalTool[] => [{
  name: 'search_everywhere', toolset: 'content', title: 'Search every project', group: 'content.read', annotations: { title: 'Search every project', ...ANN.read },
  description: `Full-text search over every project and dataset this credential may read, with its own access in each (the same rules and ranking as search_documents). ` +
    `Returns groups { project: { id, name }, dataset, total, matched, hits } best first (scores of different projects do not compare, so hits stay grouped), the total, how many datasets were searched, ` +
    `the ones skipped with the reason, and \`truncated\` when more than ${MAX_TARGETS} datasets are in reach (then pass projects or datasets). ` +
    'Use it to find where something is when you do not know the project; use search_documents to page through one dataset, with facets, sites and terms.',
  inputSchema: obj({
    q: str('The words to search for (as a person would type them)', { minLength: 1, maxLength: MAX_QUERY_CHARS }),
    projects: strs('Only these project ids (list_projects lists them)'),
    datasets: strs('Only datasets with these names (e.g. production)'),
    types: strs('Only these document types'),
    lang: str('Only documents in this language (projects without it are skipped)'),
    perspective: str('drafts (default: drafts over published) or published', { enum: ['drafts', 'published'] }),
    visibility: str('public: public, published documents only, whatever you may read', { enum: ['public'] }),
    filter: str('A GROQ-lite filter each match must pass, e.g. defined(slug.current) (uses params)', { maxLength: MAX_EXPRESSION_CHARS }),
    params: { type: 'object', description: 'Parameters of filter' },
    ...DATE_PROPS,
    typos: bool('false: no typo corrections'),
    pageSize: int(`Hits per project and dataset (default ${GROUP_SIZE}, max ${MAX_GROUP_SIZE})`, { minimum: 1, maximum: MAX_GROUP_SIZE }),
    sort: str('relevance (default), updatedAt or title (within each group; updatedAt also orders the groups by their newest hit)', { enum: [...SORTS] }),
    order: str('desc (default) or asc', { enum: ['asc', 'desc'] }),
    archived: bool('true: archived projects too'),
  }, ['q']),
  run: (a) => {
    const { lang, ...raw } = a as Record<string, unknown>
    const input = readEverywhereInput({ ...raw, language: lang, perspective: raw.perspective ?? (raw.visibility === 'public' ? 'published' : 'drafts') })
    return searchEverywhere(app, { projects: () => cred.projects(), access: (pid) => (cred.denial?.(pid) ? null : cred.access(pid)) }, input)
  },
}])

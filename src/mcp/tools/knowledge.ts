// 0.37 (K1, TES-375): the knowledge base for external agents (0.121: its search is search_documents { knowledge: true }, a page as text
// get_document { format: "text" }): get_page_tree (read-only,
// plain content reads: they work whether or not AI is on in the project) and move_page (page trees). Every read runs
// with the caller's own access (src/ai/knowledge.ts): datasets outside its scope, private datasets it may not read, types
// outside its read scope and private types it was not granted never contribute. The policy group is content.read
// (move_page, also for taxonomy terms, and sync_page_structure: content.write); the toolset "pages" lists them. TES-482: get_backlinks (what links
// to a page, and how; TES-911: with map, the relation map). TES-411: get_page_tree pages
// through long levels (offset); TES-412: translatable tree types have one tree per language (lang, sync_page_structure).
import { checkRequiredArgs, checkUnknownArgs, registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { pageTree, studioPath, PAGE_TREE_PAGE_SIZE, PAGE_TREE_MAX_PAGE_SIZE, type PageNode } from '../../ai/knowledge.ts'
import { ungrantedHint } from './search.ts' // TES-453
import { readPaging } from '../../lib/paging.ts'
import { treeService } from '../../tree/service.ts'
import { taxonomyService } from '../../taxonomy/service.ts'
import { can } from '../../auth/permissions.ts'
import { GRAPH_KINDS, GRAPH_LIMITS } from '../../content/graph.ts' // TES-911

const { obj, dataset, dryRun } = toolHelpers

/** get_backlinks: the most backlinks or documents in one answer, and the documents of a map by default (the route and the Studio take more). */
const MAX_ANSWER = 200, MAP_DOCUMENTS = 100

/** TES-911: the `map` argument of get_backlinks. */
const MAP = { ...obj({
  by: { type: 'string', enum: ['type', 'document'], description: 'Default: type' },
  focus: { type: 'string', description: 'A type: its documents and what they relate to' },
  depth: { type: 'integer', minimum: 1, maximum: GRAPH_LIMITS.maxDepth, description: 'With id (default 1)' },
  kinds: { type: 'array', items: { type: 'string', enum: [...GRAPH_KINDS] } },
  findings: { type: 'boolean', description: 'Add unlinked and most linked documents, relations to missing (checked: false = unknown) or unpublished ones' },
}) }

registerToolProvider(({ app, project, access }): Tool[] => {
  // TES-453: a move applies to the published pages when the caller may publish, so it is publishing for the agent
  // policy ("Ask before publishing" holds it for a person); for callers that cannot publish it only changes drafts.
  const movesPublished = (a: { dataset?: string }) => ({ group: can(access, 'content:publish', a.dataset || project.settings.defaultDataset) ? 'content.publish' : 'content.write', readOnly: false })
  const studio = (path: string) => `${app.config.publicUrl}/admin${path}`
  const schema = app.schemas.get(project.id)
  const trees = schema.documentTypes().filter((t) => t.tree).map((t) => `${t.name}${t.tree?.maxDepth ? ` (≤${t.tree.maxDepth} levels)` : ''}`)
  const treeNote = trees.length ? `Page tree types in this project: ${trees.join(', ')}.` : 'Pages nest through a parent reference (types with the tree option or a parent field).'
  const node = (p: PageNode): unknown => ({ id: p.id, type: p.type, title: p.title, hasChildren: p.hasChildren, studioUrl: studio(p.path), ...(p.children ? { children: p.children.map(node) } : {}) })
  // TES-911
  const relationMap = (a: Record<string, any>, ctx: Parameters<Tool['run']>[1]) => {
    checkRequiredArgs({ name: 'get_backlinks', inputSchema: obj({ map: MAP }, ['map']) }, a)
    checkUnknownArgs({ name: 'get_backlinks map', inputSchema: MAP }, a.map)
    const { map, cursor, includeTree, dataset: _dataset, ...shared } = a
    // Arguments of the backlinks list: refused, so an agent never believes they changed the map.
    checkUnknownArgs({ name: 'get_backlinks with map', inputSchema: obj({ id: {}, dataset: {}, types: {}, perspective: {}, limit: {}, map: {} }) },
      { ...(cursor === undefined ? {} : { cursor }), ...(includeTree === undefined ? {} : { includeTree }) })
    const r = app.content.relationGraph(ctx, { ...map, ...shared, limit: typeof a.limit === 'number' ? Math.min(a.limit, MAX_ANSWER) : a.limit ?? MAP_DOCUMENTS })
    const at = a.id ? `?doc=${encodeURIComponent(String(a.id).replace(/^drafts\./, ''))}${map.depth === 2 ? '&depth=2' : ''}` : map.focus ? `?focus=${encodeURIComponent(String(map.focus))}` : ''
    return { ...r, studioUrl: studio(`/p/${project.id}/${ctx.ds.name}/relations${at}`) }
  }
  const tools: Tool[] = [
    {
      name: 'get_page_tree', toolset: 'pages', group: 'content.read', title: 'Get the page tree',
      annotations: { title: 'Get the page tree', ...ANN.read },
      description: `The nested pages of a dataset (a knowledge base, docs or a handbook). ${treeNote} ` +
        'Without root: the top-level pages; with root (a page id): the pages below it, plus the root with its ancestors. depth levels (default 1, at most 5) come nested in children of each page in tree. ' +
        'The first level is paged: page and pageSize (default 100, at most 500); the answer has page, pageSize, total (pages of the first level) and pages. At most 500 pages per answer in all levels: when truncated is true, ask with a deeper root or a smaller depth. ' +
        'Translatable tree types (i18n "document") have one tree per language: lang picks it (default: the default locale). Each page: id, type, title, hasChildren, studioUrl.',
      inputSchema: obj({ dataset, root: { type: 'string', description: 'Page id to start from (default: the top level)' }, depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Levels to return (default 1)' },
        page: { type: 'integer', minimum: 1, description: 'Page of the first level to return, from 1 (default 1). The answer has page, pageSize, total and pages' },
        pageSize: { type: 'integer', minimum: 1, maximum: PAGE_TREE_MAX_PAGE_SIZE, description: `First-level pages per answer (default ${PAGE_TREE_PAGE_SIZE}, max ${PAGE_TREE_MAX_PAGE_SIZE})` },
        lang: { type: 'string', description: 'Language of a translatable page tree (default: the default locale)' },
        types: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Only these page types (top level only)' } }),
      run: (a, ctx) => {
        const p = readPaging(a, { sorts: ['tree'], defaultPageSize: PAGE_TREE_PAGE_SIZE, maxPageSize: PAGE_TREE_MAX_PAGE_SIZE })
        const t = pageTree(app, ctx.access, { dataset: ctx.ds.name, rootId: a.root || null, depth: a.depth, page: p.page, pageSize: p.pageSize, lang: a.lang, types: Array.isArray(a.types) ? a.types : undefined })
        return {
          dataset: ctx.ds.name,
          root: t.root ? { id: t.root.id, type: t.root.type, title: t.root.title, ancestors: t.root.ancestors, studioUrl: studio(t.root.path) } : null,
          tree: t.pages.map(node), truncated: t.truncated, page: t.page, pageSize: t.pageSize, total: t.total, pages: Math.max(1, Math.ceil(t.total / t.pageSize)),
          ...(t.pages.length || a.root ? {} : ungrantedHint(app, project, ctx.access, Array.isArray(a.types) ? a.types : undefined)),
        }
      },
    },
    {
      // TES-482; TES-911: map answers the relation graph instead (one tool for relations, no second one to find)
      name: 'get_backlinks', toolset: 'pages', group: 'content.read', perm: 'content:read', title: 'Pages that link here',
      annotations: { title: 'Pages that link here', ...ANN.read },
      description: 'The documents that point at a document (id), newest change first, with how each one does it (via): a reference field, a mention or a link in its text (with the block and a snippet), a relation property of a note, or the page tree parent (only with includeTree). ' +
        'Use it before renaming, unpublishing or deleting a page to see what links to it. Only documents you may read are listed. ' +
        'perspective: drafts (default: the draft when one exists, else the published version) or published. total counts every backlink; when next is set, ask again with cursor: next. ' +
        'With map ({} for the defaults) it answers the relation map: the types and the relations between them, or with id what is around that document.',
      inputSchema: obj({ id: { type: 'string', description: 'The document the backlinks point at (required without map)' }, dataset,
        types: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Only backlinks from these document types' },
        perspective: { type: 'string', enum: ['drafts', 'published'], description: 'drafts (default) or published' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_ANSWER, description: `Backlinks per answer (default 50); documents of a map (default ${MAP_DOCUMENTS})` }, cursor: { type: 'string', description: 'The next value of the previous answer' },
        includeTree: { type: 'boolean', description: 'Also list child pages (the parent reference of a page tree). Default false' }, map: MAP }),
      run: (a, ctx) => {
        if (a.map !== undefined && a.map !== null) return relationMap(a, ctx)
        checkRequiredArgs({ name: 'get_backlinks', inputSchema: obj({ id: { type: 'string', description: 'The document the backlinks point at' } }, ['id']) }, a)
        const r = app.content.backlinks(ctx, a.id, { perspective: a.perspective, types: a.types, limit: a.limit, cursor: a.cursor, includeTree: a.includeTree })
        return { ...r, backlinks: r.backlinks.map((b) => ({ ...b, studioUrl: studio(studioPath(project.id, ctx.ds.name, b.type, b.id)) })) }
      },
    },
    {
      name: 'move_page', toolset: 'pages', group: 'content.write', perm: 'content:write', title: 'Move or reorder a page or term', policyFor: movesPublished,
      covers: ['POST /p/:pid/:ver/tree/:dataset/:type/move'],
      annotations: { title: 'Move or reorder a page or term', ...ANN.destructive /* may patch published pages */ },
      description: 'Move a page of a tree type, or a term of a taxonomy, under another one (parent: its id, or null for the top level) and/or reorder it among its siblings (before / after a sibling id, or index). ' +
        'Its children move with it. Cycles, the maxDepth and parents in a flat taxonomy are refused. Applied to the published and draft versions when you can publish (so a policy that asks before publishing holds the move for a person), otherwise to drafts. dryRun previews.',
      inputSchema: obj({ id: { type: 'string', description: 'The page to move' }, parent: { type: ['string', 'null'], description: 'New parent page id, null for the top level, left out to keep the parent' },
        before: { type: 'string' }, after: { type: 'string' }, index: { type: 'integer', minimum: 0 }, dryRun, dataset }, ['id']),
      run: (a, ctx) => {
        // 0.121: one move for page trees and taxonomies (move_term is gone); the services share the move core.
        const id = String(a.id ?? '').replace(/^drafts\./, ''), raw = app.store.load(ctx.ds)
        const doc = raw.get(`drafts.${id}`) ?? raw.get(id)
        const term = !!doc && !!schema.get(doc._type)?.taxonomy && app.content.canRead(ctx, doc)
        const r = term ? taxonomyService(app).move(ctx, a) : treeService(app).move(ctx, a)
        return { dryRun: r.dryRun, transactionId: r.transactionId, order: r.order, results: r.results }
      },
    },
    {
      name: 'sync_page_structure', toolset: 'pages', group: 'content.write', perm: 'content:write', title: 'Sync page structure across languages', policyFor: movesPublished,
      covers: ['POST /p/:pid/:ver/tree/:dataset/:type/sync-structure'],
      annotations: { title: 'Sync page structure across languages', ...ANN.destructive /* moves published pages */ },
      description: 'Translatable page trees (a tree type with i18n "document") have one tree per language. This copies the structure of the fromLang language (default: the default locale) onto the translations in toLangs (default: every other language): ' +
        'each translation moves under the translation of its source\'s parent, in the source\'s order. A translation whose source parent is not translated yet is skipped and listed in skips; pages without a source are left alone. ' +
        'Run with dryRun: true first and show the changes. Applied to published and draft versions when you can publish, otherwise to drafts.',
      inputSchema: obj({ type: { type: 'string', description: 'The tree type' }, fromLang: { type: 'string', description: 'Source language (default: the default locale)' },
        toLangs: { type: 'array', items: { type: 'string' }, maxItems: 50, description: 'Target languages (default: all other languages)' },
        ids: { type: 'array', items: { type: 'string' }, maxItems: 500, description: 'Only these source pages (default: all)' }, dryRun, dataset }, ['type']),
      run: (a, ctx) => treeService(app).syncStructure(ctx, a.type, { from: a.fromLang, to: a.toLangs, ids: a.ids, dryRun: a.dryRun }),
    },
  ]
  return tools
})

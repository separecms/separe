// TES-763: passages and compiled knowledge for agents.
//
//   get_passages            (core, M1) the passages of a document or a file with their provenance; one passage by
//                           key (a citation), with rev to learn whether the source changed since it was cited
//   get_knowledge_outline   (module knowledge, M2) every entry's path, title, tag, summary and stale flag: read it first
//   get_knowledge_entry     (module knowledge) one entry by id or outline path: its text, critical facts, citations, freshness
//   search_knowledge_base   (module knowledge) words over the entries, with the passage that matched; sources: true adds the sources
//   start_knowledge_build    (module knowledge, M3) start a build (an AI run that writes entries into a release), dryRun first
//   get_knowledge_build     (module knowledge, M3) a build's status and report (the newest without build)
//
// Search results carry passages too: search_documents { passages: true } and search_documents { files: true } (the
// text of uploaded files). The knowledge tools are on the MCP, assistant and custom agent surfaces; GROQ (query) is the
// fourth tool of the set. Every read uses the caller's own access (src/knowledge/).
import { registerToolProvider, toolHelpers, ANN, type Tool, type ToolRunEnv } from '../registry.ts'
import { pageProps } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'
import { passages, PASSAGE_LIMITS } from '../../knowledge/passages.ts'
import { ENTRY_TYPE, KNOWLEDGE_LIMITS } from '../../knowledge/model.ts'
import { baseForDataset, knowledgeBase, projectKnowledgeSettings } from '../../knowledge/bases.ts'
import { knowledgeEntry, knowledgeOutline, outlineText, searchKnowledgeBase } from '../../knowledge/service.ts'
import { knowledgeBuilder, readBuildOptions, waitForBuild } from '../../knowledge/build.ts'
import { studioPath } from '../../ai/knowledge.ts'
import type { Ctx } from '../../content/service.ts'

const { obj, dataset } = toolHelpers
const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra })

registerToolProvider(({ app, project }): Tool[] => {
  const studio = (path: string) => `${app.config.publicUrl}/admin${path}`
  const bases = projectKnowledgeSettings(app, project.id).bases
  const baseArg = str(bases.length ? `The knowledge base id (${bases.map((b) => b.id).join(', ')}; default: the base of the dataset, or the only one)` : 'The knowledge base id (update_settings { section: "knowledge" } adds one)')
  /** The base a call names, else the one of its dataset, else the only one. */
  const pick = (a: Record<string, unknown>, ctx: Ctx) => {
    if (typeof a.base === 'string' && a.base) return knowledgeBase(app, project.id, a.base)
    const b = baseForDataset(app, project.id, ctx.ds.name)
    if (b) return b
    const all = projectKnowledgeSettings(app, project.id).bases
    throw new SepareError(400, all.length ? 'bad_request' : 'knowledge_base_not_found', all.length ? 'Name the knowledge base: this project has several' : 'This project has no knowledge base yet', { details: { bases: all.map((x) => x.id) },
      hint: all.length ? `Pass base: one of ${all.map((x) => x.id).join(', ')}` : 'A project admin adds one: update_settings { section: "knowledge", value: { bases: [{ name, dataset }] } }' })
  }
  const cite = (env: ToolRunEnv | undefined, e: { id: string; dataset: string; title: string }) => env?.cite({ id: e.id, dataset: e.dataset, type: ENTRY_TYPE, title: e.title, path: studioPath(project.id, e.dataset, ENTRY_TYPE, e.id) })
  const surfaces = ['mcp', 'assistant', 'agent_run'] as const

  const tools: Tool[] = [
    {
      name: 'get_passages', toolset: 'pages', title: 'Read passages', group: 'content.read', perm: 'content:read', annotations: { title: 'Read passages', ...ANN.read },
      description: 'With id: the passages of a document or an uploaded file (PDF, DOCX, HTML, Markdown, text): its text cut at headings and paragraphs (about 1,200 characters each), each with where it is: ' +
        'key (stable: body#<block key>, summary@0, page:3#0 for a file), path (the field), heading (the heading trail), page (files), start and end (characters in the field\'s text), lang. ' +
        'Cite a passage by { document, revision: rev, passage: key }; key reads one again (a block joined into an earlier passage answers that passage with joinedKey: cite the passage\'s key), rev says whether the source changed since (changed: true), q keeps the passages with those words (with a snippet). ' +
        `A file's text is read in the background after the upload: file.status pending | ok | empty | unsupported | too_large | failed; filePage keeps one page of a file. Paged: page, pageSize (default 20, max ${PASSAGE_LIMITS.hits}), total, pages. ` +
        'Without id, q searches the text of the dataset\'s files (exact words, the last one a prefix): hits { id, title, mimeType, passage { key, page, snippet } }, best first (pageSize of them); pending counts files still being read.',
      inputSchema: obj({
        id: str('The document or file asset id (without it: search the files\' text with q)'), dataset,
        key: str('One passage by its key (a citation)'), rev: str('The revision a citation was made at: changed tells whether the source is different now'),
        filePage: { type: 'integer', minimum: 1, description: 'Only this page of a file' }, q: str('Only passages with these words', { maxLength: 200 }),
        perspective: str('drafts (default: the draft when there is one) or published', { enum: ['drafts', 'published'] }),
        ...pageProps('Passages', 20, PASSAGE_LIMITS.hits),
      }),
      run: (a, ctx) => {
        if (typeof a.id !== 'string' || !a.id) {
          if (typeof a.q !== 'string' || !a.q.trim()) throw new SepareError(400, 'bad_request', 'Pass id (a document or file) or q (words to find in the files)', { hint: 'get_passages { id: "<document id>" } or get_passages { q: "refund policy" }' })
          const { hits, pending } = passages(app).searchFiles(ctx, a.q, { limit: a.pageSize })
          return { query: a.q, hits, found: hits.length > 0, ...(pending ? { pending } : {}), ...(hits.length ? {} : { hint: 'File text matches exact words. Try other or fewer words, or search_documents for the documents' }) }
        }
        return passages(app).read(ctx, String(a.id), { perspective: a.perspective, key: a.key, rev: a.rev, filePage: a.filePage, q: a.q, page: a.page, pageSize: a.pageSize })
      },
    },
  ]
  // The knowledge tools: only in a project with a knowledge base (and the module on: Tool.module).
  if (!bases.length) return tools
  return [...tools,
    {
      name: 'get_knowledge_outline', toolset: 'pages', title: 'Knowledge outline', group: 'content.read', perm: 'content:read', module: 'knowledge', surfaces: [...surfaces], annotations: { title: 'Knowledge outline', ...ANN.read },
      description: 'Read this first for questions the knowledge base answers: the outline of a knowledge base, every entry (one topic each) with its path (support/returns), title, tag (core: what the base is for; peripheral), summary and stale (a source it cites changed since it was written). ' +
        `In tree order, at most ${KNOWLEDGE_LIMITS.outlineEntries} entries (truncated, total). Then open the entries you need with get_knowledge_entry, find words with search_knowledge_base, and filter exactly with query (*[_type == "${ENTRY_TYPE}" && tag == "core"]). format: "text" gives the outline as indented lines.`,
      inputSchema: obj({ base: baseArg, dataset, format: str('json (default) or text', { enum: ['json', 'text'] }) }),
      run: (a, ctx) => {
        const o = knowledgeOutline(app, ctx.access, pick(a, ctx))
        return a.format === 'text' ? { base: o.base, total: o.total, stale: o.stale, text: outlineText(o, 50_000) } : o
      },
    },
    {
      name: 'get_knowledge_entry', toolset: 'pages', title: 'Open a knowledge entry', group: 'content.read', perm: 'content:read', module: 'knowledge', surfaces: [...surfaces], annotations: { title: 'Open a knowledge entry', ...ANN.read },
      description: 'One entry of a knowledge base by its id or outline path: body (Markdown), summary, tag, critical (facts to state exactly: numbers, deadlines, prices), citations ({ dataset, document, revision, passage, title }: get_passages reads the cited passage), ' +
        'builtFrom, builtAt, its parent and child entries, and freshness { state: fresh | stale | unknown, changed (sources that changed since: check them before you rely on the entry), missing }. Answer from critical facts and cite the entry.',
      inputSchema: obj({ entry: str('The entry id or its outline path (support/returns)'), base: baseArg, dataset }, ['entry']),
      run: (a, ctx, env) => {
        const b = pick(a, ctx)
        const e = knowledgeEntry(app, ctx.access, b, String(a.entry))
        cite(env, { id: e.id, dataset: e.dataset, title: e.title })
        return { ...e, studioUrl: studio(studioPath(project.id, e.dataset, ENTRY_TYPE, e.id)) }
      },
    },
    {
      name: 'search_knowledge_base', toolset: 'pages', title: 'Search the knowledge base', group: 'content.read', perm: 'content:read', module: 'knowledge', surfaces: [...surfaces], annotations: { title: 'Search the knowledge base', ...ANN.read },
      description: 'Find the entries of a knowledge base by words (the engine of search_documents: stems, typos corrected when nothing matches), best first, each with its path, summary and the passage that matched (key, heading, snippet with <mark>). ' +
        'sources: true also searches what the base is built from (its sources\' GROQ filters), each hit with its passage: use it when no entry covers the question, and cite { document, revision: passage.rev, passage: passage.key }.',
      inputSchema: obj({ q: str('The words to search for', { minLength: 1, maxLength: 200 }), base: baseArg, dataset, sources: { type: 'boolean', description: 'Also search the sources of the base' },
        pageSize: { type: 'integer', minimum: 1, maximum: 25, description: 'Hits of the entries, and of each source, at most (default 10; best first, no further pages)' } }, ['q']),
      run: (a, ctx, env) => {
        const b = pick(a, ctx)
        const r = searchKnowledgeBase(app, ctx.access, b, String(a.q), { limit: a.pageSize, sources: a.sources === true })
        for (const h of r.hits.filter((x) => x.kind === 'entry').slice(0, 5)) cite(env, { id: h.id, dataset: h.dataset, title: h.title })
        return { base: b.id, ...r, found: r.hits.length > 0, ...(r.hits.length ? {} : { hint: a.sources === true ? 'Nothing matched: try other or fewer words, or read the outline (get_knowledge_outline)' : 'No entry matched: try sources: true, other words, or the outline (get_knowledge_outline)' }) }
      },
    },
    {
      name: 'start_knowledge_build', toolset: 'pages', title: 'Start a knowledge build', group: 'content.write', perm: 'content:write', module: 'knowledge', annotations: { title: 'Start a knowledge build', ...ANN.write },
      policyFor: (a: { dryRun?: unknown }) => (a.dryRun === true ? { group: 'content.read', readOnly: true } : undefined),
      description: 'Build a knowledge base from its sources: an AI run (the project\'s "AI actions" agent, its budget and switch) that places new sources in topics and writes one entry per topic (title, summary, body, critical facts, citations of passages). ' +
        'Only topics whose sources changed are rewritten (full: true rewrites every entry a build wrote); entries written by hand are never touched. Entries go into a release ("Knowledge build: <base>", reused while it is open) for a person to review and publish; nothing is published. ' +
        'Conflicts between sources and gaps become tasks (list_tasks { kind: ["knowledge_issue"] }); a person\'s resolution is saved as an instruction the next build follows. ' +
        'Call it with dryRun: true first: no model call, nothing written; the report lists the topics it would write, the new sources, the release and a cost estimate. Without dryRun the build runs in the background: ' +
        'the answer is the build (status running); read it with get_knowledge_build, or pass wait: true to answer when it ends (at most two minutes). budgetUsd caps its cost (the project budget applies too).',
      inputSchema: obj({ base: baseArg, dataset, dryRun: { type: 'boolean', description: 'Only report what a build would do (no model call, nothing written)' },
        full: { type: 'boolean', description: 'Rewrite every built entry, not only those whose sources changed' }, budgetUsd: { type: 'number', minimum: 0.001, maximum: 1000, description: 'At most this much for the build (USD)' },
        wait: { type: 'boolean', description: 'Answer when the build ends (at most two minutes)' } }),
      run: async (a, ctx) => {
        const b = pick(a, ctx)
        const { base: _b, dataset: _d, ...rest } = a
        const o = readBuildOptions(rest)
        const r = await knowledgeBuilder(app).start(ctx.access, b.id, { ...o, dryRun: a.dryRun === true, trigger: 'mcp' })
        if (r.dryRun) return { dryRun: true, report: r.report, hint: r.report.ai?.canUse === false ? r.report.ai.message ?? 'AI is not available to you in this project' : 'Start it without dryRun; read it with get_knowledge_build' }
        const build = o.wait ? await waitForBuild(app, project.id, b.id, r.build.id) : r.build
        return { ...build, ...(build.status === 'running' ? { hint: `get_knowledge_build { base: "${b.id}", build: "${build.id}" } reads it when it ends` } : {}) }
      },
    },
    {
      name: 'get_knowledge_build', toolset: 'pages', title: 'Knowledge build', group: 'content.read', perm: 'content:read', module: 'knowledge', annotations: { title: 'Knowledge build', ...ANN.read },
      description: 'A knowledge build: status (running, succeeded, failed, cancelled), its report (topics written with the reason, unchanged entries, sources left out, issues raised, the release, cost, stopped: why it ended early), the AI run (runId) and the release (releaseId). ' +
        'Without build: the newest build of the base and the five before it (recent).',
      inputSchema: obj({ base: baseArg, dataset, build: str('The build id (kb_…); default the newest') }),
      run: (a, ctx) => {
        const b = pick(a, ctx)
        const svc = knowledgeBuilder(app)
        if (typeof a.build === 'string' && a.build) return svc.get(project.id, b.id, a.build)
        const list = svc.list(project.id, b.id, 6)
        if (!list.length) return { base: b.id, build: null, hint: 'No build yet: start_knowledge_build { dryRun: true } shows what one would do' }
        return { ...list[0], recent: list.slice(1).map((x) => ({ id: x.id, status: x.status, createdAt: x.createdAt, finishedAt: x.finishedAt, releaseId: x.releaseId, costUsd: x.costUsd })) }
      },
    },
  ]
})

// MCP tools for taxonomies / code lists (WS-H): list_terms, upsert_terms, merge_terms. Terms move with move_page (0.121).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { can } from '../../auth/permissions.ts'
import { taxonomyService, type TermNode } from '../../taxonomy/service.ts'
import { localeValue } from '../../taxonomy/hierarchy.ts'

const { obj, dataset, dryRun } = toolHelpers

registerToolProvider(({ app, project, access }): Tool[] => {
  // TES-453: term writes reach the published terms when the caller may publish: that is publishing for the agent policy.
  const publishes = (a: { dataset?: string; publish?: boolean }) => ({ group: a.publish !== false && can(access, 'content:publish', a.dataset || project.settings.defaultDataset) ? 'content.publish' : 'content.write', readOnly: false })
  const schema = app.schemas.get(project.id)
  const taxonomies = schema.taxonomies()
  if (!taxonomies.length) return []
  const svc = taxonomyService(app)
  const names = taxonomies.map((t) => t.name)
  const taxProp = { type: 'string', enum: names, description: 'Taxonomy type name' }
  const lang = project.settings.i18n.defaultLanguage
  const summary = taxonomies.map((t) => `${t.name}${t.taxonomy?.hierarchical ? ' (hierarchical)' : ' (flat code list)'}`).join(', ')

  type Nested = { id: string; title: unknown; code?: string; slug?: string; usage?: number; status?: string; children?: Nested[] }
  const nest = (terms: TermNode[], full: boolean): Nested[] => {
    const byParent = new Map<string | null, TermNode[]>()
    for (const t of terms) { const k = t.depth === 0 ? null : t.parent; byParent.set(k, [...(byParent.get(k) ?? []), t]) }
    const build = (p: string | null): Nested[] => (byParent.get(p) ?? []).map((t) => {
      const kids = build(t.id)
      return { id: t.id, title: full ? t.title : localeValue(t.title, lang, lang), ...(t.code ? { code: t.code } : {}), ...(t.slug ? { slug: t.slug } : {}),
        ...(full ? { usage: t.usage, status: t.status } : {}), ...(kids.length ? { children: kids } : {}) }
    })
    return build(null)
  }

  return [
    {
      name: 'list_terms', toolset: 'pages', group: 'content.read', title: 'List taxonomy terms',
      annotations: { title: 'List taxonomy terms', ...ANN.read },
      description: `Terms of a taxonomy / code list (${summary}) as a tree: id, title, code, slug, children. ` +
        'Use the ids, slugs or codes in terms fields (they are normalized to references). Query with separe::descendants($termId) to include child terms. ' +
        'Large taxonomies: pass parent ("" for the roots, or a term id) for one level (flat, each term with its children count), or q to search titles, codes and slugs (matches with match: true, plus their ancestors).',
      inputSchema: obj({ taxonomy: taxProp, format: { type: 'string', enum: ['tree', 'flat'], description: 'tree (default) or flat with depth, path and usage counts' },
        perspective: { type: 'string', enum: ['drafts', 'published'] }, dataset,
        parent: { type: 'string', description: 'One level only: "" for the roots, or the id of the parent term' },
        q: { type: 'string', maxLength: 200, description: 'Search titles (every language), codes and slugs; returns at most 100 matches with their ancestors' } }, ['taxonomy']),
      run: (a, ctx) => {
        const partial = a.parent !== undefined || (typeof a.q === 'string' && a.q.trim() !== '')
        const r = svc.tree(ctx, a.taxonomy, { perspective: a.perspective, ...(a.parent !== undefined ? { parent: a.parent || null } : {}), ...(partial && a.parent === undefined ? { q: a.q } : {}) })
        if (partial) return { taxonomy: r.taxonomy, count: r.count, partial: true, ...('truncated' in r ? { truncated: r.truncated } : {}), terms: r.terms }
        return { taxonomy: r.taxonomy, count: r.count, terms: a.format === 'flat' ? r.terms : nest(r.terms, false) }
      },
    },
    {
      name: 'upsert_terms', toolset: 'pages', group: 'content.write', perm: 'content:write', title: 'Create or update terms', policyFor: publishes,
      covers: ['POST /p/:pid/:ver/taxonomies/:dataset/:type/import', 'POST /p/:pid/:ver/taxonomies/:dataset/:type/move'],
      annotations: { title: 'Create or update terms', ...ANN.destructive /* TES-217: may publish */ },
      description: 'Create or update many terms at once, matched by code, then slug (then id). Each term: { code?, slug?, title (string or {"<locale>": text}), ' +
        'parent? (code, slug or id of the parent: in this batch or existing), description?, order?, ...extra fields }. Parents may appear in the same batch. ' +
        'Published directly when the token can publish (publish: false keeps drafts). Returns a per-row report; dryRun previews.',
      inputSchema: obj({ taxonomy: taxProp, terms: { type: 'array', items: { type: 'object' } }, publish: { type: 'boolean' }, skipErrors: { type: 'boolean', description: 'Write valid rows even if some rows have errors' }, dryRun, dataset }, ['taxonomy', 'terms']),
      run: (a, ctx) => svc.import(ctx, a.taxonomy, { rows: a.terms, publish: a.publish, dryRun: a.dryRun, skipErrors: a.skipErrors }),
    },
    {
      name: 'merge_terms', toolset: 'pages', group: 'content.publish', perm: 'content:publish', title: 'Merge two terms',
      covers: ['POST /p/:pid/:ver/taxonomies/:dataset/:type/merge'],
      annotations: { title: 'Merge two terms', ...ANN.destructiveWrite },
      description: 'Merge one term into another in a single atomic transaction: every reference (published and drafts, any document type, child terms) moves to the target; ' +
        'duplicates collapse. mode "delete" (default) removes the source; "redirect" keeps it as an alias (mergedInto) so its old slug/code still resolves. Use dryRun to see the impact.',
      inputSchema: obj({ source: { type: 'string', description: 'Term id to merge away' }, target: { type: 'string', description: 'Term id that remains' }, mode: { type: 'string', enum: ['delete', 'redirect'] }, dryRun, dataset }, ['source', 'target']),
      run: (a, ctx) => {
        const r = svc.merge(ctx, a)
        return { dryRun: r.dryRun, transactionId: r.transactionId, source: r.source, target: r.target, mode: r.mode, summary: r.summary, rewritten: r.rewritten.map((x) => x.id), deleted: r.deleted, redirected: r.redirected, ...('humanReview' in r ? { humanReview: r.humanReview } : {}) }
      },
    },
  ]
})

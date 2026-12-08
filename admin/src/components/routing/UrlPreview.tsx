// WS-K: live URL preview. Rows: one sample document per routed type (the most recently updated, or a placeholder);
// columns: the site's languages. Paths are computed in the browser by the server's own permalink engine, so what you
// see is what the resolver will answer. Conflicts and "N URLs will change" come from the save dry run.
import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'
import { AlertCircle, ArrowRight, CornerDownRight, Loader2, TriangleAlert } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { SchemaDef, Site } from '@/lib/types'
import {
  documentPaths, placePath, routingConfig, categoryDocsQuery, routeDocsQuery, routingKeys, typeRouteInfo,
  type I18nSettings, type I18nView, type RouteDoc, type RoutingConfig, type TypeLike, type UrlImpact,
} from '@/lib/routing'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

export function typeLikeOf(schema: SchemaDef, name: string): TypeLike | undefined {
  return schema.types.find((t) => t.name === name) as TypeLike | undefined
}

/** The engine's settings input for the draft (the project's sites and preview origin as saved). */
export function draftSettings(draft: I18nSettings, sites: Site[] | undefined, preview?: { url?: string } | null) {
  return { i18n: draft, sites: sites ?? [], preview }
}

/** A fake document (and its translations) so a type without content still shows its URL shape. */
function placeholder(type: TypeLike, cfg: RoutingConfig): RouteDoc[] {
  const info = typeRouteInfo(type)
  const each = (f: (l: string) => unknown) => Object.fromEntries(cfg.languages.map((l) => [l.id, f(l.id)]))
  const slugFor = (l: string) => ({ _type: 'slug', current: l === cfg.defaultLanguage ? 'example' : `example-${l.replace(/_/g, '-').toLowerCase()}` })
  if (info.documentI18n) {
    return cfg.languages.map((l, i) => ({ _id: i ? `example--${l.id}` : 'example', _type: type.name, _lang: l.id, ...(i ? { _translationOf: 'example' } : {}), [info.slugField]: slugFor(l.id), ...(info.titleField ? { [info.titleField]: 'Example' } : {}) }))
  }
  const cat = info.categoryField ? { [info.categoryField]: { _type: 'reference', _ref: 'example-category' } } : {}
  return [{ _id: 'example', _type: type.name, [info.slugField]: info.slugLocalized ? each(slugFor) : slugFor(cfg.defaultLanguage), ...(info.titleField ? { [info.titleField]: info.titleLocalized ? each(() => 'Example') : 'Example' } : {}), ...cat }]
}

export interface PreviewRow { type: string; title: string; sample: string; placeholder: boolean; cells: Record<string, { path?: string; url?: string; fallback?: boolean; problem?: string }> }

/** Preview rows for a draft configuration (exported for the editor's per-language URLs too). */
export function usePreviewRows(draft: I18nSettings, view: I18nView, site: string | undefined) {
  const p = useProject()
  const routed = Object.keys(draft.permalinks).filter((t) => view.types.some((x) => x.name === t && !x.private))
  const queries = useQueries({
    queries: routed.map((name) => {
      const t = typeLikeOf(p.schema, name)
      const info = t ? typeRouteInfo(t, draft.permalinks[name]) : undefined
      return {
        queryKey: [...routingKeys.docs(p.pid, p.ds, name), info?.slugField, info?.parentField, /\{category\}/.test(JSON.stringify(draft.permalinks[name] ?? {})) ? info?.categoryField : null],
        enabled: !!info,
        staleTime: 60_000,
        queryFn: async () => {
          const docs = await p.papi.query<RouteDoc[]>(p.ds, routeDocsQuery({ name, slugField: info!.slugField, titleField: info!.titleField, parentField: info!.parentField, dateField: info!.dateField, categoryArray: info!.categoryArray, categoryField: info!.categoryField }), {}, 'drafts')
          // 0.44 (TES-424): {category} documents ride along (marked, so they are never a sample).
          const catQ = /\{category\}/.test(JSON.stringify(draft.permalinks[name] ?? {})) && t ? categoryDocsQuery(t, info!) : null
          const cats = catQ ? await p.papi.query<RouteDoc[]>(p.ds, catQ, {}, 'drafts') : []
          return [...docs, ...cats.map((c) => ({ ...c, __category: true }))]
        },
      }
    }),
  })
  const loading = queries.some((q) => q.isLoading)
  const cfg = useMemo(() => routingConfig(draftSettings(draft, p.project.settings.sites, p.project.settings.preview), site), [draft, site, p.project.settings.sites, p.project.settings.preview])
  const rows = useMemo<PreviewRow[]>(() => routed.map((name, i) => {
    const t = typeLikeOf(p.schema, name)!
    const title = view.types.find((x) => x.name === name)?.title ?? name
    if (!t) return { type: name, title, sample: '', placeholder: true, cells: {} }
    const info = typeRouteInfo(t, draft.permalinks[name])
    const fetched = (queries[i]?.data ?? []) as RouteDoc[]
    const catById = new Map(fetched.filter((d) => d.__category).map((d) => [String(d._id).replace(/^drafts\./, ''), d]))
    catById.set('example-category', { _id: 'example-category', _type: 'category', slug: { _type: 'slug', current: 'news' } })
    const all = fetched.filter((d) => !d.mergedInto && !d.__category)
    const onSite = all.filter((d) => !info.siteScoped || !cfg.site || (Array.isArray(d._sites) && (d._sites as string[]).includes(cfg.site)))
    const groupOf = (d: RouteDoc) => (typeof d._translationOf === 'string' ? d._translationOf : d._id)
    // Prefer a nested document for {path} patterns and a translated one for document-level types: they show more.
    const score = (d: RouteDoc) => (info.parentField && d[info.parentField] ? 2 : 0) + (info.documentI18n ? onSite.filter((x) => groupOf(x) === groupOf(d)).length : 0)
    const candidates = onSite.filter((d) => !info.documentI18n || typeof d._translationOf !== 'string')
    const sample = [...candidates].sort((a, b) => score(b) - score(a))[0]
    const docs = sample ? onSite : placeholder(t, cfg)
    const doc = sample ?? docs[0]
    const byId = new Map(docs.map((d) => [d._id, d]))
    const out = documentPaths(cfg, t, doc, {
      doc: (id) => byId.get(id),
      any: (id) => byId.get(id) ?? catById.get(id),
      translation: (g, l) => docs.find((d) => groupOf(d) === g && ((d._lang as string | undefined) ?? cfg.defaultLanguage) === l),
    })
    const label = info.titleField ? doc[info.titleField] : undefined
    const sampleTitle = typeof label === 'string' ? label : label && typeof label === 'object' ? String(Object.values(label as object)[0] ?? doc._id) : doc._id
    return { type: name, title, sample: sample ? sampleTitle : 'example', placeholder: !sample, cells: Object.fromEntries(out.map((e) => [e.lang, { path: e.path, url: e.url, fallback: e.kind === 'fallback', problem: e.problem }])) }
  }), [routed.join(), queries.map((q) => q.dataUpdatedAt).join(), cfg, p.schema])
  return { rows, cfg, loading }
}

export function UrlPreview({ draft, view, site, onSite, impact, checking, issues }: {
  draft: I18nSettings; view: I18nView; site?: string; onSite: (s: string) => void
  impact?: UrlImpact; checking: boolean; issues: number
}) {
  const p = useProject()
  const { rows, cfg, loading } = usePreviewRows(draft, view, site)
  const langs = cfg.languages
  const roots = langs.map((l) => ({ lang: l.id, ...placePath(cfg, l, '') }))
  return (
    <section aria-label="URL preview" className="overflow-hidden rounded-lg border bg-card text-card-foreground">
      <header className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <div>
          <h2 className="text-sm font-semibold">URL preview</h2>
          <p className="text-xs text-muted-foreground">{cfg.primaryOrigin || 'No site URL yet (Settings › Websites)'}</p>
        </div>
        {p.sites.length > 1 && (
          <Select value={cfg.site} onValueChange={onSite}>
            <SelectTrigger size="sm" className="h-7 w-32 text-xs" aria-label="Site"><SelectValue /></SelectTrigger>
            <SelectContent>{p.sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </header>
      <div className="max-h-[50vh] overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted/60 backdrop-blur">
            <tr>{['', ...langs.map((l) => l.id)].map((h) => <th key={h || 'type'} scope="col" className="px-3 py-1.5 text-left font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            <tr>
              <th scope="row" className="px-3 py-2 text-left align-top font-medium">Home</th>
              {roots.map((r) => <Cell key={r.lang} cell={{ path: r.path, url: (r.origin || cfg.primaryOrigin) + r.path }} />)}
            </tr>
            {loading && !rows.length ? <tr><td colSpan={langs.length + 1} className="p-3"><Skeleton className="h-10" /></td></tr> : rows.map((r) => (
              <tr key={r.type}>
                <th scope="row" className="max-w-28 px-3 py-2 text-left align-top">
                  <span className="block truncate font-medium">{r.title}</span>
                  <span className={cn('block truncate font-normal text-muted-foreground', r.placeholder && 'italic')} title={r.sample}>{r.sample}</span>
                </th>
                {langs.map((l) => <Cell key={l.id} cell={r.cells[l.id]} />)}
              </tr>
            ))}
            {!rows.length && !loading && <tr><td colSpan={langs.length + 1} className="px-3 py-4 text-center text-muted-foreground">Turn on a permalink below to route a type.</td></tr>}
          </tbody>
        </table>
      </div>
      <footer className="space-y-2 border-t px-3 py-2.5 text-xs" aria-live="polite">
        {checking ? <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="size-3 animate-spin" />Checking URL impact…</p>
          : issues ? <p className="flex items-center gap-1.5 text-destructive"><AlertCircle className="size-3.5" />Fix {issues} setting{issues === 1 ? '' : 's'} to see the impact.</p>
          : impact ? <Impact impact={impact} />
          : <p className="text-muted-foreground">Edit the settings to see which URLs change.</p>}
      </footer>
    </section>
  )
}

function Cell({ cell }: { cell?: { path?: string; url?: string; fallback?: boolean; problem?: string } }) {
  if (cell?.problem) return <td className="px-3 py-2 align-top"><Tooltip><TooltipTrigger asChild><span className="inline-flex items-center gap-1 text-destructive"><TriangleAlert className="size-3" />error</span></TooltipTrigger><TooltipContent className="max-w-64">{cell.problem}</TooltipContent></Tooltip></td>
  if (!cell?.path) return <td className="px-3 py-2 align-top text-muted-foreground/60" title="Not translated: no URL in this language">—</td>
  return (
    <td className="max-w-44 px-3 py-2 align-top">
      <Tooltip><TooltipTrigger asChild>
        <span className={cn('block truncate font-mono', cell.fallback && 'text-muted-foreground')}>{cell.path}</span>
      </TooltipTrigger><TooltipContent className="max-w-80 font-mono text-xs break-all">{cell.url}{cell.fallback ? ' · shows fallback content, canonical → source' : ''}</TooltipContent></Tooltip>
      {cell.fallback && <Badge variant="outline" className="mt-0.5 h-4 px-1 text-[9px] font-normal">fallback</Badge>}
    </td>
  )
}

function Impact({ impact }: { impact: UrlImpact }) {
  const moved = impact.changed + impact.removed
  return (
    <div className="space-y-2">
      <p className={cn('flex flex-wrap items-center gap-x-1.5', moved ? 'text-foreground' : 'text-muted-foreground')}>
        {moved ? <><strong className="tabular-nums">{impact.changed}</strong> URL{impact.changed === 1 ? '' : 's'} will change{impact.removed > 0 && <>, <strong className="tabular-nums">{impact.removed}</strong> removed</>}<span className="text-muted-foreground">(old URLs answer 308)</span></>
          : 'No published URL changes.'}
        {impact.added > 0 && <span className="text-muted-foreground">· {impact.added} new</span>}
      </p>
      {impact.samples.filter((s) => s.from && s.to).slice(0, 3).map((s) => (
        <p key={`${s.site}${s.id}${s.lang}`} className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-muted-foreground">
          <CornerDownRight className="size-3 shrink-0" /><span className="truncate">{path(s.from!)}</span><ArrowRight className="size-3 shrink-0" /><span className="truncate text-foreground">{path(s.to!)}</span>
        </p>
      ))}
      {impact.conflicts.length > 0 && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-destructive">
          <p className="flex items-center gap-1.5 font-medium"><AlertCircle className="size-3.5" />{impact.conflicts.length} URL conflict{impact.conflicts.length === 1 ? '' : 's'}</p>
          <ul className="mt-1 space-y-0.5">{impact.conflicts.slice(0, 4).map((c) => <li key={`${c.site}${c.path}${c.id}`} className="font-mono text-[11px]">{c.path} <span className="font-sans text-destructive/80">{c.type} “{c.id}” vs {c.conflictsWith.type} “{c.conflictsWith.id}”</span></li>)}</ul>
        </div>
      )}
    </div>
  )
}

const path = (url: string) => { try { return new URL(url).pathname } catch { return url } }

// WS-K: under a routed type's slug field, the document's URL in every language, computed live (as you type) by the
// server's permalink engine, with copy / open buttons and a note when publishing will move a published URL (the old one
// then redirects). URL conflicts arrive as validation issues on the slug field (path_conflict), shown by the field.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ExternalLink, Link2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useForm } from '@/fields/context'
import {
  categoryDocsQuery, documentPaths, routeDocsQuery, routingApi, routingConfig, routingKeys, typeRouteInfo,
  type RouteDoc, type TypeLike,
} from '@/lib/routing'
import { CopyButton } from '@/components/app/common'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Renders only for the top-level slug field of a routed type. */
export function DocumentUrls({ fieldName, path }: { fieldName: string; path: string }) {
  const f = useForm()
  const p = useProject()
  const permalink = p.project.settings.i18n?.permalinks?.[f.typeDef.name]
  const slugField = permalink?.slugField || 'slug'
  const top = path === fieldName || path === `${fieldName}.${f.locale}`
  if (!permalink || fieldName !== slugField || !top) return null
  return <Urls />
}

function Urls() {
  const f = useForm()
  const p = useProject()
  const i18n = p.project.settings.i18n!
  const type = (p.schema.types.find((t) => t.name === f.typeDef.name) ?? f.typeDef) as TypeLike
  const info = typeRouteInfo(type, i18n.permalinks[type.name])
  const baseId = String(f.doc._id ?? '').replace(/^drafts\./, '')
  // Parents and translations (drafts overlay) for {path} and document-level types.
  const needsOthers = !!info.parentField || info.documentI18n
  const others = useQuery({
    queryKey: [...routingKeys.docs(p.pid, p.ds, type.name), info.slugField, info.parentField],
    enabled: needsOthers, staleTime: 30_000,
    queryFn: () => p.papi.query<RouteDoc[]>(p.ds, routeDocsQuery({ name: type.name, slugField: info.slugField, titleField: info.titleField, parentField: info.parentField, dateField: info.dateField }), {}, 'drafts'),
  })
  // 0.44 (TES-424): {category} needs the primary item's slug (and its parents').
  const catQ = /\{category\}/.test(JSON.stringify(i18n.permalinks[type.name] ?? {})) ? categoryDocsQuery(type, info) : null
  const cats = useQuery({ queryKey: ['i18n-categories', p.pid, p.ds, catQ], enabled: !!catQ, staleTime: 30_000, queryFn: () => p.papi.query<RouteDoc[]>(p.ds, catQ!, {}, 'drafts') })
  const published = useQuery({ queryKey: ['doc-urls', p.pid, p.ds, baseId, f.doc._rev], queryFn: () => routingApi(p.papi).docUrls(p.ds, baseId), staleTime: 10_000, retry: false })
  const sites = p.project.settings.sites ?? []
  const docSites = Array.isArray(f.doc._sites) ? (f.doc._sites as string[]) : undefined
  const site = (p.site && (!docSites || docSites.includes(p.site)) ? p.site : docSites?.[0]) ?? sites[0]?.id
  const rows = useMemo(() => {
    const cfg = routingConfig({ i18n, sites, preview: p.project.settings.preview }, site)
    const self = { ...f.doc, _id: baseId, _type: type.name } as RouteDoc
    const list = (others.data ?? []).map((d) => (d._id === baseId ? self : d))
    const byId = new Map([...list, self].map((d) => [d._id, d]))
    const groupOf = (d: RouteDoc) => (typeof d._translationOf === 'string' ? d._translationOf : d._id)
    const catById = new Map((cats.data ?? []).map((d) => [String(d._id).replace(/^drafts\./, ''), d]))
    const out = documentPaths(cfg, type, self, {
      doc: (id) => byId.get(id),
      any: (id) => byId.get(id) ?? catById.get(id),
      translation: (g, l) => [...byId.values()].find((d) => groupOf(d) === g && ((d._lang as string | undefined) ?? cfg.defaultLanguage) === l),
    })
    return { cfg, out }
  }, [f.doc, others.data, cats.data, i18n, site, sites])
  const current = info.documentI18n ? String(f.doc._lang ?? rows.cfg.defaultLanguage) : info.slugLocalized ? f.locale : undefined
  const live = rows.out.filter((e) => e.path)
  if (!rows.cfg.languages.length) return null
  return (
    <div className="mt-2 rounded-md border bg-muted/20" aria-label="URLs of this document">
      <div className="flex items-center gap-1.5 border-b px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
        <Link2 className="size-3.5" />URLs{sites.length > 1 && site && <span className="font-normal">· {sites.find((s) => s.id === site)?.name ?? site}</span>}
        {!live.length && <span className="ml-auto font-normal">Add a slug to get a URL</span>}
      </div>
      <ul className="divide-y">
        {rows.out.map((e) => {
          const was = published.data?.urls?.[e.lang]
          const moves = !!was && !!e.path && was.path !== e.path && !was.fallback
          const lang = rows.cfg.languages.find((l) => l.id === e.lang)
          return (
            <li key={e.lang} className={cn('flex min-h-8 items-center gap-2 px-2.5 py-1 text-xs', current === e.lang && 'bg-background')}>
              <span className={cn('w-7 shrink-0 font-mono text-[10px] font-semibold uppercase', current === e.lang ? 'text-foreground' : 'text-muted-foreground')} title={lang?.nativeName}>{e.lang}</span>
              {/* a slug that is simply empty is not an error to shout about (the message names the raw document id) */}
              {e.problem && e.problemCode === 'slug_missing' && !e.problem.startsWith('Parent') ? <span className="text-muted-foreground/70">No slug yet, so no URL</span>
                : e.problem ? <span className="text-destructive">{e.problem}</span>
                : !e.path ? <span className="text-muted-foreground/70">Not translated{info.documentI18n ? '' : ' — no URL in this language'}</span>
                : (
                  <>
                    <span className={cn('min-w-0 truncate font-mono', e.kind === 'fallback' && 'text-muted-foreground')} title={e.url}>{e.path}</span>
                    {e.kind === 'fallback' && <Tooltip><TooltipTrigger asChild><Badge variant="outline" className="h-4 shrink-0 px-1 text-[9px] font-normal">fallback</Badge></TooltipTrigger><TooltipContent className="max-w-60">Shows {e.sourceLang?.toUpperCase()} content; its canonical points to the {e.sourceLang?.toUpperCase()} URL and it stays out of sitemaps.</TooltipContent></Tooltip>}
                    {moves && <Tooltip><TooltipTrigger asChild><span className="flex min-w-0 shrink items-center gap-1 text-amber-600 dark:text-amber-400"><ArrowRight className="size-3 shrink-0 rotate-180" /><span className="truncate font-mono">{was!.path}</span></span></TooltipTrigger><TooltipContent className="max-w-64">Published at {was!.path} today. After publishing, the old URL redirects (308) here.</TooltipContent></Tooltip>}
                    <span className="ml-auto flex shrink-0 items-center">
                      <CopyButton text={e.url ?? e.path} label={`Copy the ${e.lang} URL`} size="icon-sm" variant="ghost" />
                      {e.url?.startsWith('http') && <Button asChild variant="ghost" size="icon-sm" aria-label={`Open the ${e.lang} URL`}><a href={e.url} target="_blank" rel="noreferrer"><ExternalLink /></a></Button>}
                    </span>
                  </>
                )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

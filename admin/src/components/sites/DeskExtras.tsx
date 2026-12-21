// WS-C desk extras: language/site badges on document rows, and per-site singleton rows.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FilePlus2, Globe, Loader2, TriangleAlert } from 'lucide-react'
import { useProject, type ProjectCtxValue } from '@/lib/project'
import type { DocRow } from '@/lib/queries'
import type { TypeDef } from '@/lib/types'
import { isDocI18n, isSiteScoped, perSiteId } from '@/lib/sites'
import { typeIcon } from '@/lib/icons'
import { Badge } from '@/components/ui/badge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { ReleaseRowBadge } from '@/components/releases/EditorReleases' // TES-010
import { toastError } from '@/lib/toast'

/** Attributes for a new document created from the desk: the current site for site-scoped types. */
export function newDocAttributes(p: Pick<ProjectCtxValue, 'site'>, t: TypeDef): Record<string, unknown> | undefined {
  if (isSiteScoped(t) && p.site) return { _sites: [p.site] }
  return undefined
}

export function LangBadge({ lang, className, title }: { lang?: string; className?: string; title?: string }) {
  if (!lang) return null
  return <span title={title} className={cn('inline-flex h-5 shrink-0 items-center rounded border px-1 font-mono text-[10px] font-semibold uppercase text-muted-foreground', className)}>{lang}</span>
}

export function DocRowBadges({ row, typeDef }: { row: DocRow; typeDef: TypeDef }) {
  const p = useProject()
  const lang = isDocI18n(typeDef) ? row.lang ?? p.defaultLocale : undefined
  const showSites = isSiteScoped(typeDef) && !p.site && p.sites.length > 1 && row.sites
  return (
    <>
      {showSites && row.sites!.length < p.sites.length && (() => {
        // Only on some of the project's sites: their names (the ids are for code), so "Separe Journal", not "blog".
        const names = row.sites!.map((id) => p.sites.find((x) => x.id === id)?.name ?? id)
        const label = names.length ? names.join(', ') : 'No site'
        return (
          <span className="hidden max-w-28 items-center gap-1 truncate text-[10px] text-muted-foreground xl:inline-flex" data-testid="row-sites"
            title={names.length ? `Only on ${label} (not on every site)` : 'On no site: no website shows it'}>
            <Globe className="size-3 shrink-0" aria-hidden /><span className="truncate">{label}</span>
          </span>
        )
      })()}
      {lang && <LangBadge lang={lang} title={row.translationOf ? `Translation of ${row.translationOf}` : 'Source language'} className={row.translationOf ? '' : 'border-foreground/30 text-foreground'} />}
      <ReleaseRowBadge id={row.id} />{/* TES-010: in an open release or scheduled */}
    </>
  )
}

/** Per-site singletons: one row per configured site, existing or "create". */
export function PerSiteRows({ typeDef, rows, selected, hrefFor }: { typeDef: TypeDef; rows: DocRow[]; selected?: string; /** WS-J desk pane links */ hrefFor?: (id: string) => string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const Icon = typeIcon(typeDef)
  const sites = p.site ? p.sites.filter((s) => s.id === p.site) : p.sites
  if (!p.sites.length) {
    return <p className="p-4 text-sm text-muted-foreground">This type has one document per site. <Link className="underline underline-offset-4" to={p.to('settings', 'websites')}>Add a site</Link> first.</p>
  }
  const create = async (site: string) => {
    setBusy(site)
    try {
      await p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.create', site: site, attributes: { _type: typeDef.name } }])
      await qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] })
      navigate(hrefFor ? hrefFor(perSiteId(typeDef.name, site)) : p.to('content', typeDef.name, perSiteId(typeDef.name, site)))
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <ul role="list" className="p-1.5">
      {sites.map((s) => {
        const id = perSiteId(typeDef.name, s.id)
        const row = rows.find((r) => r.id === id)
        if (!row) return (
          <li key={s.id} className="flex items-center gap-3 rounded-md px-2 py-1.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-dashed text-muted-foreground"><Icon className="size-4" /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{s.name}</span><span className="block text-xs text-muted-foreground">Not created yet</span></span>
            {p.can('content:write') && <Button size="sm" variant="outline" onClick={() => create(s.id)} disabled={!!busy}>{busy === s.id ? <Loader2 className="animate-spin" /> : <FilePlus2 />}Create</Button>}
          </li>
        )
        return (
          <li key={s.id}>
            <Link to={hrefFor ? hrefFor(id) : p.to('content', typeDef.name, id)} aria-current={selected === id ? 'page' : undefined}
              className={cn('flex items-center gap-3 rounded-md px-2 py-1.5 transition-colors', selected === id ? 'bg-accent' : 'hover:bg-accent/60')}>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/40"><Icon className="size-4 text-muted-foreground" /></span>
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{s.name}</span><span className="block truncate text-xs text-muted-foreground">{row.title || s.url.replace(/^https?:\/\//, '')} · <TimeAgo date={row.updatedAt} /></span></span>
              <RowProblems row={row} />
              <StatusBadge compact status={row.status} />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * A list row's problems: the count of validation errors (red), else a warning mark when the document holds values the
 * schema does not describe (TES-514; the editor lists them under "Unknown fields").
 */
export function RowProblems({ row }: { row: Pick<DocRow, 'errors' | 'stray'> }) {
  if (row.errors > 0) return <Badge variant="destructive" className="h-5 px-1.5" aria-label={`${row.errors} validation error${row.errors === 1 ? '' : 's'}`} title={`${row.errors} validation error${row.errors === 1 ? '' : 's'}`}>{row.errors}</Badge>
  if (!row.stray) return null
  const text = `${row.stray} value${row.stray === 1 ? '' : 's'} the schema does not describe`
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-1 text-xs font-medium text-amber-700 dark:text-amber-400" title={text} aria-label={text} data-testid="row-stray">
      <TriangleAlert className="size-3" aria-hidden />{row.stray}
    </span>
  )
}

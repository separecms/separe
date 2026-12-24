// WS-C: per-type translation status matrix (missing / outdated / up to date) for document-level i18n types.
import { useMemo, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Languages, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { documentTypes, namedType } from '@/lib/schema'
import { i18nApi, i18nKeys, isDocI18n, type TranslationGroup } from '@/lib/sites'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DataTable, type Column } from '@/components/app/data-table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, Page, PageHeader } from '@/components/app/common'
import { stateDot, stateLabel } from '@/components/i18n/EditorControls'
import { cn } from '@/lib/utils'
import { translatePage } from '@/components/tree/translate' // TES-412
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'

type Filter = 'all' | 'missing' | 'outdated' | 'complete'

export function TranslationsPage() {
  const p = useProject()
  const { type } = useParams()
  const types = documentTypes(p.schema).filter((t) => isDocI18n(t))
  const typeDef = type ? namedType(p.schema, type) : undefined
  if (!types.length) return (
    <EmptyState className="h-full" icon={Languages} title="No document-level translations yet">
      Set <code className="text-xs">"i18n": "document"</code> on a document type in the <Link className="underline underline-offset-4" to={p.to('schema')}>schema</Link> to keep one document per language.
    </EmptyState>
  )
  if (!typeDef || !isDocI18n(typeDef)) return <Navigate to={p.to('translations', 'status', types[0].name)} replace />
  return <Matrix key={typeDef.name} typeName={typeDef.name} title={typeDef.title ?? typeDef.name} types={types.map((t) => ({ name: t.name, title: t.title ?? t.name }))} />
}

function Matrix({ typeName, title, types }: { typeName: string; title: string; types: { name: string; title: string }[] }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const api = i18nApi(p.papi)
  const q = useQuery({ queryKey: i18nKeys.matrix(p.pid, p.ds, typeName), queryFn: () => api.matrix(p.ds, typeName) })
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const site = p.sites.find((s) => s.id === p.site)
  const locales = (q.data?.locales ?? p.locales.map((l) => l.id)).filter((l) => !site?.i18n?.languages?.length || site.i18n.languages.includes(l))

  const groups = useMemo(() => {
    let list = q.data?.groups ?? []
    if (p.site) list = list.filter((g) => !g.sites || g.sites.includes(p.site!))
    const s = search.trim().toLowerCase()
    if (s) list = list.filter((g) => `${g.title} ${g.id}`.toLowerCase().includes(s))
    const missing = (g: TranslationGroup) => g.missing.some((l) => locales.includes(l))
    if (filter === 'missing') list = list.filter(missing)
    if (filter === 'outdated') list = list.filter((g) => g.outdated.length > 0)
    if (filter === 'complete') list = list.filter((g) => !missing(g) && !g.outdated.length)
    return list
  }, [q.data, filter, search, p.site, locales.join()])

  const totals = useMemo(() => {
    const out: Record<string, { done: number; outdated: number; expected: number }> = {}
    for (const l of locales) out[l] = { done: 0, outdated: 0, expected: 0 }
    for (const g of q.data?.groups ?? []) {
      if (p.site && g.sites && !g.sites.includes(p.site)) continue
      for (const l of locales) {
        const c = g.translations[l]
        if (g.expected.includes(l) || c) out[l].expected++
        if (c) out[l].done++
        if (c?.state === 'outdated') out[l].outdated++
      }
    }
    return out
  }, [q.data, p.site, locales.join()])

  const create = async (g: TranslationGroup, lang: string) => {
    setBusy(`${g.id}:${lang}`)
    try {
      const r = await translatePage(p, namedType(p.schema, typeName), g.id, lang) // TES-412: tree pages ask about an untranslated parent
      if (!r) return
      const newId = (r.results.find((x) => x.operation === 'create')?.id ?? '').replace(/^drafts\./, '')
      qc.invalidateQueries({ queryKey: ['translations', p.pid, p.ds] })
      qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeName] })
      toast.success('Translation draft created', { action: newId ? { label: 'Open', onClick: () => navigate(p.to('content', typeName, newId)) } : undefined })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  return (
    <Page>
        <PageHeader
          title="Translation status" back={{ to: p.to('content', typeName), label: title }}
          description={<>One document per language. <strong>Outdated</strong> means the source was edited after the translation.{site && <> Showing {site.name}.</>}</>}
        />
        {types.length > 1 && (
          <Tabs value={typeName} onValueChange={(v) => navigate(p.to('translations', 'status', v))}>
            <TabsList>{types.map((t) => <TabsTrigger key={t.name} value={t.name}>{t.title}</TabsTrigger>)}</TabsList>
          </Tabs>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {locales.map((l) => {
            const t = totals[l]
            const pct = t?.expected ? Math.round((t.done / t.expected) * 100) : 0
            const loc = p.locales.find((x) => x.id === l)
            return (
              <div key={l} className="rounded-lg border p-3">
                <div className="flex items-baseline justify-between gap-2"><span className="text-sm font-medium">{loc?.title ?? l} <span className="font-mono text-xs text-muted-foreground uppercase">{l}</span></span><span className="text-sm tabular-nums">{pct}%</span></div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${loc?.title ?? l} coverage`}>
                  <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">{t?.done ?? 0} of {t?.expected ?? 0}{t?.outdated ? ` · ${t.outdated} outdated` : ''}</p>
              </div>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="missing">Missing</TabsTrigger>
              <TabsTrigger value="outdated">Outdated</TabsTrigger><TabsTrigger value="complete">Complete</TabsTrigger>
            </TabsList>
          </Tabs>
          <SearchField className="ml-auto w-full sm:w-64" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${title}…`} aria-label="Search" inputClassName="h-8" />
        </div>
        <DataTable label={`Translations of ${title}`} rows={q.data ? groups : undefined} rowKey={(g) => g.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} maxHeight={null} hidePager
          empty={<EmptyState icon={Languages} title={q.data?.groups.length ? 'Nothing matches' : `No ${title} documents yet`}>{q.data?.groups.length ? 'Try another filter or search.' : undefined}</EmptyState>}
          columns={[
            { id: 'document', header: 'Document', className: 'min-w-56 max-w-0', cell: (g) => <>
              <Link to={p.to('content', typeName, g.id)} className="block truncate font-medium hover:underline">{g.title || <span className="text-muted-foreground italic">Untitled</span>}</Link>
              <span className="block truncate text-xs text-muted-foreground">{g.id}{g.sites?.length ? ` · ${g.sites.join(', ')}` : ''}</span>
            </> },
            ...locales.map((l) => ({ id: `lang:${l}`, header: <span className="font-mono uppercase">{l}</span>, align: 'center', width: '7rem', cell: (g: TranslationGroup) => {
              const c = g.translations[l]
              if (!c) return !g.expected.includes(l) ? <span className="text-xs text-muted-foreground/60" title="Not served by this document's sites">n/a</span>
                : p.can('content:write') && p.canCreateType(typeName) && p.canWriteLocale(l) ? (
                  <Tooltip><TooltipTrigger asChild>
                    <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={!!busy} onClick={() => create(g, l)} aria-label={`Create ${l} translation of ${g.title}`}>
                      {busy === `${g.id}:${l}` ? <Loader2 className="animate-spin" /> : <Plus />}Create
                    </Button>
                  </TooltipTrigger><TooltipContent>Missing · create a linked draft</TooltipContent></Tooltip>
                ) : <span className="text-xs text-muted-foreground">missing</span>
              return (
                <Tooltip><TooltipTrigger asChild>
                  <Link to={p.to('content', typeName, c.id)} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-accent">
                    {/* An unpublished translation: a ring, so "draft" does not look the same as "done". */}
                    <span className={cn('size-2 rounded-full', c.state === 'up-to-date' && c.status === 'draft' ? 'border-[1.5px] border-emerald-500' : stateDot(c.state))} />
                    {c.state === 'source' ? 'source' : c.state === 'outdated' ? 'outdated' : c.status === 'draft' ? 'draft' : 'done'}
                  </Link>
                </TooltipTrigger><TooltipContent>{stateLabel(c.state)} · {c.status} · edited {ago(c.editedAt || c.updatedAt)}</TooltipContent></Tooltip>
              )
            } } satisfies Column<TranslationGroup>)),
          ] satisfies Column<TranslationGroup>[]} />
      </Page>
  )
}

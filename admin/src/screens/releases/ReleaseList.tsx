// The list of releases. Open ones are grouped by what happens next (lib/release-groups.ts), published ones by month. A
// row says when it goes live, what it does to how many documents, and whether it would publish as it is.
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, ChevronRight, Layers2, Plus, UserRoundSearch } from 'lucide-react'
import { toast } from 'sonner'
import { useSearchParams } from '@/lib/search-params'
import { useProject } from '@/lib/project'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { ago } from '@/lib/time'
import { TYPE_LABEL, formatInZone, invalidateReleases, releaseKeys, releasesApi, type ReleaseRow, type ReleaseState } from '@/lib/releases'
import { checkText, contentsText, documents, groupOpen, groupPublished, planPassed, type ReleaseGroup } from '@/lib/release-groups'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmptyState, ErrorState, Page, PageHeader } from '@/components/app/common'
import { Pagination, useTableState } from '@/components/app/data-table'
import { TONE_TEXT } from '@/components/app/ToneBadge'
import { ReleaseFormDialog } from '@/components/releases/ReleaseDialogs'
import { cn } from '@/lib/utils'
import { DayLeaf } from './release-parts'

type Tab = 'open' | 'published' | 'archived'
const TABS: Tab[] = ['open', 'published', 'archived']
const TAB_STATES: Record<Tab, ReleaseState[]> = { open: ['active', 'scheduled'], published: ['published'], archived: ['archived'] }
const SORT: Record<Tab, { sort: string; order: 'asc' | 'desc' }> = {
  open: { sort: 'publishAt', order: 'asc' }, published: { sort: 'publishedAt', order: 'desc' }, archived: { sort: 'created', order: 'desc' },
}

export function ReleaseList() {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  // TES-364: the tab, page and page size live in the URL; the server pages each tab.
  const [sp, setSp] = useSearchParams()
  const tab = TABS.find((x) => x === sp.get('tab')) ?? 'open'
  const setTab = (v: Tab) => setSp((cur) => { const n = new URLSearchParams(cur); if (v === 'open') n.delete('tab'); else n.set('tab', v); n.delete('page'); return n }, { replace: true })
  const t = useTableState({ defaultPageSize: 25, resetOn: tab })
  const pageQuery = { state: TAB_STATES[tab].join(','), page: t.page, pageSize: t.pageSize, ...SORT[tab], overview: true }
  const q = useQuery({ queryKey: releaseKeys.page(p.pid, p.ds, pageQuery), queryFn: () => releasesApi(p.pid, p.ds).page(pageQuery), placeholderData: (prev) => prev })
  const [creating, setCreating] = useState(false)
  const canWrite = p.can('content:write')
  const count = (x: Tab) => TAB_STATES[x].reduce((n, s) => n + (q.data?.counts[s] ?? 0), 0)
  // While another tab loads, the rows are still the last tab's: never under this tab's headings.
  const rows = useMemo(() => (q.data?.releases ?? []).filter((r) => TAB_STATES[tab].includes(r.state)), [q.data, tab])
  const groups: ReleaseGroup<ReleaseRow>[] = useMemo(() => (tab === 'open' ? groupOpen(rows) : tab === 'published' ? groupPublished(rows) : rows.length ? [{ key: 'archived', label: '', releases: rows }] : []), [rows, tab])
  useAssistantLocation({ screen: 'releases', label: 'Releases', params: { tab, releases: count(tab) } }) // TES-776
  return (
    <Page>
      <PageHeader title="Releases" description="Publish changes to several documents together, now or at a set time."
        actions={canWrite && <Button onClick={() => setCreating(true)}><Plus />New release</Button>} />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          {TABS.map((x) => (
            <TabsTrigger key={x} value={x} className="capitalize">{x}{count(x) > 0 && <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px] tabular-nums">{count(x)}</Badge>}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading || (q.isPlaceholderData && !rows.length) ? <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[68px] rounded-xl" />)}</div>
        : !rows.length ? (
          <EmptyState icon={Layers2} title={tab === 'open' ? 'No open releases' : tab === 'published' ? 'Nothing published from a release yet' : 'No archived releases'} variant="card"
            action={tab === 'open' && canWrite && <Button onClick={() => setCreating(true)}><Plus />Create a release</Button>}>
            {tab === 'open' ? 'Create a release, then add the documents it should publish together.' : 'Releases show up here once they reach this state.'}
          </EmptyState>
        ) : (
          <div className={cn('space-y-6', q.isPlaceholderData && 'opacity-60 transition-opacity')} data-testid="release-list">
            {groups.map((g) => (
              <section key={g.key} className="space-y-2" aria-label={g.label || 'Archived'} data-group={g.key}>
                {g.label && <h2 className="flex items-baseline gap-2 text-sm font-medium">{g.label}<span className="font-normal text-muted-foreground tabular-nums">{g.releases.length}</span>{g.hint && <span className="text-xs font-normal text-muted-foreground">{g.hint}</span>}</h2>}
                <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                  {g.releases.map((r) => <li key={r.id} data-prefetch={`release:${r.id}`}>{/* TES-787: read on hover or focus */}<Row r={r} to={p.to('releases', r.id)} /></li>)}
                </ul>
              </section>
            ))}
          </div>
        )}
      {!q.error && (q.data?.total ?? 0) > t.pageSize && (
        <Pagination page={t.page} pageSize={t.pageSize} total={q.data?.total} pageSizes={t.pageSizes} onPage={t.setPage} onPageSize={t.setPageSize} itemLabel="releases" busy={q.isFetching} />
      )}
      <ReleaseFormDialog open={creating} onOpenChange={setCreating} onSubmit={async (v) => {
        const r = await releasesApi(p.pid, p.ds).create(v)
        invalidateReleases(qc, p.pid, p.ds)
        toast.success('Release created')
        navigate(p.to('releases', r.id))
      }} />
    </Page>
  )
}

/** The time that matters for the release, over what it means. */
function timeOf(r: ReleaseRow): { at: string | null; zone?: string | null; line: string; note: string; late?: boolean } {
  if (r.state === 'archived') return { at: r.archivedAt, line: formatInZone(r.archivedAt), note: r.publishedAt ? 'Archived after it was published' : 'Archived, never published' }
  if (r.publishedAt) return { at: r.publishedAt, line: formatInZone(r.publishedAt), note: ago(r.publishedAt) }
  if (!r.publishAt || (r.state === 'active' && r.releaseType !== 'scheduled')) return { at: null, line: TYPE_LABEL[r.releaseType], note: `Edited ${ago(r.updatedAt)}` }
  const line = formatInZone(r.publishAt, r.timezone)
  if (r.waiting) return { at: r.publishAt, zone: r.timezone, line, note: 'Not published as planned', late: true }
  if (planPassed(r)) return { at: r.publishAt, zone: r.timezone, line, note: 'The planned time has passed', late: true }
  return { at: r.publishAt, zone: r.timezone, line, note: r.state === 'scheduled' ? `Publishes ${ago(r.publishAt)}` : `Planned, ${ago(r.publishAt)}` }
}

function Row({ r, to }: { r: ReleaseRow; to: string }) {
  const time = timeOf(r)
  const count = r.documentCount ?? 0
  return (
    <Link to={to} className="grid grid-cols-[2.75rem_minmax(0,1fr)_1rem] items-center gap-x-4 px-4 py-3 outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset lg:grid-cols-[2.75rem_minmax(0,1fr)_minmax(0,13rem)_minmax(0,11rem)_minmax(0,12rem)_1rem]">
      {time.at ? <DayLeaf iso={time.at} zone={time.zone} /> : <span className="flex size-11 items-center justify-center rounded-lg border border-dashed text-muted-foreground"><Layers2 className="size-4" aria-hidden /></span>}
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{r.title}</span>
        <span className="block truncate text-xs text-muted-foreground">{r.description || r.contents?.titles.join(', ')}</span>
      </span>
      <span className="min-w-0 max-lg:col-start-2">
        <span className="block truncate text-sm">{time.line}</span>
        <span className={cn('block truncate text-xs', time.late ? TONE_TEXT.warn : 'text-muted-foreground')}>{time.note}</span>
      </span>
      <span className="min-w-0 max-lg:col-start-2" title={r.contents?.titles.length ? `${r.contents.titles.join(', ')}${count > r.contents.titles.length ? ', …' : ''}` : undefined}>
        <span className="block truncate text-sm tabular-nums">{documents(count)}</span>
        {r.contents && count > 0 && <span className="block truncate text-xs text-muted-foreground">{contentsText(r.contents)}</span>}
      </span>
      <span className="min-w-0 max-lg:col-start-2"><Readiness r={r} count={count} /></span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground max-lg:col-start-3 max-lg:row-start-1" aria-hidden />
    </Link>
  )
}

function Readiness({ r, count }: { r: ReleaseRow; count: number }) {
  if (r.state === 'published' || r.state === 'archived') return r.reverts ? <span className="text-sm text-muted-foreground">Reverted a release</span> : null
  if (r.error) return <Status tone="bad">Last publish failed</Status>
  if (!r.check) return null
  const c = checkText(r.check, count)
  return <Status tone={c.tone}>{c.label}</Status>
}
function Status({ tone, children }: { tone: 'ok' | 'bad' | 'violet' | 'muted'; children: string }) {
  const Icon = tone === 'ok' ? Check : tone === 'bad' ? AlertCircle : tone === 'violet' ? UserRoundSearch : null
  return <span className={cn('flex min-w-0 items-center gap-1.5 text-sm', TONE_TEXT[tone])}>{Icon && <Icon className="size-4 shrink-0" aria-hidden />}<span className="truncate">{children}</span></span>
}

// WS-N (TES-258): project analytics. WS-A (TES-251): the tabs and filters live in AnalyticsView, shared with the
// instance-wide page (InstanceAnalyticsPage).
// 0.32 (TES-362, TES-363): one analytics component for Server admin › Analytics and the project's own Analytics page
// (/p/:pid/:ds/analytics/:tab?/:item?, Developer tools; it was Settings › Traffic). One filter bar whose state is in
// the URL, an export of exactly the view on every tab.
// TES-517 (0.70): four tabs. Overview, Requests (the log, grouped by a dimension, or live), Queries and Usage; the
// alert rules and their history are a section of the project's analytics settings (…/analytics/settings/alerts).
import { useState, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router'
import { BarChart3, CalendarRange, Images, Lock, ScrollText, Sparkles, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { REQUEST_DIM_KEYS, setDisplayTz, VIEW_PARAMS } from '@/lib/analytics'
import { PageTabs, SETTINGS_TAB } from '@/components/app/PageTabs' // TES-824
import { EmptyState, Page, PageHeader } from '@/components/app/common'
import { ExportProvider, useFilters, type ExportSpec } from './shared'
import { AnalyticsSourceProvider, useAnalyticsSource, useProjectSource } from './source'
import { FilterBar } from './FilterBar'
import { OverviewTab } from './Overview'
import { QueriesTab } from './Queries'
import { QueryDetailPage } from './QueryDetail' // TES-358
import { RequestsTab, useRequestsView } from './Requests'
import { RequestDetailPage } from './RequestDetail' // TES-357
import { UsageTab } from './Usage'
import { MediaTab } from './Media' // TES-983
import { SettingsTab } from './Settings'

export type TabId = 'overview' | 'requests' | 'queries' | 'media' | 'usage'
export const ALL_TABS: { id: TabId; label: string; icon: LucideIcon; hint: string }[] = [
  { id: 'overview', label: 'Overview', icon: BarChart3, hint: 'Health, traffic by source, top endpoints and recent errors' },
  { id: 'requests', label: 'Requests', icon: ScrollText, hint: 'The request log: as a list, grouped by endpoint, source, client, tag, tool or who, or live' },
  { id: 'queries', label: 'Queries', icon: Sparkles, hint: 'GROQ queries by fingerprint' },
  { id: 'media', label: 'Media', icon: Images, hint: 'The files websites ask for: requests, data, downloads, errors and which websites show them' },
  { id: 'usage', label: 'Usage', icon: CalendarRange, hint: 'Monthly requests, data and content' },
]

/** The project's Analytics page (Developer tools). */
export function ProjectAnalyticsPage() {
  const p = useProject()
  const { tab, item } = useParams()
  const source = useProjectSource(p.pid, p.datasets.map((d) => d.name), p.to as (...s: string[]) => string)
  if (!p.can('analytics:read')) return (
    <Page width="narrow"><EmptyState icon={Lock} title="Analytics needs analytics:read" variant="card">Project owners and admins have it. Ask one of them to grant it through a custom role or an API token.</EmptyState></Page>
  )
  return (
    <Page>
      <div className="space-y-5" data-testid="analytics-page">
        <AnalyticsSourceProvider value={source}>
          <AnalyticsView tabs={ALL_TABS.map((t) => t.id)} tab={tab} item={item} settings
            title="Analytics" description="Every call to this project's API: which endpoints and queries run, from which site, client and source, how fast, what fails, and how much you use each month." />
        </AnalyticsSourceProvider>
      </div>
    </Page>
  )
}

/** Header, tab bar, filter bar and the active tab, for whichever source the provider gives. */
export function AnalyticsView({ tabs, tab: tabParam, item, title, description, settings, extraFilters }: {
  tabs: TabId[]
  /** The URL's tab ("settings" included). */
  tab?: string
  /** TES-357/358: the URL's item (a request id under requests, a query fingerprint under queries, a section under settings). */
  item?: string
  title: string; description: ReactNode
  /** Project pages: the Settings tab (…/analytics/settings, …/analytics/settings/alerts), the last one. */
  settings?: boolean
  /** Controls placed before the filter bar (the instance page's project picker). */
  extraFilters?: ReactNode
}) {
  const src = useAnalyticsSource()
  const loc = useLocation()
  const navigate = useNavigate()
  const { f } = useFilters()
  const [exportSpec, setExportSpec] = useState<ExportSpec | null>(null)
  const view = useRequestsView()
  setDisplayTz(f.tz) // before the tabs render: every time below is in the chosen zone
  const onSettings = !!settings && tabParam === 'settings'
  const tab: TabId = tabs.includes(tabParam as TabId) ? (tabParam as TabId) : tabs[0]
  if (tabParam && !onSettings && tab !== tabParam) return <Navigate replace to={{ pathname: src.path(tab), search: loc.search }} />
  if (onSettings && item && item !== 'alerts') return <Navigate replace to={{ pathname: src.path('settings'), search: loc.search }} />

  /** Another tab, keeping the filters (and dropping the old tab's paging, sort and view options). */
  const go = (t: string, params?: Record<string, string>) => {
    const qs = new URLSearchParams(loc.search)
    for (const k of [...qs.keys()]) if (VIEW_PARAMS.has(k) || k.endsWith('.page') || k.endsWith('.sort') || k.endsWith('.order') || k.endsWith('.pageSize')) qs.delete(k)
    if (t !== 'requests') for (const k of REQUEST_DIM_KEYS) qs.delete(k)
    const fp = t === 'queries' ? params?.fingerprint : undefined // TES-358: a query link opens its detail page
    for (const [k, v] of Object.entries(params ?? {})) if (k !== 'fingerprint' || !fp) qs.set(k, v)
    navigate({ pathname: src.path(t, fp), search: qs.toString() ? `?${qs}` : '' })
  }
  const requestId = tab === 'requests' && item && /^\d+$/.test(item) ? Number(item) : null
  const showBar = !onSettings && requestId === null
  const visible = ALL_TABS.filter((t) => tabs.includes(t.id))
  const content = onSettings ? <SettingsTab section={item === 'alerts' ? 'alerts' : 'recording'} />
    : tab === 'overview' ? <OverviewTab go={go} alertsPath={settings ? src.path('settings', 'alerts') : undefined} />
    : tab === 'queries' ? (item ? <QueryDetailPage fingerprint={item} /> : <QueriesTab />)
    : tab === 'requests' ? (requestId !== null
      ? <RequestDetailPage id={requestId} listPath={src.path('requests')} detailPath={(id) => src.path('requests', String(id))} queryPath={(fp) => src.path('queries', fp)} />
      : <RequestsTab />)
    : tab === 'media' ? <MediaTab go={go} />
    : <UsageTab />
  return (
    <ExportProvider value={setExportSpec}>
      {/* TES-824: the module page pattern: the title above the tabs, Settings the last tab. */}
      <PageHeader title={title} description={description} />
      <PageTabs label="Analytics views" value={onSettings ? 'settings' : tab} onChange={(v) => go(v)}
        tabs={[...visible, ...(settings ? [SETTINGS_TAB] : [])]} testIdPrefix="analytics-tab-" />
      {showBar && (
        <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
          {extraFilters}
          <FilterBar exportSpec={exportSpec} className="min-w-0 flex-1" requestLog={tab === 'requests' && !view.groupBy && requestId === null}
            searchFor={tab === 'media' ? { placeholder: 'File, address, website…', label: 'Search files' } : undefined}
            periodNote={tab === 'usage' ? 'Calendar months in this time zone' : tab === 'requests' && view.live ? 'Requests as they arrive, times in this zone' : undefined} />
        </div>
      )}
      <div key={onSettings ? `settings-${item ?? ''}` : tab}>{content}</div>
    </ExportProvider>
  )
}

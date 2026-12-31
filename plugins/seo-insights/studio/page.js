// The Search insights page (project › Search insights): the site's search performance, every page sorted and
// searchable, the opportunities with their next steps, and the pages no other page links to. State lives in the URL
// (?tab, ?site, ?kind, ?q), so a view can be shared.
import { createElement as h, Fragment, useEffect, useState } from 'react'
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, DataTable, EmptyState, ErrorState, Input, Link, PageHeader, Select,
  SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, cn, describeError, icons, toast,
  usePluginApi, useProject, useQuery, useSearchParams, useTableState,
} from '@separecms/studio'
import {
  Delta, Freshness, KIND, KindBadge, Kpi, NAME, NotConnected, RefreshButton, Sparkline, SyncProblem, TrendChart, formatDate, keyOf, num, pct, pos,
  useRefresh, useStatus, windowText,
} from './ui.js'

const TABS = [['overview', 'Overview'], ['pages', 'Pages'], ['opportunities', 'Opportunities'], ['links', 'Unlinked pages']]

function useParam(name) {
  const [params, setParams] = useSearchParams()
  const set = (v) => setParams((cur) => { const n = new URLSearchParams(cur); if (v) n.set(name, v); else n.delete(name); if (name !== 'page') n.delete('page'); return n }, { replace: true })
  return [params.get(name) || '', set]
}

/** The page cell: the document (linked to the editor) and the URL path, or the URL alone. */
function PageCell({ r }) {
  const { to } = useProject()
  let path = r.url
  try { path = new URL(r.url).pathname } catch { /* keep */ }
  return h('div', { className: 'min-w-0' },
    r.document ? h(Link, { to: to('content', r.document.type, r.document.id), className: 'block truncate text-sm font-medium hover:underline' }, r.document.title)
      : h('p', { className: 'truncate text-sm text-muted-foreground', title: 'No document maps to this URL (a page your website renders itself, or an old URL)' }, 'No document'),
    h('a', { href: r.url, target: '_blank', rel: 'noreferrer', className: 'block truncate font-mono text-xs text-muted-foreground hover:underline', title: r.url }, path))
}

// ------------------------------------------------------------------ overview

function Overview({ site, onTab }) {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const q = useQuery({ queryKey: keyOf(pid, 'site', site), queryFn: () => api.get('/site', { query: site ? { site } : {} }), retry: false })
  if (q.isLoading) return h('div', { className: 'space-y-4' }, h('div', { className: 'grid grid-cols-2 gap-3 lg:grid-cols-4' }, [1, 2, 3, 4].map((k) => h(Skeleton, { key: k, className: 'h-20' }))), h(Skeleton, { className: 'h-48' }))
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const d = q.data
  if (!d.synced) return h(EmptyState, { icon: icons.Loader2, title: 'No data for this site yet', variant: 'card' }, 'The first refresh runs in the background. If it does not finish, the status above says why.')
  const change = (k) => (d.previous[k] ? Math.round(((d.current[k] - d.previous[k]) / d.previous[k]) * 100) : null)
  return h('div', { className: 'space-y-6' },
    h('div', { className: 'grid grid-cols-2 gap-3 lg:grid-cols-4' },
      h(Kpi, { label: 'Clicks', value: num(d.current.clicks), delta: change('clicks') }),
      h(Kpi, { label: 'Impressions', value: num(d.current.impressions), delta: change('impressions') }),
      h(Kpi, { label: 'CTR', value: pct(d.current.ctr), delta: d.previous.ctr ? Math.round((d.current.ctr - d.previous.ctr) * 1000) / 10 : null, kind: 'points' }),
      h(Kpi, { label: 'Avg. position', value: pos(d.current.position), delta: d.current.position != null && d.previous.position != null ? Math.round((d.previous.position - d.current.position) * 10) / 10 : null, kind: 'position' })),
    h(Card, null,
      h(CardHeader, null, h(CardTitle, { className: 'text-base' }, h('h2', null, 'Daily clicks and impressions')), h(CardDescription, null, `${formatDate(d.window.start)} – ${formatDate(d.window.end)}, ${d.properties.join(', ')}`)),
      h(CardContent, null, h(TrendChart, { rows: d.daily.map((x) => ({ label: formatDate(x.date), clicks: x.clicks, impressions: x.impressions })), label: 'Daily clicks and impressions' }))),
    h('div', { className: 'grid gap-6 lg:grid-cols-2' },
      h(Card, null,
        h(CardHeader, null, h(CardTitle, { className: 'text-base' }, h('h2', null, 'Opportunities')), h(CardDescription, null, 'Pages worth a look, by the advice they get.')),
        h(CardContent, null, h('ul', { className: 'divide-y rounded-lg border' }, Object.entries(d.opportunities).map(([kind, n]) => h('li', { key: kind },
          h('button', { type: 'button', onClick: () => onTab('opportunities', kind), className: 'flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none', 'data-kind': kind },
            h(KindBadge, { kind }), h('span', { className: 'tabular-nums text-muted-foreground' }, `${num(n)} page${n === 1 ? '' : 's'}`))))))),
      h(Card, null,
        h(CardHeader, null, h(CardTitle, { className: 'text-base' }, h('h2', null, 'Top queries')), h(CardDescription, null, 'Last 28 days, by clicks.')),
        h(CardContent, null, d.queries.length ? h('ul', { className: 'divide-y rounded-lg border' }, d.queries.slice(0, 10).map((x) => h('li', { key: x.query, className: 'flex items-center justify-between gap-3 px-3 py-2 text-sm' },
          h('span', { className: 'min-w-0 truncate', title: x.query }, x.query),
          h('span', { className: 'flex shrink-0 items-center gap-2 tabular-nums' }, num(x.clicks), h(Delta, { value: x.change.clicks })))))
          : h('p', { className: 'text-sm text-muted-foreground' }, 'No queries yet.')))),
    h(Card, null,
      h(CardHeader, { className: 'flex flex-row items-start justify-between gap-3 space-y-0' },
        h('div', { className: 'space-y-1' }, h(CardTitle, { className: 'text-base' }, h('h2', null, 'Top pages')), h(CardDescription, null, `${num(d.pages)} pages with search data${d.pagesInSearch > d.pages ? ` (the top ${num(d.pages)} of ${num(d.pagesInSearch)})` : ''}.`)),
        h(Button, { size: 'sm', variant: 'outline', onClick: () => onTab('pages') }, 'All pages')),
      h(CardContent, null, h('ul', { className: 'divide-y rounded-lg border' }, d.topPages.map((r) => h('li', { key: r.url, className: 'flex items-center justify-between gap-3 px-3 py-2' },
        h(PageCell, { r }),
        h('div', { className: 'flex shrink-0 items-center gap-3' },
          h(Sparkline, { values: r.trend, label: `Weekly clicks of ${r.url}`, className: 'hidden w-20 sm:block' }),
          h('span', { className: 'w-12 text-right text-sm tabular-nums' }, num(r.current.clicks)), h(Delta, { value: r.change.clicks, className: 'w-12 justify-end' }))))))))
}

// ------------------------------------------------------------------ pages

const PAGE_COLUMNS = [
  { id: 'page', header: 'Page', primary: true, cell: (r) => h(PageCell, { r }) },
  { id: 'clicks', header: 'Clicks', align: 'right', sortable: true, className: 'tabular-nums', cell: (r) => num(r.current.clicks) },
  { id: 'change', header: 'Change', align: 'right', sortable: true, title: 'Clicks against the 28 days before', cell: (r) => h(Delta, { value: r.change.clicks }) },
  { id: 'impressions', header: 'Impressions', align: 'right', sortable: true, showFrom: 'md', className: 'tabular-nums', cell: (r) => num(r.current.impressions) },
  { id: 'ctr', header: 'CTR', align: 'right', sortable: true, showFrom: 'lg', className: 'tabular-nums', cell: (r) => pct(r.current.ctr) },
  { id: 'position', header: 'Position', align: 'right', sortable: true, firstOrder: 'asc', showFrom: 'lg', className: 'tabular-nums', cell: (r) => pos(r.current.position) },
  { id: 'trend', header: '13 weeks', showFrom: 'xl', width: '7rem', cell: (r) => h(Sparkline, { values: r.trend, label: `Weekly clicks: ${r.trend.join(', ')}` }) },
]

function SearchBox({ value, onChange, label, placeholder }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  useEffect(() => { const t = setTimeout(() => { if (text !== value) onChange(text) }, 300); return () => clearTimeout(t) }, [text]) // eslint-disable-line react-hooks/exhaustive-deps
  return h('div', { className: 'relative w-full sm:w-72' },
    h(icons.Search, { className: 'pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground', 'aria-hidden': true }),
    h(Input, { type: 'search', value: text, onChange: (e) => setText(e.target.value), placeholder, 'aria-label': label, className: 'pl-8' }))
}

function Pages({ site }) {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const [q, setQ] = useParam('q')
  const t = useTableState({ defaultPageSize: 25, pageSizes: [25, 50, 100], defaultSort: 'clicks', resetOn: { q, site } })
  const query = useQuery({
    queryKey: keyOf(pid, 'pages', site, q, t.query),
    queryFn: () => api.get('/pages', { query: { ...t.query, ...(site ? { site } : {}), ...(q ? { q } : {}) } }),
    placeholderData: (prev) => prev,
    retry: false,
  })
  return h('section', { className: 'space-y-3', 'aria-label': 'Pages' },
    h('div', { className: 'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between' },
      h('p', { className: 'text-sm text-muted-foreground' }, 'Every page with search data in the last 13 weeks. Sort by a column; search finds URLs and queries.'),
      h(SearchBox, { value: q, onChange: setQ, label: 'Search pages and queries', placeholder: 'URL or query' })),
    h(DataTable, {
      label: 'Pages', columns: PAGE_COLUMNS, rows: query.data?.items, total: query.data?.total, rowKey: (r) => r.url, state: t,
      loading: query.isLoading, fetching: query.isFetching && !query.isLoading, error: query.error, onRetry: () => query.refetch(),
      empty: q ? h(EmptyState, { icon: icons.Search, title: 'No pages match', action: h(Button, { variant: 'outline', size: 'sm', onClick: () => setQ('') }, 'Clear the search') })
        : h(EmptyState, { icon: icons.Search, title: 'No pages with search data yet' }, 'Google shows new pages in search after days to weeks.'),
      rowProps: (r) => ({ 'data-url': r.url }), itemLabel: 'pages', maxHeight: null,
    }))
}

// ------------------------------------------------------------------ opportunities

const OPP_COLUMNS = [
  { id: 'page', header: 'Page', primary: true, cell: (r) => h(PageCell, { r }) },
  { id: 'kind', header: 'Advice', cell: (r) => h('div', { className: 'min-w-0 space-y-1' }, h(KindBadge, { kind: r.kind }), h('p', { className: 'max-w-md text-xs text-muted-foreground whitespace-normal' }, r.detail)) },
  { id: 'action', header: 'Next step', showFrom: 'lg', cell: (r) => h('p', { className: 'max-w-md text-sm whitespace-normal' }, r.action) },
  { id: 'potential', header: 'Potential', align: 'right', className: 'tabular-nums', title: 'Clicks a month it could gain or win back (an estimate)', cell: (r) => (r.potential ? `+${num(r.potential)}` : '–') },
]

function Opportunities({ site }) {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const [kind, setKind] = useParam('kind')
  const t = useTableState({ defaultPageSize: 25, pageSizes: [25, 50, 100], resetOn: { kind, site } })
  const q = useQuery({
    queryKey: keyOf(pid, 'opportunities', site, kind, t.page, t.pageSize),
    queryFn: () => api.get('/opportunities', { query: { page: t.page, pageSize: t.pageSize, ...(site ? { site } : {}), ...(kind ? { kind } : {}) } }),
    placeholderData: (prev) => prev,
    retry: false,
  })
  const counts = q.data?.counts ?? {}
  return h('section', { className: 'space-y-3', 'aria-label': 'Opportunities' },
    h('div', { className: 'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between' },
      h('p', { className: 'text-sm text-muted-foreground' }, 'Pages that could get more clicks, the biggest first. Thresholds are in the plugin settings.'),
      h(Select, { value: kind || 'all', onValueChange: (v) => setKind(v === 'all' ? '' : v) },
        h(SelectTrigger, { className: 'w-full sm:w-56', 'aria-label': 'Kind of advice', 'data-testid': 'seo-insights-kind' }, h(SelectValue)),
        h(SelectContent, null, h(SelectItem, { value: 'all' }, 'All advice'),
          ['low-ctr', 'almost-page-one', 'decaying'].map((k) => h(SelectItem, { key: k, value: k }, `${KIND[k].label}${counts[k] !== undefined ? ` (${counts[k]})` : ''}`))))),
    h(DataTable, {
      label: 'Opportunities', columns: OPP_COLUMNS, rows: q.data?.items, total: q.data?.total, rowKey: (r) => `${r.kind}:${r.url}`, state: t,
      loading: q.isLoading, fetching: q.isFetching && !q.isLoading, error: q.error, onRetry: () => q.refetch(),
      empty: h(EmptyState, { icon: icons.CheckCircle2, title: kind ? 'No page gets this advice' : 'Nothing stands out' }, 'Pages show up here when their numbers cross the thresholds.'),
      rowProps: (r) => ({ 'data-kind': r.kind }), itemLabel: 'opportunities', maxHeight: null,
    }))
}

// ------------------------------------------------------------------ unlinked pages

const ORPHAN_COLUMNS = [
  { id: 'title', header: 'Page', primary: true, cell: (r) => h(PageCell, { r: { url: r.url, document: { id: r.id, type: r.type, title: r.title } } }) },
  { id: 'type', header: 'Type', showFrom: 'md', cell: (r) => h(Badge, { variant: 'secondary', className: 'font-normal' }, r.type) },
  { id: 'lang', header: 'Language', showFrom: 'lg', cell: (r) => (r.lang ? r.lang.toUpperCase() : '–') },
]

function Unlinked({ site }) {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const t = useTableState({ defaultPageSize: 25, pageSizes: [25, 50, 100], resetOn: { site } })
  const q = useQuery({
    queryKey: keyOf(pid, 'orphans', site, t.page, t.pageSize),
    queryFn: () => api.get('/orphans', { query: { page: t.page, pageSize: t.pageSize, ...(site ? { site } : {}) } }),
    placeholderData: (prev) => prev,
    retry: false,
  })
  return h('section', { className: 'space-y-3', 'aria-label': 'Unlinked pages' },
    h('p', { className: 'text-sm text-muted-foreground' }, 'Published pages that no other page and no menu links to. Open one and use its SEO insights panel › Links to find pages that should link to it. Works without Google.',
      q.data?.corpus?.truncated ? ` This site has more pages than the check reads (${num(q.data.corpus.documents)}): a page listed here may have a link from one of the others.` : null),
    h(DataTable, {
      label: 'Unlinked pages', columns: ORPHAN_COLUMNS, rows: q.data?.items, total: q.data?.total, rowKey: (r) => r.id, state: t,
      loading: q.isLoading, fetching: q.isFetching && !q.isLoading, error: q.error, onRetry: () => q.refetch(),
      empty: h(EmptyState, { icon: icons.Link, title: 'Every page has a link to it' }), itemLabel: 'pages', maxHeight: null,
    }))
}

// ------------------------------------------------------------------ the page

function TestConnection() {
  const api = usePluginApi(NAME)
  const [state, setState] = useState({ busy: false, r: null })
  const run = async () => {
    setState({ busy: true, r: null })
    try {
      const r = await api.get('/connection')
      setState({ busy: false, r })
      if (r.ok) toast.success('Connected', { description: `${r.email} reads ${r.properties.length} propert${r.properties.length === 1 ? 'y' : 'ies'}.` })
      else toast.error('Connected, with problems', { description: r.sites.filter((s) => s.error).map((s) => s.error.message).join(' ') })
    } catch (e) {
      const d = describeError(e)
      toast.error(d.title, { description: d.description })
      setState({ busy: false, r: null })
    }
  }
  return h(Fragment, null,
    h(Button, { size: 'sm', variant: 'outline', onClick: run, disabled: state.busy, 'data-testid': 'seo-insights-test' },
      h(state.busy ? icons.Loader2 : icons.Zap, { className: cn(state.busy && 'animate-spin'), 'aria-hidden': true }), 'Test connection'))
}

function StatusLine({ s }) {
  const problems = (s.sites ?? []).filter((x) => x.error)
  return h('div', { className: 'space-y-3' },
    h('div', { className: 'flex flex-wrap items-center gap-x-3 gap-y-1 text-sm' },
      h(Badge, { variant: 'outline', className: 'gap-1 border-emerald-500/40 bg-emerald-500/10 font-medium text-emerald-700 dark:text-emerald-400' }, h(icons.CheckCircle2, { className: 'size-3', 'aria-hidden': true }), 'Search Console connected'),
      s.email ? h('span', { className: 'min-w-0 truncate font-mono text-xs text-muted-foreground', title: 'The service account' }, s.email) : null,
      h(Freshness, { s }),
      s.running ? h('span', { className: 'flex items-center gap-1 text-xs text-muted-foreground', role: 'status' }, h(icons.Loader2, { className: 'size-3 animate-spin', 'aria-hidden': true }), 'Refreshing…') : null,
      null), // TES-825: the settings are the page header's Settings, one route
    s.error ? h(SyncProblem, { error: s.error }) : null,
    problems.filter((p) => !s.error || p.error.code !== s.error.code).map((p) => h(SyncProblem, { key: p.site, error: p.error, site: p.site || 'default' })))
}

export function InsightsTool() {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const st = useStatus()
  const refresh = useRefresh()
  const [tab, setTabParam] = useParam('tab')
  const [site, setSite] = useParam('site')
  const [, setParams] = useSearchParams()
  const s = st.data
  const sitesQ = useQuery({ queryKey: keyOf(pid, 'site', '', 'sites'), queryFn: () => api.get('/site'), enabled: !!s?.connected, retry: false, select: (d) => d.sites ?? [] })
  const sites = sitesQ.data ?? []
  const current = TABS.some(([k]) => k === tab) ? tab : 'overview'
  const onTab = (k, kind) => setParams((cur) => { const n = new URLSearchParams(); if (cur.get('site')) n.set('site', cur.get('site')); if (k !== 'overview') n.set('tab', k); if (kind) n.set('kind', kind); return n })
  const { can, to } = useProject()
  return h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8', 'data-testid': 'seo-insights-page' },
    h(PageHeader, {
      title: 'Search insights',
      description: 'How your pages do in Google Search, what to improve first, and which pages need links. The page itself is the SEO plugin\'s job.',
      actions: h('div', { className: 'flex flex-wrap gap-2' }, s?.connected && can('admin') ? h(TestConnection) : null, h(RefreshButton, { s, refresh }),
        can('admin') ? h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: to('settings', 'plugin-settings', NAME), 'data-testid': 'tool-settings' }, h(icons.Settings, { className: 'size-4', 'aria-hidden': true }), 'Settings')) : null),
    }),
    st.isLoading ? h(Skeleton, { className: 'h-40 rounded-xl' })
      : st.error ? h(ErrorState, { error: st.error, onRetry: () => st.refetch() })
      : h(Fragment, null,
        s.connected ? h(StatusLine, { s }) : h(NotConnected, { s }),
        h('div', { className: 'flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between' },
          h(Tabs, { value: current, onValueChange: (v) => onTab(v) },
            h('div', { className: '-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0' }, h(TabsList, null, TABS.map(([k, label]) => h(TabsTrigger, { key: k, value: k, disabled: !s.connected && k !== 'links', 'data-testid': `seo-insights-tab-${k}` }, label))))),
          sites.length > 1 ? h(Select, { value: site || sites[0].id, onValueChange: (v) => setSite(v === sites[0].id ? '' : v) },
            h(SelectTrigger, { className: 'w-full sm:w-56', 'aria-label': 'Site' }, h(SelectValue)),
            h(SelectContent, null, sites.map((x) => h(SelectItem, { key: x.id, value: x.id }, x.url ? `${x.id} · ${x.url.replace(/^https?:\/\//, '')}` : x.id)))) : null),
        !s.connected && current !== 'links' ? h(Unlinked, { site })
          : current === 'overview' ? h(Overview, { site, onTab })
          : current === 'pages' ? h(Pages, { site })
          : current === 'opportunities' ? h(Opportunities, { site })
          : h(Unlinked, { site })))
}


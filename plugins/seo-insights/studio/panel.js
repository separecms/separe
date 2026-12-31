// The SEO insights document panel: search performance of the page (Search Console), its opportunities with the next
// step, top queries, and the content tab (prominent words and internal link suggestions both ways).
import { createElement as h, Fragment, useState } from 'react'
import {
  Badge, Button, CopyButton, EmptyState, ErrorState, Link, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, Tabs, TabsContent,
  TabsList, TabsTrigger, cn, describeError, icons, toast, usePluginApi, usePluginOptions, useProject, useQuery,
} from '@separecms/studio'
import { Delta, Freshness, KindBadge, Kpi, NAME, NotConnected, RefreshButton, Sparkline, SyncProblem, keyOf, num, pct, pos, useRefresh, useStatus, windowText } from './ui.js'

const baseId = (id) => String(id ?? '').replace(/^drafts\./, '')

function TitleSuggestions({ id, url }) {
  const api = usePluginApi(NAME)
  const [state, setState] = useState({ busy: false, data: null })
  const run = async () => {
    setState({ busy: true, data: null })
    try { setState({ busy: false, data: await api.post(`/documents/${encodeURIComponent(id)}/title-suggestions`, { url }) }) } catch (e) {
      const d = describeError(e)
      toast.error(d.title, { description: d.description })
      setState({ busy: false, data: null })
    }
  }
  return h('div', { className: 'space-y-2' },
    h(Button, { size: 'sm', variant: 'outline', onClick: run, disabled: state.busy, 'data-testid': 'seo-insights-suggest-titles' },
      h(state.busy ? icons.Loader2 : icons.Sparkles, { className: cn(state.busy && 'animate-spin'), 'aria-hidden': true }), state.busy ? 'Writing titles…' : 'Suggest titles with AI'),
    state.data?.titles?.length ? h('ul', { className: 'space-y-1.5', 'aria-label': 'Suggested titles' }, state.data.titles.map((t) => h('li', { key: t.title, className: 'flex items-start justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5' },
      h('span', { className: 'min-w-0 text-sm' }, t.title, h('span', { className: cn('ml-1.5 text-xs tabular-nums', t.length > 60 ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground') }, `${t.length}`)),
      h(CopyButton, { text: t.title, label: 'Copy title', size: 'icon-sm', variant: 'ghost', className: 'shrink-0' })))) : null)
}

function Opportunity({ op, id, url, ai, canWrite }) {
  return h('li', { className: 'space-y-1.5 rounded-lg border p-3', 'data-opportunity': op.kind },
    h('div', { className: 'flex flex-wrap items-center gap-2' }, h(KindBadge, { kind: op.kind }), h('span', { className: 'text-sm font-medium' }, op.title)),
    h('p', { className: 'text-xs text-muted-foreground' }, op.detail),
    h('p', { className: 'text-sm' }, op.action),
    op.potential ? h('p', { className: 'text-xs text-muted-foreground' }, `About ${num(op.potential)} more clicks a month.`) : null,
    (op.kind === 'low-ctr' || op.kind === 'query-not-in-title') && ai && canWrite ? h(TitleSuggestions, { id, url }) : null)
}

function Queries({ queries }) {
  if (!queries?.length) return h('p', { className: 'text-sm text-muted-foreground' }, 'No queries yet. Google leaves out rare queries for privacy.')
  return h('div', { className: 'overflow-hidden rounded-lg border' },
    h('table', { className: 'w-full table-fixed text-sm', 'aria-label': 'Top queries, last 28 days' },
      h('thead', { className: 'bg-muted/50 text-xs text-muted-foreground' }, h('tr', null,
        h('th', { scope: 'col', className: 'px-2.5 py-1.5 text-left font-medium' }, 'Query'),
        h('th', { scope: 'col', className: 'w-14 px-2 py-1.5 text-right font-medium', title: 'Clicks' }, 'Clicks'),
        h('th', { scope: 'col', className: 'w-14 px-2 py-1.5 text-right font-medium', title: 'Impressions' }, 'Impr.'),
        h('th', { scope: 'col', className: 'w-12 px-2.5 py-1.5 text-right font-medium', title: 'Average position' }, 'Pos.'))),
      h('tbody', { className: 'divide-y' }, queries.map((q) => h('tr', { key: q.query },
        h('td', { className: 'truncate px-2.5 py-1.5', title: q.query }, q.query),
        h('td', { className: 'px-2 py-1.5 text-right tabular-nums' }, num(q.clicks)),
        h('td', { className: 'px-2 py-1.5 text-right tabular-nums text-muted-foreground' }, num(q.impressions)),
        h('td', { className: 'px-2.5 py-1.5 text-right tabular-nums text-muted-foreground' }, pos(q.position)))))))
}

function PagePerformance({ page, id, s }) {
  const { can } = useProject()
  if (!page.data) {
    return h(EmptyState, { icon: icons.Search, title: page.synced ? 'No search data for this URL yet' : 'Not fetched yet', className: 'py-6' },
      h('span', { className: 'block break-all font-mono text-xs' }, page.url),
      h('span', { className: 'mt-1 block' }, page.synced ? 'Google has shown it in no search in the last 13 weeks. New pages take days to weeks; check that it is indexed in Search Console.' : 'The first refresh has not finished. It runs in the background.'))
  }
  const c = page.current
  return h('div', { className: 'space-y-5' },
    h('div', { className: 'grid grid-cols-2 gap-2' },
      h(Kpi, { label: 'Clicks', value: num(c.clicks), delta: page.change.clicks }),
      h(Kpi, { label: 'Impressions', value: num(c.impressions), delta: page.change.impressions }),
      h(Kpi, { label: 'CTR', value: pct(c.ctr), delta: page.change.ctr, kind: 'points', hint: 'Clicks per impression' }),
      h(Kpi, { label: 'Avg. position', value: pos(c.position), delta: page.change.position, kind: 'position', hint: 'Lower is better; 1 is the top result' })),
    h('div', { className: 'space-y-1' },
      h('div', { className: 'flex items-center justify-between text-xs text-muted-foreground' }, h('span', null, 'Clicks per week, 13 weeks'), h('span', { className: 'tabular-nums' }, num(page.trend.reduce((a, t) => a + t.clicks, 0)))),
      h(Sparkline, { values: page.trend.map((t) => t.clicks), label: `Clicks per week for 13 weeks: ${page.trend.map((t) => t.clicks).join(', ')}` })),
    h('section', { className: 'space-y-2', 'aria-labelledby': 'si-ops' },
      h('h3', { id: 'si-ops', className: 'text-sm font-semibold' }, 'What to improve'),
      page.opportunities.length
        ? h('ul', { className: 'space-y-2' }, page.opportunities.map((op) => h(Opportunity, { key: op.kind, op, id, url: page.url, ai: s.ai, canWrite: can('content:write') })))
        : h('p', { className: 'flex items-center gap-1.5 text-sm text-muted-foreground' }, h(icons.CheckCircle2, { className: 'size-4 text-emerald-600', 'aria-hidden': true }), 'Nothing stands out. Keep the content current.')),
    h('section', { className: 'space-y-2', 'aria-labelledby': 'si-queries' },
      h('h3', { id: 'si-queries', className: 'text-sm font-semibold' }, 'Top queries'),
      h(Queries, { queries: page.queries })))
}

function SearchTab({ id }) {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const st = useStatus()
  const refresh = useRefresh()
  const s = st.data
  const q = useQuery({ queryKey: keyOf(pid, 'document', id, s?.syncedAt), queryFn: () => api.get(`/documents/${encodeURIComponent(id)}`), enabled: !!s?.connected, retry: false })
  const [pick, setPick] = useState(null)
  if (st.isLoading) return h(PanelSkeleton)
  if (st.error) return h(ErrorState, { error: st.error, onRetry: () => st.refetch() })
  if (!s.connected) return h(NotConnected, { s, compact: true })
  if (q.isLoading) return h(PanelSkeleton)
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const d = q.data
  const header = h('div', { className: 'flex flex-wrap items-center justify-between gap-2' },
    h('div', { className: 'min-w-0' }, h('p', { className: 'text-xs text-muted-foreground' }, `Last 28 days${s.window ? ` (${windowText(s.window)})` : ''} against the 28 before`), h(Freshness, { s })),
    h(RefreshButton, { s, refresh }))
  const problem = s.error && !s.syncedAt ? h(SyncProblem, { error: s.error }) : null
  if (!d.published) return h('div', { className: 'space-y-4' }, header, problem, h(EmptyState, { icon: icons.Globe, title: 'No URL yet', className: 'py-6' }, 'Search data appears once the document is published at a URL (its type needs a permalink under Settings › Languages & URLs).'))
  if (!s.syncedAt) return h('div', { className: 'space-y-4' }, header, problem ?? h(EmptyState, { icon: icons.Loader2, title: 'Fetching search data', className: 'py-6' }, 'The first refresh runs in the background and takes up to a minute.'))
  const pages = d.pages
  const current = pages.find((p) => p.url === pick) ?? pages.find((p) => p.data) ?? pages[0]
  return h('div', { className: 'space-y-4' }, header, s.error ? h(SyncProblem, { error: s.error }) : null,
    pages.length > 1 ? h(Select, { value: current.url, onValueChange: setPick },
      h(SelectTrigger, { className: 'w-full', 'aria-label': 'Page (language or site)' }, h(SelectValue)),
      h(SelectContent, null, pages.map((p) => h(SelectItem, { key: p.url, value: p.url }, `${[p.lang?.toUpperCase(), p.site].filter(Boolean).join(' · ')}${p.data ? ` · ${num(p.current.clicks)} clicks` : ' · no data'}`)))) : null,
    pages.length === 1 ? h('p', { className: 'truncate font-mono text-xs text-muted-foreground', title: current.url }, current.url) : null,
    h(PagePerformance, { page: current, id, s }))
}


function DocLink({ d }) {
  const { to } = useProject()
  return h('li', { className: 'flex items-start justify-between gap-2 px-3 py-2' },
    h('div', { className: 'min-w-0' },
      d.type ? h(Link, { to: to('content', d.type, d.id), className: 'block truncate text-sm font-medium hover:underline' }, d.title || d.id) : h('p', { className: 'truncate text-sm font-medium' }, d.title || d.id),
      d.shared?.length ? h('p', { className: 'truncate text-xs text-muted-foreground' }, `Shared: ${d.shared.join(', ')}`) : null),
    d.url ? h(CopyButton, { text: d.url, label: `Copy the URL of ${d.title || d.id}`, size: 'icon-sm', variant: 'ghost', className: 'shrink-0' }) : null)
}

function LinksTab({ id }) {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  const q = useQuery({ queryKey: keyOf(pid, 'links', id), queryFn: () => api.get(`/documents/${encodeURIComponent(id)}/links`), retry: false, staleTime: 60_000 })
  if (q.isLoading) return h(PanelSkeleton)
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const d = q.data
  const list = (title, rows, empty, testId) => h('section', { className: 'space-y-2', 'aria-label': title, 'data-testid': testId },
    h('h3', { className: 'text-sm font-semibold' }, title),
    rows.length ? h('ul', { className: 'divide-y rounded-lg border' }, rows.map((r) => h(DocLink, { key: r.id, d: r }))) : h('p', { className: 'text-sm text-muted-foreground' }, empty))
  return h('div', { className: 'space-y-5' },
    h('section', { className: 'space-y-2', 'aria-labelledby': 'si-words' },
      h('h3', { id: 'si-words', className: 'text-sm font-semibold' }, 'Prominent words'),
      d.words.length
        ? h('ul', { className: 'flex flex-wrap gap-1.5' }, d.words.map((w) => h('li', { key: w.word }, h(Badge, { variant: 'secondary', className: 'font-normal' }, w.word, h('span', { className: 'ml-1 tabular-nums text-muted-foreground' }, w.count)))))
        : h('p', { className: 'text-sm text-muted-foreground' }, 'Write a few paragraphs to see the words this page is about.'),
      d.words.length ? h('p', { className: 'text-xs text-muted-foreground' }, 'Do they match what the page should rank for? If not, the text is about something else.') : null),
    h('div', { className: 'grid grid-cols-2 gap-2' },
      h(Kpi, { label: 'Pages linking here', value: num(d.inbound), hint: 'Published pages with a link or reference to this one' }),
      h(Kpi, { label: 'Links to pages', value: num(d.outbound) })),
    d.published && d.inbound === 0 && !d.inMenu ? h('p', { className: 'rounded-md bg-amber-500/10 px-2.5 py-1.5 text-sm text-amber-800 dark:text-amber-300' }, 'No other page links here. Search engines and readers find it only through the sitemap; add links from the related pages below.') : null,
    list('Link to these pages', d.linkTo, d.linked ? 'This page already links to its most related pages.' : 'No related published pages yet.', 'seo-insights-link-to'),
    list('Pages that could link here', d.linkFrom, 'No related page is missing a link to this one.', 'seo-insights-link-from'),
    h('p', { className: 'text-xs text-muted-foreground' }, `Compared with ${num(d.corpus.documents)} published pages${d.corpus.truncated ? ' (the first 3,000)' : ''}, by their prominent words.`))
}

function PanelSkeleton() {
  return h('div', { className: 'space-y-3', 'aria-busy': true, 'aria-label': 'Loading' }, h(Skeleton, { className: 'h-4 w-40' }),
    h('div', { className: 'grid grid-cols-2 gap-2' }, h(Skeleton, { className: 'h-16' }), h(Skeleton, { className: 'h-16' }), h(Skeleton, { className: 'h-16' }), h(Skeleton, { className: 'h-16' })),
    h(Skeleton, { className: 'h-24' }))
}

export function InsightsPanel({ id, document, typeDef }) {
  const options = usePluginOptions(NAME)
  const { can, to } = useProject()
  const [tab, setTab] = useState('search')
  const docId = baseId(id ?? document?._id)
  const types = Array.isArray(options.types) ? options.types : []
  if (types.length && !types.includes(typeDef?.name)) {
    return h(EmptyState, { icon: icons.Info, title: 'Not covered', className: 'py-6' }, `SEO insights cover ${types.join(', ')}.`,
      can('admin') ? h(Fragment, null, ' ', h(Link, { to: to('settings', 'plugin-settings', NAME, 'analysis'), className: 'underline underline-offset-2' }, 'Change it in the settings'), '.') : null)
  }
  return h(Tabs, { value: tab, onValueChange: setTab, className: 'space-y-4', 'data-testid': 'seo-insights-panel' },
    h(TabsList, { className: 'grid w-full grid-cols-2' }, h(TabsTrigger, { value: 'search' }, 'Search'), h(TabsTrigger, { value: 'links' }, 'Links')),
    h(TabsContent, { value: 'search' }, tab === 'search' ? h(SearchTab, { id: docId }) : null),
    h(TabsContent, { value: 'links' }, tab === 'links' ? h(LinksTab, { id: docId }) : null))
}


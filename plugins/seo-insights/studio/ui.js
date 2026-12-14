// Shared pieces of the SEO insights Studio module: data hooks, number formats, change badges, a sparkline, a trend
// chart and the "not connected" card. Plain browser module (no JSX, no build step).
import { createElement as h, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Link, Tooltip, TooltipContent, TooltipTrigger, ago, cn, describeError, fullDate, icons, shortDate, toast,
  usePluginApi, useProject, useQuery, useQueryClient,
} from '@separecms/studio'

export const NAME = 'seo-insights'
export const TOOL = 'insights'
export const keyOf = (pid, ...rest) => ['plugin', NAME, pid, ...rest]

// ------------------------------------------------------------------ data

/** Connection and refresh state; polls while a refresh runs. */
export function useStatus() {
  const { pid } = useProject()
  const api = usePluginApi(NAME)
  return useQuery({
    queryKey: keyOf(pid, 'status'),
    queryFn: () => api.get('/status'),
    refetchInterval: (q) => (q.state.data?.running ? 4_000 : 120_000),
    staleTime: 30_000,
  })
}

/** "Refresh now" with toasts; refreshes every insights query afterwards. */
export function useRefresh() {
  const { pid, can } = useProject()
  const api = usePluginApi(NAME)
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      const r = await api.post('/sync')
      if (r.running) toast.info('Refreshing in the background', { description: 'Large sites take a minute. The numbers update when it is done.' })
      else if (r.error) toast.error('The refresh failed', { description: [r.error.message, r.error.hint].filter(Boolean).join(' ') })
      else toast.success('Search data refreshed', { description: `Data up to ${formatDate(r.window?.end)}.` })
    } catch (e) {
      const d = describeError(e)
      toast.error(d.title, { description: d.description })
    } finally {
      setBusy(false)
      qc.invalidateQueries({ queryKey: keyOf(pid) })
    }
  }
  return { allowed: can('content:write'), busy, run }
}

// ------------------------------------------------------------------ formats

const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export const num = (n) => (n == null ? '–' : n >= 10_000 ? compact.format(n) : nf.format(n))
export const pct = (n) => (n == null ? '–' : `${(n * 100).toFixed(n >= 0.1 ? 0 : 1)}%`)
export const pos = (n) => (n == null ? '–' : n.toFixed(1))
/** A day of the search data ("2026-12-08") in the person's date format, the Studio's shortDate (TES-836). */
export const formatDate = (iso) => shortDate(iso)
export const windowText = (w) => (w ? `${formatDate(w.currentStart ?? w.start)} – ${formatDate(w.end)}` : '')

/**
 * A change badge. `kind`: `percent` (clicks, impressions), `points` (CTR, in percentage points) or `position` (places
 * gained; positive is better). Green is better, amber is worse.
 */
export function Delta({ value, kind = 'percent', className }) {
  if (value == null) return h('span', { className: cn('text-xs text-muted-foreground', className) }, 'new')
  const up = value > 0
  const flat = value === 0 || (kind === 'percent' && Math.abs(value) < 1)
  const text = kind === 'percent' ? `${Math.abs(value)}%` : kind === 'points' ? `${Math.abs(value).toFixed(1)} pt` : `${Math.abs(value).toFixed(1)}`
  const label = flat ? 'No change' : kind === 'position' ? `${up ? 'Up' : 'Down'} ${text} places` : `${up ? 'Up' : 'Down'} ${text}`
  const Icon = flat ? null : up ? icons.TrendingUp : icons.TrendingDown
  return h('span', {
    className: cn('inline-flex items-center gap-0.5 text-xs font-medium tabular-nums', flat ? 'text-muted-foreground' : up ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400', className),
    title: `${label} against the 28 days before`,
  }, Icon ? h(Icon, { className: 'size-3', 'aria-hidden': true }) : null, h('span', { className: 'sr-only' }, `${label}. `), h('span', { 'aria-hidden': true }, flat ? '±0' : `${up ? '+' : '−'}${text}`))
}

/** One number with its change: clicks, impressions, CTR or position. */
export function Kpi({ label, value, delta, kind, hint, className }) {
  return h('div', { className: cn('min-w-0 rounded-lg border bg-card px-3 py-2.5', className), title: hint },
    h('div', { className: 'truncate text-xs text-muted-foreground' }, label),
    h('div', { className: 'flex flex-wrap items-baseline gap-x-2' },
      h('span', { className: 'text-lg font-semibold tabular-nums' }, value),
      delta !== undefined ? h(Delta, { value: delta, kind }) : null))
}

const points = (values, w, hgt, pad = 2) => {
  const max = Math.max(1, ...values)
  const step = values.length > 1 ? (w - pad * 2) / (values.length - 1) : 0
  return values.map((v, i) => [pad + i * step, hgt - pad - (v / max) * (hgt - pad * 2)])
}
const path = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')

/** A small line of weekly values (no axes). */
export function Sparkline({ values, label, className }) {
  const v = (values ?? []).map((x) => x ?? 0)
  if (v.length < 2) return null
  const pts = points(v, 100, 28)
  return h('svg', { viewBox: '0 0 100 28', preserveAspectRatio: 'none', role: 'img', 'aria-label': label, className: cn('h-7 w-full text-primary', className) },
    h('path', { d: `${path(pts)} L${pts.at(-1)[0]},28 L${pts[0][0]},28 Z`, fill: 'currentColor', opacity: 0.12 }),
    h('path', { d: path(pts), fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round' }))
}

/**
 * A trend chart of two series (clicks as an area, impressions as a line, each on its own scale), with the first and
 * last date and a legend. `rows`: `[{ label, clicks, impressions }]`.
 */
export function TrendChart({ rows, label, height = 120 }) {
  if (!rows?.length) return null
  const W = 600
  const c = points(rows.map((r) => r.clicks ?? 0), W, height, 4)
  const i = points(rows.map((r) => r.impressions ?? 0), W, height, 4)
  const total = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0)
  return h('figure', { className: 'space-y-2' },
    h('svg', { viewBox: `0 0 ${W} ${height}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${label}: ${num(total('clicks'))} clicks and ${num(total('impressions'))} impressions from ${rows[0].label} to ${rows.at(-1).label}`, className: 'h-28 w-full sm:h-32' },
      h('path', { d: `${path(c)} L${c.at(-1)[0]},${height} L${c[0][0]},${height} Z`, fill: 'var(--primary)', opacity: 0.14 }),
      h('path', { d: path(c), fill: 'none', stroke: 'var(--primary)', strokeWidth: 2, vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round' }),
      h('path', { d: path(i), fill: 'none', stroke: 'var(--muted-foreground)', strokeWidth: 1.5, strokeDasharray: '4 3', vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round' })),
    h('figcaption', { className: 'flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground' },
      h('span', null, rows[0].label),
      h('span', { className: 'flex items-center gap-3' },
        h('span', { className: 'flex items-center gap-1.5' }, h('span', { className: 'inline-block h-0.5 w-4 rounded bg-primary', 'aria-hidden': true }), 'Clicks'),
        h('span', { className: 'flex items-center gap-1.5' }, h('span', { className: 'inline-block w-4 border-t border-dashed border-muted-foreground', 'aria-hidden': true }), 'Impressions')),
      h('span', null, rows.at(-1).label)))
}

export const KIND = {
  'low-ctr': { label: 'Low CTR', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300' },
  'almost-page-one': { label: 'Almost page one', cls: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400' },
  decaying: { label: 'Losing clicks', cls: 'border-destructive/40 bg-destructive/10 text-destructive' },
  'query-not-in-title': { label: 'Title', cls: 'border-border bg-muted text-muted-foreground' },
}
export function KindBadge({ kind }) {
  const k = KIND[kind] ?? { label: kind, cls: '' }
  return h(Badge, { variant: 'outline', className: cn('font-medium whitespace-nowrap', k.cls), 'data-kind': kind }, k.label)
}

/** "Updated 3 h ago (data to Nov 12)" with the full time in a tooltip. */
export function Freshness({ s, className }) {
  if (!s?.syncedAt) return null
  return h(Tooltip, null,
    h(TooltipTrigger, { asChild: true }, h('span', { tabIndex: 0, className: cn('text-xs text-muted-foreground', className) }, `Updated ${ago(s.syncedAt)}${s.window?.end ? ` · data to ${formatDate(s.window.end)}` : ''}`)),
    h(TooltipContent, null, `Fetched ${fullDate(s.syncedAt)}. Google finishes a day's data after about two days, so the window ends three days ago.`))
}

export function RefreshButton({ s, refresh, size = 'sm', variant = 'outline', label = 'Refresh' }) {
  if (!refresh.allowed || !s?.connected) return null
  const busy = refresh.busy || s.running
  return h(Button, { size, variant, onClick: refresh.run, disabled: busy, 'data-testid': 'seo-insights-refresh' },
    h(busy ? icons.Loader2 : icons.RefreshCw, { className: cn(busy && 'animate-spin'), 'aria-hidden': true }), busy ? 'Refreshing…' : label)
}

/**
 * The setup card when no key is set (with the steps for admins), or the key's problem. TES-517 (C12): the key is the
 * server's (Server admin › Modules & plugins › SEO insights › Configure, instance admins); the project's own page names its property.
 */
const KEY_PAGE = `/instance/plugin-settings/${NAME}`
export function NotConnected({ s, compact }) {
  const { can, to } = useProject()
  const settings = to('settings', 'plugin-settings', NAME, 'connection')
  const admin = can('admin')
  if (s?.keyError) {
    return h(Alert, { variant: 'destructive', 'data-testid': 'seo-insights-key-error' },
      h(icons.AlertTriangle, { 'aria-hidden': true }),
      h(AlertTitle, null, 'The Search Console key does not work'),
      h(AlertDescription, null, h('p', null, s.keyError.message), s.keyError.hint ? h('p', null, s.keyError.hint) : null,
        admin ? h(Link, { to: KEY_PAGE, className: 'font-medium underline underline-offset-2' }, 'Open Server admin › Modules & plugins') : null))
  }
  return h('section', { className: cn('rounded-xl border border-dashed p-4', compact ? 'space-y-2' : 'space-y-3 sm:p-6'), 'data-testid': 'seo-insights-not-connected', 'aria-labelledby': 'seo-insights-connect-title' },
    h('div', { className: 'flex items-start gap-3' },
      h('div', { className: 'flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground' }, h(icons.TrendingUp, { className: 'size-4', 'aria-hidden': true })),
      h('div', { className: 'min-w-0 space-y-1' },
        h('h3', { id: 'seo-insights-connect-title', className: 'text-sm font-medium' }, 'Connect Google Search Console'),
        h('p', { className: 'text-sm text-muted-foreground' }, 'See clicks, impressions, position and the queries people search for, for every page, with advice on what to improve. Link suggestions below work without it.'))),
    !compact ? h('ol', { className: 'ml-5 list-decimal space-y-1 text-sm text-muted-foreground' },
      h('li', null, 'In Google Cloud, enable the Search Console API and create a service account with a JSON key.'),
      h('li', null, 'In Search Console, add the service account email as a user of your property (Restricted is enough).'),
      h('li', null, 'An instance admin pastes the JSON key in Server admin › Modules & plugins › SEO insights › Configure. One key serves every project.'),
      h('li', null, 'A project admin names the property, if the plugin does not find it, and tests the connection in this project\'s settings.')) : null,
    admin
      ? h('div', { className: 'flex flex-wrap gap-2' },
        h(Button, { size: 'sm', asChild: true }, h(Link, { to: KEY_PAGE }, h(icons.Settings, { 'aria-hidden': true }), 'Add the key')),
        // TES-825: on the Search insights page the header's Settings is the route; the compact card (a panel) has its own.
        compact ? h(Button, { size: 'sm', variant: 'outline', asChild: true }, h(Link, { to: settings }, 'Project settings')) : null,
        h(Button, { size: 'sm', variant: 'outline', asChild: true }, h(Link, { to: '/help/guides/seo-insights#connect-google-search-console' }, 'Setup guide')))
      : h('p', { className: 'text-xs text-muted-foreground' }, 'An instance admin adds the key in Server admin › Modules & plugins › SEO insights › Configure.'))
}

/** A failed refresh (or a site without a property): what happened and what to do. */
export function SyncProblem({ error, site }) {
  if (!error) return null
  return h(Alert, { 'data-testid': 'seo-insights-sync-error' },
    h(icons.AlertTriangle, { 'aria-hidden': true }),
    h(AlertTitle, null, site ? `Site ${site}: ${error.message}` : error.message),
    error.hint ? h(AlertDescription, null, error.hint) : null)
}

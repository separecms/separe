// TES-518: the Search insights widget of the project dashboard. `data` is what the server's provider returned
// (index.js dashboardWidgets: the stored Search Console data of one site); the dashboard draws the card around it.
// Plain browser module (no JSX, no build step).
import { createElement as h } from 'react'
import { Link, StatGrid, StatTile, ago, cn, useProject } from '@separecms/studio'
import { TOOL, NAME, num } from './ui.js'

const row = 'flex min-w-0 items-center gap-3 px-4 py-2 sm:px-5'

export function SearchInsightsWidget({ data }) {
  const p = useProject()
  if (!data) return null
  const tool = p.to('plugins', NAME, TOOL)
  if (!data.connected || !data.synced) {
    return h('div', { className: 'text-sm', 'data-testid': 'search-insights-empty' },
      h('p', { className: 'text-muted-foreground' }, !data.connected
        ? 'Google Search Console is not connected. An instance admin adds the service account key; then the search data is refreshed once a day.'
        : data.error?.message ? `The search data could not be refreshed: ${data.error.message}` : 'Waiting for the first refresh of the search data.'))
  }
  // the Studio's stat tiles (TES-817): the change against the 28 days before, green when it rises
  const stat = (label, value, change) => h(StatTile, { key: label, label, value: num(value), change, up: 'good' })
  const ops = Object.values(data.opportunities ?? {}).reduce((n, x) => n + (x || 0), 0)
  return h('div', { className: '-mx-4 -my-4 sm:-mx-5', 'data-testid': 'search-insights' },
    h(StatGrid, { columns: 2 }, stat('Clicks, 28 days', data.current?.clicks, data.change?.clicks), stat('Impressions', data.current?.impressions, data.change?.impressions)),
    data.queries?.length ? h('div', { className: 'border-t' },
      h('h3', { className: 'px-4 pt-2 text-xs font-medium text-muted-foreground sm:px-5' }, 'Top queries'),
      h('ul', null, data.queries.map((q) => h('li', { key: q.query, className: row },
        h('span', { className: 'min-w-0 flex-1 truncate text-sm' }, q.query),
        h('span', { className: 'shrink-0 text-xs text-muted-foreground tabular-nums' }, `${num(q.clicks)} clicks`))))) : null,
    ops || data.syncedAt ? h(Link, { to: tool, className: cn(row, 'border-t text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground focus-visible:outline-none') },
      h('span', { className: 'min-w-0 flex-1 truncate' }, ops ? `${ops} page${ops === 1 ? '' : 's'} with opportunities` : ''),
      data.syncedAt ? h('span', { className: 'shrink-0' }, `Refreshed ${ago(data.syncedAt)}`) : null) : null)
}

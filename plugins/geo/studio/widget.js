// TES-518: the AI visibility widget of the project dashboard. `data` is what the server's provider returned
// (server/widgets.js: AI crawler visits and citation readiness); the dashboard draws the card around it.
// Plain browser module: React and @separecms/studio come from the Studio's import map (no build step, no JSX).
import { createElement as h } from 'react'
import { Link, cn, useProject } from '@separecms/studio'

const GROUPS = [['search', 'Search'], ['user', 'Asked by a person'], ['training', 'Training']]
const PERIOD = { '7d': 'last 7 days', '30d': 'last 30 days', '90d': 'last 90 days' }
const row = 'flex min-w-0 items-center gap-3 px-4 py-2 hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none sm:px-5'
const tone = (score) => (score >= 80 ? 'text-emerald-700 dark:text-emerald-400' : score >= 50 ? 'text-amber-700 dark:text-amber-400' : 'text-destructive')

export function AiVisibilityWidget({ data }) {
  const p = useProject()
  if (!data) return null
  const c = data.crawlers ?? {}
  const r = data.readiness ?? {}
  const stat = (label, value, extra) => h('div', { className: 'min-w-0 px-4 py-3 sm:px-5' },
    h('dt', { className: 'truncate text-xs text-muted-foreground' }, label),
    h('dd', { className: 'mt-0.5 text-lg font-semibold tabular-nums' }, value, extra ? h('span', { className: 'ml-1.5 text-xs font-normal text-muted-foreground' }, extra) : null))
  return h('div', { className: '-mx-4 -my-4 sm:-mx-5', 'data-testid': 'ai-visibility' },
    h('dl', { className: 'grid grid-cols-2 divide-x' },
      stat('AI crawler visits', (c.total ?? 0).toLocaleString('en'), PERIOD[data.period] ?? ''),
      stat('Citation readiness', r.audited ? h('span', { className: tone(r.averageScore) }, String(r.averageScore)) : '–', r.audited ? `${r.ready} of ${r.audited} ready` : 'no pages yet')),
    c.tracking === 'off'
      ? h('p', { className: 'border-t px-4 py-2 text-xs text-muted-foreground sm:px-5' }, 'Crawler counting is off in the plugin settings.')
      : c.total ? h('p', { className: 'flex flex-wrap gap-x-3 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground sm:px-5' },
        ...GROUPS.map(([k, label]) => h('span', { key: k }, `${label} `, h('span', { className: 'font-medium text-foreground tabular-nums' }, String(c.byGroup?.[k] ?? 0)))))
        : h('p', { className: 'border-t px-4 py-2 text-xs text-muted-foreground sm:px-5' }, 'No AI crawler has visited yet. Visits are counted when the website reports them or serves llms.txt through Separe.'),
    r.weakest?.length ? h('ul', { className: 'divide-y border-t' }, r.weakest.map((d) => h('li', { key: d.id },
      h(Link, { to: p.to('content', d.type, String(d.id).replace(/^drafts\./, '')), className: row },
        h('span', { className: 'min-w-0 flex-1 truncate text-sm font-medium' }, d.title || d.id),
        h('span', { className: cn('shrink-0 text-xs tabular-nums', tone(d.score)) }, `${d.score}${d.ready ? ' · ready' : ''}`))))) : null)
}

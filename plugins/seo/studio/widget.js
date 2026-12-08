// TES-518: the SEO score widget of the project dashboard. `data` is what the server's provider returned
// (server/widgets.js: the site audit's summary); the dashboard draws the card around it (title, loading, errors).
// Plain browser module: React and @separecms/studio come from the Studio's import map, so there is no build step.
import { createElement as h } from 'react'
import { Badge, Link, cn, useProject } from '@separecms/studio'

const RATING = { good: 'Good', ok: 'Needs work', bad: 'Poor' }
const TONE = { good: 'text-emerald-700 dark:text-emerald-400', ok: 'text-amber-700 dark:text-amber-400', bad: 'text-destructive' }
const row = 'flex min-w-0 items-center gap-3 px-4 py-2 hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none sm:px-5'

export function SeoScoreWidget({ data }) {
  const p = useProject()
  if (!data) return null
  if (!data.documents) {
    return h('p', { className: 'text-sm text-muted-foreground', 'data-testid': 'seo-score-empty' },
      'No pages to score yet. SEO covers the document types with a URL; their published pages show up here.')
  }
  const by = data.byRating ?? {}
  return h('div', { className: '-mx-4 -my-4 sm:-mx-5', 'data-testid': 'seo-score' },
    h('div', { className: 'flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-4 sm:px-5' },
      h('span', { className: cn('text-2xl font-semibold tracking-tight tabular-nums', TONE[data.rating]) }, String(data.averageScore ?? '–')),
      h('span', { className: 'text-sm text-muted-foreground' }, `average of ${data.documents} page${data.documents === 1 ? '' : 's'}`),
      h('span', { className: 'flex flex-wrap gap-1.5 text-xs' },
        ...['good', 'ok', 'bad'].map((k) => h(Badge, { key: k, variant: 'secondary', className: 'font-normal tabular-nums' }, `${RATING[k]} ${by[k] ?? 0}`)))),
    data.issues?.length ? h('ul', { className: 'mt-3 space-y-1 px-4 sm:px-5' }, data.issues.slice(0, 3).map((i) =>
      h('li', { key: i.code, className: 'flex min-w-0 items-baseline gap-2 text-xs' },
        h('span', { className: 'shrink-0 font-medium tabular-nums' }, String(i.count)),
        h('span', { className: 'min-w-0 truncate text-muted-foreground' }, i.message)))) : null,
    data.weakest?.length ? h('ul', { className: 'mt-3 divide-y border-t' }, data.weakest.map((d) => h('li', { key: d.id },
      h(Link, { to: p.to('content', d.type, String(d.id).replace(/^drafts\./, '')), className: row },
        h('span', { className: 'min-w-0 flex-1 truncate text-sm font-medium' }, d.title || d.id),
        h('span', { className: cn('shrink-0 text-xs tabular-nums', TONE[d.rating]) }, `${d.score} · ${RATING[d.rating] ?? d.rating}`))))) : null)
}

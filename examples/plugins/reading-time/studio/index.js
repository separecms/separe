// The Studio part: a badge after the document title, "4 min read · 820 words", that follows the editor as you type,
// and the "Longest reads" dashboard widget. The server's data provider (index.js) lists the documents; the
// Studio draws them inside the dashboard's card. A plain browser module: React and @separecms/studio come from the
// Studio's import map, so there is no build step.
import { createElement as h } from 'react'
import { Link, defineStudioPlugin, usePluginOptions, useProject } from '@separecms/studio'
import { readingTime } from './count.js'

function useReadingTimeBadge({ document, typeDef, locale }) {
  const options = usePluginOptions('reading-time')
  const r = readingTime(document, { typeDef, locale, fields: options.fields, wordsPerMinute: options.wordsPerMinute })
  if (!r.words) return null
  const counted = Object.entries(r.fields).filter(([, n]) => n).map(([name, n]) => `${name} ${n}`).join(', ')
  return { label: `${r.minutes} min read · ${r.words.toLocaleString('en')} words`, title: `Words: ${counted}. At ${options.wordsPerMinute ?? 200} words per minute.` }
}

/** The widget's body: `data` is what the server's provider returned ({ documents: [{ id, type, title, words, minutes }] }). */
function LongestReads({ data }) {
  const p = useProject()
  const docs = data?.documents ?? []
  if (!docs.length) return h('p', { className: 'text-sm text-muted-foreground' }, 'No text to count yet. Long reads show up here.')
  return h('ul', { className: '-mx-4 -my-4 divide-y sm:-mx-5', 'data-testid': 'longest-reads' }, docs.map((d) => h('li', { key: d.id },
    h(Link, { to: p.to('content', d.type, d.id), className: 'flex min-w-0 items-center gap-3 px-4 py-2.5 hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none sm:px-5' },
      h('span', { className: 'min-w-0 flex-1 truncate text-sm font-medium' }, d.title),
      h('span', { className: 'shrink-0 text-xs text-muted-foreground tabular-nums' }, `${d.minutes} min · ${d.words.toLocaleString('en')} words`)))))
}

export default defineStudioPlugin({
  name: 'reading-time',
  documentBadges: [{ name: 'reading-time', useBadge: useReadingTimeBadge }],
  dashboardWidgets: [{ name: 'longest-reads', scope: 'project', component: LongestReads }],
})

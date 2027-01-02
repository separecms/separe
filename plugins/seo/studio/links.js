// SEO › Links (TES-563): the links on the published pages that lead nowhere or go through a redirect, with the pages
// they are on. For a page that moved it proposes the redirect; a person looks at it and adds it here.
import { createElement as h, useState } from 'react'
import {
  Badge, Button, DataTable, EmptyState, Link, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, api, confirmDialog, describeError, icons, toast,
  usePluginApi, useProject, useQuery, useQueryClient, useTableState,
} from '@separecms/studio'
import { LINK_PROBLEMS } from './lib/links.js'

const NAME = 'seo'
const count = (n, one) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`
const day = (at) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** What is wrong with the link, in a sentence. */
function detail(i) {
  if (i.code === 'missing_page') return i.suggestion ? `No page has this address. ${i.suggestion.redirect.to} looks like the page it meant.` : 'No page has this address. If your website renders it itself, list it under App routes in the site defaults.'
  if (i.code === 'unpublished') return 'The linked document is not published, so visitors cannot open it.'
  if (i.code === 'redirected' || i.code === 'moved') return `Leads to ${i.to}`
  const why = i.status ? `It answered ${i.status}` : `It did not answer: ${i.reason}`
  return `${why} on ${day(i.checkedAt)}.`
}

const columns = ({ to, redirect, canRedirect }) => [
  { id: 'link', header: 'Link', primary: true, cell: (i) => h('div', { className: 'min-w-0 space-y-0.5' },
    i.href ? h('p', { className: 'max-w-2xl truncate font-mono text-xs', title: i.href }, i.href) : h('p', { className: 'truncate text-sm' }, i.pages[0]?.text || i.ref),
    h('p', { className: 'max-w-2xl text-xs whitespace-normal text-muted-foreground' }, detail(i))) },
  { id: 'problem', header: 'Problem', cell: (i) => h(Badge, { variant: LINK_PROBLEMS[i.code].severity === 'error' ? 'destructive' : 'outline', className: 'font-normal' }, LINK_PROBLEMS[i.code].label) },
  { id: 'pages', header: 'On', cell: (i) => h('div', { className: 'min-w-0 space-y-0.5 text-sm' },
    i.pages.slice(0, 3).map((p) => h(Link, { key: p.id, to: to('content', p.type, p.id), className: 'block max-w-64 truncate hover:underline' }, p.title)),
    i.pages.length > 3 ? h('p', { className: 'text-xs text-muted-foreground' }, i.pages.length === 20 ? 'and more' : `and ${i.pages.length - 3} more`) : null) },
  { id: 'actions', header: h('span', { className: 'sr-only' }, 'Actions'), align: 'right', width: '9rem', cell: (i) => (i.suggestion && canRedirect ? h(Button, { size: 'sm', variant: 'outline', onClick: () => void redirect(i) }, 'Add redirect') : null) },
]

export function LinksTab({ site }) {
  const p = useProject()
  const qc = useQueryClient()
  const plugin = usePluginApi(NAME)
  const [code, setCode] = useState('')
  const [starting, setStarting] = useState(false)
  const t = useTableState({ defaultPageSize: 25, pageSizes: [25, 50, 100], resetOn: { site, code } })
  const key = ['plugin', NAME, p.pid, p.ds, 'links']
  const q = useQuery({
    queryKey: [...key, site ?? '', code, t.page, t.pageSize],
    queryFn: () => plugin.get('/links', { query: { page: t.page, pageSize: t.pageSize, ...(site ? { site } : {}), ...(code ? { code } : {}) } }),
    placeholderData: (prev) => prev, retry: false,
    refetchInterval: (query) => (query.state.data?.external?.running ? 5000 : false),
  })
  const r = q.data
  const redirect = async (i) => {
    const { from, to, site: at } = i.suggestion.redirect
    if (!(await confirmDialog({ title: 'Add this redirect?', description: `Visitors of ${from} are sent to ${to}. Check that it is the right page: it was found by its address.`, confirmLabel: 'Add redirect' }))) return
    try {
      await api(`/v1/projects/${encodeURIComponent(p.pid)}/redirects/${encodeURIComponent(p.ds)}`, { body: { from, to, ...(at ? { site: at } : {}) } })
      toast.success('Redirect added'); void qc.invalidateQueries({ queryKey: key })
    } catch (e) { toast.error(describeError(e)) }
  }
  const check = async () => {
    setStarting(true)
    try { await plugin.post('/links/check', {}); toast.success('Checking the links in the background'); void qc.invalidateQueries({ queryKey: key }) } catch (e) { toast.error(describeError(e)) } finally { setStarting(false) }
  }
  const ext = r?.external
  const outbound = !ext ? null : !ext.enabled ? h('span', null, 'Links to other websites are not checked. ', p.can('admin') ? h(Link, { to: p.to('settings', 'plugin-settings', NAME, 'analysis'), className: 'font-medium text-foreground underline underline-offset-2' }, 'Turn the check on') : 'An admin can turn the check on in the SEO settings.')
    : ext.running ? 'Links to other websites are being checked now.'
      : ext.checkedAt ? `Links to other websites were last checked on ${day(ext.checkedAt)}${ext.left ? `; ${count(ext.left, 'link')} wait for the next run` : ''}.` : 'Links to other websites are checked for the first time within a minute.'
  return h('section', { className: 'space-y-3', 'aria-label': 'Links', 'data-testid': 'seo-links' },
    h('div', { className: 'flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between' },
      h('div', { className: 'space-y-1 text-sm text-muted-foreground' },
        h('p', null, r ? `${count(r.links, 'link')} on ${count(r.pagesRead, 'published page')}. Links between your pages are checked as you look.` : 'Links on your published pages that lead nowhere or go through a redirect.'),
        outbound ? h('p', { 'data-testid': 'seo-links-external' }, outbound) : null),
      h('div', { className: 'flex shrink-0 gap-2' },
        h(Select, { value: code || 'all', onValueChange: (v) => setCode(v === 'all' ? '' : v) },
          h(SelectTrigger, { className: 'w-48', 'aria-label': 'Problem' }, h(SelectValue)),
          h(SelectContent, null, h(SelectItem, { value: 'all' }, 'All problems'),
            Object.entries(LINK_PROBLEMS).filter(([k]) => ext?.enabled || !['broken', 'unreachable', 'moved'].includes(k)).map(([k, v]) => h(SelectItem, { key: k, value: k }, `${v.label}${r ? ` (${r.counts[k]})` : ''}`)))),
        ext?.enabled && p.can('content:write') ? h(Button, { variant: 'outline', onClick: () => void check(), disabled: starting || ext.running }, h(icons.RefreshCw, { 'aria-hidden': true, className: ext.running ? 'animate-spin' : undefined }), 'Check now') : null)),
    h(DataTable, {
      label: 'Links with a problem', columns: columns({ to: p.to, redirect, canRedirect: p.can('content:publish') }), rows: r?.items, total: r?.total, rowKey: (i) => i.href ?? i.ref, state: t,
      loading: q.isLoading, fetching: q.isFetching && !q.isLoading, error: q.error, onRetry: () => q.refetch(),
      empty: h(EmptyState, { icon: icons.Link, title: code ? 'No link has this problem' : 'Every link works' }, ext && !ext.enabled ? 'Links to other websites are not part of it until the check is on.' : undefined),
      rowProps: (i) => ({ 'data-problem': i.code }), itemLabel: 'links', maxHeight: null,
    }))
}

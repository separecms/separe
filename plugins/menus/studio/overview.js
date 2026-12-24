// The Menus page: the places of each website that show a menu (its locations), and in each one the menu with its items as
// a tree, as visitors get them. From here a person opens a menu, makes one for an empty place or puts an existing one
// there; the items themselves are edited in the menu's own document.
import { createElement as h, Fragment, useState } from 'react'
import {
  Badge, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, ErrorState, Link, PageHeader, Skeleton,
  api, cn, describeError, icons, toast, useNavigate, usePluginApi, useProject, useQuery, useQueryClient, useSettingsPath,
} from '@separecms/studio'
import { countItems, depthOf } from './lib/menus.js'

const NAME = 'menus'
/** A longer menu starts folded, so one big menu does not push the others off the screen. */
const ROWS = 12
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`
const nameOf = (m) => m.title || m.id

/** Where on a page a location usually is, from its name: only for the little picture next to it. */
const placeOf = (name) => (/foot|bottom|legal/.test(name) ? 'bottom' : /side|aside/.test(name) ? 'side' : /head|top|main|primary|nav/.test(name) ? 'top' : 'other')

/** A page in small with the location filled in. */
function Sketch({ name }) {
  const at = placeOf(name)
  const box = (key, x, y, width, height, on) => h('rect', { key, x, y, width, height, rx: 1.5, className: on ? 'fill-primary' : 'fill-muted-foreground/20' })
  return h('svg', { viewBox: '0 0 48 36', className: 'h-9 w-12 shrink-0 rounded-md border bg-background', 'aria-hidden': true },
    box('t', 4, 4, 40, 5, at === 'top'), box('s', 4, 12, 9, 12, at === 'side'), box('c', 16, 12, 28, 5, false), box('d', 16, 19, 28, 5, at === 'other'), box('b', 4, 27, 40, 5, at === 'bottom'))
}

/** An address the way people read it: the path on the own website, the host elsewhere. */
function shortAddress(it) {
  if (!it.href) return ''
  if (/^(mailto|tel):/.test(it.href)) return it.href.replace(/^\w+:/, '')
  try { const u = new URL(it.href, 'http://own.invalid'); return it.external ? `${u.host}${u.pathname === '/' ? '' : u.pathname}` : `${u.pathname}${u.hash}` } catch { return it.href }
}

const rowsOf = (items, depth = 1, out = []) => { for (const it of items ?? []) { out.push({ it, depth }); rowsOf(it.children, depth + 1, out) } return out }

/** The items as visitors get them, sub-items under their item. A page opens in the editor. */
function Tree({ items, label }) {
  const { to } = useProject()
  const [all, setAll] = useState(false)
  const rows = rowsOf(items)
  const shown = all ? rows : rows.slice(0, rows.length > ROWS + 2 ? ROWS : rows.length)
  // Nested lists, cut after the rows that show.
  const keep = new Set(shown.map((r) => r.it))
  const list = (its, depth) => h('ul', { className: cn(depth > 1 && 'ml-2 border-l pl-3'), ...(depth === 1 ? { 'aria-label': label } : {}) }, its.filter((it) => keep.has(it)).map((it) => {
    const words = h('span', { className: cn('min-w-0 truncate text-sm', depth === 1 && 'font-medium') }, it.label)
    return h('li', { key: it.key },
      h('div', { className: 'flex min-w-0 items-center gap-3 py-1' },
        it.id ? h(Link, { to: to('content', it.type, it.id), className: 'flex min-w-0 items-center rounded-sm underline-offset-4 hover:underline', title: `Open the page ${it.label}` }, words) : words,
        it.newTab ? h(icons.ExternalLink, { className: 'size-3 shrink-0 text-muted-foreground', 'aria-label': 'Opens in a new tab' }) : null,
        h('span', { className: 'ml-auto max-w-[50%] shrink-0 truncate text-xs text-muted-foreground', title: it.href ?? undefined }, it.href ? shortAddress(it) : 'Heading')),
      it.children?.some((c) => keep.has(c)) ? list(it.children, depth + 1) : null)
  }))
  return h(Fragment, null, list(items, 1),
    rows.length > shown.length || all ? h(Button, { type: 'button', variant: 'link', size: 'sm', className: 'h-auto self-start p-0', 'aria-expanded': all, onClick: () => setAll(!all) }, all ? 'Show less' : `Show all ${rows.length} items`) : null)
}

/** Makes a menu for a place, or puts an existing one there: both as a draft, which the person then publishes. */
function useAssign() {
  const { pid, ds, to } = useProject()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const run = async (action, id, message) => {
    setBusy(true)
    try {
      await api(`/p/${encodeURIComponent(pid)}/v1/data/actions/${encodeURIComponent(ds)}`, { body: { actions: [action] } })
      void qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, ds] })
      toast.success(message, { description: 'It is a draft: publish the menu to show it on the website.' })
      navigate(to('content', 'menu', id))
    } catch (e) { const d = describeError(e); toast.error(d.title, { description: d.description }) } finally { setBusy(false) }
  }
  return {
    busy,
    create: (l, site, siteTitle) => { const id = crypto.randomUUID(); return run({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'menu', title: siteTitle ? `${l.title}, ${siteTitle}` : l.title, locations: [l.name], ...(site ? { _sites: [site] } : {}) } }, id, 'Menu created') },
    use: (l, m) => run({ actionType: 'sanity.action.document.edit', publishedId: m.id, patch: { set: { locations: [...m.locations, l.name] } } }, m.id, `${nameOf(m)} is set for ${l.title}`),
  }
}

/** The menus that can show on this website and are not in this place yet. */
function ExistingMenus({ location: l, site, all, assign, children }) {
  const fit = all.filter((m) => !m.locations.includes(l.name) && (!site || !m.sites || m.sites.includes(site)))
  if (!fit.length) return null
  return h(DropdownMenu, null, h(DropdownMenuTrigger, { asChild: true }, children),
    h(DropdownMenuContent, { align: 'end', className: 'max-h-80 overflow-y-auto' }, fit.map((m) => h(DropdownMenuItem, { key: m.id, disabled: assign.busy, onSelect: () => void assign.use(l, m) }, h(icons.Menu, { 'aria-hidden': true }), nameOf(m)))))
}

function Location({ location: l, site, siteTitle, all, assign }) {
  const { to, can } = useProject()
  const write = can('content:write')
  const open = (id) => to('content', 'menu', id)
  const menu = l.menu ?? (l.preview === 'draft' ? l.draft : null)
  const n = countItems(l.items)
  const id = `menus-${site ?? 'all'}-${l.name}`
  return h('section', { className: 'flex min-w-0 flex-col rounded-xl border bg-card', 'aria-labelledby': id, 'data-testid': 'menus-location', 'data-location': l.name },
    h('div', { className: 'flex items-center gap-3 border-b px-4 py-3' },
      h(Sketch, { name: l.name }),
      h('div', { className: 'min-w-0 flex-1' },
        h('h3', { id, className: 'truncate text-sm font-semibold' }, l.title),
        h('p', { className: 'truncate text-xs text-muted-foreground', title: l.description }, l.description ?? h(Fragment, null, 'Location ', h('code', null, l.name)))),
      menu && l.preview === 'draft' ? h(Badge, { variant: 'outline', className: 'shrink-0 font-normal' }, 'Not published') : l.changed ? h(Badge, { variant: 'outline', className: 'shrink-0 font-normal' }, 'Unpublished changes') : null),
    menu ? h('div', { className: 'flex flex-1 flex-col gap-3 p-4' },
      h('div', { className: 'flex items-center gap-2' },
        h('div', { className: 'min-w-0 flex-1' },
          h(Link, { to: open(menu.id), className: 'block truncate rounded-sm font-medium underline-offset-4 hover:underline' }, nameOf(menu)),
          h('p', { className: 'text-xs text-muted-foreground' }, n ? `${plural(n, 'item')}${depthOf(l.items) > 1 ? ` in ${depthOf(l.items)} levels` : ''}` : 'No items')),
        h(Button, { asChild: true, size: 'sm', variant: 'outline' }, h(Link, { to: open(menu.id), 'aria-label': `${write ? 'Edit' : 'Open'} ${nameOf(menu)}` }, h(write ? icons.Pencil : icons.Eye, { 'aria-hidden': true }), write ? 'Edit menu' : 'Open'))),
      n ? h('div', { className: 'flex flex-col gap-2 border-t pt-2' }, h(Tree, { items: l.items, label: `Items of ${nameOf(menu)}` }))
        : h('p', { className: 'rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground' }, 'Visitors see nothing here until the menu has items.'),
      l.issues.length ? h('ul', { className: 'space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3', 'aria-label': 'Items that need attention' }, l.issues.map((i) => h('li', { key: `${i.key}-${i.path}`, className: 'flex items-start gap-2 text-xs' },
        h(icons.AlertTriangle, { className: 'mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400', 'aria-hidden': true }), i.message))) : null,
      'draft' in l && l.preview !== 'draft' ? h('p', { className: 'text-xs text-muted-foreground' }, l.draft ? ['After publishing it shows ', h(Link, { key: 'l', to: open(l.draft.id), className: 'text-foreground underline underline-offset-2' }, nameOf(l.draft)), '.'] : 'After publishing it shows no menu.') : null,
      l.others.length ? h('p', { className: 'text-xs text-muted-foreground' }, 'Also set for this place: ', l.others.map((o, i) => h(Fragment, { key: o.id }, i ? ', ' : '', h(Link, { to: open(o.id), className: 'text-foreground underline underline-offset-2' }, nameOf(o)))), '. The newest one shows.') : null)
      : h('div', { className: 'flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center' },
        h('p', { className: 'text-sm text-muted-foreground' }, 'No menu here yet. Visitors see nothing in this place.'),
        write ? h('div', { className: 'flex flex-wrap justify-center gap-2' },
          h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: assign.busy, onClick: () => void assign.create(l, site, siteTitle) }, h(icons.Plus, { 'aria-hidden': true }), 'Create a menu'),
          h(ExistingMenus, { location: l, site, all, assign }, h(Button, { type: 'button', size: 'sm', variant: 'ghost', disabled: assign.busy }, 'Use an existing one', h(icons.ChevronDown, { 'aria-hidden': true })))) : null))
}

export function MenusTool() {
  const plugin = usePluginApi(NAME)
  const { pid, ds, to, can, project } = useProject()
  const settingsPath = useSettingsPath(NAME)
  const assign = useAssign()
  const q = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'overview'], queryFn: () => plugin.get('/locations') })
  const sites = project?.settings?.sites ?? []
  const multi = sites.length > 1
  const siteOf = (id) => sites.find((x) => x.id === id)
  const hostOf = (id) => { try { return new URL(siteOf(id)?.url ?? '').host } catch { return '' } }
  const header = h(PageHeader, {
    title: 'Menus', icon: icons.Menu,
    description: 'Each website has places for a menu, such as the header and the footer. Here is what visitors see in each one.',
    actions: h('div', { className: 'flex flex-wrap gap-2' },
      settingsPath ? h(Button, { variant: 'outline', asChild: true }, h(Link, { to: settingsPath, 'data-testid': 'tool-settings' }, h(icons.PanelTop, { 'aria-hidden': true }), 'Edit locations')) : null,
      h(Button, { variant: 'outline', asChild: true }, h(Link, { to: to('content', 'menu') }, h(icons.Menu, { 'aria-hidden': true }), 'All menus'))),
  })
  let body
  if (q.isLoading) body = h('div', { className: 'grid gap-4 lg:grid-cols-2', 'aria-busy': true, 'aria-label': 'Loading the menus' }, [0, 1, 2, 3].map((i) => h(Skeleton, { key: i, className: 'h-64 w-full rounded-xl' })))
  else if (q.error) body = h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  else {
    const d = q.data
    const wide = d.sites.some((s) => s.locations.length > 2) // two places fill the row, more share it in three columns
    body = h('div', { className: 'space-y-8' },
      d.sites.map((s) => h('section', { key: s.site ?? 'all', className: 'space-y-3', 'aria-label': s.site ? siteOf(s.site)?.name || s.site : 'Locations', 'data-testid': 'menus-site' },
        multi ? h('div', { className: 'flex flex-wrap items-baseline gap-x-3' },
          h('h2', { className: 'text-base font-semibold' }, siteOf(s.site)?.name || s.site),
          h('span', { className: 'text-sm text-muted-foreground' }, [hostOf(s.site), project?.settings?.i18n?.languages?.length > 1 ? `shown in ${project.settings.i18n.languages.find((l) => l.id === s.language)?.title ?? s.language}` : ''].filter(Boolean).join(', '))) : null,
        s.locations.length === 0
          ? h(EmptyState, { icon: icons.PanelTop, title: 'No places for a menu', variant: 'card', size: 'compact', action: settingsPath ? h(Button, { size: 'sm', variant: 'outline', asChild: true }, h(Link, { to: settingsPath }, 'Add locations')) : null }, 'Add the places your website has, such as the header and the footer.')
          : h('div', { className: cn('grid items-stretch gap-4 lg:grid-cols-2', wide && '2xl:grid-cols-3') }, s.locations.map((l) => h(Location, { key: l.name, location: l, site: s.site, siteTitle: multi ? siteOf(s.site)?.name || s.site : '', all: d.all, assign }))))),
      d.unassigned.length || d.undeclared.length ? h('section', { className: 'space-y-3', 'aria-labelledby': 'menus-nowhere', 'data-testid': 'menus-nowhere' },
        h('div', null, h('h2', { id: 'menus-nowhere', className: 'text-base font-semibold' }, 'Menus that show nowhere'), h('p', { className: 'text-sm text-muted-foreground' }, 'Open one and tick a location to show it on a website.')),
        d.unassigned.length ? h('ul', { className: 'divide-y rounded-xl border bg-card' }, d.unassigned.map((m) => h('li', { key: m.id, className: 'flex items-center gap-3 px-4 py-2.5' },
          h(icons.Menu, { className: 'size-4 shrink-0 text-muted-foreground', 'aria-hidden': true }), h('span', { className: 'min-w-0 flex-1 truncate text-sm font-medium' }, nameOf(m)),
          h(Button, { asChild: true, size: 'sm', variant: 'outline' }, h(Link, { to: to('content', 'menu', m.id), 'aria-label': `Open ${nameOf(m)}` }, can('content:write') ? 'Choose a location' : 'Open'))))) : null,
        d.undeclared.length ? h('p', { className: 'text-sm text-muted-foreground' }, 'Some menus name a location that no website has: ', d.undeclared.map((n, i) => h(Fragment, { key: n }, i ? ', ' : '', h('code', { className: 'text-xs' }, n))), '.') : null) : null)
  }
  return h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8', 'data-testid': 'menus-page' }, header, body)
}

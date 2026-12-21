// Menus Studio module: the tree editor of a menu's items (drag between levels, keyboard moves, an item editor built
// from the core inputs), the locations picker with the menus that compete for a location, an "In menu" badge on pages
// that a menu links to, and the Menus page (every site's locations, the menu each shows, items that need attention).
// Plain browser ES module: React and the Studio API come from the Studio's import map, so there is no build step.
import { createElement as h, Fragment, useMemo, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState, ErrorState, Kbd, Label, Link, PageHeader, Skeleton, SortableTree,
  Tooltip, TooltipContent, TooltipTrigger, api, cn, defineStudioPlugin, icons, useDocument, usePluginApi, usePluginOptions, useProject, useQuery, useSettingsPath,
} from '@separecms/studio'
import { countItems, depthOf, findItem, labelText, linkSummary, locationsFor, maxDepthOf, moveItem, pickMenu, updateItem, walkItems } from './lib/menus.js'

const NAME = 'menus'
const newKey = () => Math.random().toString(36).slice(2, 12)
const bare = (id) => String(id ?? '').replace(/^drafts\./, '')

/** The documents the items link to, from the drafts and the published versions: `{ [id]: { title, type, published, draft } }`. */
function useTargets(items, locale) {
  const { pid, ds } = useProject()
  const ids = useMemo(() => {
    const out = new Set()
    walkItems(items, (it) => { const r = it?.link?.kind === 'internal' ? it.link.reference?._ref : null; if (r) out.add(bare(r)) })
    return [...out].sort()
  }, [items])
  const q = useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'targets', ids], enabled: ids.length > 0, staleTime: 10_000,
    queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: '*[_id in $ids || _id in $drafts]{_id, _type, title, name}', params: { ids, drafts: ids.map((i) => `drafts.${i}`) }, perspective: 'raw' }, tag: 'studio.menus.targets' }),
  })
  return useMemo(() => {
    const map = {}
    for (const d of q.data?.result ?? []) {
      const id = bare(d._id)
      const t = map[id] ?? (map[id] = { type: d._type, title: '', published: false, draft: false })
      if (d._id.startsWith('drafts.')) t.draft = true; else t.published = true
      const title = labelText(d.title, locale) || labelText(d.name, locale)
      if (title && (!t.title || !d._id.startsWith('drafts.'))) t.title = title
    }
    return { map, loading: q.isLoading && ids.length > 0 }
  }, [q.data, q.isLoading, ids.length, locale])
}

/** What is wrong with an item's link, for the row: a deleted or unpublished page. */
function targetState(item, targets) {
  const ref = item?.link?.kind === 'internal' ? bare(item.link.reference?._ref) : null
  if (!ref || targets.loading) return null
  const t = targets.map[ref]
  if (!t) return { tone: 'danger', label: 'Page deleted', title: 'The page this item links to was deleted. The website leaves the item out: pick another page or remove the item.' }
  if (!t.published) return { tone: 'warning', label: 'Not published', title: 'The page is a draft only. The website leaves the item out until the page is published.' }
  return null
}

const KIND_LABEL = { internal: 'Page', external: 'URL', email: 'Email', phone: 'Phone', anchor: 'Anchor', file: 'File' }

// ---------------------------------------------------------------- the tree editor (menu.items)

function MenuTree({ field, value, onChange, path, readOnly, renderDefault, id }) {
  const items = Array.isArray(value) ? value : []
  const doc = useDocument()
  const { schema, locales } = useProject()
  const locale = doc?.locale ?? locales?.[0]?.id
  const options = usePluginOptions(NAME)
  const levels = maxDepthOf(options)
  const targets = useTargets(items, locale)
  const [selected, setSelected] = useState(null)
  const issueMap = doc?.issues
  const sel = selected ? findItem(items, selected) : null

  // The paths of the items (for their issues and the item editor).
  const paths = useMemo(() => {
    const out = {}
    walkItems(items, (it, at) => { if (it?._key) out[it._key] = { path: `${path}${at.path.slice('items'.length)}`, depth: at.depth } })
    return out
  }, [items, path])
  const issuesOf = (key) => {
    if (!issueMap || !paths[key]) return []
    const p = paths[key].path
    const out = []
    for (const [k, list] of issueMap) if ((k === p || k.startsWith(`${p}.`)) && !k.slice(p.length).includes('.children')) out.push(...list)
    return out
  }

  const set = (next) => onChange(next.length ? next : undefined)
  const add = (parent) => {
    const item = { _key: newKey(), _type: 'menuItem' }
    if (parent) set(updateItem(items, parent, (p) => ({ ...p, children: [...(p.children ?? []), item] })))
    else set([...items, item])
    setSelected(item._key)
  }
  const remove = (key) => { set(updateItem(items, key, () => null)); if (selected === key) setSelected(null) }

  // The item editor: the core object input of a menu item, without its sub-items (the tree edits those).
  const itemType = (schema?.types ?? []).find((t) => t.name === 'menuItem')
  const itemField = useMemo(() => itemType && ({ ...itemType, name: 'item', type: 'object', title: 'Item', description: undefined, fields: (itemType.fields ?? []).filter((f) => f.name !== 'children') }), [itemType])

  const labelOf = (it) => {
    const own = labelText(it?.label, locale)
    if (own) return { text: own, from: null }
    const ref = it?.link?.kind === 'internal' ? bare(it.link.reference?._ref) : null
    const t = ref ? targets.map[ref] : null
    if (t?.title) return { text: t.title, from: 'page' }
    return { text: 'Untitled item', from: 'none' }
  }
  const subtitle = (it) => {
    const l = it?.link
    if (!l?.kind) return (it?.children ?? []).length ? 'Heading: opens its sub-items' : 'No link'
    if (l.kind === 'internal') {
      const ref = bare(l.reference?._ref)
      const t = targets.map[ref]
      return `${KIND_LABEL.internal} · ${t?.title || ref || 'none chosen'}${l.anchor ? ` #${l.anchor}` : ''}`
    }
    return `${KIND_LABEL[l.kind] ?? l.kind} · ${linkSummary(l) || 'empty'}`
  }

  const renderRow = (it, st) => {
    const lbl = labelOf(it)
    const broken = targetState(it, targets)
    const issues = issuesOf(it._key)
    const errors = issues.filter((i) => i.level === 'error')
    const canNest = st.depth + 1 < levels
    return h('div', { className: cn('flex min-w-0 items-center gap-2 py-1', selected === it._key && 'text-primary') },
      h('button', {
        type: 'button', tabIndex: -1, onClick: () => setSelected(selected === it._key ? null : it._key),
        className: 'flex min-w-0 flex-1 flex-col items-start text-left', 'data-testid': 'menu-item-open', 'aria-label': `Edit ${lbl.text}`,
      },
        h('span', { className: cn('max-w-full truncate font-medium', lbl.from === 'none' && 'italic text-muted-foreground') }, lbl.text,
          lbl.from === 'page' ? h('span', { className: 'ml-1.5 text-xs font-normal text-muted-foreground' }, '(page title)') : null),
        h('span', { className: 'max-w-full truncate text-xs text-muted-foreground' }, subtitle(it))),
      it?.link?.newTab ? h(Tooltip, null, h(TooltipTrigger, { asChild: true }, h('span', { className: 'text-muted-foreground' }, h(icons.ExternalLink, { className: 'size-3.5', 'aria-label': 'Opens in a new tab' }))), h(TooltipContent, null, 'Opens in a new tab')) : null,
      broken ? h(Tooltip, null, h(TooltipTrigger, { asChild: true }, h(Badge, { variant: broken.tone === 'danger' ? 'destructive' : 'outline', className: cn('shrink-0', broken.tone === 'warning' && 'border-amber-500/40 text-amber-700 dark:text-amber-400'), 'data-testid': 'menu-item-broken' }, broken.label)), h(TooltipContent, { className: 'max-w-xs' }, broken.title)) : null,
      !broken && issues.length ? h(Tooltip, null, h(TooltipTrigger, { asChild: true }, h('span', { className: errors.length ? 'text-destructive' : 'text-amber-600 dark:text-amber-400', 'data-testid': 'menu-item-issue' }, h(icons.AlertTriangle, { className: 'size-4', 'aria-label': issues[0].message }))), h(TooltipContent, { className: 'max-w-xs' }, issues.map((i) => i.message).join(' · '))) : null,
      readOnly ? null : h(DropdownMenu, null,
        h(DropdownMenuTrigger, { asChild: true }, h(Button, { variant: 'ghost', size: 'icon', className: 'size-7 shrink-0 opacity-60 group-hover/row:opacity-100 focus-visible:opacity-100', tabIndex: -1, 'aria-label': `Actions for ${lbl.text}`, 'data-testid': 'menu-item-actions' }, h(icons.MoreHorizontal, { className: 'size-4' }))),
        h(DropdownMenuContent, { align: 'end' },
          h(DropdownMenuItem, { onSelect: () => setSelected(it._key) }, h(icons.Pencil), 'Edit'),
          h(DropdownMenuItem, { disabled: !canNest, onSelect: () => add(it._key) }, h(icons.Plus), canNest ? 'Add a sub-item' : `Add a sub-item (at most ${levels} levels)`),
          h(DropdownMenuSeparator),
          h(DropdownMenuItem, { disabled: !st.moves.up, onSelect: () => st.moves.up?.() }, h(icons.ArrowUp), 'Move up', h(Kbd, { className: 'ml-auto' }, 'Alt ↑')),
          h(DropdownMenuItem, { disabled: !st.moves.down, onSelect: () => st.moves.down?.() }, h(icons.ArrowDown), 'Move down', h(Kbd, { className: 'ml-auto' }, 'Alt ↓')),
          h(DropdownMenuItem, { disabled: !st.moves.indent, onSelect: () => st.moves.indent?.() }, h(icons.IndentIncrease), 'Indent', h(Kbd, { className: 'ml-auto' }, 'Alt →')),
          h(DropdownMenuItem, { disabled: !st.moves.outdent, onSelect: () => st.moves.outdent?.() }, h(icons.IndentDecrease), 'Outdent', h(Kbd, { className: 'ml-auto' }, 'Alt ←')),
          h(DropdownMenuSeparator),
          h(DropdownMenuItem, { variant: 'destructive', onSelect: () => remove(it._key) }, h(icons.Trash2), (it.children ?? []).length ? `Remove with ${countItems(it.children)} sub-item${countItems(it.children) === 1 ? '' : 's'}` : 'Remove'))))
  }

  const depth = depthOf(items)
  return h('div', { className: 'space-y-3', 'data-testid': 'menu-tree', id },
    items.length === 0
      ? h(EmptyState, { icon: icons.Menu, title: 'No items yet', size: 'compact', action: readOnly ? null : h(Button, { size: 'sm', variant: 'outline', onClick: () => add(null), 'data-testid': 'menu-add-item' }, h(icons.Plus, { className: 'size-4' }), 'Add an item') },
        'Add the links of this menu. Drag an item to the right to put it below another one.')
      : h(Fragment, null,
        h(SortableTree, {
          items, label: field?.title ?? 'Menu items', maxDepth: levels, readOnly,
          getId: (it) => it._key, getChildren: (it) => it.children, getLabel: (it) => labelOf(it).text,
          onMove: ({ id: key, parent, index }) => set(moveItem(items, key, parent, index)),
          onRowKeyDown: (it, e) => {
            if (e.key === 'Enter') { e.preventDefault(); setSelected(it._key) }
            else if (e.key === 'Delete' && !readOnly) { e.preventDefault(); remove(it._key) }
          },
          renderRow,
        }),
        h('div', { className: 'flex flex-wrap items-center justify-between gap-2' },
          readOnly ? h('span') : h(Button, { size: 'sm', variant: 'outline', onClick: () => add(null), 'data-testid': 'menu-add-item' }, h(icons.Plus, { className: 'size-4' }), 'Add an item'),
          h('p', { className: 'text-xs text-muted-foreground' },
            `${countItems(items)} item${countItems(items) === 1 ? '' : 's'} · ${depth} of ${levels} level${levels === 1 ? '' : 's'} · Drag to reorder or nest · Alt+←→ indent · Alt+↑↓ move · Enter edits`))),
    sel && itemField ? h(Card, { className: 'gap-3 py-4', 'data-testid': 'menu-item-editor' },
      h(CardHeader, { className: 'flex flex-row items-center justify-between gap-2 px-4' },
        h(CardTitle, { className: 'truncate text-sm' }, `Item: ${labelOf(sel).text}`),
        h(Button, { size: 'sm', variant: 'ghost', onClick: () => setSelected(null), 'aria-label': 'Close the item' }, h(icons.X, { className: 'size-4' }))),
      h(CardContent, { className: 'px-4' },
        renderDefault({
          field: itemField, value: sel, path: paths[sel._key]?.path ?? path, id: `${id}-item`, readOnly,
          onChange: (v) => set(updateItem(items, sel._key, () => ({ ...(v ?? {}), _key: sel._key, _type: 'menuItem', ...(sel.children ? { children: sel.children } : {}) }))),
        }))) : null)
}

// ---------------------------------------------------------------- the locations picker (menu.locations)

function MenuLocations({ value, onChange, readOnly, id }) {
  const list = Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []
  const doc = useDocument()
  const { pid, ds, project, to } = useProject()
  const options = usePluginOptions(NAME)
  const settingsPath = useSettingsPath(NAME)
  const allSites = (project?.settings?.sites ?? []).map((s) => s.id)
  const docSites = Array.isArray(doc?.document?._sites) && doc.document._sites.length ? doc.document._sites : allSites
  const sites = docSites.length ? docSites : [null]
  const declared = useMemo(() => {
    const out = new Map()
    for (const s of sites) for (const l of locationsFor(options, s)) { const e = out.get(l.name) ?? { ...l, sites: [] }; if (s) e.sites.push(s); out.set(l.name, e) }
    return [...out.values()]
  }, [options, sites.join(',')])
  const myId = bare(doc?.document?._id)
  const others = useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'menus'], staleTime: 10_000,
    queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: '*[_type == "menu"]{_id, title, locations, _sites, _updatedAt}', perspective: 'drafts' }, tag: 'studio.menus.locations' }).then((r) => r.result ?? []),
  })
  const toggle = (name, on) => { const next = on ? [...list, name] : list.filter((n) => n !== name); onChange(next.length ? next : undefined) }
  /** Who shows in a location on each site when this menu claims it. */
  const contest = (name) => {
    const rivals = (others.data ?? []).filter((m) => bare(m._id) !== myId && (m.locations ?? []).includes(name))
    if (!rivals.length) return null
    const me = { _id: myId || 'this', title: doc?.document?.title, _sites: doc?.document?._sites, _updatedAt: new Date().toISOString() }
    const notes = []
    for (const s of sites) {
      const { menu } = pickMenu([me, ...rivals], s)
      if (menu && menu !== me) notes.push(`${menu.title || 'Another menu'} shows${s ? ` on ${s}` : ''}`)
    }
    return notes.length ? { tone: 'warning', text: `${notes.join('; ')} (it is limited to fewer sites, or newer).` } : { tone: 'muted', text: `Wins over ${rivals.map((r) => r.title || bare(r._id)).join(', ')}.` }
  }
  const undeclared = list.filter((n) => !declared.some((d) => d.name === n))
  if (!declared.length && !undeclared.length) {
    return h(EmptyState, { icon: icons.PanelTop, title: 'No menu locations yet', size: 'compact', action: settingsPath ? h(Button, { size: 'sm', variant: 'outline', asChild: true }, h(Link, { to: settingsPath }, h(icons.Settings, { className: 'size-4' }), 'Add locations')) : null },
      'Locations are the places your website renders a menu, such as the header and the footer.')
  }
  return h('div', { className: 'space-y-1.5', id, role: 'group', 'data-testid': 'menu-locations' },
    declared.map((l) => {
      const on = list.includes(l.name)
      const c = on ? contest(l.name) : null
      const cid = `${id}-${l.name}`
      return h('div', { key: l.name, className: 'flex items-start gap-2.5 rounded-md border px-3 py-2' },
        h(Checkbox, { id: cid, checked: on, disabled: readOnly, onCheckedChange: (v) => toggle(l.name, v === true), className: 'mt-0.5' }),
        h('div', { className: 'min-w-0 flex-1' },
          h(Label, { htmlFor: cid, className: 'flex flex-wrap items-center gap-2 font-medium' }, l.title, h('code', { className: 'text-xs font-normal text-muted-foreground' }, l.name),
            allSites.length > 1 && l.sites.length && l.sites.length < sites.length ? h(Badge, { variant: 'outline', className: 'font-normal' }, `only ${l.sites.join(', ')}`) : null),
          l.description ? h('p', { className: 'text-xs text-muted-foreground' }, l.description) : null,
          c ? h('p', { className: cn('mt-0.5 text-xs', c.tone === 'warning' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground') }, c.text) : null))
    }),
    undeclared.map((n) => h('div', { key: n, className: 'flex items-center gap-2 rounded-md border border-amber-500/40 px-3 py-2 text-sm' },
      h(icons.AlertTriangle, { className: 'size-4 shrink-0 text-amber-600' }),
      h('span', { className: 'min-w-0 flex-1' }, h('code', null, n), ' is not a location of these sites, so the menu shows nowhere there.'),
      readOnly ? null : h(Button, { size: 'sm', variant: 'ghost', onClick: () => toggle(n, false) }, 'Remove'))),
    h('p', { className: 'pt-0.5 text-xs text-muted-foreground' }, 'A menu for fewer sites wins over one for every site. ',
      h(Link, { to: to('plugins', NAME, 'menus'), className: 'underline underline-offset-2' }, 'See every location')))
}

// ---------------------------------------------------------------- the "In menu" badge on pages

/** Types the badge shows on: document types with a URL (what a menu links to), not menus themselves. */
const linkableTypes = (typeDef, { project }) => typeDef.name !== 'menu' && !!project?.settings?.i18n?.permalinks?.[typeDef.name]

function useInMenusBadge({ id }) {
  const plugin = usePluginApi(NAME)
  const { pid, ds } = useProject()
  const q = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'usage', bare(id)], enabled: !!id, staleTime: 30_000, queryFn: () => plugin.get(`/usage/${encodeURIComponent(bare(id))}`) })
  const menus = q.data?.menus ?? []
  if (!menus.length) return null
  const names = menus.map((m) => `${m.title || m.id}${m.locations?.length ? ` (${m.locations.join(', ')})` : ''}`).join(', ')
  return {
    label: menus.length === 1 ? 'In a menu' : `In ${menus.length} menus`, tone: 'default',
    title: `Linked from ${names}. Unpublishing or deleting this page takes it out of ${menus.length === 1 ? 'that menu' : 'those menus'} on the website, and the menu shows a notice.`,
  }
}

// ---------------------------------------------------------------- the Menus page

function MenusTool() {
  const plugin = usePluginApi(NAME)
  const { pid, ds, to, project } = useProject()
  const settingsPath = useSettingsPath(NAME)
  const q = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'overview'], queryFn: () => plugin.get('/locations') })
  const multi = (project?.settings?.sites ?? []).length > 1
  const open = (id) => to('content', 'menu', id)
  const siteName = (id) => (project?.settings?.sites ?? []).find((x) => x.id === id)?.name || id
  const header = h(PageHeader, {
    title: 'Menus', icon: icons.Menu,
    description: 'The menu locations your website renders, the menu each one shows, and the items that need attention.',
    actions: h('div', { className: 'flex gap-2' },
      h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: to('content', 'menu') }, h(icons.Menu, { className: 'size-4' }), 'All menus')),
      settingsPath ? h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: settingsPath, 'data-testid': 'tool-settings' }, h(icons.Settings, { className: 'size-4' }), 'Locations')) : null),
  })
  let body
  if (q.isLoading) body = h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-40 w-full' }), h(Skeleton, { className: 'h-40 w-full' }))
  else if (q.error) body = h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  else {
    const d = q.data
    body = h('div', { className: 'space-y-4' },
      d.menus === 0 ? h(EmptyState, { icon: icons.Menu, title: 'No menus yet', variant: 'card', action: h(Button, { size: 'sm', asChild: true }, h(Link, { to: to('content', 'menu') }, h(icons.Plus, { className: 'size-4' }), 'Create a menu')) },
        'Create a menu in Content › Menus, add its items and pick the locations it shows in.') : null,
      d.sites.map((s) => h(Card, { key: s.site ?? 'all', 'data-testid': 'menus-site' },
        h(CardHeader, null,
          h(CardTitle, null, s.site && multi ? siteName(s.site) : 'Locations'),
          h(CardDescription, null, `Labels and URLs as in ${s.language}.`)),
        h(CardContent, { className: 'space-y-2' },
          s.locations.length === 0 ? h(EmptyState, { icon: icons.PanelTop, title: 'No locations', size: 'compact' }, 'This site declares no menu locations.') : null,
          s.locations.map((l) => h('div', { key: l.name, className: 'rounded-md border p-3', 'data-testid': 'menus-location' },
            h('div', { className: 'flex flex-wrap items-center gap-2' },
              h('span', { className: 'font-medium' }, l.title), h('code', { className: 'text-xs text-muted-foreground' }, l.name),
              h('span', { className: 'ml-auto text-sm' }, l.menu
                ? h(Link, { to: open(l.menu.id), className: 'font-medium hover:underline' }, l.menu.title || l.menu.id)
                : h('span', { className: 'text-muted-foreground' }, 'No menu'))),
            'draft' in l ? h('p', { className: 'mt-1 text-xs text-muted-foreground' }, l.draft ? ['After publishing: ', h(Link, { key: 'l', to: open(l.draft.id), className: 'underline underline-offset-2' }, l.draft.title || l.draft.id)] : 'After publishing: no menu') : null,
            l.others.length ? h('p', { className: 'mt-1 text-xs text-amber-700 dark:text-amber-400' }, `Also claimed by ${l.others.map((o) => o.title || o.id).join(', ')}: the newest shows. Limit one to fewer sites or remove the location from the others.`) : null,
            l.issues.length ? h('ul', { className: 'mt-2 space-y-1' }, l.issues.map((i) => h('li', { key: i.key, className: 'flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400' }, h(icons.AlertTriangle, { className: 'mt-px size-3.5 shrink-0' }), i.message))) : null))))),
      d.unassigned.length || d.undeclared.length ? h(Alert, null, h(icons.Info),
        h(AlertTitle, null, 'Menus that show nowhere'),
        h(AlertDescription, null,
          d.unassigned.length ? h('p', null, 'Without a location: ', d.unassigned.map((m, i) => h(Fragment, { key: m.id }, i ? ', ' : '', h(Link, { to: open(m.id), className: 'underline underline-offset-2' }, m.title || m.id)))) : null,
          d.undeclared.length ? h('p', null, `Locations no site declares: ${d.undeclared.join(', ')}.`) : null)) : null)
  }
  return h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8' }, header, body)
}

export default defineStudioPlugin({
  name: NAME,
  fieldComponents: { menuTree: MenuTree, menuLocations: MenuLocations },
  documentBadges: [{ name: 'in-menus', types: linkableTypes, useBadge: useInMenusBadge }],
  tools: [{ name: 'menus', title: 'Menus', icon: 'Menu', section: 'content', component: MenusTool }],
})

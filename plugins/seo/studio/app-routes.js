// "App routes" in the SEO tool's Site defaults tab (TES-359): the `seoSite.pages[]` list of the site settings document,
// edited in place. Pages the app renders without a document (/contact, /search) get a search title, a description and
// noindex here. Each row previews what the resolver makes of it as you type (the same resolvePage() the server runs)
// and says where each value comes from. Saving writes the settings document's draft through the core actions API
// (content:write), "Save and publish" publishes it too (content:publish); agents edit the same field with the core
// content tools.
import { createElement as h, useEffect, useMemo, useState } from 'react'
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuTrigger, EmptyState, ErrorState, Input, Label, Link, Skeleton, Switch, Textarea, api, cn, describeError, icons, toast, useProject, useQuery,
  useQueryClient,
} from '@separecms/studio'
import { resolvePage } from './lib/meta.js'
import { checkSite, normalizeRoute, siteDefaults, sourceLabel } from './lib/site.js'
import { SerpPreview } from './serp.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const newKey = () => Math.random().toString(36).slice(2, 10)
/** A localized field's text in `lang` (plain strings from older data count for every language). */
const textOf = (v, lang) => (typeof v === 'string' ? v : isObj(v) && typeof v[lang] === 'string' ? v[lang] : '')
/** Set a localized field's text in `lang`; an empty map is removed. */
function withText(v, lang, text) {
  const next = { ...(isObj(v) ? v : {}) }
  if (text) next[lang] = text
  else delete next[lang]
  return Object.keys(next).length ? next : undefined
}
function setField(item, key, value) {
  const next = { ...item }
  if (value === undefined || value === false || value === '') delete next[key]
  else next[key] = value
  return next
}

/** The settings document as editors see it: its draft when there is one, else the published version. */
function useSettingsDoc(id) {
  const { pid, ds } = useProject()
  return useQuery({
    queryKey: ['plugin', 'seo', pid, ds, 'settings-doc', id],
    enabled: !!id,
    queryFn: async () => {
      const r = await api(`/p/${encodeURIComponent(pid)}/v1/data/query/${encodeURIComponent(ds)}`, { body: { query: '*[_id in [$id, "drafts." + $id]]', params: { id }, perspective: 'raw' }, tag: 'studio.seo.app-routes' })
      const docs = Array.isArray(r?.result) ? r.result : []
      return docs.find((d) => String(d._id).startsWith('drafts.')) ?? docs[0] ?? null
    },
  })
}

/** Where a preview value comes from, in words; `from` follows the template to the value it wraps. */
function SourceNote({ label, source, settingsTitle }) {
  if (!source) return null
  const opts = { settingsTitle }
  const text = sourceLabel(source, opts) + (source.from ? ` around ${sourceLabel(source.from, opts).replace(/^The /, 'the ')}` : '')
  return h('p', { className: 'text-[11px] text-muted-foreground' }, `${label} from `, h('span', { className: 'font-medium text-foreground' }, text), '.')
}

function RoutePicker({ routes, used, onPick, disabled }) {
  const free = routes.filter((r) => !used.has(normalizeRoute(r.route)))
  if (!routes.length) return null
  return h(DropdownMenu, null,
    h(DropdownMenuTrigger, { asChild: true }, h(Button, { variant: 'outline', size: 'sm', disabled: disabled || !free.length, 'aria-label': 'Pick an app route' }, 'Routes', h(icons.ChevronDown))),
    h(DropdownMenuContent, { align: 'end' },
      h(DropdownMenuLabel, null, 'App routes (pathnames)'),
      free.map((r) => h(DropdownMenuItem, { key: r.route, onSelect: () => onPick(r.route) }, h('span', { className: 'font-mono text-xs' }, r.route)))))
}

function PageRow({ item, index, count, lang, preview, problems, server, routes, used, readOnly, settingsTitle, siteName, onChange, onMove, onRemove }) {
  const id = `seo-page-${item._key}`
  const route = typeof item.route === 'string' ? item.route : ''
  const ignored = server && server.kind !== 'app' && server.kind !== 'path'
  return h('li', { className: 'space-y-3 py-4 first:pt-0 last:pb-0', 'data-testid': 'app-route', 'data-route': normalizeRoute(route) },
    h('div', { className: 'flex flex-wrap items-end gap-2' },
      h('div', { className: 'min-w-0 flex-1 space-y-1.5' },
        h(Label, { htmlFor: `${id}-route` }, 'Route'),
        h(Input, { id: `${id}-route`, value: route, placeholder: '/contact', className: 'font-mono', disabled: readOnly, 'aria-invalid': problems.some((p) => p.field === 'route') || undefined,
          onChange: (e) => onChange(setField(item, 'route', e.target.value)) })),
      h(RoutePicker, { routes, used, disabled: readOnly, onPick: (r) => onChange(setField(item, 'route', r)) }),
      h('div', { className: 'flex gap-1' },
        h(Button, { variant: 'ghost', size: 'icon', disabled: readOnly || index === 0, onClick: () => onMove(-1), 'aria-label': `Move ${route || 'this route'} up` }, h(icons.ArrowUp)),
        h(Button, { variant: 'ghost', size: 'icon', disabled: readOnly || index === count - 1, onClick: () => onMove(1), 'aria-label': `Move ${route || 'this route'} down` }, h(icons.ArrowDown)),
        h(Button, { variant: 'ghost', size: 'icon', disabled: readOnly, onClick: onRemove, 'aria-label': `Remove ${route || 'this route'}` }, h(icons.Trash2)))),
    problems.length || ignored ? h('ul', { className: 'space-y-1' },
      problems.map((p, n) => h('li', { key: n, className: 'flex gap-2 text-xs' }, h('span', { className: cn('seo-dot mt-1', p.severity === 'error' ? 'seo-dot-problem' : 'seo-dot-improve'), 'aria-hidden': true }), h('span', null, p.message, p.fix ? ` ${p.fix}` : ''))),
      ignored ? h('li', { className: 'flex gap-2 text-xs' }, h('span', { className: 'seo-dot seo-dot-improve mt-1', 'aria-hidden': true }), h('span', null, `A ${server.kind === 'document' ? 'document' : server.kind === 'archive' ? 'type archive' : 'language root'} owns this URL, so its own SEO fields apply and this entry is ignored.`)) : null) : null,
    h('div', { className: 'grid gap-3 sm:grid-cols-2' },
      h('div', { className: 'space-y-1.5' },
        h(Label, { htmlFor: `${id}-title` }, 'Meta title'),
        h(Input, { id: `${id}-title`, value: textOf(item.title, lang), placeholder: preview?.titleFallback ?? '', disabled: readOnly, onChange: (e) => onChange(setField(item, 'title', withText(item.title, lang, e.target.value))) })),
      h('div', { className: 'space-y-1.5' },
        h(Label, { htmlFor: `${id}-description` }, 'Meta description'),
        h(Textarea, { id: `${id}-description`, rows: 2, value: textOf(item.description, lang), placeholder: preview?.descriptionFallback ?? '', disabled: readOnly, onChange: (e) => onChange(setField(item, 'description', withText(item.description, lang, e.target.value))) }))),
    h('div', { className: 'flex flex-wrap items-center gap-x-4 gap-y-2' },
      h('div', { className: 'flex items-center gap-2' },
        h(Switch, { id: `${id}-noindex`, checked: item.noIndex === true, disabled: readOnly, onCheckedChange: (v) => onChange(setField(item, 'noIndex', v === true)) }),
        h(Label, { htmlFor: `${id}-noindex`, className: 'font-normal' }, 'Hide from search engines (noindex)')),
      item.image ? h(Badge, { variant: 'outline', className: 'font-normal' }, 'Own share image') : null),
    preview ? h('div', { className: 'space-y-1.5' },
      h(SerpPreview, { meta: preview.meta, url: preview.url, siteName }),
      h(SourceNote, { label: 'Title', source: preview.meta.sources.title, settingsTitle }),
      h(SourceNote, { label: 'Description', source: preview.meta.sources.description, settingsTitle }),
      preview.meta.robots.index ? null : h('p', { className: 'text-[11px] text-muted-foreground' }, 'noindex: search engines leave the page out, and so does the sitemap.')) : null)
}

/**
 * `r` is the settings check (`seo_settings_check`) of the tab's site and language; `lang` the language being edited;
 * `root` the language root's URL (for the preview URLs of new rows).
 */
export function AppRoutes({ r, lang, root, siteName }) {
  const { pid, ds, can, to, project } = useProject()
  const qc = useQueryClient()
  const w = r.siteSettings
  const field = w.field
  const q = useSettingsDoc(w.document)
  const doc = q.data
  const saved = useMemo(() => (Array.isArray(doc?.[field]?.pages) ? doc[field].pages : []), [doc, field])
  const [items, setItems] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setItems(null) }, [doc?._rev, doc?._id])
  const list = items ?? saved
  const dirty = items !== null && JSON.stringify(items) !== JSON.stringify(saved)
  const readOnly = !can('content:write') || !doc
  const canPublish = can('content:publish')

  const defaultLanguage = project.settings?.i18n?.defaultLanguage
  const langs = useMemo(() => [...new Set([lang, defaultLanguage].filter(Boolean))], [lang, defaultLanguage])
  const routes = r.appRoutes ?? []
  const used = new Set(list.map((p) => normalizeRoute(p?.route)).filter(Boolean))
  // Live: the site defaults with the edited list, the resolver per row, the value checks per row.
  const site = useMemo(() => siteDefaults(doc ? { ...doc, [field]: { ...(doc[field] ?? {}), pages: list } } : null, { field, langs }), [doc, field, list, langs])
  const issues = useMemo(() => checkSite(site, { raw: { ...(doc?.[field] ?? {}), pages: list } }).filter((i) => /^.+\.pages\[\d+\]/.test(i.path)), [site, doc, field, list])
  const base = String(root ?? '').replace(/\/+$/, '')
  const previews = list.map((item) => {
    const route = normalizeRoute(item?.route)
    if (!route) return null
    const server = (r.pages ?? []).find((p) => p.key && p.key === item._key && normalizeRoute(p.route) === route)
    const meta = resolvePage({ kind: 'app', route, path: route, site, settings: r.settings ?? {}, locale: lang, assets: {} })
    const bare = resolvePage({ kind: 'app', route, path: route, site: { ...site, pages: [] }, settings: r.settings ?? {}, locale: lang, assets: {} })
    return { meta, url: server?.url ?? (base ? `${base}${route}` : route), titleFallback: bare.title, descriptionFallback: bare.description }
  })

  const update = (next) => setItems(next)
  const save = async (publish) => {
    setBusy(true)
    try {
      const actions = [{ actionType: 'sanity.action.document.edit', publishedId: w.document, patch: { ...(list.length ? { set: { [`${field}.pages`]: list } } : { unset: [`${field}.pages`] }), ...(String(doc?._id).startsWith('drafts.') && doc?._rev ? { ifRevisionID: doc._rev } : {}) } }]
      if (publish) actions.push({ actionType: 'sanity.action.document.publish', publishedId: w.document })
      await api(`/p/${encodeURIComponent(pid)}/v1/data/actions/${encodeURIComponent(ds)}`, { body: { actions } })
      toast.success(publish ? 'App routes published' : 'App routes saved as a draft', publish ? undefined : { description: 'Publish the site settings so the website uses them.' })
      setItems(null)
      await qc.invalidateQueries({ queryKey: ['plugin', 'seo', pid, ds] })
    } catch (e) {
      const d = describeError(e)
      toast.error(`Could not save: ${d.title}`, { description: d.description })
      if (e?.code === 'revision_mismatch') { setItems(null); await q.refetch() }
    } finally {
      setBusy(false)
    }
  }
  const add = () => {
    const free = routes.find((x) => !x.params && !used.has(normalizeRoute(x.route)))
    update([...list, { _key: newKey(), _type: 'seoSitePage', route: free?.route ?? '' }])
  }

  const header = h(CardHeader, null,
    h(CardTitle, null, 'App routes'),
    h(CardDescription, null, 'Pages your app renders without a document, such as /contact or /search: their search title, description and indexing. Empty fields use the route name through the title template and the site description.'))
  if (q.isLoading) return h(Card, null, header, h(CardContent, { 'aria-busy': true }, h(Skeleton, { className: 'h-32 rounded-lg' })))
  if (q.error) return h(Card, null, header, h(CardContent, null, h(ErrorState, { error: q.error, onRetry: () => q.refetch() })))
  if (!doc) return h(Card, null, header, h(CardContent, null, h(EmptyState, { icon: icons.Globe, title: 'No site settings document yet', variant: 'card',
    action: w.type ? h(Button, { asChild: true, size: 'sm', variant: 'outline' }, h(Link, { to: to('content', w.type) }, 'Open site settings')) : null },
    'Create and publish the site settings first; app routes are saved in it.')))

  return h(Card, { 'data-testid': 'app-routes' }, header,
    h(CardContent, { className: 'space-y-4' },
      list.length ? h('ul', { className: 'divide-y' }, list.map((item, i) => h(PageRow, {
        key: item._key ?? i, item, index: i, count: list.length, lang, preview: previews[i], routes, used, readOnly, siteName,
        settingsTitle: w.title ?? 'Site settings',
        server: (r.pages ?? []).find((p) => p.key && p.key === item._key && normalizeRoute(p.route) === normalizeRoute(item.route)),
        problems: issues.filter((x) => x.path.startsWith(`${field}.pages[${i}]`)).map((x) => ({ ...x, field: x.path.endsWith('.route') ? 'route' : 'other' })),
        onChange: (next) => update(list.map((x, n) => (n === i ? next : x))),
        onMove: (d) => { const next = [...list]; const [m] = next.splice(i, 1); next.splice(i + d, 0, m); update(next) },
        onRemove: () => update(list.filter((_, n) => n !== i)),
      }))) : h(EmptyState, { icon: icons.Globe, title: 'No app routes yet', variant: 'card' },
        routes.length ? `Add ${routes.slice(0, 3).map((x) => x.route).join(', ')}${routes.length > 3 ? ', …' : ''} or any path your app serves.` : 'Add a path your app serves, such as /contact or /search. App routes with translated paths are set under Settings → Languages & URLs (pathnames).'),
      h('div', { className: 'flex flex-wrap items-center gap-2' },
        h(Button, { variant: 'outline', size: 'sm', onClick: add, disabled: readOnly }, h(icons.Plus), 'Add app route'),
        h('div', { className: 'flex-1' }),
        dirty ? h(Badge, { variant: 'outline', className: 'border-amber-500/50 font-normal text-amber-700 dark:text-amber-400' }, 'Unsaved changes') : null,
        dirty ? h(Button, { variant: 'ghost', size: 'sm', onClick: () => setItems(null), disabled: busy }, 'Discard') : null,
        h(Button, { variant: canPublish ? 'outline' : 'default', size: 'sm', onClick: () => save(false), disabled: readOnly || !dirty || busy, 'data-testid': 'save-app-routes' }, h(icons.Check), 'Save draft'),
        canPublish ? h(Button, { size: 'sm', onClick: () => save(true), disabled: readOnly || busy || (!dirty && !String(doc._id).startsWith('drafts.')), 'data-testid': 'publish-app-routes' }, h(icons.Send), dirty ? 'Save and publish' : 'Publish') : null),
      readOnly && doc ? h('p', { className: 'text-xs text-muted-foreground' }, 'You can view the app routes; editing them needs permission to write content.') : null))
}

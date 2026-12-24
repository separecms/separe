// What the Share images screens share: the server's overview, the address of a preview, a drawn card with its loading and
// error states, a small sketch of a template, the choice of a template, and the words for where a value comes from.
// Plain browser ES modules: React and the Studio API come from the Studio's import map, so there is no build step.
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, CodeBlock, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton,
  Tooltip, TooltipContent, TooltipTrigger, api, cn, icons, useProject, usePluginApi, useQuery,
} from '@separecms/studio'
import { STARTERS } from '../lib/templates.js'

export const NAME = 'seo'
export const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`
export const baseId = (id) => String(id ?? '').replace(/^drafts\./, '')

export function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** GET /cards/templates: the settings, the templates and what uses them, every type and page, problems. */
export const overviewKey = (pid) => ['plugin', NAME, pid, 'templates']
export function useOverview() {
  const { pid } = useProject()
  const cards = usePluginApi(NAME)
  return useQuery({ queryKey: overviewKey(pid), queryFn: () => cards.get('/cards/templates') })
}

/**
 * The address of a preview: a document (`id`) or a page that is no document (`page`), with unsaved work: `settings`
 * ({ project, sites }), a `template` by name, a `layout`; `noPicture` draws the document as if it had no picture.
 */
export function previewSrc({ pid, ds, target, perspective = 'drafts', template, layout, settings, site, lang, noPicture, bust }) {
  const q = new URLSearchParams({ dataset: ds, ...(target.page ? { page: target.page } : { id: target.id, perspective }) })
  if (template) q.set('template', template)
  if (site) q.set('site', site)
  if (lang) q.set('lang', lang)
  if (layout) q.set('layout', JSON.stringify(layout))
  if (settings && (Object.keys(settings.project).length || Object.keys(settings.sites).length)) q.set('settings', JSON.stringify(settings))
  if (noPicture) q.set('picture', 'none')
  if (bust) q.set('_', String(bust))
  return `/plugins/${NAME}/${encodeURIComponent(pid)}/cards/preview?${q}`
}

/**
 * A drawn card. While the next picture is on its way the last one stays, so the card does not flicker with every change.
 * The preview route answers problems as JSON; they show in the picture's place. `onSettled` is called when a picture is in or failed.
 */
export function CardImage({ src, alt, size = { width: 1200, height: 630 }, onSettled, className, testId = 'og-card' }) {
  const [shown, setShown] = useState(null)
  const [failed, setFailed] = useState(null) // { src, error }
  const now = useRef(src)
  now.current = src
  const settled = useRef(onSettled)
  settled.current = onSettled
  const error = failed?.src === src ? failed : null
  const busy = shown !== src && !error
  const onLoad = (x) => { if (now.current === x) { setShown(x); settled.current?.() } }
  const onError = async (x) => {
    let error = null
    try { const r = await fetch(x, { credentials: 'same-origin' }); if (r.ok) { return onLoad(x) } error = (await r.json())?.error ?? null } catch { /* no answer to read */ }
    if (now.current === x) { setFailed({ src: x, error }); settled.current?.() }
  }
  const pictures = [...new Set([shown, src].filter(Boolean))]
  return h('div', { className: cn('relative w-full overflow-hidden rounded-lg border bg-muted', className), style: { aspectRatio: `${size.width} / ${size.height}` }, 'aria-busy': busy, 'data-testid': `${testId}-frame` },
    !shown && busy ? h(Skeleton, { className: 'absolute inset-0 size-full rounded-none' }) : null,
    error ? null : pictures.map((x) => h('img', {
      key: x, src: x, alt: x === src ? alt : '', onLoad: () => onLoad(x), onError: () => { void onError(x) },
      ...(x === src ? { 'data-testid': testId } : { 'aria-hidden': true }),
      className: cn('absolute inset-0 size-full object-cover', x === shown ? 'opacity-100' : 'opacity-0'),
    })),
    busy && shown ? h('span', { className: 'absolute top-2 right-2 rounded-md bg-background/85 p-1 text-muted-foreground' }, h(icons.Loader2, { className: 'size-3.5 animate-spin motion-reduce:animate-none', 'aria-hidden': true })) : null,
    error ? h('div', { className: 'absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center', role: 'alert' },
      h(icons.AlertTriangle, { className: 'size-5 text-destructive', 'aria-hidden': true }),
      h('p', { className: 'text-sm font-medium' }, error.error?.message ?? 'The card could not be drawn'),
      h('p', { className: 'text-xs text-muted-foreground' }, error.error?.hint ?? 'Try again in a moment.')) : null)
}

/** Several drawn cards one after the other: `[n, next]`, the first `n` may load. The server is never asked for all at once. */
export function useOneByOne(key) {
  const [state, setState] = useState({ key, n: 1 })
  const n = state.key === key ? state.n : 1
  const next = useCallback((i) => setState((s) => { const at = s.key === key ? s.n : 1; return { key, n: Math.max(at, i + 2) } }), [key])
  return [n, next]
}

// ------------------------------------------------------------------ templates in words and in small

export const layoutOf = (t) => t?.layout ?? STARTERS[t?.name] ?? null
export const SOURCES = [['studio', 'Made here'], ['builtin', 'Built in'], ['code', 'From the schema']]

const BAR = { logo: 9, siteName: 20, eyebrow: 16, author: 18, date: 14, siteAddress: 18, field: 22, text: 24, line: 12 }

/** A template in small, from its blocks: no card is drawn for it. A template from code has no blocks to show. */
export function TemplateSketch({ template, className }) {
  const l = layoutOf(template)
  const accent = l?.ground === 'accent'
  const ink = accent || l?.image?.place === 'behind' ? 'fill-white' : 'fill-foreground'
  const place = l?.image?.place ?? 'none'
  const w = l?.image?.size === 'third' ? 40 : 60
  const left = place === 'left' ? w + 7 : 7
  const room = place === 'left' || place === 'right' ? 120 - w - 14 : 106
  const bar = (key, x, y, width, height, cls) => h('rect', { key, x, y, width, height, rx: height / 2.5, className: cls })
  const row = (list, y, name) => { let x = left; return (list ?? []).map((b, i) => { const bw = Math.min(BAR[b.block] ?? 14, room / 3); const el = bar(`${name}${i}`, x, y, bw, b.block === 'line' ? 1.5 : 3.5, cn(ink, 'opacity-60')); x += bw + 4; return el }) }
  const middle = () => {
    const rows = (l.middle ?? []).flatMap((b) => (b.block === 'title' ? [[0.92, 6, 'opacity-95'], [0.66, 6, 'opacity-95']] : b.block === 'subtitle' ? [[0.8, 3, 'opacity-45'], [0.55, 3, 'opacity-45']] : [[(BAR[b.block] ?? 18) / room, b.block === 'line' ? 1.5 : 3.5, 'opacity-70']]))
    const tall = rows.reduce((n, [, r]) => n + r + 2.5, 0)
    let y = place === 'behind' ? 52 - tall : Math.max(15, 31.5 - tall / 2)
    return rows.map(([part, height, cls], i) => { const el = bar(`m${i}`, left, y, Math.min(1, part) * room, height, cn(ink, cls)); y += height + 2.5; return el })
  }
  return h('svg', { viewBox: '0 0 120 63', className: cn('shrink-0 overflow-hidden rounded-[3px] border bg-card', className), 'aria-hidden': true, 'data-sketch': '' },
    !l ? [h('rect', { key: 'g', width: 120, height: 63, className: 'fill-muted' }), h('text', { key: 't', x: 60, y: 39, textAnchor: 'middle', className: 'fill-muted-foreground font-mono', style: { fontSize: 22 } }, '{ }')]
      : [
        h('rect', { key: 'g', width: 120, height: 63, className: accent ? 'fill-primary' : 'fill-card' }),
        place === 'right' ? h('rect', { key: 'p', x: 120 - w, width: w, height: 63, className: 'fill-muted-foreground/30' }) : place === 'left' ? h('rect', { key: 'p', width: w, height: 63, className: 'fill-muted-foreground/30' }) : place === 'behind' ? h('rect', { key: 'p', width: 120, height: 63, style: { fill: '#4b5563' } }) : null,
        ...row(l.top, 7, 't'), ...middle(), ...row(l.bottom, 53, 'b'),
      ])
}

const label = (text) => h('div', { key: `label-${text}`, role: 'presentation', className: 'px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground' }, text)
export const NEW_TEMPLATE = '+new'

/** The choice of a template: names with a small sketch, in groups. `defaultTitle` adds "Default (…)", or "From the schema (…)" with `defaultLabel`; `onNew` a way to make one. */
export function TemplateSelect({ id, value, onChange, templates, disabled, defaultTitle, defaultLabel = 'Default', name, onNew, className }) {
  const known = !value || value === 'default' || templates.some((t) => t.name === value)
  const item = (t) => h(SelectItem, { key: t.name, value: t.name, className: '[&>span:last-child]:min-w-0' }, h('span', { className: 'flex min-w-0 items-center gap-2.5' }, h(TemplateSketch, { template: t, className: 'w-10' }), h('span', { className: 'min-w-0 truncate' }, t.title)))
  return h(Select, { value: value || 'default', disabled, onValueChange: (v) => (v === NEW_TEMPLATE ? onNew() : onChange(v)) },
    h(SelectTrigger, { id, className: cn('h-8 w-48 min-w-0 [&_[data-sketch]]:hidden', !known && 'border-destructive', className), 'aria-label': name }, h(SelectValue, { className: 'min-w-0' })),
    h(SelectContent, { className: 'max-w-80' },
      defaultTitle ? h(SelectItem, { value: 'default' }, h('span', { className: 'block min-w-0 truncate' }, `${defaultLabel} (${defaultTitle})`)) : null,
      known ? null : h(SelectItem, { value }, `${value} (deleted)`),
      SOURCES.map(([source, title]) => { const list = templates.filter((t) => t.source === source); return list.length ? [label(title), ...list.map(item)] : null }),
      onNew ? h(SelectItem, { value: NEW_TEMPLATE, className: 'mt-1 border-t pt-2' }, 'New template…') : null))
}

/** What a template is used by, in words: "Default, Posts and 2 more". */
export function usedByWords(t, pages = []) {
  const u = t.usedBy ?? {}
  const names = [...(u.isDefault ? ['the default'] : []), ...(u.types ?? []).map((x) => x.title), ...(u.pages ?? []).map((p) => pageTitle(pages.find((x) => x.page === p) ?? { page: p }))]
  if (!names.length) return ''
  return names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
}

/** The name of a page that is no document. */
export const pageTitle = (p) => (p.page === 'start' ? 'Start page' : p.page.startsWith('archive:') ? `${p.title ?? p.page.slice(8)} list` : p.page.slice(4))
export const pageDetail = (p) => (p.kind === 'app' ? 'A page of your app' : p.path)

// ------------------------------------------------------------------ small pieces

/** Cards of a type the schema turned on or off: who changes that and where. */
export function SetInCode({ on }) {
  return h(Tooltip, null,
    h(TooltipTrigger, { asChild: true }, h(Badge, { variant: 'outline', tabIndex: 0, className: 'shrink-0 gap-1 font-normal text-muted-foreground' }, h(icons.Lock, { className: 'size-3', 'aria-hidden': true }), 'Set in code')),
    h(TooltipContent, { className: 'max-w-64' }, `The schema turns these cards ${on ? 'on' : 'off'} (options.og of the type). A developer changes it there and deploys the schema.`))
}

export function RendererAlert({ renderer }) {
  if (!renderer || renderer.available) return null
  return h(Alert, { variant: 'destructive' },
    h(icons.AlertTriangle, { className: 'size-4' }),
    h(AlertTitle, null, 'The server cannot draw cards yet'),
    h(AlertDescription, { className: 'space-y-2' }, h('p', null, renderer.hint ?? renderer.message), h(CodeBlock, { code: 'npm install satori@0.67.1', label: 'Terminal' })))
}

/** What the card leaves out or puts in place of something: emoji, letters its fonts lack, a missing title or field. */
export function CardNotes({ notes }) {
  if (!notes?.length) return null
  return h(Alert, { 'data-testid': 'og-notes' }, h(icons.Info, { className: 'size-4' }), h(AlertTitle, null, 'The card differs from the page'),
    h(AlertDescription, { className: 'space-y-2' }, ...notes.map((n) => h('p', { key: `${n.path}-${n.code}` }, n.message, n.hint ? ` ${n.hint}.` : ''))))
}

const wordsOf = (name) => { const s = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase(); return s === 'seo' ? 'SEO' : s.charAt(0).toUpperCase() + s.slice(1) }
/** Where a card value comes from, in words: "coalesce(seo.metaDescription, excerpt)" reads "SEO › Meta description, or Excerpt". */
export const fromInWords = (expr) => {
  const list = (/^coalesce\((.*)\)$/.exec(expr)?.[1] ?? expr).split(',').map((x) => x.trim())
  return list.every((x) => /^\w+(\[\d*\])?((\.|->)\w+(\[\d*\])?)*$/.test(x)) ? list.map((x) => x.replace(/\[\d*\]/g, '').split(/\.|->/).map(wordsOf).join(' › ')).join(', or ') : 'An expression in the schema'
}

// ------------------------------------------------------------------ pages to look at

/** A readable title: a localized one in its first language, else the id. */
const titleOf = (d) => (typeof d.title === 'string' && d.title.trim() ? d.title : isObj(d.title) ? String(Object.values(d.title).find((x) => typeof x === 'string' && x) ?? d._id) : baseId(d._id))
const rowsOf = (list) => { const seen = new Set(); return list.map((d) => ({ id: baseId(d._id), type: d._type, title: titleOf(d) })).filter((d) => !seen.has(d.id) && seen.add(d.id)) }

/** The latest documents of these types, drafts included. */
export function useLatestPages(types, limit = 30) {
  const { pid, ds } = useProject()
  return useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'pages', types.join(','), limit], enabled: types.length > 0,
    queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: `*[_type in $types] | order(_updatedAt desc)[0...${limit}]{_id, _type, "title": coalesce(title, name, headline)}`, params: { types }, perspective: 'drafts' } }).then((r) => rowsOf(r.result ?? [])),
  })
}

/** Documents by their words, for the page picker. */
export const findPages = ({ pid, ds, types, q }) => api(`/p/${pid}/v1/search/${ds}`, { body: { q, types, perspective: 'drafts', pageSize: 20 } }).then((r) => rowsOf((r.hits ?? []).map((x) => ({ _id: x.id, _type: x.type, title: x.title }))))

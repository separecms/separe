// Share images Studio module: a "Share images" tool page (the theme, templates and types, with a live preview of a
// real document) and a "Share image" document view (the document's card, its values and where they come from).
// Plain browser ES module: React and the Studio API come from the Studio's import map, so there is no build step.
// Values the code owns (options.og on a type, a template's theme) show as locked; agents do the same through the seo_card_* tools.
// The "Share image" tab only on the types that get cards (../lib/applies.js); private types never.
import { createElement as h, Fragment, useEffect, useMemo, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CodeBlock, CopyButton,
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, EmptyState, ErrorState, Input, Label, Link, PageHeader,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, Switch, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  SettingsChoices, SettingsFontPicker, Tooltip, TooltipContent, TooltipTrigger, TypeTreeList, api, cn, describeError, icons, toast, usePluginApi, useProject, useQuery, useQueryClient,
} from '@separecms/studio'
import { cardApplies } from '../lib/applies.js'
import { PictureNotes, SocialPreview, pictureFrom, useNetworkPicture } from '../social.js'

/** Pick a font file, upload it as a file asset of the dataset and hand its document id to `onUploaded`. */
function uploadFont({ pid, ds, qc, onUploaded }) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.ttf,.otf,.woff,font/ttf,font/otf,font/woff'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const r = await api(`/p/${pid}/v1/assets/files/${ds}`, { method: 'POST', raw: true, body: file, headers: { 'content-type': file.type || 'application/octet-stream' }, query: { filename: file.name } })
      await qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, ds, 'assets', 'font'] })
      onUploaded(r.document._id)
      toast.success(`${file.name} uploaded`, { description: 'Save to use it on your cards.' })
    } catch (e) { const d = describeError(e); toast.error(d.title, { description: d.description }) }
  }
  input.click()
}

const NAME = 'seo'
/** What each setting changes on the card (built-in templates; a template from the schema decides for itself). */
const TOKENS = {
  cardSiteName: { label: 'Site name', help: 'Next to the logo, and part of the image\'s alt text. Empty: the website\'s name (Settings › Websites), else the display name of the project\'s Brand.' },
  logo: { label: 'Logo', help: 'Top left, next to the site name; on a chip in Banner. Empty: the logo of the project\'s Brand (Settings › General).' },
  background: { label: 'Background', help: 'Behind the text. In Split it is the text colour; in Banner, the logo chip.' },
  text: { label: 'Text', help: 'The title and the site name.' },
  muted: { label: 'Secondary text', help: 'The subtitle and the site address.' },
  accent: { label: 'Accent', help: 'The eyebrow above the title and the short rule. In Split, the whole text panel.' },
  headingFont: { label: 'Heading font', help: 'The title and the site name, in bold.' },
  bodyFont: { label: 'Body font', help: 'The eyebrow (bold), the subtitle and the site address.' },
  fallbackImage: { label: 'Fallback image', help: 'Takes the image\'s place when a document has no image of its own.' },
  fallbackBackground: { label: 'Fallback background', help: 'Fills the image area of Split and Banner when there is no image at all.' },
}
const COLORS = ['background', 'text', 'muted', 'accent']
const FONTS = ['headingFont', 'bodyFont']
const IMAGES = ['logo', 'fallbackImage']
const THEME_KEYS = [...COLORS, 'fallbackBackground', ...FONTS]
const SOURCE = { type: 'the type in the schema (options.og)', template: 'the template', settings: 'these settings', default: 'the default', request: 'this preview', builtin: 'built in', code: 'the schema' }
const { REASONS: REASON, appliesRows, appliesTo, withTypes } = cardApplies
/** `types` of the Share image view: only the types that get cards (private types never). */
const ogTypes = (typeDef, { options, project }) => appliesTo(typeDef, { options, settings: project?.settings ?? {} }).on
/** Where the theme shows on each built-in template (the preview's legend). */
const LEGEND = {
  standard: [['Title, site name', 'Heading font in the text colour'], ['Eyebrow, rule', 'Accent'], ['Subtitle, site address', 'Body font in the secondary text colour'], ['Right edge', 'The document\'s image, else the fallback image']],
  minimal: [['Title, site name', 'Heading font in the text colour'], ['Eyebrow, rule', 'Accent'], ['Subtitle, site address', 'Body font in the secondary text colour'], ['Images', 'Only the logo']],
  split: [['Text panel', 'Accent'], ['Title, eyebrow, site', 'The background colour'], ['Left half', 'The image, else the fallback image, else the fallback background']],
  banner: [['Whole card', 'The image, else the fallback image, else the fallback background'], ['Title, eyebrow', 'White on a dark gradient'], ['Logo chip', 'Background, with the site name in the text colour']],
}
const CATEGORIES = [['all', 'All'], ['sans', 'Sans'], ['serif', 'Serif'], ['display', 'Display'], ['mono', 'Mono']]
const BUNDLED_CATEGORY = { 'Inter': 'sans', 'Funnel Display': 'display', 'Source Serif 4': 'serif' }

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const refOf = (v) => (isObj(v) && isObj(v.asset) ? v.asset._ref ?? '' : typeof v === 'string' ? v : '')
const isSet = (v) => v !== undefined && v !== null && v !== '' && !(isObj(v) && !refOf(v))
const hex6 = (v) => (/^#[0-9a-f]{6}$/i.test(v ?? '') ? v : /^#[0-9a-f]{3}$/i.test(v ?? '') ? `#${v.slice(1).split('').map((c) => c + c).join('')}` : '#000000')
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const storage = {
  get: (k) => { try { return window.localStorage.getItem(k) } catch { return null } },
  set: (k, v) => { try { if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v) } catch { /* private mode */ } },
}

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

function useOverview() {
  const { pid } = useProject()
  const og = usePluginApi(NAME)
  return useQuery({ queryKey: ['plugin', NAME, pid, 'templates'], queryFn: () => og.get('/cards/templates') })
}

function previewSrc({ pid, ds, id, perspective = 'drafts', template, theme, site, lang, siteName, bust }) {
  const q = new URLSearchParams({ id, perspective, dataset: ds })
  if (template) q.set('template', template)
  if (site) q.set('site', site)
  if (lang) q.set('lang', lang)
  if (siteName) q.set('siteName', siteName)
  if (theme && Object.keys(theme).length) q.set('theme', JSON.stringify(theme))
  if (bust) q.set('_', String(bust))
  return `/plugins/${NAME}/${encodeURIComponent(pid)}/cards/preview?${q}`
}

/** The card image with loading and error states. The preview route answers JSON errors, shown with their hint. */
function CardImage({ src, alt, size = { width: 1200, height: 630 } }) {
  const [state, setState] = useState('loading')
  const [error, setError] = useState(null)
  useEffect(() => { setState('loading'); setError(null) }, [src])
  const onError = async () => {
    setState('error')
    try { const r = await fetch(src, { credentials: 'same-origin' }); const j = await r.json(); setError(j?.error ?? null) } catch { setError(null) }
  }
  return h('div', { className: 'relative w-full overflow-hidden rounded-lg border bg-muted', style: { aspectRatio: `${size.width} / ${size.height}` }, 'aria-busy': state === 'loading' },
    state === 'loading' ? h(Skeleton, { className: 'absolute inset-0 h-full w-full rounded-none' }) : null,
    state === 'error'
      ? h('div', { className: 'absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center', role: 'alert' },
        h(icons.AlertTriangle, { className: 'size-5 text-destructive' }),
        h('p', { className: 'text-sm font-medium' }, error?.message ?? 'The card could not be rendered'),
        error?.hint ? h('p', { className: 'text-xs text-muted-foreground' }, error.hint) : null)
      : null,
    h('img', { src, alt, className: cn('absolute inset-0 h-full w-full object-cover transition-opacity', state === 'ready' ? 'opacity-100' : 'opacity-0'), onLoad: () => setState('ready'), onError, 'data-testid': 'og-card' }))
}

/**
 * The applies-to list in Settings › Modules & plugins › Share images › Configure › Templates (the settings form renders the cardTypes option with it):
 * the document types grouped like Content (TypeTreeList), each with its type title and name, why it gets cards or
 * not, and a switch. Private types show the lock and stay off; types the schema decides show "Set in code".
 */
function AppliesToField({ value, onChange, readOnly }) {
  const { project, schema } = useProject()
  const options = { cardTypes: value ?? {} }
  const rows = appliesRows(schema?.types ?? [], { options, settings: project?.settings ?? {} })
  const set = (type, on) => {
    const next = withTypes(options, schema?.types ?? [], { [type]: on }, { settings: project?.settings ?? {} })
    onChange(next.on.length || next.off.length ? next : undefined)
  }
  return h(TypeTreeList, {
    rows, label: 'Document types', storageKey: 'og-settings-applies-to', testId: 'og-applies-to',
    empty: h('p', { className: 'text-sm text-muted-foreground' }, 'No document types yet.'),
    isOn: (r) => r.on, summary: (n, total) => `${n} of ${total} get cards`,
    rowProps: (r) => ({ 'data-testid': `og-applies-${r.type}`, 'data-on': r.on ? 'true' : 'false' }),
    renderBadges: (r) => (r.source === 'code' ? h(Locked, { by: 'type' }) : null),
    renderDetail: (r) => REASON[r.reason] ?? r.reason,
    renderControl: (r) => h(Switch, { checked: r.on, disabled: readOnly || r.locked, 'aria-label': `Cards for ${r.title}`, onCheckedChange: (v) => set(r.type, v === r.hasUrl ? null : v) }),
  })
}

function Locked({ by }) {
  return h(Tooltip, null,
    h(TooltipTrigger, { asChild: true }, h('span', { className: 'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground', tabIndex: 0, 'aria-label': `Set in code by ${SOURCE[by] ?? by}` }, h(icons.Lock, { className: 'size-3' }), 'Set in code')),
    h(TooltipContent, null, `Set by ${SOURCE[by] ?? by}. Change it in code and deploy the schema.`))
}

function RendererAlert({ renderer }) {
  if (!renderer || renderer.available) return null
  return h(Alert, { variant: 'destructive' },
    h(icons.AlertTriangle, { className: 'size-4' }),
    h(AlertTitle, null, 'The card renderer is not installed'),
    h(AlertDescription, { className: 'space-y-2' }, h('p', null, renderer.hint ?? renderer.message), h(CodeBlock, { code: 'npm install satori@0.67.1', label: 'Terminal' })))
}

// ------------------------------------------------------------------ settings pickers (2026-11-17)
// Settings › Modules & plugins › Share images › Configure: the settings form draws these for the options that name them
// (options.component). They add what only the project knows: the schema's own templates, installed Google fonts and
// uploaded font files. Server admin › Modules & plugins has no project, so it uses the form's own pickers with the manifest's
// suggestions (the built-in templates and fonts).

const PREVIEW_BASE = `/admin/plugins/${NAME}/`
/** The manifest's suggestion pictures by value (paths in this Studio folder). */
const suggestionsOf = (field) => Object.fromEntries((field?.options?.suggestions ?? []).filter(isObj).map((s) => [s.value, { ...s, preview: s.preview ? PREVIEW_BASE + s.preview : undefined }]))

/** The default template: a gallery of the built-in templates and the ones the schema defines. */
function TemplateField({ field, value, onChange, readOnly, id }) {
  const ov = useOverview()
  const known = suggestionsOf(field)
  if (ov.isLoading) return h('div', { className: 'grid grid-cols-1 gap-3 min-[480px]:grid-cols-2' }, [0, 1].map((i) => h(Skeleton, { key: i, className: 'aspect-[1200/760] w-full rounded-lg' })))
  if (ov.error) return h(ErrorState, { error: ov.error, onRetry: () => ov.refetch() })
  const choices = (ov.data?.templates ?? []).map((t) => ({ value: t.name, title: t.title, description: t.description || known[t.name]?.description, preview: known[t.name]?.preview, code: t.source === 'code', type: t.type }))
  return h(SettingsChoices, {
    id, label: field.title ?? 'Template', layout: 'cards', choices, value, onChange, readOnly, fallback: 'standard',
    renderBadge: (c) => (choices.find((x) => x.value === c.value)?.code ? h(Badge, { variant: 'outline', className: 'h-5 px-1.5 text-[11px] font-normal' }, 'From your schema') : null),
  })
}

/** A template per document type: the types that get cards, each with its template (Default or one of the gallery's). */
function TypeTemplatesField({ value, onChange, readOnly }) {
  const ov = useOverview()
  if (ov.isLoading) return h(Skeleton, { className: 'h-40 w-full rounded-lg' })
  if (ov.error) return h(ErrorState, { error: ov.error, onRetry: () => ov.refetch() })
  const o = ov.data
  const list = Array.isArray(value) ? value.filter(isObj) : []
  const rows = (o.types ?? []).filter((t) => t.covered)
  const set = (type, template) => {
    const rest = list.filter((r) => r.type !== type)
    const next = template === 'default' ? rest : [...rest, { type, template }]
    onChange(next.length ? next : undefined)
  }
  return h(TypeTreeList, {
    rows, label: 'Template per type', storageKey: 'og-settings-type-templates', testId: 'og-type-templates',
    empty: h(EmptyState, { icon: icons.FileText, title: 'No type gets cards yet', variant: 'card' }, 'Turn cards on for a type above first.'),
    summary: (_n, total) => plural(total, 'type'),
    renderDetail: (t) => (t.template?.source === 'type' ? 'The schema sets its template' : null),
    renderControl: (t) => {
      if (t.template?.source === 'type') return h(Locked, { by: 'type' })
      const row = list.find((r) => r.type === t.type)
      return h(Select, { value: row?.template || 'default', disabled: readOnly, onValueChange: (v) => set(t.type, v) },
        h(SelectTrigger, { className: 'h-8 w-44 min-w-0', 'aria-label': `Template for ${t.title}` }, h(SelectValue, { className: 'min-w-0' })),
        h(SelectContent, null, h(SelectItem, { value: 'default' }, 'Default template'), (o.templates ?? []).map((x) => h(SelectItem, { key: x.name, value: x.name }, x.title))))
    },
  })
}

/** A font: the bundled families, the Google fonts installed in this dataset and uploaded font files; add or upload more. */
function FontField({ field, value, onChange, readOnly, id }) {
  const { pid, ds, can } = useProject()
  const qc = useQueryClient()
  const ov = useOverview()
  const files = useAssets('font')
  const [dialog, setDialog] = useState(false)
  const known = suggestionsOf(field)
  if (ov.isLoading) return h(Skeleton, { className: 'h-28 w-full rounded-lg' })
  if (ov.error) return h(ErrorState, { error: ov.error, onRetry: () => ov.refetch() })
  const o = ov.data
  const bundled = o.fonts ?? ['Inter']
  const google = o.googleFonts?.installed ?? []
  const googleAssets = new Set(google.flatMap((g) => g.assets ?? []))
  const uploads = (files.data ?? []).filter((f) => !googleAssets.has(f._id))
  const choices = [
    ...bundled.map((f) => ({ value: f, title: f, description: known[f]?.description, preview: known[f]?.preview, group: 'Included with Separe', family: f })),
    ...google.filter((g) => g.inDataset).map((g) => ({ value: g.family, title: g.family, description: 'Google font, installed', group: 'Google Fonts', family: g.family })),
    ...uploads.map((f) => ({ value: f._id, title: f.title, description: 'Uploaded font file', group: 'Uploaded files' })),
  ]
  const admin = can('admin') && !readOnly
  const upload = () => uploadFont({ pid, ds, qc, onUploaded: onChange })
  return h(Fragment, null,
    h(SettingsFontPicker, {
      id, label: field.title ?? 'Font', choices, value, onChange, readOnly, fallback: 'Inter',
      actions: admin ? h(Fragment, null,
        h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: () => setDialog(true) }, h(icons.Plus, { className: 'size-4' }), 'Add a Google font'),
        h(Button, { type: 'button', size: 'sm', variant: 'ghost', onClick: upload }, h(icons.Upload, { className: 'size-4' }), 'Upload a font file')) : null,
    }),
    admin ? h(GoogleFontDialog, {
      open: dialog, onOpenChange: setDialog, target: field.name, suggested: o.googleFonts?.suggested ?? [], installed: google, bundled,
      onPicked: async (family, result) => {
        setDialog(false)
        if (result) await qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, 'templates'] })
        onChange(family)
        if (result) toast.success(`${family} downloaded`, { description: 'Save to use it on your cards.' })
      },
    }) : null)
}

// ------------------------------------------------------------------ the document view

const VALUES = [['title', 'Title'], ['subtitle', 'Subtitle'], ['eyebrow', 'Eyebrow'], ['alt', 'Alt text']]

/** The words on the card and where each comes from. */
function CardValues({ plan }) {
  return h('div', { className: 'overflow-x-auto rounded-lg border' }, h(Table, null,
    h(TableHeader, null, h(TableRow, null, h(TableHead, null, 'Value'), h(TableHead, null, 'On the card'), h(TableHead, { className: 'hidden sm:table-cell' }, 'From'))),
    h(TableBody, null, VALUES.map(([k, label]) => h(TableRow, { key: k },
      h(TableCell, { className: 'whitespace-nowrap text-sm font-medium' }, label),
      h(TableCell, { className: 'max-w-0 truncate text-sm' }, plan.values[k] || h('span', { className: 'text-muted-foreground' }, 'Empty')),
      h(TableCell, { className: 'hidden text-xs text-muted-foreground sm:table-cell', title: plan.mapping?.[k]?.expr }, plan.mapping?.[k] ? fromInWords(plan.mapping[k].expr) : k === 'eyebrow' ? 'the type title' : k === 'alt' ? 'title and site name' : '–'))))))
}

/** What networks show for the page: the same previews, with the same picture, as the SEO analysis tab. */
function NetworkPreviews({ picture }) {
  if (picture.error) return h(ErrorState, { error: picture.error, onRetry: () => picture.refetch() })
  const p = picture.data
  const meta = { openGraph: { title: p?.title ?? '', description: p?.description ?? '', images: [] }, twitter: { card: p?.xCard, images: [] } }
  const same = !p?.x || !p?.image || p.x.url === p.image.url
  return h('section', { className: 'space-y-3', 'aria-label': 'What networks show', 'data-testid': 'og-networks' },
    h('h3', { className: 'text-sm font-medium' }, 'What people see when they share this page'),
    h(PictureNotes, { picture }),
    h('div', { className: 'grid items-start gap-4 @lg:grid-cols-2' },
      h(SocialPreview, { meta, url: p?.url, kind: 'og', picture }), h(SocialPreview, { meta, url: p?.url, kind: 'x', picture })),
    p?.image ? h('p', { className: 'text-xs text-muted-foreground', 'data-testid': 'og-picture-from' },
      `The picture is ${pictureFrom(p.image)}${same ? '' : `; on X it is ${pictureFrom(p.x)}`}. The previews show unpublished changes; networks get them once the page is published.`) : null)
}

function ShareImageView({ id, document, locale }) {
  const { pid, ds, can, to } = useProject()
  const og = usePluginApi(NAME)
  const qc = useQueryClient()
  const rev = useDebounced(document?._rev ?? document?._updatedAt ?? '', 900)
  const base = String(id ?? '').replace(/^drafts\./, '')
  const picture = useNetworkPicture({ id, document, locale })
  // The card of the language and site the page has, so that this preview is the card networks get.
  const where = picture.data ? { ...(picture.data.lang ? { lang: picture.data.lang } : {}), ...(picture.data.site ? { site: picture.data.site } : {}) } : {}
  const info = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'plan', base, rev, where.lang ?? '', where.site ?? ''], queryFn: () => og.get('/cards/preview', { query: { id: base, json: 1, ...where } }), enabled: !!base && !picture.isLoading })
  const [busy, setBusy] = useState(false)
  if (!base) return null
  if (picture.isLoading || info.isLoading) return h('div', { className: 'mx-auto w-full max-w-3xl space-y-4 p-4' }, h(Skeleton, { className: 'aspect-[1200/630] w-full' }), h(Skeleton, { className: 'h-24 w-full' }))
  if (info.error) return h('div', { className: 'p-4' }, h(ErrorState, { error: info.error, onRetry: () => info.refetch() }))
  const d = info.data
  const plan = d.plan
  const regenerate = async () => {
    setBusy(true)
    try { const r = await og.post('/cards/regenerate', { ids: [base] }); toast.success(r.rendered.length ? 'Card rendered again' : 'Nothing to render (publish the document first)'); qc.invalidateQueries({ queryKey: ['plugin', NAME, pid] }) }
    catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }) } finally { setBusy(false) }
  }
  const privateDataset = d.reason === 'private_dataset' // PictureNotes says it above
  return h('div', { className: 'og-view @container mx-auto w-full max-w-3xl space-y-6 p-4' },
    h(NetworkPreviews, { picture }),
    h('section', { className: 'space-y-4', 'aria-label': 'The generated card' },
      h('h3', { className: 'text-sm font-medium' }, 'The generated card'),
      !d.covered && !privateDataset ? h(Alert, null, h(icons.Info, { className: 'size-4' }), h(AlertTitle, null, 'This type has no generated share card'),
        h(AlertDescription, null, `${REASON[d.reason] ?? d.reason}. `, can('admin') ? h(Link, { to: to('plugins', NAME, 'share-images'), className: 'underline' }, 'Share images settings') : 'An admin can turn it on.')) : null,
      h(CardImage, { src: previewSrc({ pid, ds, id: base, ...where, bust: rev }), alt: plan.values.alt, size: plan.size }),
      h('div', { className: 'flex flex-wrap items-center gap-2 text-sm' },
        h(Badge, { variant: 'secondary' }, `${plan.template.name} template`),
        h('span', { className: 'text-muted-foreground' }, `${plan.size.width} × ${plan.size.height} ${plan.format.toUpperCase()}`),
        plan.image ? h('span', { className: 'text-muted-foreground' }, plan.image === 'document' ? '· image from this document' : '· the fallback image') : h('span', { className: 'text-muted-foreground' }, '· no image'),
        h('span', { className: 'flex-1' }),
        d.covered && d.url ? h(CopyButton, { text: d.url, label: 'Copy card URL' }) : null,
        d.covered && can('content:publish') ? h(Button, { size: 'sm', variant: 'outline', onClick: regenerate, disabled: busy }, h(icons.RefreshCw, { className: cn('size-4', busy && 'animate-spin') }), 'Render again') : null),
      h(CardNotes, { notes: d.notes ?? [] }),
      h(CardValues, { plan })))
}

/** What the card leaves out or puts in place of something: emoji, letters its fonts lack, a missing title. */
function CardNotes({ notes }) {
  if (!notes.length) return null
  return h(Alert, { 'data-testid': 'og-notes' }, h(icons.Info, { className: 'size-4' }), h(AlertTitle, null, 'The card differs from the text of the document'),
    h(AlertDescription, { className: 'space-y-2' }, ...notes.map((n) => h('p', { key: `${n.path}-${n.code}` }, n.message, n.hint ? ` ${n.hint}.` : ''))))
}

// ------------------------------------------------------------------ the tool page: building blocks

/** Where a card value comes from, in words: "coalesce(seo.metaDescription, excerpt)" reads "Seo › Meta description, or Excerpt". */
const wordsOf = (name) => { const s = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1) }
const fromInWords = (expr) => {
  const list = (/^coalesce\((.*)\)$/.exec(expr)?.[1] ?? expr).split(',').map((x) => x.trim())
  return list.every((x) => /^\w+(\[\d*\])?((\.|->)\w+(\[\d*\])?)*$/.test(x)) ? list.map((x) => x.replace(/\[\d*\]/g, '').split(/\.|->/).map(wordsOf).join(' › ')).join(', or ') : 'An expression in the schema'
}

/**
 * Save the tool's options through the plugin's settings pages, the one write path for plugin options: each page gets
 * its keys (an empty value is null: the default again) and the brand page the per-site entries.
 */
const PAGE_KEYS = {
  templates: ['cardTypes', 'template', 'typeTemplates'],
  brand: ['cardSiteName', 'logo', 'background', 'text', 'muted', 'accent', 'fallbackBackground', 'headingFont', 'bodyFont', 'fallbackImage'],
}
async function saveOptions(pid, options) {
  for (const [page, keys] of Object.entries(PAGE_KEYS)) {
    const values = Object.fromEntries(keys.map((k) => [k, options[k] === undefined ? null : options[k]]))
    if (page === 'brand') values.sites = Array.isArray(options.sites) ? options.sites : []
    await api(`/v1/projects/${pid}/plugins/${NAME}/settings/${page}`, { method: 'PUT', body: { values } })
  }
}

function useAssets(kind) {
  const { pid, ds } = useProject()
  const q = kind === 'font'
    ? '*[_type == "separe.fileAsset" && mimeType in ["font/ttf", "font/otf", "font/woff"]] | order(_createdAt desc)[0...40]{_id, title, originalFilename}'
    : '*[_type == "separe.imageAsset"] | order(_createdAt desc)[0...60]{_id, url, title, originalFilename}'
  // A readable name: the title, else the file name, else the id's hash (titles can be empty strings).
  const label = (a) => (typeof a.title === 'string' && a.title.trim()) || (typeof a.originalFilename === 'string' && a.originalFilename) || a._id.replace(/^(image|file)-([0-9a-f]{8})[0-9a-f]*-?/, '$2…')
  return useQuery({ queryKey: ['plugin', NAME, pid, ds, 'assets', kind], queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: q } }).then((r) => (r.result ?? []).map((a) => ({ ...a, title: label(a) }))) })
}

/** A titled group of settings. */
function Section({ id, icon, title, description, children, testid }) {
  return h(Card, { 'aria-labelledby': `${id}-title`, role: 'region', 'data-testid': testid },
    h(CardHeader, null,
      h(CardTitle, { id: `${id}-title`, className: 'flex items-center gap-2 text-base' }, icon ? h(icon, { className: 'size-4 text-muted-foreground', 'aria-hidden': true }) : null, title),
      description ? h(CardDescription, null, description) : null),
    h(CardContent, { className: 'divide-y' }, children))
}

/**
 * One setting: its label, what it changes on the card, the lock when the code owns it, the control, and a reset to the
 * inherited value (the settings for all sites, else the default).
 */
function Row({ k, label, help, lock, lockNote, onReset, resetTitle, children }) {
  const id = `og-${k}`
  return h('div', { className: 'grid gap-2 py-4 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-6', 'data-setting': k },
    h('div', { className: 'min-w-0 space-y-1' },
      h('div', { className: 'flex flex-wrap items-center gap-2' }, h(Label, { htmlFor: id }, label), lock ? h(Locked, { by: lock }) : null),
      h('p', { id: `${id}-help`, className: 'text-xs leading-relaxed text-muted-foreground' }, help),
      lock && lockNote ? h('p', { className: 'text-xs leading-relaxed text-muted-foreground' }, lockNote) : null),
    h('div', { className: 'flex min-w-0 items-start gap-2 sm:pt-0.5' },
      h('div', { className: 'flex min-w-0 flex-1 flex-wrap items-center gap-2' }, children),
      onReset ? h(Tooltip, null,
        h(TooltipTrigger, { asChild: true }, h(Button, { type: 'button', variant: 'ghost', size: 'icon-sm', onClick: onReset, 'aria-label': `Reset ${label.toLowerCase()}` }, h(icons.RotateCcw, { className: 'size-4' }))),
        h(TooltipContent, null, resetTitle)) : h('span', { className: 'size-8 shrink-0', 'aria-hidden': true })))
}

function ColorControl({ k, label, value, placeholder, shown, disabled }) {
  const id = `og-${k}`
  return h(Fragment, null,
    h('input', { type: 'color', 'aria-label': `${label} colour`, value: hex6(shown), disabled, onChange: (e) => value.set(e.target.value), className: 'h-9 w-11 shrink-0 cursor-pointer rounded-md border bg-transparent p-1 disabled:cursor-not-allowed disabled:opacity-50' }),
    h(Input, { id, value: value.get ?? '', placeholder, disabled, spellCheck: false, autoComplete: 'off', 'aria-describedby': `${id}-help`, onChange: (e) => value.set(e.target.value), className: 'h-9 w-36 min-w-0 font-mono text-sm' }))
}

const groupLabel = (text) => h('div', { key: `label-${text}`, role: 'presentation', className: 'px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground' }, text)

function FontControl({ k, label, current, disabled, bundled, google, uploads, onChange, onGoogle, onUpload }) {
  const id = `og-${k}`
  const known = bundled.includes(current) || google.some((g) => g.family === current) || uploads.some((u) => u._id === current)
  const unknownLabel = /^file-/.test(current) ? 'An uploaded font file' : `${current} (not installed: cards use Inter)`
  return h(Fragment, null,
    h(Select, { value: current, disabled, onValueChange: onChange },
      h(SelectTrigger, { id, className: 'h-9 w-full min-w-0 sm:w-56', 'aria-describedby': `${id}-help` }, h(SelectValue, { className: 'min-w-0' })),
      h(SelectContent, { className: 'max-w-[min(24rem,calc(100vw-2rem))]' },
        groupLabel('Included with Separe'),
        bundled.map((f) => h(SelectItem, { key: f, value: f }, f)),
        google.length ? groupLabel('Google Fonts') : null,
        google.map((g) => h(SelectItem, { key: `g-${g.family}`, value: g.family, disabled: !g.inDataset }, g.inDataset ? g.family : `${g.family} (not in this dataset)`)),
        uploads.length ? groupLabel('Uploaded files') : null,
        uploads.map((f) => h(SelectItem, { key: f._id, value: f._id, title: f.title }, h('span', { className: 'block min-w-0 truncate' }, f.title))),
        known ? null : h(SelectItem, { key: 'current', value: current }, unknownLabel))),
    onGoogle ? h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: onGoogle, 'aria-label': `Add a Google font for the ${label.toLowerCase()}` }, h(icons.Plus, { className: 'size-4' }), 'Google font') : null,
    onUpload ? h(Button, { type: 'button', size: 'sm', variant: 'ghost', onClick: onUpload, 'aria-label': `Upload a font file for the ${label.toLowerCase()}` }, h(icons.Upload, { className: 'size-4' }), 'Upload') : null)
}

/** `fallback`: the image a card gets while none is chosen here (the logo of the project's Brand). */
function ImageControl({ k, current, disabled, images, fallback, onChange }) {
  const id = `og-${k}`
  const img = (images ?? []).find((a) => a._id === current)
  const missing = current && !img
  return h(Fragment, null,
    h('div', { className: 'flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted' },
      img?.url ? h('img', { src: `${img.url}?w=72&h=72&fit=crop`, alt: '', className: 'size-full object-cover' }) : !current && fallback ? h('img', { src: fallback, alt: '', className: 'size-full object-contain p-0.5' }) : h(icons.Image, { className: 'size-4 text-muted-foreground', 'aria-hidden': true })),
    h(Select, { value: current || 'none', disabled, onValueChange: (v) => onChange(v === 'none' ? null : { _type: 'image', asset: { _type: 'reference', _ref: v } }) },
      h(SelectTrigger, { id, className: 'h-9 min-w-0 flex-1 sm:max-w-64', 'aria-describedby': `${id}-help` }, h(SelectValue, { className: 'min-w-0' })),
      h(SelectContent, { className: 'max-w-[min(24rem,calc(100vw-2rem))]' },
        h(SelectItem, { value: 'none' }, fallback ? 'The project\'s Brand' : 'None'),
        missing ? h(SelectItem, { value: current }, 'The current image') : null,
        (images ?? []).map((a) => h(SelectItem, { key: a._id, value: a._id, title: a.title }, h('span', { className: 'block min-w-0 truncate' }, a.title))))))
}

/** "How share images work": what a card is, which pages get one, when websites use it and what wins. Can be hidden. */
function HowItWorks({ helpTo, onHide }) {
  const item = (icon, title, text) => h('div', { className: 'flex min-w-0 gap-3' },
    h('div', { className: 'flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground' }, h(icon, { className: 'size-4', 'aria-hidden': true })),
    h('div', { className: 'min-w-0 space-y-1' }, h('p', { className: 'text-sm font-medium' }, title), h('p', { className: 'text-xs leading-relaxed text-muted-foreground' }, text)))
  return h(Card, { role: 'region', 'aria-labelledby': 'og-how-title', 'data-testid': 'og-how' },
    h(CardHeader, { className: 'flex flex-row items-start justify-between gap-4' },
      h('div', { className: 'min-w-0 space-y-1.5' },
        h(CardTitle, { id: 'og-how-title', className: 'text-base' }, 'How share images work'),
        h(CardDescription, null, 'A share card is the picture a link shows on social networks and in chat apps: 1200 × 630 pixels with the page\'s title, its image and your brand. Separe draws it from a template, so every page gets one without design work.')),
      h(Button, { type: 'button', variant: 'ghost', size: 'sm', onClick: onHide, className: 'shrink-0' }, 'Hide')),
    h(CardContent, { className: 'space-y-4' },
      h('div', { className: 'grid gap-4 md:grid-cols-3' },
        item(icons.FileText, 'Which pages get one', 'Every public document type with a URL (Settings › Languages & URLs). Turn types on or off under Types and templates; the schema can decide with options.og. Private types never get one.'),
        item(icons.Globe, 'Where websites use it', 'The page\'s metadata has the card as og:image, but only when the page has no share image of its own.'),
        item(icons.Lock, 'What wins', 'The schema code first (options.og on a type, a template\'s own theme), then this page, then the defaults. Values the code sets are locked here.')),
      h('p', { className: 'text-xs text-muted-foreground' }, 'Change a setting and the preview follows at once; Save makes it live. ', h(Link, { to: helpTo, className: 'font-medium text-foreground underline underline-offset-2' }, 'Read the guide'))))
}

/** Pick a Google Fonts family: suggestions by category, search, or any family name; the server downloads it once. */
function GoogleFontDialog({ open, onOpenChange, target, suggested, installed, bundled, onPicked }) {
  const og = usePluginApi(NAME)
  const [query, setQuery] = useState('')
  const [cat, setCat] = useState('all')
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => { if (open) { setQuery(''); setCat('all'); setPicked(''); setError(null) } }, [open])
  const all = useMemo(() => [...bundled.map((family) => ({ family, category: BUNDLED_CATEGORY[family] ?? 'sans', bundled: true })), ...suggested.filter((f) => !bundled.includes(f.family))], [bundled, suggested])
  const typed = query.trim().replace(/\s+/g, ' ')
  // Google's family names are capitalised ("Playfair Display"); an all-lowercase entry gets capitals.
  const q = typed === typed.toLowerCase() ? typed.replace(/(^|\s)([a-z])/g, (_, s, c) => s + c.toUpperCase()) : typed
  const list = all.filter((f) => (cat === 'all' || f.category === cat) && (!q || f.family.toLowerCase().includes(q.toLowerCase())))
  const exact = all.some((f) => f.family.toLowerCase() === q.toLowerCase())
  const free = q && !exact && /^[A-Za-z0-9][A-Za-z0-9 -]{0,47}$/.test(q) ? q : ''
  const isInstalled = (f) => installed.some((x) => x.family === f && x.inDataset)
  const install = async (family) => {
    if (!family) return
    setError(null)
    if (bundled.includes(family) || isInstalled(family)) { onPicked(family, null); return }
    setBusy(true)
    try { const r = await og.post('/cards/fonts/google', { family }); onPicked(r.family ?? family, r) }
    catch (e) { setError(describeError(e)) } finally { setBusy(false) }
  }
  const option = (f) => h('button', {
    key: f.family, type: 'button', role: 'radio', 'aria-checked': picked === f.family, onClick: () => setPicked(f.family), onDoubleClick: () => install(f.family),
    className: cn('flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50', picked === f.family && 'bg-accent text-accent-foreground'),
  },
  h('span', { className: 'min-w-0 truncate' }, f.family),
  h('span', { className: 'flex shrink-0 items-center gap-2 text-xs text-muted-foreground' },
    f.bundled ? h(Badge, { variant: 'secondary' }, 'Included') : isInstalled(f.family) ? h(Badge, { variant: 'secondary' }, 'Installed') : null,
    h('span', { className: 'capitalize' }, f.category),
    picked === f.family ? h(icons.Check, { className: 'size-4 text-foreground', 'aria-hidden': true }) : null))
  return h(Dialog, { open, onOpenChange: (o) => { if (!busy) onOpenChange(o) } },
    h(DialogContent, { className: 'flex max-h-[min(40rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-lg', 'data-testid': 'og-google-fonts' },
      h(DialogHeader, null,
        h(DialogTitle, null, `Google font for the ${target === 'bodyFont' ? 'body' : 'heading'}`),
        h(DialogDescription, null, 'Pick a family or type any name from Google Fonts. The server downloads its regular and bold files once into the media library, so cards never contact Google again. Google Fonts are free to use (SIL Open Font License or Apache 2.0).')),
      h('div', { className: 'space-y-3' },
        h('div', { className: 'relative' },
          h(icons.Search, { className: 'pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground', 'aria-hidden': true }),
          h(Input, { value: query, autoFocus: true, placeholder: 'Search or type a family name', 'aria-label': 'Font family', className: 'h-9 pl-8', onChange: (e) => setQuery(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); const f = picked || free || list[0]?.family; if (f) { setPicked(f); install(f) } } } })),
        h('div', { className: 'flex flex-wrap gap-1', role: 'group', 'aria-label': 'Category' },
          CATEGORIES.map(([v, l]) => h(Button, { key: v, type: 'button', size: 'xs', variant: cat === v ? 'secondary' : 'ghost', 'aria-pressed': cat === v, onClick: () => setCat(v) }, l)))),
      h('div', { className: 'min-h-0 flex-1 overflow-y-auto rounded-lg border p-1', role: 'radiogroup', 'aria-label': 'Font families' },
        free ? h('button', {
          type: 'button', role: 'radio', 'aria-checked': picked === free, onClick: () => setPicked(free),
          className: cn('flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50', picked === free && 'bg-accent'),
        }, h('span', { className: 'min-w-0 truncate' }, `Use "${free}" from Google Fonts`), picked === free ? h(icons.Check, { className: 'size-4', 'aria-hidden': true }) : null) : null,
        list.map(option),
        !list.length && !free ? h('p', { className: 'px-3 py-6 text-center text-sm text-muted-foreground' }, 'No suggestion matches. Family names are letters, digits, spaces and hyphens.') : null),
      error ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, error.title), error.description ? h(AlertDescription, null, error.description) : null) : null,
      h(DialogFooter, { className: 'flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between' },
        h('a', { href: 'https://fonts.google.com', target: '_blank', rel: 'noopener noreferrer', className: 'inline-flex items-center gap-1 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground' }, 'Browse fonts.google.com', h(icons.ExternalLink, { className: 'size-3.5', 'aria-hidden': true })),
        h('div', { className: 'flex gap-2 sm:justify-end' },
          h(Button, { type: 'button', variant: 'ghost', disabled: busy, onClick: () => onOpenChange(false) }, 'Cancel'),
          h(Button, { type: 'button', disabled: !picked || busy, onClick: () => install(picked) }, busy ? h(icons.Loader2, { className: 'size-4 animate-spin' }) : null,
            busy ? 'Downloading…' : picked && (bundled.includes(picked) || isInstalled(picked)) ? 'Use this font' : 'Download and use')))))
}

// ------------------------------------------------------------------ the tool page

const INTRO_KEY = 'separe.og.intro.hidden'

function ShareImagesTool() {
  const { pid, ds, project, schema, can, to } = useProject()
  const admin = can('admin')
  const qc = useQueryClient()
  const ov = useOverview()
  const sites = Array.isArray(project.settings?.sites) ? project.settings.sites : []
  const [site, setSite] = useState('')
  const [introHidden, setIntroHidden] = useState(() => storage.get(INTRO_KEY) === '1')
  const hideIntro = (v) => { setIntroHidden(v); storage.set(INTRO_KEY, v ? '1' : null) }
  const opts = useQuery({ queryKey: ['plugin', NAME, pid, 'options'], queryFn: () => api(`/v1/projects/${pid}/plugins/${NAME}`).then((r) => r.plugin.options ?? {}) })
  const [draft, setDraft] = useState(null)
  const saved = opts.data ?? {}
  const cur = draft ?? saved
  const siteEntry = (o) => (Array.isArray(o.sites) ? o.sites.find((x) => x.site === site) : null) ?? {}
  /** The value this page sets at the current scope (a site, or all sites). */
  const ownValue = (k) => (site ? siteEntry(cur)[k] : cur[k])
  /** The value the card gets (a site's value, else the value for all sites). */
  const themeValue = (k) => (site ? siteEntry(cur)[k] ?? cur[k] : cur[k])
  const setTheme = (k, v) => {
    if (!site) return setDraft({ ...cur, [k]: v ?? undefined })
    const list = Array.isArray(cur.sites) ? cur.sites.filter((x) => x.site !== site) : []
    setDraft({ ...cur, sites: [...list, { ...siteEntry(cur), site, [k]: v ?? undefined }] })
  }
  const images = useAssets('image')
  const fontFiles = useAssets('font')
  const [doc, setDoc] = useState('')
  const coveredTypes = (ov.data?.types ?? []).filter((t) => t.covered).map((t) => t.type)
  const docs = useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'docs', coveredTypes.join(',')], enabled: coveredTypes.length > 0,
    queryFn: () => api(`/p/${pid}/v1/data/query/${ds}`, { body: { query: '*[_type in $types] | order(_updatedAt desc)[0...40]{_id, _type, "title": coalesce(title, name, headline, _id)}', params: { types: coveredTypes }, perspective: 'drafts' } })
      .then((r) => { const seen = new Set(); return (r.result ?? []).map((d) => ({ ...d, title: typeof d.title === 'string' ? d.title : isObj(d.title) ? String(Object.values(d.title).find((x) => typeof x === 'string' && x) ?? d._id) : String(d._id), _id: String(d._id).replace(/^drafts\./, '') })).filter((d) => !seen.has(d._id) && seen.add(d._id)) }),
  })
  useEffect(() => { if (!doc && docs.data?.length) setDoc(docs.data[0]._id) }, [docs.data, doc])
  const [tryTemplate, setTryTemplate] = useState('')
  const [fontDialog, setFontDialog] = useState(null)
  const docRow = docs.data?.find((d) => d._id === doc)
  const docType = docRow?._type
  const typeRow = (ov.data?.types ?? []).find((t) => t.type === docType)
  const lockOf = (k) => { const s = typeRow?.themeSources?.[k]; return s === 'type' || s === 'template' ? s : null }
  /** What a token is when this scope leaves it empty: the value for all sites (on a site), else the default. */
  const inheritedOf = (k) => (site && isSet(cur[k]) ? cur[k] : ov.data?.defaults?.[k] ?? '')
  const theme = useMemo(() => {
    const out = {}
    for (const k of THEME_KEYS) { const v = themeValue(k); if (typeof v === 'string' && v) out[k] = v }
    for (const k of IMAGES) { const v = refOf(themeValue(k)); if (v) out[k] = v }
    return out
  }, [cur, site]) // eslint-disable-line react-hooks/exhaustive-deps
  const debouncedTheme = useDebounced(theme, 500)
  // The preview follows every unsaved setting on this page, not only the theme: the site name and,
  // under "As configured", the default template and the template per type (unless the schema sets the type's template).
  const debouncedSiteName = useDebounced(typeof themeValue('cardSiteName') === 'string' ? themeValue('cardSiteName').trim() : '', 500)
  const configuredTemplate = (() => {
    if (!docType || typeRow?.template?.source === 'type') return ''
    const row = (Array.isArray(cur.typeTemplates) ? cur.typeTemplates : []).find((r) => r.type === docType)
    return (typeof row?.template === 'string' && row.template) || (typeof cur.template === 'string' && cur.template) || ''
  })()
  const [busy, setBusy] = useState(false)
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved)
  const save = async () => {
    setBusy(true)
    try {
      const clean = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && v !== null && v !== '' && !(k === 'cardTypes' && !v.on?.length && !v.off?.length)))
      await saveOptions(pid, { ...clean(cur), ...(Array.isArray(cur.sites) ? { sites: cur.sites.map(clean) } : {}) })
      toast.success('Share image settings saved', { description: 'Cards get the new look on their next request.' })
      setDraft(null)
      qc.invalidateQueries({ queryKey: ['plugin', NAME] }); qc.invalidateQueries({ queryKey: ['plugins'] })
    } catch (e) { const d = describeError(e); toast.error(d.title, { description: d.description }) } finally { setBusy(false) }
  }
  const upload = (k) => uploadFont({ pid, ds, qc, onUploaded: (id) => setTheme(k, id) })
  const onFontPicked = async (family, result) => {
    const k = fontDialog
    setFontDialog(null)
    if (result) await qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, 'templates'] })
    setTheme(k, family)
    if (result) toast.success(`${family} downloaded`, { description: [result.note, 'Save to use it on your cards.'].filter(Boolean).join('. ') })
  }
  /** Whether a type gets cards with the unsaved settings: the same applies-to rules the server runs (../lib/applies.js). */
  const typeDefOf = (type) => (schema?.types ?? []).find((x) => x.name === type)
  const coveredNow = (t) => (t.source === 'private' || t.source === 'code' ? t.covered : appliesTo(typeDefOf(t.type), { options: cur, settings: project.settings ?? {} }).on)
  const setTypeTemplate = (type, template) => {
    const rows = (Array.isArray(cur.typeTemplates) ? cur.typeTemplates : []).filter((r) => r.type !== type)
    setDraft({ ...cur, typeTemplates: template === 'default' ? rows : [...rows, { type, template }] })
  }
  const setCovered = (type, on, row) => {
    const next = withTypes(cur, schema?.types ?? [], { [type]: on === row.hasUrl ? null : on }, { settings: project.settings ?? {} })
    const { cardTypes: _old, ...rest } = cur
    setDraft(next.on.length || next.off.length ? { ...rest, cardTypes: next } : rest) // an empty list is no list: back to "No changes"
  }
  const regenerateAll = async () => {
    try { const r = await api(`/plugins/${NAME}/${pid}/cards/regenerate`, { method: 'POST', body: { all: true }, query: { dataset: ds } }); toast.success(`${plural(r.cleared, 'cached card')} dropped`, { description: 'They render again on their next request.' }); qc.invalidateQueries({ queryKey: ['plugin', NAME, pid] }) }
    catch (e) { const d = describeError(e); toast.error(d.title, { description: d.description }) }
  }

  const helpTo = to('help', 'guides', 'share-images')
  const siteName = sites.find((s) => s.id === site)?.name ?? site
  const header = h(PageHeader, {
    title: 'Share images', icon: icons.Image,
    description: 'The picture people see when a page is shared on social networks and in chat apps. Set the look here; every page with a URL gets its own card.',
    actions: h(Fragment, null,
      sites.length > 1 ? h(Select, { value: site || 'all', onValueChange: (v) => setSite(v === 'all' ? '' : v) },
        h(SelectTrigger, { className: 'h-8 w-44 min-w-0', 'aria-label': 'Settings for' }, h(SelectValue, { className: 'min-w-0' })),
        h(SelectContent, null, h(SelectItem, { value: 'all' }, 'All sites'), sites.map((s) => h(SelectItem, { key: s.id, value: s.id }, s.name || s.id)))) : null,
      introHidden ? h(Button, { variant: 'ghost', size: 'sm', onClick: () => hideIntro(false) }, h(icons.Info, { className: 'size-4' }), 'How it works') : null,
      h(Button, { variant: 'ghost', size: 'sm', asChild: true }, h(Link, { to: helpTo }, h(icons.BookOpen, { className: 'size-4' }), 'Guide'))),
  })
  const shell = (...children) => h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8', 'data-testid': 'og-tool' }, header, ...children)
  if (ov.isLoading || opts.isLoading) {
    return shell(h('div', { className: 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]', 'aria-busy': true },
      h('div', { className: 'space-y-6' }, h(Skeleton, { className: 'h-40 w-full' }), h(Skeleton, { className: 'h-72 w-full' })),
      h(Skeleton, { className: 'aspect-[1200/630] w-full' })))
  }
  if (ov.error || opts.error) return shell(h(ErrorState, { error: ov.error ?? opts.error, onRetry: () => { ov.refetch(); opts.refetch() } }))
  const o = ov.data
  const templates = o.templates ?? []
  const disabled = !admin
  const bundled = o.fonts ?? ['Inter']
  const google = o.googleFonts?.installed ?? []
  const googleAssets = new Set(google.flatMap((g) => g.assets ?? []))
  const uploads = (fontFiles.data ?? []).filter((f) => !googleAssets.has(f._id))
  const typeTitle = typeRow?.title ?? docType ?? ''
  const lockNote = (k) => {
    const by = lockOf(k)
    if (!by) return ''
    return by === 'template' ? `The ${typeRow?.template?.name ?? ''} template fixes it for ${typeTitle}. Change the template in code to change it.` : `${typeTitle} sets it in the schema (options.og.theme). Change it in code and deploy.`
  }
  const resetTitle = (k) => {
    const inh = inheritedOf(k)
    if (site && isSet(cur[k])) return 'Use the value for all sites'
    return IMAGES.includes(k) ? 'Remove' : inh ? `Use the default (${inh})` : 'Use the default'
  }
  /** Common props of a row: the lock, its note and the reset (shown when this scope sets a value and the code does not). */
  const rowProps = (k) => {
    const lock = lockOf(k)
    return { k, label: TOKENS[k].label, help: TOKENS[k].help, lock, lockNote: lockNote(k), resetTitle: resetTitle(k), onReset: admin && !lock && isSet(ownValue(k)) ? () => setTheme(k, undefined) : null }
  }
  const colorRow = (k) => {
    const lock = lockOf(k)
    const effective = lock ? typeRow?.theme?.[k] : null
    return h(Row, { key: k, ...rowProps(k) }, h(ColorControl, {
      k, label: TOKENS[k].label, disabled: disabled || !!lock, placeholder: lock ? '' : inheritedOf(k),
      shown: lock ? effective : ownValue(k) || inheritedOf(k), value: { get: lock ? effective : ownValue(k), set: (v) => setTheme(k, v) },
    }))
  }
  const fontRow = (k) => {
    const lock = lockOf(k)
    const current = (lock ? typeRow?.theme?.[k] : ownValue(k) || inheritedOf(k)) || 'Inter'
    return h(Row, { key: k, ...rowProps(k) }, h(FontControl, {
      k, label: TOKENS[k].label, current, disabled: disabled || !!lock, bundled, google, uploads, onChange: (v) => setTheme(k, v),
      onGoogle: admin && !lock ? () => setFontDialog(k) : null, onUpload: admin && !lock ? () => upload(k) : null,
    }))
  }
  const imageRow = (k) => {
    const lock = lockOf(k)
    return h(Row, { key: k, ...rowProps(k) }, h(ImageControl, { k, current: refOf(lock ? typeRow?.theme?.[k] : themeValue(k)), disabled: disabled || !!lock, images: images.data, fallback: k === 'logo' && !lock ? (project.brand?.logo ?? project.brand?.mark)?.url : undefined, onChange: (v) => setTheme(k, v) }))
  }

  // ---- the preview
  const previewTemplate = tryTemplate || configuredTemplate || typeRow?.template?.name || cur.template || 'standard'
  const tpl = templates.find((t) => t.name === previewTemplate)
  const size = tpl?.size ?? { width: 1200, height: 630 }
  const legend = LEGEND[previewTemplate]
  const docTitle = docRow ? `${docRow.title} (${typeTitle})` : ''
  const typeTitleOf = (type) => (o.types ?? []).find((t) => t.type === type)?.title ?? type
  const cached = o.cache?.count ?? 0
  const preview = h(Card, { id: 'og-preview', role: 'region', 'aria-labelledby': 'og-preview-title', 'data-testid': 'og-preview' },
    h(CardHeader, null,
      h(CardTitle, { id: 'og-preview-title', className: 'text-base' }, 'Preview'),
      h(CardDescription, null, 'A real document with the settings on this page, before you save them.')),
    h(CardContent, { className: 'space-y-4' },
      !coveredTypes.length ? h(EmptyState, { icon: icons.Image, title: 'No type gets cards yet', variant: 'card' }, 'Turn cards on for a type under Types and templates, or set options.og on a type in the schema.')
        : docs.isLoading ? h(Skeleton, { className: 'aspect-[1200/630] w-full' })
          : docs.error ? h(ErrorState, { error: docs.error, onRetry: () => docs.refetch() })
            : !docs.data?.length ? h(EmptyState, { icon: icons.FileText, title: 'No documents yet', variant: 'card' }, `Create a ${typeTitleOf(coveredTypes[0])} to see its card.`)
              : h(Fragment, null,
                h('div', { className: 'grid gap-3 sm:grid-cols-2' },
                  h('div', { className: 'min-w-0 space-y-1.5' }, h(Label, { htmlFor: 'og-preview-doc', className: 'text-xs text-muted-foreground' }, 'Document'),
                    h(Select, { value: doc, onValueChange: setDoc },
                      h(SelectTrigger, { id: 'og-preview-doc', className: 'h-9 w-full min-w-0', title: docTitle, 'data-testid': 'og-preview-doc' }, h(SelectValue, { className: 'min-w-0' })),
                      h(SelectContent, { className: 'max-w-[min(28rem,calc(100vw-2rem))]' }, docs.data.map((d) => h(SelectItem, { key: d._id, value: d._id, title: `${d.title} (${typeTitleOf(d._type)})`, className: '[&>span:last-child]:min-w-0' },
                        h('span', { className: 'block min-w-0 truncate' }, d.title, h('span', { className: 'text-muted-foreground' }, ` ${typeTitleOf(d._type)}`))))))),
                  h('div', { className: 'min-w-0 space-y-1.5' }, h(Label, { htmlFor: 'og-preview-template', className: 'text-xs text-muted-foreground' }, 'Template'),
                    h(Select, { value: tryTemplate || 'configured', onValueChange: (v) => setTryTemplate(v === 'configured' ? '' : v) },
                      h(SelectTrigger, { id: 'og-preview-template', className: 'h-9 w-full min-w-0', 'data-testid': 'og-preview-template' }, h(SelectValue, { className: 'min-w-0' })),
                      h(SelectContent, { className: 'max-w-[min(28rem,calc(100vw-2rem))]' },
                        h(SelectItem, { value: 'configured' }, h('span', { className: 'block min-w-0 truncate' }, `As configured (${templates.find((t) => t.name === (configuredTemplate || typeRow?.template?.name))?.title || configuredTemplate || typeRow?.template?.name || 'Standard'})`)),
                        templates.map((t) => h(SelectItem, { key: t.name, value: t.name }, t.title)))))),
                doc ? h(CardImage, { src: previewSrc({ pid, ds, id: doc, template: tryTemplate || configuredTemplate, theme: debouncedTheme, site, siteName: debouncedSiteName }), alt: `Share card preview of ${docTitle}`, size }) : null,
                h('div', { className: 'flex flex-wrap items-center gap-2 text-xs text-muted-foreground', 'data-testid': 'og-preview-meta' },
                  h(Badge, { variant: 'secondary' }, `${tpl?.title ?? previewTemplate} template`),
                  h('span', null, `${size.width} × ${size.height} ${(tpl?.format ?? 'jpeg') === 'png' ? 'PNG' : 'JPEG'}`),
                  tryTemplate ? h(Badge, { variant: 'outline' }, 'Trying a template, not saved') : null,
                  dirty ? h(Badge, { variant: 'outline', className: 'border-amber-500/40 text-amber-700 dark:text-amber-400' }, 'Unsaved changes shown') : null),
                typeRow?.locked?.length ? h('p', { className: 'text-xs text-muted-foreground' }, `For ${typeTitle}, the code sets ${typeRow.locked.map((k) => TOKENS[k]?.label.toLowerCase() ?? k).join(', ')}.`) : null,
                h('div', { className: 'rounded-lg border bg-muted/30 p-3' },
                  h('p', { className: 'mb-2 text-xs font-medium' }, 'Where the settings show'),
                  legend ? h('dl', { className: 'grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)]' },
                    legend.map(([part, what]) => h(Fragment, { key: part }, h('dt', { className: 'font-medium text-foreground' }, part), h('dd', { className: 'mb-1 text-muted-foreground sm:mb-0' }, what))))
                    : h('p', { className: 'text-xs text-muted-foreground' }, 'This template comes from your schema. It decides where each colour, font and image shows.'))),
      h('div', { className: 'flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground' },
        h('span', null, `${plural(cached, 'card')} cached on the server`),
        can('content:publish') ? h(Button, { variant: 'ghost', size: 'sm', onClick: regenerateAll, title: 'Drop the cached cards; they render again on their next request' }, h(icons.RefreshCw, { className: 'size-4' }), 'Render all again') : null)))

  // ---- the settings
  const scopeNote = site ? h(Alert, null, h(icons.Globe, { className: 'size-4' }), h(AlertTitle, null, `Settings for ${siteName}`), h(AlertDescription, null, 'Empty values use the settings for all sites. Templates and types are the same for every site.')) : null
  const brand = h(Section, { id: 'og-brand', icon: icons.Sparkles, title: 'Brand', description: 'Who the card is from.', testid: 'og-section-brand' },
    h(Row, { key: 'cardSiteName', ...rowProps('cardSiteName') },
      h(Input, { id: 'og-siteName', value: ownValue('cardSiteName') ?? '', placeholder: (site ? cur.cardSiteName : '') || sites.find((s) => s.id === site)?.name || sites[0]?.name || project.brand?.name || project.name || 'The website\'s name', disabled, 'aria-describedby': 'og-siteName-help', onChange: (e) => setTheme('cardSiteName', e.target.value), className: 'h-9 min-w-0 flex-1 sm:max-w-72' })),
    imageRow('logo'))
  const colours = h(Section, { id: 'og-colours', icon: icons.Palette, title: 'Colours', description: 'Any CSS colour: #2b3fd8, rgb(…), or a name. Empty uses the default shown in grey.', testid: 'og-section-colours' }, COLORS.map(colorRow))
  const typography = h(Section, { id: 'og-fonts', icon: icons.Type, title: 'Fonts', description: 'Inter, Funnel Display and Source Serif 4 are included. Add any Google font (downloaded once to the media library), or upload a TTF, OTF or WOFF file.', testid: 'og-section-fonts' }, FONTS.map(fontRow))
  const fallbacks = h(Section, { id: 'og-fallbacks', icon: icons.Image, title: 'When a document has no image', description: 'Most templates leave room for the document\'s featured image. These fill it when there is none.', testid: 'og-section-fallbacks' },
    imageRow('fallbackImage'), colorRow('fallbackBackground'))
  const defaultTpl = templates.find((t) => t.name === (cur.template || 'standard'))
  const typesSection = h(Section, { id: 'og-types', icon: icons.FileText, title: 'Types and templates', description: 'Which document types get a card and which layout each one uses. The schema wins where it sets options.og; private types never get one.', testid: 'og-section-types' },
    h('div', { className: 'grid gap-2 py-4 first:pt-0 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-6' },
      h('div', { className: 'space-y-1' }, h(Label, { htmlFor: 'og-template' }, 'Default template'), h('p', { id: 'og-template-help', className: 'text-xs leading-relaxed text-muted-foreground' }, 'For every type without its own template below or in the schema.')),
      h('div', { className: 'min-w-0 space-y-1.5' },
        h(Select, { value: cur.template || 'standard', disabled, onValueChange: (v) => setDraft({ ...cur, template: v }) },
          h(SelectTrigger, { id: 'og-template', className: 'h-9 w-full min-w-0 sm:w-56', 'aria-describedby': 'og-template-help' }, h(SelectValue, { className: 'min-w-0' })),
          h(SelectContent, null, templates.map((t) => h(SelectItem, { key: t.name, value: t.name }, t.title)))),
        defaultTpl?.description ? h('p', { className: 'text-xs text-muted-foreground' }, defaultTpl.description) : null)),
    h('div', { className: 'space-y-2 py-4 last:pb-0' },
      !o.types.length ? h(EmptyState, { icon: icons.FileText, title: 'No document types', variant: 'card' }, 'Add a document type to the schema first.')
        // Grouped like Content (TypeTreeList): each row's switch and template.
        : h(TypeTreeList, {
          rows: o.types, label: 'Document types', storageKey: 'og-types', testId: 'og-types',
          isOn: (t) => coveredNow(t), summary: (n, total) => `${n} of ${total} get cards`,
          rowProps: (t) => ({ 'data-testid': `og-type-${t.type}`, 'data-on': coveredNow(t) ? 'true' : 'false' }),
          renderDetail: (t) => { const on = coveredNow(t); return on !== t.covered ? (on ? 'Turned on here (not saved yet)' : 'Turned off here (not saved yet)') : REASON[t.reason] ?? t.reason },
          renderControl: (t) => {
            const code = t.source === 'code'
            const on = coveredNow(t)
            const row = (Array.isArray(cur.typeTemplates) ? cur.typeTemplates : []).find((r) => r.type === t.type)
            const priv = t.source === 'private'
            return h(Fragment, null,
              code ? h(Locked, { by: 'type' }) : h(Switch, { checked: on, disabled: disabled || priv, 'aria-label': `Cards for ${t.title}`, onCheckedChange: (v) => setCovered(t.type, v, t) }),
              code && t.template?.source === 'type'
                ? h('span', { className: 'inline-flex h-8 w-44 items-center truncate rounded-md border bg-muted/40 px-2.5 text-sm text-muted-foreground', title: 'Set in the schema (options.og.template)' }, templates.find((x) => x.name === t.template.name)?.title ?? t.template.name)
                : h(Select, { value: row?.template || 'default', disabled: disabled || !on, onValueChange: (v) => setTypeTemplate(t.type, v) },
                  h(SelectTrigger, { className: 'h-8 w-44 min-w-0', 'aria-label': `Template for ${t.title}` }, h(SelectValue, { className: 'min-w-0' })),
                  h(SelectContent, null, h(SelectItem, { value: 'default' }, h('span', { className: 'block min-w-0 truncate' }, `Default (${defaultTpl?.title ?? 'Standard'})`)), templates.map((x) => h(SelectItem, { key: x.name, value: x.name }, x.title)))))
          },
        })))
  const templatesSection = h(Section, { id: 'og-templates', icon: icons.Table, title: 'Templates', description: 'The built-in layouts and the ones your schema defines with defineOgTemplate() from separe/og.', testid: 'og-section-templates' },
    h('ul', { className: 'divide-y' }, templates.map((t) => h('li', { key: t.name, className: 'flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0' },
      h('div', { className: 'min-w-0 flex-1 basis-48' },
        h('p', { className: 'flex flex-wrap items-center gap-2 text-sm font-medium' }, t.title, h(Badge, { variant: t.source === 'code' ? 'default' : 'secondary' }, t.source === 'code' ? `In code (${typeTitleOf(t.type)})` : 'Built in')),
        t.description ? h('p', { className: 'mt-0.5 text-xs text-muted-foreground' }, t.description) : null),
      docs.data?.length ? h(Button, { type: 'button', variant: tryTemplate === t.name ? 'secondary' : 'outline', size: 'sm', 'aria-pressed': tryTemplate === t.name, 'aria-label': `Preview the ${t.title} template`, onClick: () => { setTryTemplate(tryTemplate === t.name ? '' : t.name); document.getElementById('og-preview')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) } }, h(icons.Eye, { className: 'size-4' }), tryTemplate === t.name ? 'Previewing' : 'Preview') : null))))

  return shell(
    h(RendererAlert, { renderer: o.renderer }),
    o.issues?.length ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, 'Problems in the settings'),
      h(AlertDescription, null, h('ul', { className: 'list-disc space-y-1 pl-4' }, o.issues.map((i, n) => h('li', { key: n }, `${i.path ? `${i.path}: ` : ''}${i.message}`, i.hint ? h('span', { className: 'block text-xs opacity-80' }, i.hint) : null))))) : null,
    !admin ? h(Alert, null, h(icons.Info, { className: 'size-4' }), h(AlertTitle, null, 'Read-only'), h(AlertDescription, null, 'Only project admins can change these settings. The preview still works.')) : null,
    introHidden ? null : h(HowItWorks, { helpTo, onHide: () => hideIntro(true) }),
    h('div', { className: 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start xl:grid-cols-[minmax(0,7fr)_minmax(0,6fr)]' },
      h('div', { className: 'order-last min-w-0 space-y-6 lg:order-first' }, scopeNote, brand, colours, typography, fallbacks, typesSection, templatesSection),
      h('div', { className: 'min-w-0 lg:sticky lg:top-4' }, preview)),
    admin ? h('div', { className: 'sticky bottom-0 z-10 -mx-4 flex items-center justify-end gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6', role: 'region', 'aria-label': 'Save changes', 'data-testid': 'og-save-bar' },
      h('span', { className: 'mr-auto min-w-0 truncate text-sm text-muted-foreground', 'aria-live': 'polite' }, dirty ? 'Unsaved changes' : 'No changes'),
      h(Button, { type: 'button', variant: 'ghost', className: 'shrink-0', disabled: !dirty || busy, onClick: () => setDraft(null) }, 'Discard'),
      h(Button, { type: 'button', className: 'shrink-0', disabled: !dirty || busy, onClick: save }, busy ? h(icons.Loader2, { className: 'size-4 animate-spin' }) : null, 'Save changes')) : null,
    admin ? h(GoogleFontDialog, { open: !!fontDialog, onOpenChange: (v) => { if (!v) setFontDialog(null) }, target: fontDialog, suggested: o.googleFonts?.suggested ?? [], installed: google, bundled, onPicked: onFontPicked }) : null)
}

/** What the part adds to the SEO plugin's Studio module (../index.js). */
export const cardsPart = {
  // A tab of the SEO page (its own sidebar entry in Insights while the search part is off). The look and the templates
  // are edited here only; the settings page Share images links back to this page.
  tools: [{ part: 'images', name: 'share-images', title: 'Share images', icon: 'Image', section: 'insights', parent: 'seo/seo', component: ShareImagesTool }],
  documentViews: [{ part: 'images', name: 'share-image', title: 'Share image', icon: 'Image', types: ogTypes, component: ShareImageView }],
  fieldComponents: { ogAppliesTo: AppliesToField, ogTemplate: TemplateField, ogTypeTemplates: TypeTemplatesField, ogFont: FontField },
}

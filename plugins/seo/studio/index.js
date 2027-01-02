// SEO Studio module: an "SEO analysis" document view (content analysis with the scores, search and social previews:
// a tab next to the form, with the SEO score as its badge), an input for the
// `seo` field that shows what each empty field inherits (TES-354), an "SEO" tool page (site audit, site defaults,
// sitemap and robots.txt as the website serves them) and the inputs of two options on the settings pages (content
// types, sitemap rules). TES-517 (C1): the tool is the first tab, "Audit", of the one SEO page; Search insights (its
// own plugin), AI visibility (./ai) and Share images (./cards) are tabs of it (`parent: 'seo/seo'`). Settings are edited in
// Settings › Modules & plugins › SEO › Configure; in a project with several sites, the Sitemap view
// also edits the sitemap settings of all sites and of each site, next to the preview. Plain browser ES module: React and the Studio API come
// from the Studio's import map, so there is no build step. The analysis and metadata code in ./lib is the same the
// server runs. All of it only on the types SEO applies to (./lib/applies.js): the view
// through `types`, the field and the tool page through the same list.
import { createElement as h, Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CodeBlock, CopyButton, EmptyState, ErrorState,
  Input, Label, Link, PageHeader, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, Switch, Table, TableBody, TableCell,
  TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger, Tooltip, TooltipContent, TooltipTrigger, PrivateBadge, TypeTreeList, api, cn, defineStudioPlugin, describeError, icons,
  toast, useDocument, usePluginApi, usePluginOptions, useProject, useQuery, useQueryClient, authorsOf, authorshipField,
} from '@separecms/studio'
import { REASONS, appliesRows, appliesTo, codeSitemap, withTypes } from './lib/applies.js'
import { analyze, authorFacts } from './lib/analyze.js'
import { keyphraseOf, seoPerLanguage } from './lib/extract.js'
import { featuredImageField, resolvePage } from './lib/meta.js'
import { CHANGEFREQ, VERIFICATION, mergeSitemap, resolveSettings, sitemapOf } from './lib/settings.js'
import { DEFAULT_TEMPLATE, EMPTY_SITE, applyTemplate, siteDefaults, sourceLabel } from './lib/site.js'
import { robotsTxt } from './lib/sitemap.js'
import { pixelWidth } from './lib/text.js'
import { SerpPreview } from './serp.js'
import { PictureNotes, SocialPreview, useNetworkPicture } from './social.js'
import { AppRoutes } from './app-routes.js'
import { LinksTab } from './links.js'
import { SeoScoreWidget } from './widget.js'
import { aiPart } from './ai/index.js'
import { cardsPart } from './cards/index.js'

const NAME = 'seo'
const TONE = { good: 'seo-dot-good', improve: 'seo-dot-improve', problem: 'seo-dot-problem' }
const RATING = { good: 'Good', ok: 'Needs work', bad: 'Poor' }

// ------------------------------------------------------------------ shared bits

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

function ScoreRing({ score, rating, label }) {
  const r = 18
  const c = 2 * Math.PI * r
  const value = score ?? 0
  return h('div', { className: 'flex items-center gap-2.5' },
    h('svg', { viewBox: '0 0 44 44', className: cn('seo-ring', `seo-ring-${rating ?? 'none'}`), role: 'img', 'aria-label': `${label}: ${score ?? 'not rated'}` },
      h('circle', { cx: 22, cy: 22, r, className: 'seo-ring-track' }),
      h('circle', { cx: 22, cy: 22, r, className: 'seo-ring-value', strokeDasharray: `${(value / 100) * c} ${c}`, transform: 'rotate(-90 22 22)' }),
      h('text', { x: 22, y: 26.5, textAnchor: 'middle', className: 'seo-ring-text' }, score ?? '–')),
    h('div', { className: 'min-w-0' },
      h('div', { className: 'text-sm font-medium leading-tight' }, label),
      h('div', { className: 'text-xs text-muted-foreground' }, rating ? RATING[rating] : 'Not rated')))
}

function Check({ c }) {
  return h('li', { className: 'flex gap-2.5 py-2' },
    h('span', { className: cn('seo-dot mt-1.5', TONE[c.status]), 'aria-label': c.status }),
    h('div', { className: 'min-w-0 space-y-0.5' },
      h('p', { className: 'text-sm leading-snug' }, c.message),
      c.fix ? h('p', { className: 'text-xs text-muted-foreground' }, c.fix, c.path ? h('code', { className: 'ml-1 font-mono text-[11px]' }, c.path) : null) : null))
}

function CheckGroup({ title, checks }) {
  const order = { problem: 0, improve: 1, good: 2 }
  const sorted = [...checks].sort((a, b) => order[a.status] - order[b.status])
  const [open, setOpen] = useState(false)
  const shown = open ? sorted : sorted.filter((c) => c.status !== 'good')
  const good = sorted.length - sorted.filter((c) => c.status !== 'good').length
  return h('section', { className: 'space-y-1' },
    h('h3', { className: 'text-xs font-semibold uppercase tracking-wide text-muted-foreground' }, title),
    shown.length ? h('ul', { className: 'divide-y' }, shown.map((c) => h(Check, { key: c.id + c.message, c }))) : h('p', { className: 'py-2 text-sm text-muted-foreground' }, 'Nothing to fix.'),
    good ? h('button', { type: 'button', className: 'seo-link text-xs', onClick: () => setOpen(!open), 'aria-expanded': open }, open ? 'Hide passed checks' : `Show ${good} passed check${good === 1 ? '' : 's'}`) : null)
}

/** Image URL for a preview: the asset URL from the server, else the image CDN path built from the asset id. */
function imageUrl(ref, assets, pid, ds, w = 600) {
  if (assets?.[ref]?.url) return assets[ref].url + (assets[ref].url.includes('?') ? '&' : '?') + `w=${w}`
  const m = /^image-([A-Za-z0-9]+)-(\d+)x(\d+)-([a-z0-9]+)$/.exec(ref ?? '')
  return m ? `/images/${pid}/${ds}/${m[1]}-${m[2]}x${m[3]}.${m[4]}?w=${w}` : null
}

// ------------------------------------------------------------------ previews

function Meter({ label, value, max, min, unit }) {
  const pct = Math.min(100, (value / (max * 1.15)) * 100)
  const status = !value ? 'problem' : value > max || (min && value < min) ? 'improve' : 'good'
  return h('div', { className: 'space-y-1' },
    h('div', { className: 'flex justify-between text-xs' }, h('span', { className: 'font-medium' }, label), h('span', { className: 'tabular-nums text-muted-foreground' }, `${value} / ${max} ${unit}`)),
    h('div', { className: 'seo-meter', role: 'meter', 'aria-label': label, 'aria-valuenow': value, 'aria-valuemin': 0, 'aria-valuemax': max },
      h('div', { className: cn('seo-meter-bar', TONE[status]), style: { width: `${pct}%` } })))
}

// ------------------------------------------------------------------ the document's analysis

/** What the server knows about a document: its route, the site defaults (raw), assets and other keyphrases. */
function useSeoContext(id, locale) {
  const { pid, ds } = useProject()
  const pluginApi = usePluginApi(NAME)
  return useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'context', id, locale],
    queryFn: () => pluginApi.get(`/context?id=${encodeURIComponent(id)}&locale=${encodeURIComponent(locale)}`, { tag: 'studio.seo.score' }), // TES-361: request tag in Analytics
    staleTime: 30_000,
  })
}

/**
 * TES-1020: the other documents with the focus keyphrase the editor shows. The context names those of the stored one; for
 * one typed since, the server is asked. undefined while it answers: the analysis leaves the check out until it knows.
 */
function useOtherKeyphrases(id, keyphrase, c, enabled) {
  const { pid, ds } = useProject()
  const pluginApi = usePluginApi(NAME)
  const stored = !keyphrase || keyphrase === c?.keyphrase
  const q = useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'keyphrase', id, keyphrase],
    queryFn: () => pluginApi.get(`/keyphrases?id=${encodeURIComponent(id)}&keyphrase=${encodeURIComponent(keyphrase)}`, { tag: 'studio.seo.score' }),
    enabled: !!c && enabled && !stored, staleTime: 30_000,
  })
  return stored ? c?.otherKeyphrases : q.data?.keyphrases
}

/**
 * The analysis and resolved meta of the document as the editor shows it (shared by the view, the badge and
 * the `seo` field). The site defaults come from the site settings document; the cascade runs here as the editor types.
 */
function useSeoAnalysis({ id, document, typeDef, locale }) {
  const options = usePluginOptions(NAME)
  const { pid, ds } = useProject()
  const ctxQ = useSeoContext(id, locale)
  const doc = useDebounced(document, 250)
  const c = ctxQ.data
  const settings = useMemo(() => resolveSettings(options, c?.route?.site ?? undefined), [options, c])
  const site = useMemo(() => (c?.siteSettings?.value ? siteDefaults(c.siteSettings.value, { field: c.siteSettings.field ?? 'seo', langs: [locale, ...(c.siteSettings.langs ?? [])] }) : EMPTY_SITE), [c, locale])
  const isHome = !!c?.route?.isHome
  const assetAlts = useMemo(() => Object.fromEntries(Object.entries(c?.assets ?? {}).map(([k, a]) => [k, a.alt])), [c])
  const featuredImage = useMemo(() => featuredImageField(typeDef), [typeDef]) // 0.43 (TES-413): the share image after seo.ogImage
  // 0.44 (TES-421): the SEO texts of the editing language, read like the website reads them.
  const i18n = useMemo(() => ({ defaultLocale: c?.i18n?.defaultLocale ?? undefined, fallbacks: c?.i18n?.fallbacks, perLanguage: seoPerLanguage(typeDef, settings.seoField), titleField: c?.i18n?.titleField ?? undefined }), [c, typeDef, settings])
  // TES-688: who wrote the page, read from the live document like the server reads it (the core's authorsOf).
  const authorship = useMemo(() => {
    const at = authorshipField?.(typeDef)
    return at && authorsOf ? authorFacts({ field: at.field.name, title: at.field.title }, authorsOf(doc, typeDef)) : null
  }, [doc, typeDef])
  const keyphrase = useMemo(() => keyphraseOf(doc, { seoField: settings.seoField, locale, ...i18n }), [doc, settings, locale, i18n])
  const otherKeyphrases = useOtherKeyphrases(id, keyphrase, c, settings.keyphrase)
  const a = useMemo(() => analyze(doc, { settings, locale, ...i18n, url: c?.url ?? undefined, otherKeyphrases, linkIssues: c?.linkIssues, siteHosts: c?.siteHosts, assetAlts, site, isHome, featuredImage, card: c?.card ?? null, noPicture: !!c?.noPicture, authorship }), [doc, settings, locale, i18n, c, otherKeyphrases, assetAlts, site, isHome, featuredImage, authorship])
  const assets = useMemo(() => {
    const out = {}
    for (const [k, v] of Object.entries(c?.assets ?? {})) out[k] = v
    return new Proxy(out, { get: (t, k) => t[k] ?? (typeof k === 'string' ? { url: imageUrl(k, null, pid, ds) } : undefined) })
  }, [c, pid, ds])
  const base = useMemo(() => ({ kind: 'document', isHome, settings, site, locale, tag: c?.route?.tag, url: c?.url ?? null, canonical: c?.route?.canonical ?? c?.url ?? null, alternates: c?.alternates ?? {}, assets, typeTitle: c?.typeTitle, featuredImage, ...i18n }), [isHome, settings, site, locale, c, assets, featuredImage, i18n])
  const meta = useMemo(() => resolvePage({ ...base, doc }), [base, doc])
  const label = useCallback((src) => sourceLabel(src, { settingsTitle: c?.siteSettings?.title ?? 'Site settings', typeTitle: () => c?.typeTitle || typeDef?.title || typeDef?.name }), [c, typeDef])
  return { settings, ctxQ, a, meta, site, isHome, base, doc, label, context: c }
}

// ------------------------------------------------------------------ applies to

/** `types` of the view: only the document types SEO applies to (private types never). */
const seoTypes = (typeDef, { options, project }) => !!appliesTo(typeDef, { options, settings: project?.settings ?? {} })?.on

/** The applies-to rows of the project, for `appliesTo` (the plugin option, or a draft of it). */
function useAppliesRows(appliesToValue) {
  const { project, schema } = useProject()
  const options = usePluginOptions(NAME)
  const value = appliesToValue === undefined ? options.appliesTo : appliesToValue
  return useMemo(() => appliesRows(schema?.types ?? [], { options: { appliesTo: value ?? {} }, settings: project?.settings ?? {} }), [schema, project, value])
}

function LockedInCode({ what = 'options.seo' }) {
  return h(Tooltip, null,
    h(TooltipTrigger, { asChild: true }, h('span', { tabIndex: 0, className: 'inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60', 'aria-label': `Set in code (${what})` },
      h(icons.Lock, { className: 'size-3', 'aria-hidden': true }), 'Set in code')),
    h(TooltipContent, { className: 'max-w-64' }, `The schema sets it (${what}). Change it in code and deploy the schema.`))
}

/**
 * The applies-to list: the document types grouped like Content (TypeTreeList: the structure's folders, titles and
 * icons), each with its type title and name, why it gets SEO or not, and a switch. Private types show the lock and stay
 * off (a group of private types only starts collapsed); types the schema decides show "Set in code". `value` is the
 * appliesTo option ({ on, off }); `onChange` gets the next value (only the types that differ from the default).
 * `storageKey` keeps each screen's collapsed groups apart.
 */
function AppliesToList({ value, onChange, readOnly, storageKey = 'seo-applies-to' }) {
  const { project, schema } = useProject()
  const rows = useAppliesRows(value ?? {})
  if (!rows.length) return h(EmptyState, { icon: icons.FileText, title: 'No document types yet', variant: 'card' }, 'Add a document type to the schema first.')
  const set = (type, on) => onChange(withTypes({ appliesTo: value ?? {} }, schema?.types ?? [], { [type]: on }, { settings: project?.settings ?? {} }))
  const on = rows.filter((r) => r.on).length
  return h('div', { className: 'min-w-0 space-y-2' },
    h('p', { className: 'text-xs text-muted-foreground', 'aria-live': 'polite' }, `${on} of ${rows.length} document type${rows.length === 1 ? '' : 's'} get SEO.`),
    h(TypeTreeList, {
      rows, label: 'Document types', storageKey, testId: 'seo-applies-to',
      isOn: (r) => r.on, summary: (n, total) => `${n} of ${total} get SEO`,
      rowProps: (r) => ({ 'data-testid': `seo-applies-${r.type}`, 'data-on': r.on ? 'true' : 'false' }),
      renderBadges: (r) => (r.source === 'code' ? h(LockedInCode) : null),
      renderDetail: (r) => REASONS[r.reason] ?? r.reason,
      renderControl: (r) => h(Switch, { checked: r.on, disabled: readOnly || r.locked, 'aria-label': `SEO for ${r.title}`, onCheckedChange: (v) => set(r.type, v === r.hasUrl ? null : v) }),
    }))
}

/** The appliesTo option in Settings › Modules & plugins › SEO › Configure › Content types (the settings form renders it through options.component). */
function AppliesToField({ value, onChange, readOnly }) {
  return h(AppliesToList, { value: value ?? {}, readOnly, storageKey: 'seo-settings-applies-to', onChange: (v) => onChange(v.on.length || v.off.length ? v : undefined) })
}

/** The seo field on a type SEO does not apply to: what happens instead of the inputs. */
function NotApplicable({ row }) {
  const { can, to } = useProject()
  if (row?.reason === 'private_type') {
    return h('div', { className: 'flex items-start gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground', 'data-testid': 'seo-not-applicable' },
      h(PrivateBadge, { kind: 'type' }), h('p', null, 'Private types never get SEO: websites and search engines never see this document, so these fields are not used.'))
  }
  return h('div', { className: 'space-y-1 rounded-lg border border-dashed p-3 text-sm text-muted-foreground', 'data-testid': 'seo-not-applicable' },
    h('p', null, `SEO is off for ${row?.title ?? 'this type'}: ${(REASONS[row?.reason] ?? 'it is not in the list').replace(/^./, (c) => c.toLowerCase())}. Its pages are not in the sitemap or the audit, and these fields are not used.`),
    can('admin') && row && !row.locked ? h(Link, { to: `${to('plugins', NAME, NAME)}#content-types`, className: 'text-xs underline underline-offset-2' }, 'Turn it on in SEO › Content types') : null)
}

function Scores({ s, typeDef }) {
  const { a, settings, ctxQ } = s
  const hasField = (typeDef.fields ?? []).some((f) => f.type === 'seo' || f.name === settings.seoField)
  const siteName = s.context?.sites?.find((x) => x.id === s.context?.route?.site)?.name
  return h(Fragment, null,
    h('div', { className: 'grid grid-cols-2 gap-3' },
      h(ScoreRing, { score: a.score, rating: a.rating, label: 'SEO' }),
      h(ScoreRing, { score: a.readabilityScore, rating: a.readabilityRating, label: 'Readability' })),
    // TES-354: the front page is edited like any page, but its title and markup follow the homepage rules.
    s.isHome ? h('div', { className: 'space-y-1 rounded-lg border bg-muted/30 p-3', 'data-testid': 'seo-homepage' },
      h(Badge, { variant: 'secondary', className: 'font-normal' }, siteName ? `Homepage of ${siteName}` : 'Homepage'),
      h('p', { className: 'text-xs text-muted-foreground' }, 'Without a meta title, the homepage title is the site name and tagline from the site settings (no title template). The homepage also gets the WebSite and Organization markup.')) : null,
    !hasField ? h(Alert, null, h(icons.Info, null), h(AlertTitle, null, 'No SEO field on this type'),
      h(AlertDescription, null, 'Add ', h('code', { className: 'font-mono text-xs' }, `{ name: '${settings.seoField}', type: 'seo' }`), ' to the type to edit the meta title, keyphrase, robots and share image. The analysis below uses the fallbacks.')) : null,
    ctxQ.error ? h('p', { className: 'text-xs text-destructive' }, describeError(ctxQ.error).title) : null)
}

function Analysis({ s, locale }) {
  const { a } = s
  const seoChecks = a.checks.filter((x) => x.group === 'seo')
  const readChecks = a.checks.filter((x) => x.group === 'readability')
  return h(Fragment, null,
    h('div', { className: 'text-xs text-muted-foreground' },
      a.keyphrase ? h(Fragment, null, 'Focus keyphrase: ', h(Badge, { variant: 'secondary', className: 'font-normal' }, a.keyphrase)) : 'No focus keyphrase set.',
      !a.languageChecks && readChecks.length ? h('span', { className: 'ml-1' }, `· Language-neutral readability checks for ${String(locale).toUpperCase()}.`) : null),
    h(CheckGroup, { title: 'SEO', checks: seoChecks }),
    readChecks.length ? h(CheckGroup, { title: 'Readability', checks: readChecks }) : null)
}

const subhead = (text) => h('h3', { className: 'pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground' }, text)

/** Search and social previews; `both` shows desktop and mobile results together (the wide view). */
function Previews({ s, both, picture }) {
  const { meta, settings } = s
  const [device, setDevice] = useState('desktop')
  return h(Fragment, null,
    both ? null : h('div', { className: 'flex gap-1', role: 'group', 'aria-label': 'Device' },
      ['desktop', 'mobile'].map((d) => h(Button, { key: d, size: 'sm', variant: device === d ? 'secondary' : 'ghost', onClick: () => setDevice(d), 'aria-pressed': device === d }, d === 'desktop' ? 'Desktop' : 'Mobile'))),
    both ? subhead('Google, desktop') : null,
    h(SerpPreview, { meta, url: meta.canonical, siteName: s.site.siteName, mobile: !both && device === 'mobile' }),
    both ? subhead('Google, mobile') : null,
    both ? h(SerpPreview, { meta, url: meta.canonical, siteName: s.site.siteName, mobile: true }) : null,
    h(Meter, { label: 'Title width', value: pixelWidth(meta.title, 20), max: settings.titleWidthPx, unit: 'px' }),
    h(Meter, { label: 'Description', value: [...(meta.description ?? '')].length, min: settings.descriptionMin, max: settings.descriptionMax, unit: 'chars' }),
    h(PictureNotes, { picture }),
    h('div', { className: both ? 'grid gap-4 @lg:grid-cols-2' : 'space-y-4' },
      h('div', { className: 'space-y-4' }, subhead('Facebook and LinkedIn'), h(SocialPreview, { meta, url: meta.canonical, kind: 'og', picture })),
      h('div', { className: 'space-y-4' }, subhead('X'), h(SocialPreview, { meta, url: meta.canonical, kind: 'x', picture }))),
    meta.robots.index ? null : h(Badge, { variant: 'outline', className: 'border-amber-500/50 text-amber-700 dark:text-amber-400' }, 'noindex: hidden from search engines'))
}

// ------------------------------------------------------------------ document view and badge (0.30)

/** The "SEO" view: the analysis and every preview side by side, with room for them (Sanity's S.view.component). */
function SeoView(props) {
  const s = useSeoAnalysis(props)
  const picture = useNetworkPicture(props)
  return h('div', { className: '@container', 'data-testid': 'seo-view' }, h('div', { className: 'seo-panel grid gap-8 @4xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' },
    h('section', { className: 'min-w-0 space-y-4', 'aria-label': 'Analysis' }, h(Scores, { s, typeDef: props.typeDef }), h(Analysis, { s, locale: props.locale })),
    h('section', { className: '@container min-w-0 space-y-4', 'aria-label': 'Previews' }, h(Previews, { s, both: true, picture }))))
}

const BADGE_TONE = { good: 'success', ok: 'warning', bad: 'danger' }

/** 0.43: the SEO score in the SEO analysis tab (it used to crowd the editor header). The same analysis as the view; agents get it from the seo_audit tool. */
function useSeoBadge(props) {
  const s = useSeoAnalysis(props)
  const { a } = s
  if (a.score === null || a.score === undefined) return { label: '–', title: 'Not rated yet: open the SEO analysis for what is missing.' }
  return {
    label: String(a.score), tone: BADGE_TONE[a.rating] ?? 'default',
    title: `SEO: ${RATING[a.rating] ?? 'not rated'}${a.readabilityScore !== null && a.readabilityScore !== undefined ? ` · Readability ${a.readabilityScore}` : ''}${a.keyphrase ? ` · Keyphrase “${a.keyphrase}”` : ''}`,
  }
}

// ------------------------------------------------------------------ the seo field: inherited values (TES-354)

/**
 * The `seo` field with what each empty child inherits as its placeholder ("Inherited from Site settings › SEO ›
 * Title template"): the built-in object input, given `_inheritedFields` (the Studio's generalized inherited display).
 */
function SeoField(props) {
  const d = useDocument()
  // Only for the top-level seo field of a document (the one the cascade reads).
  if (!d?.document?._id || !props.field?.name || props.path !== props.field.name) return props.renderDefault()
  return h(SeoFieldGate, { ...props, d })
}

/** The seo field of a type SEO does not apply to shows why instead of its inputs. */
function SeoFieldGate(props) {
  const { project } = useProject()
  const options = usePluginOptions(NAME)
  const typeDef = props.d.typeDef ?? { name: props.d.document._type, type: 'document' }
  const row = useMemo(() => appliesTo(typeDef, { options, settings: project?.settings ?? {} }), [typeDef, options, project])
  if (row && !row.on) return h(NotApplicable, { row })
  return h(SeoFieldWithDefaults, props)
}

function SeoFieldWithDefaults({ field, renderDefault, d }) {
  const s = useSeoAnalysis({ id: String(d.document._id).replace(/^drafts\./, ''), document: d.document, typeDef: d.typeDef ?? { name: d.document._type }, locale: d.locale })
  const picture = useNetworkPicture({ id: d.document._id, document: d.document, locale: d.locale }).data
  const inherited = useMemo(() => {
    const own = s.doc?.[field.name] && typeof s.doc[field.name] === 'object' ? s.doc[field.name] : {}
    const without = (keys) => ({ ...s.doc, [field.name]: Object.fromEntries(Object.entries(own).filter(([k]) => !keys.includes(k))) })
    const A = resolvePage({ ...s.base, doc: without(['metaTitle', 'metaDescription', 'ogImage']) })
    const B = resolvePage({ ...s.base, doc: without(['ogTitle', 'ogDescription', 'twitterImage']) })
    const text = (value, src) => (value ? { value, from: s.label(src) || 'the page' } : undefined)
    // What networks get while the field is empty: the generated card, an image of the document or the site's default.
    const img = (p) => (p && p.from !== 'own' ? { value: '', image: { url: p.preview, ...(p.alt ? { alt: p.alt } : {}) }, from: p.label || 'the page' } : undefined)
    const map = {
      metaTitle: text(A.title, A.sources.title), metaDescription: text(A.description, A.sources.description),
      ogTitle: text(B.openGraph.title, B.sources.ogTitle), ogDescription: text(B.openGraph.description, B.sources.ogDescription),
      ogImage: img(picture?.image), twitterImage: img(picture?.x ?? picture?.image),
      canonical: s.context?.url ? { value: s.context.url, from: 'the page URL' } : undefined,
    }
    return Object.fromEntries(Object.entries(map).filter(([, v]) => v))
  }, [s.doc, s.base, s.label, s.context, picture, field.name])
  return renderDefault({ field: { ...field, _inheritedFields: inherited } })
}

// ------------------------------------------------------------------ tool page

function useSeo(path, key, enabled = true) {
  const { pid, ds } = useProject()
  const pluginApi = usePluginApi(NAME)
  return useQuery({ queryKey: ['plugin', NAME, pid, ds, ...key], queryFn: () => pluginApi.get(path), enabled })
}

function SiteSelect({ sites, value, onChange }) {
  if (sites.length < 2) return null
  return h(Select, { value: value ?? sites[0].id, onValueChange: onChange },
    h(SelectTrigger, { className: 'w-44', 'aria-label': 'Site' }, h(SelectValue)),
    h(SelectContent, null, sites.map((s) => h(SelectItem, { key: s.id, value: s.id }, s.name ?? s.id))))
}

function Stat({ label, value, hint }) {
  return h(Card, { className: 'gap-1 py-4' }, h(CardContent, { className: 'space-y-1 px-4' },
    h('div', { className: 'text-xs text-muted-foreground' }, label),
    h('div', { className: 'text-2xl font-semibold tabular-nums' }, value ?? '–'),
    hint ? h('div', { className: 'text-xs text-muted-foreground' }, hint) : null))
}

function AuditTab({ site }) {
  const { to } = useProject()
  const q = useSeo(`/audit${site ? `?site=${encodeURIComponent(site)}` : ''}`, ['audit', site ?? ''])
  if (q.isLoading) return h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-24 rounded-xl' }), h(Skeleton, { className: 'h-64 rounded-xl' }))
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const r = q.data
  if (!r.documents) return h(EmptyState, { icon: icons.Search, title: 'No pages to audit', variant: 'card' }, 'Pages appear here once a document type has a permalink (Settings → Languages & URLs) and documents are published.')
  return h('div', { className: 'space-y-6' },
    h('div', { className: 'grid grid-cols-2 gap-3 sm:grid-cols-4' },
      h(Stat, { label: 'Average SEO score', value: r.averageScore, hint: r.rating ? RATING[r.rating] : null }),
      h(Stat, { label: 'Pages', value: r.documents, hint: r.truncated ? 'first 200 analysed' : null }),
      h(Stat, { label: 'Good', value: r.byRating.good }),
      h(Stat, { label: 'Need work', value: r.byRating.ok + r.byRating.bad })),
    r.issues.length ? h(Card, null,
      h(CardHeader, null, h(CardTitle, null, 'Issues'), h(CardDescription, null, 'Grouped across the site. Agents get the same list from the seo_audit tool (without id).')),
      h(CardContent, null, h('ul', { className: 'divide-y' }, r.issues.map((i, n) => h('li', { key: n, className: 'flex gap-2.5 py-2.5' },
        h('span', { className: cn('seo-dot mt-1.5', i.severity === 'error' ? 'seo-dot-problem' : 'seo-dot-improve') }),
        h('div', { className: 'min-w-0 space-y-0.5' },
          h('p', { className: 'text-sm' }, i.message, h(Badge, { variant: 'outline', className: 'ml-2 font-normal tabular-nums' }, i.count)),
          i.fix ? h('p', { className: 'text-xs text-muted-foreground' }, i.fix) : null)))))) : null,
    h('div', { className: 'overflow-x-auto rounded-xl border' },
      h(Table, null,
        h(TableHeader, null, h(TableRow, null, h(TableHead, null, 'Page'), h(TableHead, { className: 'w-20 text-right' }, 'SEO'), h(TableHead, { className: 'hidden w-28 text-right sm:table-cell' }, 'Readability'))),
        h(TableBody, null, r.results.map((d) => h(TableRow, { key: d.id },
          h(TableCell, { className: 'max-w-0' },
            h(Link, { to: to('content', d.type, d.id), className: 'block truncate text-sm font-medium hover:underline' }, d.title || d.id),
            h('div', { className: 'truncate text-xs text-muted-foreground' }, d.url ?? d.id)),
          h(TableCell, { className: 'text-right' }, h('span', { className: 'inline-flex items-center gap-1.5 tabular-nums' }, h('span', { className: cn('seo-dot', d.rating === 'good' ? 'seo-dot-good' : d.rating === 'ok' ? 'seo-dot-improve' : 'seo-dot-problem') }), d.score)),
          h(TableCell, { className: 'hidden text-right tabular-nums sm:table-cell' }, d.readabilityScore ?? '–')))))))
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const PAGE_SIZE = { min: 100, max: 50_000 }
const hasValue = (v) => v !== undefined && v !== null && v !== ''

/**
 * The sitemap settings (per site): the change frequency and priority of each type SEO applies to with pages, the image
 * entries and the URLs per file. TES-964: which types are listed is set in Settings › Languages & URLs; the list shows the
 * result and why a type is left out, and a stored "exclude" can be taken out here. Only one site's exception (this type is
 * not in this site's sitemap) has its switch here, because Languages & URLs has no switch per site. A type's options.seo.sitemap in the schema
 * wins and shows "Set in code". `value` is this level's raw `sitemap` value. With `inherited` (the project's raw value),
 * it edits one site: each setting shows whether the site sets it (a badge with the site's name) or uses the setting of
 * all sites, with a reset per setting; a site keeps only what differs from the project. `onChange` gets the next raw
 * value (undefined: nothing set at this level).
 */
function SitemapEditor({ value, onChange, readOnly, inherited, siteName, idPrefix = 'seo-sm' }) {
  const { schema, project, to } = useProject()
  // The types SEO applies to that have pages (a URL), by title with the name as secondary text.
  const rows = useAppliesRows().filter((r) => r.on && r.hasUrl)
  const codeOf = (t) => codeSitemap((schema?.types ?? []).find((x) => x.name === t))
  const site = inherited !== undefined
  const own = isObj(value) ? value : {}
  const ownTypes = Array.isArray(own.types) ? own.types.filter((r) => isObj(r) && r.type) : []
  const base = sitemapOf(site ? inherited : {}) // what a reset gives
  const cur = sitemapOf(site ? mergeSitemap(inherited, own) : own)
  const rule = (t) => cur.types.find((r) => r.type === t) ?? { type: t }
  const baseRule = (t) => base.types.find((r) => r.type === t) ?? { type: t }
  const ownRule = (t) => ownTypes.find((r) => r.type === t)
  const siteSets = (k) => site && hasValue(own[k])
  const siteSetsType = (t) => site && !!ownRule(t) && ['exclude', 'priority', 'changefreq'].some((k) => hasValue(ownRule(t)[k]))
  // Only what differs from the level below is stored: the defaults at the project level, the project's at a site.
  const emit = (next) => {
    const types = (next.types ?? []).map((r) => {
      const b = baseRule(r.type)
      const out = { type: r.type }
      if (hasValue(r.exclude) && !!r.exclude !== !!b.exclude) out.exclude = site ? !!r.exclude : true
      if (hasValue(r.priority) && r.priority !== b.priority) out.priority = r.priority
      if (hasValue(r.changefreq) && r.changefreq !== b.changefreq) out.changefreq = r.changefreq
      return out
    }).filter((r) => Object.keys(r).length > 1)
    const clean = {
      ...(hasValue(next.images) && next.images !== base.images ? { images: next.images } : {}),
      ...(hasValue(next.pageSize) && next.pageSize !== base.pageSize ? { pageSize: next.pageSize } : {}),
      ...(hasValue(next.servedFrom) && next.servedFrom !== base.servedFrom ? { servedFrom: next.servedFrom } : {}),
      ...(types.length ? { types } : {}),
    }
    onChange(Object.keys(clean).length ? clean : undefined)
  }
  const ownValue = () => ({ images: own.images, pageSize: own.pageSize, servedFrom: own.servedFrom, types: ownTypes })
  // A change writes this level's value: the type's rule at this level, with the patch on top (undefined: reset).
  const setRule = (t, patch) => {
    const v = ownValue()
    const now = site ? { ...(ownRule(t) ?? { type: t }) } : { ...rule(t) }
    emit({ ...v, types: [...v.types.filter((r) => r.type !== t), { ...now, ...patch, type: t }] })
  }
  const resetRule = (t) => { const v = ownValue(); emit({ ...v, types: v.types.filter((r) => r.type !== t) }) }
  const setKey = (k, val) => emit({ ...ownValue(), [k]: val })
  const excluded = (t) => rule(t).exclude === true
  const offInUrls = (t) => project?.settings?.i18n?.permalinks?.[t]?.sitemap?.include === false
  /** Why the sitemap leaves the type out, or null when it lists it. */
  const leftOut = (t) => (codeOf(t) === false ? 'Left out in the schema' : offInUrls(t) ? 'Left out in Languages & URLs' : excluded(t) ? (siteSetsType(t) && hasValue(ownRule(t).exclude) ? 'Left out of this site\'s sitemap' : 'Left out by a stored rule of the SEO settings') : null)
  const siteBadge = () => h(Badge, { variant: 'secondary', className: 'h-5 shrink-0 px-1.5 text-[11px] font-medium', 'data-testid': 'seo-sm-site-value' }, siteName ? `${siteName} only` : 'This site only')
  const reset = (label, onClick, testId) => h(Tooltip, null,
    h(TooltipTrigger, { asChild: true }, h(Button, { type: 'button', variant: 'ghost', size: 'icon', className: 'size-8 shrink-0', disabled: readOnly, 'aria-label': label, 'data-testid': testId, onClick }, h(icons.RotateCcw, { className: 'size-3.5', 'aria-hidden': true }))),
    h(TooltipContent, null, 'Use the setting of all sites'))
  const [sizeText, setSizeText] = useState(null)
  const commitSize = () => {
    if (sizeText === null) return
    const n = Number(sizeText)
    setSizeText(null)
    if (sizeText.trim() === '') return setKey('pageSize', undefined)
    if (Number.isFinite(n)) setKey('pageSize', Math.min(PAGE_SIZE.max, Math.max(PAGE_SIZE.min, Math.round(n))))
  }
  return h('div', { className: 'min-w-0 space-y-4', 'data-testid': 'seo-sitemap-field', 'data-scope': site ? 'site' : 'project' },
    h('div', { className: 'flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2' },
      h('div', { className: 'flex min-w-0 items-center gap-2' }, h(Label, { htmlFor: `${idPrefix}-images` }, 'Image entries (image sitemap)'), siteSets('images') ? siteBadge() : null),
      h('div', { className: 'flex items-center gap-1' },
        siteSets('images') ? reset('Reset image entries to the setting of all sites', () => setKey('images', undefined), 'seo-sm-reset-images') : null,
        h(Switch, { id: `${idPrefix}-images`, checked: cur.images, disabled: readOnly, 'data-testid': 'seo-sm-images', onCheckedChange: (v) => setKey('images', v) }))),
    h('div', { className: 'flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2' },
      h('div', { className: 'min-w-0 space-y-0.5' },
        h('div', { className: 'flex items-center gap-2' }, h(Label, { htmlFor: `${idPrefix}-page-size` }, 'URLs per sitemap file'), siteSets('pageSize') ? siteBadge() : null),
        h('p', { className: 'text-xs text-muted-foreground' }, 'Above this, sitemap.xml becomes an index of files. From 100 to 50,000.')),
      h('div', { className: 'flex items-center gap-1' },
        siteSets('pageSize') ? reset('Reset URLs per sitemap file to the setting of all sites', () => { setSizeText(null); setKey('pageSize', undefined) }, 'seo-sm-reset-page-size') : null,
        h(Input, { id: `${idPrefix}-page-size`, type: 'number', inputMode: 'numeric', min: PAGE_SIZE.min, max: PAGE_SIZE.max, step: 100, className: 'h-8 w-28', disabled: readOnly, 'data-testid': 'seo-sm-page-size',
          value: sizeText ?? String(cur.pageSize), onChange: (ev) => setSizeText(ev.target.value), onBlur: commitSize, onKeyDown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitSize() } } }))),
    // 0.98: who serves sitemap.xml. The website (default), or Separe (sitemaps.org cross-submit).
    h('div', { className: 'flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2' },
      h('div', { className: 'min-w-0 space-y-0.5' },
        h('div', { className: 'flex items-center gap-2' }, h(Label, { htmlFor: `${idPrefix}-served-from` }, 'Served from'), siteSets('servedFrom') ? siteBadge() : null),
        h('p', { className: 'text-xs text-muted-foreground' }, cur.servedFrom === 'separe'
          ? 'Separe serves sitemap.xml, and robots.txt points search engines there (cross-submit).'
          : 'The website serves /sitemap.xml: with the SDK helpers, or a rewrite to Separe.')),
      h('div', { className: 'flex items-center gap-1' },
        siteSets('servedFrom') ? reset('Reset Served from to the setting of all sites', () => setKey('servedFrom', undefined), 'seo-sm-reset-served-from') : null,
        h(Select, { value: cur.servedFrom, disabled: readOnly, onValueChange: (v) => setKey('servedFrom', v) },
          h(SelectTrigger, { id: `${idPrefix}-served-from`, className: 'h-8 w-48', 'data-testid': 'seo-sm-served-from', 'aria-label': 'Served from' }, h(SelectValue)),
          h(SelectContent, null, h(SelectItem, { value: 'website' }, 'The website'), h(SelectItem, { value: 'separe' }, 'Separe (cross-submit)'))))),
    h('p', { className: 'text-xs text-muted-foreground' }, 'Which types the sitemap lists is set per type in ',
      h(Link, { to: to('settings', 'languages'), className: 'font-medium text-foreground underline underline-offset-2', 'data-testid': 'seo-sm-types-link' }, 'Settings › Languages & URLs'), site ? '. A switch here leaves a type out of this website only.' : ', under Permalinks.'),
    // Grouped like Content (TypeTreeList); each row: listed or not (and why), change frequency and priority.
    rows.length ? h(TypeTreeList, {
      rows, label: 'Content types in the sitemap', storageKey: site ? 'seo-sitemap-site' : 'seo-sitemap', testId: 'seo-sitemap-types',
      isOn: (r) => !leftOut(r.type), summary: (n, total) => `${n} of ${total} listed`,
      rowProps: (r) => ({ 'data-testid': `seo-sitemap-${r.type}`, 'data-on': leftOut(r.type) ? 'false' : 'true', 'data-site-value': siteSetsType(r.type) ? 'true' : 'false' }),
      renderBadges: (r) => {
        const code = codeOf(r.type)
        return h(Fragment, null, code !== null && code !== undefined ? h(LockedInCode, { what: 'options.seo.sitemap' }) : null, siteSetsType(r.type) ? siteBadge() : null)
      },
      renderDetail: (r) => leftOut(r.type) ?? 'Listed',
      renderControl: ({ type: t, title }) => {
        const code = codeOf(t)
        const codeFreq = code && code.changefreq
        const codePriority = code && code.priority !== undefined
        return h(Fragment, null,
          site ? h(Switch, { checked: !leftOut(t), disabled: readOnly || code === false || offInUrls(t), 'aria-label': `List ${title} pages`, onCheckedChange: (v) => setRule(t, { exclude: !v }) })
            : excluded(t) && code !== false ? h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: readOnly, 'aria-label': `Remove the rule that leaves ${title} out`, 'data-testid': `seo-sm-include-${t}`, onClick: () => setRule(t, { exclude: false }) }, 'Remove the rule') : null,
          h('span', { className: 'flex items-center gap-1.5 text-xs text-muted-foreground' }, 'Changes',
            h(Select, { value: (codeFreq || rule(t).changefreq) ?? 'auto', disabled: readOnly || !!codeFreq, onValueChange: (v) => setRule(t, { changefreq: v === 'auto' ? undefined : v }) },
              h(SelectTrigger, { className: 'h-8 w-28 text-foreground', 'aria-label': `${title} change frequency` }, h(SelectValue)),
              h(SelectContent, null, h(SelectItem, { value: 'auto' }, 'Not set'), CHANGEFREQ.map((f) => h(SelectItem, { key: f, value: f }, f))))),
          h('label', { className: 'flex items-center gap-1.5 text-xs text-muted-foreground' }, 'Priority',
            h(Input, { type: 'number', min: 0, max: 1, step: 0.1, className: 'h-8 w-20', disabled: readOnly || codePriority, 'aria-label': `${title} priority`, value: codePriority ? code.priority : rule(t).priority ?? '',
              onChange: (ev) => setRule(t, { priority: ev.target.value === '' ? undefined : Math.min(1, Math.max(0, Number(ev.target.value))) }) })),
          siteSetsType(t) ? reset(`Reset ${title} to the setting of all sites`, () => resetRule(t), `seo-sm-reset-${t}`) : null)
      },
    }) : h('p', { className: 'text-sm text-muted-foreground' }, 'No content type with a URL gets SEO yet (the Content types page, Settings › Languages & URLs).'))
}

/**
 * The `sitemap` option on Settings › Modules & plugins › SEO › Configure › Sitemap and robots.txt (options.component
 * "seoSitemap"). In the "Per website" list (path sites[n].sitemap) it edits that site's values over the project's
 * saved ones.
 */
function SitemapField({ value, onChange, readOnly, path }) {
  const options = usePluginOptions(NAME)
  const perSite = /(^|\.)sites\[\d+\]\.sitemap$/.test(String(path ?? ''))
  return h(SitemapEditor, { value, onChange, readOnly, ...(perSite ? { inherited: options.sitemap ?? {}, idPrefix: `seo-sm-${String(path).replace(/\W+/g, '-')}` } : {}) })
}

// ------------------------------------------------------------------ site defaults (TES-354)

const AGENT_PROMPT = 'Set up the SEO site defaults: run seo_settings_check; if there is no site settings singleton with a seoSite field, add `defineField({ name: \'seo\', type: \'seoSite\', group: \'seo\' })` to it (or create a siteSettings singleton with singleton: "perSite"), deploy the schema, then fill the site name, tagline, description, share image and logo for each site and publish. Check the homepage with seo_meta { path: "/", explain: true }.'

/** Checklist rows: which issue codes each one covers (seo_settings_check). */
const CHECKLIST = [
  { id: 'name', label: 'Site name', codes: ['missing_site_name'], ok: (r) => r.siteDefaults?.siteName ? `“${r.siteDefaults.siteName}”${r.siteDefaults.siteNameFrom === 'settings' ? ' (from the settings document)' : ''}` : null },
  { id: 'home', label: 'Homepage title', codes: ['missing_tagline'], ok: (r) => r.homepage?.title ? `“${r.homepage.title}”` : null },
  { id: 'description', label: 'Description', codes: ['missing_description', 'description_too_long', 'description_too_short'], ok: (r) => r.siteDefaults?.description ? `${[...r.siteDefaults.description].length} characters` : null },
  { id: 'image', label: 'Share image', codes: ['missing_image', 'image_too_small'], ok: (r) => r.siteDefaults?.image ? `${r.siteDefaults.image.width ?? '?'} × ${r.siteDefaults.image.height ?? '?'} px` : null },
  { id: 'logo', label: 'Logo', codes: ['missing_logo', 'logo_too_small'], ok: (r) => r.siteDefaults?.logo ? `${r.siteDefaults.logo.width ?? '?'} × ${r.siteDefaults.logo.height ?? '?'} px` : null },
  { id: 'templates', label: 'Title templates', codes: ['template_without_title', 'unknown_template_variable'], ok: (r) => r.siteDefaults?.titleTemplate ?? DEFAULT_TEMPLATE },
  { id: 'x', label: 'X handle', codes: ['x_handle_format'], ok: (r) => r.siteDefaults?.xHandle || 'Not set (optional)' },
  { id: 'pages', label: 'App routes', codes: ['page_route_invalid', 'page_route_duplicate', 'page_route_not_app'], ok: (r) => r.pages?.length ? `${r.pages.length} with their own metadata` : 'None (optional): app routes get the route name through the title template' },
  { id: 'website', label: 'Readable by the website', codes: ['settings_type_private', 'no_settings_document', 'no_site_defaults', 'unpublished_changes'], ok: () => 'Published and public' },
]
const TONE_OF = { error: 'seo-dot-problem', warning: 'seo-dot-improve', info: 'seo-dot-improve' }

function SiteChecklist({ r, admin }) {
  const used = new Set(CHECKLIST.flatMap((c) => c.codes))
  const verification = Object.keys(r.settings?.verification ?? {})
  const rows = CHECKLIST.map((c) => {
    const issues = r.issues.filter((i) => c.codes.includes(i.code))
    const worst = issues.find((i) => i.severity === 'error') ?? issues.find((i) => i.severity === 'warning') ?? issues[0]
    return { ...c, issues, tone: worst ? TONE_OF[worst.severity] : 'seo-dot-good', detail: worst ? null : c.ok(r) }
  })
  const other = r.issues.filter((i) => !used.has(i.code))
  return h(Card, null,
    h(CardHeader, null, h(CardTitle, null, 'Checklist'), h(CardDescription, null, 'What search engines and social networks get from the site defaults. Agents get the same list from seo_settings_check.')),
    h(CardContent, null,
      h('ul', { className: 'divide-y', 'data-testid': 'site-checklist' },
        rows.map((row) => h('li', { key: row.id, className: 'flex gap-2.5 py-2.5', 'data-check': row.id, 'data-status': row.issues.length ? 'todo' : 'done' },
          h('span', { className: cn('seo-dot mt-1.5', row.tone), 'aria-hidden': true }),
          h('div', { className: 'min-w-0 flex-1 space-y-0.5' },
            h('p', { className: 'text-sm font-medium' }, row.label, row.issues.length ? null : h('span', { className: 'sr-only' }, ': done')),
            row.detail ? h('p', { className: 'break-words text-xs text-muted-foreground' }, row.detail) : null,
            row.issues.map((i, n) => h('p', { key: n, className: 'break-words text-xs text-muted-foreground' }, i.message, i.fix ? h('span', { className: 'text-foreground' }, ` ${i.fix.split('\n')[0]}`) : null))))),
        h('li', { className: 'flex gap-2.5 py-2.5', 'data-check': 'verification' },
          h('span', { className: cn('seo-dot mt-1.5', verification.length ? 'seo-dot-good' : 'seo-dot-improve'), 'aria-hidden': true }),
          h('div', { className: 'min-w-0 flex-1 space-y-0.5' },
            h('p', { className: 'text-sm font-medium' }, 'Search engine verification'),
            h('p', { className: 'text-xs text-muted-foreground' }, verification.length
              ? `Codes for ${verification.map((k) => VERIFICATION[k]).join(', ')}.`
              : admin ? 'No codes yet: add them under Settings › Modules & plugins › SEO › Site verification.' : 'Set by a project admin (Settings › Modules & plugins › SEO).')))),
      other.length ? h('div', { className: 'mt-3 space-y-2' }, other.map((i, n) => h(Alert, { key: n },
        h(i.severity === 'error' ? icons.AlertTriangle : icons.Info, null), h(AlertTitle, null, i.code.replace(/_/g, ' ')),
        h(AlertDescription, null, h('span', { className: 'break-words' }, i.message, i.fix ? ` ${i.fix.split('\n')[0]}` : ''))))) : null))
}

function SiteValue({ label, children, source }) {
  return h('div', { className: 'min-w-0 space-y-0.5 py-2' },
    h('dt', { className: 'text-xs text-muted-foreground' }, label),
    h('dd', { className: 'min-w-0 break-words text-sm' }, children),
    source ? h('dd', { className: 'text-[11px] text-muted-foreground' }, source) : null)
}

function Thumb({ image, alt }) {
  if (!image?.url) return h('span', { className: 'text-muted-foreground' }, 'Not set')
  return h('span', { className: 'flex items-center gap-2' },
    h('img', { src: image.url + (image.url.includes('?') ? '&' : '?') + 'w=160', alt: alt ?? image.alt ?? '', className: 'h-10 w-16 shrink-0 rounded border object-cover' }),
    h('span', { className: 'text-xs text-muted-foreground tabular-nums' }, image.width ? `${image.width} × ${image.height} px` : ''))
}

/** Per site and language: where the defaults live, a checklist, the homepage previews and the resolved values. */
function SiteDefaultsTab({ site }) {
  const { project, to, can } = useProject()
  const all = (project.settings?.i18n?.languages ?? []).filter((l) => l && l.enabled !== false)
  const siteDef = (project.settings?.sites ?? []).find((x) => x.id === site)
  const own = siteDef?.i18n?.languages
  const langs = own?.length ? all.filter((l) => own.includes(l.id)) : all
  const [lang, setLang] = useState(undefined)
  const q = useSeo(`/settings/check?${new URLSearchParams(Object.entries({ site, lang }).filter(([, v]) => v)).toString()}`, ['settings-check', site ?? '', lang ?? ''])
  if (q.isLoading) return h('div', { className: 'space-y-3', 'aria-busy': true }, h(Skeleton, { className: 'h-24 rounded-xl' }), h(Skeleton, { className: 'h-64 rounded-xl' }))
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const r = q.data
  const w = r.siteSettings
  const admin = can('admin')
  if (!w.type) {
    const problem = r.issues.find((i) => ['no_site_settings', 'ambiguous_site_settings', 'settings_type_not_found', 'settings_type_not_singleton', 'settings_field_not_seo_site'].includes(i.code))
    return h('div', { className: 'space-y-4', 'data-testid': 'site-defaults-empty' },
      problem && problem.code !== 'no_site_settings' ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, null), h(AlertTitle, null, 'The site defaults cannot be found'), h(AlertDescription, null, problem.message, ' ', problem.fix)) : null,
      h(EmptyState, { icon: icons.Settings, title: 'No site defaults yet', variant: 'card' },
        'The site name, title template, homepage description and share image live in a ', h('code', { className: 'font-mono text-xs' }, 'seoSite'), ' field of your site settings singleton (one per site). Add it to your schema in code, deploy, and fill it in like any document: it is translated, versioned and published with the rest of the content.'),
      h(CodeBlock, { code: r.snippet, label: 'Schema (separe.config.ts)' }),
      h(CodeBlock, { code: AGENT_PROMPT, label: 'Or ask your agent' }))
  }
  const sd = r.siteDefaults ?? {}
  const home = r.homepage
  const types = Object.entries(sd.types ?? {})
  const typeRow = (t) => (r.types ?? []).find((x) => x.type === t)
  const editTo = w.document ? to('content', w.type, w.document) : to('content', w.type)
  return h('div', { className: 'space-y-6', 'data-testid': 'site-defaults' },
    h(Card, null, h(CardContent, { className: 'flex flex-col gap-3 sm:flex-row sm:items-center' },
      h('div', { className: 'min-w-0 flex-1 space-y-1' },
        h('p', { className: 'text-sm font-medium' }, `${w.title ?? w.type} › SEO`),
        h('p', { className: 'flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground' },
          h('code', { className: 'font-mono' }, `${w.document ?? w.type}.${w.field}`),
          h(Badge, { variant: 'outline', className: 'font-normal' }, w.exists ? 'Published' : 'No document yet'),
          w.hasDraft ? h(Badge, { variant: 'outline', className: 'border-amber-500/50 font-normal text-amber-700 dark:text-amber-400' }, 'Unpublished changes') : null,
          w.private ? h(Badge, { variant: 'outline', className: 'font-normal' }, 'Private type') : null)),
      h('div', { className: 'flex shrink-0 flex-wrap gap-2' },
        langs.length > 1 ? h(Select, { value: lang ?? sd.lang ?? langs[0].id, onValueChange: setLang },
          h(SelectTrigger, { className: 'w-36', 'aria-label': 'Language' }, h(SelectValue)),
          h(SelectContent, null, langs.map((l) => h(SelectItem, { key: l.id, value: l.id }, l.title ?? l.nativeName ?? l.id)))) : null,
        h(Button, { asChild: true, size: 'sm' }, h(Link, { to: editTo, 'data-testid': 'edit-site-settings' }, h(icons.Pencil), 'Edit site settings'))))),
    h(SiteChecklist, { r, admin }),
    home ? h(Card, { 'data-testid': 'homepage-preview' },
      h(CardHeader, null, h(CardTitle, null, 'Homepage preview'), h(CardDescription, null, 'The homepage as search engines and social networks see it. Its own meta title and description, set on the front page document, win over these defaults.')),
      h(CardContent, { className: '@container space-y-4' },
        h(SerpPreview, { meta: home, url: home.canonical ?? home.url, siteName: sd.siteName }),
        h('div', { className: 'grid gap-4 @lg:grid-cols-2' },
          h('div', { className: 'space-y-2' }, subhead('Facebook and LinkedIn'), h(SocialPreview, { meta: home, url: home.canonical ?? home.url, kind: 'og' })),
          h('div', { className: 'space-y-2' }, subhead('X'), h(SocialPreview, { meta: home, url: home.canonical ?? home.url, kind: 'x' }))),
        home.sources?.title ? h('p', { className: 'text-xs text-muted-foreground' }, 'Title from ', h('span', { className: 'font-medium text-foreground' }, home.sources.title.label), '.') : null)) : null,
    h(AppRoutes, { r, lang: lang ?? sd.lang ?? langs[0]?.id, root: home?.canonical ?? home?.url ?? null, siteName: sd.siteName }),
    h(Card, null,
      h(CardHeader, null, h(CardTitle, null, 'Defaults in effect'), h(CardDescription, null, `In ${(langs.find((l) => l.id === sd.lang)?.title) ?? sd.lang ?? 'the default language'}. Empty fields use the built-in defaults.`)),
      h(CardContent, null,
        h('dl', { className: 'grid gap-x-6 divide-y sm:grid-cols-2 sm:divide-y-0' },
          h(SiteValue, { label: 'Site name', source: sd.siteNameFrom === 'settings' ? 'From the settings document’s own name field' : null }, sd.siteName || h('span', { className: 'text-muted-foreground' }, 'Not set')),
          h(SiteValue, { label: 'Tagline' }, sd.tagline || h('span', { className: 'text-muted-foreground' }, 'Not set')),
          h(SiteValue, { label: 'Title template', source: `e.g. ${applyTemplate(sd.titleTemplate, { title: 'About', siteName: sd.siteName, sep: sd.separator, tagline: sd.tagline })}` }, h('code', { className: 'font-mono text-xs' }, sd.titleTemplate ?? DEFAULT_TEMPLATE)),
          h(SiteValue, { label: 'Separator' }, h('code', { className: 'font-mono text-xs' }, sd.separator)),
          h(SiteValue, { label: 'Description', source: 'The homepage and social cards only' }, sd.description || h('span', { className: 'text-muted-foreground' }, 'Not set')),
          h(SiteValue, { label: 'X handle' }, sd.xHandle || h('span', { className: 'text-muted-foreground' }, 'Not set')),
          h(SiteValue, { label: 'Share image' }, h(Thumb, { image: sd.image })),
          h(SiteValue, { label: sd.kind === 'person' ? 'Photo (Person)' : 'Logo (Organization)' }, h(Thumb, { image: sd.logo }))),
        types.length ? h('div', { className: 'mt-4 overflow-x-auto rounded-lg border' }, h(Table, null,
          h(TableHeader, null, h(TableRow, null, h(TableHead, null, 'Content type'), h(TableHead, null, 'Title template'), h(TableHead, { className: 'hidden sm:table-cell' }, 'Archive title'), h(TableHead, null, 'Index'))),
          h(TableBody, null, types.map(([t, v]) => h(TableRow, { key: t },
            h(TableCell, { className: 'max-w-48' },
              h('div', { className: 'flex min-w-0 items-center gap-2' }, h('span', { className: 'truncate text-sm font-medium' }, typeRow(t)?.title ?? t),
                typeRow(t)?.on ? null : h(Badge, { variant: 'outline', className: 'shrink-0 font-normal', title: typeRow(t) ? REASONS[typeRow(t).reason] : 'No such document type' }, 'Not used')),
              h('div', { className: 'truncate font-mono text-xs text-muted-foreground' }, t)),
            h(TableCell, { className: 'font-mono text-xs' }, v.titleTemplate || '—'),
            h(TableCell, { className: 'hidden text-xs sm:table-cell' }, v.archiveTitle || '—'),
            h(TableCell, { className: 'text-xs' }, v.noIndex ? 'noindex' : 'yes')))))) : null)))
}

/** A pointer to the settings page that changes what a report shows (settings live only in Modules & plugins › Configure). */
function SettingsLink({ page, what }) {
  const { to, can } = useProject()
  return h('p', { className: 'flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground' }, `${what} are set in the SEO settings.`,
    can('admin') ? h(Link, { to: to('settings', 'plugin-settings', NAME, page), className: 'font-medium text-foreground underline underline-offset-2', 'data-testid': `seo-settings-${page}` }, 'Change them') : null)
}

const ALL_SITES = '__all'

/**
 * The sitemap settings of a project with several sites, next to the preview. "All sites
 * (default)" edits the project's settings; a site shows what it inherits and keeps its own values (seo_configure
 * { site, settings: { sitemap } } on the server). Admins edit; everyone else sees the values.
 */
function SitemapSettingsCard({ sites, site, onSite }) {
  const { pid, ds, can } = useProject()
  const qc = useQueryClient()
  const pluginApi = usePluginApi(NAME)
  const options = usePluginOptions(NAME)
  const [scope, setScope] = useState('site')
  const target = scope === 'all' ? null : (site ?? sites[0]?.id ?? null)
  const siteDef = sites.find((x) => x.id === target)
  const siteName = siteDef?.name ?? target
  const saved = target ? (Array.isArray(options.sites) ? options.sites : []).find((e) => e?.site === target)?.sitemap : options.sitemap
  const key = target ?? ALL_SITES
  const [draft, setDraft] = useState(null) // { key, value }: unsaved changes of one scope
  const mine = draft && draft.key === key
  const value = mine ? draft.value : saved
  const dirty = !!mine && JSON.stringify(draft.value ?? null) !== JSON.stringify(saved ?? null)
  const admin = can('admin')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      // The one write path for plugin options: the "crawling" settings page. A site entry carries every perSite key of
      // that page (sitemap and robots), so the site's robots rules travel along unchanged.
      const entry = target ? (Array.isArray(options.sites) ? options.sites : []).find((e) => e?.site === target) : null
      const values = target ? { sites: [{ site: target, sitemap: draft.value ?? null, robots: entry?.robots ?? null }] } : { sitemap: draft.value ?? null }
      await api(`/v1/projects/${pid}/plugins/${NAME}/settings/crawling`, { method: 'PUT', body: { values } })
      await Promise.all([qc.invalidateQueries({ queryKey: ['plugins', pid] }), qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, ds] }), qc.invalidateQueries({ queryKey: ['plugin-settings'] })])
      setDraft(null)
      toast.success(target ? `Sitemap settings saved for ${siteName}` : 'Sitemap settings saved for all sites')
    } catch (e) {
      const d = describeError(e)
      toast.error(`Could not save: ${d.title}`, { description: d.description })
    } finally {
      setBusy(false)
    }
  }
  const pick = (v) => { if (v === ALL_SITES) setScope('all'); else { setScope('site'); onSite(v) } }
  const ownCount = target && isObj(saved) ? Object.keys(saved).length : 0
  return h(Card, { 'data-testid': 'seo-sitemap-settings' },
    h(CardHeader, { className: 'gap-3 sm:grid-cols-[1fr_auto]' },
      h('div', { className: 'min-w-0 space-y-1.5' },
        h(CardTitle, null, 'Sitemap settings'),
        h(CardDescription, null, target
          ? `What ${siteName} changes. A setting without the "${siteName} only" badge uses the setting of all sites.`
          : 'The settings of every site. A site can change any of them for itself.')),
      h('div', { className: 'flex min-w-0 flex-col gap-1.5 sm:items-end' },
        h(Label, { htmlFor: 'seo-sm-scope', className: 'text-xs text-muted-foreground' }, 'Settings for'),
        h(Select, { value: key, onValueChange: pick },
          h(SelectTrigger, { id: 'seo-sm-scope', className: 'w-full sm:w-56', 'data-testid': 'seo-sm-scope' }, h(SelectValue)),
          h(SelectContent, null,
            h(SelectItem, { value: ALL_SITES }, 'All sites (default)'),
            sites.map((x) => h(SelectItem, { key: x.id, value: x.id }, x.name ?? x.id)))))),
    h(CardContent, { className: 'space-y-4' },
      admin ? null : h('p', { className: 'text-sm text-muted-foreground' }, 'Only admins can change them.'),
      h(SitemapEditor, { key, value, readOnly: !admin || busy, onChange: (v) => setDraft({ key, value: v }), siteName, idPrefix: `seo-sm-${key}`, ...(target ? { inherited: options.sitemap ?? {} } : {}) }),
      admin && (dirty || (target && (ownCount || mine))) ? h('div', { className: 'flex flex-wrap items-center justify-end gap-2 border-t pt-4' },
        target && isObj(value) && Object.keys(value).length ? h(Button, { type: 'button', variant: 'ghost', size: 'sm', className: 'mr-auto', disabled: busy, 'data-testid': 'seo-sm-reset-site', onClick: () => setDraft({ key, value: undefined }) },
          h(icons.RotateCcw, { 'aria-hidden': true }), 'Use all sites\' settings') : null,
        dirty ? h(Button, { type: 'button', variant: 'outline', size: 'sm', disabled: busy, onClick: () => setDraft(null) }, 'Discard') : null,
        dirty ? h(Button, { type: 'button', size: 'sm', disabled: busy, 'data-testid': 'seo-sm-save', onClick: save }, busy ? h(icons.Loader2, { className: 'animate-spin', 'aria-hidden': true }) : null, 'Save') : null) : null))
}

/** The Sitemap view: in a project with several sites, the sitemap settings per site; then the preview. */
function SitemapTab({ site, sites = [], onSite }) {
  if (sites.length < 2) return h(SitemapPreview, { site, settingsLink: true })
  return h('div', { className: 'space-y-6' }, h(SitemapSettingsCard, { sites, site, onSite }), h(SitemapPreview, { site, siteName: sites.find((x) => x.id === site)?.name }))
}

function SitemapPreview({ site, siteName, settingsLink }) {
  const q = useSeo(`/sitemap/check?limit=500${site ? `&site=${encodeURIComponent(site)}` : ''}`, ['sitemap', site ?? ''])
  if (q.isLoading) return h('div', { className: 'space-y-3' }, h(Skeleton, { className: 'h-40 rounded-xl' }), h(Skeleton, { className: 'h-64 rounded-xl' }))
  if (q.error) return h(ErrorState, { error: q.error, onRetry: () => q.refetch() })
  const r = q.data
  const reason = { seo_off: 'no SEO for the type', type_excluded: 'type left out', noindex: 'noindex', type_noindex: 'noindex for the type', excluded: 'left out', canonical_elsewhere: 'canonical elsewhere' }
  return h('section', { className: 'space-y-6', 'aria-label': siteName ? `Sitemap of ${siteName}` : 'Sitemap', 'data-testid': 'seo-sitemap-preview', 'data-site': r.site ?? '' },
    siteName ? h('h2', { className: 'text-sm font-medium text-muted-foreground' }, `Preview: ${siteName}`) : null,
    h('div', { className: 'grid grid-cols-2 gap-3 sm:grid-cols-4' },
      h(Stat, { label: 'Listed URLs', value: r.total }), h(Stat, { label: 'Left out', value: r.excluded.length }),
      h(Stat, { label: 'Files', value: r.pages, hint: r.index ? 'sitemap index' : 'one file' }), h(Stat, { label: 'Warnings', value: r.warnings.filter((w) => w.severity !== 'info').length })),
    r.warnings.length ? h('div', { className: 'space-y-2' }, r.warnings.map((w, i) => h(Alert, { key: i },
      h(w.severity === 'info' ? icons.Info : icons.AlertTriangle, null), h(AlertTitle, null, w.code.replace(/_/g, ' ')), h(AlertDescription, null, w.message, w.fix ? ` ${w.fix}` : '')))) : null,
    settingsLink ? h(SettingsLink, { page: 'crawling', what: 'Which types are listed, their change frequency and priority' }) : null,
    h(SitemapFiles, { files: r.files ?? [] }),
    h(Card, null,
      h(CardHeader, null, h(CardTitle, null, 'URLs'), h(CardDescription, null, 'What ', h('code', { className: 'font-mono text-xs' }, 'sitemap.xml'), ' lists, with hreflang alternates and images.')),
      h(CardContent, null, r.urls.length ? h('div', { className: 'overflow-x-auto rounded-lg border' }, h(Table, { className: 'table-fixed' },
        h('colgroup', null, h('col'), h('col', { className: 'hidden w-28 sm:table-column' }), h('col', { className: 'w-16' })),
        h(TableHeader, null, h(TableRow, null, h(TableHead, null, 'URL'), h(TableHead, { className: 'hidden sm:table-cell' }, 'Last modified'), h(TableHead, { className: 'text-right' }, 'Images'))),
        h(TableBody, null, r.urls.map((u) => h(TableRow, { key: u.url },
          h(TableCell, { className: 'min-w-0' },
            h('a', { href: u.url, target: '_blank', rel: 'noreferrer', title: u.url, className: 'block truncate font-mono text-xs hover:underline' }, displayUrl(u.url)),
            Object.keys(u.alternates).length ? h('div', { className: 'mt-1 flex flex-wrap gap-1' }, Object.keys(u.alternates).map((l) => h(Badge, { key: l, variant: 'outline', title: u.alternates[l], className: 'px-1.5 py-0 text-[10px] font-normal' }, l))) : null),
          h(TableCell, { className: 'hidden whitespace-nowrap text-xs text-muted-foreground sm:table-cell' }, u.lastModified ? u.lastModified.slice(0, 10) : '–'),
          h(TableCell, { className: 'text-right tabular-nums' }, u.images?.length ?? 0)))))) : h(EmptyState, { icon: icons.Globe, title: 'The sitemap is empty' }, 'Publish documents of a type with a permalink.'),
      r.excluded.length ? h('details', { className: 'mt-4' }, h('summary', { className: 'cursor-pointer text-sm font-medium' }, `Left out (${r.excluded.length})`),
        h('ul', { className: 'mt-2 space-y-1' }, r.excluded.slice(0, 200).map((x) => h('li', { key: x.url, className: 'flex min-w-0 items-center gap-2 text-xs' }, h(Badge, { variant: 'outline', className: 'shrink-0 font-normal' }, reason[x.reason] ?? x.reason), h('span', { className: 'truncate font-mono', title: x.url }, displayUrl(x.url)))))) : null)))
}

/** A URL without its scheme ("localhost:3000/blog/hello-world"): the part people read; the full URL is in the title. */
function displayUrl(u) { return String(u).replace(/^https?:\/\//, '') }

/** The sitemap file of each site: its public URL on the website, the CMS route behind it, and the pages of an index. */
function SitemapFiles({ files }) {
  if (!files.length) return null
  return h(Card, null,
    h(CardHeader, null, h(CardTitle, null, files.length > 1 ? 'Sitemaps' : 'Sitemap'),
      h(CardDescription, null, `${files.length > 1 ? 'One sitemap per site. ' : ''}Submit the URL shown to search engines: the website's /sitemap.xml, or Separe's when Separe serves it. The CMS link shows what it renders.`)),
    h(CardContent, null, h('ul', { className: 'divide-y rounded-lg border' }, files.map((f) => h('li', { key: f.site ?? 'default', className: 'flex flex-col gap-2 p-3 sm:flex-row sm:items-center' },
      h('div', { className: 'min-w-0 flex-1' },
        h('div', { className: 'flex flex-wrap items-center gap-2 text-sm font-medium' }, f.name ?? 'Default site', f.current ? h(Badge, { variant: 'outline', className: 'font-normal' }, 'shown below') : null, h(Badge, { variant: 'secondary', className: 'font-normal tabular-nums' }, `${f.urls} URL${f.urls === 1 ? '' : 's'}`),
          f.pages > 1 ? h(Badge, { variant: 'outline', className: 'font-normal' }, `index · ${f.pages} files`) : null,
          f.servedFrom === 'separe' ? h(Badge, { variant: 'outline', className: 'font-normal', 'data-testid': 'seo-sitemap-served-separe' }, 'served by Separe') : null),
        f.url ? h('a', { href: f.url, target: '_blank', rel: 'noreferrer', title: f.url, className: 'mt-0.5 block truncate font-mono text-xs text-muted-foreground hover:text-foreground hover:underline' }, displayUrl(f.url))
          : h('p', { className: 'mt-0.5 text-xs text-muted-foreground' }, 'The site has no URL yet (Settings › Websites).'),
        f.pageUrls.length ? h('div', { className: 'mt-1 flex flex-wrap gap-1' }, f.pageUrls.map((p, i) => h('a', { key: p, href: p, target: '_blank', rel: 'noreferrer', className: 'rounded border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-foreground' }, `page ${i + 1}`))) : null),
      h('div', { className: 'flex shrink-0 gap-1' },
        f.url ? h(CopyButton, { text: f.url, size: 'sm', variant: 'ghost', label: 'Copy URL' }) : null,
        h(Button, { asChild: true, size: 'sm', variant: 'outline' }, h('a', { href: f.cmsUrl, target: '_blank', rel: 'noreferrer' }, h(icons.ExternalLink), 'Open in CMS'))))))))
}

function RobotsTab({ site }) {
  const { pid, ds } = useProject()
  const pluginApi = usePluginApi(NAME)
  const q = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'robots', site ?? ''], queryFn: async () => {
    // The route includes the rules for AI crawlers while the AI visibility part is on.
    const robots = await pluginApi.get(`/robots${site ? `?site=${encodeURIComponent(site)}` : ''}`)
    const { plugins } = await api(`/v1/projects/${pid}/plugins`)
    return { text: robotsTxt(robots), ai: !!plugins.find((x) => x.name === NAME)?.parts?.some((x) => x.name === 'ai' && x.enabled) }
  } })
  return h(Card, null,
    h(CardHeader, null, h(CardTitle, null, 'robots.txt'), h(CardDescription, null, 'What the website serves at /robots.txt (Next.js: app/robots.ts with seo.robots()). Edit the rules in Settings › Modules & plugins › SEO › Configure › Sitemap and robots.txt.',
      q.data?.ai ? ' The rules for AI crawlers come from AI visibility.' : '')),
    h(CardContent, null, q.isLoading ? h(Skeleton, { className: 'h-32' }) : q.error ? h(ErrorState, { error: q.error, onRetry: () => q.refetch() }) : h(CodeBlock, { code: q.data.text, tall: true })))
}

function SeoTool() {
  const { project, to } = useProject()
  const sites = Array.isArray(project.settings?.sites) ? project.settings.sites : []
  const [site, setSite] = useState(sites[0]?.id)
  const [tab, setTab] = useState(() => (typeof location === 'undefined' ? 'audit' : location.hash === '#site-defaults' ? 'site' : location.hash === '#links' ? 'links' : location.hash === '#sitemap' ? 'sitemap' : location.hash === '#robots' ? 'robots' : 'audit'))
  return h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8' },
    h(PageHeader, {
      title: 'SEO audit', icon: icons.Search,
      description: 'How the pages score, the site defaults search engines see, and the sitemap and robots.txt your website serves. Which types get SEO, the analysis limits, the sitemap rules and verification codes are in the settings.',
      actions: h(Fragment, null, h(SiteSelect, { sites, value: site, onChange: setSite }),
        h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: to('settings', 'plugin-settings', NAME), 'data-testid': 'seo-settings' }, h(icons.Settings, { 'aria-hidden': true }), 'Settings'))),
    }),
    h(Tabs, { value: tab, onValueChange: setTab },
      h('div', { className: '-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0' }, h(TabsList, null, h(TabsTrigger, { value: 'audit' }, 'Pages'), h(TabsTrigger, { value: 'links' }, 'Links'), h(TabsTrigger, { value: 'site' }, 'Site defaults'), h(TabsTrigger, { value: 'sitemap' }, 'Sitemap'), h(TabsTrigger, { value: 'robots' }, 'Robots'))),
      h(TabsContent, { value: 'audit', className: 'pt-4' }, tab === 'audit' ? h(AuditTab, { site }) : null),
      h(TabsContent, { value: 'links', className: 'pt-4' }, tab === 'links' ? h(LinksTab, { site }) : null),
      h(TabsContent, { value: 'site', className: 'pt-4' }, tab === 'site' ? h(SiteDefaultsTab, { site }) : null),
      h(TabsContent, { value: 'sitemap', className: 'pt-4' }, tab === 'sitemap' ? h(SitemapTab, { site, sites, onSite: setSite }) : null),
      h(TabsContent, { value: 'robots', className: 'pt-4' }, tab === 'robots' ? h(RobotsTab, { site }) : null)))
}

export default defineStudioPlugin({
  name: NAME,
  stylesheets: ['./seo.css'],
  // The view only on the types SEO applies to (private types never). TES-517: the analysis shows
  // once in the editor, as this view; the header panel with the same content is gone.
  documentViews: [{ part: 'search', name: 'seo', title: 'SEO analysis', icon: 'Search', types: seoTypes, component: SeoView, useBadge: useSeoBadge }, ...cardsPart.documentViews],
  documentPanels: aiPart.documentPanels,
  fieldTypes: { seo: SeoField },
  fieldComponents: { seoAppliesTo: AppliesToField, seoSitemap: SitemapField },
  // TES-517 (C1): the one SEO entry (Insights); its own tab is "Audit", AI visibility and Share images are tabs of it.
  tools: [{ part: 'search', name: 'seo', title: 'SEO', tabTitle: 'Audit', icon: 'Search', section: 'insights', component: SeoTool }, ...aiPart.tools, ...cardsPart.tools],
  // TES-518: the SEO score on the project dashboard (the data comes from server/widgets.js).
  dashboardWidgets: [{ part: 'search', name: 'score', scope: 'project', icon: 'Search', link: { tool: 'seo', label: 'Open audit' }, component: SeoScoreWidget }, ...aiPart.dashboardWidgets],
})

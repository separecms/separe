// The Share image tab of a document, from the picture to where it goes: the whole picture with its actions, next to it what
// it is made from (the drawn card with its photo and texts, or a picture of one's own), then the shared link as each
// network shows it, and what to do when a network keeps an old picture.
import { createElement as h, Fragment, useState } from 'react'
import {
  Button, Card, CardContent, CardHeader, CardTitle, ErrorState, ImageLightbox, ImagePicker, Link, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SettingsChoices, Skeleton,
  icons, toast, useDocument, usePluginApi, usePluginOptions, useProject, useQuery,
} from '@separecms/studio'
import { cardApplies } from '../lib/applies.js'
import { PictureNotes, SocialPreview, pictureFrom, useNetworkPicture, useStoredRev } from '../social.js'
import { useRedraw } from './redraw.js'
import { CardImage, CardNotes, NAME, baseId, fromInWords, isObj, useOverview } from './shared.js'

const NETWORKS = [['og', 'Facebook and LinkedIn'], ['x', 'X'], ['chat', 'Chat apps']]
const DEBUGGERS = [['Facebook', 'Sharing Debugger', 'https://developers.facebook.com/tools/debug/?q='], ['LinkedIn', 'Post Inspector', 'https://www.linkedin.com/post-inspector/inspect/']]
const VALUES = [['title', 'Title'], ['subtitle', 'Description'], ['eyebrow', 'Small line'], ['alt', 'Text for screen readers']]
const refOf = (v) => (isObj(v) && isObj(v.asset) ? v.asset._ref ?? '' : '')

/** A photo of the media library as it was uploaded, by its id. */
function originalOf(ref, pid, ds) {
  const m = /^image-([A-Za-z0-9]+)-(\d+)x(\d+)-([a-z0-9]+)$/.exec(ref ?? '')
  return m ? { url: `/images/${pid}/${ds}/${m[1]}-${m[2]}x${m[3]}.${m[4]}`, width: m[2], height: m[3] } : null
}

/** The photo on the drawn card as it was uploaded: the card shows only a part of it. */
function Photo({ plan, onOpen }) {
  const { pid, ds } = useProject()
  const [failed, setFailed] = useState('')
  const photo = originalOf(plan.photo, pid, ds)
  if (!photo) return null
  const { url, width, height } = photo
  const from = plan.image === 'fallbackImage' ? 'The picture for pages without one' : plan.mapping?.image ? fromInWords(plan.mapping.image.expr) : 'This document'
  return h('div', { className: 'flex items-center gap-3 py-3', 'data-testid': 'og-photo' },
    h('button', { type: 'button', onClick: onOpen, tabIndex: -1, 'aria-hidden': true, className: 'og-photo cursor-zoom-in rounded-md' },
      failed === url ? h(icons.Image, { className: 'size-5 text-muted-foreground', 'aria-hidden': true }) : h('img', { src: `${url}?w=320`, alt: '', loading: 'lazy', onError: () => setFailed(url) })),
    h('div', { className: 'min-w-0 flex-1 space-y-0.5' },
      h('p', { className: 'text-sm font-medium' }, 'Original photo'),
      h('p', { className: 'text-xs text-muted-foreground', title: plan.mapping?.image?.expr }, from, h('br'), h('span', { className: 'tabular-nums' }, `${width} × ${height}`))),
    h(Button, { type: 'button', size: 'sm', variant: 'ghost', 'aria-label': 'Open the original photo', onClick: onOpen }, h(icons.Maximize2, { 'aria-hidden': true }), 'Open'))
}

/** The words on the card and the fields they come from. */
function Texts({ plan }) {
  const from = (k) => (plan.mapping?.[k] ? fromInWords(plan.mapping[k].expr) : k === 'eyebrow' ? 'The name of the type' : k === 'alt' ? 'The title and the name of the website' : 'Nothing yet')
  return h('dl', { className: 'divide-y', 'data-testid': 'og-texts' }, VALUES.map(([k, label]) => h('div', { key: k, className: 'space-y-0.5 py-2.5' },
    h('dt', { className: 'flex min-w-0 items-baseline justify-between gap-3 text-xs text-muted-foreground' }, h('span', { className: 'shrink-0' }, label), h('span', { className: 'min-w-0 truncate', title: plan.mapping?.[k]?.expr ?? from(k) }, from(k))),
    h('dd', { className: 'line-clamp-2 text-sm', title: plan.values[k] }, plan.values[k] || h('span', { className: 'text-muted-foreground' }, 'Empty')))))
}

/** The drawn card or one's own picture. An own picture stays until the person takes it out, whichever side they look at. */
function SourceCard({ document, setField: setFieldOf, isLive, picture, typeDef, typeRow, chosen, templateTitle, plan, onOriginal }) {
  const { can, to } = useProject()
  const seo = usePluginOptions(NAME).seoField || 'seo'
  const own = refOf(document?.[seo]?.ogImage)
  const [side, setSide] = useState(null)
  const shown = side ?? (own ? 'own' : 'card')
  const place = (typeDef?.fields ?? []).find((f) => f.name === seo)
  const hasPlace = !!place
  // The field can be read-only for this person (a limit on changes) or for everybody (the schema), like in the form.
  const locked = !setFieldOf || place?.readOnly === true
  const setField = locked ? undefined : setFieldOf
  const change = (id) => {
    const { ogImage: _old, ...rest } = isObj(document?.[seo]) ? document[seo] : {}
    setField(seo, { ...rest, ...(id ? { ogImage: { _type: 'image', asset: { _type: 'reference', _ref: id } } } : {}) })
  }
  const remove = () => { const before = document?.[seo]; change(null); setSide(null); toast.success('Your own picture is taken out', { description: 'The drawn card is used once you publish.', action: { label: 'Undo', onClick: () => setField(seo, before) } }) }
  const covered = !!typeRow?.covered
  const card = () => {
    if (own) return h(Fragment, null, h('p', { className: 'text-sm' }, 'Your own picture is still used. Take it out to use the drawn card.'), h(Button, { type: 'button', size: 'sm', variant: 'outline', className: 'self-start', disabled: !setField, onClick: remove }, 'Use the drawn card'))
    if (!covered) return h('p', { className: 'text-sm text-muted-foreground' }, `Pages of this type get no drawn card. Networks get ${picture?.image ? pictureFrom(picture.image) : 'no picture'}. `, can('admin') ? h(Link, { to: to('plugins', NAME, 'share-images'), className: 'text-foreground underline underline-offset-2' }, 'Turn cards on') : 'An admin can turn cards on.')
    return h(Fragment, null,
      h('div', { className: 'flex items-start justify-between gap-3' },
        h('p', { className: 'min-w-0 text-sm' }, h('span', { className: 'block font-medium' }, templateTitle), h('span', { className: 'block text-xs text-muted-foreground' }, `Template, ${typeRow.template?.source === 'type' ? 'from the schema' : chosen ? `set for ${typeRow.title}` : 'the default'}`)),
        can('admin') ? h(Button, { asChild: true, size: 'sm', variant: 'outline' }, h(Link, { to: to('plugins', NAME, 'share-images') }, h(icons.Palette, { 'aria-hidden': true }), 'Change the look')) : null),
      plan ? h('div', { className: 'divide-y border-t' }, h(Photo, { plan, onOpen: onOriginal }), h(Texts, { plan })) : null)
  }
  const mine = () => (!hasPlace ? h('p', { className: 'text-sm text-muted-foreground' }, `This type has no field for a picture of its own. A developer adds the field “${seo}” (type seo) to the schema.`)
    : h(Fragment, null,
      h(ImagePicker, { id: 'og-own-picture', label: 'share picture', publicOnly: true, value: own, disabled: !setField, empty: 'No picture chosen', onChange: (id) => (id ? change(id) : remove()) }),
      h('p', { className: 'text-xs text-muted-foreground' }, setFieldOf && locked ? `You cannot change the field “${place.title ?? seo}” of this document, and the picture is part of it.` : own ? `Networks get 1200 × 630 pixels of it, cut around the focal point.${isLive ? '' : ' Publish to use it.'}` : 'Choose or upload one. Networks get 1200 × 630 pixels of it, cut around the focal point.')))
  return h(Card, { role: 'region', 'aria-labelledby': 'og-picture-title', 'data-testid': 'og-picture' },
    h(CardHeader, null, h(CardTitle, { id: 'og-picture-title', className: 'text-sm' }, 'Made from')),
    h(CardContent, { className: 'flex flex-col gap-4' },
      h(SettingsChoices, { label: 'Picture', layout: 'segmented', choices: [{ value: 'card', title: 'Drawn card' }, { value: 'own', title: 'Own picture' }], value: shown, onChange: (v) => setSide(v ?? shown) }),
      shown === 'card' ? card() : mine()))
}

/** The picture as it is, whole, with what can be done with it. `live`: the published page's picture (null before it is published). */
function WholePicture({ picture, shown, live, state, name, onOpen }) {
  const own = shown && shown.from !== 'card' && shown.width && shown.height
  const facts = shown ? [shown.width && shown.height ? `${shown.width} × ${shown.height}` : '', String(shown.type ?? '').replace('image/', '').replace('jpeg', 'jpg').toUpperCase()].filter(Boolean).join(' ') : ''
  const copy = () => navigator.clipboard?.writeText(live.url).then(() => toast.success('Address copied'), () => toast.error('The address could not be copied'))
  return h(Card, { role: 'region', 'aria-labelledby': 'og-whole-title', 'data-testid': 'og-whole' },
    h(CardHeader, { className: 'flex flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1' },
      h(CardTitle, { id: 'og-whole-title', className: 'text-sm' }, 'Picture'),
      state ? h('p', { className: 'text-xs text-muted-foreground', 'data-testid': 'og-picture-state', role: 'status' }, state) : null),
    h(CardContent, { className: 'flex flex-col gap-4' },
      shown?.preview
        ? h('div', { className: 'cursor-zoom-in', onClick: onOpen }, h(CardImage, { src: shown.preview, alt: shown.alt ?? '', size: own ? { width: shown.width, height: shown.height } : undefined, testId: 'og-whole-image', className: 'og-whole' }))
        : h('div', { className: 'flex aspect-[1200/630] w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/40 p-6 text-center text-sm text-muted-foreground' }, h(icons.ImageOff, { className: 'size-5', 'aria-hidden': true }), picture.noPicture ? 'Networks get no picture for this page.' : 'This page has no picture yet.'),
      shown?.preview ? h('div', { className: 'flex flex-wrap items-center gap-2' },
        h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: onOpen }, h(icons.Maximize2, { 'aria-hidden': true }), 'Open full size'),
        h(Button, { asChild: true, size: 'sm', variant: 'outline' }, h('a', { href: shown.preview, download: name }, h(icons.Download, { 'aria-hidden': true }), 'Download')),
        live?.url ? h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: copy }, h(icons.Link, { 'aria-hidden': true }), 'Copy address') : null,
        facts ? h('span', { className: 'ml-auto text-xs tabular-nums text-muted-foreground', 'data-testid': 'og-picture-size' }, facts) : null) : null))
}

export function ShareImageView({ id, document, typeDef, locale, setField }) {
  const { pid, ds, project, can } = useProject()
  const cards = usePluginApi(NAME)
  const base = baseId(id)
  const all = Array.isArray(project.settings?.sites) ? project.settings.sites.filter(isObj) : []
  const sites = Array.isArray(document?._sites) && document._sites.length ? all.filter((s) => document._sites.includes(s.id)) : all
  const [site, setSite] = useState('')
  const [open, setOpen] = useState(null) // the picture in the large dialog
  const seoField = usePluginOptions(NAME).seoField || 'seo'
  const [redraw, busy] = useRedraw()
  const readOnly = useDocument()?.readOnly
  const rev = useStoredRev(document)
  const picture = useNetworkPicture({ id, document, locale, site })
  const p = picture.data
  const where = p ? { ...(p.lang ? { lang: p.lang } : {}), ...(p.site ? { site: p.site } : {}) } : {}
  const info = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'plan', base, rev, where.lang ?? '', where.site ?? ''], queryFn: () => cards.get('/cards/preview', { query: { id: base, json: 1, ...where } }), enabled: !!base && !!p })
  // What the live page has now, to say whether networks see this already.
  const live = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'share-live', base, rev, where.lang ?? '', where.site ?? ''], queryFn: () => cards.get('/share', { query: { id: base, perspective: 'published', ...where } }).catch((e) => { if (e?.status === 404) return null; throw e }), enabled: !!base && !!p })
  const ov = useOverview()
  if (!base) return null
  if (picture.isLoading) return h('div', { className: 'space-y-4', 'aria-busy': true, 'aria-label': 'Loading' }, h('div', { className: 'og-top' }, h(Skeleton, { className: 'aspect-[1200/630] w-full' }), h(Skeleton, { className: 'h-64 w-full' })), h(Skeleton, { className: 'h-48 w-full' }))
  if (picture.error && !p) return h(ErrorState, { error: picture.error, onRetry: () => picture.refetch() })
  const meta = { openGraph: { title: p.title ?? '', description: p.description ?? '', images: [] }, twitter: { card: p.xCard, images: [] } }
  const same = (a, b) => (a?.url ?? null) === (b?.url ?? null)
  const state = p.noPicture || picture.isPlaceholderData ? '' : live.data === undefined ? '' : live.data === null ? 'Not published yet. Networks see this once you publish.'
    : same(live.data.image, p.image) && live.data.title === p.title && live.data.description === p.description ? 'This is what networks get now.' : 'With your unpublished changes. Networks see them after you publish.'
  const typeRow = ov.data?.types.find((t) => t.type === p.type) ?? (typeDef ? { ...cardApplies.appliesTo(typeDef, { options: {}, settings: project.settings ?? {} }), covered: !!info.data?.covered } : null)
  const templateTitle = ov.data?.templates.find((t) => t.name === info.data?.plan?.template.name)?.title ?? info.data?.plan?.template.name ?? ''
  const drawn = p.image?.from === 'card' || p.x?.from === 'card'
  const redraws = drawn && !!live.data && can('content:publish') && !readOnly
  const shown = p.noPicture ? null : p.image
  const name = `${(p.title || 'share-image').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'share-image'}${shown?.from === 'card' ? '-card' : ''}`
  // The share image and, when it is made from a photo, the whole photo.
  const original = originalOf(shown?.from === 'own' ? refOf(document?.[seoField]?.ogImage) : info.data?.plan?.photo, pid, ds)
  const pictures = [shown?.preview ? { name: 'Share image', url: shown.preview, downloadUrl: shown.preview } : null,
    original ? { name: 'Original photo', url: `${original.url}?w=2400&fit=max&auto=format`, downloadUrl: `${original.url}?dl` } : null].filter(Boolean)
  const older = live.data ? h('section', { className: 'og-old rounded-xl border p-4', 'aria-labelledby': 'og-old-title', 'data-testid': 'og-old' },
      h('div', { className: 'min-w-0 flex-1 space-y-0.5' }, h('h3', { id: 'og-old-title', className: 'text-sm font-semibold' }, 'A network shows an old picture?'),
        h('p', { className: 'text-sm text-muted-foreground' }, `Networks keep their own copy. Ask them to read the page again.${redraws ? ' If that does not help, redraw the picture and ask once more.' : ''}`)),
      h('div', { className: 'flex flex-wrap items-center gap-2' },
        DEBUGGERS.map(([name, tool, address]) => h(Button, { key: name, asChild: true, size: 'sm', variant: 'outline' }, h('a', { href: p.url ? address + encodeURIComponent(p.url) : address.replace(/(\?q=|inspect\/)$/, ''), target: '_blank', rel: 'noopener noreferrer', title: `${name} ${tool}` }, name, h(icons.ExternalLink, { 'aria-hidden': true })))),
        redraws ? h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: busy, onClick: () => redraw({ ids: [base] }) }, h(icons.RefreshCw, { className: busy ? 'animate-spin' : undefined, 'aria-hidden': true }), 'Redraw') : null)) : null
  return h('div', { className: 'og-view space-y-6', 'data-testid': 'og-view' },
    sites.length > 1 ? h('div', { className: 'flex items-center gap-2' },
      h('span', { id: 'og-site-label', className: 'text-sm text-muted-foreground' }, 'Shared from'),
      h(Select, { value: site || p.site || sites[0].id, onValueChange: setSite }, h(SelectTrigger, { className: 'h-8 w-48 min-w-0', 'aria-label': 'Website' }, h(SelectValue, { className: 'min-w-0' })), h(SelectContent, null, sites.map((s) => h(SelectItem, { key: s.id, value: s.id }, s.name || s.id))))) : null,
    h(PictureNotes, { picture }),
    h('div', { className: 'og-top' },
      h('div', { className: 'min-w-0 space-y-4' },
        h(WholePicture, { picture: p, shown, live: live.data?.image, state, name, onOpen: () => setOpen(0) }),
        drawn ? h(CardNotes, { notes: info.data?.notes ?? [] }) : null,
        info.error ? h(ErrorState, { error: info.error, onRetry: () => info.refetch() }) : null,
        older),
      h(SourceCard, { document, setField: readOnly ? undefined : setField, isLive: !!live.data && same(live.data.image, p.image), picture: p, typeDef, typeRow, chosen: (ov.data?.settings?.project?.typeTemplates ?? []).some((r) => r?.type === p.type && r.template === info.data?.plan?.template.name), templateTitle, plan: info.data?.plan, onOriginal: () => setOpen(pictures.length - 1) })),
    open !== null && pictures.length ? h(ImageLightbox, { images: pictures, index: Math.min(open, pictures.length - 1), onIndex: setOpen, onClose: () => setOpen(null), testId: 'og-full-size' }) : null,
    h('section', { className: 'space-y-3', 'aria-labelledby': 'og-networks-title', 'data-testid': 'og-networks' },
      h('div', { className: 'space-y-0.5' }, h('h3', { id: 'og-networks-title', className: 'text-sm font-semibold' }, 'When somebody shares the link'),
        h('p', { className: 'text-sm text-muted-foreground' }, 'Chat apps cut a square out of the middle, so keep what matters there.')),
      h('div', { className: 'og-shared' }, NETWORKS.map(([kind, title]) => h('div', { key: kind, className: 'min-w-0 space-y-2' },
        h('h4', { className: 'text-xs font-medium text-muted-foreground' }, title),
        h(SocialPreview, { meta, url: p.url, kind, picture }),
        kind === 'x' && p.x && !same(p.x, p.image) ? h('p', { className: 'text-xs text-muted-foreground' }, `On X the picture is ${pictureFrom(p.x)}.`) : null)))))
}

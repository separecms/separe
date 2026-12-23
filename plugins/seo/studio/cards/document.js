// The Share image tab of a document: what people see when they share this page, the choice between the drawn card and a
// picture of one's own, and what to do when a network keeps showing an old picture.
import { createElement as h, Fragment, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Button, Card, CardContent, CardHeader, CardTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, ErrorState,
  ImagePicker, Link, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SettingsChoices, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  icons, toast, useDocument, usePluginApi, usePluginOptions, useProject, useQuery,
} from '@separecms/studio'
import { cardApplies } from '../lib/applies.js'
import { PictureNotes, SocialPreview, pictureFrom, useNetworkPicture, useStoredRev } from '../social.js'
import { useRedraw } from './redraw.js'
import { CardNotes, NAME, baseId, fromInWords, isObj, useOverview } from './shared.js'

const NETWORKS = [{ value: 'og', title: 'Facebook, LinkedIn' }, { value: 'x', title: 'X' }, { value: 'chat', title: 'Chat apps' }]
const DEBUGGERS = [['Facebook Sharing Debugger', 'https://developers.facebook.com/tools/debug/?q='], ['LinkedIn Post Inspector', 'https://www.linkedin.com/post-inspector/inspect/']]
const VALUES = [['title', 'Title'], ['subtitle', 'Description'], ['eyebrow', 'Small line'], ['alt', 'Text for screen readers']]
const refOf = (v) => (isObj(v) && isObj(v.asset) ? v.asset._ref ?? '' : '')

/** The words on the card and the fields they come from. */
function Texts({ plan }) {
  const from = (k) => (plan.mapping?.[k] ? fromInWords(plan.mapping[k].expr) : k === 'eyebrow' ? 'The name of the type' : k === 'alt' ? 'The title and the name of the website' : 'Nothing yet')
  return h('div', { className: 'overflow-x-auto rounded-lg border' }, h(Table, null,
    h(TableHeader, null, h(TableRow, null, h(TableHead, { className: 'w-40' }, 'On the card'), h(TableHead, null, 'Text'), h(TableHead, null, 'Comes from'))),
    h(TableBody, null, VALUES.map(([k, label]) => h(TableRow, { key: k },
      h(TableCell, { className: 'text-sm font-medium whitespace-nowrap' }, label),
      h(TableCell, { className: 'w-full max-w-0 truncate text-sm', title: plan.values[k] }, plan.values[k] || h('span', { className: 'text-muted-foreground' }, 'Empty')),
      h(TableCell, { className: 'text-xs whitespace-nowrap text-muted-foreground', title: plan.mapping?.[k]?.expr }, from(k)))))))
}

/** The drawn card or one's own picture. An own picture stays until the person takes it out, whichever side they look at. */
function PictureCard({ document, setField: setFieldOf, isLive, picture, typeDef, typeRow, templateTitle }) {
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
    return h('p', { className: 'text-sm text-muted-foreground' }, `Template: ${templateTitle}, ${typeRow.template?.source === 'type' ? 'set in the schema' : typeRow.template?.source === 'settings' ? `set for ${typeRow.title}` : 'the default'}. `, can('admin') ? h(Link, { to: to('plugins', NAME, 'share-images'), className: 'text-foreground underline underline-offset-2' }, 'Change how cards look') : null)
  }
  const mine = () => (!hasPlace ? h('p', { className: 'text-sm text-muted-foreground' }, `This type has no field for a picture of its own. A developer adds the field “${seo}” (type seo) to the schema.`)
    : h(Fragment, null,
      h(ImagePicker, { id: 'og-own-picture', label: 'share picture', publicOnly: true, value: own, disabled: !setField, empty: 'No picture chosen', onChange: (id) => (id ? change(id) : remove()) }),
      h('p', { className: 'text-xs text-muted-foreground' }, setFieldOf && locked ? `You cannot change the field “${place.title ?? seo}” of this document, and the picture is part of it.` : own ? `1200 × 630 pixels fits every network.${isLive ? '' : ' Publish to use it.'}` : 'Choose or upload one. 1200 × 630 pixels fits every network.')))
  return h(Card, { role: 'region', 'aria-labelledby': 'og-picture-title', 'data-testid': 'og-picture' },
    h(CardHeader, null, h(CardTitle, { id: 'og-picture-title', className: 'text-sm' }, 'Picture')),
    h(CardContent, { className: 'gap-3' },
      h(SettingsChoices, { label: 'Picture', layout: 'segmented', choices: [{ value: 'card', title: 'Drawn card' }, { value: 'own', title: 'Own picture' }], value: shown, onChange: (v) => setSide(v ?? shown) }),
      shown === 'card' ? card() : mine()))
}

export function ShareImageView({ id, document, typeDef, locale, setField }) {
  const { pid, ds, project, can } = useProject()
  const cards = usePluginApi(NAME)
  const base = baseId(id)
  const all = Array.isArray(project.settings?.sites) ? project.settings.sites.filter(isObj) : []
  const sites = Array.isArray(document?._sites) && document._sites.length ? all.filter((s) => document._sites.includes(s.id)) : all
  const [site, setSite] = useState('')
  const [network, setNetwork] = useState('og')
  const [texts, setTexts] = useState(false)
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
  if (picture.isLoading) return h('div', { className: 'space-y-4', 'aria-busy': true, 'aria-label': 'Loading' }, h(Skeleton, { className: 'h-8 w-72' }), h(Skeleton, { className: 'aspect-[1200/630] w-full max-w-lg' }), h(Skeleton, { className: 'h-32 w-full' }))
  if (picture.error && !p) return h(ErrorState, { error: picture.error, onRetry: () => picture.refetch() })
  const meta = { openGraph: { title: p.title ?? '', description: p.description ?? '', images: [] }, twitter: { card: p.xCard, images: [] } }
  const same = (a, b) => (a?.url ?? null) === (b?.url ?? null)
  const state = p.noPicture || picture.isPlaceholderData ? '' : live.data === undefined ? '' : live.data === null ? 'Not published yet. Networks see this once you publish.'
    : same(live.data.image, p.image) && live.data.title === p.title && live.data.description === p.description ? 'This is what networks get now.' : 'With your unpublished changes. Networks see them after you publish.'
  const typeRow = ov.data?.types.find((t) => t.type === p.type) ?? (typeDef ? { ...cardApplies.appliesTo(typeDef, { options: {}, settings: project.settings ?? {} }), covered: !!info.data?.covered } : null)
  const templateTitle = ov.data?.templates.find((t) => t.name === info.data?.plan?.template.name)?.title ?? info.data?.plan?.template.name ?? ''
  const drawn = p.image?.from === 'card' || p.x?.from === 'card'
  return h('div', { className: 'og-view @container space-y-6', 'data-testid': 'og-view' },
    h('section', { className: 'space-y-3', 'aria-label': 'What people see when they share this page', 'data-testid': 'og-networks' },
      h('div', { className: 'flex flex-wrap items-center justify-between gap-3' },
        h(SettingsChoices, { label: 'Network', layout: 'segmented', choices: NETWORKS, value: network, onChange: (v) => setNetwork(v ?? network) }),
        sites.length > 1 ? h(Select, { value: site || p.site || sites[0].id, onValueChange: setSite }, h(SelectTrigger, { className: 'h-8 w-44 min-w-0', 'aria-label': 'Website' }, h(SelectValue, { className: 'min-w-0' })), h(SelectContent, null, sites.map((s) => h(SelectItem, { key: s.id, value: s.id }, s.name || s.id)))) : null),
      h(PictureNotes, { picture }),
      h(SocialPreview, { meta, url: p.url, kind: network, picture }),
      state ? h('p', { className: 'text-xs text-muted-foreground', 'data-testid': 'og-picture-state', role: 'status' }, state) : null,
      !same(p.x, p.image) && p.x ? h('p', { className: 'text-xs text-muted-foreground' }, `On X the picture is ${pictureFrom(p.x)}.`) : null),
    drawn ? h(CardNotes, { notes: info.data?.notes ?? [] }) : null,
    h('div', { className: 'grid items-start gap-4 @2xl:grid-cols-2' },
      h(PictureCard, { document, setField: readOnly ? undefined : setField, isLive: !!live.data && same(live.data.image, p.image), picture: p, typeDef, typeRow, templateTitle }),
      h(Card, { role: 'region', 'aria-labelledby': 'og-old-title', 'data-testid': 'og-old' },
        h(CardHeader, null, h(CardTitle, { id: 'og-old-title', className: 'text-sm' }, 'A network shows an old picture?')),
        h(CardContent, { className: 'gap-3' },
          h('p', { className: 'text-sm text-muted-foreground' }, 'Networks keep their own copy of a link. Ask them to read the page again:'),
          h('ul', { className: 'space-y-1.5' }, DEBUGGERS.map(([name, address]) => h('li', { key: name }, h('a', { href: p.url ? address + encodeURIComponent(p.url) : address.replace(/(\?q=|inspect\/)$/, ''), target: '_blank', rel: 'noopener noreferrer', className: 'inline-flex items-center gap-1 rounded-sm text-sm font-medium underline-offset-2 hover:underline' }, name, h(icons.ExternalLink, { className: 'size-3.5 text-muted-foreground', 'aria-hidden': true }))))),
          drawn && live.data ? h('div', { className: 'flex items-center gap-2 border-t pt-3' },
            h('p', { className: 'min-w-0 flex-1 text-xs text-muted-foreground' }, 'Still the old one? Redraw gives the picture a new address.'),
            can('content:publish') && !readOnly ? h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: busy, onClick: () => redraw({ ids: [base] }) }, h(icons.RefreshCw, { className: busy ? 'animate-spin' : undefined, 'aria-hidden': true }), 'Redraw') : null,
            live.data.image?.url ? h(DropdownMenu, null, h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', size: 'icon-sm', variant: 'ghost', 'aria-label': 'More for this picture' }, h(icons.MoreHorizontal))),
              h(DropdownMenuContent, { align: 'end' },
                h(DropdownMenuItem, { onSelect: () => navigator.clipboard?.writeText(live.data.image.url).then(() => toast.success('Address copied'), () => toast.error('The address could not be copied')) }, h(icons.Copy, { 'aria-hidden': true }), 'Copy address'),
                h(DropdownMenuItem, { onSelect: () => window.open(live.data.image.url, '_blank', 'noopener') }, h(icons.ExternalLink, { 'aria-hidden': true }), 'Open the picture'))) : null) : null))),
    info.error ? h(ErrorState, { error: info.error, onRetry: () => info.refetch() }) : info.data && drawn ? h('div', { className: 'space-y-3' },
      h(Button, { type: 'button', variant: 'link', size: 'sm', className: 'h-auto p-0', 'aria-expanded': texts, onClick: () => setTexts(!texts) }, 'Where the texts on the card come from', h(texts ? icons.ChevronDown : icons.ChevronRight, { 'aria-hidden': true })),
      texts ? h(Texts, { plan: info.data.plan }) : null) : null)
}

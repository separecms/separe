// The look of the cards: the name, the logo, the colours and the fonts. In one glance what the cards have and where it
// comes from; the values for cards alone open under it.
import { createElement as h, Fragment, useEffect, useId, useState } from 'react'
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, ImagePicker, Input, Label, Link, cn, icons, useProject } from '@separecms/studio'
import { FontSelect, fontName, useFontFiles } from './fonts.js'

/** What each setting changes on the card. */
const COLOURS = [
  ['background', 'Background', 'Behind the text.'],
  ['text', 'Text', 'The title and the name.'],
  ['muted', 'Secondary text', 'The description, the author, the date and the address.'],
  ['accent', 'Accent', 'The small line above the title and the short line, or the whole ground of templates that use it.'],
]
const FONTS = [['headingFont', 'Heading font', 'The title and the name.'], ['bodyFont', 'Body font', 'Everything else.']]
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i
const hex6 = (v) => (/^#[0-9a-f]{6}$/i.test(v ?? '') ? v : /^#[0-9a-f]{3}$/i.test(v ?? '') ? `#${v.slice(1).split('').map((c) => c + c).join('')}` : '#000000')

/** A colour: the browser's picker and its value. Only a finished value reaches the card. */
function ColourInput({ id, label, value, inherited, disabled, onChange, describedBy }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => { setText((t) => (hex6(t) === hex6(value) && t && value ? t : value ?? '')) }, [value])
  const wrong = !!text && !HEX.test(text)
  const type = (v) => { setText(v); if (!v) onChange(null); else if (HEX.test(v)) onChange(v.toLowerCase()) }
  return h('div', { className: 'space-y-1' },
    h('div', { className: 'flex items-center gap-2' },
      h('input', { type: 'color', 'aria-label': `Pick the ${label.toLowerCase()} colour`, value: hex6(value || inherited), disabled, onChange: (e) => type(e.target.value), className: 'h-9 w-11 shrink-0 cursor-pointer rounded-md border bg-transparent p-1 disabled:cursor-not-allowed disabled:opacity-50' }),
      h(Input, { id, value: text, placeholder: inherited, disabled, spellCheck: false, autoComplete: 'off', 'aria-invalid': wrong || undefined, 'aria-describedby': describedBy, onChange: (e) => type(e.target.value.trim()), onBlur: () => { if (wrong) setText(value ?? '') }, className: 'h-9 min-w-0 font-mono text-sm' })),
    wrong ? h('p', { className: 'text-xs text-destructive' }, 'A colour is # and six digits, such as #2b3fd8.') : null)
}

/** One setting: its name, what it changes, who overrules it, and the way back to the inherited value. */
function Setting({ id, label, help, note, onReset, resetTitle, children, className }) {
  return h('div', { className: cn('min-w-0 space-y-1.5', className), 'data-setting': id },
    h('div', { className: 'flex min-h-7 items-center justify-between gap-2' },
      h(Label, { htmlFor: id }, label),
      onReset ? h(Button, { type: 'button', variant: 'ghost', size: 'xs', onClick: onReset, 'aria-label': `${resetTitle}: ${label}` }, h(icons.RotateCcw, { 'aria-hidden': true }), resetTitle) : null),
    children,
    h('p', { id: `${id}-help`, className: 'text-xs text-muted-foreground' }, help, note ? h(Fragment, null, ' ', h('span', { className: 'text-foreground' }, note)) : null))
}

const Group = ({ title, children, className }) => {
  const id = useId()
  return h('section', { 'aria-labelledby': id, className: 'space-y-3 border-t pt-4 first:border-t-0 first:pt-0' }, h('h3', { id, className: 'text-sm font-medium' }, title), h('div', { className: cn('grid gap-x-6 gap-y-4 sm:grid-cols-2', className) }, children))
}

const Fact = ({ title, from, children, testId }) => h('div', { className: 'min-w-0 space-y-1', 'data-testid': testId },
  h('p', { className: 'text-xs text-muted-foreground' }, title),
  h('div', { className: 'flex min-h-6 min-w-0 items-center gap-2 text-sm font-medium' }, children),
  h('p', { className: 'text-xs text-muted-foreground' }, from))

export function LookCard({ overview: o, cards, site, sites, open, setOpen }) {
  const { project, brand, can, to } = useProject()
  const admin = can('admin')
  const files = useFontFiles()
  const many = sites.length > 1
  const here = sites.find((s) => s.id === site) ?? (many ? null : sites[0])
  const own = (k) => cards.own(k, site), value = (k) => cards.value(k, site)
  const inherited = (k) => (site ? cards.own(k) : null) ?? o.defaults?.[k] ?? ''
  /** Where the values of these settings come from. */
  const from = (keys, otherwise) => {
    const mine = keys.filter((k) => own(k) !== null).length
    if (mine) return site ? 'Set for this website' : 'Set for cards'
    return site && keys.some((k) => cards.own(k) !== null) ? 'Set for all websites' : otherwise
  }
  const ownName = value('cardSiteName')
  const siteName = here?.name || (many ? '' : brand?.name || project.name)
  const brandLogo = (brand?.logo ?? brand?.mark)?.url
  /** Types whose code or template fixes a value: the setting does not reach their cards. */
  const note = (k) => {
    const list = (o.types ?? []).filter((t) => t.covered && ['type', 'template'].includes(t.themeSources?.[k]))
    if (!list.length) return null
    const names = list.slice(0, 2).map((t) => t.title).join(' and ') + (list.length > 2 ? ` and ${list.length - 2} more` : '')
    return `Not used by ${names}: the schema sets their own.`
  }
  const props = (k, label, help) => ({
    id: `og-${k}`, label, help, note: note(k), resetTitle: site ? 'Use the one for all websites' : 'Use the default',
    onReset: admin && own(k) !== null ? () => cards.set(k, null, site) : null,
  })
  const colour = ([k, label, help]) => h(Setting, { key: k, ...props(k, label, help) }, h(ColourInput, { id: `og-${k}`, label, value: own(k), inherited: inherited(k), disabled: !admin, describedBy: `og-${k}-help`, onChange: (v) => cards.set(k, v, site) }))
  return h(Card, { role: 'region', 'aria-labelledby': 'og-look-title', 'data-testid': 'og-look' },
    h(CardHeader, { className: 'flex flex-row flex-wrap items-start justify-between gap-3' },
      h('div', { className: 'min-w-0 flex-1 space-y-1.5' },
        h(CardTitle, { id: 'og-look-title', className: 'text-base' }, 'Look'),
        h(CardDescription, null, 'Cards take the name of the website and the logo of your Brand. Everything can be changed for cards only.')),
      admin ? h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: to('settings', 'general') }, 'Edit brand')) : null),
    h(CardContent, { className: 'gap-4' },
      h('div', { className: 'grid gap-4 sm:grid-cols-3' },
        h(Fact, { title: 'Name and logo', testId: 'og-look-name', from: [from(['cardSiteName'], here?.name ? 'The name of the website' : many ? 'The name of each website' : brand?.name ? 'From Brand' : 'The name of the project'), value('logo') ? 'logo set for cards' : brandLogo ? 'the logo from Brand' : 'no logo yet'].join(', ') },
          brandLogo && !value('logo') ? h('img', { src: brandLogo, alt: '', className: 'h-6 max-w-20 shrink-0 rounded-md border object-contain px-1.5 py-1', style: { background: value('background') || inherited('background') } }) : null,
          h('span', { className: 'min-w-0 truncate' }, ownName || siteName || `${sites.length} websites`)),
        h(Fact, { title: 'Colours', testId: 'og-look-colours', from: from(COLOURS.map(([k]) => k), 'The default') },
          COLOURS.map(([k, label]) => h('span', { key: k, role: 'img', 'aria-label': `${label}: ${value(k) || inherited(k)}`, title: `${label} ${value(k) || inherited(k)}`, className: 'size-5 rounded-md border', style: { background: value(k) || inherited(k) } }))),
        h(Fact, { title: 'Fonts', testId: 'og-look-fonts', from: from(['headingFont', 'bodyFont'], 'The default') },
          h('span', { className: 'min-w-0 truncate' }, [...new Set(['headingFont', 'bodyFont'].map((k) => fontName(value(k) || inherited(k) || 'Inter', files.data)))].join(', ')))),
      h(Button, { type: 'button', variant: 'link', size: 'sm', className: 'h-auto self-start p-0', 'aria-expanded': open, 'aria-controls': 'og-look-values', onClick: () => setOpen(!open) },
        admin ? 'Change for cards only' : 'Show every value', h(open ? icons.ChevronDown : icons.ChevronRight, { className: 'size-4', 'aria-hidden': true })),
      open ? h('div', { id: 'og-look-values', className: 'space-y-5 rounded-lg border bg-muted/20 p-4' },
        site ? h('p', { className: 'text-sm' }, `These values are for ${here?.name ?? site} only. An empty one is the value for all websites.`) : null,
        h(Group, { title: 'Name and logo' },
          h(Setting, props('cardSiteName', 'Name', 'Next to the logo, and in the text that screen readers get for the picture.'),
            h(Input, { id: 'og-cardSiteName', value: own('cardSiteName') ?? '', placeholder: (site ? cards.own('cardSiteName') : '') || siteName || 'The name of each website', disabled: !admin, maxLength: 200, 'aria-describedby': 'og-cardSiteName-help', onChange: (e) => cards.set('cardSiteName', e.target.value || null, site), className: 'h-9' })),
          h(Setting, props('logo', 'Logo', 'At the top or the bottom of the card. A transparent PNG or SVG looks best.'),
            h(ImagePicker, { id: 'og-logo', label: 'logo', publicOnly: true, value: own('logo') ?? '', disabled: !admin, empty: brandLogo ? 'The logo of your Brand' : 'No logo', onChange: (v) => cards.set('logo', v ?? null, site) }))),
        h(Group, { title: 'Colours' }, COLOURS.map(colour)),
        h(Group, { title: 'Fonts' }, FONTS.map(([k, label, help]) => h(Setting, { key: k, ...props(k, label, help) },
          h(FontSelect, { id: `og-${k}`, name: label, value: own(k), fallback: inherited(k) || 'Inter', disabled: !admin, overview: o, describedBy: `og-${k}-help`, onChange: (v) => cards.set(k, v, site) })))),
        h(Group, { title: 'When a page has no picture' },
          h(Setting, props('fallbackImage', 'Picture', 'Stands in for the picture of the page, for example a photo of your team.'),
            h(ImagePicker, { id: 'og-fallbackImage', label: 'picture for pages without one', publicOnly: true, value: own('fallbackImage') ?? '', disabled: !admin, empty: 'No picture', onChange: (v) => cards.set('fallbackImage', v ?? null, site) })),
          colour(['fallbackBackground', 'Colour', 'Fills the place of the picture when there is none at all.']))) : null))
}

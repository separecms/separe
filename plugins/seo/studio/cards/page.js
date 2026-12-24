// The tool page Share images: the look, where cards are made, the preview and one save; and, at the same path, the
// templates (?view=templates) and the builder of one of them (?template=<name>, ?new=<start>). What a person changed
// on the page stays while they are in the templates.
import { createElement as h, Fragment, useEffect, useState } from 'react'
import { Alert, AlertDescription, AlertTitle, Badge, Button, EmptyState, ErrorState, Link, PageHeader, SaveBar, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, icons, useProject, useSearchParams, useUnsavedChangesGuard } from '@separecms/studio'
import { Builder } from './builder.js'
import { useCardSettings } from './draft.js'
import { WhereCard, useRows } from './list.js'
import { LookCard } from './look.js'
import { PreviewCard, usePreviewTarget } from './preview.js'
import { RedrawDialog } from './redraw.js'
import { NAME, RendererAlert, isObj, layoutOf, plural, useLatestPages, useOverview, usedByWords } from './shared.js'
import { NewTemplateDialog, TemplatesView } from './templates.js'

const LOOK = ['cardSiteName', 'logo', 'background', 'text', 'muted', 'accent', 'headingFont', 'bodyFont', 'fallbackImage', 'fallbackBackground']
const WORDS = { cardSiteName: 'the name', logo: 'the logo', background: 'the background', text: 'the text colour', muted: 'the secondary text colour', accent: 'the accent', headingFont: 'the heading font', bodyFont: 'the body font', fallbackImage: 'the picture for pages without one', fallbackBackground: 'the colour for pages without a picture', template: 'the default template', typeTemplates: 'the templates of the rows', cardTypes: 'which types get cards', cardPages: 'the lists and app pages' }

/** Problems in the settings, in words; more than three are folded. */
function Problems({ issues }) {
  const [all, setAll] = useState(false)
  if (!issues?.length) return null
  return h(Alert, { variant: 'destructive', 'data-testid': 'og-issues' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, issues.length === 1 ? 'One thing needs a look' : `${issues.length} things need a look`),
    h(AlertDescription, { className: 'space-y-2' },
      h('ul', { className: 'space-y-1.5' }, (all ? issues : issues.slice(0, 3)).map((i, n) => h('li', { key: n, title: i.path }, `${i.message}.`, i.hint ? h('span', { className: 'block text-xs opacity-80' }, i.hint) : null))),
      issues.length > 3 ? h(Button, { type: 'button', variant: 'link', size: 'sm', className: 'h-auto p-0', onClick: () => setAll(!all) }, all ? 'Show less' : `Show all ${issues.length}`) : null))
}

/** Somebody saved the same setting first. */
function Conflict({ cards }) {
  if (!cards.conflict) return null
  const names = [...new Set((cards.conflict.changed ?? []).map((p) => WORDS[p.split('.').pop()] ?? p))]
  return h(Alert, { variant: 'destructive', 'data-testid': 'og-conflict' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, 'Somebody else changed this while you worked'),
    h(AlertDescription, { className: 'space-y-2' }, h('p', null, `They changed ${names.join(' and ')}. Nothing is saved yet. Your other changes are kept either way.`),
      h('div', { className: 'flex flex-wrap gap-2' }, h(Button, { type: 'button', size: 'sm', variant: 'outline', onClick: cards.takeTheirs }, 'Take theirs'), h(Button, { type: 'button', size: 'sm', variant: 'outline', disabled: cards.saving, onClick: cards.keepMine }, 'Save mine'))))
}

/** How many published pages get another picture with the unsaved settings. */
function touched(o, cards, rows) {
  const { project, sites } = cards.unsaved
  const look = LOOK.some((k) => k in project) || Object.keys(sites).length > 0
  return rows.typeRows.reduce((n, t) => {
    if (!t.on) return n
    const before = o.types.find((x) => x.type === t.type)
    return look || !before.covered || before.template?.name !== t.shows ? n + (t.pages ?? 0) : n
  }, 0)
}

export function ShareImagesTool() {
  const { project, can, to } = useProject()
  const admin = can('admin')
  const [params, setParams] = useSearchParams()
  const ov = useOverview()
  const o = ov.data
  const cards = useCardSettings(o?.settings)
  const rows = useRows(o, cards)
  const sites = Array.isArray(project.settings?.sites) ? project.settings.sites.filter(isObj) : []
  const [site, setSite] = useState('')
  const [look, setLook] = useState(false)
  const [redraw, setRedraw] = useState(false)
  const [starting, setStarting] = useState(null) // what the new template is for: '' nothing yet, 'default' or a type
  const covered = rows.typeRows.filter((t) => t.on).map((t) => t.type)
  const latest = useLatestPages(covered)
  const [target, setTarget, show] = usePreviewTarget(covered, rows.pageRows.filter((p) => p.on), latest)
  useUnsavedChangesGuard(cards.dirty, 'Your changes on the Share images page are not saved yet. Leave without saving?', { within: true })

  const base = to('plugins', NAME, 'share-images')
  const open = (q) => setParams(new URLSearchParams(q))
  const editing = params.get('template'), from = params.get('new'), useFor = params.get('for') || ''
  const view = editing !== null || from !== null ? 'builder' : params.get('view') === 'templates' ? 'templates' : 'page'
  useEffect(() => { window.scrollTo({ top: 0 }) }, [view, editing, from])
  const titleOf = (type) => (type === 'default' ? 'every page without another one' : o?.types.find((t) => t.type === type)?.title ?? '')
  const guide = h(Button, { variant: 'ghost', size: 'sm', asChild: true }, h(Link, { to: to('help', 'guides', 'share-images') }, h(icons.BookOpen, { 'aria-hidden': true }), 'Guide'))
  const shell = (header, ...children) => h('div', { className: 'mx-auto w-full max-w-[110rem] space-y-6 px-4 py-6 sm:px-6 sm:py-8', 'data-testid': 'og-tool', 'data-view': view }, h(PageHeader, header), ...children)

  const template = editing !== null ? o?.templates.find((t) => t.name === editing) : null
  const start = from !== null ? o?.templates.find((t) => t.name === from) : null
  const header = view === 'page' ? {
    title: 'Share images', description: 'The picture a link shows on social networks and in chat apps.',
    actions: h(Fragment, null,
      sites.length > 1 ? h(Select, { value: site || 'all', onValueChange: (v) => setSite(v === 'all' ? '' : v) },
        h(SelectTrigger, { className: 'h-8 w-44 min-w-0', 'aria-label': 'Website' }, h(SelectValue, { className: 'min-w-0' })),
        h(SelectContent, null, h(SelectItem, { value: 'all' }, 'All websites'), sites.map((s) => h(SelectItem, { key: s.id, value: s.id }, s.name || s.id)))) : null, guide),
  } : view === 'templates' ? {
    title: 'Templates', back: { to: base, label: 'Share images' }, description: 'What stands on a card, and where. A type uses the default template unless you choose another one for it.',
    actions: h(Fragment, null, guide, admin && o ? h(Button, { type: 'button', size: 'sm', onClick: () => setStarting('') }, h(icons.Plus, { 'aria-hidden': true }), 'New template') : null),
  } : {
    title: from !== null ? (useFor && useFor !== 'default' ? `New template for ${titleOf(useFor)}` : 'New template') : template?.title ?? editing, back: { to: `${base}?view=templates`, label: 'Templates' },
    badge: template && usedByWords(template, o.pages) ? h(Badge, { variant: 'outline', className: 'font-normal' }, `Used by ${usedByWords(template, o.pages)}`) : null, actions: guide,
  }

  if (ov.isLoading) return shell(header, h('div', { className: 'grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]', 'aria-busy': true, 'aria-label': 'Loading' }, h('div', { className: 'space-y-6' }, h(Skeleton, { className: 'h-44 w-full rounded-xl' }), h(Skeleton, { className: 'h-96 w-full rounded-xl' })), h(Skeleton, { className: 'aspect-[1200/760] w-full rounded-xl' })))
  if (ov.error && !o) return shell(header, h(ErrorState, { error: ov.error, onRetry: () => ov.refetch() }))

  /** A template gets its use at once: that one setting is saved, on top of what the server has now. */
  const saveUse = (what, name) => {
    if (what === 'default') return cards.saveNow({ template: name })
    const type = what.type ?? what
    const withIt = (l) => [...(Array.isArray(l) ? l : []).filter((r) => r.type !== type), { type, template: name }]
    return cards.saveNow({ typeTemplates: withIt(o.settings.project.typeTemplates) }, { typeTemplates: withIt })
  }
  const dialogs = h(Fragment, null,
    h(NewTemplateDialog, { open: starting !== null, onOpenChange: (v) => { if (!v) setStarting(null) }, templates: o.templates, forTitle: starting ? titleOf(starting) : '', onStart: (name) => { const use = starting; setStarting(null); open({ new: name, ...(use ? { for: use } : {}) }) } }),
    h(RedrawDialog, { open: redraw, onOpenChange: setRedraw, sites, site, unsaved: cards.dirty, target: target && !target.empty ? { ...target, typeTitle: target.type ? titleOf(target.type) : '' } : null }))
  const pages = cards.dirty ? touched(o, cards, rows) : 0
  const bar = (own) => (admin && (own || cards.dirty) ? h(SaveBar, {
    dirty: cards.dirty, saving: cards.saving, onSave: cards.save, onReset: cards.reset, resetLabel: 'Discard', guard: false, testId: 'og-save-bar',
    status: `${own ? 'Unsaved changes' : 'Unsaved changes on Share images'}${pages ? `, ${plural(pages, 'published page')} ${pages === 1 ? 'gets' : 'get'} a new picture` : ''}`,
  }) : null)

  if (view === 'templates') return shell(header, h(RendererAlert, { renderer: o.renderer }), h(Conflict, { cards }), h(TemplatesView, { overview: o, target, defaultTitle: rows.defaultTitle, openTemplate: (name) => open({ template: name }), startFrom: (name) => open({ new: name }), onNew: () => setStarting('') }), bar(false), dialogs)
  if (view === 'builder') {
    const back = h(Button, { variant: 'outline', size: 'sm', asChild: true }, h(Link, { to: `${base}?view=templates` }, 'All templates'))
    if (!admin) return shell(header, h(EmptyState, { icon: icons.Lock, title: 'Only an admin changes templates', variant: 'card', action: back }, 'You can look at every template in the list.'))
    if (editing !== null && template?.source !== 'studio') return shell(header, h(EmptyState, { icon: icons.Image, title: template ? `${template.title} cannot be changed here` : 'This template does not exist', variant: 'card', action: back }, template ? (template.source === 'code' ? 'It is defined in the schema. A developer changes it there.' : 'It is built in. Make a copy and change that one.') : 'Somebody may have deleted it.'))
    if (from !== null && !layoutOf(start)) return shell(header, h(EmptyState, { icon: icons.Image, title: 'There is nothing to start from', variant: 'card', action: back }, 'Choose a template that is made of blocks.'))
    const mine = template?.usedBy?.types?.[0]?.type ?? (useFor && useFor !== 'default' ? useFor : null)
    return shell(header, h(RendererAlert, { renderer: o.renderer }), h(BuilderOn, { key: editing ?? `new:${from}:${useFor}`, wanted: mine, target, props: { overview: o, template: template ?? null, start: layoutOf(start), useFor, openTemplate: (name) => setParams(new URLSearchParams({ template: name }), { replace: true }), saveUse } }), dialogs)
  }
  return shell(header,
    h(RendererAlert, { renderer: o.renderer }), h(Conflict, { cards }), h(Problems, { issues: o.issues }),
    admin ? null : h(Alert, null, h(icons.Lock, { className: 'size-4' }), h(AlertTitle, null, 'You can look, not change'), h(AlertDescription, null, 'An admin of this project sets the look and the templates. For one page, use the Share image tab of its document.')),
    h('div', { className: 'grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' },
      h('div', { className: 'min-w-0 space-y-6' },
        h(LookCard, { overview: o, cards, site, sites, open: look, setOpen: setLook }),
        h(WhereCard, { overview: o, rows, target, onShow: show, onNew: (use) => setStarting(use ?? ''), openTemplates: () => open({ view: 'templates' }), site })),
      h('div', { className: 'min-w-0 lg:sticky lg:top-4' }, h(PreviewCard, { overview: o, cards, rows, target, setTarget, site, latest, onRedraw: () => setRedraw(true), onNew: (type) => setStarting(type) }))),
    bar(true), dialogs)
}

/** The builder with a page of the type the template is for, once that page is known. */
function BuilderOn({ wanted, target, props }) {
  const latest = useLatestPages(wanted ? [wanted] : [], 1)
  if (wanted && latest.isLoading) return h(Skeleton, { className: 'h-96 w-full rounded-xl' })
  const first = wanted && target?.type !== wanted ? latest.data?.[0] ?? target : target
  return h(Builder, { ...props, target: first })
}

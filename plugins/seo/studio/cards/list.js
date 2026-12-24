// "Where cards are made": one list of everything that can have a card, each row with its template and its switch.
// Content comes from the document types (cardTypes, typeTemplates), lists and app pages from the websites (cardPages).
import { createElement as h, Fragment, useState } from 'react'
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, Link, Switch, cn, icons, useProject } from '@separecms/studio'
import { cardApplies } from '../lib/applies.js'
import { SetInCode, TemplateSelect, isObj, pageDetail, pageTitle, plural } from './shared.js'

const { appliesTo, withTypes } = cardApplies
const list = (v) => (Array.isArray(v) ? v.filter(isObj) : [])

/** The rows with the unsaved settings, by the rules the server runs, and what a change of a row writes. */
export function useRows(o, cards) {
  const { schema, project } = useProject()
  const types = schema?.types ?? [], settings = project.settings ?? {}
  const cardTypes = cards.value('cardTypes'), typeTemplates = list(cards.value('typeTemplates')), cardPages = list(cards.value('cardPages'))
  const template = cards.value('template') || 'standard'
  const names = new Set((o?.templates ?? []).map((t) => t.name))
  const titleOf = (name) => o?.templates?.find((t) => t.name === name)?.title ?? name
  const defaultName = names.has(template) ? template : 'standard'
  const typeRows = (o?.types ?? []).map((t) => {
    const fixed = t.source === 'private' || t.source === 'code'
    // What the type gets while nobody chose a template for it: the one of its schema, else the project's default.
    const inSchema = t.template?.schema ?? null
    const chosen = typeTemplates.find((r) => r.type === t.type)?.template || null
    return {
      ...t, on: fixed ? t.covered : appliesTo(types.find((x) => x.name === t.type), { options: { cardTypes }, settings }).on, inSchema, chosen,
      lost: !!chosen && !names.has(chosen), shows: chosen && names.has(chosen) ? chosen : inSchema ?? defaultName,
    }
  })
  const pageRows = (o?.pages ?? []).map((p) => { const row = cardPages.find((x) => x.page === p.page); return { ...p, on: !!row, chosen: row?.template || null, lost: !!row?.template && !names.has(row.template), shows: row?.template && names.has(row.template) ? row.template : defaultName } })
  const orNull = (l) => (l.length ? l : null)
  return {
    typeRows, pageRows, template, defaultTitle: titleOf(defaultName), titleOf,
    setDefault: (v) => cards.set('template', v),
    setTypeOn: (t, on) => { const next = withTypes({ cardTypes }, types, { [t.type]: on === t.hasUrl ? null : on }, { settings }); cards.set('cardTypes', next.on.length || next.off.length ? next : null) },
    setTypeTemplate: (type, v) => { const rest = typeTemplates.filter((r) => r.type !== type), own = typeRows.find((t) => t.type === type)?.inSchema; cards.set('typeTemplates', orNull(v === 'default' || v === own ? rest : [...rest, { type, template: v }])) },
    setPageOn: (page, on) => cards.set('cardPages', orNull(on ? [...cardPages, { page }] : cardPages.filter((r) => r.page !== page))),
    setPageTemplate: (page, v) => cards.set('cardPages', cardPages.map((r) => (r.page === page ? { page, ...(v === 'default' ? {} : { template: v }) } : r))),
  }
}

function Row({ title, detail, badge, current, onShow, control, on, testId }) {
  return h('li', { className: cn('grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2.5', current && '-mx-2 rounded-md bg-accent/50 px-2'), 'data-testid': testId, 'data-on': on ? 'true' : 'false' },
    h('div', { className: 'min-w-0' },
      h('div', { className: 'flex min-w-0 items-center gap-2' },
        onShow ? h('button', { type: 'button', onClick: onShow, 'aria-pressed': !!current, title: 'Show in the preview', className: 'min-w-0 truncate rounded-sm text-left text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60' }, title) : h('span', { className: 'min-w-0 truncate text-sm font-medium' }, title),
        badge),
      detail ? h('p', { className: 'text-xs text-muted-foreground' }, detail) : null),
    h('div', { className: 'flex shrink-0 items-center gap-3' }, control))
}

const GroupTitle = ({ children, hint }) => h('div', { className: 'border-b pb-1.5' }, h('h3', { className: 'text-xs font-semibold text-muted-foreground' }, children), hint ? h('p', { className: 'text-xs text-muted-foreground' }, hint) : null)
const NoCards = () => h('span', { className: 'w-48 text-sm text-muted-foreground' }, 'No cards')

export function WhereCard({ overview: o, rows, target, onShow, onNew, openTemplates, site }) {
  const { can, to } = useProject()
  const admin = can('admin')
  const [more, setMore] = useState(false)
  const { typeRows, pageRows, defaultTitle } = rows
  const open = typeRows.filter((t) => t.source !== 'private')
  const main = open.filter((t) => t.hasUrl || t.on)
  const rest = open.filter((t) => !t.hasUrl && !t.on)
  const hidden = typeRows.length - open.length
  const languages = h(Link, { to: to('settings', 'languages'), className: 'text-foreground underline underline-offset-2' }, 'Languages & URLs')
  const select = (row, name, set, forWhat) => h(TemplateSelect, {
    value: row.chosen ?? 'default', onChange: set, templates: o.templates, defaultTitle: row.inSchema ? rows.titleOf(row.inSchema) : defaultTitle, defaultLabel: row.inSchema ? 'From the schema' : 'Default', disabled: !admin, name: `Template of ${name}`, onNew: admin ? () => onNew(forWhat) : null,
  })
  const deleted = (row) => (row.lost ? h('span', { className: 'text-destructive' }, `Its template “${row.chosen}” is gone, so ${row.inSchema ? 'the one of the schema' : 'the default'} is used. `) : null)
  const typeRow = (t) => h(Row, {
    key: t.type, title: t.title, testId: `og-type-${t.type}`, on: t.on, current: target?.type === t.type && !target?.page, onShow: t.on ? () => onShow({ type: t.type }) : null,
    badge: t.source === 'code' ? h(SetInCode, { on: t.on }) : null,
    detail: t.on ? h(Fragment, null, deleted(t), t.covered ? (t.pages ? `${plural(t.pages, 'published page')}` : 'No published page yet') : 'Turned on, not saved yet', t.hasUrl ? '' : '. Links to them have no address yet')
      : !t.hasUrl ? null : t.covered ? 'Turned off, not saved yet' : t.reason === 'off_in_code' ? 'Turned off in the schema' : 'Turned off',
    control: h(Fragment, null,
      !t.on ? h(NoCards) : select(t, t.title, (v) => { rows.setTypeTemplate(t.type, v); onShow({ type: t.type }) }, t.type),
      h(Switch, { checked: t.on, disabled: !admin || t.source === 'code', 'aria-label': `Cards for ${t.title}`, onCheckedChange: (v) => { rows.setTypeOn(t, v); if (v) onShow({ type: t.type }) } })),
  })
  const pageRow = (p) => {
    const title = pageTitle(p)
    const at = { page: p.page, title }
    return h(Row, {
      key: p.page, title, testId: `og-page-${p.page}`, on: p.on, current: target?.page === p.page, onShow: p.on ? () => onShow(at) : null,
      detail: h(Fragment, null, deleted(p), pageDetail(p)),
      control: h(Fragment, null,
        p.on ? select(p, title, (v) => { rows.setPageTemplate(p.page, v); onShow(at) }, null) : h(NoCards),
        h(Switch, { checked: p.on, disabled: !admin, 'aria-label': `Card for ${title}`, onCheckedChange: (v) => { rows.setPageOn(p.page, v); if (v) onShow(at) } })),
    })
  }
  return h(Card, { role: 'region', 'aria-labelledby': 'og-where-title', 'data-testid': 'og-where' },
    h(CardHeader, { className: 'flex flex-row flex-wrap items-start justify-between gap-3' },
      h('div', { className: 'min-w-0 flex-1 space-y-1.5' },
        h(CardTitle, { id: 'og-where-title', className: 'text-base' }, 'Where cards are made'),
        h(CardDescription, null, `Every page here gets a card in each of its languages, unless it has a share image of its own.${site ? ' This list is the same for every website.' : ''}`)),
      h(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: openTemplates, 'data-testid': 'og-open-templates' }, 'Templates')),
    h(CardContent, { className: 'gap-6' },
      h('div', { className: 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-lg border bg-muted/20 px-3 py-2.5' },
        h('div', { className: 'min-w-0' }, h('label', { htmlFor: 'og-default-template', className: 'text-sm font-medium' }, 'Default template'), h('p', { className: 'text-xs text-muted-foreground' }, 'For every row that does not name another one.')),
        h(TemplateSelect, { id: 'og-default-template', name: 'Default template', value: rows.template, onChange: rows.setDefault, templates: o.templates, disabled: !admin, onNew: admin ? () => onNew('default') : null })),
      h('section', { 'aria-label': 'Content' }, h(GroupTitle, null, 'Content'),
        main.length ? h('ul', { className: 'divide-y' }, main.map(typeRow))
          : h(EmptyState, { icon: icons.FileText, title: 'No page can have a card yet', size: 'compact', className: 'py-6' }, admin ? h(Fragment, null, 'Cards are for pages with an address. Give a document type one in ', languages, '.') : 'Cards are for pages with an address. An admin sets the addresses.'),
        rest.length ? h('div', { className: 'border-t pt-2' },
          h(Button, { type: 'button', variant: 'ghost', size: 'sm', className: '-ml-2 text-muted-foreground', 'aria-expanded': more, onClick: () => setMore(!more), 'data-testid': 'og-more-types' }, h(more ? icons.ChevronDown : icons.ChevronRight, { 'aria-hidden': true }), `${plural(rest.length, 'type')} without an address`),
          more ? h(Fragment, null, h('p', { className: 'pb-1 text-xs text-muted-foreground' }, 'Nobody can share a page without an address. Give a type one in ', languages, '. Turn a row on only when your website builds the addresses itself.'),
            h('ul', { className: 'divide-y' }, rest.map(typeRow))) : null) : null),
      pageRows.length ? h('section', { 'aria-label': 'Lists and app pages' }, h(GroupTitle, { hint: 'Pages without a document. They have no card until you turn it on.' }, 'Lists and app pages'), h('ul', { className: 'divide-y' }, pageRows.map(pageRow))) : null,
      hidden ? h('p', { className: 'text-xs text-muted-foreground' }, `${plural(hidden, 'private type')} never ${hidden === 1 ? 'gets' : 'get'} cards.`) : null))
}

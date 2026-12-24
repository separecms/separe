// The preview of the Share images page: a real page as its card, with every unsaved change; or the same page drawn with
// every template. The page is found by its words, so it can be any of thousands.
import { createElement as h, Fragment, useEffect, useRef, useState } from 'react'
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorState, Input, Popover, PopoverContent, PopoverTrigger, SettingsChoices, Skeleton, cn, icons, useProject, useQuery } from '@separecms/studio'
import { CardImage, NAME, TemplateSketch, findPages, pageTitle, previewSrc, useDebounced, useLatestPages, useOneByOne } from './shared.js'

/** Choose the page to look at: the latest ones, the pages that are no document, or a search. */
export function PagePicker({ value, onChange, types, pages = [], typeTitle, label = 'Page to look at', className }) {
  const { pid, ds } = useProject()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 250)
  const latest = useLatestPages(types)
  const found = useQuery({ queryKey: ['plugin', NAME, pid, ds, 'find-page', types.join(','), q], queryFn: () => findPages({ pid, ds, types, q }), enabled: open && q.length > 1 && types.length > 0 })
  const list = useRef(null)
  const searching = q.length > 1
  const docs = (searching ? found.data : latest.data) ?? []
  const special = pages.map((p) => ({ page: p.page, title: pageTitle(p), detail: 'List or app page' })).filter((p) => !searching || p.title.toLowerCase().includes(q.toLowerCase()))
  const rows = [...special, ...docs.map((d) => ({ id: d.id, type: d.type, title: d.title, detail: typeTitle(d.type) }))]
  const pick = (r) => { onChange(r); setOpen(false); setText('') }
  // Enter takes the first page of what is typed, not of what was on the list a moment ago.
  const [entered, setEntered] = useState(false)
  const settled = text.trim() === q && !(searching ? found.isLoading : latest.isLoading)
  useEffect(() => { if (entered && settled) { setEntered(false); if (rows[0]) pick(rows[0]) } }, [entered, settled]) // eslint-disable-line react-hooks/exhaustive-deps
  const move = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = [...(list.current?.querySelectorAll('[role=option]') ?? [])], i = items.indexOf(document.activeElement)
    e.preventDefault()
    if (e.key === 'ArrowUp' && i <= 0) list.current?.parentElement?.querySelector('input')?.focus()
    else items[e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : i - 1]?.focus()
  }
  const same = (r) => (r.page ? r.page === value?.page : r.id === value?.id)
  return h(Popover, { open, onOpenChange: setOpen },
    h(PopoverTrigger, { asChild: true }, h(Button, { type: 'button', variant: 'outline', role: 'combobox', 'aria-expanded': open, 'aria-label': `${label}: ${value?.title ?? 'none'}`, title: value?.title, className: cn('h-9 w-full min-w-0 justify-between font-normal', className), 'data-testid': 'og-preview-doc' },
      h('span', { className: 'min-w-0 truncate' }, value?.title ?? 'Choose a page', value?.type ? h('span', { className: 'text-muted-foreground' }, ` ${typeTitle(value.type)}`) : null), h(icons.ChevronDown, { className: 'size-4 shrink-0 text-muted-foreground', 'aria-hidden': true }))),
    h(PopoverContent, { align: 'start', className: 'w-(--radix-popover-trigger-width) min-w-80 p-0', onKeyDown: move },
      h('div', { className: 'border-b p-2' }, h(Input, { value: text, autoFocus: true, placeholder: 'Search pages', 'aria-label': 'Search pages', className: 'h-8', onChange: (e) => { setText(e.target.value); setEntered(false) }, onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); setEntered(true) } } })),
      h('div', { ref: list, role: 'listbox', 'aria-label': 'Pages', className: 'max-h-72 overflow-y-auto p-1' },
        (searching ? found.isLoading : latest.isLoading) ? h('div', { className: 'space-y-1 p-1' }, [0, 1, 2].map((i) => h(Skeleton, { key: i, className: 'h-8' })))
          : (searching && found.error) ? h('p', { className: 'px-2 py-4 text-center text-sm text-muted-foreground', role: 'alert' }, 'The search did not answer. Try again.')
            : !rows.length ? h('p', { className: 'px-2 py-4 text-center text-sm text-muted-foreground' }, searching ? `Nothing matches “${q}”` : 'No pages yet')
              : rows.map((r) => h('button', { key: r.page ?? r.id, type: 'button', role: 'option', 'aria-selected': same(r), disabled: !settled /* the list is about to change under the pointer */, onClick: () => pick(r), className: 'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent' },
                h('span', { className: 'min-w-0 flex-1 truncate' }, r.title), h('span', { className: 'shrink-0 text-xs text-muted-foreground' }, r.detail), h(icons.Check, { className: cn('size-4 shrink-0', !same(r) && 'invisible'), 'aria-hidden': true }))))))
}

/** The same page with every template, one drawing after the other. A click takes one; `why` says why there is no click. */
function AllTemplates({ templates, src, current, onPick, canPick, why, name, onNew }) {
  const [n, next] = useOneByOne(src(''))
  return h(Fragment, null, h('p', { className: 'text-sm text-muted-foreground', 'data-testid': 'og-all-hint' }, canPick ? `Click a template to use it for ${name}.` : why), h('ul', { className: 'grid grid-cols-2 gap-3', 'data-testid': 'og-all-templates' }, templates.map((t, i) => h('li', { key: t.name, className: 'min-w-0' },
    h('button', { type: 'button', disabled: !canPick, 'aria-pressed': t.name === current, onClick: () => onPick(t.name), title: canPick ? `Use ${t.title} for ${name}` : undefined,
      className: cn('w-full min-w-0 space-y-1 rounded-lg p-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 enabled:hover:bg-accent', t.name === current && 'ring-2 ring-primary') },
    i < n ? h(CardImage, { src: src(t.name), alt: '', onSettled: () => next(i), testId: `og-try-${t.name}`, className: 'rounded-md' }) : h(TemplateSketch, { template: t, className: 'h-auto w-full rounded-md' }),
    h('span', { className: 'flex min-w-0 items-center gap-1 px-0.5 text-xs font-medium' }, h('span', { className: 'min-w-0 truncate' }, t.title), t.name === current ? h('span', { className: 'shrink-0 text-muted-foreground' }, '(in use)') : null)))),
    canPick && onNew ? h('li', { key: '+new', className: 'min-w-0 p-1' }, h('button', { type: 'button', onClick: onNew, 'data-testid': 'og-try-new', className: 'flex aspect-[1200/630] w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60' }, h(icons.Plus, { className: 'size-4', 'aria-hidden': true }), 'New template…')) : null))
}

/** `target`: { id, type, title } | { page, title } | null; `row`: the row of the list it belongs to. */
export function PreviewCard({ overview: o, cards, rows, target, setTarget, site, latest, onRedraw, onNew }) {
  const { pid, ds, can } = useProject()
  const admin = can('admin')
  const [view, setView] = useState('card')
  const unsaved = useDebounced(cards.unsaved, 400)
  const types = rows.typeRows.filter((t) => t.on).map((t) => t.type)
  const pages = rows.pageRows.filter((p) => p.on)
  const typeTitle = (type) => o.types.find((t) => t.type === type)?.title ?? type
  const row = !target ? null : target.page ? rows.pageRows.find((p) => p.page === target.page) : rows.typeRows.find((t) => t.type === target.type)
  const name = target?.page ? target.title : target ? typeTitle(target.type) : ''
  const src = (template) => previewSrc({ pid, ds, target, template, settings: unsaved, site })
  const use = (t) => (target.page ? rows.setPageTemplate(target.page, t) : rows.setTypeTemplate(target.type, t))
  const chosen = !!row?.chosen && !row.lost
  const from = !row ? '' : chosen ? `set for ${name}` : row.inSchema ? 'from the schema' : 'the default'
  const body = () => {
    if (!types.length && !pages.length) return h(EmptyState, { icon: icons.Image, title: 'No page gets a card', variant: 'card', size: 'compact', className: 'py-10' }, 'Turn a row of the list on to see its card.')
    if (!target && latest.isLoading) return h(Skeleton, { className: 'aspect-[1200/630] w-full' })
    if (!target && latest.error) return h(ErrorState, { error: latest.error, onRetry: () => latest.refetch() })
    if (!target) return h(EmptyState, { icon: icons.FileText, title: 'No pages yet', variant: 'card', size: 'compact', className: 'py-10' }, `Create one of ${typeTitle(types[0])} to see its card.`)
    if (target.empty) return h(EmptyState, { icon: icons.FileText, title: `${name} has no page yet`, variant: 'card', size: 'compact', className: 'py-10' }, 'Create one to see its card.')
    if (view === 'all') return h(AllTemplates, { templates: o.templates, src, current: row?.shows, name, canPick: admin && !!row?.on, why: !admin ? 'An admin of this project chooses the template.' : `Turn on cards for ${name} to choose one.`, onPick: use, onNew: target.page ? null : () => onNew(target.type) })
    return h(CardImage, { src: src(''), alt: `The card of ${target.title}` })
  }
  return h(Card, { role: 'region', 'aria-labelledby': 'og-preview-title', 'data-testid': 'og-preview' },
    h(CardHeader, { className: 'flex flex-row flex-wrap items-center justify-between gap-3' },
      h(CardTitle, { id: 'og-preview-title', className: 'text-base' }, 'Preview'),
      h(SettingsChoices, { label: 'Preview', layout: 'segmented', choices: [{ value: 'card', title: 'Card' }, { value: 'all', title: 'All templates' }], value: view, onChange: (v) => setView(v ?? 'card') })),
    h(CardContent, { className: 'gap-3' },
      types.length || pages.length ? h(PagePicker, { value: target, onChange: setTarget, types, pages, typeTitle }) : null,
      body(),
      target && !target.empty && row ? h('div', { className: 'flex items-start justify-between gap-3' }, h('p', { className: 'min-w-0 text-xs text-muted-foreground', 'data-testid': 'og-preview-meta' },
        row.on ? `Template: ${rows.titleOf(row.shows)}, ${from}.` : `${name} gets no card. This is how one would look.`, cards.dirty ? h('span', { className: 'text-foreground' }, ' With your unsaved changes.') : null),
        !admin || !row.on ? null : view !== 'all' ? h(Button, { type: 'button', variant: 'link', size: 'sm', className: 'h-auto shrink-0 p-0 text-xs', onClick: () => setView('all') }, 'Change template')
          : chosen ? h(Button, { type: 'button', variant: 'link', size: 'sm', className: 'h-auto shrink-0 p-0 text-xs', onClick: () => use('default') }, row.inSchema ? 'Use the one from the schema' : 'Use the default') : null) : null,
      can('content:publish') ? h('div', { className: 'flex items-center justify-between gap-3 border-t pt-3' },
        h('p', { className: 'text-xs text-muted-foreground' }, 'A network shows an old picture?'),
        h(Button, { type: 'button', variant: 'outline', size: 'sm', onClick: onRedraw }, 'Redraw…')) : null))
}

/** The page the preview starts with, and what a click on a row of the list shows: the latest page of its type. */
export function usePreviewTarget(types, pages, latest) {
  const { pid, ds } = useProject()
  const [target, setTarget] = useState(null)
  const [wanted, setWanted] = useState(null)
  const ofType = useLatestPages(wanted ? [wanted] : [], 1)
  useEffect(() => { setTarget(null) }, [pid, ds])
  useEffect(() => { if (!target && !wanted && latest.data?.length) setTarget(latest.data[0]) }, [latest.data, target, wanted])
  useEffect(() => { if (!target && !wanted && latest.data && !latest.data.length && pages.length) setTarget({ page: pages[0].page, title: pageTitle(pages[0]) }) }, [latest.data, pages, target, wanted])
  useEffect(() => { if (wanted && ofType.data) { setTarget(ofType.data[0] ?? { type: wanted, empty: true, title: '' }); setWanted(null) } }, [wanted, ofType.data])
  const show = (x) => {
    if (x.page) return setTarget({ page: x.page, title: x.title })
    if (target?.type === x.type && !target.empty) return
    const known = latest.data?.find((d) => d.type === x.type)
    if (known) setTarget(known); else setWanted(x.type)
  }
  return [target, setTarget, show]
}

// The templates of a project: the ones made here (change, duplicate, delete), the built-in ones and the ones of the
// schema, each drawn with a real page; and the first step of a new one, the choice of what it starts from.
import { createElement as h, useEffect, useState } from 'react'
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu,
  DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, Skeleton, describeError, icons, toast, usePluginApi, useProject, useQuery, useQueryClient,
} from '@separecms/studio'
import { CardImage, NAME, SOURCES, TemplateSketch, layoutOf, overviewKey, plural, previewSrc, usedByWords, useOneByOne } from './shared.js'

/** Which layout a new template starts from. */
export function NewTemplateDialog({ open, onOpenChange, templates, onStart, forTitle }) {
  const from = templates.filter((t) => layoutOf(t))
  return h(Dialog, { open, onOpenChange },
    h(DialogContent, { className: 'max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl', 'data-testid': 'og-new-template' },
      h(DialogHeader, null, h(DialogTitle, null, forTitle ? `New template for ${forTitle}` : 'New template'),
        h(DialogDescription, null, 'Choose the one that comes closest. You change its picture, its colour and every block in the next step.')),
      h('ul', { className: 'grid grid-cols-2 gap-3 sm:grid-cols-3' }, from.map((t) => h('li', { key: t.name, className: 'min-w-0' },
        h('button', { type: 'button', onClick: () => onStart(t.name), 'data-testid': `og-start-${t.name}`, className: 'w-full min-w-0 space-y-2 rounded-lg border p-2 text-left outline-none hover:border-primary hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60' },
          h(TemplateSketch, { template: t, className: 'h-auto w-full' }),
          h('span', { className: 'block truncate px-0.5 text-sm font-medium' }, t.title)))))))
}

/** Deleting says who uses the template before it asks. */
function DeleteDialog({ template: t, types, onClose, defaultTitle }) {
  const { pid } = useProject()
  const cards = usePluginApi(NAME)
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const path = `/cards/templates/${encodeURIComponent(t.name)}?revision=${t.revision}`
  const dry = useQuery({ queryKey: ['plugin', NAME, pid, 'delete-template', t.name, t.revision], queryFn: () => cards.del(`${path}&dryRun=1`), retry: false })
  // Changed by somebody else since the list was read: read it again, and the dialog follows.
  useEffect(() => { if (dry.error?.code === 'seo_template_changed') qc.invalidateQueries({ queryKey: overviewKey(pid) }) }, [dry.error]) // eslint-disable-line react-hooks/exhaustive-deps
  const used = dry.data?.usedBy
  const fromSchema = (used?.types ?? []).some((u) => types.find((x) => x.type === u.type)?.template?.schema)
  const names = used ? usedByWords({ usedBy: used }) : ''
  const problem = dry.error ? describeError(dry.error) : null
  const remove = async () => {
    setBusy(true)
    try { await cards.del(path); await qc.invalidateQueries({ queryKey: overviewKey(pid) }); toast.success(`${t.title} deleted`); onClose() }
    catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }); qc.invalidateQueries({ queryKey: overviewKey(pid) }) } finally { setBusy(false) }
  }
  return h(Dialog, { open: true, onOpenChange: (v) => { if (!v && !busy) onClose() } },
    h(DialogContent, { 'data-testid': 'og-delete-template' },
      h(DialogHeader, null, h(DialogTitle, null, `Delete ${t.title}?`),
        h(DialogDescription, null, 'A deleted template cannot be brought back here. A project snapshot has it, if you made one.')),
      problem ? h(Alert, { variant: 'destructive' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, problem.title), problem.description ? h(AlertDescription, null, problem.description) : null)
        : dry.isLoading ? h(Skeleton, { className: 'h-5 w-60' })
          : h('p', { className: 'text-sm' }, names ? `Used by ${names}. ${dry.data.pages ? `${plural(dry.data.pages, 'published page')} ${dry.data.pages === 1 ? 'gets' : 'get'} ` : 'Their cards get '}${used.isDefault ? 'Standard' : fromSchema ? 'the template of their schema or the default' : `the default template (${defaultTitle})`} at once.` : 'Nothing uses it.'),
      h(DialogFooter, null,
        h(Button, { type: 'button', variant: 'ghost', disabled: busy, onClick: onClose }, 'Cancel'),
        h(Button, { type: 'button', variant: 'destructive', disabled: busy || !dry.data, onClick: remove }, busy ? h(icons.Loader2, { className: 'animate-spin', 'aria-hidden': true }) : null, 'Delete template'))))
}

export function TemplatesView({ overview: o, target, openTemplate, startFrom, onNew, defaultTitle }) {
  const { pid, ds, can } = useProject()
  const admin = can('admin')
  const [deleting, setDeleting] = useState(null)
  const current = deleting && o.templates.find((t) => t.name === deleting.name && t.source === 'studio') // as it is stored now
  const page = target && !target.empty ? target : null
  const order = SOURCES.flatMap(([source]) => o.templates.filter((t) => t.source === source))
  const [n, next] = useOneByOne(page ? page.id ?? page.page : '')
  const card = (t) => {
    const used = usedByWords(t, o.pages)
    const at = order.indexOf(t)
    const picture = page && at < n ? h(CardImage, { src: previewSrc({ pid, ds, target: page, template: t.name, bust: t.revision }), alt: `${t.title}, drawn with ${page.title}`, onSettled: () => next(at), testId: `og-template-${t.name}-card` })
      : h(TemplateSketch, { template: t, className: 'h-auto w-full rounded-lg' })
    const mine = t.source === 'studio'
    return h('li', { key: t.name, className: 'flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3', 'data-testid': `og-template-${t.name}` },
      mine && admin ? h('button', { type: 'button', onClick: () => openTemplate(t.name), 'aria-label': `Change ${t.title}`, className: 'rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/60' }, picture) : picture,
      h('div', { className: 'flex min-w-0 flex-1 items-start justify-between gap-2 px-1' },
        h('div', { className: 'min-w-0 space-y-0.5' },
          h('h3', { className: 'truncate text-sm font-medium' }, t.title),
          h('p', { className: 'text-xs text-muted-foreground' }, used ? `Used by ${used}${t.usedBy.count ? `, ${plural(t.usedBy.count, 'page')}` : ''}` : 'Not used'),
          t.source === 'code' ? h('p', { className: 'text-xs text-muted-foreground' }, `Defined with the type ${o.types.find((x) => x.type === t.type)?.title ?? t.type}. A developer changes it in the schema.`) : null),
        admin && t.source !== 'code' ? h('div', { className: 'flex shrink-0 items-center gap-1' },
          h(Button, { type: 'button', variant: 'outline', size: 'sm', 'aria-label': mine ? `Change ${t.title}` : `Make a copy of ${t.title}`, onClick: () => (mine ? openTemplate(t.name) : startFrom(t.name)) }, mine ? 'Change' : 'Make a copy'),
          mine ? h(DropdownMenu, null,
            h(DropdownMenuTrigger, { asChild: true }, h(Button, { type: 'button', variant: 'ghost', size: 'icon-sm', 'aria-label': `More for ${t.title}` }, h(icons.MoreHorizontal))),
            h(DropdownMenuContent, { align: 'end' },
              h(DropdownMenuItem, { onSelect: () => startFrom(t.name) }, h(icons.Copy, { 'aria-hidden': true }), 'Duplicate'),
              h(DropdownMenuItem, { variant: 'destructive', onSelect: () => setDeleting(t) }, h(icons.Trash2, { 'aria-hidden': true }), 'Delete…'))) : null) : null))
  }
  return h('div', { className: 'space-y-8', 'data-testid': 'og-templates' },
    SOURCES.map(([source, title]) => {
      const list = o.templates.filter((t) => t.source === source)
      if (!list.length && source !== 'studio') return null
      return h('section', { key: source, 'aria-label': title, className: 'space-y-3' },
        h('h2', { className: 'flex items-center gap-2 text-sm font-semibold' }, title, list.length ? h(Badge, { variant: 'secondary', className: 'font-normal tabular-nums' }, list.length) : null),
        list.length ? h('ul', { className: 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3' }, list.map(card))
          : h(EmptyState, { icon: icons.Image, title: 'No template of your own yet', variant: 'card', action: admin ? h(Button, { type: 'button', size: 'sm', onClick: onNew }, h(icons.Plus, { 'aria-hidden': true }), 'New template') : null },
            admin ? 'Make one from blocks: a title, a picture, a price or any other field of the page.' : 'An admin of the project can make one.'))
    }),
    current ? h(DeleteDialog, { key: current.revision, template: current, types: o.types, onClose: () => setDeleting(null), defaultTitle }) : null)
}

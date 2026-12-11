// TES-482 (N1): the templates of a type: browse them with a full preview, use one, edit it (it opens like any page,
// marked "Template"), make it the type's default, duplicate or delete it, or start a new one. Keyboard: the list is a
// listbox (↑↓ move, Home/End, Enter uses the selected template); the actions are ordinary buttons. At phone width the
// preview sits under the list.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router'
import { Copy, LayoutTemplate, Loader2, Pencil, Plus, Search, Star, StarOff, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { PLACEHOLDER_LABELS, useTemplates, type TemplateSummary } from '@/lib/templates'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { TemplateIcon, TemplatePreview } from './preview'
import { useTemplateActions } from './NewButton'
import { unitOf } from '@/lib/schema'

/** TES-482: the open view, whose New may use its own template (a change of the view, saved like its other settings). */
export interface ViewTemplateControl { name: string; template: string | null; set: (template: string | null) => void }

export function TemplatesDialog({ typeDef, open, onOpenChange, select, onUse, onCreated, hrefFor, preferred, view }: {
  typeDef: TypeDef; open: boolean; onOpenChange: (open: boolean) => void
  /** The template to select when it opens. */
  select?: string
  onUse: (t: TemplateSummary) => Promise<void>
  /** A new template was created (open it). */
  onCreated: (id: string) => void
  hrefFor: (id: string) => string
  /** The open view's own template, when it names one. */
  preferred?: string | null
  view?: ViewTemplateControl
}) {
  const p = useProject()
  const navigate = useNavigate()
  const q = useTemplates(p, typeDef.name, open)
  const actions = useTemplateActions(typeDef)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const all = q.data?.templates ?? []
  const typeDefault = q.data?.defaults[typeDef.name] ?? null
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase()
    return s ? all.filter((t) => `${t.title} ${t.description ?? ''}`.toLowerCase().includes(s)) : all
  }, [all, search])
  useEffect(() => { if (open) { setSearch(''); setPicked(select ?? null) } }, [open, select])
  const current = shown.find((t) => t.id === picked) ?? shown[0] ?? null
  const unit = unitOf(typeDef)
  const typeTitle = typeDef.title ?? typeDef.name

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what)
    try { await fn() } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!shown.length) return
    const i = Math.max(0, shown.findIndex((t) => t.id === current?.id))
    const to = e.key === 'ArrowDown' ? Math.min(shown.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? shown.length - 1 : -1
    if (to >= 0) {
      e.preventDefault()
      setPicked(shown[to].id)
      listRef.current?.querySelector<HTMLElement>(`[data-index="${to}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && current) { e.preventDefault(); run('use', () => onUse(current)) }
  }
  const remove = (t: TemplateSummary) => run('delete', async () => {
    const ok = await confirmDialog({ title: `Delete the template “${t.title}”?`, confirmLabel: 'Delete template', destructive: true,
      description: t.pages > 1 ? `Its ${t.pages - 1} child page${t.pages === 2 ? '' : 's'} go too. Pages created from it stay as they are. It goes to the Trash.` : 'Pages created from it stay as they are. It goes to the Trash.' })
    if (!ok) return
    // Child pages first is not needed: one transaction deletes the template with every page below it.
    await p.papi.actions(p.ds, [...t.pageIds].reverse().map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })))
    toast.success('Template deleted')
    if (picked === t.id) setPicked(null)
    await actions.refresh()
  })
  const duplicate = (t: TemplateSummary) => run('duplicate', async () => {
    const r = await p.papi.actions(p.ds, [{ actionType: 'separe.action.document.duplicate', publishedId: t.id }])
    const id = (r.results.find((x) => x.operation === 'create')?.id ?? '').replace(/^drafts\./, '')
    await actions.refresh()
    setPicked(id || null)
    toast.success('Template duplicated')
  })
  const toggleDefault = (t: TemplateSummary) => run('default', async () => {
    const next = typeDefault === t.id ? null : t.id
    await actions.setDefault(next)
    toast.success(next ? `New ${unit}s of ${typeTitle} start from “${t.title}”` : `New ${unit}s of ${typeTitle} start blank`)
  })
  const edit = (t: TemplateSummary) => { onOpenChange(false); navigate(hrefFor(t.id)) }
  const createNew = () => run('new', async () => onCreated(await actions.createBlank()))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 p-0 sm:max-w-3xl" data-testid="templates-dialog">
        <DialogHeader className="border-b px-5 pt-5 pb-4">
          <DialogTitle className="flex items-center gap-2"><LayoutTemplate className="size-4 text-muted-foreground" />Templates · {typeTitle}</DialogTitle>
          <DialogDescription>A {unit} created from a template starts as a copy of it{typeDef.tree ? ', child pages included' : ''}. Templates are private: they never appear on the website, in lists or in search.</DialogDescription>
        </DialogHeader>
        {q.error ? <ErrorState size="compact" className="m-5" error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5 sm:grid-cols-[15rem_minmax(0,1fr)]" aria-busy="true">
              <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9" />)}</div>
              <div className="space-y-3"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-20" /></div>
            </div>
          ) : !all.length ? (
            <EmptyState className="m-5" icon={LayoutTemplate} title={`No ${typeTitle} templates yet`}
              action={<Button size="sm" onClick={createNew} disabled={!!busy} data-testid="templates-empty-new">{busy === 'new' ? <Loader2 className="animate-spin" /> : <Plus />}New template</Button>}>
              Start one here, or open a {unit} and choose <span className="font-medium text-foreground">Save as template</span> in its menu. Placeholders such as @today and @me fill in when a {unit} is created.
            </EmptyState>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-x-hidden overflow-y-auto sm:grid-cols-[15rem_minmax(0,1fr)] sm:overflow-hidden" data-testid="templates-body">
              <div className="flex min-h-0 min-w-0 flex-col border-b sm:border-r sm:border-b-0">
                {all.length > 6 && (
                  <div className="relative border-b p-2">
                    <Search className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a template…" aria-label="Find a template" className="h-8 pl-8" />
                  </div>
                )}
                <div ref={listRef} role="listbox" tabIndex={0} aria-label={`${typeTitle} templates`} aria-activedescendant={current ? `tpl-${current.id}` : undefined} onKeyDown={onKey}
                  className="max-h-60 min-h-0 flex-1 overflow-y-auto p-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:max-h-none" data-testid="templates-list">
                  {shown.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">Nothing matches “{search.trim()}”.</p>}
                  {shown.map((t, i) => (
                    <div key={t.id} id={`tpl-${t.id}`} role="option" aria-selected={t.id === current?.id} data-index={i} data-template={t.id} onClick={() => setPicked(t.id)} onDoubleClick={() => run('use', () => onUse(t))}
                      className={cn('flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm', t.id === current?.id ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50')}>
                      <TemplateIcon t={t} className="mt-px" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5"><span className="truncate font-medium">{t.title}</span>{t.id === typeDefault && <Star className="size-3 shrink-0 fill-current text-amber-500" aria-label="Default" />}</span>
                        {t.description && <span className="block truncate text-xs text-muted-foreground">{t.description}</span>}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="border-t p-1.5">
                  <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={createNew} disabled={!!busy} data-testid="templates-new">{busy === 'new' ? <Loader2 className="animate-spin" /> : <Plus />}New template</Button>
                </div>
              </div>
              {current && (
                <div className="flex min-h-0 min-w-0 flex-col">
                  <div className="min-h-0 flex-1 overflow-y-auto p-5">
                    <TemplatePreview t={current} />
                    <div className="mt-4 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                      {current.id === typeDefault && <span className="inline-flex h-5 items-center gap-1 rounded-md bg-amber-500/10 px-1.5 font-medium text-amber-700 dark:text-amber-300"><Star className="size-3 fill-current" />Default for {typeTitle}</span>}
                      {(view?.template ?? preferred) === current.id && <span className="inline-flex h-5 items-center rounded-md bg-muted px-1.5 font-medium">This view's template</span>}
                      {current.status !== 'published' && <span className="inline-flex h-5 items-center rounded-md bg-muted px-1.5">Unpublished changes</span>}
                    </div>
                    {current.placeholders.length > 0 && (
                      <p className="mt-3 text-xs text-muted-foreground">Filled in on use: {current.placeholders.map((x) => `${x} (${PLACEHOLDER_LABELS[x] ?? x})`).join(', ')}.</p>
                    )}
                  </div>
                  <DialogFooter className="flex-row flex-wrap items-center gap-1.5 border-t px-5 py-3 sm:justify-between">
                    <div className="flex min-w-0 flex-1 flex-wrap gap-0.5">
                      <Button variant="ghost" size="sm" onClick={() => edit(current)} data-testid="template-edit"><Pencil />Edit</Button>
                      <Button variant="ghost" size="sm" onClick={() => toggleDefault(current)} disabled={!!busy} data-testid="template-default" aria-pressed={current.id === typeDefault}>
                        {busy === 'default' ? <Loader2 className="animate-spin" /> : current.id === typeDefault ? <StarOff /> : <Star />}{current.id === typeDefault ? 'Remove default' : 'Make default'}
                      </Button>
                      {view && <Button variant="ghost" size="sm" onClick={() => { const next = view.template === current.id ? null : current.id; view.set(next); toast.info(next ? `“${view.name}” starts new ${unit}s from “${current.title}”` : `“${view.name}” uses the type's default again`, { description: 'Save the view to keep it.' }) }} data-testid="template-view">
                        <LayoutTemplate />{view.template === current.id ? 'Not for this view' : 'Use in this view'}
                      </Button>}
                      {current.pages === 1 && <Button variant="ghost" size="sm" onClick={() => duplicate(current)} disabled={!!busy} data-testid="template-duplicate"><Copy />Duplicate</Button>}
                      <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => remove(current)} disabled={!!busy} data-testid="template-delete"><Trash2 />Delete</Button>
                    </div>
                    <Button size="sm" className="ml-auto shrink-0" onClick={() => run('use', () => onUse(current))} disabled={!!busy} data-testid="template-use">{busy === 'use' ? <Loader2 className="animate-spin" /> : <LayoutTemplate />}Use template</Button>
                  </DialogFooter>
                </div>
              )}
            </div>
          )}
      </DialogContent>
    </Dialog>
  )
}

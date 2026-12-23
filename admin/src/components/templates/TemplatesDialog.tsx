// TES-482 (N1): the templates of a type, in the Studio's template gallery (components/app/TemplateGallery.tsx): a card
// each with Use, and its page with the full preview, where it is edited (it opens like any page, marked "Template"), made
// the type's default or the open view's, duplicated or deleted. New template starts one.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { Copy, LayoutTemplate, Loader2, Pencil, Plus, Star, StarOff, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { PLACEHOLDER_LABELS, useTemplates, type TemplateSummary } from '@/lib/templates'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { TemplateDetail, TemplateFact, TemplateGallery } from '@/components/app/TemplateGallery'
import { takeDown } from '@/components/reviews/Takedown'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TemplateIcon, TemplatePreview } from './preview'
import { useTemplateActions } from './NewButton'
import { unitOf } from '@/lib/schema'

/** TES-482: the open view, whose New may use its own template (a change of the view, saved like its other settings). */
export interface ViewTemplateControl { name: string; template: string | null; set: (template: string | null) => void }

export function TemplatesDialog({ typeDef, open, onOpenChange, select, onUse, onCreated, hrefFor, preferred, view }: {
  typeDef: TypeDef; open: boolean; onOpenChange: (open: boolean) => void
  /** The template it opens on. */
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
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const all = q.data?.templates ?? []
  const typeDefault = q.data?.defaults[typeDef.name] ?? null
  useEffect(() => { if (open) setPicked(select ?? null) }, [open, select])
  const current = all.find((t) => t.id === picked) ?? null
  const unit = unitOf(typeDef)
  const typeTitle = typeDef.title ?? typeDef.name

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what)
    try { await fn() } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const remove = (t: TemplateSummary) => run('delete', async () => {
    const ok = await confirmDialog({ title: `Delete the template “${t.title}”?`, confirmLabel: 'Delete template', destructive: true,
      description: t.pages > 1 ? `Its ${t.pages - 1} child page${t.pages === 2 ? '' : 's'} go too. Pages created from it stay as they are. It goes to the Trash.` : 'Pages created from it stay as they are. It goes to the Trash.' })
    if (!ok) return
    // Child pages first is not needed: one transaction deletes the template with every page below it.
    if (!(await takeDown(p, { title: t.title, run: (reviewException) => p.papi.actions(p.ds, [...t.pageIds].reverse().map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })), reviewException ? { reviewException } : {}) }))) return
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

  const useButton = (t: TemplateSummary, variant?: 'outline') => (
    <Button size="sm" variant={variant} onClick={() => run(`use:${t.id}`, () => onUse(t))} disabled={!!busy} data-testid="template-use">{busy === `use:${t.id}` ? <Loader2 className="animate-spin" /> : <LayoutTemplate />}Use template</Button>
  )
  const facts = (t: TemplateSummary) => {
    const own = [
      t.id === typeDefault && <TemplateFact key="default" variant="secondary"><Star className="size-3 fill-current text-amber-500" aria-hidden />Default</TemplateFact>,
      (view?.template ?? preferred) === t.id && <TemplateFact key="view" variant="secondary">This view's template</TemplateFact>,
      t.pages > 1 && <span key="pages">{t.pages - 1} child page{t.pages === 2 ? '' : 's'}</span>,
      t.status !== 'published' && <TemplateFact key="draft">Unpublished changes</TemplateFact>,
    ].filter(Boolean)
    return own.length ? <>{own}</> : undefined
  }
  const newButton = <Button size="sm" variant={all.length ? 'outline' : 'default'} onClick={createNew} disabled={!!busy} data-testid="templates-new">{busy === 'new' ? <Loader2 className="animate-spin" /> : <Plus />}New template</Button>

  return (
    <TemplateGallery open={open} onOpenChange={onOpenChange} testId="templates-dialog" title={`${typeTitle} templates`} query={q}
      description={<>A {unit} created from a template starts as a copy of it{typeDef.tree ? ', child pages included' : ''}. Templates are private: they never appear on the website, in lists or in search.</>}
      groups={q.data && [{ cards: all.map((t) => ({
        id: t.id, title: t.title, description: t.description, icon: <TemplateIcon t={t} />, facts: facts(t),
        actions: <>{useButton(t, 'outline')}<Button size="sm" variant="ghost" onClick={() => setPicked(t.id)} aria-label={`Preview ${t.title}`} data-testid="template-open">Preview</Button></>,
      })) }]}
      empty={(
        <EmptyState icon={LayoutTemplate} title={`No ${typeTitle} templates yet`} action={newButton}>
          Start one here, or open a {unit} and choose <span className="font-medium text-foreground">Save as template</span> in its menu. Placeholders such as @today and @me fill in when a {unit} is created.
        </EmptyState>
      )}
      footer={all.length > 0 && newButton}
      detail={current && { title: 'Template preview', description: `A template of ${typeTitle}.`, content: (
        <TemplateDetail id={current.id} testId="template-detail" onBack={() => setPicked(null)} actions={useButton(current)}>
          <div className="flex flex-wrap items-center gap-0.5 border-b pb-3">
            <Button variant="ghost" size="sm" onClick={() => edit(current)} data-testid="template-edit"><Pencil />Edit</Button>
            <Button variant="ghost" size="sm" onClick={() => toggleDefault(current)} disabled={!!busy} data-testid="template-default" aria-pressed={current.id === typeDefault}>
              {busy === 'default' ? <Loader2 className="animate-spin" /> : current.id === typeDefault ? <StarOff /> : <Star />}{current.id === typeDefault ? 'Remove default' : 'Make default'}
            </Button>
            {view && <Button variant="ghost" size="sm" onClick={() => { const next = view.template === current.id ? null : current.id; view.set(next); toast.info(next ? `“${view.name}” starts new ${unit}s from “${current.title}”` : `“${view.name}” uses the type's default again`, { description: 'Save the view to keep it.' }) }} data-testid="template-view">
              <LayoutTemplate />{view.template === current.id ? 'Not for this view' : 'Use in this view'}
            </Button>}
            {current.pages === 1 && <Button variant="ghost" size="sm" onClick={() => duplicate(current)} disabled={!!busy} data-testid="template-duplicate"><Copy />Duplicate</Button>}
            <Button variant="ghost" size="sm" className="ml-auto text-destructive hover:text-destructive" onClick={() => remove(current)} disabled={!!busy} data-testid="template-delete"><Trash2 />Delete</Button>
          </div>
          <TemplatePreview t={current} />
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{facts(current)}</div>
          {current.placeholders.length > 0 && (
            <p className="text-xs text-muted-foreground">Filled in on use: {current.placeholders.map((x) => `${x} (${PLACEHOLDER_LABELS[x] ?? x})`).join(', ')}.</p>
          )}
        </TemplateDetail>
      ) }} />
  )
}

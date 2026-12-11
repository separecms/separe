// TES-482 (N1): Save as template (a copy of the page, child pages included unless unticked; the page itself is
// unchanged), and the bar a template shows in the editor: what a template is, the placeholders it can hold, and Use
// template, Make default and All templates.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { LayoutTemplate, Loader2, Star } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { templatesApi, useTemplates } from '@/lib/templates'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toastError } from '@/lib/toast'
import { TemplatesDialog } from './TemplatesDialog'
import { useTemplateActions } from './NewButton'
import { unitOf } from '@/lib/schema'

export function SaveAsTemplateDialog({ typeDef, id, title, open, onOpenChange, hrefFor, flush }: {
  typeDef: TypeDef; id: string; title: string; open: boolean; onOpenChange: (open: boolean) => void; hrefFor: (id: string) => string
  /** Save the open editor first (the copy is made from what is stored). */
  flush?: () => Promise<unknown>
}) {
  const p = useProject()
  const navigate = useNavigate()
  const actions = useTemplateActions(typeDef)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [children, setChildren] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(title || ''); setDescription(''); setChildren(true) } }, [open, title])
  const unit = unitOf(typeDef)
  const save = async () => {
    setBusy(true)
    try {
      await flush?.()
      const r = await templatesApi(p).save(id, { title: name.trim() || undefined, description: description.trim() || undefined, ...(typeDef.tree ? { children } : {}) })
      await actions.refresh()
      onOpenChange(false)
      toast.success('Saved as a template', { description: 'Replace values to fill in later by @today, @me or $parent.', action: { label: 'Open template', onClick: () => navigate(hrefFor(r.id)) } })
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="save-as-template-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><LayoutTemplate className="size-4 text-muted-foreground" />Save as template</DialogTitle>
          <DialogDescription>A copy of this {unit} becomes a template of {typeDef.title ?? typeDef.name}. The {unit} itself stays as it is. Templates are private.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save() }}>
          <div className="space-y-1.5">
            <Label htmlFor="tpl-name">Name</Label>
            <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Meeting notes" autoFocus data-testid="save-template-name" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tpl-desc">Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="tpl-desc" value={description} onChange={(e) => setDescription(e.target.value.slice(0, 280))} rows={2} placeholder="Agenda, notes and action items for a team meeting" data-testid="save-template-description" />
            <p className="text-xs text-muted-foreground">Shown in the New menu.</p>
          </div>
          {typeDef.tree && (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={children} onCheckedChange={(v) => setChildren(v === true)} className="mt-0.5" data-testid="save-template-children" />
              <span>Include child pages<span className="block text-xs text-muted-foreground">Every page below this one is copied into the template.</span></span>
            </label>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy} data-testid="save-template-submit">{busy ? <Loader2 className="animate-spin" /> : <LayoutTemplate />}Save template</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The bar a template shows in the editor. */
export function TemplateBanner({ typeDef, id, hrefFor, flush }: { typeDef: TypeDef; id: string; hrefFor: (id: string) => string; flush?: () => Promise<unknown> }) {
  const p = useProject()
  const navigate = useNavigate()
  const q = useTemplates(p, typeDef.name)
  const actions = useTemplateActions(typeDef)
  const [busy, setBusy] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const isDefault = q.data?.defaults[typeDef.name] === id
  const unit = unitOf(typeDef)
  const run = async (what: string, fn: () => Promise<unknown>) => { setBusy(what); try { await fn() } catch (e) { toastError(e) } finally { setBusy(null) } }
  return (
    <div role="note" data-testid="template-banner" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-primary/5 px-3 py-2 text-xs sm:px-4">
      <LayoutTemplate className="size-3.5 shrink-0 text-primary" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium text-foreground">Template</span>{isDefault && <span className="ml-1.5 inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300"><Star className="size-3 fill-current" />Default</span>}
        <span className="text-muted-foreground"> · New {unit}s made from it start as a copy{typeDef.tree ? ' with its child pages' : ''}. In dates, people and references, <code className="font-mono">@today</code>, <code className="font-mono">@me</code> and <code className="font-mono">$parent</code> fill in on use. Never on the website.</span>
      </p>
      <div className="flex shrink-0 flex-wrap gap-1">
        <Button variant="ghost" size="sm" className="h-7" onClick={() => setAll(true)} data-testid="template-banner-all">All templates</Button>
        <Button variant="ghost" size="sm" className="h-7" disabled={!!busy} onClick={() => run('default', () => actions.setDefault(isDefault ? null : id))} data-testid="template-banner-default">
          {busy === 'default' ? <Loader2 className="animate-spin" /> : <Star />}{isDefault ? 'Remove default' : 'Make default'}
        </Button>
        <Button size="sm" className="h-7" disabled={!!busy} data-testid="template-banner-use"
          onClick={() => run('use', async () => { await flush?.(); const nid = await actions.use(id); toast.success(`New ${unit} created from the template`); navigate(hrefFor(nid)) })}>
          {busy === 'use' ? <Loader2 className="animate-spin" /> : <LayoutTemplate />}Use template
        </Button>
      </div>
      <TemplatesDialog typeDef={typeDef} open={all} onOpenChange={setAll} select={id} hrefFor={hrefFor}
        onUse={async (t) => { const nid = await actions.use(t.id); setAll(false); navigate(hrefFor(nid)) }} onCreated={(nid) => { setAll(false); navigate(hrefFor(nid)) }} />
    </div>
  )
}

// The dashboard editor's dialogs: a placed widget's title and settings (a form from its JSON schema), and Save as
// template (TES-817 K3: the dashboard as it is saved, or the open tab, becomes a template of the organization).
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { dashboardApi, type CatalogWidget, type DashboardTarget, type DefinitionItem } from '@/lib/dashboards'
import type { DocumentView } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ActionError } from '@/components/app/common'
import { WidgetSettingsForm, missingSettings } from '../WidgetSettingsForm'
import { WidgetIcon } from '../WidgetCard'
import { widgetIcon } from '../registry'
import { SAVED_VIEW, dialogSchema, fromDialog, toDialog, widgetTitle } from './model'

export function SettingsDialog({ item, def, byId, views, fresh, onClose }: {
  item: DefinitionItem; def: CatalogWidget | undefined; byId: Map<string, CatalogWidget>; views: DocumentView[] | undefined; fresh: boolean
  onClose: (next: Partial<DefinitionItem> | null) => void
}) {
  const [title, setTitle] = useState(item.title ?? '')
  const [settings, setSettings] = useState<Record<string, unknown>>(() => toDialog(item))
  const [tried, setTried] = useState(false)
  const schema = dialogSchema(def, byId)
  const errors = tried ? missingSettings(schema, settings) : {}
  const savedView = !!def && SAVED_VIEW.has(def.id)
  // A widget whose settings carry its own title (the Intro) shows that title: no second Title field.
  const ownTitle = !!schema?.properties?.title
  const apply = (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (Object.keys(missingSettings(schema, settings)).length) return
    const next = fromDialog(item, settings)
    // A new saved view takes the width of the widget it became (a view's layout: the whole row).
    onClose({ title: ownTitle ? undefined : title.trim() || undefined, widget: next.widget, ...(fresh && next.widget !== item.widget ? { width: byId.get(next.widget)?.width ?? item.width } : {}), settings: next.settings && Object.keys(next.settings).length ? next.settings : undefined })
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose(null)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="dashboard-widget-settings">
        <form onSubmit={apply} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5">{def && <WidgetIcon icon={widgetIcon(def.id)} />}{def ? widgetTitle(def) : item.widget}</DialogTitle>
            <DialogDescription>{savedView ? 'A shared saved view of this dataset, read with each viewer\'s permissions.' : def?.description}</DialogDescription>
          </DialogHeader>
          {!ownTitle && <div className="space-y-1.5">
            <Label htmlFor="widget-heading">Title</Label>
            <Input id="widget-heading" value={title} maxLength={80} placeholder={savedView ? 'The view\'s name' : def?.title} onChange={(e) => setTitle(e.target.value)} data-testid="dashboard-widget-heading" />
            <p className="text-xs text-muted-foreground">The heading of the widget on the dashboard. Leave it empty to use {savedView ? 'the view\'s name' : `“${def?.title ?? item.widget}”`}.</p>
          </div>}
          {schema && <WidgetSettingsForm schema={schema} value={settings} onChange={setSettings} views={views} errors={errors} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onClose(null)}>{fresh ? 'Do not add' : 'Cancel'}</Button>
            <Button type="submit" data-testid="dashboard-widget-settings-apply">{fresh ? 'Add widget' : 'Apply'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** TES-817 (K3): save the dashboard as it is saved (or the open tab) as a template of the organization. */
export function SaveTemplateDialog({ target, tab, onClose }: { target: DashboardTarget; tab?: { key: string; title: string }; onClose: () => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState(tab?.title ?? '')
  const [description, setDescription] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (!title.trim()) return
    setBusy(true); setError(null)
    try {
      const r = await dashboardApi.saveTemplate(target, { title: title.trim(), ...(description.trim() ? { description: description.trim() } : {}), ...(tab ? { tab: tab.key } : {}) })
      await qc.invalidateQueries({ queryKey: ['dashboard-templates'] })
      toast.success(r.replaced ? `Updated the template ${r.template.title}` : `Saved the template ${r.template.title}`, { description: target.scope === 'organization' ? 'The organization dashboard offers it in Start from a template.' : 'Every project of the organization offers it in Start from a template.' })
      onClose()
    } catch (err) { if (err instanceof ApiError) setError(err); else toastError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="dashboard-save-template">
        <form onSubmit={submit} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>Save as template</DialogTitle>
            <DialogDescription>
              {tab ? `The ${tab.title} tab as it is saved` : 'The dashboard as it is saved'} becomes a template of the organization: {target.scope === 'organization' ? 'its dashboard can start from it.' : 'each of its projects can start from it.'} A template of the same name is replaced.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="template-title">Name</Label>
            <Input id="template-title" value={title} maxLength={80} autoFocus onFocus={(e) => e.currentTarget.select()} onChange={(e) => setTitle(e.target.value)} aria-invalid={tried && !title.trim()} data-testid="dashboard-save-template-title" />
            {tried && !title.trim() && <p className="text-xs text-destructive">Give the template a name.</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="template-description">Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="template-description" value={description} maxLength={300} rows={2} onChange={(e) => setDescription(e.target.value)} placeholder="What it is for" />
          </div>
          {error && <ActionError error={error} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy} data-testid="dashboard-save-template-ok">{busy && <Loader2 className="animate-spin" />}Save template</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

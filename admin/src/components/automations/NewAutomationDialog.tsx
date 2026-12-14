// TES-281, simplified in TES-517 (C6): "New automation" starts empty: a title, an id and the trigger. The automation
// is saved as a disabled draft and the builder opens, where the steps are added on the canvas.
// TES-774: or From a template (TemplateGallery): a ready automation for this project's types and forms, previewed and
// tested on sample data before it is saved as a draft.
import { useId, useMemo, useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { automationsApi, useTriggerTypes, type Automation, type AutomationDefinition, type TriggerType } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { AUTOMATION_ID, slugify } from './graph'
import { toastError } from '@/lib/toast'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { TemplateGallery } from './TemplateGallery'

/** A free id: the slug, or the slug with -2, -3, … when an automation has it already. */
function freeId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i++) { const id = `${base.slice(0, 60)}-${i}`; if (!taken.has(id)) return id }
  return base
}

export function NewAutomationDialog({ pid, open, onOpenChange, existing, onCreated }: {
  pid: string; open: boolean; onOpenChange: (o: boolean) => void; existing: Automation[]; onCreated: (a: Pick<Automation, 'id'>) => void
}) {
  const [mode, setMode] = useState<'empty' | 'template'>('empty')
  const triggers = useTriggerTypes(pid)
  const uid = useId()
  const [title, setTitle] = useState('')
  const [id, setId] = useState<string | null>(null)
  const [trigger, setTrigger] = useState<TriggerType>('content.changed')
  const [busy, setBusy] = useState(false)

  const taken = useMemo(() => new Set(existing.map((a) => a.id)), [existing])
  const finalId = id ?? (title.trim() ? freeId(slugify(title), taken) : '')
  const idError = !finalId ? null : !AUTOMATION_ID.test(finalId) ? 'Lower case letters, digits and dashes.' : taken.has(finalId) ? 'An automation with this id exists.' : null
  const canCreate = !!title.trim() && !!finalId && !idError && !busy

  const reset = () => { setTitle(''); setId(null); setTrigger('content.changed'); setMode('empty') }
  const create = async () => {
    if (!canCreate) return
    let def: AutomationDefinition = { id: finalId, title: title.trim(), trigger: { type: trigger } as AutomationDefinition['trigger'], steps: [] }
    setBusy(true)
    try {
      // Some triggers are not valid bare (a schedule needs cron or everyMinutes, a date trigger its field and offset):
      // those start from the trigger type's example, which the person changes on the canvas.
      let example = false
      const v = await automationsApi(pid).validate(def)
      const ex = (triggers.data?.find((t) => t.type === trigger)?.schema?.examples as unknown[] | undefined)?.[0]
      if (ex && v.issues.some((i) => i.level === 'error' && (i.path ?? '').startsWith('trigger'))) { def = { ...def, trigger: structuredClone(ex) as AutomationDefinition['trigger'] }; example = true }
      const a = await automationsApi(pid).save(def)
      toast.success('Automation created', { description: example ? 'Its trigger starts from an example: change it on the canvas. It is disabled until you enable it.' : 'Add its steps on the canvas. It is disabled until you enable it.' })
      onCreated(a)
      reset()
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o) }}>
      <DialogContent className={cn('max-h-[92dvh] overflow-y-auto', mode === 'template' ? 'sm:max-w-4xl' : 'sm:max-w-lg')} data-testid="new-automation">
        <DialogHeader>
          <DialogTitle>New automation</DialogTitle>
          <DialogDescription>{mode === 'template'
            ? 'A ready automation for this project. Fill in its settings and check the preview; it is saved as a draft, turned off, so you can test it first.'
            : <>Pick what starts it, then add the steps on the canvas. It is saved disabled, so you can test it first. An agent can build one for you with <code className="text-xs">upsert_automation</code>.</>}</DialogDescription>
        </DialogHeader>
        <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as 'empty' | 'template')} aria-label="Start from" className="w-fit">
          <ToggleGroupItem value="empty" data-testid="new-automation-empty">Start empty</ToggleGroupItem>
          <ToggleGroupItem value="template" data-testid="new-automation-templates">From a template</ToggleGroupItem>
        </ToggleGroup>
        {mode === 'template' ? <TemplateGallery pid={pid} onCancel={() => { reset(); onOpenChange(false) }} onCreated={(newId) => { onCreated({ id: newId }); reset(); onOpenChange(false) }} /> : (
        <form onSubmit={(e) => { e.preventDefault(); void create() }} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-trigger`}>Trigger</Label>
            {triggers.error ? <ErrorState size="compact" error={triggers.error} onRetry={() => triggers.refetch()} /> : (
              <Select value={trigger} onValueChange={(v) => setTrigger(v as TriggerType)}>
                <SelectTrigger id={`${uid}-trigger`} className="w-full" data-testid="new-automation-trigger"><SelectValue placeholder={triggers.isLoading ? 'Loading…' : 'Pick a trigger'} /></SelectTrigger>
                <SelectContent>{(triggers.data ?? []).map((t) => <SelectItem key={t.type} value={t.type}>{t.title}</SelectItem>)}</SelectContent>
              </Select>
            )}
            {/* The trigger's description is written for agents too: two lines here, the rest in the trigger's panel. */}
            <p className="line-clamp-2 text-xs text-muted-foreground" title={triggers.data?.find((t) => t.type === trigger)?.description}>{triggers.data?.find((t) => t.type === trigger)?.description}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-title`}>Title</Label>
              <Input id={`${uid}-title`} value={title} placeholder="Announce published posts" autoComplete="off" autoFocus onChange={(e) => setTitle(e.target.value)} data-testid="new-automation-title" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-id`}>Id</Label>
              <Input id={`${uid}-id`} value={finalId} className="font-mono" autoComplete="off" spellCheck={false}
                onChange={(e) => setId(e.target.value)} aria-invalid={!!idError || undefined} aria-describedby={`${uid}-id-help`} />
            </div>
          </div>
          <p id={`${uid}-id-help`} className={cn('text-xs', idError ? 'text-destructive' : 'text-muted-foreground')}>{idError ?? 'The id is used in URLs, the API and by agents. It cannot change later.'}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => { reset(); onOpenChange(false) }}>Cancel</Button>
            <Button type="submit" disabled={!canCreate} data-testid="new-automation-create">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Create automation</Button>
          </DialogFooter>
        </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

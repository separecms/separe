// TES-281, simplified in TES-517 (C6): "New automation" starts empty: a name and what starts it (TES-857: trigger
// cards in words; the id follows the name unless changed). The automation is saved off and the builder opens, where
// the steps are added on the canvas.
// TES-774: or From a template, its own wide dialog (AutomationTemplates): this one hands over to it.
import { useId, useMemo, useState } from 'react'
import { LayoutTemplate, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { automationsApi, useTriggerTypes, type Automation, type AutomationDefinition, type TriggerType } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { AUTOMATION_ID, slugify } from './graph'
import { TRIGGER_CATEGORIES, triggerIcon } from './meta'
import { toastError } from '@/lib/toast'

/** A free id: the slug, or the slug with -2, -3, … when an automation has it already. */
function freeId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i++) { const id = `${base.slice(0, 60)}-${i}`; if (!taken.has(id)) return id }
  return base
}

export function NewAutomationDialog({ pid, open, onOpenChange, existing, onCreated, onTemplates }: {
  pid: string; open: boolean; onOpenChange: (o: boolean) => void; existing: Automation[]; onCreated: (a: Pick<Automation, 'id'>) => void
  /** Open the templates instead (this dialog closes). */
  onTemplates: () => void
}) {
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

  const reset = () => { setTitle(''); setId(null); setTrigger('content.changed') }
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
      toast.success('Automation created', { description: example ? 'Its trigger starts from an example: click it to change the details. It stays off until you turn it on.' : 'Add its steps with +. It stays off until you turn it on.' })
      onCreated(a)
      reset()
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  const [showId, setShowId] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o) }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl" data-testid="new-automation">
        <DialogHeader>
          <DialogTitle>New automation</DialogTitle>
          <DialogDescription>Name it and pick what starts it; you add the steps next. It stays off until you turn it on, so you can test it first.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); void create() }} className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-title`}>Name</Label>
            <Input id={`${uid}-title`} value={title} placeholder="Tell editors when a post goes live" autoComplete="off" autoFocus onChange={(e) => setTitle(e.target.value)} data-testid="new-automation-title" />
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">What starts it</legend>
            {triggers.error ? <ErrorState size="compact" error={triggers.error} onRetry={() => triggers.refetch()} /> : !triggers.data ? <p className="text-sm text-muted-foreground"><Loader2 className="mr-1.5 inline size-4 animate-spin" />Loading…</p> : (
              <div className="space-y-3" role="radiogroup" aria-label="What starts it" data-testid="new-automation-trigger">
                {TRIGGER_CATEGORIES.map((c) => {
                  const list = triggers.data!.filter((t) => (t.category ?? 'other') === c.id)
                  if (!list.length) return null
                  return (
                    <div key={c.id} className="space-y-1.5">
                      <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{c.label}</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {list.map((t) => {
                          const Icon = triggerIcon(t.type)
                          const on = t.type === trigger
                          return (
                            <button key={t.type} type="button" role="radio" aria-checked={on} onClick={() => setTrigger(t.type as TriggerType)} data-trigger-type={t.type}
                              className={cn('flex items-start gap-2.5 rounded-lg border p-2.5 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50', on && 'border-primary/60 bg-primary/5 ring-1 ring-primary/30')}>
                              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><Icon className="size-4" /></span>
                              <span className="min-w-0"><span className="block text-sm font-medium">{t.title}</span><span className="line-clamp-2 text-xs text-muted-foreground">{t.summary ?? t.description}</span></span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </fieldset>
          {showId ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-id`}>Id</Label>
              <Input id={`${uid}-id`} value={finalId} className="font-mono" autoComplete="off" spellCheck={false}
                onChange={(e) => setId(e.target.value)} aria-invalid={!!idError || undefined} aria-describedby={`${uid}-id-help`} />
              <p id={`${uid}-id-help`} className={cn('text-xs', idError ? 'text-destructive' : 'text-muted-foreground')}>{idError ?? 'Used in links, the API and by agents. It cannot change later.'}</p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{idError ? <span className="text-destructive">{idError} </span> : null}{finalId ? <>Its id will be <code>{finalId}</code>. </> : null}<button type="button" className="underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => setShowId(true)}>Change the id</button></p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={() => { reset(); onOpenChange(false); onTemplates() }} data-testid="new-automation-templates"><LayoutTemplate />Start from a template…</Button>
            <Button type="button" variant="outline" onClick={() => { reset(); onOpenChange(false) }}>Cancel</Button>
            <Button type="submit" disabled={!canCreate} data-testid="new-automation-create">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

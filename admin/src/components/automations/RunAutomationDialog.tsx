// TES-281: "Run automation" for manual triggers, from the document editor's menu or the automation page. Asks for the
// trigger's `input` (a JSON Schema) and starts a real run (POST …/automations/:id/run), then follows it until it ends.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Loader2, Play } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { automationsApi, autoKeys, isActive, useRun, useStepTypes, type Automation, type Run } from '@/lib/automations'
import { WaitingNotice } from './RunViews'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SchemaFields, type JsonSchema } from './SchemaForm'
import { RunStatusBadge, StepTimeline } from './RunViews'
import { toastError } from '@/lib/toast'

export default function RunAutomationDialog({ automation, documentId, documentTitle, open, onOpenChange, flush }: {
  automation: Automation; documentId?: string; documentTitle?: string; open: boolean; onOpenChange: (o: boolean) => void; flush?: () => Promise<unknown>
}) {
  const p = useProject()
  const trig = automation.draft.trigger as { input?: JsonSchema }
  const schema = trig.input && typeof trig.input === 'object' ? trig.input : null
  const defaults = (schema ? sampleForDefaults(schema) : {}) as Record<string, unknown>
  const [input, setInput] = useState<Record<string, unknown>>(defaults)
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState<Run | null>(null)
  const live = useRun(p.pid, started && isActive(started.status) ? started.id : null)
  const run = live.data ?? started
  // A run that waits for an approval created a task: refresh the Tasks badge and the editor's task card now.
  const qc = useQueryClient()
  const waitingTask = run?.waiting?.kind === 'approval' ? run.waiting.taskId : undefined
  useEffect(() => { if (waitingTask) { qc.invalidateQueries({ queryKey: autoKeys.taskCount(p.pid) }); qc.invalidateQueries({ queryKey: ['automations', p.pid, 'tasks'] }) } }, [waitingTask]) // eslint-disable-line react-hooks/exhaustive-deps
  const steps = useStepTypes(p.pid)
  const metas = new Map((steps.data ?? []).map((m) => [m.type, m]))
  const missing = (schema?.required ?? []).filter((k) => input[k] === undefined || input[k] === '')
  const start = async () => {
    setBusy(true)
    try {
      await flush?.()
      const r = await automationsApi(p.pid).run(automation.id, { input: schema ? input : undefined, documentId })
      setStarted(r)
      toast.success(`Started “${automation.title}”`)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setStarted(null); setInput(defaults) } onOpenChange(o) }}>
      <DialogContent className="flex max-h-[min(90svh,44rem)] flex-col sm:max-w-lg" data-testid="run-automation-dialog">
        <DialogHeader>
          <DialogTitle>Run “{automation.title}”</DialogTitle>
          <DialogDescription>{documentId ? <>On {documentTitle ? <strong>{documentTitle}</strong> : <span className="font-mono">{documentId}</span>}. </> : null}This is a real run: its steps change content and call services.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {!run && schema && <SchemaFields schema={schema} value={input} onChange={setInput} ctx={{ idPrefix: 'run-input', pathPrefix: 'input', completions: [], literalOnly: true }} />}
          {!run && !schema && <p className="text-sm text-muted-foreground">This automation asks for no input.</p>}
          {run && (
            <section className="space-y-2" aria-live="polite">
              <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">Run <span className="font-mono text-xs text-muted-foreground">{run.id}</span></span><RunStatusBadge status={run.status} /></div>
              {run.error && <p className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">{run.error.message}</p>}
              {run.status === 'waiting' && run.waiting && <WaitingNotice pid={p.pid} run={run} automation={automation} />}
              <StepTimeline run={run} metas={metas} />
            </section>
          )}
        </div>
        <DialogFooter>
          {run ? <>
            <Button variant="outline" asChild><Link to={p.to('automations', automation.id, 'runs', run.id)}>Open the run</Link></Button>
            <Button onClick={() => onOpenChange(false)}>Close</Button>
          </> : <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={start} disabled={busy || missing.length > 0} data-testid="start-run">{busy ? <Loader2 className="animate-spin" /> : <Play />}Run</Button>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Defaults only (not example values): what the form starts with. */
function sampleForDefaults(schema: JsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, s] of Object.entries(schema.properties ?? {})) if (s.default !== undefined) out[k] = s.default
  return out
}

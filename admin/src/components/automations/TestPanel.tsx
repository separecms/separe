// TES-281: the test panel. Pick a real document (search), a form submission or a pasted sample, then dry-run the working
// definition (unsaved edits included). Content writes are simulated and external calls skipped, unless "really perform"
// is ticked for that step. Each step's input, output and status show here and on the canvas. TES-774: AI steps run on
// the model only when "Run AI steps on the model" is on (their writes stay simulated); conditions say why they matched.
import { useState } from 'react'
import { Coins, FileText, FlaskConical, Inbox, Loader2, Play, TriangleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { formTypes } from '@/lib/forms'
import { automationsApi, isActive, type Run } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DocumentPicker } from '@/components/app/DocumentPicker' // TES-674
import { ActionError, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import { sampleFor } from './graph'
import { JsonValue } from './SchemaForm'
import { ConditionWhy, RunStatusBadge, StepTimeline, runWhy } from './RunViews'
import { Switch } from '@/components/ui/switch'
import { toastError } from '@/lib/toast'

type Source = 'document' | 'submission' | 'sample'
const DOC_TRIGGERS = ['content.changed', 'content.matches', 'date.relative', 'manual']
/** TES-774: the AI steps a dry run can run on the model (src/automations/engine.ts AI_IN_DRY_RUNS). */
const AI_IN_DRY_RUNS = new Set(['ai.action', 'ai.saved_action', 'ai.classify', 'ai.extract'])

export function TestPanel({ run, onRun, onClose }: { run: Run | null; onRun: (r: Run | null) => void; onClose?: () => void }) {
  const b = useBuilder()
  const p = useProject()
  const t = b.def.trigger
  const isForm = t.type === 'form.submitted' || t.type === 'submission.status' || t.type === 'submission.assigned'
  const [source, setSource] = useState<Source>(DOC_TRIGGERS.includes(t.type) ? 'document' : isForm ? 'submission' : 'sample')
  const [docId, setDocId] = useState<{ id: string; title: string; type: string } | null>(null)
  const tmeta = b.triggerTypes.find((x) => x.type === t.type)
  const [sample, setSample] = useState<unknown>(() => sampleFor(tmeta?.scopeSchema))
  const [perform, setPerform] = useState<string[]>([])
  const [ai, setAi] = useState(false)
  const aiSteps = p.moduleOn('ai') ? b.def.steps.filter((s) => !s.disabled && AI_IN_DRY_RUNS.has(s.type)) : []
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const effectful = b.def.steps.filter((s) => !s.disabled && b.metas.get(s.type) && b.metas.get(s.type)!.dryRun !== 'run')
  const external = perform.filter((id) => b.metas.get(b.def.steps.find((s) => s.id === id)?.type ?? '')?.sideEffect === 'external')
  const ready = source === 'sample' || !!docId

  const go = async () => {
    setBusy(true); setError(null)
    try {
      const input = { ...(source === 'sample' ? { sample } : { documentId: docId!.id }), ...(perform.length ? { perform } : {}), ...(ai && aiSteps.length ? { ai: true } : {}) }
      const r = await automationsApi(b.pid).dryRun(b.def, input)
      onRun(r)
      if (!isActive(r.status)) toast[r.status === 'succeeded' ? 'success' : 'error'](r.status === 'succeeded' ? 'Test run succeeded' : `Test run ${r.status}`)
    } catch (e) { setError(e); toastError(e) } finally { setBusy(false) }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="test-panel">
      <div className="flex items-start gap-3 border-b p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><FlaskConical className="size-4" /></span>
        <div className="min-w-0 flex-1"><h2 className="font-semibold">Test</h2><p className="text-xs text-muted-foreground">Try what is on screen, saved or not, with a real document or sample data. Nothing changes and nobody is contacted unless you tick a step below.</p></div>
        {onClose && <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close test panel"><X /></Button>}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="space-y-1.5">
          <Label id="test-source">Try it with</Label>
          <ToggleGroup type="single" variant="outline" size="sm" value={source} onValueChange={(v) => v && setSource(v as Source)} aria-labelledby="test-source" className="w-full">
            <ToggleGroupItem value="document" className="flex-1"><FileText />Document</ToggleGroupItem>
            {isForm && <ToggleGroupItem value="submission" className="flex-1"><Inbox />Submission</ToggleGroupItem>}
            <ToggleGroupItem value="sample" className="flex-1">Sample data</ToggleGroupItem>
          </ToggleGroup>
        </div>
        {source === 'document' && <DocPicker types={'types' in t && t.types?.length ? t.types : undefined} value={docId} onChange={setDocId} />}
        {source === 'submission' && <DocPicker types={(t as { form?: string }).form ? [(t as { form?: string }).form!] : formTypes(p.schema).map((x) => x.name)} value={docId} onChange={setDocId} label="Submission" />}
        {source === 'sample' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Label htmlFor="test-sample">The event, as JSON</Label><Button size="xs" variant="ghost" onClick={() => setSample(sampleFor(tmeta?.scopeSchema))}>Reset</Button></div>
            <JsonValue id="test-sample" label="Sample trigger payload" value={sample} onChange={setSample} minHeight={140} />
          </div>
        )}
        {effectful.length > 0 && (
          <fieldset className="space-y-2 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">Do it for real</legend>
            <p className="text-xs text-muted-foreground">By default changes to content are simulated, and emails, messages and calls are skipped with an example result.</p>
            {effectful.map((s) => {
              const m = b.metas.get(s.type)!
              const on = perform.includes(s.id)
              return (
                <div key={s.id} className="flex items-start gap-2">
                  <Checkbox id={`perform-${s.id}`} checked={on} onCheckedChange={(v) => setPerform((x) => (v ? [...x, s.id] : x.filter((y) => y !== s.id)))} className="mt-0.5" />
                  <Label htmlFor={`perform-${s.id}`} className="flex-col items-start gap-0 font-normal">
                    <span className="font-medium">{s.title || m.title}</span>
                    <span className={cn('text-xs', m.sideEffect === 'external' ? 'text-rose-700 dark:text-rose-400' : 'text-muted-foreground')}>{m.sideEffect === 'external' ? 'Really sends or calls' : 'Really changes content'}</span>
                  </Label>
                </div>
              )
            })}
            {external.length > 0 && (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-800 dark:text-rose-200">
                <TriangleAlert className="mt-px size-3.5 shrink-0" />
                <span>{external.map((id) => { const st = b.def.steps.find((x) => x.id === id); return st?.title || b.metas.get(st?.type ?? '')?.title || id }).join(', ')} will really go out: emails are sent, messages are posted and webhooks fire. This cannot be undone.</span>
              </p>
            )}
          </fieldset>
        )}
        {aiSteps.length > 0 && (
          <label className="flex items-start justify-between gap-3 rounded-lg border p-3" data-testid="test-ai">
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">Run AI steps for real</span>
              <span className="block text-xs text-muted-foreground">{ai
                ? <>{aiSteps.map((s) => s.title || b.metas.get(s.type)?.title || s.id).join(', ')} {aiSteps.length === 1 ? 'asks' : 'ask'} the configured model and {aiSteps.length === 1 ? 'costs' : 'cost'} what a real run costs. Writes stay simulated.</>
                : <>Off: AI steps are mocked. Their input shows what the model would receive, with a cost estimate.</>}</span>
            </span>
            <Switch checked={ai} onCheckedChange={setAi} aria-label="Run AI steps for real" />
          </label>
        )}
        <Button className="w-full" onClick={go} disabled={busy || !ready || !b.canWrite} data-testid="run-test">{busy ? <Loader2 className="animate-spin" /> : <Play />}{perform.length ? 'Run the test (does the ticked steps)' : 'Run the test'}</Button>
        {!b.canWrite && <p className="text-xs text-muted-foreground">Testing needs automations:write.</p>}
        {error != null && <ErrorState size="compact" error={error} />}
        {run && (
          <section className="space-y-2" aria-live="polite">
            <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-medium">Result</h3><RunStatusBadge status={run.status} /></div>
            {run.error && <ActionError error={run.error}>{runWhy(run) && <ConditionWhy explain={runWhy(run)!} title="Why the trigger filter did not match" />}</ActionError>}
            {run.aiEstimate && <AiEstimate e={run.aiEstimate} />}
            <StepTimeline run={run} metas={b.metas} titles={new Map(b.def.steps.map((s) => [s.id, s.title ?? '']))} onFocusStep={(id) => b.select(id)} />
          </section>
        )}
      </div>
    </div>
  )
}

const usd = (v: number) => (v < 0.01 ? `under $0.01` : `$${v.toFixed(v < 1 ? 3 : 2)}`)

/** TES-589: what the mocked AI steps of this test would cost for real (the model's price × the input size). */
function AiEstimate({ e }: { e: NonNullable<Run['aiEstimate']> }) {
  const tokens = (e.inputTokens + e.outputTokens).toLocaleString()
  return (
    <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-2.5 text-sm" data-testid="ai-estimate">
      <Coins className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="font-medium">{e.priced && e.usd !== null ? <>AI cost of a real run: about {usd(e.usd)}{e.maxUsd !== null && e.maxUsd > e.usd ? <> (at most {usd(e.maxUsd)})</> : null}</> : 'AI cost of a real run: no price for the model'}</p>
        <p className="text-xs text-muted-foreground">
          {e.steps} AI step{e.steps === 1 ? '' : 's'}, about {tokens} tokens. {e.priced ? 'An estimate from the model’s price and the input size; each step’s output has the details.' : 'Set the model’s price per million tokens in Server admin › AI to see a figure.'}
        </p>
      </div>
    </div>
  )
}

/** Search documents of the trigger's types (or any) by title or id. */
function DocPicker({ types, value, onChange, label = 'Document' }: { types?: string[]; value: { id: string; title: string; type: string } | null; onChange: (v: { id: string; title: string; type: string } | null) => void; label?: string }) {
  const schema = useProject().schema
  const typeTitle = (t: string) => schema.types.find((x) => x.name === t)?.title ?? t
  if (value) return (
    <div className="flex items-center gap-2 rounded-lg border bg-card p-2.5" data-testid="test-document">
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{value.title}</div><div className="truncate text-xs text-muted-foreground">{typeTitle(value.type)}</div></div>
      <Button size="xs" variant="ghost" onClick={() => onChange(null)}>Change</Button>
    </div>
  )
  return (
    <div className="space-y-1.5">
      <p className="text-sm leading-none font-medium" aria-hidden="true">{label}</p>
      <DocumentPicker inline types={types} value="" label={label} placeholder={`Search ${types?.length ? types.map(typeTitle).join(', ') : 'documents'}`} onChange={(_, d) => { if (d) onChange(d) }} />
    </div>
  )
}

// TES-281: the side panel for the selected trigger or step: a form generated from the type's JSON Schema, flow settings
// (next, errors, retries, timeout) and the step's result in the last test. A validation issue focuses its field here.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertCircle, CopyPlus, Eye, EyeOff, KeyRound, Loader2, Plus, Trash2, TriangleAlert, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import type { Step, Trigger, TriggerType, TriggerTypeMeta } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { JsonTree } from '@/components/app/JsonTree'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import { SchemaFields, fieldDomId, type FormCtx, type JsonSchema } from './SchemaForm'
import { AgentField, AssigneesField, FormSchemaField, eventCompletions, makeEventField } from './StepFields'
import { addBranch, branchesOf, duplicateStep, hasBranchList, isContainer, removeBranch, renameStep, scopeCompletions, STEP_ID, toggleDisabled, TRIGGER, updateStep } from './graph'
import { groupOf, SIDE_EFFECT_LABEL, stepIcon, triggerIcon } from './meta'
import { StepStatusIcon } from './RunViews'
import { HookKeyDialog, type OnceSecrets } from './HookKeyDialog'
import { automationsApi } from '@/lib/automations'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'

export function SidePanel({ onClose }: { onClose?: () => void }) {
  const b = useBuilder()
  const node = b.selection.node
  if (!node) return <PanelEmpty />
  if (node === TRIGGER) return <TriggerPanel onClose={onClose} />
  const step = b.def.steps.find((s) => s.id === node)
  if (!step) return <PanelEmpty />
  return <StepPanel key={step.id} step={step} onClose={onClose} />
}

function PanelEmpty() {
  return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">Select the trigger or a step to edit it.</div>
}

/** Moves focus to the field a validation issue points at, once the panel has rendered it. */
function useFocusField(node: string, field: string | undefined, nonce: number | undefined, setTab: (t: string) => void) {
  useEffect(() => {
    if (field === undefined || nonce === undefined) return
    const path = node === TRIGGER ? (field ? `trigger.${field}` : 'trigger.type') : field
    setTab(node === TRIGGER || path.startsWith('with') || !path ? 'settings' : 'flow')
    const t = setTimeout(() => {
      const id = fieldDomId(node, path)
      let el = document.getElementById(id) as HTMLElement | null
      // An issue on a nested path ("with.document.name") focuses the closest field that exists.
      for (let p = path; !el && p.includes('.'); ) { p = p.slice(0, p.lastIndexOf('.')); el = document.getElementById(fieldDomId(node, p)) }
      if (!el) el = document.querySelector(`[data-field="${CSS.escape(path)}"] textarea, [data-field="${CSS.escape(path)}"] input, [data-field="${CSS.escape(path)}"] button`)
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el?.focus({ preventScroll: true })
    }, 60)
    return () => clearTimeout(t)
  }, [node, field, nonce]) // eslint-disable-line react-hooks/exhaustive-deps
}

function PanelHeader({ icon, cls, title, subtitle, onClose, children }: { icon: ReactNode; cls: string; title: ReactNode; subtitle: ReactNode; onClose?: () => void; children?: ReactNode }) {
  return (
    <div className="space-y-3 border-b p-4">
      <div className="flex items-start gap-3">
        <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', cls)}>{icon}</span>
        <div className="min-w-0 flex-1"><h2 className="truncate font-semibold">{title}</h2><p className="truncate text-xs text-muted-foreground">{subtitle}</p></div>
        {onClose && <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close panel"><X /></Button>}
      </div>
      {children}
    </div>
  )
}

function NodeIssues({ node }: { node: string }) {
  const { byNode, select } = useBuilder()
  const list = byNode.get(node) ?? []
  if (!list.length) return null
  return (
    <ul className="space-y-1" aria-label="Problems in this step">
      {list.map((i, n) => (
        <li key={n}>
          <button type="button" onClick={() => select(node, node === TRIGGER ? i.path.replace(/^trigger\.?/, '') : i.path.replace(/^steps\[[^\]]+\]\.?|^steps\.[A-Za-z]\w*\.?/, ''))}
            className={cn('flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50', i.level === 'error' ? 'border-destructive/30 bg-destructive/5' : 'border-amber-500/30 bg-amber-500/5')}>
            {i.level === 'error' ? <AlertCircle className="mt-px size-3.5 shrink-0 text-destructive" /> : <TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />}
            <span>{i.message}{i.hint && <span className="text-muted-foreground"> · {i.hint}</span>}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- trigger

function TriggerPanel({ onClose }: { onClose?: () => void }) {
  const b = useBuilder()
  const p = useProject()
  const [tab, setTab] = useState('settings')
  useFocusField(TRIGGER, b.selection.field, b.selection.nonce, setTab)
  const t = b.def.trigger
  const meta = b.triggerTypes.find((x) => x.type === t.type)
  const Icon = triggerIcon(t.type)
  const completions = useMemo(() => scopeCompletions(b.def, TRIGGER, b.stepTypes, b.triggerTypes), [b.def, b.stepTypes, b.triggerTypes])
  const issues = b.issues
  const { type: _type, dataset, ...rest } = t as Trigger & Record<string, unknown>
  const setTrigger = (next: Trigger) => b.edit((d) => ({ ...d, trigger: next }))
  const changeType = (type: TriggerType) => setTrigger({ type, ...(t.filter ? { filter: t.filter } : {}), ...(dataset ? { dataset } : {}) } as Trigger)
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="side-panel" data-node={TRIGGER}>
      <PanelHeader icon={<Icon className="size-4" />} cls="bg-primary/10 text-primary" title="Trigger" subtitle={meta?.description ?? t.type} onClose={onClose}><NodeIssues node={TRIGGER} /></PanelHeader>
      <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
        <TabsList variant="segmented" className="mx-4 mt-3"><TabsTrigger value="settings">Settings</TabsTrigger><TabsTrigger value="scope">Data</TabsTrigger></TabsList>
        <TabsContent value="settings" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <div className="space-y-1.5">
            <Label htmlFor={fieldDomId(TRIGGER, 'trigger.type')}>When</Label>
            <Select value={t.type} onValueChange={(v) => changeType(v as TriggerType)} disabled={!b.canWrite}>
              <SelectTrigger id={fieldDomId(TRIGGER, 'trigger.type')} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{b.triggerTypes.map((x) => <SelectItem key={x.type} value={x.type}>{x.title}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {p.datasets.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor={fieldDomId(TRIGGER, 'trigger.dataset')}>Dataset</Label>
              <Select value={(dataset as string | undefined) ?? '__default'} onValueChange={(v) => setTrigger({ ...t, dataset: v === '__default' ? undefined : v } as Trigger)} disabled={!b.canWrite}>
                <SelectTrigger id={fieldDomId(TRIGGER, 'trigger.dataset')} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="__default">Project default</SelectItem>{p.datasets.map((d) => <SelectItem key={d.id} value={d.name}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          <SchemaFields schema={{ ...(meta?.schema as JsonSchema), properties: { ...((meta?.schema as JsonSchema)?.properties ?? {}) } }} omit={['type', 'dataset']}
            value={rest} onChange={(v) => setTrigger({ type: t.type, ...(dataset ? { dataset } : {}), ...v } as Trigger)}
            ctx={{ idPrefix: TRIGGER, pathPrefix: 'trigger', completions, issues, secrets: b.secrets, onNewSecret: b.newSecret, disabled: !b.canWrite }} />
          {!(meta?.schema as JsonSchema)?.properties?.filter && (
            <SchemaFields schema={{ properties: { filter: { type: 'string', 'x-groq': true, description: 'Optional GROQ condition on $trigger; the run starts only when it is true' } } }} value={{ filter: t.filter }}
              onChange={(v) => setTrigger({ ...t, filter: v.filter as string | undefined })} ctx={{ idPrefix: TRIGGER, pathPrefix: 'trigger', completions, issues, disabled: !b.canWrite }} />
          )}
          {t.type === 'incoming' && (
            <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="incoming-url">
              <p className="font-medium">Hook URL</p>
              {b.extras.incoming?.url
                ? <><code className="block text-xs break-all">{b.extras.incoming.url}</code><p className="text-xs text-muted-foreground"><code>:key</code> stands for the secret key, shown once when the automation was first enabled (lost it? create a new key). POST JSON (at most 64 KB) to it; the body is <code>$trigger.input</code>.</p>{b.canWrite && <RotateHookKey />}</>
                : <p className="text-xs text-muted-foreground">Enable the automation to create the URL and its secret key (shown once).</p>}
            </div>
          )}
          {t.type === 'incoming' && (t as { signature?: { scheme?: string } }).signature?.scheme && <SigningSecret />}
          {t.type === 'schedule' && b.extras.nextFireAt && <p className="text-xs text-muted-foreground">Next run {ago(b.extras.nextFireAt)} ({fullDate(b.extras.nextFireAt)}).</p>}
        </TabsContent>
        <TabsContent value="scope" className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
          <p className="text-sm text-muted-foreground">Steps read the event as <code className="text-xs">$trigger</code>. Its shape:</p>
          <div className="rounded-md border bg-muted/30 py-1.5"><JsonTree value={meta?.scopeSchema ?? {}} openDepth={2} /></div>
        </TabsContent>
      </Tabs>
    </div>
  )
}

// ---------------------------------------------------------------- step

function StepPanel({ step, onClose }: { step: Step; onClose?: () => void }) {
  const b = useBuilder()
  const [tab, setTab] = useState('settings')
  useFocusField(step.id, b.selection.field, b.selection.nonce, setTab)
  const meta = b.metas.get(step.type)
  const g = groupOf(meta?.group)
  const Icon = stepIcon(step.type, meta?.group)
  const eventType = step.type === 'waitFor' ? (step.with as { event?: { type?: unknown } } | undefined)?.event?.type : undefined
  const completions = useMemo(() => [
    ...scopeCompletions(b.def, step.id, b.stepTypes, b.triggerTypes),
    ...(step.type === 'waitFor' ? eventCompletions(eventType, b.triggerTypes) : []),
  ], [b.def, step.id, step.type, eventType, b.stepTypes, b.triggerTypes])
  const fields = useMemo(() => customFields(step.type, b.triggerTypes), [step.type, b.triggerTypes])
  const withSchema = meta ? withSchemaFor(step.type, meta.withSchema as JsonSchema) : null
  const issues = (b.byNode.get(step.id) ?? []).map((i) => ({ ...i, path: i.path.replace(/^steps\[[^\]]+\]\.?|^steps\.[A-Za-z]\w*\.?/, '') }))
  const set = (patch: Partial<Step>) => b.edit((d) => updateStep(d, step.id, patch))
  const testStep = b.testRun?.steps.filter((s) => s.stepId === step.id) ?? []
  const [idDraft, setIdDraft] = useState(step.id)
  useEffect(() => setIdDraft(step.id), [step.id])
  const idError = idDraft !== step.id && (!STEP_ID.test(idDraft) ? 'Start with a letter; letters, digits and _ only.' : b.def.steps.some((s) => s.id === idDraft) ? 'Another step has this id.' : null)
  const commitId = () => { if (idDraft !== step.id && !idError) { b.edit((d) => renameStep(d, step.id, idDraft, b.metas)); b.select(idDraft) } else setIdDraft(step.id) }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="side-panel" data-node={step.id}>
      <PanelHeader icon={<Icon className="size-4" />} cls={g.cls} title={step.title || meta?.title || step.type}
        subtitle={<>{meta?.title ?? 'Unknown step type'} · <span className="font-mono">{step.type}</span></>} onClose={onClose}>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="outline" className="font-normal">{g.label}</Badge>
          {meta && meta.sideEffect !== 'none' && <Badge variant="outline" className={cn('font-normal', meta.sideEffect === 'external' ? 'border-rose-500/30 text-rose-700 dark:text-rose-400' : 'border-sky-500/30 text-sky-700 dark:text-sky-400')}>{SIDE_EFFECT_LABEL[meta.sideEffect]}</Badge>}
          {step.disabled && <Badge variant="secondary" className="font-normal">Disabled</Badge>}
          {meta?.needs.map((n) => <Badge key={n} variant="outline" className="font-mono text-[10px] font-normal">{n}</Badge>)}
        </div>
        {meta?.description && <Description text={meta.description} />}
        <NodeIssues node={step.id} />
      </PanelHeader>
      <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
        <TabsList variant="segmented" className="mx-4 mt-3">
          <TabsTrigger value="settings">Settings</TabsTrigger><TabsTrigger value="flow">Flow</TabsTrigger>
          {testStep.length > 0 && <TabsTrigger value="test" className="gap-1.5"><StepStatusIcon status={testStep[testStep.length - 1].status} className="[&_svg]:size-3.5" />Test</TabsTrigger>}
        </TabsList>
        <TabsContent value="settings" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={fieldDomId(step.id, 'title')}>Title</Label>
              <Input id={fieldDomId(step.id, 'title')} value={step.title ?? ''} placeholder={meta?.title} onChange={(e) => set({ title: e.target.value || undefined })} disabled={!b.canWrite} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={fieldDomId(step.id, 'id')}>Id</Label>
              <Input id={fieldDomId(step.id, 'id')} value={idDraft} onChange={(e) => setIdDraft(e.target.value)} onBlur={commitId} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitId() } else if (e.key === 'Escape') setIdDraft(step.id) }}
                className="font-mono text-xs" aria-invalid={!!idError || undefined} aria-describedby={`${fieldDomId(step.id, 'id')}-h`} disabled={!b.canWrite} />
              <p id={`${fieldDomId(step.id, 'id')}-h`} className={cn('text-xs', idError ? 'text-destructive' : 'text-muted-foreground')}>{idError || <>Read as <code>$steps.{step.id}</code></>}</p>
            </div>
          </div>
          {meta && withSchema ? (
            <SchemaFields schema={withSchema} value={(step.with ?? {}) as Record<string, unknown>} onChange={(v) => set({ with: Object.keys(v).length ? v as Step['with'] : undefined })}
              ctx={{ idPrefix: step.id, pathPrefix: 'with', completions, issues, secrets: b.secrets, onNewSecret: b.newSecret, disabled: !b.canWrite, fields }} />
          ) : <p className="text-sm text-destructive">This step type is not registered{step.type.startsWith('plugin:') ? '; turn its plugin on in Settings › Modules & plugins' : ''}. Edit it in the JSON tab or delete it.</p>}
          {step.type === 'switch' && <SwitchCases step={step} />}
          {hasBranchList(step, meta) && <ParallelBranches step={step} />}
        </TabsContent>
        <TabsContent value="flow" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"><FlowSettings step={step} /></TabsContent>
        {testStep.length > 0 && (
          <TabsContent value="test" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {testStep.map((s, i) => (
              <div key={i} className="space-y-2">
                {testStep.length > 1 && <p className="text-xs font-medium text-muted-foreground">Item {(s.iteration ?? i) + 1}</p>}
                {s.error && <p className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">{s.error.message}</p>}
                {s.dryRun && s.dryRun !== 'ran' && <p className="text-xs text-muted-foreground">{s.dryRun === 'skipped' ? 'External call skipped; the output is a mock.' : 'Content write simulated; nothing changed.'}</p>}
                <div className="text-xs font-medium text-muted-foreground">Input</div><div className="rounded-md border bg-muted/30 py-1.5"><JsonTree value={s.input ?? null} openDepth={1} /></div>
                <div className="text-xs font-medium text-muted-foreground">Output</div><div className="rounded-md border bg-muted/30 py-1.5"><JsonTree value={s.output ?? null} openDepth={1} /></div>
              </div>
            ))}
          </TabsContent>
        )}
      </Tabs>
      {b.canWrite && (
        <div className="flex flex-wrap gap-2 border-t p-3">
          <Button size="sm" variant="outline" onClick={() => { const r = duplicateStep(b.def, step.id, b.metas); b.edit(() => r.def); b.select(r.id) }}><CopyPlus />Duplicate</Button>
          <Button size="sm" variant="outline" onClick={() => b.edit((d) => toggleDisabled(d, step.id))}>{step.disabled ? <><Eye />Enable</> : <><EyeOff />Disable</>}</Button>
          <Button size="sm" variant="outline" className="ml-auto text-destructive hover:text-destructive" onClick={() => b.removeStep(step.id)}><Trash2 />Delete</Button>
        </div>
      )}
    </div>
  )
}

function FlowSettings({ step }: { step: Step }) {
  const b = useBuilder()
  const set = (patch: Partial<Step>) => b.edit((d) => updateStep(d, step.id, patch))
  const others = b.def.steps.filter((s) => s.id !== step.id)
  const nextVal = step.next === undefined ? '__default' : step.next === null ? '__end' : step.next
  const onErr = step.onError ?? '__default'
  const fid = (p: string) => fieldDomId(step.id, p)
  const issueFor = (p: string) => (b.byNode.get(step.id) ?? []).find((i) => i.path.endsWith(`.${p}`))
  return (
    <>
      <div className="space-y-1.5" data-field="next">
        <Label htmlFor={fid('next')}>Then go to</Label>
        <Select value={nextVal} onValueChange={(v) => set({ next: v === '__default' ? undefined : v === '__end' ? null : v })} disabled={!b.canWrite}>
          <SelectTrigger id={fid('next')} className="w-full" aria-invalid={!!issueFor('next') || undefined}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">The next step in the list</SelectItem>
            <SelectItem value="__end">End this branch</SelectItem>
            {others.map((s) => <SelectItem key={s.id} value={s.id}><span className="font-mono text-xs">{s.id}</span>{s.title ? ` · ${s.title}` : ''}</SelectItem>)}
          </SelectContent>
        </Select>
        {issueFor('next') && <p className="text-xs text-destructive">{issueFor('next')!.message}</p>}
      </div>
      <div className="space-y-1.5" data-field="onError">
        <Label htmlFor={fid('onError')}>If it fails</Label>
        <Select value={onErr} onValueChange={(v) => set({ onError: v === '__default' ? undefined : v as Step['onError'] })} disabled={!b.canWrite}>
          <SelectTrigger id={fid('onError')} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">Use the automation setting ({b.def.settings?.onError ?? 'stop'})</SelectItem>
            <SelectItem value="stop">Stop the run</SelectItem>
            <SelectItem value="continue">Continue with the next step</SelectItem>
            {others.map((s) => <SelectItem key={s.id} value={`goto:${s.id}`}>Go to <span className="font-mono text-xs">{s.id}</span></SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5" data-field="retry.attempts">
          <Label htmlFor={fid('retry.attempts')}>Retries</Label>
          <Input id={fid('retry.attempts')} type="number" min={0} max={10} inputMode="numeric" placeholder="0" value={step.retry?.attempts ?? ''} disabled={!b.canWrite}
            onChange={(e) => set({ retry: e.target.value === '' && !step.retry?.backoffSeconds ? undefined : { ...step.retry, attempts: e.target.value === '' ? undefined : Number(e.target.value) } })} />
        </div>
        <div className="space-y-1.5" data-field="retry.backoffSeconds">
          <Label htmlFor={fid('retry.backoffSeconds')}>Backoff (s)</Label>
          <Input id={fid('retry.backoffSeconds')} type="number" min={0} inputMode="numeric" placeholder="10" value={step.retry?.backoffSeconds ?? ''} disabled={!b.canWrite}
            onChange={(e) => set({ retry: e.target.value === '' && !step.retry?.attempts ? undefined : { ...step.retry, backoffSeconds: e.target.value === '' ? undefined : Number(e.target.value) } })} />
        </div>
      </div>
      <div className="space-y-1.5" data-field="timeoutSeconds">
        <Label htmlFor={fid('timeoutSeconds')}>Timeout (s)</Label>
        <Input id={fid('timeoutSeconds')} type="number" min={1} inputMode="numeric" placeholder="Default" value={step.timeoutSeconds ?? ''} disabled={!b.canWrite} onChange={(e) => set({ timeoutSeconds: e.target.value === '' ? undefined : Number(e.target.value) })} />
      </div>
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <Label htmlFor={fid('disabled')} className="flex-col items-start gap-0.5"><span>Disabled</span><span className="text-xs font-normal text-muted-foreground">Runs skip this step.</span></Label>
        <Switch id={fid('disabled')} checked={!!step.disabled} onCheckedChange={(v) => set({ disabled: v || undefined })} disabled={!b.canWrite} />
      </div>
      {isContainer(step, b.metas.get(step.type)) && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">Branches</p>
          {branchesOf(step, b.metas.get(step.type)).map((br) => <p key={br.key} className="text-muted-foreground"><span className="font-mono text-xs">{br.label}</span>: {br.ids.length ? br.ids.join(', ') : 'empty'}</p>)}
        </div>
      )}
    </>
  )
}

/** Switch cases: add, rename and remove case keys (their branches keep their steps). */
function SwitchCases({ step }: { step: Step }) {
  const b = useBuilder()
  const cases = ((step as { cases?: Record<string, string[]> }).cases ?? {})
  const [draft, setDraft] = useState('')
  const keys = Object.keys(cases)
  const setCases = (next: Record<string, string[]>) => b.edit((d) => updateStep(d, step.id, { cases: next } as Partial<Step>))
  const add = () => { const k = draft.trim(); if (!k || k in cases) return; setCases({ ...cases, [k]: [] }); setDraft('') }
  return (
    <div className="space-y-2 rounded-lg border p-3" data-field="cases">
      <p className="text-sm font-medium">Cases</p>
      <p className="text-xs text-muted-foreground">The branch whose key equals the value runs; otherwise <span className="font-mono">default</span>.</p>
      <ul className="space-y-1">
        {keys.map((k) => (
          <li key={k} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs">{k}</span>
            <span className="text-xs text-muted-foreground">{cases[k].length} step{cases[k].length === 1 ? '' : 's'}</span>
            {b.canWrite && <Button size="icon-sm" variant="ghost" aria-label={`Remove case ${k}`} onClick={() => { const n = { ...cases }; delete n[k]; setCases(n) }}><X /></Button>}
          </li>
        ))}
      </ul>
      {b.canWrite && (
        <div className="flex gap-2">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder="Case value, e.g. eshop" aria-label="New case value" className="h-8" />
          <Button size="sm" variant="outline" onClick={add} disabled={!draft.trim() || draft.trim() in cases}><Plus />Add case</Button>
        </div>
      )}
    </div>
  )
}

/** Hand-made editors for the 0.10 step types (approval assignees and form, the waitFor event). */
function customFields(type: string, triggerTypes: TriggerTypeMeta[]): FormCtx['fields'] {
  if (type === 'approval') return { 'with.assignees': AssigneesField, 'with.form': FormSchemaField }
  if (type === 'waitFor') return { 'with.event': makeEventField(triggerTypes) }
  if (type === 'ai.agent') return { 'with.agent': AgentField } // TES-551 (M2): a picker of the project's custom agents
  return undefined
}
/** forEach takes `concurrency` from 0.10; offered here even when the server's schema does not list it yet. */
function withSchemaFor(type: string, schema: JsonSchema): JsonSchema {
  // The approval's `title` is the task's title; "Title" alone reads like the step's own title above it.
  if (type === 'approval' && schema.properties?.title && !schema.properties.title.title) return { ...schema, properties: { ...schema.properties, title: { ...schema.properties.title, title: 'Task title' } } }
  // TES-551 (M2): the agent's task is a paragraph or more; the budget reads as money.
  if (type === 'ai.agent' && schema.properties?.task) {
    const props: Record<string, JsonSchema> = { ...schema.properties, task: { ...schema.properties.task, 'x-multiline': true } }
    if (props.budgetUsd && !props.budgetUsd.title) props.budgetUsd = { ...props.budgetUsd, title: 'Budget (USD)' }
    return { ...schema, properties: props }
  }
  if (type !== 'forEach' || schema.properties?.concurrency) return schema
  return { ...schema, properties: { ...schema.properties, concurrency: { type: 'integer', minimum: 1, maximum: 10, default: 1, title: 'Items at the same time', description: 'Process up to 10 items at the same time; 1 (the default) runs them one after another. Results keep the item order.', 'x-literal': true } } }
}

/** parallel: the branches, each with its step count; add one, or remove one (its steps move to the main flow). */
function ParallelBranches({ step }: { step: Step }) {
  const b = useBuilder()
  const branches = branchesOf(step, b.metas.get(step.type))
  return (
    <div className="space-y-2 rounded-lg border p-3" data-field="branches">
      <p className="text-sm font-medium">Branches</p>
      <p className="text-xs text-muted-foreground">Every branch runs at the same time; the step ends when all of them have ended. Add steps to a branch on the canvas or in the steps view.</p>
      <ul className="space-y-1">
        {branches.map((br, i) => (
          <li key={br.key} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 text-xs"><span className="font-mono">{br.label}</span>{br.ids.length ? <span className="text-muted-foreground"> · {br.ids.join(', ')}</span> : <span className="text-muted-foreground"> · empty</span>}</span>
            {b.canWrite && <Button size="icon-sm" variant="ghost" aria-label={`Add a step to ${br.label}`} onClick={() => b.addStep({ branch: { parent: step.id, key: br.key } })}><Plus /></Button>}
            {b.canWrite && branches.length > 1 && <Button size="icon-sm" variant="ghost" aria-label={`Remove ${br.label}`} onClick={() => b.edit((d) => removeBranch(d, step.id, i))}><X /></Button>}
          </li>
        ))}
      </ul>
      {b.canWrite && <Button size="sm" variant="outline" onClick={() => b.edit((d) => addBranch(d, step.id))} data-testid="panel-add-branch"><Plus />Add branch</Button>}
    </div>
  )
}

/** Step type descriptions are written for agents (with JSON examples): two lines, then "More". */
function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 160
  return (
    <div className="text-xs text-muted-foreground">
      <p className={cn(!open && long && 'line-clamp-2')}>{text}</p>
      {long && <button type="button" className="mt-0.5 font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</button>}
    </div>
  )
}

/**
 * TES-589: the signing secret of a signed incoming trigger. Whether one is set (never the value); a new random one or
 * the sender's own (Shopify's signing key, a Stripe whsec_…), shown once in the dialog; the previous one stops working.
 */
function SigningSecret() {
  const b = useBuilder()
  const sig = b.extras.incoming?.signature
  const [busy, setBusy] = useState(false)
  const [given, setGiven] = useState('')
  const [once, setOnce] = useState<OnceSecrets | null>(null)
  const [setNow, setSetNow] = useState(false)
  const isSet = setNow || !!sig?.secretSet
  const save = async (secret?: string) => {
    if (isSet && !(await confirmDialog({ title: 'Replace the signing secret?', description: 'Requests signed with the current secret are refused from now on. Give the new one to the sender.', confirmLabel: 'Replace', destructive: true }))) return
    setBusy(true)
    try {
      const r = await automationsApi(b.pid).setHookSecret(b.def.id, secret)
      setGiven('')
      setOnce({ signingSecret: r.secret, header: r.header })
      setSetNow(true)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="hook-signing-secret">
      <p className="font-medium">Signing secret</p>
      <p className="text-xs text-muted-foreground">
        {!b.extras.incoming ? 'Enabling the automation creates one (shown once).' : isSet ? <>Set. Requests need a valid signature{sig?.header ? <> in <code>{sig.header}</code></> : null}; others get 401.</> : 'Not set: every request is refused until you set one.'}
      </p>
      {b.canWrite && b.extras.incoming && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input type="password" autoComplete="off" value={given} onChange={(e) => setGiven(e.target.value)} placeholder="The sender’s secret (optional)" aria-label="The sender’s signing secret" className="h-8 text-xs" />
          <Button size="xs" variant="outline" className="bg-background" disabled={busy || (given.length > 0 && given.length < 16)} onClick={() => void save(given || undefined)} data-testid="set-signing-secret">
            {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}{given ? 'Use this secret' : 'New signing secret'}
          </Button>
        </div>
      )}
      <HookKeyDialog hook={once} onClose={() => setOnce(null)} />
    </div>
  )
}

/** A lost or leaked hook key: a new key (shown once in the dialog); the old URL stops working. */
function RotateHookKey() {
  const b = useBuilder()
  const [busy, setBusy] = useState(false)
  const [hook, setHook] = useState<OnceSecrets | null>(null)
  const rotate = async () => {
    if (!(await confirmDialog({ title: 'Create a new key?', description: 'The current hook URL stops working at once. Give the new URL to every tool that calls this hook.', confirmLabel: 'Create new key', destructive: true }))) return
    setBusy(true)
    try { setHook(await automationsApi(b.pid).rotateHookKey(b.def.id)) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
      <Button size="xs" variant="outline" className="bg-background" disabled={busy} onClick={() => void rotate()} data-testid="rotate-hook-key">{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}New key</Button>
      <HookKeyDialog hook={hook} onClose={() => setHook(null)} />
    </>
  )
}

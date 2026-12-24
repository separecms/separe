// TES-857: the trigger and the steps open in a large dialog (it was a 400 px side panel). The form of each step type is
// built from its schema's form hints: the everyday fields first, "More options" for the rest (what happens on failure,
// retries, skipping it, its id, expressions). On the right: what the step does, the values it can use, and its result
// in the last test. A validation issue focuses its field here.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, ChevronDown, ChevronRight, CopyPlus, Eye, EyeOff, KeyRound, Loader2, Plus, Trash2, TriangleAlert, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { fullDate } from '@/lib/time'
import { automationsApi, summarizeTrigger, type Step, type Trigger, type TriggerType, type TriggerTypeMeta } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { BackButton } from '@/components/app/BackButton'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ValueBox } from './ValueView'
import { pluginFormSchema, stepSummary } from './form-hints'
import { ActionError } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import { SchemaFields, fieldDomId, hasAdvancedFields, issueText, type FormCtx, type JsonSchema } from './SchemaForm'
import { AgentField, AssigneesField, FormSchemaField, eventCompletions, makeEventField } from './StepFields'
import { addBranch, branchesOf, duplicateStep, hasBranchList, removeBranch, renameStep, scopeCompletions, STEP_ID, toggleDisabled, TRIGGER, updateStep } from './graph'
import { groupOf, stepIcon, triggerIcon, TRIGGER_CATEGORIES } from './meta'
import { StepStatusIcon, ConditionWhy } from './RunViews'
import { HookKeyDialog, type OnceSecrets } from './HookKeyDialog'
import { ValuesPanel, ValuesProvider, useValueCatalog } from './values-ui'
import { ConditionWidget } from './Widgets'

/** The dialog of the selected node: the trigger or a step. */
export function NodeDialog() {
  const b = useBuilder()
  const node = b.selection.node
  const step = node && node !== TRIGGER ? b.def.steps.find((s) => s.id === node) : undefined
  const open = node === TRIGGER || !!step
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) b.select(null) }}>
      <DialogContent showCloseButton={false} className="flex h-[min(48rem,calc(100svh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl"
        data-testid="step-dialog" data-node={node ?? undefined} aria-describedby={undefined}
        // The dialog itself takes focus (Tab goes on to the name and the fields): a focused, selected name looks like it wants retyping.
        onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}>
        {node === TRIGGER ? <TriggerEditor /> : step ? <StepEditor key={step.id} step={step} /> : null}
      </DialogContent>
    </Dialog>
  )
}

/** Moves focus to the field a validation issue points at, once the dialog has rendered it. */
function useFocusField(node: string, field: string | undefined, nonce: number | undefined, openMore: () => void) {
  useEffect(() => {
    if (field === undefined || nonce === undefined) return
    const path = node === TRIGGER ? (field ? `trigger.${field}` : 'trigger.type') : field
    const t = setTimeout(() => {
      const find = () => {
        let el = document.getElementById(fieldDomId(node, path)) as HTMLElement | null
        for (let p = path; !el && p.includes('.'); ) { p = p.slice(0, p.lastIndexOf('.')); el = document.getElementById(fieldDomId(node, p)) }
        if (!el) el = document.querySelector(`[data-field="${CSS.escape(path)}"] [contenteditable], [data-field="${CSS.escape(path)}"] input, [data-field="${CSS.escape(path)}"] button`)
        return el
      }
      let el = find()
      if (!el) { openMore(); setTimeout(() => { el = find(); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); el?.focus({ preventScroll: true }) }, 80); return }
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.focus({ preventScroll: true })
    }, 80)
    return () => clearTimeout(t)
  }, [node, field, nonce]) // eslint-disable-line react-hooks/exhaustive-deps
}

function NodeIssues({ node }: { node: string }) {
  const { byNode, select } = useBuilder()
  // A rule being built is incomplete for a moment: the condition builder shows its gaps in place, not as a banner.
  // Empty required fields say so under the field.
  const list = (byNode.get(node) ?? []).filter((i) => i.code !== 'invalid_condition' && i.code !== 'missing_field')
  if (!list.length) return null
  return (
    <ul className="space-y-1" aria-label="Problems in this step" data-testid="node-issues">
      {list.map((i, n) => (
        <li key={n}>
          <button type="button" onClick={() => select(node, node === TRIGGER ? i.path.replace(/^trigger\.?/, '') : i.path.replace(/^steps\[[^\]]+\]\.?|^steps\.[A-Za-z]\w*\.?/, ''))}
            className={cn('flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50', i.level === 'error' ? 'border-destructive/30 bg-destructive/5' : 'border-amber-500/30 bg-amber-500/5')}>
            {i.level === 'error' ? <AlertCircle className="mt-px size-3.5 shrink-0 text-destructive" /> : <TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />}
            <span>{issueText(i)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function Shell({ icon, cls, title, subtitle, issues, children, aside, footer }: {
  icon: ReactNode; cls: string; title: ReactNode; subtitle: ReactNode; issues: ReactNode; children: ReactNode; aside: ReactNode; footer: ReactNode
}) {
  return (
    <>
      <header className="flex items-start gap-3 border-b px-6 py-4">
        <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg', cls)}>{icon}</span>
        <div className="min-w-0 flex-1 space-y-1">{title}<DialogDescription className="truncate">{subtitle}</DialogDescription></div>
        <DialogClose asChild><Button variant="ghost" size="icon-sm" aria-label="Close" data-testid="close-step-dialog"><X /></Button></DialogClose>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-h-0 space-y-6 overflow-y-auto px-6 py-5">{issues}{children}</div>
        <aside className="min-h-0 space-y-5 overflow-y-auto border-l bg-muted/20 px-5 py-5 text-sm">{aside}</aside>
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t px-6 py-3">{footer}</footer>
    </>
  )
}

function MoreOptions({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: ReactNode }) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-lg border">
      <CollapsibleTrigger asChild>
        <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="more-options">
          More options<ChevronDown className={cn('ml-auto size-4 text-muted-foreground transition-transform', open && 'rotate-180')} />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent><div className="space-y-5 border-t px-4 py-4">{children}</div></CollapsibleContent>
    </Collapsible>
  )
}

// ---------------------------------------------------------------- trigger

const CATEGORY_OF = (m: TriggerTypeMeta) => m.category ?? 'other'
/** A stored trigger filter that does something: rules, GROQ text or a fixed true/false (not an empty group). */
const hasCondition = (c: unknown): boolean => {
  if (c === undefined || c === null || c === '') return false
  if (typeof c !== 'object' || Array.isArray(c)) return true
  const o = c as Record<string, unknown>
  for (const k of ['all', 'any']) if (Array.isArray(o[k])) return (o[k] as unknown[]).length > 0
  if ('expr' in o) return String(o.expr ?? '').trim() !== ''
  return Object.keys(o).length > 0
}

function TriggerEditor() {
  const b = useBuilder()
  const p = useProject()
  const t = b.def.trigger
  const meta = b.triggerTypes.find((x) => x.type === t.type)
  const [choosing, setChoosing] = useState(false)
  const [more, setMore] = useState(false)
  const [expressions, setExpressions] = useState(false)
  useFocusField(TRIGGER, b.selection.field, b.selection.nonce, () => setMore(true))
  const Icon = triggerIcon(t.type)
  const groups = useValueCatalog(b.def, TRIGGER, b.stepTypes, b.triggerTypes)
  const completions = useMemo(() => scopeCompletions(b.def, TRIGGER, b.stepTypes, b.triggerTypes), [b.def, b.stepTypes, b.triggerTypes])
  const { type: _type, filter, ...rest } = t as Trigger & Record<string, unknown>
  const setTrigger = (next: Trigger) => b.edit((d) => ({ ...d, trigger: next }))
  const changeType = (type: TriggerType) => { if (type === t.type) { setChoosing(false); return } setTrigger({ type, ...((rest as { dataset?: string }).dataset ? { dataset: (rest as { dataset?: string }).dataset } : {}) } as Trigger); setChoosing(false) }
  const schema = (meta?.schema ?? {}) as JsonSchema
  const ctx: FormCtx = { idPrefix: TRIGGER, pathPrefix: 'trigger', completions, issues: b.issues, secrets: b.secrets, onNewSecret: b.newSecret, disabled: !b.canWrite, expressions }
  const words = summarizeTrigger(t, meta?.title, p.schema)
  const filterSchema = schema.properties?.filter ?? { title: 'Only when', 'x-ui': 'condition' }
  // TES-857: a schedule has no event to test, so "Only start when…" is hidden for it. A rule stored on one (by an agent,
  // in JSON, or from before) still applies, so it stays visible, with what it can read, until it is removed; a rule
  // being edited does not vanish under the cursor when its last row goes.
  const scheduleRules = useRef(false)
  if (t.type !== 'schedule') scheduleRules.current = false
  else if (hasCondition(filter)) scheduleRules.current = true
  const showFilter = t.type !== 'schedule' || scheduleRules.current
  return (
    <ValuesProvider groups={groups}>
      <Shell icon={<Icon className="size-5" />} cls="bg-primary/10 text-primary"
        title={<DialogTitle className="text-lg">When this happens</DialogTitle>} subtitle={words}
        issues={<NodeIssues node={TRIGGER} />}
        aside={<>
                    <ValuesPanel run={b.testRun} />
          {t.type === 'schedule' && b.extras.nextFireAt && <p className="text-muted-foreground">Next run <TimeAgo date={b.extras.nextFireAt} /> ({fullDate(b.extras.nextFireAt)}).</p>}
        </>}
        footer={<><span className="text-xs text-muted-foreground">Changes apply to the draft; save to keep them.</span><Button className="ml-auto" onClick={() => b.select(null)} data-testid="step-done">Done</Button></>}>
        {choosing || !meta ? (
          <TriggerPicker current={t.type} onPick={changeType} onCancel={meta ? () => setChoosing(false) : undefined} />
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-lg border bg-card p-3" data-testid="trigger-type">
              <span className="flex size-9 items-center justify-center rounded-md bg-primary/10 text-primary"><Icon className="size-4" /></span>
              <div className="min-w-0 flex-1"><p className="font-medium">{meta.title}</p><p className="truncate text-xs text-muted-foreground">{meta.summary}</p></div>
              {b.canWrite && <Button size="sm" variant="outline" onClick={() => setChoosing(true)} data-testid="change-trigger">Change</Button>}
            </div>
            <SchemaFields schema={schema} omit={['type', 'filter']} part="basic" value={rest} onChange={(v) => setTrigger({ type: t.type, ...(filter !== undefined ? { filter } : {}), ...v } as Trigger)} ctx={ctx} />
            {showFilter && (
              <section className="space-y-2" data-field="trigger.filter" data-testid="trigger-filter">
                <div>
                  <Label htmlFor={fieldDomId(TRIGGER, 'trigger.filter')} className="text-sm font-medium">{filterSchema.title === 'Only when' ? 'Only start when…' : filterSchema.title}</Label>
                  <p className="text-xs text-muted-foreground">{t.type === 'schedule'
                    ? 'A schedule has no event, so these rules can only read the time of the run. Remove them to run at every scheduled time.'
                    : 'Rules on the event. Leave empty to run every time.'}</p>
                </div>
                <ConditionWidget id={fieldDomId(TRIGGER, 'trigger.filter')} path="trigger.filter" name="filter" schema={filterSchema as JsonSchema} value={filter} label="Only start when"
                  onChange={(v) => setTrigger({ ...(t as object), filter: v } as Trigger)} ctx={{ ...ctx, siblings: rest }} invalid={b.issues.some((i) => i.path.startsWith('trigger.filter') && i.level === 'error')} />
              </section>
            )}
            {t.type === 'incoming' && <IncomingUrl />}
            {t.type === 'incoming' && (t as { signature?: { scheme?: string } }).signature?.scheme && <SigningSecret />}
            <MoreOptions open={more} onOpenChange={setMore}>
              {hasAdvancedFields(schema) && <SchemaFields schema={schema} omit={['type', 'filter']} part="advanced" value={rest} onChange={(v) => setTrigger({ type: t.type, ...(filter !== undefined ? { filter } : {}), ...v } as Trigger)} ctx={ctx} />}
              <ExpressionsSwitch on={expressions} onChange={setExpressions} />
            </MoreOptions>
          </>
        )}
      </Shell>
    </ValuesProvider>
  )
}

function TriggerPicker({ current, onPick, onCancel }: { current: string; onPick: (t: TriggerType) => void; onCancel?: () => void }) {
  const b = useBuilder()
  return (
    <div className="space-y-5" data-testid="trigger-picker">
      <div className="flex items-center gap-2">
        {onCancel && <BackButton onClick={onCancel} />}
        <div><p className="font-medium">What starts this automation?</p><p className="text-xs text-muted-foreground">Pick one; you set the details next.</p></div>
      </div>
      {TRIGGER_CATEGORIES.map((c) => {
        const list = b.triggerTypes.filter((m) => CATEGORY_OF(m) === c.id)
        if (!list.length) return null
        return (
          <section key={c.id} className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{c.label}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {list.map((m) => {
                const Icon = triggerIcon(m.type)
                return (
                  <button key={m.type} type="button" onClick={() => onPick(m.type as TriggerType)} disabled={!b.canWrite} data-trigger-type={m.type}
                    className={cn('flex items-start gap-3 rounded-lg border bg-card p-3 text-left outline-none transition-colors hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50', m.type === current && 'border-primary/50 bg-primary/5')}>
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><Icon className="size-4" /></span>
                    <span className="min-w-0"><span className="block font-medium">{m.title}</span><span className="line-clamp-2 text-xs text-muted-foreground">{m.summary ?? m.description}</span></span>
                  </button>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function ExpressionsSwitch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-4 rounded-lg border px-3 py-2.5">
      <span className="space-y-0.5"><span className="block text-sm font-medium">Expressions</span><span className="block text-xs text-muted-foreground">Offer GROQ expressions and secrets on every field, for values the lists do not have.</span></span>
      <Switch checked={on} onCheckedChange={onChange} aria-label="Expressions" data-testid="expressions-switch" />
    </label>
  )
}

function IncomingUrl() {
  const b = useBuilder()
  return (
    <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="incoming-url">
      <p className="font-medium">Address to send data to</p>
      {b.extras.incoming?.url
        ? <><code className="block text-xs break-all">{b.extras.incoming.url}</code><p className="text-xs text-muted-foreground"><code>:key</code> stands for the secret key, shown once when the automation was first turned on (lost it? create a new key). Send JSON (at most 64 KB) with POST; steps read it as “Data received”.</p>{b.canWrite && <RotateHookKey />}</>
        : <p className="text-xs text-muted-foreground">Turn the automation on to create the address and its secret key (shown once).</p>}
    </div>
  )
}

// ---------------------------------------------------------------- step

function StepEditor({ step }: { step: Step }) {
  const b = useBuilder()
  const meta = b.metas.get(step.type)
  const g = groupOf(meta?.group)
  const Icon = stepIcon(step.type, meta?.group)
  const [more, setMore] = useState(false)
  const [expressions, setExpressions] = useState(false)
  useFocusField(step.id, b.selection.field, b.selection.nonce, () => setMore(true))
  const groups = useValueCatalog(b.def, step.id, b.stepTypes, b.triggerTypes)
  const eventType = step.type === 'waitFor' ? (step.with as { event?: { type?: unknown } } | undefined)?.event?.type : undefined
  const completions = useMemo(() => [
    ...scopeCompletions(b.def, step.id, b.stepTypes, b.triggerTypes),
    ...(step.type === 'waitFor' ? eventCompletions(eventType, b.triggerTypes) : []),
  ], [b.def, step.id, step.type, eventType, b.stepTypes, b.triggerTypes])
  const fields = useMemo(() => customFields(step.type, b.triggerTypes), [step.type, b.triggerTypes])
  const withSchema = useMemo(() => (meta ? withSchemaFor(step.type, meta.withSchema as JsonSchema) : null), [meta, step.type])
  const issues = (b.byNode.get(step.id) ?? []).map((i) => ({ ...i, path: i.path.replace(/^steps\[[^\]]+\]\.?|^steps\.[A-Za-z]\w*\.?/, '') }))
  const set = (patch: Partial<Step>) => b.edit((d) => updateStep(d, step.id, patch))
  const testStep = b.testRun?.steps.filter((s) => s.stepId === step.id) ?? []
  const ctx: FormCtx = { idPrefix: step.id, pathPrefix: 'with', completions, issues, secrets: b.secrets, onNewSecret: b.newSecret, disabled: !b.canWrite, fields, expressions }
  const value = (step.with ?? {}) as Record<string, unknown>
  const onWith = (v: Record<string, unknown>) => set({ with: Object.keys(v).length ? v as Step['with'] : undefined })
  return (
    <ValuesProvider groups={groups}>
      <Shell icon={<Icon className="size-5" />} cls={g.cls}
        title={<>
          <DialogTitle className="sr-only">{step.title || meta?.title || step.type}</DialogTitle>
          <Input value={step.title ?? ''} placeholder={meta?.title ?? 'Step name'} onChange={(e) => set({ title: e.target.value || undefined })} disabled={!b.canWrite}
            aria-label="Step name" id={fieldDomId(step.id, 'title')} data-testid="step-title"
            className="h-8 border-transparent px-1.5 text-lg font-semibold shadow-none md:text-lg hover:border-input focus-visible:border-ring dark:bg-transparent" />
        </>}
        subtitle={<span className="px-1.5">{!meta ? 'Unknown step type' : step.title && step.title !== meta.title ? meta.title : stepSummary(meta) ?? ''}{step.disabled ? ' · skipped in runs' : ''}</span>}
        issues={<NodeIssues node={step.id} />}
        aside={<>
          <section className="space-y-1.5">
            <h3 className="font-medium">What it does</h3>
            <p className="text-muted-foreground">{stepSummary(meta) ?? meta?.description ?? 'This step type is not registered.'}</p>
            {meta && meta.sideEffect !== 'none' && <p className="text-xs text-muted-foreground">{meta.sideEffect === 'external' ? 'It reaches people or other services. Tests skip it unless you tick it.' : 'It changes content. Tests simulate it unless you tick it.'}</p>}
          </section>
          {testStep.length > 0 && <LastTest steps={testStep} meta={meta} />}
          <ValuesPanel run={b.testRun} />
        </>}
        footer={b.canWrite ? <>
          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => { b.select(null); b.removeStep(step.id) }} data-testid="delete-step"><Trash2 />Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => { const r = duplicateStep(b.def, step.id, b.metas); b.edit(() => r.def); b.select(r.id) }}><CopyPlus />Duplicate</Button>
          <Button size="sm" variant="ghost" onClick={() => b.edit((d) => toggleDisabled(d, step.id))} data-testid="skip-step">{step.disabled ? <><Eye />Run it again</> : <><EyeOff />Skip in runs</>}</Button>
          <Button className="ml-auto" onClick={() => b.select(null)} data-testid="step-done">Done</Button>
        </> : <Button className="ml-auto" onClick={() => b.select(null)}>Close</Button>}>
        {meta && withSchema ? (
          <SchemaFields schema={withSchema} value={value} onChange={onWith} ctx={ctx} part="basic" />
        ) : <p className="text-sm text-destructive">This step type is not registered{step.type.startsWith('plugin:') ? '; turn its plugin on in Settings › Modules & plugins' : ''}. Edit it as JSON (⋯ › Edit as JSON) or delete it.</p>}
        {step.type === 'if' && <NextSteps step={step} />}
        {step.type === 'switch' && <SwitchCases step={step} />}
        {hasBranchList(step, meta) && <ParallelBranches step={step} />}
        <MoreOptions open={more} onOpenChange={setMore}>
          {withSchema && hasAdvancedFields(withSchema) && <SchemaFields schema={withSchema} value={value} onChange={onWith} ctx={ctx} part="advanced" />}
          <FlowSettings step={step} />
          <StepId step={step} />
          <ExpressionsSwitch on={expressions} onChange={setExpressions} />
        </MoreOptions>
      </Shell>
    </ValuesProvider>
  )
}

function LastTest({ steps, meta }: { steps: NonNullable<ReturnType<typeof useBuilder>['testRun']>['steps']; meta?: { outputSchema?: unknown } }) {
  const last = steps[steps.length - 1]
  const out = last.output as { explain?: unknown } | undefined
  return (
    <section className="space-y-2" data-testid="step-last-test">
      <h3 className="flex items-center gap-1.5 font-medium"><StepStatusIcon status={last.status} className="[&_svg]:size-3.5" />In the last test</h3>
      {steps.length > 1 && <p className="text-xs text-muted-foreground">Ran {steps.length} times (once per item); the last one:</p>}
      {last.error && <ActionError error={last.error} />}
      {last.dryRun && last.dryRun !== 'ran' && <p className="text-xs text-muted-foreground">{last.dryRun === 'skipped' ? 'Not sent: tests skip it. The result is an example.' : 'Simulated: nothing changed.'}</p>}
      {out?.explain ? <ConditionWhy explain={out.explain as never} /> : null}
      {last.output !== undefined && <ValueBox label="Result" value={last.output} schema={meta?.outputSchema} testId="step-last-output" />}
    </section>
  )
}

function StepId({ step }: { step: Step }) {
  const b = useBuilder()
  const [idDraft, setIdDraft] = useState(step.id)
  useEffect(() => setIdDraft(step.id), [step.id])
  const idError = idDraft !== step.id && (!STEP_ID.test(idDraft) ? 'Start with a letter; letters, digits and _ only.' : b.def.steps.some((s) => s.id === idDraft) ? 'Another step has this id.' : null)
  const commit = () => { if (idDraft !== step.id && !idError) { b.edit((d) => renameStep(d, step.id, idDraft, b.metas)); b.select(idDraft) } else setIdDraft(step.id) }
  const id = fieldDomId(step.id, 'id')
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Step id</Label>
      <Input id={id} value={idDraft} onChange={(e) => setIdDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } else if (e.key === 'Escape') { e.stopPropagation(); setIdDraft(step.id) } }}
        className="max-w-64 font-mono text-xs" aria-invalid={!!idError || undefined} aria-describedby={`${id}-h`} disabled={!b.canWrite} />
      <p id={`${id}-h`} className={cn('text-xs', idError ? 'text-destructive' : 'text-muted-foreground')}>{idError || 'Agents and expressions name the step by it. Values inserted from this step follow a new id.'}</p>
    </div>
  )
}

function FlowSettings({ step }: { step: Step }) {
  const b = useBuilder()
  const set = (patch: Partial<Step>) => b.edit((d) => updateStep(d, step.id, patch))
  const others = b.def.steps.filter((s) => s.id !== step.id)
  const nameOf = (s: Step) => s.title || b.metas.get(s.type)?.title || s.id
  const nextVal = step.next === undefined ? '__default' : step.next === null ? '__end' : step.next
  const onErr = step.onError ?? '__default'
  const fid = (p: string) => fieldDomId(step.id, p)
  const issueFor = (p: string) => (b.byNode.get(step.id) ?? []).find((i) => i.path.endsWith(`.${p}`))
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <div className="space-y-1.5" data-field="onError">
        <Label htmlFor={fid('onError')}>If it fails</Label>
        <Select value={onErr} onValueChange={(v) => set({ onError: v === '__default' ? undefined : v as Step['onError'] })} disabled={!b.canWrite}>
          <SelectTrigger id={fid('onError')} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">As the automation is set ({b.def.settings?.onError === 'continue' ? 'carry on' : 'stop'})</SelectItem>
            <SelectItem value="stop">Stop the run</SelectItem>
            <SelectItem value="continue">Carry on with the next step</SelectItem>
            {others.map((s) => <SelectItem key={s.id} value={`goto:${s.id}`}>Go to “{nameOf(s)}”</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5" data-field="next">
        <Label htmlFor={fid('next')}>Then</Label>
        <Select value={nextVal} onValueChange={(v) => set({ next: v === '__default' ? undefined : v === '__end' ? null : v })} disabled={!b.canWrite}>
          <SelectTrigger id={fid('next')} className="w-full" aria-invalid={!!issueFor('next') || undefined}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">Go on with the step below</SelectItem>
            <SelectItem value="__end">End here</SelectItem>
            {others.map((s) => <SelectItem key={s.id} value={s.id}>Jump to “{nameOf(s)}”</SelectItem>)}
          </SelectContent>
        </Select>
        {issueFor('next') && <p className="text-xs text-destructive">{issueFor('next')!.message}</p>}
      </div>
      <div className="space-y-1.5" data-field="retry.attempts">
        <Label htmlFor={fid('retry.attempts')}>Try again after a failure</Label>
        <Select value={String(step.retry?.attempts ?? 0)} onValueChange={(v) => set({ retry: v === '0' ? undefined : { ...step.retry, attempts: Number(v) } })} disabled={!b.canWrite}>
          <SelectTrigger id={fid('retry.attempts')} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>{[0, 1, 2, 3, 5, 10].map((n) => <SelectItem key={n} value={String(n)}>{n === 0 ? 'No' : `Up to ${n} time${n === 1 ? '' : 's'}`}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5" data-field="timeoutSeconds">
        <Label htmlFor={fid('timeoutSeconds')}>Give up after (seconds)</Label>
        <Input id={fid('timeoutSeconds')} type="number" min={1} inputMode="numeric" placeholder="The default" value={step.timeoutSeconds ?? ''} disabled={!b.canWrite} onChange={(e) => set({ timeoutSeconds: e.target.value === '' ? undefined : Number(e.target.value) })} />
      </div>
    </div>
  )
}

/** If / else: where the run goes each way, so the rules and what they lead to read as one sentence. */
function NextSteps({ step }: { step: Step }) {
  const b = useBuilder()
  const branches = branchesOf(step, b.metas.get(step.type))
  const nameOf = (id: string) => { const s = b.def.steps.find((x) => x.id === id); return s ? s.title || b.metas.get(s.type)?.title || id : id }
  return (
    <section className="space-y-1.5" data-testid="next-steps" aria-labelledby={`${step.id}-next-title`}>
      <h3 id={`${step.id}-next-title`} className="text-sm font-medium">What happens next</h3>
      <ul className="divide-y rounded-xl border bg-card">
        {branches.map((br) => {
          const yes = br.key === 'then'
          return (
            <li key={br.key} className="flex min-h-12 items-center gap-3 px-3 py-1.5 text-sm" data-next={br.key}>
              <span className="flex w-28 shrink-0 items-center gap-2 font-medium">{yes ? <Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <X className="size-4 text-muted-foreground" aria-hidden />}{yes ? 'If true' : 'Otherwise'}</span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                {br.ids.length ? br.ids.map((id, i) => <Fragment key={id}>{i > 0 && <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />}<Button type="button" size="sm" variant="ghost" className="max-w-56 px-2 font-normal" onClick={() => b.select(id)}><span className="truncate">{nameOf(id)}</span></Button></Fragment>)
                  : <span className="px-2 text-muted-foreground">No steps: the run goes on</span>}
              </span>
              {b.canWrite && <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" aria-label={`Add a step to “${yes ? 'If true' : 'Otherwise'}”`} onClick={() => b.addStep({ branch: { parent: step.id, key: br.key } })}><Plus />Add a step</Button>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Choose a path by value: the values and their paths (each path keeps its steps). */
function SwitchCases({ step }: { step: Step }) {
  const b = useBuilder()
  const cases = ((step as { cases?: Record<string, string[]> }).cases ?? {})
  const [draft, setDraft] = useState('')
  const keys = Object.keys(cases)
  const setCases = (next: Record<string, string[]>) => b.edit((d) => updateStep(d, step.id, { cases: next } as Partial<Step>))
  const add = () => { const k = draft.trim(); if (!k || k in cases) return; setCases({ ...cases, [k]: [] }); setDraft('') }
  return (
    <div className="space-y-2" data-field="cases">
      <p className="text-sm font-medium">Paths</p>
      <p className="text-xs text-muted-foreground">The path whose value equals the value above runs; otherwise the “Other” path. Add steps to a path on the canvas.</p>
      <ul className="space-y-1">
        {keys.map((k) => (
          <li key={k} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-md border bg-card px-2.5 py-1.5 text-sm">When it is “{k}”</span>
            <span className="text-xs text-muted-foreground">{cases[k].length} step{cases[k].length === 1 ? '' : 's'}</span>
            {b.canWrite && <Button size="icon-sm" variant="ghost" aria-label={`Remove the path ${k}`} onClick={() => { const n = { ...cases }; delete n[k]; setCases(n) }}><X /></Button>}
          </li>
        ))}
      </ul>
      {b.canWrite && (
        <div className="flex gap-2">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder="A value, e.g. news" aria-label="New path value" className="h-8 max-w-64" />
          <Button size="sm" variant="outline" onClick={add} disabled={!draft.trim() || draft.trim() in cases}><Plus />Add path</Button>
        </div>
      )}
    </div>
  )
}

/** Hand-made editors (approval assignees and form, the waitFor event, the custom agent). */
function customFields(type: string, triggerTypes: TriggerTypeMeta[]): FormCtx['fields'] {
  if (type === 'approval') return { 'with.assignees': AssigneesField, 'with.form': FormSchemaField }
  if (type === 'waitFor') return { 'with.event': makeEventField(triggerTypes) }
  if (type === 'ai.agent') return { 'with.agent': AgentField } // TES-551 (M2): a picker of the project's custom agents
  return undefined
}
/** forEach takes `concurrency`; offered even when the server's schema does not list it. A plugin step's fields get the
 *  form hints its schema allows where the plugin gave none (form-hints.ts). */
function withSchemaFor(type: string, schema: JsonSchema): JsonSchema {
  if (type.startsWith('plugin:')) return pluginFormSchema(schema)
  if (type !== 'forEach' || schema.properties?.concurrency) return schema
  return { ...schema, properties: { ...schema.properties, concurrency: { type: 'integer', minimum: 1, maximum: 10, default: 1, title: 'Items at the same time', description: 'Up to 10 at once; 1 runs them one after another.', 'x-literal': true, 'x-advanced': true } } }
}

/** Run side by side: the branches, each with its step count; add one, or remove one (its steps move to the main flow). */
function ParallelBranches({ step }: { step: Step }) {
  const b = useBuilder()
  const branches = branchesOf(step, b.metas.get(step.type))
  return (
    <div className="space-y-2" data-field="branches">
      <p className="text-sm font-medium">Branches</p>
      <p className="text-xs text-muted-foreground">Every branch runs at the same time; the step ends when all of them have ended.</p>
      <ul className="space-y-1">
        {branches.map((br, i) => (
          <li key={br.key} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-md border bg-card px-2.5 py-1.5 text-sm">{br.label}<span className="text-muted-foreground"> · {br.ids.length ? `${br.ids.length} step${br.ids.length === 1 ? '' : 's'}` : 'empty'}</span></span>
            {b.canWrite && <Button size="icon-sm" variant="ghost" aria-label={`Add a step to ${br.label}`} onClick={() => b.addStep({ branch: { parent: step.id, key: br.key } })}><Plus /></Button>}
            {b.canWrite && branches.length > 1 && <Button size="icon-sm" variant="ghost" aria-label={`Remove ${br.label}`} onClick={() => b.edit((d) => removeBranch(d, step.id, i))}><X /></Button>}
          </li>
        ))}
      </ul>
      {b.canWrite && <Button size="sm" variant="outline" onClick={() => b.edit((d) => addBranch(d, step.id))} data-testid="panel-add-branch"><Plus />Add branch</Button>}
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
        {!b.extras.incoming ? 'Turning the automation on creates one (shown once).' : isSet ? <>Set. Requests need a valid signature{sig?.header ? <> in <code>{sig.header}</code></> : null}; others are refused.</> : 'Not set: every request is refused until you set one.'}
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
    if (!(await confirmDialog({ title: 'Create a new key?', description: 'The current address stops working at once. Give the new one to every tool that calls it.', confirmLabel: 'Create new key', destructive: true }))) return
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

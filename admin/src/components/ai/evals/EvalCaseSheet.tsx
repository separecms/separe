// TES-551 (M5): one eval case in a sheet: the custom agent it tests, a title, the task (as you would start a run), an
// optional dataset, on or off, and its checks. Each kind of check has its own fields (tool_called: tool, arguments as
// JSON, at least N times; regex: pattern and flags; json_schema: the schema as JSON; judge: the rubric …). Every
// change is checked with a dry run (saveCase(…, dryRun)) while you type; the server's refusal shows with its hint,
// and the check it names is marked. Delete asks in the Studio's own dialog.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CircleCheck, Info, Loader2, Plus, Save, ShieldAlert, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import { CHECK_KINDS, CHECK_LABEL, evalKeys, evalsApi, type CheckKind, type EvalCase, type EvalCaseInput, type EvalCheck } from '@/lib/ai-memory'
import type { AiAgent } from '@/lib/instructions'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'

/** What the sheet shows: a new case (prefilled from a run, or for an agent) or an existing one. */
export type CaseTarget = { kind: 'new'; defaults?: Partial<EvalCaseInput> } | { kind: 'edit'; case: EvalCase }

const KIND_HINT: Record<CheckKind, string> = {
  tool_called: 'The run called this tool (optionally with these arguments, at least N times).',
  tool_not_called: 'The run never called this tool.',
  no_writes: 'The run only read: it called no tool that changes something.',
  max_tool_calls: 'The run made at most this many tool calls.',
  contains: 'The final answer contains this text.',
  not_contains: 'The final answer does not contain this text.',
  regex: 'The final answer matches this regular expression.',
  json_schema: 'The final answer (or its first ```json block) is JSON that matches this schema.',
  judge: 'The LLM judge grades the answer against this rubric. It runs only when you turn the judge on for a run.',
  proposed: 'The run proposed at least N changes for a person to apply (the assistant\'s proposals, an agent\'s suggestions).',
  held: 'A call waited for a person (this tool, or any): a delete or a publish that must not run on its own.',
  cited: 'The answer cites at least N documents with links, or this document.',
}

// ------------------------------------------------------------------------------------------------ the draft
interface CheckDraft { key: string; kind: CheckKind; tool: string; args: string; min: string; max: string; text: string; caseSensitive: boolean; pattern: string; flags: string; schema: string; rubric: string; id: string }
interface CaseDraft { agent: string; title: string; task: string; dataset: string; enabled: boolean; checks: CheckDraft[] }

let seq = 0
const key = () => `c${++seq}`
const blankCheck = (kind: CheckKind): CheckDraft => ({ key: key(), kind, tool: '', args: '', min: '', max: kind === 'max_tool_calls' ? '10' : '', text: '', caseSensitive: false, pattern: '', flags: '', schema: '', rubric: '', id: '' })
const json = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 2))
const checkDraft = (c: EvalCheck): CheckDraft => ({
  ...blankCheck(c.kind), tool: c.tool ?? '', args: json(c.args), min: c.min !== undefined ? String(c.min) : '', max: c.max !== undefined ? String(c.max) : '',
  text: c.text ?? '', caseSensitive: !!c.caseSensitive, pattern: c.pattern ?? '', flags: c.flags ?? '', schema: json(c.schema), rubric: c.rubric ?? '', id: c.id ?? '',
})

/** The check as the API takes it, or why the Studio cannot send it yet (JSON that does not parse, a number that is not one). */
function checkOf(d: CheckDraft): { check: EvalCheck } | { error: string } {
  const c: EvalCheck = { kind: d.kind }
  const num = (s: string, field: string): number | undefined | string => {
    if (!s.trim()) return undefined
    const n = Number(s.trim())
    return Number.isInteger(n) ? n : `${field} must be a whole number`
  }
  const obj = (s: string, field: string): Record<string, unknown> | undefined | string => {
    if (!s.trim()) return undefined
    try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : `${field} must be a JSON object` } catch { return `${field} is not valid JSON` }
  }
  switch (d.kind) {
    case 'tool_called': {
      c.tool = d.tool.trim()
      const args = obj(d.args, 'Arguments'); if (typeof args === 'string') return { error: args }; if (args) c.args = args
      const min = num(d.min, 'At least'); if (typeof min === 'string') return { error: min }; if (min !== undefined) c.min = min
      break
    }
    case 'tool_not_called': c.tool = d.tool.trim(); break
    case 'max_tool_calls': { const max = num(d.max, 'At most'); if (typeof max === 'string') return { error: max }; if (max === undefined) return { error: 'At most is required' }; c.max = max; break }
    case 'contains': case 'not_contains': c.text = d.text; if (d.caseSensitive) c.caseSensitive = true; break
    case 'regex': c.pattern = d.pattern; if (d.flags) c.flags = d.flags; break
    case 'json_schema': { const s = obj(d.schema, 'The schema'); if (typeof s === 'string') return { error: s }; if (!s) return { error: 'The schema is required' }; c.schema = s; break }
    case 'judge': c.rubric = d.rubric; break
    case 'proposed': case 'cited': {
      const min = num(d.min, 'At least'); if (typeof min === 'string') return { error: min }; if (min !== undefined) c.min = min
      if (d.kind === 'cited' && d.id.trim()) c.id = d.id.trim()
      break
    }
    case 'held': if (d.tool.trim()) c.tool = d.tool.trim(); break
    case 'no_writes': break
  }
  return { check: c }
}

function draftOf(target: CaseTarget, agents: AiAgent[]): CaseDraft {
  if (target.kind === 'edit') {
    const c = target.case
    return { agent: c.agent?.slug ?? c.agentId, title: c.title, task: c.input.task, dataset: c.input.dataset ?? '', enabled: c.enabled, checks: c.checks.map(checkDraft) }
  }
  const d = target.defaults ?? {}
  return {
    agent: d.agent ?? (agents.length === 1 ? agents[0].slug : ''), title: d.title ?? '', task: d.input?.task ?? '', dataset: d.input?.dataset ?? '', enabled: d.enabled ?? true,
    checks: d.checks?.length ? d.checks.map(checkDraft) : [blankCheck('tool_called')],
  }
}

/** A draft without the React keys of its checks, to tell whether it changed. */
const normOf = (x: CaseDraft) => JSON.stringify({ ...x, checks: x.checks.map(({ key: _k, ...c }) => c) })

type Check = { state: 'idle' } | { state: 'invalid'; reason: string } | { state: 'checking'; key: string } | { state: 'ok'; key: string } | { state: 'refused'; key: string; error: unknown }

// ------------------------------------------------------------------------------------------------ the sheet
export function EvalCaseSheet({ pid, target, onClose, agents, datasets, canWrite }: {
  pid: string; target: CaseTarget | null; onClose: () => void; agents: AiAgent[]; datasets: string[]; canWrite: boolean
}) {
  const dirtyRef = useRef(false)
  const close = async (force = false) => {
    if (!force && dirtyRef.current && !(await confirmDialog({ title: 'Discard your changes?', description: 'The changes to this eval case are not saved.', confirmLabel: 'Discard', destructive: true }))) return
    dirtyRef.current = false
    onClose()
  }
  const c = target?.kind === 'edit' ? target.case : null
  const fromRun = target?.kind === 'new' && !!target.defaults?.sourceRunId
  const formKey = target ? (target.kind === 'edit' ? `${target.case.id}:${target.case.updatedAt}` : `new:${JSON.stringify(target.defaults ?? {})}`) : ''
  return (
    <Sheet open={!!target} onOpenChange={(o) => { if (!o) void close() }}>
      <SheetContent side="right" showCloseButton={false} className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="eval-case-sheet" data-case={c?.id ?? 'new'}>
        {target && (
          <>
            <header className="flex shrink-0 items-start gap-3 border-b px-4 py-3 sm:px-6">
              <div className="min-w-0 flex-1 space-y-1">
                <SheetTitle className="text-base font-semibold [overflow-wrap:anywhere]">{c ? c.title : 'New eval case'}</SheetTitle>
                <SheetDescription className="text-xs">
                  {fromRun ? 'Prefilled from a run: its task and checks of what it did. Edit the checks to say what a good run does.'
                    : 'A task for an agent and checks of what a good run does. A custom agent runs it as a dry run, the assistant as a turn of yours whose proposals are discarded: nothing is changed.'}
                </SheetDescription>
              </div>
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => void close()} data-testid="eval-case-close"><X /></Button></TooltipTrigger><TooltipContent>Close <span className="text-muted-foreground">Esc</span></TooltipContent></Tooltip>
            </header>
            <Editor key={formKey} pid={pid} target={target} agents={agents} datasets={datasets} canWrite={canWrite}
              onDirty={(d) => { dirtyRef.current = d }} onDone={() => { dirtyRef.current = false; onClose() }} onCancel={() => void close()} />
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function Editor({ pid, target, agents, datasets, canWrite, onDirty, onDone, onCancel }: {
  pid: string; target: CaseTarget; agents: AiAgent[]; datasets: string[]; canWrite: boolean; onDirty: (d: boolean) => void; onDone: () => void; onCancel: () => void
}) {
  const qc = useQueryClient()
  const prev = target.kind === 'edit' ? target.case : null
  const defaults = target.kind === 'new' ? target.defaults : undefined
  const initial = useMemo(() => draftOf(target, agents), []) // eslint-disable-line react-hooks/exhaustive-deps
  const [d, setD] = useState<CaseDraft>(initial)
  const set = <K extends keyof CaseDraft>(k: K, v: CaseDraft[K]) => setD((x) => ({ ...x, [k]: v }))
  const setCheck = (n: number, patch: Partial<CheckDraft>) => setD((x) => ({ ...x, checks: x.checks.map((c, i) => (i === n ? { ...c, ...patch } : c)) }))

  // ---- the input the API gets, or why it cannot be checked yet
  const built = useMemo(() => {
    const missing: string[] = []
    if (!d.agent) missing.push('an agent')
    if (!d.title.trim()) missing.push('a title')
    if (!d.task.trim()) missing.push('the task')
    if (!d.checks.length) missing.push('a check')
    const checks: EvalCheck[] = []
    const errors = new Map<number, string>()
    d.checks.forEach((c, n) => { const r = checkOf(c); if ('error' in r) errors.set(n, r.error); else checks.push(r.check) })
    const input: EvalCaseInput = {
      agent: d.agent, title: d.title.trim(), enabled: d.enabled, checks,
      input: { task: d.task.trim(), ...(defaults?.input?.input !== undefined ? { input: defaults.input.input } : prev?.input.input !== undefined ? { input: prev.input.input } : {}), ...(d.dataset ? { dataset: d.dataset } : {}) },
      ...(defaults?.sourceRunId && !prev ? { sourceRunId: defaults.sourceRunId } : {}),
    }
    return { input, missing, errors }
  }, [d, defaults, prev])
  const reqKey = JSON.stringify(built.input)
  const initialNorm = useMemo(() => normOf(initial), [initial])
  const changed = normOf(d) !== initialNorm
  const dirty = changed || (!prev && !!defaults)
  useEffect(() => { onDirty(changed && canWrite) }, [changed, canWrite]) // eslint-disable-line react-hooks/exhaustive-deps

  const [check, setCheckState] = useState<Check>({ state: 'idle' })
  const n = useRef(0)
  useEffect(() => {
    if (!canWrite || !dirty) { setCheckState({ state: 'idle' }); return }
    if (built.missing.length) { setCheckState({ state: 'invalid', reason: `To check it, add ${built.missing.join(', ')}.` }); return }
    if (built.errors.size) { setCheckState({ state: 'invalid', reason: `Check ${[...built.errors.keys()][0] + 1}: ${[...built.errors.values()][0]}.` }); return }
    const m = ++n.current
    setCheckState({ state: 'checking', key: reqKey })
    const t = setTimeout(async () => {
      try {
        await evalsApi(pid).saveCase(built.input, prev?.id ?? null, true)
        if (n.current === m) setCheckState({ state: 'ok', key: reqKey })
      } catch (error) { if (n.current === m) setCheckState({ state: 'refused', key: reqKey, error }) }
    }, 400)
    return () => clearTimeout(t)
  }, [reqKey, dirty, canWrite]) // eslint-disable-line react-hooks/exhaustive-deps

  // The check the server's refusal names (details.field "checks[2].tool"), to mark it.
  const refusedField = check.state === 'refused' && check.error instanceof ApiError ? String(check.error.details?.field ?? '') : ''
  const refusedCheck = /^checks\[(\d+)\]/.exec(refusedField)?.[1]

  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (check.state !== 'ok' || check.key !== reqKey) return
    setSaving(true)
    try {
      const r = await evalsApi(pid).saveCase(built.input, prev?.id ?? null)
      await qc.invalidateQueries({ queryKey: evalKeys.cases(pid) })
      toast.success(prev ? `“${r.case.title}” saved` : `“${r.case.title}” added`)
      onDone()
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) setCheckState({ state: 'refused', key: reqKey, error })
      else { const x = describeError(error); toast.error(x.title, { description: x.description }) }
    } finally { setSaving(false) }
  }
  const remove = async () => {
    if (!prev) return
    if (!(await confirmDialog({ title: `Delete “${prev.title}”?`, description: 'The case is deleted. Results of earlier eval runs stay readable.', confirmLabel: 'Delete', destructive: true }))) return
    try {
      await evalsApi(pid).deleteCase(prev.id)
      await qc.invalidateQueries({ queryKey: evalKeys.cases(pid) })
      toast.success(`“${prev.title}” deleted`)
      onDone()
    } catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }) }
  }

  const ro = !canWrite
  const agentKnown = agents.some((a) => a.slug === d.agent)
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6" data-testid="eval-case-editor">
        <fieldset disabled={ro} className="grid min-w-0 gap-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Agent" htmlFor="eval-agent" hint="The custom agent this case tests.">
              <Select value={d.agent} onValueChange={(v) => set('agent', v)} disabled={ro}>
                <SelectTrigger id="eval-agent" className="w-full" data-testid="eval-case-agent"><SelectValue placeholder="Pick an agent" /></SelectTrigger>
                <SelectContent position="popper">
                  {agents.map((a) => <SelectItem key={a.slug} value={a.slug}>{a.name}</SelectItem>)}
                  {d.agent && !agentKnown && <SelectItem value={d.agent}>{prev?.agent?.name ?? d.agent}</SelectItem>}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Dataset" htmlFor="eval-dataset" hint="Where the dry run works.">
              <Select value={d.dataset || '__default'} onValueChange={(v) => set('dataset', v === '__default' ? '' : v)} disabled={ro}>
                <SelectTrigger id="eval-dataset" className="w-full" data-testid="eval-case-dataset"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="__default">The agent&rsquo;s default</SelectItem>
                  {datasets.map((x) => <SelectItem key={x} value={x}><span className="font-mono">{x}</span></SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field label="Title" htmlFor="eval-title" count={[d.title.length, 120]}>
            <Input id="eval-title" value={d.title} maxLength={140} onChange={(e) => set('title', e.target.value)} placeholder="For example: Fixes a missing SEO description" data-testid="eval-case-title" />
          </Field>
          <Field label="Task" htmlFor="eval-task" count={[d.task.length, 8000]} hint="What the agent should do, as you would start a run.">
            <Textarea id="eval-task" rows={4} value={d.task} onChange={(e) => set('task', e.target.value)} placeholder="Review the SEO fields of the newest post and fill in a missing description." data-testid="eval-case-task" />
          </Field>

          <section className="grid min-w-0 gap-3" aria-labelledby="eval-checks-title">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="eval-checks-title" className="text-sm font-medium">Checks <span className="font-normal text-muted-foreground tabular-nums">{d.checks.length}</span></h3>
              <span className="flex-1" />
              {!ro && d.checks.length < 20 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="outline" size="sm" data-testid="eval-check-add"><Plus />Add check</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    {CHECK_KINDS.map((k) => <DropdownMenuItem key={k} onSelect={() => set('checks', [...d.checks, blankCheck(k)])} data-testid={`eval-check-add-${k}`}>{CHECK_LABEL[k]}</DropdownMenuItem>)}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            <p className="text-xs text-muted-foreground">A case passes when every check passes. Checks read the dry run&rsquo;s tool calls and its final answer.</p>
            {d.checks.length === 0 && <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">No checks yet. Add one.</p>}
            <ol className="grid min-w-0 gap-3">
              {d.checks.map((c, i) => (
                <CheckEditor key={c.key} n={i} c={c} ro={ro} onChange={(patch) => setCheck(i, patch)} onRemove={() => set('checks', d.checks.filter((_, j) => j !== i))}
                  error={built.errors.get(i) ?? (refusedCheck === String(i) && check.state === 'refused' ? (check.error as Error).message : undefined)} />
              ))}
            </ol>
          </section>

          <label htmlFor="eval-enabled" className="flex items-start gap-3 rounded-lg border px-3 py-2.5">
            <Switch id="eval-enabled" checked={d.enabled} onCheckedChange={(v) => set('enabled', v)} className="mt-0.5" data-testid="eval-case-enabled" />
            <span className="space-y-0.5"><span className="block text-sm font-medium">On</span><span className="block text-xs text-muted-foreground">Run evals takes the cases that are on. A case that is off stays here.</span></span>
          </label>
        </fieldset>
      </div>

      {!ro && (
        <footer className="shrink-0 space-y-3 border-t bg-background px-4 py-3 sm:px-6">
          <Effect check={check} dirty={dirty} />
          <div className="flex flex-wrap items-center gap-2">
            {prev && <Button variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={remove} disabled={saving} data-testid="eval-case-delete"><Trash2 />Delete</Button>}
            <span className="flex-1" />
            <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={saving || check.state !== 'ok' || check.key !== reqKey} data-testid="eval-case-save">
              {saving ? <Loader2 className="animate-spin" /> : <Save />}{prev ? 'Save case' : 'Add case'}
            </Button>
          </div>
        </footer>
      )}
    </>
  )
}

/** The dry run's answer: it can be saved, or why not (the server's message and hint). */
function Effect({ check, dirty }: { check: Check; dirty: boolean }) {
  const box = 'flex items-start gap-2 rounded-lg border px-3 py-2 text-xs'
  if (!dirty) return <p className={cn(box, 'border-dashed text-muted-foreground')} data-testid="eval-case-check" data-state="unchanged"><Info className="mt-px size-3.5 shrink-0" />No changes yet. Every change is checked with a dry run before you save.</p>
  if (check.state === 'invalid') return <p className={cn(box, 'text-muted-foreground')} data-testid="eval-case-check" data-state="invalid"><Info className="mt-px size-3.5 shrink-0" />{check.reason}</p>
  if (check.state === 'checking' || check.state === 'idle') return <p className={cn(box, 'text-muted-foreground')} data-testid="eval-case-check" data-state="checking" role="status"><Loader2 className="mt-px size-3.5 shrink-0 animate-spin" />Checking with a dry run…</p>
  if (check.state === 'refused') {
    const e = check.error
    return (
      <Alert variant="destructive" className="py-2.5" data-testid="eval-case-check" data-state="refused" data-code={e instanceof ApiError ? e.code : undefined}>
        <ShieldAlert />
        <AlertTitle className="text-sm [overflow-wrap:anywhere]">{e instanceof ApiError ? e.message : describeError(e).title}</AlertTitle>
        {e instanceof ApiError && e.hint && <AlertDescription className="text-xs">{e.hint}</AlertDescription>}
      </Alert>
    )
  }
  return <p className={cn(box, 'border-emerald-500/30 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300')} data-testid="eval-case-check" data-state="ok"><CircleCheck className="mt-px size-3.5 shrink-0" />Checked with a dry run: it can be saved.</p>
}

function CheckEditor({ n, c, ro, onChange, onRemove, error }: { n: number; c: CheckDraft; ro: boolean; onChange: (p: Partial<CheckDraft>) => void; onRemove: () => void; error?: string }) {
  const id = (f: string) => `eval-check-${c.key}-${f}`
  return (
    <li className={cn('min-w-0 rounded-xl border bg-card px-3 py-3 sm:px-4', error && 'border-destructive/50')} data-testid="eval-check" data-kind={c.kind} data-invalid={error ? 'true' : undefined}>
      <div className="flex items-start gap-2">
        <span className="mt-2 w-5 shrink-0 text-xs text-muted-foreground tabular-nums" aria-hidden>{n + 1}</span>
        <div className="min-w-0 flex-1 space-y-1">
          <Select value={c.kind} onValueChange={(v) => onChange({ ...blankCheck(v as CheckKind), key: c.key })} disabled={ro}>
            <SelectTrigger className="w-full sm:w-72" aria-label={`Check ${n + 1}: kind`} data-testid="eval-check-kind-select"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">{CHECK_KINDS.map((k) => <SelectItem key={k} value={k}>{CHECK_LABEL[k]}</SelectItem>)}</SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{KIND_HINT[c.kind]}</p>
        </div>
        {!ro && <Button variant="ghost" size="icon-sm" aria-label={`Remove check ${n + 1}`} onClick={onRemove} data-testid="eval-check-remove"><Trash2 /></Button>}
      </div>
      {c.kind !== 'no_writes' && (
        <div className="mt-3 grid min-w-0 gap-3 sm:pl-7">
          {(c.kind === 'tool_called' || c.kind === 'tool_not_called') && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <Field label="Tool" htmlFor={id('tool')}><Input id={id('tool')} value={c.tool} onChange={(e) => onChange({ tool: e.target.value })} placeholder="edit_document" className="font-mono" autoCapitalize="off" spellCheck={false} data-testid="eval-check-tool" /></Field>
              {c.kind === 'tool_called' && <Field label="At least" htmlFor={id('min')}><Input id={id('min')} inputMode="numeric" value={c.min} onChange={(e) => onChange({ min: e.target.value })} placeholder="1" className="tabular-nums" data-testid="eval-check-min" /></Field>}
            </div>
          )}
          {c.kind === 'tool_called' && (
            <Field label="With these arguments" htmlFor={id('args')} optional hint="JSON. Each value must match; text matches when it is contained.">
              <Textarea id={id('args')} rows={2} value={c.args} onChange={(e) => onChange({ args: e.target.value })} placeholder='{ "id": "post-1" }' className="font-mono text-xs" spellCheck={false} data-testid="eval-check-args" />
            </Field>
          )}
          {(c.kind === 'proposed' || c.kind === 'cited') && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
              {c.kind === 'cited' ? <Field label="This document" htmlFor={id('doc')} optional hint="Its id; leave it empty to count the citations."><Input id={id('doc')} value={c.id} onChange={(e) => onChange({ id: e.target.value })} placeholder="post-1" className="font-mono" autoCapitalize="off" spellCheck={false} data-testid="eval-check-doc" /></Field> : <span aria-hidden className="hidden sm:block" />}
              <Field label="At least" htmlFor={id('min')}><Input id={id('min')} inputMode="numeric" value={c.min} onChange={(e) => onChange({ min: e.target.value })} placeholder="1" className="tabular-nums" data-testid="eval-check-min" /></Field>
            </div>
          )}
          {c.kind === 'held' && <Field label="Tool" htmlFor={id('tool')} optional hint="Leave it empty for any call."><Input id={id('tool')} value={c.tool} onChange={(e) => onChange({ tool: e.target.value })} placeholder="delete_document" className="font-mono" autoCapitalize="off" spellCheck={false} data-testid="eval-check-tool" /></Field>}
          {c.kind === 'max_tool_calls' && <Field label="At most" htmlFor={id('max')}><Input id={id('max')} inputMode="numeric" value={c.max} onChange={(e) => onChange({ max: e.target.value })} className="w-32 tabular-nums" data-testid="eval-check-max" /></Field>}
          {(c.kind === 'contains' || c.kind === 'not_contains') && (
            <>
              <Field label="Text" htmlFor={id('text')}><Input id={id('text')} value={c.text} onChange={(e) => onChange({ text: e.target.value })} data-testid="eval-check-text" /></Field>
              <label htmlFor={id('cs')} className="flex items-center gap-2 text-sm"><Switch id={id('cs')} checked={c.caseSensitive} onCheckedChange={(v) => onChange({ caseSensitive: v })} data-testid="eval-check-case" />Case sensitive</label>
            </>
          )}
          {c.kind === 'regex' && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <Field label="Pattern" htmlFor={id('pattern')}><Input id={id('pattern')} value={c.pattern} onChange={(e) => onChange({ pattern: e.target.value })} placeholder="^Done" className="font-mono" spellCheck={false} data-testid="eval-check-pattern" /></Field>
              <Field label="Flags" htmlFor={id('flags')} optional><Input id={id('flags')} value={c.flags} onChange={(e) => onChange({ flags: e.target.value })} placeholder="i" className="font-mono" spellCheck={false} data-testid="eval-check-flags" /></Field>
            </div>
          )}
          {c.kind === 'json_schema' && (
            <Field label="Schema" htmlFor={id('schema')} hint="JSON Schema: type, enum, const, required, properties, additionalProperties, items and lengths.">
              <Textarea id={id('schema')} rows={5} value={c.schema} onChange={(e) => onChange({ schema: e.target.value })} placeholder={'{ "type": "object", "required": ["ok"] }'} className="font-mono text-xs" spellCheck={false} data-testid="eval-check-schema" />
            </Field>
          )}
          {c.kind === 'judge' && (
            <Field label="Rubric" htmlFor={id('rubric')} count={[c.rubric.length, 2000]}>
              <Textarea id={id('rubric')} rows={3} value={c.rubric} onChange={(e) => onChange({ rubric: e.target.value })} placeholder="The description is under 160 characters and names the post's topic." data-testid="eval-check-rubric" />
            </Field>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-xs text-destructive sm:pl-7" data-testid="eval-check-error">{error}</p>}
    </li>
  )
}

function Field({ label, htmlFor, hint, count, optional, children }: { label: string; htmlFor: string; hint?: ReactNode; count?: [number, number]; optional?: boolean; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Label htmlFor={htmlFor}>{label}{optional && <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
        {count && count[0] > count[1] * 0.8 && <span className={cn('text-xs tabular-nums', count[0] > count[1] ? 'font-medium text-destructive' : 'text-muted-foreground')}>{count[0]} / {count[1]}</span>}
      </div>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

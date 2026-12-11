// TES-551 (W-G2): one instruction in a sheet: the editor (title, slug, activation and its conditions, the text with its
// count against the limits, surfaces, lock, replace and on/off), its versions with a line diff and restore, and a
// read-only view of an inherited instruction. Every change is checked with a dry run while you type: the
// effect (the version it becomes, its size, over-budget warnings) or the refusal (ai_instruction_locked, too large)
// shows above Save, and Save sends exactly the draft that was checked. Unsaved changes ask before the sheet closes.
// TES-551 (M4): a proposed instruction (status pending) opens with who proposed it and why; a project admin accepts it
// (with the changes made here, checked the same way) or rejects it. Every instruction can have an expiry date, and the
// header says when it was last used. TES-551 (M5): Run evals compares the saved instruction with the edited one on the
// project's eval cases (components/ai/evals/RunEvalsDialog).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CircleCheck, CopyPlus, EyeOff, FlaskConical, History, Info, Loader2, Lock, RotateCcw, Save, ShieldAlert, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { changedLines, diffLines } from '@/lib/diff'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { proposalsApi } from '@/lib/ai-memory'
import { usePersonas } from '@/lib/personas'
import { RunEvalsDialog } from '@/components/ai/evals/RunEvalsDialog'
import {
  ACTIVATION_HINT, ACTIVATION_LABEL, LEVEL_LABEL, MAX_BODY, MAX_DESCRIPTION, MAX_ON_REQUEST_BODY, MAX_TITLE, SLUG_RE, SURFACE_LABEL, SURFACE_OPTIONS,
  draftOf, inputOf, instructionKeys, instructionsApi, isRefusal, renderedChars, slugOf, versionText, whoLabel,
  type Activation, type AiAgent, type Instruction, type InstructionDraft, type InstructionScope, type InstructionVersion, type SaveResult, type Surface,
} from '@/lib/instructions'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState } from '@/components/app/common'
import { LineDiff } from '@/components/app/LineDiff'
import { confirmDialog } from '@/components/app/confirm'
import { SavedFromChat } from '@/components/ai/SavedFromChat'
import { cn } from '@/lib/utils'
import { ACTIVATION_ICON, ActivationBadge, LevelBadge, MultiPicker, StateBadge, type PickOption } from './parts'
import { TimeAgo } from '@/components/app/TimeAgo'

/** What the project screens know (datasets, agents, the schema's types, fields and languages). */
export interface ProjectInfo {
  pid: string
  datasets: string[]
  /** The dataset the screen looks from. */
  dataset: string
  agents: AiAgent[]
  types: PickOption[]
  fieldsFor: (types: string[]) => PickOption[]
  locales: PickOption[]
  /** user id → name, for "saved by". */
  members?: Map<string, string>
}

/** What the sheet shows: a new instruction (with defaults), one of the scope's own, or an inherited one (read-only). */
export type SheetTarget = { kind: 'new'; defaults?: Partial<InstructionDraft> } | { kind: 'edit' | 'view'; instruction: Instruction }

const LEVEL_ORDER: Record<string, number> = { instance: 1, organization: 2, project: 3, dataset: 4, agent: 5 }

export function InstructionSheet({ scope, target, onClose, onStart, canWrite, project, related, levelOfScope }: {
  scope: InstructionScope
  target: SheetTarget | null
  onClose: () => void
  /** Start another sheet (Replace here / Switch off here on an inherited instruction). */
  onStart: (t: SheetTarget) => void
  canWrite: boolean
  project?: ProjectInfo
  /** The rows this scope can see: what `replaces` may name and what hid a row. */
  related: Instruction[]
  /** The level a new instruction of this scope gets (instance, organization; project screens pick theirs). */
  levelOfScope: 'instance' | 'organization' | 'project'
}) {
  const open = !!target
  const [tab, setTab] = useState<'edit' | 'versions'>('edit')
  const dirtyRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const key = target ? (target.kind === 'new' ? `new:${JSON.stringify(target.defaults ?? {})}` : `${target.instruction.id}:${target.instruction.version}`) : ''
  useEffect(() => { setTab('edit'); setDirty(false); dirtyRef.current = false }, [target?.kind, target && target.kind !== 'new' ? target.instruction.id : null])
  const markDirty = (d: boolean) => { dirtyRef.current = d; setDirty(d) }
  useUnsavedChangesGuard(open && dirty, 'This instruction has changes that are not saved. Leave without saving?')
  const close = async (force = false) => {
    if (!force && dirtyRef.current && !(await confirmDialog({ title: 'Discard your changes?', description: 'The changes to this instruction are not saved.', confirmLabel: 'Discard', destructive: true }))) return
    markDirty(false)
    onClose()
  }
  const i = target && target.kind !== 'new' ? target.instruction : null
  const viewOnly = target?.kind === 'view' || !canWrite
  const levelDetail = i ? (i.level === 'dataset' ? i.dataset : i.level === 'agent' ? (project?.agents.find((a) => a.id === i.agentId)?.name ?? i.agent) : null) : null
  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) void close() }}>
      <SheetContent side="right" showCloseButton={false} className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="instruction-sheet"
>
        {target && (
          <>
            <header className="flex shrink-0 items-start gap-3 border-b px-4 py-3 sm:px-6">
              <div className="min-w-0 flex-1 space-y-1">
                <SheetTitle className="text-base font-semibold [overflow-wrap:anywhere]">{target.kind === 'new' ? 'New instruction' : i!.title}</SheetTitle>
                <SheetDescription asChild>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {i ? <>
                      <LevelBadge level={i.level} detail={levelDetail} />
                      <ActivationBadge i={i} />
                      {i.locked && <StateBadge state="locked" />}
                      {i.state && i.state !== 'active' && <StateBadge state={i.state} />}
                      <span className="font-mono text-muted-foreground">{i.slug} · v{i.version}</span>
                      {i.status !== 'pending' && 'lastUsedAt' in i && <span className="text-muted-foreground" title={i.lastUsedAt ? fullDate(i.lastUsedAt) : undefined} data-testid="instruction-last-used">· {i.lastUsedAt ? `used ${ago(i.lastUsedAt)}` : 'not used yet'}</span>}
                    </> : <span className="text-muted-foreground">{levelOfScope === 'instance' ? 'For every project on this server.' : levelOfScope === 'organization' ? 'For every project of this organization.' : 'For this project, one of its datasets or one of its agents.'}</span>}
                  </div>
                </SheetDescription>
              </div>
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => void close()} data-testid="instruction-close"><X /></Button></TooltipTrigger><TooltipContent>Close <span className="text-muted-foreground">Esc</span></TooltipContent></Tooltip>
            </header>
            {target.kind === 'edit' && (
              <div className="shrink-0 border-b px-4 py-2 sm:px-6">
                <Tabs value={tab} onValueChange={(v) => setTab(v as 'edit' | 'versions')}>
                  <TabsList aria-label="Instruction pages">
                    <TabsTrigger value="edit" data-testid="instruction-tab-edit">{viewOnly ? 'Instruction' : 'Edit'}</TabsTrigger>
                    <TabsTrigger value="versions" data-testid="instruction-tab-versions"><History />Versions<span className="text-muted-foreground tabular-nums">{i!.version}</span></TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
            )}
            {tab === 'versions' && i && <VersionsTab scope={scope} instruction={i} canRestore={canWrite} members={project?.members} dirty={dirty} onRestored={() => markDirty(false)} />}
            {target.kind === 'view'
              ? tab === 'edit' && <InheritedView i={target.instruction} related={related} canWrite={canWrite && scope.kind !== 'instance'} onStart={onStart} own={ownLevel(scope, target.instruction)} />
              : (
                // The editor stays mounted on the Versions tab, so a draft survives a look at the history.
                <div className={cn('flex min-h-0 flex-1 flex-col', tab !== 'edit' && 'hidden')}>
                  <Editor key={key} scope={scope} target={target} viewOnly={viewOnly} project={project} related={related} levelOfScope={levelOfScope}
                    onDirty={markDirty} onDone={() => { markDirty(false); onClose() }} onCancel={() => void close()} />
                </div>
              )}
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

// ------------------------------------------------------------------------------------------------ the editor

type Check =
  | { state: 'idle' } | { state: 'invalid'; missing: string[] } | { state: 'checking'; key: string }
  | { state: 'ok'; key: string; result: SaveResult } | { state: 'refused'; key: string; error: unknown }

function Editor({ scope, target, viewOnly, project, related, levelOfScope, onDirty, onDone, onCancel }: {
  scope: InstructionScope; target: SheetTarget; viewOnly: boolean; project?: ProjectInfo; related: Instruction[]
  levelOfScope: 'instance' | 'organization' | 'project'; onDirty: (d: boolean) => void; onDone: () => void; onCancel: () => void
}) {
  const qc = useQueryClient()
  const prev = target.kind === 'new' ? null : target.instruction
  const creating = !prev
  /** TES-551 (M4): a proposal: Accept and Reject instead of Save and Delete. */
  const pending = prev?.status === 'pending'
  const pid = scope.kind === 'project' ? scope.pid : null
  const [evalsOpen, setEvalsOpen] = useState(false)
  const initial = useMemo(() => draftOf(prev, { level: levelOfScope === 'project' ? 'project' : levelOfScope, dataset: project?.dataset ?? '', agent: project?.agents[0]?.slug ?? '', ...(target.kind === 'new' ? target.defaults : {}) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [])
  const [d, setD] = useState<InstructionDraft>(initial)
  const set = <K extends keyof InstructionDraft>(k: K, v: InstructionDraft[K]) => setD((x) => ({ ...x, [k]: v }))
  const input = useMemo(() => inputOf(d, creating, scope), [d, creating, scope])
  const reqKey = JSON.stringify(input)
  const changed = reqKey !== JSON.stringify(inputOf(initial, creating, scope))
  // TES-551 (M4): only the expiry changed: saved without a new version.
  const onlyExpiry = !creating && changed && JSON.stringify({ ...input, expiresAt: null }) === JSON.stringify({ ...inputOf(initial, creating, scope), expiresAt: null })
  // A new instruction is checked as soon as it is complete (also one prefilled by Replace here / Switch off here);
  // leaving asks only when something was typed.
  const prefilled = creating && target.kind === 'new' && !!target.defaults?.title
  const dirty = changed || prefilled
  useEffect(() => { onDirty(changed && !viewOnly) }, [changed, viewOnly]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- client checks first (the server checks again), then a dry run of exactly this draft
  const max = d.activation === 'on_request' ? MAX_ON_REQUEST_BODY : MAX_BODY
  const missing: string[] = []
  if (!d.title.trim()) missing.push('a title')
  if (!d.body.trim()) missing.push('the text')
  if (d.activation === 'on_request' && !d.description.trim()) missing.push('a description (on request)')
  if (d.activation === 'auto' && !d.types.length && !d.fields.length && !d.locales.length) missing.push('a type, field or language (auto)')
  if (creating && d.slug && !SLUG_RE.test(d.slug)) missing.push('a valid slug')
  if (d.surfaces && !d.surfaces.length) missing.push('at least one surface')
  if (d.expiresAt && Number.isNaN(Date.parse(d.expiresAt))) missing.push('a valid expiry date')
  if (creating && d.level === 'dataset' && !d.dataset) missing.push('a dataset')
  if (creating && d.level === 'agent' && !d.agent) missing.push('an agent')
  const tooLong = d.body.length > max || d.title.length > MAX_TITLE || d.description.length > MAX_DESCRIPTION
  const [check, setCheck] = useState<Check>({ state: 'idle' })
  const seq = useRef(0)
  useEffect(() => {
    if (viewOnly || !dirty) { setCheck({ state: 'idle' }); return }
    if (missing.length || tooLong) { setCheck({ state: 'invalid', missing }); return }
    const n = ++seq.current
    setCheck({ state: 'checking', key: reqKey })
    const t = setTimeout(async () => {
      try {
        // TES-551 (M4): a proposal is checked as its accept would run (the budget included).
        const { title, body, description, activation, appliesTo, expiresAt } = input
        const result = pending && pid && prev ? await proposalsApi(pid).accept(prev.id, { title, body, description, activation, appliesTo, expiresAt }, true) as SaveResult
          : await instructionsApi(scope).save(input, prev?.id ?? null, true)
        if (seq.current === n) setCheck({ state: 'ok', key: reqKey, result })
      } catch (error) { if (seq.current === n) setCheck({ state: 'refused', key: reqKey, error }) }
    }, 450)
    return () => clearTimeout(t)
  }, [reqKey, viewOnly, dirty]) // eslint-disable-line react-hooks/exhaustive-deps

  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (check.state !== 'ok' || check.key !== reqKey) return
    setSaving(true)
    try {
      const r = await instructionsApi(scope).save(input, prev?.id ?? null)
      await qc.invalidateQueries({ queryKey: instructionKeys.all })
      void qc.invalidateQueries({ queryKey: ['ai-prompt-preview'] })
      toast.success(creating ? `“${r.instruction.title}” added` : onlyExpiry ? `“${r.instruction.title}” saved` : `“${r.instruction.title}” saved as version ${r.instruction.version}`)
      onDone()
    } catch (error) {
      if (isRefusal(error)) setCheck({ state: 'refused', key: reqKey, error })
      else toast.error(describeError(error).title, { description: describeError(error).description })
    } finally { setSaving(false) }
  }
  // TES-551 (M4): accept a proposal with the changes made here (checked like a save), or reject it.
  const accept = async () => {
    if (!prev || !pid || (dirty && (check.state !== 'ok' || check.key !== reqKey))) return
    setSaving(true)
    try {
      const { title, body, description, activation, appliesTo, expiresAt } = input
      const r = await proposalsApi(pid).accept(prev.id, dirty ? { title, body, description, activation, appliesTo, expiresAt } : { expiresAt })
      await qc.invalidateQueries({ queryKey: instructionKeys.all })
      void qc.invalidateQueries({ queryKey: ['ai-prompt-preview'] })
      toast.success(`“${r.instruction.title}” accepted`, { description: 'It is in the prompts it applies to from now on.' })
      onDone()
    } catch (error) {
      if (isRefusal(error)) setCheck({ state: 'refused', key: reqKey, error })
      else toast.error(describeError(error).title, { description: describeError(error).description })
    } finally { setSaving(false) }
  }
  const reject = async () => {
    if (!prev || !pid) return
    if (!(await confirmDialog({ title: `Reject “${prev.title}”?`, description: 'The proposal is deleted. Nothing of it ever reached a prompt.', confirmLabel: 'Reject', destructive: true }))) return
    try {
      await proposalsApi(pid).reject(prev.id)
      await qc.invalidateQueries({ queryKey: instructionKeys.all })
      toast.success(`“${prev.title}” rejected`)
      onDone()
    } catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) }
  }
  const remove = async () => {
    if (!prev) return
    if (!(await confirmDialog({ title: `Delete “${prev.title}”?`, description: 'Its versions are deleted too. Every AI surface stops getting it at once.', confirmLabel: 'Delete', destructive: true }))) return
    try {
      await instructionsApi(scope).remove(prev.id)
      await qc.invalidateQueries({ queryKey: instructionKeys.all })
      void qc.invalidateQueries({ queryKey: ['ai-prompt-preview'] })
      toast.success(`“${prev.title}” deleted`)
      onDone()
    } catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) }
  }

  // ---- what replaces may name: the more general rows this scope sees, one per slug
  const level = d.level
  const replaceable = useMemo(() => {
    const seen = new Map<string, Instruction>()
    for (const r of related) if ((LEVEL_ORDER[r.level] ?? 9) < (LEVEL_ORDER[level] ?? 0) && r.id !== prev?.id && !(r.replaces && !r.enabled)) { const cur = seen.get(r.slug); if (!cur || r.locked) seen.set(r.slug, r) }
    return [...seen.values()]
  }, [related, level, prev?.id])
  const fieldOptions = project ? project.fieldsFor(d.types) : []
  // TES-777: the personas of this scope (every level's own, on or off), for appliesTo.personas.
  const personas = usePersonas(scope, !viewOnly || d.personas.length > 0)
  const personaOptions: PickOption[] = useMemo(() => (personas.data?.personas ?? []).map((p) => ({ value: p.id, label: p.name })), [personas.data])
  const lockable = level === 'instance' || level === 'organization'
  const ro = viewOnly
  const rendered = renderedChars(d.title || 'Title', d.body)
  const id = (s: string) => `ins-${s}`

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6" data-testid="instruction-editor">
        {pending && prev && <ProposalBanner i={prev} />}
        {/* TES-770: saved with "Remember" in an assistant chat: when, and a link to the chat (read-only for an admin). */}
        {!pending && prev && <SavedFromChat i={prev} className="mb-4" audit={(t) => scope.kind === 'instance' ? `/instance/ai/calls/${encodeURIComponent(t)}` : scope.kind === 'project' ? `/p/${encodeURIComponent(scope.pid)}/${encodeURIComponent(project?.dataset || 'production')}/settings/ai/calls/${encodeURIComponent(t)}` : null} />}
        <fieldset disabled={ro} className="grid gap-6">
          {creating && levelOfScope === 'project' && project && (
            <Field label="Applies to" htmlFor={id('where')} hint="The project's instructions reach every dataset and agent; a dataset's or an agent's only that one.">
              <RadioGroup id={id('where')} value={d.level} onValueChange={(v) => set('level', v as InstructionDraft['level'])} className="grid gap-2 sm:grid-cols-3" aria-label="Applies to">
                {(['project', 'dataset', 'agent'] as const).map((l) => (
                  <OptionCard key={l} value={l} checked={d.level === l} title={l === 'project' ? 'The project' : l === 'dataset' ? 'One dataset' : 'One agent'} testId={`instruction-level-${l}`} />
                ))}
              </RadioGroup>
              {d.level === 'dataset' && (
                <Select value={d.dataset} onValueChange={(v) => set('dataset', v)}>
                  <SelectTrigger className="mt-2 w-full sm:w-64" aria-label="Dataset" data-testid="instruction-dataset"><SelectValue placeholder="Pick a dataset" /></SelectTrigger>
                  <SelectContent>{project.datasets.map((x) => <SelectItem key={x} value={x}><span className="font-mono">{x}</span></SelectItem>)}</SelectContent>
                </Select>
              )}
              {d.level === 'agent' && (
                <Select value={d.agent} onValueChange={(v) => set('agent', v)}>
                  <SelectTrigger className="mt-2 w-full sm:w-64" aria-label="Agent" data-testid="instruction-agent"><SelectValue placeholder="Pick an agent" /></SelectTrigger>
                  <SelectContent>{project.agents.map((a) => <SelectItem key={a.slug} value={a.slug}>{a.name}</SelectItem>)}</SelectContent>
                </Select>
              )}
            </Field>
          )}

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <Field label="Title" htmlFor={id('title')} count={[d.title.length, MAX_TITLE]}>
              <Input id={id('title')} value={d.title} maxLength={MAX_TITLE} autoFocus={creating} placeholder="e.g. Brand voice" data-testid="instruction-title"
                onChange={(e) => setD((x) => ({ ...x, title: e.target.value, ...(creating && !x.slugTouched ? { slug: e.target.value.trim() ? slugOf(e.target.value) : '' } : {}) }))} />
            </Field>
            <Field label="Slug" htmlFor={id('slug')} hint={creating ? 'What {{instruction:<slug>}} and replaces name. It cannot change later.' : 'It cannot change.'}>
              <Input id={id('slug')} value={d.slug} readOnly={!creating} maxLength={48} className="font-mono text-[13px]" placeholder="brand-voice" aria-invalid={(creating && !!d.slug && !SLUG_RE.test(d.slug)) || undefined}
                onChange={(e) => setD((x) => ({ ...x, slug: e.target.value.toLowerCase(), slugTouched: true }))} data-testid="instruction-slug" />
            </Field>
          </div>

          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <Label htmlFor={id('body')}>Text</Label>
              <span className={cn('text-xs tabular-nums', d.body.length > max ? 'font-medium text-destructive' : d.body.length > max * 0.9 ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')} data-testid="instruction-body-count">
                {d.body.length.toLocaleString('en')} / {max.toLocaleString('en')}
              </span>
            </div>
            <Textarea id={id('body')} value={d.body} onChange={(e) => set('body', e.target.value)} rows={12} className="min-h-56 font-mono text-[13px] leading-relaxed" data-testid="instruction-body"
              placeholder={'Markdown. Short rules, one per line, as you would brief a new colleague:\n\n- Headlines use sentence case.\n- Say "you", never "the user".'} aria-describedby={id('body-help')} />
            <p id={id('body-help')} className="text-xs text-muted-foreground">
              {d.activation === 'always' && d.enabled
                ? <>In the prompt it adds <span className="tabular-nums">{rendered.toLocaleString('en')}</span> characters (about {Math.ceil(rendered / 4).toLocaleString('en')} tokens) to the always-on budget of 24,000 for each prompt it reaches.</>
                : d.activation === 'auto' ? 'Auto instructions go with the task, not into the cached system prompt, and do not count toward the always-on budget.'
                : d.activation === 'on_request' ? 'Only the title and description are in the prompt; the AI reads this text with read_instruction when it needs it.'
                : 'While it is off, it is in no prompt.'}
            </p>
          </div>

          <Field label="When it applies" htmlFor={id('activation')}>
            <RadioGroup id={id('activation')} value={d.activation} onValueChange={(v) => set('activation', v as Activation)} className="grid gap-2 sm:grid-cols-3" aria-label="When it applies">
              {(['always', 'auto', 'on_request'] as const).map((a) => (
                <OptionCard key={a} value={a} checked={d.activation === a} title={ACTIVATION_LABEL[a]} hint={ACTIVATION_HINT[a]} icon={ACTIVATION_ICON[a]} testId={`instruction-activation-${a}`} />
              ))}
            </RadioGroup>
          </Field>

          {d.activation === 'auto' && (
            <div className="grid gap-4 rounded-xl border bg-muted/20 p-4" data-testid="instruction-conditions">
              <p className="text-xs text-muted-foreground">It joins the task's context when every condition you name holds: the document's type, a field the task writes, the language it writes.</p>
              <Field label="Document types" htmlFor={id('types')}>
                <MultiPicker id={id('types')} label="Document types" values={d.types} options={project?.types ?? []} free={!project} onChange={(v) => set('types', v)} placeholder="Add a type" disabled={ro} />
              </Field>
              <Field label="Fields" htmlFor={id('fields')} hint="A field also matches its sub-fields: seo matches seo.metaTitle.">
                <MultiPicker id={id('fields')} label="Fields" values={d.fields} options={fieldOptions} free onChange={(v) => set('fields', v)} placeholder="Add a field" disabled={ro} />
              </Field>
              <Field label="Languages" htmlFor={id('locales')}>
                <MultiPicker id={id('locales')} label="Languages" values={d.locales} options={project?.locales ?? []} free={!project} onChange={(v) => set('locales', v)} placeholder="Add a language" disabled={ro} />
              </Field>
            </div>
          )}

          <Field label="Description" htmlFor={id('description')} count={[d.description.length, MAX_DESCRIPTION]}
            hint={d.activation === 'on_request' ? 'Required: the AI reads the text only when this says it helps.' : 'Optional: what it is for, for the people who read this list.'}>
            <Textarea id={id('description')} rows={2} value={d.description} onChange={(e) => set('description', e.target.value)} placeholder={d.activation === 'on_request' ? 'e.g. Before writing a press release' : 'e.g. How we sound'} data-testid="instruction-description" />
          </Field>

          <Field label="Where" htmlFor={id('surfaces')} hint="Without a choice it reaches every surface except automation labels (ai.classify, ai.extract): tone rules distort labels.">
            <RadioGroup id={id('surfaces')} value={d.surfaces ? 'some' : 'all'} onValueChange={(v) => set('surfaces', v === 'all' ? null : d.surfaces ?? ['assistant', 'action'])} className="grid gap-2 sm:grid-cols-2" aria-label="Where">
              <OptionCard value="all" checked={!d.surfaces} title="Every surface" testId="instruction-surfaces-all" />
              <OptionCard value="some" checked={!!d.surfaces} title="Only some" testId="instruction-surfaces-some" />
            </RadioGroup>
            {d.surfaces && (
              <div className="mt-2 grid gap-2 sm:grid-cols-2" role="group" aria-label="Surfaces">
                {SURFACE_OPTIONS.map((s) => (
                  <label key={s.id} className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors hover:bg-accent/40 has-[[data-state=checked]]:border-brand/40 has-[[data-state=checked]]:bg-brand/5" data-testid="instruction-surface" data-surface={s.id}>
                    <Checkbox checked={d.surfaces!.includes(s.id)} onCheckedChange={(c) => set('surfaces', c === true ? [...d.surfaces!, s.id] : d.surfaces!.filter((x) => x !== s.id))} className="mt-0.5" aria-label={s.label} />
                    <span className="min-w-0"><span className="block text-sm font-medium">{s.label}</span><span className="block text-xs text-muted-foreground">{s.hint}</span></span>
                  </label>
                ))}
              </div>
            )}
          </Field>

          <Field label="Personas" htmlFor={id('personas')} hint="Only while the assistant answers as one of these personas. Leave it empty for every persona.">
            <MultiPicker id={id('personas')} label="Personas" values={d.personas} options={personaOptions} free={!personas.data} onChange={(v) => set('personas', v)} placeholder="Add a persona" disabled={ro}
              invalid={personas.data ? d.personas.filter((x) => !personaOptions.some((o) => o.value === x)) : undefined} />
          </Field>

          <div className="grid gap-4 rounded-xl border p-4">
            {level !== 'instance' && (
              <Field label="Replaces" htmlFor={id('replaces')} hint="Hides an inherited instruction with this slug here. Locked ones cannot be replaced.">
                {levelOfScope === 'organization' ? (
                  <Input id={id('replaces')} value={d.replaces ?? ''} placeholder="The slug of a server instruction" className="font-mono text-[13px] sm:w-72" onChange={(e) => set('replaces', e.target.value.trim() ? e.target.value.trim().toLowerCase() : null)} data-testid="instruction-replaces" />
                ) : (
                  <Select value={d.replaces ?? '__none'} onValueChange={(v) => set('replaces', v === '__none' ? null : v)}>
                    <SelectTrigger id={id('replaces')} className="w-full sm:w-80" data-testid="instruction-replaces"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">Nothing: it adds to the others</SelectItem>
                      {replaceable.map((r) => (
                        <SelectItem key={r.slug} value={r.slug} disabled={r.locked}>
                          {r.locked && <Lock />}<span className="truncate">{r.title}</span><span className="font-mono text-xs text-muted-foreground">{LEVEL_LABEL[r.level]} · {r.slug}</span>
                        </SelectItem>
                      ))}
                      {d.replaces && !replaceable.some((r) => r.slug === d.replaces) && <SelectItem value={d.replaces}><span className="font-mono">{d.replaces}</span><span className="text-xs text-muted-foreground">nothing applies here yet</span></SelectItem>}
                    </SelectContent>
                  </Select>
                )}
              </Field>
            )}
            <SwitchRow id={id('enabled')} label="On" checked={d.enabled} onChange={(v) => set('enabled', v)} testId="instruction-enabled"
              hint={d.enabled ? 'In use wherever it applies.' : d.replaces ? `Off with Replaces: it switches “${d.replaces}” off here, with no text of its own.` : 'Kept, but in no prompt.'} />
            {/* TES-551 (M4): an expiry date: a campaign rule, a temporary note. */}
            <Field label="Expires" htmlFor={id('expires')} hint={d.expiresAt ? `After ${d.expiresAt} (end of day, UTC) it is in no prompt; it stays here until you delete it.` : 'Optional: after this date it is in no prompt (for a campaign or a temporary rule).'}>
              <div className="flex flex-wrap items-center gap-2">
                <Input id={id('expires')} type="date" value={d.expiresAt} onChange={(e) => set('expiresAt', e.target.value)} className="w-full sm:w-48" data-testid="instruction-expires-input" />
                {d.expiresAt && !ro && <Button type="button" variant="ghost" size="sm" onClick={() => set('expiresAt', '')} data-testid="instruction-expires-clear">Never expires</Button>}
              </div>
            </Field>
            {lockable && (
              <SwitchRow id={id('locked')} label="Locked" checked={d.locked} onChange={(v) => set('locked', v)} testId="instruction-locked"
                hint={<>Nothing below can replace or switch it off, and it comes first in every prompt as binding policy. <span className="font-medium text-foreground">A lock guarantees that the text is in the prompt, not that a model obeys it:</span> what must hold belongs in roles, permissions and agent policies.</>} />
            )}
          </div>
        </fieldset>
      </div>

      {!ro && (
        <footer className="shrink-0 space-y-3 border-t bg-background px-4 py-3 sm:px-6">
          <Effect check={check} dirty={dirty} creating={creating} prev={prev} tooLong={tooLong} />
          <div className="flex flex-wrap items-center gap-2">
            {prev && !pending && <Button variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={remove} disabled={saving} data-testid="instruction-delete"><Trash2 />Delete</Button>}
            {pending && <Button variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={reject} disabled={saving} data-testid="instruction-reject"><ThumbsDown />Reject</Button>}
            {/* TES-551 (M5): the saved instruction against this draft, on the eval cases of the agents it reaches. */}
            {pid && !pending && dirty && check.state === 'ok' && check.key === reqKey && d.level !== 'instance' && d.level !== 'organization' && (
              <Button variant="outline" onClick={() => setEvalsOpen(true)} disabled={saving} data-testid="instruction-run-evals"><FlaskConical />Run evals</Button>
            )}
            <span className="flex-1" />
            <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
            {pending ? (
              <Button onClick={accept} disabled={saving || (dirty && (check.state !== 'ok' || check.key !== reqKey))} data-testid="instruction-accept">
                {saving ? <Loader2 className="animate-spin" /> : <ThumbsUp />}{dirty ? 'Accept with changes' : 'Accept'}
              </Button>
            ) : (
              <Button onClick={save} disabled={saving || check.state !== 'ok' || check.key !== reqKey} data-testid="instruction-save">
                {saving ? <Loader2 className="animate-spin" /> : <Save />}{creating ? 'Add instruction' : onlyExpiry ? 'Save' : `Save version ${(prev?.version ?? 0) + 1}`}
              </Button>
            )}
          </div>
          {pid && evalsOpen && (
            <RunEvalsDialog pid={pid} open={evalsOpen} onOpenChange={setEvalsOpen} title={`Run evals: “${d.title || 'this instruction'}”`}
              input={{ compare: { instructionId: prev?.id ?? null, level: d.level as 'project' | 'dataset' | 'agent', ...(d.level === 'dataset' ? { dataset: d.dataset } : {}), ...(d.level === 'agent' ? { agent: d.agent } : {}),
                draft: { title: input.title, body: input.body, description: input.description, activation: input.activation, appliesTo: input.appliesTo, enabled: input.enabled, ...(creating && d.slug ? { slug: d.slug } : {}) } } }} />
          )}
        </footer>
      )}
    </>
  )
}

/** The dry run's answer for the current draft: what saving does, or why it is refused. */
function Effect({ check, dirty, creating, prev, tooLong }: { check: Check; dirty: boolean; creating: boolean; prev: Instruction | null; tooLong: boolean }) {
  const box = 'flex items-start gap-2 rounded-lg border px-3 py-2 text-xs'
  if (!dirty) return <p className={cn(box, 'border-dashed text-muted-foreground')} data-testid="instruction-effect" data-state="unchanged"><Info className="mt-px size-3.5 shrink-0" />{creating ? 'Fill in a title and the text. Every change is checked with a dry run before you save.' : prev?.status === 'pending' ? 'Accept it as it is, or change it first: every change is checked with a dry run.' : 'No changes yet. Every change is checked with a dry run before you save.'}</p>
  if (check.state === 'invalid' || tooLong) {
    return <p className={cn(box, 'text-muted-foreground')} data-testid="instruction-effect" data-state="invalid"><Info className="mt-px size-3.5 shrink-0" />{tooLong ? 'Something is longer than its limit: shorten it to check the effect.' : `To check the effect, add ${(check as { missing: string[] }).missing.join(', ')}.`}</p>
  }
  if (check.state === 'checking' || check.state === 'idle') return <p className={cn(box, 'text-muted-foreground')} data-testid="instruction-effect" data-state="checking" role="status"><Loader2 className="mt-px size-3.5 shrink-0 animate-spin" />Checking the effect with a dry run…</p>
  if (check.state === 'refused') {
    const e = check.error
    const d = describeError(e)
    const hits = e instanceof ApiError && e.code === 'ai_instructions_too_large' ? (e.details?.surfaces ?? []) as { dataset: string | null; agent: string | null; surface: Surface; chars: number }[] : []
    const lockedRefusal = e instanceof ApiError && e.code === 'ai_instruction_locked'
    return (
      <Alert variant="destructive" className="py-2.5" data-testid="instruction-effect" data-state="refused" data-code={e instanceof ApiError ? e.code : undefined}>
        {lockedRefusal ? <Lock /> : <ShieldAlert />}
        <AlertTitle className="text-sm">{lockedRefusal ? 'Locked above: this cannot be saved here' : d.title}</AlertTitle>
        <AlertDescription className="space-y-1.5 text-xs">
          {lockedRefusal && <p>{e.message}</p>}
          {e instanceof ApiError && e.hint && <p>{e.hint}</p>}
          {hits.length > 0 && (
            <ul className="space-y-0.5" aria-label="Prompts over the budget">
              {hits.slice(0, 5).map((h, n) => <li key={n} className="tabular-nums">{[h.dataset ?? 'every dataset', h.agent ? `agent ${h.agent}` : null, SURFACE_LABEL[h.surface] ?? h.surface].filter(Boolean).join(' · ')}: {h.chars.toLocaleString('en')} characters</li>)}
              {hits.length > 5 && <li>and {hits.length - 5} more</li>}
            </ul>
          )}
        </AlertDescription>
      </Alert>
    )
  }
  const r = check.result
  return (
    <div className="space-y-2" data-testid="instruction-effect" data-state={r.warnings.length ? 'warning' : 'ok'}>
      <p className={cn(box, 'border-emerald-500/30 bg-emerald-500/5 text-emerald-800 dark:text-emerald-300')}>
        <CircleCheck className="mt-px size-3.5 shrink-0" />
        <span>Checked with a dry run. {creating ? 'It is added as version 1' : `It becomes version ${r.instruction.version}`}: <span className="tabular-nums">{r.instruction.chars.toLocaleString('en')}</span> characters, about <span className="tabular-nums">{r.instruction.tokensEst.toLocaleString('en')}</span> tokens{prev && prev.chars !== r.instruction.chars ? ` (${r.instruction.chars > prev.chars ? '+' : ''}${(r.instruction.chars - prev.chars).toLocaleString('en')})` : ''}.</span>
      </p>
      {r.warnings.map((w) => (
        <p key={w.code} className={cn(box, 'border-amber-500/40 bg-amber-500/5 text-amber-900 dark:text-amber-200')} data-testid="instruction-warning" data-code={w.code}>
          <TriangleAlert className="mt-px size-3.5 shrink-0" />
          <span>{w.message}{w.details?.projects?.length ? <> <span className="text-muted-foreground">Projects: {w.details.projects.slice(0, 5).join(', ')}{w.details.projects.length > 5 ? ` and ${w.details.projects.length - 5} more` : ''}.</span></> : null}</span>
        </p>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ a proposal

const VIA: Record<string, string> = { assistant: 'the assistant', agent_run: 'an agent run', mcp: 'an MCP agent' }
/** TES-551 (M4): who proposed the instruction, why, and until when it waits. */
function ProposalBanner({ i }: { i: Instruction }) {
  const p = i.proposal
  return (
    <Alert className="mb-6 border-amber-500/40 bg-amber-500/5" data-testid="instruction-proposal">
      <Bot className="text-amber-700 dark:text-amber-400" />
      <AlertTitle>Proposed by {p?.byLabel ?? 'an agent'}{p?.via ? <span className="font-normal text-muted-foreground"> through {VIA[p.via] ?? p.via}</span> : null}</AlertTitle>
      <AlertDescription className="space-y-1">
        {p?.reason && <p className="[overflow-wrap:anywhere]">“{p.reason}”</p>}
        <p>It is in no prompt until you accept it. An AI wrote it: read it as you would a colleague’s suggestion, and change it before you accept.{i.expiresAt ? <> Without a decision it is deleted <TimeAgo date={i.expiresAt} />.</> : null}</p>
      </AlertDescription>
    </Alert>
  )
}

// ------------------------------------------------------------------------------------------------ inherited, read-only

/** Is the row one of this scope's own (read-only only for want of the right), not inherited from a higher level? */
const ownLevel = (scope: InstructionScope, i: Instruction) => scope.kind === 'project' ? ['project', 'dataset', 'agent'].includes(i.level) : true

/**
 * An instruction read-only: an inherited one (with Replace here / Switch off here), or one of this level for someone
 * who may read but not change it (TES-551 review: no Edit and no Versions, which need the level's admin).
 */
function InheritedView({ i, related, canWrite, onStart, own }: { i: Instruction; related: Instruction[]; canWrite: boolean; onStart: (t: SheetTarget) => void; own: boolean }) {
  const by = i.hiddenBy ? related.find((r) => r.id === i.hiddenBy) : null
  const from = i.level === 'instance' ? "this server's instance admins" : "the organization's administrators"
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6" data-testid={own ? 'instruction-readonly' : 'instruction-inherited'}>
      {own ? (
        <Alert><Info /><AlertTitle>Read-only</AlertTitle>
          <AlertDescription>{i.level === 'organization' ? "The organization's administrators change these instructions." : i.level === 'instance' ? 'Instance admins change these instructions.' : 'Project admins change the project’s instructions.'}</AlertDescription></Alert>
      ) : i.locked ? (
        <Alert className="border-brand/30 bg-brand/5"><Lock className="text-brand" /><AlertTitle>Locked by {from}</AlertTitle>
          <AlertDescription>It applies here as it is: it comes first in every prompt as binding policy, and nothing in this project can replace it or switch it off. Add your own instructions next to it.</AlertDescription></Alert>
      ) : (
        <Alert><Info /><AlertTitle>Inherited from {LEVEL_LABEL[i.level].toLowerCase()}</AlertTitle>
          <AlertDescription>{from.charAt(0).toUpperCase() + from.slice(1)} change it. This project can replace it with its own text, or switch it off here.{by && <> Here it is {i.state === 'switched_off' ? 'switched off' : 'replaced'} by <span className="font-medium text-foreground">{by.title}</span>.</>}</AlertDescription></Alert>
      )}
      {i.description && <p className="text-sm text-muted-foreground">{i.description}</p>}
      <pre className="max-h-[50svh] overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap" data-testid="instruction-inherited-body">{i.body}</pre>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Surfaces</dt><dd>{i.appliesTo.surfaces?.length ? i.appliesTo.surfaces.map((s) => SURFACE_LABEL[s] ?? s).join(', ') : 'Every surface except automation labels'}</dd>
        <dt className="text-muted-foreground">Size</dt><dd className="tabular-nums">{i.chars.toLocaleString('en')} characters, about {i.tokensEst.toLocaleString('en')} tokens</dd>
        <dt className="text-muted-foreground">Changed</dt><dd><TimeAgo date={i.updatedAt} /> · version {i.version}</dd>
      </dl>
      {canWrite && !own && !i.locked && !by && (
        <div className="flex flex-wrap gap-2 border-t pt-4">
          <Button variant="outline" onClick={() => onStart({ kind: 'new', defaults: { level: 'project', title: i.title, slug: `our-${i.slug}`.slice(0, 48), slugTouched: true, body: i.body, description: i.description, activation: i.activation, replaces: i.slug } })} data-testid="instruction-replace-here"><CopyPlus />Replace here</Button>
          <Button variant="outline" onClick={() => onStart({ kind: 'new', defaults: { level: 'project', title: `Off: ${i.title}`.slice(0, 80), slug: `no-${i.slug}`.slice(0, 48), slugTouched: true, body: 'Switched off for this project.', replaces: i.slug, enabled: false } })} data-testid="instruction-switch-off-here"><EyeOff />Switch off here</Button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ versions

function VersionsTab({ scope, instruction: i, canRestore, members, dirty, onRestored }: { scope: InstructionScope; instruction: Instruction; canRestore: boolean; members?: Map<string, string>; dirty: boolean; onRestored: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: instructionKeys.versions(scope, i.id), queryFn: () => instructionsApi(scope).versions(i.id), retry: false })
  const versions = q.data?.versions ?? []
  const [picked, setPicked] = useState<number | null>(null)
  const [against, setAgainst] = useState<'previous' | 'current'>('previous')
  const [busy, setBusy] = useState(false)
  const current = versions[0]
  const sel = versions.find((v) => v.version === picked) ?? current
  const base: InstructionVersion | undefined = sel && (against === 'current' ? current : versions.find((v) => v.version < sel.version))
  const older = base && sel && base.version > sel.version ? sel : base
  const newer = base && sel && base.version > sel.version ? base : sel
  const lines = useMemo(() => (older && newer && older !== newer ? diffLines(versionText(older), versionText(newer)) : []), [older, newer])
  const restore = async (v: InstructionVersion) => {
    setBusy(true)
    try {
      const check = await instructionsApi(scope).restore(i.id, v.version, true)
      // TES-551 review: the dry run's warnings (over budget, replaces nothing) are part of the question.
      const ok = await confirmDialog({ title: `Restore version ${v.version}?`, confirmLabel: 'Restore',
        description: (
          <span className="block space-y-2" data-testid="instruction-restore-confirm">
            <span className="block">Its content becomes version {i.version + 1}; the history keeps every version.{dirty ? ' Your unsaved changes in the editor are discarded.' : ''}</span>
            {check.warnings.map((w) => (
              <span key={w.code} className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200" data-testid="instruction-restore-warning" data-code={w.code}>
                <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />{w.message}
              </span>
            ))}
          </span>
        ) })
      if (!ok) return
      const r = await instructionsApi(scope).restore(i.id, v.version)
      await qc.invalidateQueries({ queryKey: instructionKeys.all })
      void qc.invalidateQueries({ queryKey: ['ai-prompt-preview'] })
      onRestored()
      setPicked(null); setAgainst('previous')
      toast.success(`Version ${v.version} restored as version ${r.instruction.version}`)
    } catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) } finally { setBusy(false) }
  }
  if (q.error) return <div className="p-4 sm:p-6"><ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} /></div>
  if (q.isLoading) return <div className="space-y-3 p-4 sm:p-6" aria-busy="true"><Skeleton className="h-32 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
  if (!versions.length) return <div className="p-4 sm:p-6"><EmptyState variant="card" icon={History} title="No versions yet">Every save is a version.</EmptyState></div>
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-6" data-testid="instruction-versions">
      <section className="overflow-hidden rounded-xl border bg-card" aria-labelledby="ins-versions-h">
        <h3 id="ins-versions-h" className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{versions.length} version{versions.length === 1 ? '' : 's'} · the last 100 are kept</h3>
        <ul className="max-h-60 divide-y overflow-y-auto" aria-label="Versions">
          {versions.map((v) => {
            const on = sel?.version === v.version
            return (
              <li key={v.version} className={cn('flex min-w-0 items-center gap-2 pr-2', on && 'bg-accent')}>
                <button type="button" onClick={() => setPicked(v.version)} aria-current={on || undefined} data-testid="instruction-version" data-version={v.version}
                  className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
                  <span className="flex items-center gap-1.5 font-medium">v{v.version}{v.version === current.version && <Badge className="h-4 px-1 text-[10px]">Current</Badge>}{!v.enabled && <Badge variant="outline" className="h-4 px-1 text-[10px]">Off</Badge>}</span>
                  <span className="max-w-full truncate text-xs text-muted-foreground"><TimeAgo date={v.savedAt} /> · {whoLabel(v.savedBy, members)} · {v.title}</span>
                </button>
                {canRestore && v.version !== current.version && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => restore(v)} aria-label={`Restore version ${v.version}`} data-testid="instruction-restore"><RotateCcw />Restore</Button>
                )}
              </li>
            )
          })}
        </ul>
      </section>
      {sel && (
        <section className="overflow-hidden rounded-xl border bg-card" aria-label={`Version ${sel.version}`} data-testid="instruction-version-detail" data-version={sel.version}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold">{older && newer && older !== newer ? `v${older.version} → v${newer.version}` : `v${sel.version}`}</h3>
              <p className="text-xs text-muted-foreground" data-testid="instruction-version-changes">{older && newer && older !== newer ? (changedLines(lines) ? `${changedLines(lines)} changed line${changedLines(lines) === 1 ? '' : 's'}` : 'No differences') : 'The first version'}</p>
            </div>
            <ToggleGroup type="single" size="sm" variant="outline" value={against} onValueChange={(v) => v && setAgainst(v as 'previous' | 'current')} aria-label="Compare with">
              <ToggleGroupItem value="previous" disabled={sel.version === versions[versions.length - 1].version}>Previous</ToggleGroupItem>
              <ToggleGroupItem value="current" disabled={sel.version === current.version}>Current</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {older && newer && older !== newer
            ? <LineDiff lines={lines} left={`v${older.version}`} right={`v${newer.version}`} testId="instruction-diff" className="max-h-[50svh]" />
            : <pre className="max-h-[50svh] overflow-auto p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap" data-testid="instruction-diff">{versionText(sel)}</pre>}
        </section>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ form pieces

function Field({ label, htmlFor, hint, count, children }: { label: string; htmlFor: string; hint?: ReactNode; count?: [number, number]; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Label htmlFor={htmlFor}>{label}</Label>
        {count && count[0] > count[1] * 0.8 && <span className={cn('text-xs tabular-nums', count[0] > count[1] ? 'font-medium text-destructive' : 'text-muted-foreground')}>{count[0]} / {count[1]}</span>}
      </div>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function OptionCard({ value, checked, title, hint, icon: Icon, testId }: { value: string; checked: boolean; title: string; hint?: string; icon?: typeof Info; testId: string }) {
  return (
    <label className={cn('flex min-w-0 cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-[border-color,background-color,box-shadow] hover:border-brand/30 hover:bg-accent/40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50 has-[:disabled]:cursor-default has-[:disabled]:opacity-70',
      checked && 'border-brand/50 bg-brand/5 shadow-xs dark:bg-brand/10')} data-testid={testId} data-checked={checked || undefined}>
      <RadioGroupItem value={value} className="mt-0.5" aria-label={title} />
      <span className="min-w-0 space-y-0.5">
        <span className="flex items-center gap-1.5 text-sm font-medium">{Icon && <Icon className="size-3.5 text-muted-foreground" aria-hidden />}{title}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

function SwitchRow({ id, label, hint, checked, onChange, testId }: { id: string; label: string; hint: ReactNode; checked: boolean; onChange: (v: boolean) => void; testId: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-0.5"><Label htmlFor={id}>{label}</Label><p className="text-xs text-muted-foreground" id={`${id}-hint`}>{hint}</p></div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-hint`} data-testid={testId} />
    </div>
  )
}


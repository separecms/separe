// TES-773: the standing goals of a custom agent, on its page (Settings › AI › Agents › <agent>), project admins.
// A goal is a plain statement with a check that finds the documents missing it. Goals are dry runs: a check (on a
// schedule, after events, or Check now) writes a report and changes nothing; "Run the fixes as proposals" starts a run
// at autonomy suggest whose changes wait in Tasks. New goals are off (checked only on demand).
// TES-773: a goal's mode (Report only, Propose fixes, Fix) says what an automatic check does with what it finds; the
// row names it, and a report says when its mode did not start the fixes.
// API: lib/ai-agents.ts goalsApi (…/ai/agents/:id/goals).
import { useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Loader2, Pencil, Plus, RefreshCw, Target, Trash2, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { documentTypes } from '@/lib/schema'
import { docPath } from '@/lib/links'
import { fmtUsd } from '@/lib/ai-governance'
import { browserZone } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import {
  GOAL_CHECK_HINT, GOAL_CHECK_LABEL, GOAL_EVENT_LABEL, GOAL_MODE_HINT, GOAL_MODE_LABEL, GOAL_TRIGGER_LABEL, goalKeys, goalsApi,
  type AgentView, type Goal, type GoalCheck, type GoalCheckKind, type GoalEvent, type GoalMode, type GoalInput, type GoalReport, type GoalReportSummary, type GoalSchedule,
} from '@/lib/ai-agents'
import type { BuilderField } from '@/screens/query/builder'
import type { GoalMatch } from '../../../../../src/ai/goals/rules.ts'
import { CheckPreview, GoalRules, ruleDrafts, rulesOf, rulesText, useRuleFields, type RuleDraft } from './GoalRules' // TES-935
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { ModuleOff } from '@/components/app/ModuleOff'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { isActive } from '@/lib/ai-agents'
import { RunStatusBadge } from './parts'
import { MultiPicker, type PickOption } from '@/components/ai/instructions/parts'

// ------------------------------------------------------------------------------------------------ schedules
type SchedulePreset = 'none' | 'hourly' | 'daily' | 'weekly' | 'custom'
const PRESET_LABEL: Record<SchedulePreset, string> = { none: 'Not scheduled', hourly: 'Every hour', daily: 'Every day at 07:00', weekly: 'Every Monday at 07:00', custom: 'Custom (cron)' }
const PRESET_CRON: Partial<Record<SchedulePreset, string>> = { daily: '0 7 * * *', weekly: '0 7 * * 1' }

function presetOf(s: GoalSchedule | null): SchedulePreset {
  if (!s) return 'none'
  if (s.everyMinutes === 60) return 'hourly'
  if (s.cron === PRESET_CRON.daily) return 'daily'
  if (s.cron === PRESET_CRON.weekly) return 'weekly'
  return 'custom'
}
/** "Every day at 07:00 (Europe/Bratislava)", "Every 2 hours", "Cron 0 6 * * 1-5". */
export function scheduleText(s: GoalSchedule | null): string {
  if (!s) return 'Not scheduled'
  const zone = s.timezone ? ` (${s.timezone})` : ''
  if (s.everyMinutes) return s.everyMinutes === 60 ? 'Every hour' : s.everyMinutes % 60 === 0 ? `Every ${s.everyMinutes / 60} hours` : `Every ${s.everyMinutes} minutes`
  if (s.cron === PRESET_CRON.daily) return `Every day at 07:00${zone}`
  if (s.cron === PRESET_CRON.weekly) return `Every Monday at 07:00${zone}`
  return `Cron ${s.cron}${zone}`
}
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

// ------------------------------------------------------------------------------------------------ the card
export function StandingGoals({ agent }: { agent: AgentView }) {
  const p = useProject()
  const qc = useQueryClient()
  const canWrite = p.can('admin') && !p.project.archivedAt
  const q = useQuery({ queryKey: goalKeys.list(p.pid, agent.id), queryFn: () => goalsApi(p.pid, agent.id).list(), retry: false })
  const [editing, setEditing] = useState<Goal | 'new' | null>(null)
  const [report, setReport] = useState<{ goal: Goal; id: string } | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: goalKeys.list(p.pid, agent.id) })

  let body
  if (q.error instanceof ApiError && q.error.code === 'module_disabled') body = <ModuleOff module="agents" />
  else if (q.error) body = <ErrorState error={q.error} onRetry={() => q.refetch()} size="compact" framed />
  else if (!q.data) body = <div className="space-y-2" aria-busy="true" aria-label="Loading standing goals"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-20 rounded-xl" /></div>
  else if (!q.data.goals.length) {
    body = (
      <EmptyState variant="card" icon={Target} title="No standing goals yet" data-testid="goals-empty"
        action={canWrite ? <Button variant="outline" size="sm" onClick={() => setEditing('new')} data-testid="goal-new"><Plus />New goal</Button> : undefined}>
        A goal is something this agent keeps true, such as “Every product has a description”. A check finds the documents that miss it and writes a report. Nothing is changed until you run the fixes as proposals.
      </EmptyState>
    )
  } else {
    body = (
      <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label={`Standing goals of ${agent.name}`}>
        {q.data.goals.map((g) => <GoalRow key={g.id} goal={g} canWrite={canWrite} onEdit={() => setEditing(g)} onReport={(id) => setReport({ goal: g, id })} onChanged={refresh} />)}
      </ul>
    )
  }
  const full = !!q.data && q.data.goals.length >= q.data.max

  return (
    <section className="space-y-4 border-t pt-6" aria-labelledby="agent-goals-title" data-testid="agent-goals">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="agent-goals-title" className="flex items-center gap-2 text-base font-semibold"><Target className="size-4 text-muted-foreground" aria-hidden />Standing goals</h2>
          <p className="text-sm text-muted-foreground">What this agent keeps true. A check lists the documents that miss a goal and what the agent would do. Each goal’s mode says whether you start the fixes or the agent does after an automatic check.</p>
        </div>
        {canWrite && !!q.data?.goals.length && (
          <Button size="sm" variant="outline" onClick={() => setEditing('new')} disabled={full} title={full ? `An agent has at most ${q.data.max} goals` : undefined} data-testid="goal-new"><Plus />New goal</Button>
        )}
      </div>
      {body}
      <GoalDialog agent={agent} goal={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <ReportDialog agent={agent} target={report} canWrite={canWrite} onClose={() => setReport(null)} onChanged={refresh} />
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ one goal
function GoalRow({ goal: g, canWrite, onEdit, onReport, onChanged }: { goal: Goal; canWrite: boolean; onEdit: () => void; onReport: (id: string) => void; onChanged: () => void }) {
  const p = useProject()
  const [checking, setChecking] = useState(false)
  const [toggling, setToggling] = useState(false)
  const r = g.lastReport
  const check = async () => {
    setChecking(true)
    try {
      const res = await goalsApi(p.pid, g.agent.id).check(g.id)
      onChanged()
      const rep = res.report
      if (rep.status === 'error') toast.error('The check failed', { description: rep.error?.message })
      else toast.success(rep.missing ? `${plural(rep.missing, 'document')} of ${rep.examined.toLocaleString()} miss the goal` : `All ${plural(rep.examined, 'document')} meet the goal`)
    } catch (e) { toastError(e) } finally { setChecking(false) }
  }
  const toggle = async (on: boolean) => {
    setToggling(true)
    try { await goalsApi(p.pid, g.agent.id).update(g.id, { enabled: on }); onChanged(); toast.success(on ? `“${g.title}” is checked on its own` : `“${g.title}” is checked only on demand`) }
    catch (e) { toastError(e) } finally { setToggling(false) }
  }
  const rules = g.check.kind === 'query' && g.check.rules ? { list: g.check.rules, match: g.check.match } : null
  const ruleFields = useRuleFields(useMemo(() => g.check.types ?? [], [g.check.types]))
  const when = [g.schedule ? scheduleText(g.schedule) : null, ...g.events.map((e) => GOAL_EVENT_LABEL[e].replace(/^After a/, 'after a'))].filter(Boolean).join(', ')
  return (
    <li className={cn('space-y-3 px-4 py-3', !g.enabled && 'bg-muted/30')} data-testid="goal-row" data-goal={g.id} data-enabled={g.enabled}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-medium [overflow-wrap:anywhere]" data-testid="goal-title">{g.title}</span>
            <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal" data-testid="goal-check-kind">{g.check.kind === 'query' && !g.check.rules ? 'GROQ filter' : GOAL_CHECK_LABEL[g.check.kind]}</Badge>
            {!g.enabled && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">Off</Badge>}
            <Badge variant={g.mode === 'dry_run' ? 'outline' : 'secondary'} className="h-5 px-1.5 text-[11px] font-normal" title={GOAL_MODE_HINT[g.mode ?? 'dry_run']} data-testid="goal-mode">{GOAL_MODE_LABEL[g.mode ?? 'dry_run']}</Badge>
          </div>
          {rules && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="goal-rules-text">Missed when {rulesText(rules.list, rules.match, ruleFields)}</p>}
          <p className="text-xs text-muted-foreground" data-testid="goal-when">
            {g.enabled ? (when ? `Checked ${when.charAt(0).toLowerCase()}${when.slice(1)}` : 'Checked only on demand') : 'Off: checked only on demand'}
            {g.enabled && g.nextCheckAt && <> · next <TimeAgo date={g.nextCheckAt} /></>}
            {g.enabled && g.pending && <> · a check is due after a change</>}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canWrite && <Button variant="outline" size="sm" onClick={check} disabled={checking} data-testid="goal-check">{checking ? <Loader2 className="animate-spin" /> : <RefreshCw />}Check now</Button>}
          {canWrite && <Button variant="ghost" size="icon-sm" onClick={onEdit} aria-label={`Edit “${g.title}”`} data-testid="goal-edit"><Pencil /></Button>}
          <Switch checked={g.enabled} disabled={!canWrite} aria-busy={toggling} onCheckedChange={(on) => { if (!toggling) void toggle(on) }} aria-label={`Check “${g.title}” on its own`} data-testid="goal-toggle" />
        </div>
      </div>
      <LastReport report={r} onOpen={r ? () => onReport(r.id) : undefined} />
    </li>
  )
}

/** The newest report in one line, its first documents, and the way to the full report. */
function LastReport({ report: r, onOpen }: { report: GoalReportSummary | null; onOpen?: () => void }) {
  if (!r) return <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground" data-testid="goal-no-report">Not checked yet. Check now to see which documents miss it.</p>
  const failed = r.status === 'error'
  return (
    <button type="button" onClick={onOpen} className="group block w-full rounded-lg border bg-background px-3 py-2 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="goal-last-report" data-missing={r.missing}>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        {failed ? <span className="font-medium text-destructive">The check failed</span>
          : r.missing ? <span><span className="font-semibold tabular-nums">{r.missing.toLocaleString()}</span> of {plural(r.examined, 'document')} miss it</span>
          : <span>All {plural(r.examined, 'document')} meet it</span>}
        <span className="text-xs text-muted-foreground">{GOAL_TRIGGER_LABEL[r.trigger]} · <TimeAgo date={r.createdAt} /></span>
        {r.fixRunId && (!r.fixRun || isActive(r.fixRun.status) || r.fixRun.status === 'succeeded'
          ? <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{r.fixRun?.status === 'succeeded' ? 'Fixes run done' : 'Fixes started'}</Badge>
          : <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">Fixes: <RunStatusBadge status={r.fixRun.status} stopped={r.fixRun.stopped} className="h-5 text-[11px]" /></span>)}
        <span className="flex-1" />
        <span className="flex items-center gap-0.5 text-xs text-muted-foreground group-hover:text-foreground">Full report<ChevronRight className="size-3.5" aria-hidden /></span>
      </span>
      {failed && r.error && <span className="mt-0.5 block text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.error.message}</span>}
      {!failed && !!r.sample?.length && (
        <span className="mt-1 block truncate text-xs text-muted-foreground" data-testid="goal-sample">
          {r.sample.map((d) => d.title || d.id).join(', ')}{r.missing > r.sample.length ? `, and ${(r.missing - r.sample.length).toLocaleString()} more` : ''}
        </span>
      )}
    </button>
  )
}

// ------------------------------------------------------------------------------------------------ add and edit
interface Draft { title: string; kind: GoalCheckKind; /** TES-935: a query check by its rules, or by a filter written by hand (Advanced). */ by: 'rules' | 'filter'; rules: RuleDraft[]; match: GoalMatch; filter: string; types: string[]; fix: string; dataset: string; preset: SchedulePreset; cron: string; zone: string; events: GoalEvent[]; enabled: boolean; mode: GoalMode }
const DEFAULT_DATASET = '__default'
function draftOf(g: Goal | null): Draft {
  if (!g) return { title: '', kind: 'query', by: 'rules', rules: [], match: 'any', filter: '', types: [], fix: '', dataset: DEFAULT_DATASET, preset: 'none', cron: '0 7 * * 1-5', zone: browserZone(), events: [], enabled: false, mode: 'dry_run' }
  const preset = presetOf(g.schedule)
  const query = g.check.kind === 'query' ? g.check : null
  return {
    title: g.title, kind: g.check.kind, by: query && !query.rules ? 'filter' : 'rules', rules: ruleDrafts(query?.rules), match: query?.match ?? 'any', filter: query?.filter ?? '', types: g.check.types ?? [], fix: g.fix, dataset: g.dataset ?? DEFAULT_DATASET,
    preset, cron: g.schedule?.cron ?? '0 7 * * 1-5', zone: g.schedule?.timezone ?? browserZone(), events: g.events, enabled: g.enabled, mode: g.mode ?? 'dry_run',
  }
}
/** The check as the API takes it; null while it is not complete. */
function checkOf(d: Draft, fields: BuilderField[]): GoalCheck | null {
  const types = d.types.length ? { types: d.types } : {}
  if (d.kind !== 'query') return { kind: d.kind, ...types }
  if (d.by === 'filter') return d.filter.trim() ? { kind: 'query', filter: d.filter.trim(), ...types } : null
  const rules = d.types.length ? rulesOf(d.rules, fields) : null
  return rules && { kind: 'query', ...types, rules, ...(rules.length > 1 ? { match: d.match } : {}) }
}
function inputOf(d: Draft, check: GoalCheck): GoalInput {
  const schedule: GoalSchedule | null = d.preset === 'none' ? null : d.preset === 'hourly' ? { everyMinutes: 60 }
    : { cron: d.preset === 'custom' ? d.cron.trim() : PRESET_CRON[d.preset]!, timezone: d.zone }
  return {
    title: d.title.trim(), check,
    fix: d.fix.trim(), dataset: d.dataset === DEFAULT_DATASET ? null : d.dataset, schedule, events: d.events, enabled: d.enabled, mode: d.mode,
  }
}

function GoalDialog({ agent, goal, onClose, onSaved }: { agent: AgentView; goal: Goal | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const p = useProject()
  const id = useId()
  const existing = goal && goal !== 'new' ? goal : null
  const [d, setD] = useState<Draft>(() => draftOf(existing))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (goal) { setD(draftOf(goal === 'new' ? null : goal)); setError(null) } }, [goal])
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }))
  const typeOptions: PickOption[] = useMemo(() => documentTypes(p.schema).map((t) => ({ value: t.name, label: t.title ?? t.name })), [p.schema])
  const field = error instanceof ApiError ? String(error.details?.field ?? '') : ''
  const errAt = (f: string) => (field === f || field.startsWith(`${f}.`) ? (error as ApiError).message : null)
  const fields = useRuleFields(d.types)
  const check = checkOf(d, fields)
  const missing = !d.title.trim() || !check || (d.preset === 'custom' && !d.cron.trim())

  const rulesOn = d.kind === 'query' && d.by === 'rules'
  const setTypes = (types: string[]) => set({ types, ...(rulesOn && types.length && !d.rules.length ? { rules: [{ field: '', op: 'empty', value: '' }] } : {}) })
  // The rules' own filter, as the server wrote it, is where a filter by hand starts; back to the rules keeps them.
  const setByFilter = async (on: boolean) => {
    if (!on) { set({ by: 'rules', ...(!d.rules.length && d.types.length ? { rules: [{ field: '', op: 'empty', value: '' }] } : {}) }); return }
    const made = check ? await goalsApi(p.pid, agent.id).try(check, d.dataset === DEFAULT_DATASET ? null : d.dataset).then((r) => (r.check.kind === 'query' ? r.check.filter : undefined), () => undefined) : undefined
    set({ by: 'filter', ...(made ? { filter: made } : {}) })
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (missing || !check) return
    setSaving(true); setError(null)
    try {
      const api = goalsApi(p.pid, agent.id)
      if (existing) await api.update(existing.id, inputOf(d, check)); else await api.create(inputOf(d, check))
      onSaved()
      toast.success(existing ? 'Goal saved' : `${agent.name} has a new goal`, { description: existing ? undefined : 'Check it now to see the first report.' })
      onClose()
    } catch (err) { setError(err) } finally { setSaving(false) }
  }
  const remove = async () => {
    if (!existing) return
    const ok = await confirmDialog({ title: `Delete “${existing.title}”?`, description: 'The goal and its reports go. Runs it started and their proposals stay.', confirmLabel: 'Delete goal', destructive: true })
    if (!ok) return
    try { await goalsApi(p.pid, agent.id).remove(existing.id); onSaved(); toast.success('Goal deleted'); onClose() } catch (err) { toastError(err) }
  }

  return (
    <Dialog open={!!goal} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-0 p-0 sm:max-w-xl" data-testid="goal-dialog">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle>{existing ? 'Edit goal' : 'New goal'}</DialogTitle>
          <DialogDescription>What {agent.name} keeps true, and the check that finds the documents that miss it. Checks change nothing.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex min-h-0 flex-1 flex-col" noValidate>
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-title`}>Goal</Label>
              <Input id={`${id}-title`} value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Every product has a description" maxLength={200} autoFocus aria-invalid={!!errAt('title')} data-testid="goal-title-input" />
              {errAt('title') && <p className="text-xs text-destructive">{errAt('title')}</p>}
            </div>

            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Check</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-kind`} className="text-xs text-muted-foreground">Finds</Label>
                  <Select value={d.kind} onValueChange={(v) => set({ kind: v as GoalCheckKind })}>
                    <SelectTrigger id={`${id}-kind`} className="w-full" data-testid="goal-kind"><SelectValue /></SelectTrigger>
                    <SelectContent>{(Object.keys(GOAL_CHECK_LABEL) as GoalCheckKind[]).map((k) => <SelectItem key={k} value={k}>{GOAL_CHECK_LABEL[k]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor={`${id}-types`} className="text-xs text-muted-foreground">In types</Label>
                  <MultiPicker id={`${id}-types`} label="Document types" fill values={d.types} options={typeOptions} onChange={setTypes} placeholder={rulesOn ? 'Pick a type' : 'Every type'} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{GOAL_CHECK_HINT[d.kind]}</p>
              {rulesOn && <GoalRules rows={d.rules} match={d.match} types={d.types} onChange={(rules) => set({ rules })} onMatch={(match) => set({ match })} />}
              {d.kind === 'query' && d.by === 'filter' && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-filter`} className="text-xs text-muted-foreground">Misses the goal when this GROQ filter is true</Label>
                  <Textarea id={`${id}-filter`} value={d.filter} onChange={(e) => set({ filter: e.target.value })} rows={2} className="font-mono text-xs" placeholder='e.g. !defined(description) || length(description) < 40' aria-invalid={!!errAt('check')} data-testid="goal-filter" />
                </div>
              )}
              <CheckPreview agentId={agent.id} check={check} dataset={d.dataset === DEFAULT_DATASET ? null : d.dataset} />
              {d.kind === 'query' && (
                <Collapsible defaultOpen={d.by === 'filter'}>
                  <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50" data-testid="goal-advanced"><ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden />Advanced</CollapsibleTrigger>
                  <CollapsibleContent className="pt-2">
                    <label className="flex items-start gap-3 rounded-lg border px-3 py-2.5">
                      <Switch checked={d.by === 'filter'} onCheckedChange={setByFilter} className="mt-0.5" data-testid="goal-by-filter" />
                      <span className="space-y-0.5">
                        <span className="block text-sm font-medium">Write the check as a GROQ filter</span>
                        <span className="block text-xs text-muted-foreground">For what the rules cannot say. It starts from the filter your rules make.</span>
                      </span>
                    </label>
                  </CollapsibleContent>
                </Collapsible>
              )}
              {errAt('check') && <p className="text-xs text-destructive">{errAt('check')}</p>}
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor={`${id}-fix`}>How to fix it <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Textarea id={`${id}-fix`} value={d.fix} onChange={(e) => set({ fix: e.target.value })} rows={3} maxLength={2000} placeholder="e.g. Write a two-sentence description from the product's name and category." data-testid="goal-fix" />
              <p className="text-xs text-muted-foreground">Part of the task when you run the fixes. The agent proposes a change for each document; a person applies it in All tasks.</p>
            </div>

            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">When it is checked</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-schedule`} className="text-xs text-muted-foreground">Schedule</Label>
                  <Select value={d.preset} onValueChange={(v) => set({ preset: v as SchedulePreset })}>
                    <SelectTrigger id={`${id}-schedule`} className="w-full" data-testid="goal-schedule"><SelectValue /></SelectTrigger>
                    <SelectContent>{(Object.keys(PRESET_LABEL) as SchedulePreset[]).map((k) => <SelectItem key={k} value={k}>{PRESET_LABEL[k]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                {p.datasets.length > 1 && (
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-dataset`} className="text-xs text-muted-foreground">Dataset</Label>
                    <Select value={d.dataset} onValueChange={(v) => set({ dataset: v })}>
                      <SelectTrigger id={`${id}-dataset`} className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_DATASET}>The default dataset</SelectItem>
                        {p.datasets.map((x) => <SelectItem key={x.name} value={x.name}>{x.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              {d.preset === 'custom' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-cron`} className="text-xs text-muted-foreground">Cron</Label>
                    <Input id={`${id}-cron`} value={d.cron} onChange={(e) => set({ cron: e.target.value })} className="font-mono text-xs" placeholder="e.g. 0 7 * * 1-5" aria-invalid={!!errAt('schedule')} data-testid="goal-cron" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-zone`} className="text-xs text-muted-foreground">Time zone</Label>
                    <Input id={`${id}-zone`} value={d.zone} onChange={(e) => set({ zone: e.target.value })} placeholder="e.g. Europe/Bratislava" />
                  </div>
                </div>
              )}
              {errAt('schedule') && <p className="text-xs text-destructive">{errAt('schedule')}</p>}
              <div className="space-y-2">
                {(Object.keys(GOAL_EVENT_LABEL) as GoalEvent[]).map((ev) => (
                  <label key={ev} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={d.events.includes(ev)} onCheckedChange={(on) => set({ events: on ? [...d.events, ev] : d.events.filter((x) => x !== ev) })} data-testid={`goal-event-${ev}`} />
                    {GOAL_EVENT_LABEL[ev]}
                  </label>
                ))}
                <p className="text-xs text-muted-foreground">After an event the goal is checked within a few minutes, at most once every 15 minutes.</p>
              </div>
              <label className="flex items-start gap-3 rounded-lg border px-3 py-2.5">
                <Switch checked={d.enabled} onCheckedChange={(on) => set({ enabled: on })} className="mt-0.5" data-testid="goal-enabled" />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium">Check it on its own</span>
                  <span className="block text-xs text-muted-foreground">On its schedule and after its events, while the agent is on. Off: only when you click Check now.</span>
                </span>
              </label>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-mode`}>After an automatic check</Label>
                <Select value={d.mode} onValueChange={(v) => set({ mode: v as GoalMode })}>
                  <SelectTrigger id={`${id}-mode`} className="w-full" data-testid="goal-mode-select"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">{(['dry_run', 'propose', 'act'] as const).map((m) => <SelectItem key={m} value={m}>{GOAL_MODE_LABEL[m]}</SelectItem>)}</SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{GOAL_MODE_HINT[d.mode]}{d.mode !== 'dry_run' ? ' The runs start as you: one at a time, within the agent’s budget and limits.' : ''}</p>
              </div>
            </fieldset>
            {error != null && !field && <ActionError error={error} title="The goal was not saved" />}
          </div>
          <DialogFooter className="border-t px-6 py-3">
            {existing && <Button type="button" variant="ghost" size="sm" className="mr-auto text-destructive hover:text-destructive" onClick={remove} data-testid="goal-delete"><Trash2 />Delete</Button>}
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={saving || missing} data-testid="goal-save">{saving && <Loader2 className="animate-spin" />}{existing ? 'Save' : 'Add goal'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ the full report
function ReportDialog({ agent, target, canWrite, onClose, onChanged }: { agent: AgentView; target: { goal: Goal; id: string } | null; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: goalKeys.report(p.pid, agent.id, target?.goal.id ?? '', target?.id ?? ''),
    queryFn: () => goalsApi(p.pid, agent.id).report(target!.goal.id, target!.id), enabled: !!target, retry: false,
  })
  const [fixing, setFixing] = useState(false)
  const r = q.data
  const fix = async (rep: GoalReport) => {
    const ok = await confirmDialog({
      title: 'Run the fixes as proposals?',
      description: <>{rep.plan?.summary} {rep.estimate?.usd != null ? `It costs about ${fmtUsd(rep.estimate.usd)}; the run stops at ${fmtUsd(rep.estimate.capUsd)}.` : rep.estimate ? `The run stops at ${fmtUsd(rep.estimate.capUsd)}.` : ''}</>,
      confirmLabel: 'Run the fixes',
    })
    if (!ok) return
    setFixing(true)
    try {
      const res = await goalsApi(p.pid, agent.id).fix(rep.goalId, rep.id)
      qc.setQueryData(goalKeys.report(p.pid, agent.id, rep.goalId, rep.id), res.report)
      onChanged()
      toast.success(`${agent.name} is working on ${plural(res.run.documents.length, 'document')}`, { description: 'Its proposals wait in All tasks.' })
    } catch (e) { toastError(e) } finally { setFixing(false) }
  }
  const docLink = (type: string, id: string) => (r && r.dataset === p.ds ? docPath(p.to, type, id) : null)

  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-0 p-0 sm:max-w-2xl" data-testid="goal-report-dialog">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle className="[overflow-wrap:anywhere]">{target?.goal.title ?? 'Report'}</DialogTitle>
          <DialogDescription>
            {r ? <>{GOAL_TRIGGER_LABEL[r.trigger]} check, <TimeAgo date={r.createdAt} />, in {r.dataset}. A dry run: nothing was changed.</> : 'The report of a check. A dry run: nothing was changed.'}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} size="compact" />
            : !r ? <div className="space-y-2" aria-busy="true" aria-label="Loading the report"><Skeleton className="h-16 rounded-lg" /><Skeleton className="h-40 rounded-lg" /></div>
            : r.status === 'error' ? <ActionError error={new ApiError(422, r.error ?? { message: 'The check failed' })} title="The check failed" />
            : <>
              <dl className="grid grid-cols-3 divide-x rounded-lg border text-center" data-testid="goal-report-counts">
                <div className="px-3 py-2"><dt className="text-xs text-muted-foreground">Miss the goal</dt><dd className="text-lg font-semibold tabular-nums">{r.missing.toLocaleString()}</dd></div>
                <div className="px-3 py-2"><dt className="text-xs text-muted-foreground">Checked</dt><dd className="text-lg font-semibold tabular-nums">{r.examined.toLocaleString()}</dd></div>
                <div className="px-3 py-2"><dt className="text-xs text-muted-foreground">Estimated cost</dt><dd className="text-lg font-semibold tabular-nums" title={r.estimate?.basis}>{r.estimate ? (r.estimate.usd != null ? fmtUsd(r.estimate.usd) : 'No price') : '–'}</dd></div>
              </dl>
              {r.plan && (
                <div className="space-y-1 rounded-lg bg-muted/50 px-3 py-2.5 text-sm" data-testid="goal-report-plan">
                  <p className="flex items-center gap-1.5 font-medium"><Wand2 className="size-4 text-muted-foreground" aria-hidden />What {agent.name} would do</p>
                  <p className="text-muted-foreground">{r.plan.summary}</p>
                  {r.estimate && <p className="text-xs text-muted-foreground">{r.estimate.usd != null ? `About ${fmtUsd(r.estimate.usd)} for the first run, at most ${fmtUsd(r.estimate.maxUsd)}; ` : 'The model has no price, so the cost is not known; '}the run stops at {fmtUsd(r.estimate.capUsd)}.</p>}
                  {r.plan.blocked && <p className="text-xs text-destructive" data-testid="goal-report-blocked">{r.plan.blocked.message}.{r.plan.blocked.hint ? ` ${r.plan.blocked.hint}.` : ''}</p>}
                </div>
              )}
              {r.documents.length ? (
                <ul className="divide-y rounded-lg border" aria-label="Documents that miss the goal" data-testid="goal-report-documents">
                  {r.documents.map((x) => {
                    const to = docLink(x.type, x.id)
                    return (
                      <li key={x.id} className="flex min-w-0 items-baseline gap-3 px-3 py-2 text-sm">
                        <span className="min-w-0 flex-1">
                          {to ? <Link to={to} className="font-medium hover:underline [overflow-wrap:anywhere]">{x.title || x.id}</Link> : <span className="font-medium [overflow-wrap:anywhere]">{x.title || x.id}</span>}
                          {x.why && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{x.why}</span>}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{x.type}</span>
                      </li>
                    )
                  })}
                </ul>
              ) : <EmptyState size="compact" variant="card" icon={Target} title="Every document meets the goal" />}
              {r.truncated && <p className="text-xs text-muted-foreground">The report keeps the first {r.documents.length.toLocaleString()} of {r.missing.toLocaleString()}.</p>}
            </>}
        </div>
        <DialogFooter className="border-t px-6 py-3">
          {r?.fixRunId && <Button variant="outline" size="sm" asChild className="mr-auto"><Link to={p.to('settings', 'ai', 'calls', r.fixRun?.id ?? r.fixRunId)} data-testid="goal-report-run">Open the run</Link></Button>}
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
          {canWrite && r && r.status === 'ok' && r.missing > 0 && !r.fixRunId && (
            <Button size="sm" onClick={() => fix(r)} disabled={fixing || !r.plan?.canFix} title={r.plan?.blocked?.message} data-testid="goal-report-fix">
              {fixing ? <Loader2 className="animate-spin" /> : <Wand2 />}Run the fixes as proposals
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

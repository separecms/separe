// TES-551 (M5): the eval cases of custom agents (the agents module). TES-626: they live on each custom agent's page
// (Settings › AI › Agents › <agent>, `agent` set): that agent's cases (title, task, the kinds of their checks, on or off),
// New case and editing in a sheet (EvalCaseSheet), Run evals with the estimate first (RunEvalsDialog), and the recent
// eval runs of its cases; one opens in a sheet with its results (?evalRun=<id>). ?fromRun=<runId> opens a new case
// prefilled from that run (a run page's "Turn into an eval case"). Without `agent`: every agent's cases, grouped.
// TES-769: the built-in assistant has eval cases too (AssistantEvals, below the built-in agents on Settings › AI › Agents);
// its cases run as a turn of the person who starts the eval.
// API: …/ai/evals/cases[/:id], …/cases/from-run, …/evals/run, …/evals/runs[/:id][/cancel] (lib/ai-memory.ts).
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronRight, FlaskConical, Gavel, History, Loader2, Play, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { fmtUsd } from '@/lib/ai-governance'
import { evalKeys, evalsApi, useEvalRun, type EvalCase, type EvalRunInput, type EvalRunRow } from '@/lib/ai-memory'
import { useAgents, type AiAgent } from '@/lib/instructions'
import { useAgentList } from '@/lib/ai-agents'
import { toastError } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ModuleOff } from '@/components/app/ModuleOff'
import { cn } from '@/lib/utils'
import { EvalCaseSheet, type CaseTarget } from './EvalCaseSheet'
import { EvalRunResults } from './EvalRunResults'
import { CancelEvalButton, RunEvalsDialog } from './RunEvalsDialog'
import { CheckKindBadges, EvalRunStatusBadge, VARIANT_LABEL, type Variant } from './parts'
import { pct } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

export function EvalsView({ agent: only }: { agent?: { id: string; slug: string } } = {}) {
  const p = useProject()
  const qc = useQueryClient()
  const canWrite = p.can('admin') && !p.project.archivedAt
  const cases = useQuery({ queryKey: evalKeys.cases(p.pid), queryFn: () => evalsApi(p.pid).cases(), retry: false })
  const agentsQ = useAgents(p.pid)
  // The agents with eval cases: custom agents and the built-in assistant (TES-769).
  const custom = useMemo(() => (agentsQ.data ?? []).filter((a) => (a.kind === 'custom' || a.kind === 'assistant') && (!only || a.id === only.id)), [agentsQ.data, only?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const [params, setParams] = useSearchParams()
  const [target, setTarget] = useState<CaseTarget | null>(null)
  const [runInput, setRunInput] = useState<{ input: EvalRunInput; title: string } | null>(null)
  const openRun = params.get('evalRun')
  const setParam = (k: string, v: string | null) => setParams((cur) => { const n = new URLSearchParams(cur); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })

  // ?fromRun=<id>: a new case from that run (nothing is saved until Add case).
  const fromRun = params.get('fromRun')
  const [fromRunBusy, setFromRunBusy] = useState(false)
  useEffect(() => {
    if (!fromRun || !canWrite) return
    let live = true
    setFromRunBusy(true)
    evalsApi(p.pid).caseFromRun(fromRun)
      .then((r) => { if (live) setTarget({ kind: 'new', defaults: r.case }) })
      .catch((e) => { if (live) toastError(e) })
      .finally(() => { if (live) { setFromRunBusy(false); setParam('fromRun', null) } })
    return () => { live = false }
  }, [fromRun]) // eslint-disable-line react-hooks/exhaustive-deps

  if (cases.error instanceof ApiError && cases.error.code === 'module_disabled') return <ModuleOff module="agents" />
  if (cases.error) return <ErrorState error={cases.error} onRetry={() => cases.refetch()} />
  if (!cases.data || !agentsQ.data) return <div className="space-y-3" aria-busy="true" aria-label="Loading eval cases"><Skeleton className="h-9 w-64" /><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-32 rounded-xl" /></div>

  const list = only ? cases.data.filter((c) => c.agentId === only.id) : cases.data
  const onCount = list.filter((c) => c.enabled).length
  // Groups: the custom agents in their order, then cases whose agent is gone.
  const groups: { agent: AiAgent | null; key: string; name: string; cases: EvalCase[] }[] = []
  for (const a of custom) { const cs = list.filter((c) => c.agentId === a.id); if (cs.length) groups.push({ agent: a, key: a.id, name: a.name, cases: cs }) }
  const orphans = only ? [] : list.filter((c) => !custom.some((a) => a.id === c.agentId))
  if (orphans.length) groups.push({ agent: null, key: 'other', name: 'Other agents', cases: orphans })
  const datasets = p.datasets.map((d) => d.name)

  return (
    <div className="space-y-8" data-testid="evals-view">
      <section className="space-y-4" aria-labelledby="eval-cases-title">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="eval-cases-title" className="text-sm font-semibold">Eval cases <span className="font-normal text-muted-foreground tabular-nums">{list.length}</span></h2>
          {fromRunBusy && <span className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status"><Loader2 className="size-3.5 animate-spin" />Reading the run…</span>}
          <span className="flex-1" />
          {canWrite && list.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setRunInput({ input: only ? { agent: only.slug } : {}, title: 'Run evals' })} disabled={!onCount} title={onCount ? undefined : 'Turn a case on first'} data-testid="evals-run-all"><Play />Run evals</Button>
          )}
          {/* While there is no case, the empty state below holds the one New case button. */}
          {canWrite && custom.length > 0 && list.length > 0 && <Button size="sm" onClick={() => setTarget({ kind: 'new' })} data-testid="eval-case-new"><Plus />New case</Button>}
        </div>
        {custom.length === 0 && list.length === 0 ? (
          <EmptyState variant="card" icon={Bot} title="No custom agents to test" data-testid="evals-no-agents"
            action={canWrite ? <Button asChild variant="outline"><Link to={p.to('settings', 'ai', 'agents', 'new')}><Plus />New agent</Link></Button> : undefined}>
            Evals test custom agents: a task, and checks of what a good run does. Create an agent first.
          </EmptyState>
        ) : list.length === 0 ? (
          <EmptyState variant="card" icon={FlaskConical} title="No eval cases yet" data-testid="evals-empty"
            action={canWrite ? <Button onClick={() => setTarget({ kind: 'new' })} data-testid="eval-case-new"><Plus />New case</Button> : undefined}>
            A case is a task for an agent and checks of what it should do: call a tool, change nothing, answer with certain text. Run them before you change an agent or an instruction, and compare.
          </EmptyState>
        ) : (
          <div className="space-y-6">
            {groups.map((g) => (
              <section key={g.key} className="space-y-2" aria-label={g.name} data-testid="eval-agent-group" data-agent={g.agent?.slug ?? ''}>
                {!only && <div className="flex flex-wrap items-center gap-2">
                  <span className="flex size-6 items-center justify-center rounded-md border bg-muted text-muted-foreground" aria-hidden><Bot className="size-3.5" /></span>
                  <h3 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{g.name}</h3>
                  {g.agent && <span className="font-mono text-[11px] text-muted-foreground">{g.agent.slug}</span>}
                  <span className="flex-1" />
                  {canWrite && g.agent && (
                    <Button variant="ghost" size="sm" onClick={() => setRunInput({ input: { agent: g.agent!.slug }, title: `Run the evals of ${g.name}` })} disabled={!g.cases.some((c) => c.enabled)} data-testid="eval-agent-run">
                      <Play />Run these
                    </Button>
                  )}
                </div>}
                <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label={`Cases of ${g.name}`}>
                  {g.cases.map((c) => <CaseRow key={c.id} c={c} canWrite={canWrite} onOpen={() => setTarget({ kind: 'edit', case: c })} onToggle={async (on) => {
                    try {
                      await evalsApi(p.pid).saveCase({ title: c.title, input: c.input, checks: c.checks, enabled: on }, c.id)
                      await qc.invalidateQueries({ queryKey: evalKeys.cases(p.pid) })
                      toast.success(on ? `“${c.title}” is on` : `“${c.title}” is off`)
                    } catch (e) { toastError(e) }
                  }} />)}
                </ul>
              </section>
            ))}
          </div>
        )}
      </section>

      <RecentRuns caseIds={only ? new Set(list.map((c) => c.id)) : null} onOpen={(id) => setParam('evalRun', id)} />

      <EvalCaseSheet pid={p.pid} target={target} onClose={() => setTarget(null)} agents={custom} datasets={datasets} canWrite={canWrite} />
      <RunEvalsDialog pid={p.pid} open={!!runInput} onOpenChange={(o) => { if (!o) setRunInput(null) }} input={runInput?.input ?? {}} title={runInput?.title} />
      <EvalRunSheet pid={p.pid} id={openRun} canWrite={canWrite} onClose={() => setParam('evalRun', null)} />
    </div>
  )
}

function CaseRow({ c, canWrite, onOpen, onToggle }: { c: EvalCase; canWrite: boolean; onOpen: () => void; onToggle: (on: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <li className={cn('flex min-w-0 items-start gap-3 px-4 py-3 transition-colors hover:bg-accent/40', !c.enabled && 'bg-muted/30')} data-testid="eval-case-row" data-case={c.id} data-enabled={c.enabled}>
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 space-y-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="eval-case-open">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium [overflow-wrap:anywhere]" data-testid="eval-case-title-text">{c.title}</span>
          {!c.enabled && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">Off</Badge>}
          {c.input.dataset && <span className="font-mono text-[11px] text-muted-foreground">{c.input.dataset}</span>}
        </span>
        <span className="line-clamp-2 block text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="eval-case-task-preview">{c.input.task}</span>
        <CheckKindBadges checks={c.checks} className="pt-0.5" />
      </button>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
        <Switch checked={c.enabled} disabled={!canWrite || busy} aria-label={`${c.title} on`} data-testid="eval-case-toggle"
          onCheckedChange={async (on) => { setBusy(true); try { await onToggle(on) } finally { setBusy(false) } }} />
        <ChevronRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden />
      </div>
    </li>
  )
}

// ------------------------------------------------------------------------------------------------ recent eval runs
/** The recent eval runs; `caseIds`: only the runs of these cases (one agent's page). */
function RecentRuns({ caseIds, onOpen }: { caseIds: Set<string> | null; onOpen: (id: string) => void }) {
  const p = useProject()
  const q = useQuery({
    queryKey: evalKeys.runs(p.pid), queryFn: () => evalsApi(p.pid).runs(), retry: false,
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === 'running') ? 3_000 : false),
  })
  const rows = q.data && caseIds ? q.data.filter((r) => r.caseIds.some((id) => caseIds.has(id))) : q.data
  return (
    <section className="space-y-3" aria-labelledby="eval-runs-title" data-testid="eval-runs">
      <h2 id="eval-runs-title" className="text-sm font-semibold">Recent eval runs</h2>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !rows ? <Skeleton className="h-24 rounded-xl" />
        : rows.length === 0 ? (
          <EmptyState variant="card" size="compact" icon={History} title="No eval runs yet" data-testid="eval-runs-empty">Run evals to see how the agents do. Each run is kept here with its results.</EmptyState>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label="Eval runs">
            {rows.map((r) => <RunRow key={r.id} r={r} onOpen={() => onOpen(r.id)} />)}
          </ul>
        )}
    </section>
  )
}

function RunRow({ r, onOpen }: { r: EvalRunRow; onOpen: () => void }) {
  const variants = r.variants as Variant[]
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset" data-testid="eval-run-row" data-run={r.id} data-status={r.status}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <EvalRunStatusBadge status={r.status} />
            <TimeAgo date={r.createdAt} className="text-sm" />
            {r.draft && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">Compared <span className="font-mono">{r.draft.slug}</span></Badge>}
            {r.judge && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal"><Gavel className="size-3" aria-hidden />Judge</Badge>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            <span className="tabular-nums">{r.caseIds.length} case{r.caseIds.length === 1 ? '' : 's'}</span>
            {r.summary && variants.map((v) => {
              const s = r.summary![v]
              return s ? <span key={v} className="tabular-nums" data-testid="eval-run-row-summary" data-variant={v}>{variants.length > 1 ? `${VARIANT_LABEL[v]}: ` : ''}{s.passed} of {s.total} passed ({pct(s.passRate)})</span> : null
            })}
            <span className="tabular-nums">{fmtUsd(r.costUsd)}</span>
          </div>
        </div>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </li>
  )
}

/** One eval run in a sheet (?run=<id>): its results; Cancel while it runs. */
function EvalRunSheet({ pid, id, canWrite, onClose }: { pid: string; id: string | null; canWrite: boolean; onClose: () => void }) {
  const q = useEvalRun(pid, id)
  const run = q.data
  return (
    <Sheet open={!!id} onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent side="right" showCloseButton={false} className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl" data-testid="eval-run-sheet">
        <header className="flex shrink-0 items-start gap-3 border-b px-4 py-3 sm:px-6">
          <div className="min-w-0 flex-1 space-y-1">
            <SheetTitle className="text-base font-semibold">Eval run</SheetTitle>
            <SheetDescription className="text-xs">{run ? `${run.caseIds.length} case${run.caseIds.length === 1 ? '' : 's'}${run.variants.length > 1 ? ', saved and edited instructions side by side' : ''}. Each ran as a dry run of its agent.` : 'Loading…'}</SheetDescription>
          </div>
          {run?.status === 'running' && canWrite && id && <CancelEvalButton pid={pid} id={id} size="sm" />}
          <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose} data-testid="eval-run-sheet-close"><X /></Button></TooltipTrigger><TooltipContent>Close <span className="text-muted-foreground">Esc</span></TooltipContent></Tooltip>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
            : !run ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>
            : <EvalRunResults run={run} />}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/**
 * TES-769: the built-in assistant's eval cases, below the built-in agents (project admins, the agents module on). A case
 * runs as one assistant turn of the person who starts the eval: its proposals and held calls are checked, then discarded.
 */
export function AssistantEvals() {
  const p = useProject()
  const list = useAgentList(p.pid)
  const assistant = (useAgents(p.pid).data ?? []).find((a) => a.kind === 'assistant')
  if (!p.can('admin') || !list.data?.module.agents || !assistant) return null
  return (
    <section className="space-y-4 border-t pt-6" aria-labelledby="assistant-evals-title" data-testid="assistant-evals">
      <div className="space-y-1">
        <h2 id="assistant-evals-title" className="flex items-center gap-2 text-base font-semibold"><FlaskConical className="size-4 text-muted-foreground" aria-hidden />Evals of {assistant.name}</h2>
        <p className="text-sm text-muted-foreground">Test the assistant before you change its instructions or models: a question and checks of a good answer (it cites the handbook, proposes a change, leaves a delete for your click). Each case runs as one turn of yours on the real model; its proposals and held calls are discarded, nothing is changed.</p>
      </div>
      <EvalsView agent={{ id: assistant.id, slug: assistant.slug }} />
    </section>
  )
}

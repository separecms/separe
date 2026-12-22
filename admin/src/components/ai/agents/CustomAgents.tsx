// TES-551 (M2): Settings › AI › Agents, the custom agents (the agents module): the project's kill switch, one card per
// custom agent (role, autonomy, budget, on/off, why it is paused) with Run and Edit, and New agent. An agent opens on
// its own page (settings/ai/agents/<slug>, AgentEditorPage); Run asks for the task in a dialog (RunAgentDialog) and
// opens the run's page. While the module is off the section says where to turn it on. TES-551 (M6): From a recipe
// (RecipesDialog) and From a template (AgentGallery.tsx: ready agents and the organization's templates, TES-844). TES-825: both are in New agent's menu; the switch says on or
// off by itself (no Off chip).
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronDown, ChevronRight, Copy, Workflow, Loader2, Play, Plus, Puzzle } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { fmtUsd, PERIOD_LABEL } from '@/lib/ai-governance'
import { UnreadableTypes } from './Abilities'
import { AUTONOMY_LABEL, ROLE_LABEL, aiAgentKeys, aiRunsApi, customAgentsApi, useAgentList, type AgentView } from '@/lib/ai-agents'
import { instructionKeys } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { PauseCard } from './parts'
import { AgentGalleryDialog } from './AgentGallery' // TES-844
import { RecipesDialog } from './RecipesDialog'

export function CustomAgentsSection() {
  const p = useProject()
  const list = useAgentList(p.pid)
  const admin = p.can('admin')
  const canWrite = admin && !p.project.archivedAt
  const [run, setRun] = useState<AgentView | null>(null)
  const [fromTemplate, setFromTemplate] = useState(false)
  const [recipes, setRecipes] = useState(false)
  if (list.error && !(list.error instanceof ApiError && list.error.code === 'module_disabled')) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  if (!list.data) return <Skeleton className="h-40 rounded-xl" aria-label="Loading custom agents" />
  if (!list.data.module.agents) {
    return (
      <section className="flex flex-col gap-3 rounded-xl border border-dashed px-4 py-4 sm:flex-row sm:items-center" data-testid="custom-agents-off">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground" aria-hidden><Puzzle className="size-4" /></span>
        <div className="min-w-0 flex-1 space-y-0.5">
          <h2 className="text-sm font-semibold">Custom agents</h2>
          <p className="text-xs text-muted-foreground">Agents that work in the background with their own instructions, tools, role, autonomy and budget come with the AI agents module. It is off in this project.</p>
        </div>
        {admin && <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'plugins')}>Modules & plugins</Link></Button>}
      </section>
    )
  }
  const custom = list.data.agents.filter((a) => a.kind === 'custom')
  return (
    <div className="space-y-4" data-testid="custom-agents">
      <PauseCard scopeLabel="this project" queryKey={aiAgentKeys.pause(p.pid)} get={() => customAgentsApi(p.pid).pause()} set={(v) => customAgentsApi(p.pid).setPaused(v)}
        canWrite={canWrite} levels readOnlyNote="Project admins pause and resume the agents." testId="project-agents-pause" />
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Custom agents <span className="font-normal text-muted-foreground tabular-nums">{custom.length}</span></h2>
        <span className="flex-1" />
        {/* TES-825: one New agent, split: a blank agent, or from a recipe or a template (runs are on the Calls tab). */}
        {canWrite && (
          <div className="flex items-center">
            <Button size="sm" className="rounded-r-none" asChild><Link to={p.to('settings', 'ai', 'agents', 'new')} data-testid="agents-new"><Plus />New agent</Link></Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" className="rounded-l-none border-l border-primary-foreground/20" aria-label="More ways to add an agent" data-testid="agents-new-more"><ChevronDown /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setRecipes(true)} data-testid="agents-from-recipe"><Workflow />From a recipe…</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFromTemplate(true)} data-testid="agents-from-template"><Copy />From a template…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      {custom.length === 0 ? (
        <EmptyState variant="card" icon={Bot} title="No custom agents yet" data-testid="custom-agents-empty"
          action={canWrite ? <Button asChild><Link to={p.to('settings', 'ai', 'agents', 'new')}><Plus />New agent</Link></Button> : undefined}>
          An agent works on a task in the background: an SEO reviewer, a translator, a link checker. Start it here, over MCP or from an automation; what needs a person waits in All tasks.
        </EmptyState>
      ) : (
        <ul className="grid items-start gap-3 lg:grid-cols-2" aria-label="Custom agents">
          {custom.map((a) => <li key={a.id} className="min-w-0"><AgentCard agent={a} canWrite={canWrite} onRun={() => setRun(a)} /></li>)}
        </ul>
      )}
      <RunAgentDialog agent={run} onClose={() => setRun(null)} />
      {canWrite && <AgentGalleryDialog open={fromTemplate} onClose={() => setFromTemplate(false)} />}
      {canWrite && <RecipesDialog open={recipes} onClose={() => setRecipes(false)} />}
    </div>
  )
}

function AgentCard({ agent: a, canWrite, onRun }: { agent: AgentView; canWrite: boolean; onRun: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const toggle = async (on: boolean) => {
    if (!on && !(await confirmDialog({ title: `Turn off ${a.name}?`, description: 'Its active runs stop before their next step and no new run starts. Its settings and runs are kept.', confirmLabel: 'Turn off', destructive: true }))) return
    setBusy(true)
    try {
      await customAgentsApi(p.pid).setEnabled(a.slug, on)
      await qc.invalidateQueries({ queryKey: instructionKeys.agents(p.pid) })
      toast.success(on ? `${a.name} is on` : `${a.name} is off`)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const href = p.to('settings', 'ai', 'agents', a.slug)
  return (
    <article className={cn('flex min-w-0 flex-col rounded-xl border bg-card shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-brand/30 hover:shadow-md focus-within:border-brand/40 dark:border-input dark:bg-secondary', !a.enabled && 'bg-muted/30')}
      aria-labelledby={`ca-${a.slug}`} data-testid="custom-agent-card" data-agent={a.slug} data-enabled={a.enabled}>
      <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
        <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl border', a.enabled ? 'border-brand/20 bg-brand/10 text-brand' : 'bg-muted text-muted-foreground')} aria-hidden><Bot className="size-5" /></span>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id={`ca-${a.slug}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm font-semibold">
            <Link to={href} className="rounded-sm [overflow-wrap:anywhere] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="custom-agent-open">{a.name}</Link>
            <span className="font-mono text-[11px] font-normal text-muted-foreground">{a.slug}</span>
          </h3>
          {a.description && <p className="line-clamp-2 text-xs text-muted-foreground">{a.description}</p>}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {a.role && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal dark:bg-input/60">{ROLE_LABEL[a.role]}</Badge>}
            <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{AUTONOMY_LABEL[a.autonomy]}</Badge>
            <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">{a.budget ? `${fmtUsd(a.budget.limitUsd)} per ${PERIOD_LABEL[a.budget.period].toLowerCase()}` : 'Project budget only'}</Badge>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
          <Switch checked={a.enabled} onCheckedChange={toggle} disabled={!canWrite || busy} aria-label={`${a.name} on`} data-testid="custom-agent-enabled" />
        </div>
      </div>
      {a.paused && (
        <Notice size="sm" className="mx-4 mb-3 w-auto" data-testid="custom-agent-paused"><span className="font-medium">Turned off by Separe.</span> {a.paused.message}. Turn it on again to make yourself its owner.</Notice>
      )}
      <footer className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t px-4 py-2">
        <span className="mr-auto truncate text-xs text-muted-foreground">{a.owner ? `Set up by ${a.owner.label}` : 'No owner'}</span>
        <Button variant="outline" size="sm" onClick={onRun} disabled={!a.enabled} title={a.enabled ? undefined : 'Turn the agent on to run it'} data-testid="custom-agent-run"><Play />Run</Button>
        <Button variant="ghost" size="sm" asChild><Link to={href} aria-label={`Open ${a.name}`}>{canWrite ? 'Edit' : 'Open'}<ChevronRight /></Link></Button>
      </footer>
    </article>
  )
}

/** A document handed to a run (TES-772: Delegate to an agent…): its id and the title the dialog shows. */
export interface HandedDocument { id: string; /** '' when the caller has only the id (a list selection): the dialog shows the id */ title: string }

/** Start a run: the task, the dataset, an optional budget and a dry run; opens the run's page. */
/** `initialTask` fills the task when the dialog opens (the palette's Delegate on an open document, TES-785). */
/** TES-772: `documents` are handed to the run (it gets their ids and titles, and reads them with its own access);
 *  `choices` shows an agent picker (Delegate to an agent… on a selection or a task), `onPick` switches the agent. */
export function RunAgentDialog({ agent, onClose, initialTask, documents, choices, onPick }: { agent: AgentView | null; onClose: () => void; initialTask?: string; documents?: HandedDocument[]; choices?: AgentView[]; onPick?: (a: AgentView) => void }) {
  const p = useProject()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [task, setTask] = useState('')
  const [dataset, setDataset] = useState(p.ds)
  const [budget, setBudget] = useState('')
  const [dryRun, setDryRun] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => { if (agent && initialTask) setTask(initialTask) }, [agent, initialTask])
  const datasets = agent?.scope.datasets?.length ? agent.scope.datasets : p.datasets.map((d) => d.name)
  const ds = datasets.includes(dataset) ? dataset : datasets[0] ?? p.ds
  const max = agent?.limits.maxRunUsd
  // TES-935: what it gets nothing from, before the run instead of an empty report after it.
  const one = useQuery({ queryKey: aiAgentKeys.one(p.pid, agent?.slug ?? ''), queryFn: () => customAgentsApi(p.pid).get(agent!.slug), enabled: !!agent, retry: false, staleTime: 5_000 })
  const budgetNum = budget.trim() ? Number(budget.trim().replace(/^\$/, '').replace(',', '.')) : null
  const budgetBad = budgetNum !== null && (!Number.isFinite(budgetNum) || budgetNum <= 0 || (max !== undefined && budgetNum > max))
  const close = () => { if (!busy) { onClose(); setTask(''); setBudget(''); setDryRun(false); setError(null) } }
  const start = async () => {
    if (!agent || !task.trim() || budgetBad) return
    setBusy(true); setError(null)
    try {
      const run = await aiRunsApi(p.pid).start({ agent: agent.slug, task: task.trim(), dataset: ds, ...(dryRun ? { dryRun: true } : {}), ...(budgetNum !== null ? { budgetUsd: budgetNum } : {}), ...(documents?.length ? { documents: documents.map((d) => d.id) } : {}) })
      void qc.invalidateQueries({ queryKey: aiAgentKeys.runs(p.pid) })
      toast.success(`${agent.name} started`, { description: dryRun ? 'A dry run: nothing is written.' : 'It works in the background; this page follows it.' })
      onClose(); setTask(''); setBudget(''); setDryRun(false)
      navigate(p.to('settings', 'ai', 'calls', run.id))
    } catch (e) {
      if (e instanceof ApiError) setError(e); else toastError(e)
    } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!agent} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="sm:max-w-lg" data-testid="run-agent-dialog">
        <DialogHeader>
          <DialogTitle>{choices ? 'Delegate to an agent' : `Run ${agent?.name ?? ''}`}</DialogTitle>
          <DialogDescription>It works in the background with its own role, tools and limits. What needs a person waits in All tasks.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void start() }} id="run-agent-form">
          {choices && agent && (
            <div className="grid gap-1.5">
              <Label htmlFor="run-agent">Agent</Label>
              <Select value={agent.slug} onValueChange={(slug) => { const a = choices.find((x) => x.slug === slug); if (a) { onPick?.(a); setError(null) } }}>
                <SelectTrigger id="run-agent" className="w-full" data-testid="run-agent"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">{choices.map((a) => <SelectItem key={a.slug} value={a.slug}>{a.name} {a.role && <span className="text-muted-foreground">· {ROLE_LABEL[a.role] ?? a.role}</span>}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {!!documents?.length && (
            <div className="grid gap-1.5" data-testid="run-documents" data-count={documents.length}>
              <span className="text-sm font-medium">{documents.length === 1 ? 'The document it gets' : `The ${documents.length} documents it gets`}</span>
              <ul className="flex flex-wrap gap-1.5" aria-label="Documents handed to the run">
                {documents.slice(0, 8).map((d) => <li key={d.id}><Badge variant="secondary" className={cn('max-w-56 font-normal', !d.title && 'font-mono')}><span className="truncate">{d.title || d.id}</span></Badge></li>)}
                {documents.length > 8 && <li><Badge variant="outline" className="font-normal">and {documents.length - 8} more</Badge></li>}
              </ul>
              <p className="text-xs text-muted-foreground">It reads them with its own access; what it cannot read, it is told so.</p>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="run-task">Task</Label>
            <Textarea id="run-task" rows={5} maxLength={8000} value={task} onChange={(e) => setTask(e.target.value)} placeholder="What should it do? For example: review the SEO fields of the five newest posts and fix the missing descriptions." autoFocus data-testid="run-task" />
            <p className="text-right text-[11px] text-muted-foreground tabular-nums">{task.length.toLocaleString('en')} / 8,000</p>
          </div>
          <UnreadableTypes types={one.data?.abilities?.unreadable} text={`${task} ${agent?.instructions ?? ''}`} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="run-dataset">Dataset</Label>
              <Select value={ds} onValueChange={setDataset}>
                <SelectTrigger id="run-dataset" className="w-full" data-testid="run-dataset"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">{datasets.map((d) => <SelectItem key={d} value={d}><span className="font-mono">{d}</span></SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="run-budget">Budget for this run <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden>$</span>
                <Input id="run-budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder={max !== undefined ? String(max) : ''} className="pl-6 tabular-nums"
                  aria-invalid={budgetBad || undefined} aria-describedby="run-budget-help" data-testid="run-budget" />
              </div>
              <p id="run-budget-help" className={cn('text-xs', budgetBad ? 'text-destructive' : 'text-muted-foreground')}>{max !== undefined ? `At most ${fmtUsd(max)}, the agent's limit per run.` : 'At most the agent’s limit per run.'}</p>
            </div>
          </div>
          <label className="flex items-start gap-3 rounded-lg border px-3 py-2.5" htmlFor="run-dry">
            <Switch id="run-dry" checked={dryRun} onCheckedChange={setDryRun} className="mt-0.5" data-testid="run-dry" />
            <span className="space-y-0.5"><span className="block text-sm font-medium">Dry run</span><span className="block text-xs text-muted-foreground">The agent plans and reads, but writes nothing.</span></span>
          </label>
          {error && <ActionError error={error} data-testid="run-error" />}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
          <Button type="submit" form="run-agent-form" disabled={busy || !task.trim() || budgetBad} data-testid="run-start">{busy ? <Loader2 className="animate-spin" /> : <Play />}Start run</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** TES-772: the agents a person may delegate to here: custom agents that are on (the module on, read access). */
export function useDelegateAgents(enabled = true) {
  const p = useProject()
  const on = p.moduleOn('ai') && p.moduleOn('agents') && p.can('content:read')
  const list = useAgentList(p.pid, on && enabled)
  const agents = on && list.data?.module.agents ? list.data.agents.filter((g) => g.kind === 'custom' && g.enabled) : []
  return { on, agents, list }
}

/** TES-772: "Delegate…" on a task: shown only when an agent can take it; opens the Delegate dialog with the document. */
export function DelegateButton({ documents, initialTask }: { documents: HandedDocument[]; initialTask: string }) {
  const { agents } = useDelegateAgents()
  const [open, setOpen] = useState(false)
  if (!agents.length || !documents.length) return null
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="task-delegate"><Bot />Delegate…</Button>
      {open && <DelegateDialog documents={documents} initialTask={initialTask} onClose={() => setOpen(false)} />}
    </>
  )
}

/**
 * TES-772: "Delegate to an agent…" on a list selection and on a task: pick an agent, write the instruction, and the run
 * gets the documents. The same start as Run (its role, budget, limits and the fixed floor); open while `documents` is set.
 */
export function DelegateDialog({ documents, initialTask, onClose }: { documents: HandedDocument[] | null; initialTask?: string; onClose: () => void }) {
  const p = useProject()
  const { on, agents, list } = useDelegateAgents(!!documents)
  const [picked, setPicked] = useState<AgentView | null>(null)
  const agent = documents ? (agents.find((a) => a.slug === picked?.slug) ?? agents[0] ?? null) : null
  const close = () => { setPicked(null); onClose() }
  if (documents && (!on || list.isLoading || list.error || !agents.length)) {
    return (
      <Dialog open onOpenChange={(o) => { if (!o) close() }}>
        <DialogContent className="sm:max-w-md" data-testid="delegate-dialog">
          <DialogHeader>
            <DialogTitle>Delegate to an agent</DialogTitle>
            <DialogDescription>An agent works on {documents.length === 1 ? 'this document' : `these ${documents.length} documents`} in the background.</DialogDescription>
          </DialogHeader>
          {list.isLoading ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-9 w-full" /><Skeleton className="h-24 w-full" /></div>
            : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
            : <EmptyState icon={Bot} title="No agent to delegate to" size="compact" action={p.can('admin') ? <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'ai', 'agents')} onClick={close}>Set up an agent</Link></Button> : undefined}>
                {p.can('admin') ? 'Create a custom agent and turn it on in Settings › AI › Agents.' : 'Ask a project admin to set up an agent.'}
              </EmptyState>}
        </DialogContent>
      </Dialog>
    )
  }
  return <RunAgentDialog agent={agent} onClose={close} initialTask={initialTask} documents={documents ?? undefined} choices={agents} onPick={setPicked} />
}

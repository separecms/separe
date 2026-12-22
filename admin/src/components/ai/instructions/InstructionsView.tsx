// TES-551 (W-G2): the instructions of one level, with what it inherits. Server admin › AI › Instructions (the server),
// Organization settings › AI › Instructions, and Settings › AI › Instructions (the project, its datasets and its agents,
// seen from one dataset). Each row shows its state (active, locked by a higher level, replaced, switched off, off, over
// budget), its activation and surfaces; a row opens the editor sheet (InstructionSheet), an inherited one its read-only
// view with Replace here and Switch off here. `?open=<id>` opens one (the prompt preview links its sources here);
// TES-782: `?persona=<id>` starts a new one limited to that persona (a persona's detail links here).
// TES-551 (M4): instructions agents proposed (status pending) wait in their own group, Proposed, until a project admin
// accepts or rejects them in the sheet (`?status=pending` opens that filter); Unused lists the project's own
// instructions nobody used for 180 days (or never since 0.93); each row says when it was last used and when it expires.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { BookText, Database, Eye, Inbox, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { ago, fullDate, dateOnly } from '@/lib/time'
import { previewApi, instructionKeys, instructionsApi, useInstructionList, LEVEL_LABEL, SURFACE_LABEL, type BudgetHit, type Instruction, type InstructionDraft, type InstructionScope } from '@/lib/instructions'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ModuleOff } from '@/components/app/ModuleOff'
import { cn } from '@/lib/utils'
import { ACTIVATION_ICON, ActivationBadge, BudgetMeter, LEVEL_ICON, LevelBadge, StateBadge } from './parts'
import { InstructionSheet, type ProjectInfo, type SheetTarget } from './InstructionSheet'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SavedFromChat } from '@/components/ai/SavedFromChat'

type Filter = 'all' | 'inherited' | 'project' | 'dataset' | 'agent' | 'proposed' | 'unused' // the groups' keys; the filter shows all, proposed or unused
/** TES-551 (M4): an instruction nobody used for this many days counts as unused. */
const UNUSED_DAYS = 180
const isUnused = (i: Instruction) => i.status !== 'pending' && (!i.lastUsedAt || Date.now() - Date.parse(i.lastUsedAt) > UNUSED_DAYS * 86_400_000)

export function InstructionsView({ scope, canWrite, project, onDataset, previewTo, orgName, serverListed = false }: {
  scope: InstructionScope
  canWrite: boolean
  /** Project screens: the project's datasets, agents and schema, seen from `project.dataset`. */
  project?: ProjectInfo
  onDataset?: (ds: string) => void
  /** Project admins: the effective prompt page. */
  previewTo?: string
  orgName?: string
  /** An organization's part of Server admin › AI: the server's own instructions are listed above it, so not again here. */
  serverListed?: boolean
}) {
  const [params, setParams] = useSearchParams()
  const isProject = scope.kind === 'project'
  const ds = project?.dataset
  const list = useInstructionList(scope, isProject ? { dataset: ds } : {})
  const [filter, setFilter] = useState<Filter>(() => (params.get('status') === 'pending' ? 'proposed' : 'all'))
  const [target, setTarget] = useState<{ kind: 'new'; defaults?: Partial<InstructionDraft> } | { kind: 'edit' | 'view'; id: string } | null>(null)
  // The assistant's prompt in this dataset: the budget meter and the rows it leaves out (project admins only).
  const preview = useQuery({ queryKey: [...instructionKeys.preview(isProject ? scope.pid : ''), 'assistant', ds ?? ''], enabled: isProject && !!previewTo && !!ds,
    queryFn: () => previewApi((scope as { pid: string }).pid, { surface: 'assistant', dataset: ds }), retry: false, staleTime: 10_000 })
  const dropped = useMemo(() => new Set((preview.data?.dropped ?? []).map((s) => s.id)), [preview.data])

  const ownAll = list.data?.instructions ?? []
  // Proposals are listed in their own group, not with the instructions in use.
  const own = useMemo(() => ownAll.filter((i) => i.status !== 'pending'), [ownAll])
  const proposed = useMemo(() => ownAll.filter((i) => i.status === 'pending'), [ownAll])
  const inherited = list.data?.inherited ?? []
  const all = useMemo(() => [...inherited, ...ownAll], [inherited, ownAll])
  const byId = useMemo(() => new Map(all.map((i) => [i.id, i])), [all])

  // ?open=<id>: open that instruction (once it is loaded), then drop the parameter.
  // A row of another dataset switches the list to that dataset first; one that is not there says why (never silently).
  const openId = params.get('open')
  useEffect(() => {
    if (!openId || !list.data) return
    const done = () => setParams((cur) => { const x = new URLSearchParams(cur); x.delete('open'); return x }, { replace: true })
    const i = byId.get(openId)
    if (i) { setTarget({ kind: ownAll.some((x) => x.id === i.id) && canWrite ? 'edit' : 'view', id: i.id }); done(); return }
    if (scope.kind !== 'project') { toast.error('That instruction is not here', { description: 'It was deleted, or it belongs to another level.' }); done(); return }
    let gone = false
    instructionsApi(scope).get(openId).then((r) => {
      if (gone) return
      if (r.level === 'dataset' && r.dataset && r.dataset !== ds && onDataset) onDataset(r.dataset) // the effect runs again with that list
      else { toast.error('That instruction is not in this list', { description: r.level === 'dataset' ? `It belongs to the dataset ${r.dataset}.` : 'It does not apply here.' }); done() }
    }).catch(() => { if (!gone) { toast.error('That instruction no longer exists', { description: 'It was deleted, or you cannot read it.' }); done() } })
    return () => { gone = true }
  }, [openId, list.data]) // eslint-disable-line react-hooks/exhaustive-deps
  // TES-782: ?persona=<id>: a new instruction limited to that persona (a persona's detail links here), then drop it.
  const personaId = params.get('persona')
  useEffect(() => {
    if (!personaId || !list.data) return
    if (canWrite) setTarget({ kind: 'new', defaults: { personas: [personaId], ...(isProject ? { level: 'project' as const } : {}) } })
    setParams((cur) => { const x = new URLSearchParams(cur); x.delete('persona'); return x }, { replace: true })
  }, [personaId, list.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const sheetTarget: SheetTarget | null = !target ? null : target.kind === 'new' ? target
    : byId.get(target.id) ? { kind: target.kind, instruction: byId.get(target.id)! } : null
  const start = (t: SheetTarget) => setTarget(t.kind === 'new' ? t : { kind: t.kind, id: t.instruction.id })

  if (list.error instanceof ApiError && list.error.code === 'module_disabled') return <ModuleOff module="ai" />
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />

  const agentName = (i: Instruction) => project?.agents.find((a) => a.id === i.agentId)?.name ?? i.agent ?? 'Agent'
  const groups: { key: Filter; id: string; title: string; icon: ReactNode; hint: string; rows: Instruction[]; addDefaults?: Partial<InstructionDraft> }[] = isProject ? [
    { key: 'proposed' as Filter, id: 'proposed', title: 'Proposed', icon: Inbox, hint: 'Agents and the assistant proposed these. They are in no prompt until a project admin accepts one; open it to accept (with your changes) or reject it. A proposal expires after 30 days.', rows: proposed },
    { key: 'unused' as Filter, id: 'unused', title: `Not used for ${UNUSED_DAYS} days`, icon: BookText, hint: 'The project’s own instructions that were in no prompt for half a year (or never since this was recorded). Delete the ones nobody needs: every always-on instruction costs tokens.', rows: own.filter(isUnused) },
    { key: 'inherited' as Filter, id: 'instance', title: 'From the server', icon: LEVEL_ICON.instance, hint: "Instance admins set these for every project on this server.", rows: inherited.filter((i) => i.level === 'instance') },
    { key: 'inherited' as Filter, id: 'organization', title: orgName ? `From ${orgName}` : 'From the organization', icon: LEVEL_ICON.organization, hint: "The organization's administrators set these for all of its projects.", rows: inherited.filter((i) => i.level === 'organization') },
    { key: 'project' as Filter, id: 'project', title: 'This project', icon: LEVEL_ICON.project, hint: 'Every dataset and agent of the project gets these.', rows: own.filter((i) => i.level === 'project'), addDefaults: { level: 'project' as const } },
    { key: 'dataset' as Filter, id: 'dataset', title: `Dataset ${ds}`, icon: LEVEL_ICON.dataset, hint: `Only requests in ${ds} get these, after the project's.`, rows: own.filter((i) => i.level === 'dataset'), addDefaults: { level: 'dataset' as const, dataset: ds } },
    ...(project?.agents ?? []).map((a) => ({ key: 'agent' as Filter, id: `agent-${a.slug}`, title: `Agent: ${a.name}`, icon: LEVEL_ICON.agent, hint: a.kind === 'assistant' ? 'The assistant’s own instructions: its persona and its job.' : a.kind === 'custom' ? 'This custom agent’s own instructions, in every run of it.' : 'What every AI action follows, on top of the others.',
      rows: own.filter((i) => i.level === 'agent' && i.agentId === a.id), addDefaults: { level: 'agent' as const, agent: a.slug } })),
  ].map((g) => ({ ...g, icon: <g.icon className="size-4" aria-hidden /> })) : [
    // TES-551 (M2): an organization sees the server's instructions its projects get first (read-only here).
    ...(scope.kind === 'organization' && inherited.length && !serverListed ? [{ key: 'all' as Filter, id: 'instance', title: 'From the server', icon: <LevelIcon level="instance" />,
      hint: 'Instance admins set these for every project on this server; they come before the organization’s. Read-only here.', rows: inherited }] : []),
    { key: 'all' as Filter, id: scope.kind, title: scope.kind === 'instance' ? 'Server instructions' : 'Organization instructions', icon: <BookText className="size-4" aria-hidden />,
      hint: scope.kind === 'instance' ? 'Every project on this server gets these, before its organization’s and its own.' : 'Every project of the organization gets these, after the server’s and before its own.', rows: own,
      ...(scope.kind === 'organization' && inherited.length ? { addDefaults: {} } : {}) },
  ]
  const counts: Record<Filter, number> = { all: all.length, inherited: inherited.length, project: own.filter((i) => i.level === 'project').length, dataset: own.filter((i) => i.level === 'dataset').length, agent: own.filter((i) => i.level === 'agent').length,
    proposed: proposed.length, unused: own.filter(isUnused).length }
  // "All" shows the proposals first (when there are some) and not the Unused group (its rows are in their own groups).
  const shown = groups.filter((g) => (filter === 'all' ? g.key !== 'unused' : g.key === filter) && (g.rows.length > 0 || (canWrite && g.addDefaults && (g.key === 'project' || filter === g.key))))
  const nothing = !!list.data && (serverListed ? ownAll : all).length === 0
  const levelOfScope = scope.kind === 'instance' ? 'instance' : scope.kind === 'organization' ? 'organization' : 'project'

  return (
    <div className="space-y-5" data-testid="instructions-view" data-scope={scope.kind}>
      {/* TES-730: outside a project there is one group to add to, so New instruction is in that group's title row. */}
      {(isProject || previewTo) && <div className="flex flex-wrap items-center gap-2">
        {isProject && (proposed.length > 0 || counts.unused > 0 || filter !== 'all') && (
          <ToggleGroup type="single" spacing={2} variant="outline" size="sm" value={filter} onValueChange={(v) => v && setFilter(v as Filter)} aria-label="Show" className="flex-wrap" data-testid="instructions-filter">
            {/* TES-825: the levels are the groups' headings, so the filters are only what cuts across them: proposals and unused. */}
            {(['all', ...(proposed.length || filter === 'proposed' ? ['proposed' as const] : []), ...(counts.unused || filter === 'unused' ? ['unused' as const] : [])] as const).map((f) => (
              <ToggleGroupItem key={f} value={f} className="gap-1.5 px-2.5" data-testid={`instructions-filter-${f}`}>
                {f === 'all' ? 'All' : f === 'proposed' ? 'Proposed' : 'Unused'}
                <span className="text-muted-foreground tabular-nums">{list.data ? counts[f] : ''}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {previewTo && <Button variant="outline" size="sm" asChild><Link to={previewTo} data-testid="instructions-preview"><Eye />Preview effective prompt</Link></Button>}
          {canWrite && isProject && <Button size="sm" onClick={() => setTarget({ kind: 'new' })} data-testid="instructions-new"><Plus />New instruction</Button>}
        </div>
      </div>}

      {isProject && project && (previewTo || project.datasets.length > 1 || (list.data?.budget?.over.length ?? 0) > 0) && (
        <div className="flex flex-col gap-3 rounded-xl border bg-card px-4 py-3 sm:flex-row sm:items-center sm:gap-5" data-testid="instructions-budget-card">
          {project.datasets.length > 1 && (
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-muted-foreground" id="ins-seen-from">Seen from</span>
              <Select value={ds} onValueChange={(v) => onDataset?.(v)}>
                <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Seen from dataset" data-testid="instructions-dataset"><Database className="text-muted-foreground" /><SelectValue /></SelectTrigger>
                <SelectContent>{project.datasets.map((x) => <SelectItem key={x} value={x}><span className="font-mono">{x}</span></SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {/* TES-551 (M2): the largest prompt of the project (every dataset, agent and surface) when one is over the budget,
              with the list of those prompts; otherwise the assistant's prompt in this dataset, which is within it. */}
          {list.data?.budget?.worst ? (
            <div className="min-w-0 flex-1 space-y-2" data-testid="instructions-budget-over">
              <BudgetMeter chars={list.data.budget.worst.chars} limit={list.data.budget.limit} label={<>Largest always-on prompt: {budgetPlace(list.data.budget.worst, project.agents)}</>} />
              <details className="group text-xs">
                <summary className="cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
                  {list.data.budget.over.length === 1 ? '1 prompt is' : `${list.data.budget.over.length}${list.data.budget.over.length >= 20 ? '+' : ''} prompts are`} over the budget: their always-on instructions that do not fit are left out
                </summary>
                <ul className="mt-1.5 space-y-0.5" data-testid="instructions-budget-list">
                  {list.data.budget.over.map((h, n) => (
                    <li key={n} className="flex min-w-0 items-baseline justify-between gap-3"><span className="min-w-0 truncate">{budgetPlace(h, project.agents)}</span><span className="shrink-0 font-medium text-destructive tabular-nums">{h.chars.toLocaleString('en')}</span></li>
                  ))}
                </ul>
              </details>
            </div>
          ) : list.data?.budget?.largest ? (
            <div className="min-w-0 flex-1" data-testid="instructions-budget-largest">
              <BudgetMeter chars={list.data.budget.largest.chars} limit={list.data.budget.limit} label={<>Largest always-on prompt: {budgetPlace(list.data.budget.largest, project.agents)}. Every prompt is within the budget.</>} />
            </div>
          ) : previewTo ? (
            <div className="min-w-0 flex-1">
              {preview.data ? <BudgetMeter chars={preview.data.totals.alwaysChars} before={preview.data.totals.alwaysCharsBefore} limit={preview.data.totals.limit}
                  label={list.data?.budget ? 'Always-on instructions in the assistant’s prompt. Every prompt of the project is within the budget.' : 'Always-on instructions in the assistant’s prompt'} />
                : preview.error ? <p className="text-xs text-muted-foreground">The budget could not be read.</p> : <Skeleton className="h-7 w-full" />}
            </div>
          ) : null}
        </div>
      )}

      {list.isLoading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading instructions">{[0, 1].map((n) => <Skeleton key={n} className="h-36 rounded-xl" />)}</div>
      ) : nothing ? (
        <EmptyState variant="card" icon={BookText} title="No instructions yet" data-testid="instructions-empty"
          action={canWrite ? <Button onClick={() => setTarget({ kind: 'new' })} data-testid={isProject ? undefined : 'instructions-new'}><Plus />New instruction</Button> : undefined}>
          {scope.kind === 'instance' ? 'Rules every project on this server follows: legal lines, plain language, what never to write.'
            : scope.kind === 'organization' ? 'Rules every project of the organization follows: an agency’s or a brand’s voice and policies.'
            : 'Tell every AI here how to write and work: your tone, house rules, what to do for blog posts. Start with your brand voice.'}
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState variant="card" size="compact" title="Nothing here" data-testid="instructions-filter-empty">{filter === 'proposed' ? 'No proposals wait for a decision.' : filter === 'unused' ? `Every instruction of the project was used in the last ${UNUSED_DAYS} days.` : `No instructions of this kind${isProject ? ` in ${ds}` : ''}.`}</EmptyState>
      ) : (
        <div className="space-y-4">
          {shown.map((g) => (
            <section key={g.id} className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs dark:border-input dark:bg-secondary/40" aria-labelledby={`ins-g-${g.id}`} data-testid="instructions-group" data-group={g.id}>
              <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">{g.icon}</span>
                <div className="min-w-0 flex-1">
                  <h3 id={`ins-g-${g.id}`} className="text-sm font-semibold [overflow-wrap:anywhere]">{g.title} <span className="font-normal text-muted-foreground tabular-nums">{g.rows.length}</span></h3>
                  <p className="text-xs text-muted-foreground">{g.hint}</p>
                </div>
                {canWrite && !isProject && g.id === scope.kind
                  ? <Button size="sm" onClick={() => setTarget({ kind: 'new' })} data-testid="instructions-new"><Plus />New instruction</Button>
                  : canWrite && g.addDefaults && g.rows.length > 0 && <Button variant="ghost" size="sm" onClick={() => setTarget({ kind: 'new', defaults: g.addDefaults })} aria-label={`Add to ${g.title}`}><Plus />Add</Button>}
              </header>
              {g.rows.length === 0
                ? <EmptyState size="compact" title="None yet" action={canWrite && g.addDefaults && isProject ? <Button variant="outline" size="sm" onClick={() => setTarget({ kind: 'new', defaults: g.addDefaults })} data-testid="instructions-group-add"><Plus />Add an instruction</Button> : undefined} />
                : (
                  <ul className="divide-y">
                    {g.rows.map((i) => (
                      <Row key={i.id} i={i} inherited={!ownAll.some((x) => x.id === i.id)} by={i.hiddenBy ? byId.get(i.hiddenBy) : undefined} dropped={dropped.has(i.id)} dataset={ds}
                        agentName={i.level === 'agent' ? agentName(i) : undefined} onOpen={() => setTarget({ kind: ownAll.some((x) => x.id === i.id) && canWrite ? 'edit' : 'view', id: i.id })} />
                    ))}
                  </ul>
                )}
            </section>
          ))}
        </div>
      )}

      <InstructionSheet scope={scope} target={sheetTarget} onClose={() => setTarget(null)} onStart={start} canWrite={canWrite} project={project} related={all} levelOfScope={levelOfScope} />
    </div>
  )
}

function Row({ i, inherited, by, dropped, dataset, agentName, onOpen }: { i: Instruction; inherited: boolean; by?: Instruction; dropped: boolean; dataset?: string; agentName?: string; onOpen: () => void }) {
  const Icon = ACTIVATION_ICON[i.activation]
  const override = !!i.replaces && !i.enabled
  const state = i.status === 'pending' ? 'pending' : i.expired ? 'expired' : dropped ? 'dropped' : i.locked && (i.state ?? 'active') === 'active' ? 'locked' : i.state ?? (i.enabled ? 'active' : 'disabled')
  const why = state === 'replaced' ? <>Replaced here by <span className="font-medium">{by?.title ?? 'a more specific instruction'}</span>.</>
    : state === 'switched_off' ? <>Switched off here{by ? <> by <span className="font-medium">{by.title}</span></> : null}.</>
    : state === 'disabled' ? (override ? 'An override: it switches the instruction it replaces off.' : 'Off: kept, but in no prompt.')
    : state === 'dropped' ? <>Left out of the assistant’s prompt{dataset ? ` in ${dataset}` : ''}: the always-on instructions are over the 24,000-character budget.</>
    : state === 'locked' ? `Locked by the ${LEVEL_LABEL[i.level].toLowerCase()}: nothing below can replace it or switch it off.`
    : state === 'pending' ? <>Proposed by <span className="font-medium">{i.proposal?.byLabel ?? 'an agent'}</span>{i.proposal?.reason ? <>: “{i.proposal.reason}”</> : null}{/[.!?]$/.test(i.proposal?.reason?.trim() ?? '') ? '' : '.'} In no prompt until a project admin accepts it.</>
    : state === 'expired' ? 'Expired: in no prompt. Change or remove the expiry date to use it again.' : undefined
  const summary = override ? `Switches “${i.replaces}” off here.` : i.description || i.body.split('\n').find((l) => l.trim())?.replace(/^[#>*\-\s]+/, '') || ''
  return (
    <li>
      <button type="button" onClick={onOpen} data-testid="instruction-row" data-slug={i.slug} data-level={i.level} data-state={state}
        className="group flex w-full min-w-0 items-start gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
        <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground transition-colors group-hover:border-brand/30 group-hover:text-brand',
          (state === 'replaced' || state === 'switched_off' || state === 'disabled') && 'opacity-60')} aria-hidden><Icon className="size-4" /></span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className={cn('text-sm font-medium [overflow-wrap:anywhere]', (state === 'replaced' || state === 'switched_off') && 'text-muted-foreground line-through decoration-muted-foreground/40')}>{i.title}</span>
            <span className="font-mono text-[11px] text-muted-foreground">{i.slug}</span>
          </span>
          {summary && <span className="line-clamp-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{summary}</span>}
          {/* TES-770: saved from an assistant chat (the sheet links to it). */}
          <SavedFromChat i={i} plain className="flex" />
          {why && <span className="block text-xs text-foreground/80 [overflow-wrap:anywhere]" data-testid="instruction-why">{why}</span>}
          <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <ActivationBadge i={i} />
            {i.appliesTo.surfaces?.length ? <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground" data-testid="instruction-surfaces">{i.appliesTo.surfaces.map((s) => SURFACE_LABEL[s] ?? s).join(', ')}</Badge> : null}
            {i.replaces && !override && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">Replaces <span className="font-mono">{i.replaces}</span></Badge>}
            {agentName && <LevelBadge level="agent" detail={agentName} />}
            {inherited && <LevelBadge level={i.level} />}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1.5">
          <StateBadge state={state} />
          <span className="text-[11px] text-muted-foreground tabular-nums" title={fullDate(i.updatedAt)}>v{i.version} · {ago(i.updatedAt)}</span>
          {/* TES-551 (M4): when it was last in a prompt, and when a proposal or an instruction expires. */}
          {i.status === 'pending'
            ? i.expiresAt && <TimeAgo date={i.expiresAt} prefix="Expires " className="text-[11px] text-muted-foreground tabular-nums" data-testid="instruction-expires" />
            : <>
              {'lastUsedAt' in i && <span className="text-[11px] text-muted-foreground tabular-nums" title={i.lastUsedAt ? fullDate(i.lastUsedAt) : undefined} data-testid="instruction-last-used">{i.lastUsedAt ? `Used ${ago(i.lastUsedAt)}` : 'Not used yet'}</span>}
              {i.expiresAt && !i.expired && <span className="text-[11px] text-muted-foreground tabular-nums" title={fullDate(i.expiresAt)} data-testid="instruction-expires">Until {dateOnly(i.expiresAt)}</span>}
            </>}
        </span>
      </button>
    </li>
  )
}

function LevelIcon({ level }: { level: string }) {
  const I = LEVEL_ICON[level] ?? BookText
  return <I className="size-4" aria-hidden />
}

/** "Ada in production": where an over-budget prompt is (TES-551 M2). */
function budgetPlace(h: BudgetHit, agents: { slug: string; name: string }[]): string {
  const agent = h.agent ? agents.find((a) => a.slug === h.agent)?.name ?? h.agent : null
  return `${agent ?? SURFACE_LABEL[h.surface] ?? h.surface}${h.dataset ? ` in ${h.dataset}` : ', any dataset'}`
}

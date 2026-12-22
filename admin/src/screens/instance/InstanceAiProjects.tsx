// 0.37 (TES-374) / 0.38 (TES-383): Server admin › AI › Projects. Every project on the server with its AI state: on/off (a quick
// switch that saves at once), the models it uses (the instance default or its own set), its budget with the current
// period's spend, and how long its AI log is kept. Each row opens the project's AI page (/instance/ai/projects/<id>),
// where everything about the project's AI is configured. Search and a state filter; rows stack into cards on narrow
// screens.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, FolderOpen, Loader2, SearchX, ServerCog } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { aiKeys, projectAiApi, useInstanceAiProjects, type InstanceAiProject } from '@/lib/ai-governance'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState, ErrorState } from '@/components/app/common'
import { BudgetBar } from '@/components/ai/parts'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/app/SearchField'

type StateFilter = 'all' | 'on' | 'off' | 'over'
// TES-823: the switch is whether a project may use the server's models (the AI module is the on/off of AI itself).
const FILTERS: { id: StateFilter; label: string }[] = [{ id: 'all', label: 'All projects' }, { id: 'on', label: 'Allowed' }, { id: 'off', label: 'Not allowed' }, { id: 'over', label: 'Over budget' }]
const GRID = '@4xl:grid-cols-[minmax(0,1.3fr)_4.5rem_minmax(0,1.4fr)_minmax(0,1.4fr)_5.5rem_2.5rem]'
export const projectAiHref = (pid: string) => `/instance/ai/projects/${encodeURIComponent(pid)}`

export function InstanceAiProjects() {
  const q = useInstanceAiProjects()
  const [search, setSearch] = useState('')
  const [state, setState] = useState<StateFilter>('all')
  const [archived, setArchived] = useState(false)
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (q.data?.projects ?? []).filter((p) => (archived || !p.archived)
      && (!s || p.name.toLowerCase().includes(s) || p.id.toLowerCase().includes(s))
      && (state === 'all' || (state === 'on' ? p.enabled : state === 'off' ? !p.enabled : p.spend.over)))
  }, [q.data, search, state, archived])
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-9 w-full max-w-md" /><Skeleton className="h-64 rounded-xl" /></div>
  const d = q.data
  const archivedCount = d.projects.filter((p) => p.archived).length
  const on = d.projects.filter((p) => p.enabled && !p.archived).length
  return (
    <div className="space-y-4" data-testid="ai-projects">
      {d.connections.length === 0 && (
        <Alert data-testid="ai-projects-no-models"><ServerCog /><AlertTitle>No model is set up on this server</AlertTitle><AlertDescription><p>Projects can be allowed to use the server's models, but nothing answers until you add a provider and a model.</p><Button asChild size="sm" variant="outline" className="mt-2"><Link to="/instance/ai">Set up providers</Link></Button></AlertDescription></Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <SearchField className="min-w-0 flex-1 sm:max-w-xs" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search projects" aria-label="Search projects" inputClassName="h-8" data-testid="ai-projects-search" />
        <Select value={state} onValueChange={(v) => setState(v as StateFilter)}>
          <SelectTrigger size="sm" aria-label="Show" data-testid="ai-projects-filter"><SelectValue /></SelectTrigger>
          <SelectContent position="popper">{FILTERS.map((f) => <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>)}</SelectContent>
        </Select>
        {archivedCount > 0 && <label className="flex items-center gap-2 text-sm text-muted-foreground"><Switch checked={archived} onCheckedChange={setArchived} aria-label="Show archived projects" />Archived ({archivedCount})</label>}
        <span className="ml-auto text-xs text-muted-foreground">{on} of {d.projects.length - archivedCount} allowed</span>
      </div>
      {d.projects.length === 0 ? (
        <EmptyState icon={FolderOpen} title="No projects yet" variant="card">Projects appear here as soon as someone creates one.</EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState icon={SearchX} title="No project matches" variant="card" action={<Button size="sm" variant="outline" onClick={() => { setSearch(''); setState('all') }}>Show all projects</Button>}>Try another name or filter.</EmptyState>
      ) : (
        <div className="@container rounded-xl border bg-card">
          <div className={cn('hidden gap-3 border-b px-4 py-2 text-xs font-medium text-muted-foreground @4xl:grid', GRID)} aria-hidden>
            <span>Project</span><span>Allowed</span><span>Models</span><span>Budget</span><span>Log kept</span><span />
          </div>
          <ul className="divide-y" aria-label="Projects and their AI settings">
            {rows.map((p) => <ProjectRow key={p.id} p={p} />)}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Allowed: the project may use the server's models. Instance admins always may, also in projects that are not allowed. Open a project for its models, budget, roles, assistant and log.</p>
    </div>
  )
}

const modelsText = (p: InstanceAiProject) => {
  if (p.source === 'organization') return 'Organization’s connection' // TES-864
  if (!p.models) return 'The server’s models'
  const names = p.models.map((m) => m.model)
  return names.length > 2 ? `${names[0]} + ${names.length - 1} fallbacks` : names.join(' → ')
}

function ProjectRow({ p }: { p: InstanceAiProject }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const toggle = async (enabled: boolean) => {
    setBusy(true)
    try {
      await projectAiApi.put(p.id, { enabled })
      toast.success(enabled ? `${p.name} may use the server's models` : `${p.name} may not use the server's models`)
      await qc.invalidateQueries({ queryKey: aiKeys.projects })
      void qc.invalidateQueries({ queryKey: aiKeys.project(p.id) })
    } catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }) } finally { setBusy(false) }
  }
  const id = `aip-${p.id}`
  const href = projectAiHref(p.id)
  return (
    <li className={cn('relative grid gap-3 px-4 py-3 @4xl:items-center', GRID)} data-testid="ai-project-row" data-id={p.id} data-enabled={p.enabled || undefined}>
      <div className="min-w-0">
        <Link to={href} className="block truncate font-medium hover:underline" data-testid="ai-project-open">{p.name}</Link>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate font-mono">{p.id}</span>
          {p.archived && <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">archived</Badge>}
          {p.assistant.enabled && <Badge variant="secondary" className="h-4 px-1 text-[10px] font-normal">{p.assistant.name}</Badge>}
        </div>
      </div>
      <Cell label="Allowed to use the server's models" htmlFor={`${id}-on`}>
        <span className="flex items-center gap-1.5">
          <Switch id={`${id}-on`} checked={p.enabled} onCheckedChange={toggle} disabled={busy} aria-label={`${p.name} is allowed to use the server's models`} data-testid="ai-project-enabled" />
          {busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
        </span>
      </Cell>
      <Cell label="Models"><span className={cn('block truncate text-sm', !p.models || p.source === 'organization' ? 'text-muted-foreground' : 'font-mono text-xs')} title={p.models?.map((m) => `${m.provider}/${m.model}`).join(', ')} data-testid="ai-project-models">{modelsText(p)}</span></Cell>
      <Cell label="Budget"><BudgetBar spent={p.spend.spentUsd} limit={p.spend.limitUsd} period={p.spend.period} compact /></Cell>
      <Cell label="Log kept"><span className="text-sm tabular-nums">{p.logRetentionDays} days</span></Cell>
      <div className="hidden justify-end @4xl:flex">
        <Button size="icon-sm" variant="ghost" asChild><Link to={href} aria-label={`AI settings of ${p.name}`} title="All AI settings of the project"><ChevronRight /></Link></Button>
      </div>
      <Button size="sm" variant="outline" asChild className="justify-self-start @4xl:hidden"><Link to={href}>Open<ChevronRight /></Link></Button>
    </li>
  )
}

/** A cell with its own label on narrow screens (the header row shows from the 4xl container width). */
function Cell({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2 @4xl:block">
      {htmlFor ? <label htmlFor={htmlFor} className="text-xs text-muted-foreground @4xl:sr-only">{label}</label> : <span className="text-xs text-muted-foreground @4xl:sr-only">{label}</span>}
      <div className="min-w-0 space-y-0.5">{children}</div>
    </div>
  )
}

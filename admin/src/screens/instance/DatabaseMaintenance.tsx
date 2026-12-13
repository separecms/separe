// TES-460 (0.79): Server admin › Database & storage › Maintenance (/instance/database/maintenance). The actions of each database (the
// main one and analytics.db) with what they do, what they lock, an estimate and the last run; a light action asks in an
// AlertDialog, a heavy one (full vacuum, rebuild indexes, Postgres VACUUM FULL) in the shared step-up dialog ("Confirm
// it's you"). One action runs at a time per server: while one runs, the page polls its progress every second.
// Server: src/store/maintenance/ (GET/POST /v1/instance/database/maintenance). Agents: MCP call_api on the same routes.
import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CircleAlert, CircleCheck, CircleMinus, CircleX, Database, History, Loader2, Play, ShieldAlert, Terminal, Wrench, type LucideIcon } from 'lucide-react'
import { maintenanceApi, maintenanceKey, seconds, useMaintenance, type MaintenanceActionView, type MaintenanceLastRun, type MaintenanceRun, type MaintenanceTargetView, type RunStatus } from '@/lib/database'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CodeBlock, EmptyState, ErrorState, PageHeader, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { useStepUp } from '@/components/identity/StepUp'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { formatBytes } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

const STATUS: Record<RunStatus, { icon: LucideIcon; cls: string; label: string }> = {
  running: { icon: Loader2, cls: 'text-muted-foreground animate-spin', label: 'Running' },
  ok: { icon: CircleCheck, cls: 'text-emerald-600 dark:text-emerald-400', label: 'Done' },
  problems: { icon: CircleAlert, cls: 'text-amber-600 dark:text-amber-400', label: 'Found problems' },
  failed: { icon: CircleX, cls: 'text-destructive', label: 'Failed' },
  interrupted: { icon: CircleMinus, cls: 'text-muted-foreground', label: 'Interrupted' },
}

export function DatabaseMaintenance() {
  const q = useMaintenance()
  const v = q.data
  const qc = useQueryClient()
  const stepUp = useStepUp()
  // The run this page started: a toast when it has finished.
  const [watch, setWatch] = useState<string | null>(null)
  useEffect(() => {
    if (!watch || !v) return
    const r = v.recent.find((x) => x.id === watch)
    if (!r || r.status === 'running') return
    setWatch(null)
    const text = r.error?.message ?? r.result?.summary ?? STATUS[r.status].label
    if (r.status === 'ok') toast.success(`${r.title}: done`, { description: text })
    else if (r.status === 'problems') toast.warning(`${r.title}: found problems`, { description: text })
    else toast.error(`${r.title}: ${STATUS[r.status].label.toLowerCase()}`, { description: text })
  }, [v, watch])
  const started = (r: MaintenanceRun) => { setWatch(r.id); void qc.invalidateQueries({ queryKey: maintenanceKey }) }
  const light = useMutation({
    mutationFn: (a: MaintenanceActionView) => maintenanceApi.run(a.id, a.database),
    onSuccess: ({ run }) => started(run),
    onError: (e) => { toastError(e); void qc.invalidateQueries({ queryKey: maintenanceKey }) },
  })

  const ask = async (t: MaintenanceTargetView, a: MaintenanceActionView) => {
    const body = <ActionFacts t={t} a={a} />
    if (a.heavy) {
      stepUp.ask({
        title: `${a.title}: ${t.label.toLowerCase()}`, description: body, confirmLabel: `Run ${a.title.toLowerCase()}`, destructive: a.id === 'vacuum-full', action: 'database',
        run: async (proof) => { const { run } = await maintenanceApi.run(a.id, a.database, { ...proof }); started(run) },
      })
      return
    }
    if (await confirmDialog({ title: `${a.title}: ${t.label.toLowerCase()}`, description: body, confirmLabel: a.readOnly ? 'Run the check' : `Run ${a.title.toLowerCase()}` })) light.mutate(a)
  }

  return (
    <>
      <PageHeader title="Maintenance" description="Optimize, check, vacuum and rebuild the indexes of this server's databases. One action runs at a time; every run is in the activity log." />
      {!v && q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !v ? <MaintenanceSkeleton /> : (
        <div className="space-y-6" data-testid="db-maintenance-page" data-engine={v.engine}>
          {/* A failed poll keeps the last answer on screen (a heavy action can make one request slow or refused). */}
          {q.error && <p role="status" className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm text-amber-900 dark:text-amber-200" data-testid="db-maintenance-stale">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />The page could not refresh just now; it shows the last answer and tries again.</p>}
          {v.running && <RunningCard r={v.running} />}
          {v.targets.map((t) => <TargetCard key={t.id} t={t} busy={!!v.running || light.isPending} onRun={(a) => void ask(t, a)} />)}
          <RecentCard runs={v.recent} />
          <CliCard v={v.targets} />
          <ul className="space-y-1 text-xs text-muted-foreground" data-testid="db-maintenance-notes">{v.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      {stepUp.dialog}
    </>
  )
}

function MaintenanceSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading the maintenance actions" data-testid="db-maintenance-loading">
      {[0, 1].map((i) => <Skeleton key={i} className="h-80 rounded-xl" />)}
      <Skeleton className="h-32 rounded-xl" />
    </div>
  )
}

/** What the confirmation says: what it does, what it locks, how long, the warning and what it needs. */
function ActionFacts({ t, a }: { t: MaintenanceTargetView; a: MaintenanceActionView }) {
  return (
    <div className="space-y-2 text-sm" data-testid="db-maintenance-facts">
      <p>{a.description}</p>
      {a.pauses && <p className="font-medium text-foreground" data-testid="db-maintenance-pauses">{a.pauses}</p>}
      <dl className="space-y-1">
        <div><dt className="inline font-medium text-foreground">Locks: </dt><dd className="inline">{a.locks}</dd></div>
        <div><dt className="inline font-medium text-foreground">Takes: </dt><dd className="inline">{seconds(a.estimateSeconds)} for {formatBytes(t.engine === 'postgres' ? t.bytes : t.usedBytes ?? t.bytes)} ({a.estimateBasis === 'last run' ? 'from the last run' : 'from the size'})</dd></div>
        {a.needs.freeBytes !== null && <div><dt className="inline font-medium text-foreground">Needs free: </dt><dd className="inline">{formatBytes(a.needs.freeBytes)}{t.disk ? `; ${formatBytes(t.disk.freeBytes)} is free` : ''}</dd></div>}
      </dl>
      {a.warning && <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-amber-900 dark:text-amber-200" data-testid="db-maintenance-warning"><ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{a.warning}</p>}
    </div>
  )
}

function RunningCard({ r }: { r: MaintenanceRun }) {
  const elapsed = Math.max(0, (Date.now() - Date.parse(r.startedAt)) / 1000)
  const p = r.progress
  const value = p && p.total ? Math.round((p.done / p.total) * 100) : r.estimateSeconds ? Math.min(95, Math.round((elapsed / r.estimateSeconds) * 100)) : undefined
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />{r.title} of the {r.database} database</span>}
      description={r.elsewhere ? 'Running in another process of this server (or the CLI).' : <>Started <TimeAgo date={r.startedAt} />{r.by.label ? ` by ${r.by.label}` : ''}. Other actions wait until it has finished.</>}>
      <div className="space-y-2" data-testid="db-maintenance-running" data-action={r.action} aria-live="polite">
        {!r.elsewhere && <Progress value={value} aria-label={`${r.title} progress`} />}
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {p && p.total ? <>{p.done} of {p.total} tables{p.step ? <>: <code className="font-mono text-xs">{p.step}</code></> : ''}</> : r.elsewhere ? 'Its progress shows where it runs.' : <>{Math.round(elapsed)} s so far; {seconds(r.estimateSeconds)} expected.</>}
        </p>
      </div>
    </SectionCard>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm [overflow-wrap:anywhere]">{children}</dd></div>
}

function TargetCard({ t, busy, onRun }: { t: MaintenanceTargetView; busy: boolean; onRun: (a: MaintenanceActionView) => void }) {
  const pg = t.postgres
  return (
    <SectionCard title={<span className="flex flex-wrap items-center gap-2"><Database className="size-4 text-muted-foreground" aria-hidden />{t.label}<Badge variant="outline" className="font-normal">{t.engine === 'postgres' ? 'Postgres' : 'SQLite'}</Badge></span>}
      description={t.engine === 'postgres' ? <>The tables of the schema <code className="font-mono text-xs">{pg?.schema}</code></> : t.path ? <span className="font-mono text-xs [overflow-wrap:anywhere]">{t.path}</span> : undefined}>
      <div className="space-y-4" data-testid={`db-maintenance-target-${t.id}`} data-exists={t.exists}>
        {!t.exists ? (
          <EmptyState size="compact" variant="card" icon={Database} title="Not created yet">The server creates this database when it first needs it; there is nothing to maintain.</EmptyState>
        ) : <>
          {t.error && <p role="alert" className="text-sm text-destructive">Cannot read it: {t.error}</p>}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact label={t.engine === 'postgres' ? 'Tables and indexes' : 'Size'}>{formatBytes(t.bytes)}</Fact>
            {t.engine === 'sqlite' ? <>
              <Fact label="Free pages inside">{formatBytes(t.freeBytes)}</Fact>
              <Fact label="Auto-vacuum">{t.autoVacuum ?? '—'}</Fact>
              <Fact label="Disk free">{t.disk ? formatBytes(t.disk.freeBytes) : '—'}</Fact>
            </> : <>
              <Fact label="Dead rows">{pg?.deadRows.toLocaleString('en') ?? '—'}</Fact>
              <Fact label="Last vacuum">{pg?.lastVacuum ? <TimeAgo date={pg.lastVacuum} /> : 'never'}</Fact>
              <Fact label="amcheck">{pg?.amcheck ? `installed (${pg.amcheck})` : 'not installed'}</Fact>
            </>}
          </dl>
          <ul className="@container -mb-1 divide-y border-t" aria-label={`Actions for the ${t.label.toLowerCase()}`}>
            {t.actions.map((a) => <ActionRow key={a.id} a={a} busy={busy} onRun={() => onRun(a)} />)}
          </ul>
        </>}
      </div>
    </SectionCard>
  )
}

function LastRun({ r }: { r: MaintenanceLastRun }) {
  const s = STATUS[r.status]
  const at = r.finishedAt ?? r.startedAt
  return (
    <span className="inline-flex min-w-0 items-start gap-1.5" data-testid="db-maintenance-last" data-status={r.status}>
      <s.icon className={cn('mt-0.5 size-3.5 shrink-0', s.cls)} aria-label={s.label} />
      <span className="min-w-0">Last run <TimeAgo date={at} />: {r.summary}</span>
    </span>
  )
}

/** The effect of an action in a few words, for its row. */
const impactOf = (a: MaintenanceActionView) => (a.pauses ? 'Pauses saving' : a.readOnly ? 'Locks nothing' : a.heavy ? 'Locks while it runs' : 'Light locks only')

function ActionRow({ a, busy, onRun }: { a: MaintenanceActionView; busy: boolean; onRun: () => void }) {
  return (
    <li className="flex flex-col gap-3 py-3 @xl:flex-row @xl:items-start @xl:justify-between" data-action={a.id} data-heavy={a.heavy} data-available={a.available}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{a.title}</span>
          {a.heavy && <Badge variant="secondary" className="font-normal" title="People only, after Confirm it's you">Heavy</Badge>}
          {a.readOnly && <Badge variant="outline" className="font-normal">Read-only</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">{a.description}</p>
        {/* TES-825: the row says the effect in a few words; the full lock text and what waits are in the confirmation. */}
        <p className="text-xs text-muted-foreground" title={a.locks} data-testid="db-maintenance-impact">
          <span className={cn('font-medium', a.pauses ? 'text-amber-700 dark:text-amber-300' : 'text-foreground/80')}>{impactOf(a)}</span> · takes {seconds(a.estimateSeconds)}
        </p>
        {a.lastRun && <p className="text-xs text-muted-foreground"><LastRun r={a.lastRun} /></p>}
        {a.unavailable && <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300" data-testid="db-maintenance-unavailable" data-code={a.unavailable.code}><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>{a.unavailable.message}. {a.unavailable.hint}</span></p>}
      </div>
      <Button size="sm" variant={a.heavy ? 'outline' : 'secondary'} className="shrink-0 self-start" onClick={onRun} disabled={busy || !a.available} data-testid={`db-maintenance-run-${a.id}`}>
        {a.readOnly ? <Wrench /> : <Play />}{a.readOnly ? 'Check…' : 'Run…'}
      </Button>
    </li>
  )
}

function RecentCard({ runs }: { runs: MaintenanceRun[] }) {
  return (
    <SectionCard title={<span className="flex items-center gap-2"><History className="size-4 text-muted-foreground" aria-hidden />Recent runs</span>} description="The last ten runs of this server, from the Studio, agents and the CLI.">
      {!runs.length ? <EmptyState size="compact" icon={History} title="No maintenance has run yet" /> : (
        <ul className="-my-2 divide-y" data-testid="db-maintenance-recent">
          {runs.map((r) => {
            const s = STATUS[r.status]
            const problems = r.result?.problems ?? []
            const warnings = r.result?.warnings ?? []
            const more = Math.max(0, (r.result?.problemsTotal ?? problems.length) - problems.length) + Math.max(0, (r.result?.warningsTotal ?? warnings.length) - warnings.length)
            return (
              <li key={r.id} className="space-y-1 py-2.5" data-run={r.id} data-status={r.status}>
                <div className="flex min-w-0 items-start gap-2">
                  <s.icon className={cn('mt-0.5 size-4 shrink-0', s.cls)} aria-label={s.label} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm"><span className="font-medium">{r.title}</span> <span className="text-muted-foreground">· {r.database} database</span></div>
                    <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{r.error?.message ?? r.result?.summary ?? s.label}</div>
                    <div className="text-xs text-muted-foreground"><TimeAgo date={r.startedAt} />{r.ms !== null ? ` · ${(r.ms / 1000).toFixed(1)} s` : ''}{r.by.label ? ` · ${r.by.label}` : ''} · {r.via}</div>
                  </div>
                </div>
                {(problems.length > 0 || warnings.length > 0) && (
                  <Collapsible className="pl-6">
                    <CollapsibleTrigger asChild><Button variant="link" size="sm" className="h-auto p-0 text-xs">{problems.length ? `${problems.length} problem${problems.length === 1 ? '' : 's'}` : ''}{problems.length && warnings.length ? ' and ' : ''}{warnings.length ? `${warnings.length} note${warnings.length === 1 ? '' : 's'}` : ''}</Button></CollapsibleTrigger>
                    <CollapsibleContent>
                      <ul className="mt-1 space-y-1 text-xs [overflow-wrap:anywhere]">
                        {problems.map((p, i) => <li key={`p${i}`} className="font-mono text-destructive">{p}</li>)}
                        {warnings.map((w, i) => <li key={`w${i}`} className="text-muted-foreground">{w}</li>)}
                        {more > 0 && <li className="text-muted-foreground">… and {more} more</li>}
                      </ul>
                    </CollapsibleContent>
                  </Collapsible>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </SectionCard>
  )
}

function CliCard({ v }: { v: MaintenanceTargetView[] }) {
  const [open, setOpen] = useState(false)
  const lines = [...new Set(v.flatMap((t) => (t.exists ? t.actions.map((a) => a.cli) : [])))]
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Terminal className="size-4 text-muted-foreground" aria-hidden />On the server</span>}
      description="The same actions from the command line, with the same lock. The CLI needs no confirmation; heavy actions ask, or take --yes."
      actions={<Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="db-maintenance-cli" data-testid="db-maintenance-cli-toggle">{open ? 'Hide commands' : 'Show commands'}</Button>}>
      {open && <div id="db-maintenance-cli" className="space-y-2" data-testid="db-maintenance-cli"><CodeBlock lang="bash" code={['separe-server database status', ...lines].join('\n')} label="On the server" />
        <p className="text-xs text-muted-foreground">In Docker: <code className="font-mono">docker compose exec separe separe-server database check</code>. Add --dry-run for the estimate.</p></div>}
    </SectionCard>
  )
}

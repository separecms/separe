// WS-O: instance health for instance admins: the checks of `separe-server doctor`, run by the server on itself
// (GET /v1/instance/doctor). 2026-12-10: a status header (healthy, needs attention, has problems, with the counts), then
// what needs attention (failures, then warnings), then the passed checks grouped by area and the skipped ones, collapsed.
// The page draws what each check carries (src/setup/doctor-checks.ts: area, why, screen, links, call, commands, docs),
// so a new check or area needs no change here. A check's `call` (TES-509: Retry now of `file_moves`) is a POST that
// answers { message, status }; the checks run again after it. Agents read the same report with get_instance_status.
import { Fragment, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowRight, BookOpen, ChevronRight, CircleCheck, CircleX, RefreshCw, ShieldCheck, Terminal, TriangleAlert, type LucideIcon } from 'lucide-react'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { useAuth } from '@/lib/auth'
import { ago, fullDate } from '@/lib/time'
import { plural } from '@/lib/format'
import { helpHref } from '@/lib/docs'
import { InstanceDashboard } from '@/components/dashboard/InstanceDashboard'
import { CHECK_STATUS, areaIcon, type CheckStatus, type HealthCallResult, type HealthCheck, type HealthReport } from '@/lib/health'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyButton, ErrorState, PageHeader } from '@/components/app/common'
import { ToneBadge, TONE_CLASS, type Tone } from '@/components/app/ToneBadge'
import { withCode } from '@/components/app/code-text'
import { cn } from '@/lib/utils'

const CODE = 'rounded bg-muted px-1 py-px font-mono text-[0.85em] [overflow-wrap:anywhere]'
/** Commands longer than this are shortened in the text; the full ones are under "command line", with Copy. */
const LONG = 44
const linkClass = 'font-medium underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground'

/** "self-hosting/backups-and-migration" → "Backups and migration" */
const pageName = (path: string) => { const s = (path.split('/').pop() ?? path).replace(/-/g, ' '); return s[0].toUpperCase() + s.slice(1) }

/** A hint as text: `code` spans as inline code (long commands shortened), docs/<path>.md as its guide in Help, web addresses as links. */
function HintText({ text, commands = [] }: { text: string; commands?: string[] }) {
  return (
    <>
      {text.split(/(`[^`]+`|docs\/[\w./-]+?\.md(?:#[\w-]+)?|https?:\/\/[^\s),]+)/g).map((p, i) => {
        if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) {
          const code = p.slice(1, -1), long = code.length > LONG && commands.includes(code)
          return <code key={i} title={long ? code : undefined} className={cn(CODE, long && 'inline-block max-w-[min(100%,20rem)] truncate align-bottom')}>{code}</code>
        }
        if (/^docs\/.+\.md/.test(p)) return <Link key={i} to={helpHref(p)} className={linkClass}>{pageName(p.replace(/^docs\/|\.md.*$/g, ''))}</Link>
        if (/^https?:\/\//.test(p)) return <a key={i} href={p} target="_blank" rel="noreferrer" className={cn(linkClass, 'font-normal [overflow-wrap:anywhere]')}>{p.replace(/^https?:\/\//, '')}</a>
        return <Fragment key={i}>{p}</Fragment>
      })}
    </>
  )
}

function CommandRow({ command }: { command: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border bg-background/60 py-1.5 pr-1.5 pl-3" data-testid="health-command">
      <code className="min-w-0 flex-1 py-0.5 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{command}</code>
      <CopyButton text={command} size="icon-sm" variant="ghost" label="Copy command" className="size-7 shrink-0" />
    </div>
  )
}

/**
 * TES-791: a hint that is a chain of shell commands ("`cd /srv/separe`, then `git fetch --tags`, then …", with an
 * optional "(notes: …)" at the end) as numbered steps, so a person reads and copies one command at a time. Null when the
 * hint is prose with commands in it.
 */
function stepsOf(hint: string | undefined, commands: string[]): { steps: string[]; note: string } | null {
  if (!hint || commands.length < 2) return null
  let text = hint.trim()
  let note = ''
  const tail = /\s*\(([^()`]*)\)\s*$/.exec(text)
  if (tail) { note = tail[1].trim(); text = text.slice(0, tail.index) }
  const parts = text.split(/,\s+then\s+/)
  if (parts.length < 2) return null
  const steps = parts.map((x) => /^`([^`]+)`$/.exec(x.trim())?.[1])
  return steps.every((x): x is string => !!x && commands.includes(x)) ? { steps, note } : null
}

function CommandSteps({ steps }: { steps: string[] }) {
  return (
    <ol className="space-y-2" data-testid="health-steps">
      {steps.map((x, i) => (
        <li key={`${i}-${x}`} className="flex items-start gap-2">
          <span className="w-4 shrink-0 pt-2 text-right text-xs text-muted-foreground tabular-nums" aria-hidden>{i + 1}.</span>
          <div className="min-w-0 flex-1"><CommandRow command={x} /></div>
        </li>
      ))}
    </ol>
  )
}

// ------------------------------------------------------------------------------------------------ needs attention

function AttentionItem({ c, areaTitle, call }: { c: HealthCheck; areaTitle: string; call: { run: (c: HealthCheck) => void; pending: string | null } }) {
  const s = CHECK_STATUS[c.status]
  const AreaIcon = areaIcon(c.area ?? '')
  const commands = c.commands ?? []
  const whole = !!c.hint && commands.length === 1 && commands[0] === c.hint // the whole hint is one command
  const chain = stepsOf(c.hint, commands) // TES-791: a chain of commands reads as numbered steps
  const titleId = `health-${c.id}-title`
  return (
    <li className={cn('overflow-hidden rounded-xl border bg-card', c.status === 'fail' && 'border-destructive/40')} data-check={c.id} data-status={c.status} aria-labelledby={titleId}>
      <div className="flex gap-4 p-4 sm:p-5">
        <div className={cn('hidden size-8 shrink-0 items-center justify-center rounded-lg border sm:flex', TONE_CLASS[s.tone])}><s.icon className="size-4" aria-hidden /></div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 id={titleId} className="text-sm font-semibold">{c.title}</h3>
            <ToneBadge tone={s.tone} className="gap-1" data-testid="health-severity"><s.icon className="size-3" aria-hidden />{s.label}</ToneBadge>
            {areaTitle && areaTitle !== c.title && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><AreaIcon className="size-3.5" aria-hidden />{areaTitle}</span>}
          </div>
          <p className="text-sm break-words [overflow-wrap:anywhere]">{withCode(c.message, CODE)}</p>
          {c.why && <p className="text-sm text-muted-foreground">{c.why}</p>}
        </div>
      </div>
      {(c.hint || c.screen || c.call || c.docs || !!c.links?.length) && (
        <div className="space-y-3 border-t bg-muted/30 px-4 py-3 sm:pr-5 sm:pl-[4.25rem]" data-testid="health-fix">
          {c.hint && <p className="text-sm break-words [overflow-wrap:anywhere]" data-testid="health-what-to-do"><span className="font-medium">What to do: </span>{whole ? 'run this on the server.'
            : chain ? <>{c.screen ? `open ${c.screen.label}, or run these ${chain.steps.length} steps on the server` : `run these ${chain.steps.length} steps on the server`}{chain.note && <> (<HintText text={chain.note} />)</>}.</>
            : <HintText text={c.hint} commands={commands} />}</p>}
          {whole && <CommandRow command={commands[0]} />}
          {chain && !c.screen && <CommandSteps steps={chain.steps} />}
          {(c.screen || c.call || c.docs) && (
            <div className="flex flex-wrap items-center gap-2">
              {c.call && <Button size="sm" onClick={() => call.run(c)} disabled={call.pending === c.id} data-testid="health-call"><RefreshCw className={cn(call.pending === c.id && 'animate-spin')} />{c.call.label}</Button>}
              {c.screen && <Button size="sm" variant={c.call ? 'outline' : 'default'} asChild><Link to={c.screen.path} data-testid="health-open">Open {c.screen.label}<ArrowRight aria-hidden /></Link></Button>}
              {c.docs && <Link to={helpHref(c.docs)} className={cn('inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4', (c.screen || c.call) && 'px-1.5')}><BookOpen aria-hidden />Guide<span className="sr-only"> for {c.title}</span></Link>}
            </div>
          )}
          {!!c.links?.length && (
            <ul className="flex flex-wrap gap-2" aria-label="Affected" data-testid="health-links">
              {c.links.map((l) => (
                <li key={l.path}><Button size="xs" variant="outline" asChild><Link to={l.path}>{l.label}{l.note && <span className="font-normal text-muted-foreground tabular-nums">{l.note}</span>}<ArrowRight aria-hidden /></Link></Button></li>
              ))}
            </ul>
          )}
          {!whole && (chain ? !!c.screen : commands.some((x) => x.length > LONG)) && (
            <Collapsible>
              <CollapsibleTrigger className="group -ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50" data-testid="health-commands-toggle">
                <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden /><Terminal className="size-3.5" aria-hidden />
                {c.screen ? 'Or on the command line' : 'On the command line'}
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2 pt-2">{chain ? <CommandSteps steps={chain.steps} /> : commands.map((x) => <CommandRow key={x} command={x} />)}</CollapsibleContent>
            </Collapsible>
          )}
        </div>
      )}
    </li>
  )
}

// ------------------------------------------------------------------------------------------------ passed and skipped

/** A collapsed section of quiet checks (passed, skipped), grouped by area. */
function QuietSection({ status, checks, areas, title, description, testId }: { status: 'ok' | 'skip'; checks: HealthCheck[]; areas: { id: string; title: string }[]; title: string; description: string; testId: string }) {
  const s = CHECK_STATUS[status]
  const groups = areas.map((a) => ({ ...a, checks: checks.filter((c) => (c.area ?? '') === a.id) })).filter((g) => g.checks.length)
  return (
    <Collapsible className="rounded-xl border bg-card" data-testid={testId}>
      <h2>
        <CollapsibleTrigger className="group flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left outline-none hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-5" data-testid={`${testId}-toggle`}>
          <s.icon className={cn('size-4 shrink-0', s.text)} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm font-medium">{title}<span className="rounded-full bg-muted px-2 py-px text-xs font-normal tabular-nums text-muted-foreground">{checks.length}</span></span>
            <span className="block text-xs font-normal text-muted-foreground">{description}</span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" aria-hidden />
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent>
        <div className="divide-y border-t">
          {groups.map((g) => {
            const Icon = areaIcon(g.id)
            return (
              <section key={g.id} aria-label={g.title} className="px-4 py-3 sm:px-5" data-area={g.id}>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="size-3.5" aria-hidden />{g.title}</h3>
                <ul className="space-y-2 sm:space-y-1.5">
                  {g.checks.map((c) => (
                    <li key={c.id} className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]" data-check={c.id} data-status={c.status}>
                      <span className="flex items-start gap-2 font-medium"><s.icon className={cn('mt-[0.2rem] size-3.5 shrink-0', s.text)} aria-label={s.label} />{c.title}</span>
                      <span className="pl-5.5 break-words text-muted-foreground [overflow-wrap:anywhere] sm:pl-0">{withCode(c.message, CODE)}{status === 'skip' && c.hint && <span className="block text-xs"><HintText text={c.hint} commands={c.commands} /></span>}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

// ------------------------------------------------------------------------------------------------ the status header

type State = 'healthy' | 'attention' | 'problems'
const STATE: Record<State, { title: string; icon: LucideIcon; tone: Tone }> = {
  healthy: { title: 'Healthy', icon: ShieldCheck, tone: 'ok' },
  attention: { title: 'Needs attention', icon: TriangleAlert, tone: 'warn' },
  problems: { title: 'Has problems', icon: CircleX, tone: 'bad' },
}

function StatusHeader({ r, offline, setOffline, running, onRun }: { r: HealthReport; offline: boolean; setOffline: (v: boolean) => void; running: boolean; onRun: () => void }) {
  const { fail, warn, ok } = r.summary
  const state: State = fail ? 'problems' : warn ? 'attention' : 'healthy'
  const S = STATE[state]
  const need = (n: number) => (n === 1 ? 'needs' : 'need')
  const line = fail ? `${plural(fail, 'check')} failed${warn ? ` and ${plural(warn, 'warning')} ${need(warn)} a look` : ''}. Start with the failures below.`
    : warn ? `Nothing has failed. ${plural(warn, 'check')} ${need(warn)} a look.`
    : `All ${plural(ok, 'check')} that ran passed. Nothing needs your attention.`
  return (
    <section aria-labelledby="health-state" className="overflow-hidden rounded-xl border bg-card" data-testid="health-status" data-state={state}>
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          <div className={cn('flex size-12 shrink-0 items-center justify-center rounded-xl border', TONE_CLASS[S.tone])}><S.icon className="size-6" aria-hidden /></div>
          <div className="min-w-0 space-y-1" aria-live="polite">
            <h2 id="health-state" className="text-lg leading-tight font-semibold tracking-tight">{S.title}</h2>
            <p className="text-sm text-foreground/80">{line}</p>
            <p className="text-xs text-muted-foreground">Separe <span className="font-mono">{r.version}</span> · <span title={fullDate(r.generatedAt)}>checked {ago(r.generatedAt)}</span>{offline && ' · network checks skipped'}</p>
          </div>
        </div>
        <Button variant="outline" onClick={onRun} disabled={running} className="self-start sm:self-center" data-testid="health-run"><RefreshCw className={cn(running && 'animate-spin')} />{running ? 'Checking…' : 'Run again'}</Button>
      </div>
      <dl className="grid grid-cols-2 gap-px border-t bg-border sm:grid-cols-4">
        {(['fail', 'warn', 'ok', 'skip'] as CheckStatus[]).map((st) => {
          const x = CHECK_STATUS[st], n = r.summary[st]
          return (
            <div key={st} className="bg-card px-4 py-3 sm:px-5" data-testid={`health-count-${st}`}>
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground"><x.icon className={cn('size-3.5', n ? x.text : 'text-muted-foreground/60')} aria-hidden />{x.plural}</dt>
              <dd className={cn('mt-0.5 text-2xl font-semibold tabular-nums', !n && 'text-muted-foreground/60')}>{n}</dd>
            </div>
          )
        })}
      </dl>
      <div className="flex items-start gap-3 border-t px-4 py-3 sm:items-center sm:px-5">
        <Switch id="health-offline" checked={offline} onCheckedChange={setOffline} className="mt-0.5 sm:mt-0" />
        <Label htmlFor="health-offline" className="flex flex-col items-start gap-0 text-sm font-normal sm:flex-row sm:items-baseline sm:gap-2">
          Skip network checks<span className="text-xs text-muted-foreground">No calls to the mail server, AI providers, the public address or a time server</span>
        </Label>
      </div>
    </section>
  )
}

function Loading() {
  return (
    <div className="space-y-6" aria-busy="true" data-testid="health-loading">
      <span className="sr-only" role="status">Running the checks…</span>
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="flex items-start gap-4 p-4 sm:p-5"><Skeleton className="size-12 shrink-0 rounded-xl" /><div className="flex-1 space-y-2"><Skeleton className="h-5 w-40" /><Skeleton className="h-4 w-72 max-w-full" /><Skeleton className="h-3 w-48" /></div></div>
        <div className="grid grid-cols-2 gap-px border-t bg-border sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="space-y-2 bg-card px-4 py-3 sm:px-5"><Skeleton className="h-3 w-16" /><Skeleton className="h-6 w-8" /></div>)}</div>
      </div>
      <div className="space-y-3"><Skeleton className="h-4 w-36" />{[0, 1].map((i) => <Skeleton key={i} className="h-32 rounded-xl" />)}</div>
      <Skeleton className="h-14 rounded-xl" />
    </div>
  )
}

function SectionTitle({ id, children, aside }: { id: string; children: ReactNode; aside?: ReactNode }) {
  return <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><h2 id={id} className="text-sm font-semibold">{children}</h2>{aside && <span className="text-xs text-muted-foreground">{aside}</span>}</div>
}

/** Server admin › Health (0.17: a tab of the Server admin area, /instance/health). */
export function HealthPanel() {
  const { me } = useAuth()
  const [offline, setOffline] = useState(false)
  const q = useQuery({
    queryKey: ['instance-doctor', offline], queryFn: () => api<HealthReport>('/v1/instance/doctor', { query: { offline: offline ? '1' : undefined } }),
    enabled: !!me?.user.isInstanceAdmin, staleTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  })
  const r = q.data
  const call = useMutation({
    mutationFn: (c: HealthCheck) => api<HealthCallResult>(c.call!.path, { method: c.call!.method, body: {} }),
    onSuccess: (res) => {
      const message = res.message ?? 'Done'
      if (res.status === 'warn' || res.status === 'fail') toast.warning(message); else toast.success(message)
      void q.refetch()
    },
    onError: (e) => { toastError(e) },
  })
  const by = (s: CheckStatus) => (r?.checks ?? []).filter((c) => c.status === s)
  const attention = [...by('fail'), ...by('warn')]
  const passed = by('ok'), skipped = by('skip')
  // The areas the server names, in its order; a check with an area the list does not have still shows (under its id).
  const areas = [...(r?.areas ?? []), ...[...new Set((r?.checks ?? []).map((c) => c.area ?? ''))].filter((id) => !r?.areas?.some((a) => a.id === id)).map((id) => ({ id, title: id || 'Other' }))]
  const areaTitle = (id = '') => areas.find((a) => a.id === id)?.title ?? ''
  return (
    <>
      <PageHeader title="Health" description={<>The checks of <code className="font-mono text-xs">separe-server doctor</code>, run by the server on itself: configuration, security, database, storage, email, network, backups and the version; then the server's setup, backups, disk and updates.</>} />
      {q.error && !r ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !r ? <Loading /> : (
        <div className="space-y-6" aria-busy={q.isFetching}>
          {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
          <StatusHeader r={r} offline={offline} setOffline={setOffline} running={q.isFetching} onRun={() => q.refetch()} />
          {attention.length ? (
            <section aria-labelledby="health-attention-title" className="space-y-3">
              <SectionTitle id="health-attention-title" aside="Failures first, then warnings">Needs attention <span className="ml-1 rounded-full bg-muted px-2 py-px text-xs font-normal tabular-nums text-muted-foreground">{attention.length}</span></SectionTitle>
              <ul className="space-y-3" data-testid="health-attention">
                {attention.map((c) => <AttentionItem key={c.id} c={c} areaTitle={areaTitle(c.area)} call={{ run: (x) => call.mutate(x), pending: call.isPending ? call.variables?.id ?? null : null }} />)}
              </ul>
            </section>
          ) : (
            <div className="flex items-center gap-4 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4 sm:p-5" data-testid="health-all-good">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"><CircleCheck className="size-5" aria-hidden /></div>
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-medium">Nothing needs your attention</p>
                <p className="text-sm text-muted-foreground">Run the checks again after you change the configuration, the email transport or the backups, and after an upgrade.</p>
              </div>
            </div>
          )}
          {/* TES-823: the server's setup, backups, disk and updates live here only (after what needs attention); the homes link to this page. */}
          <InstanceDashboard exclude={['instance-health']} title="Setup, backups, disk and updates" />
          <div className="space-y-3">
            {passed.length > 0 && <QuietSection status="ok" checks={passed} areas={areas} title="Passed checks" description="Grouped by area, with what each one found" testId="health-passed" />}
            {skipped.length > 0 && <QuietSection status="skip" checks={skipped} areas={areas} title="Skipped" description="Not run here, with the reason" testId="health-skipped" />}
          </div>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        On the server, <code className="font-mono text-xs">separe-server doctor</code> runs these checks before the server starts and can send a test email (<code className="font-mono text-xs">--send-test you@example.com</code>).
        Agents read the same report with the MCP tool <code className="font-mono text-xs">get_instance_status</code> (part <code className="font-mono text-xs">health</code>). <Link to={helpHref('docs/self-hosting/install-and-configure.md#doctor-checks')} className="underline underline-offset-2 hover:text-foreground">Every check explained</Link>
      </p>
    </>
  )
}

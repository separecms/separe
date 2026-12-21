// TES-551 (M2): pieces the agent and run screens share: the run status badge, the kill switch card (instance,
// organization and project) and the agent's role and autonomy badges.
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, CircleCheck, CircleDashed, CirclePause, CirclePlay, CircleX, Clock, Hand, Loader2, OctagonMinus, OctagonPause, Timer } from 'lucide-react'
import { toast } from 'sonner'
import { ago, fullDate } from '@/lib/time'
import { RUN_STATUS_LABEL, type PauseState, type RunStatus } from '@/lib/ai-agents'
import { whoLabel } from '@/lib/instructions'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

const RUN_STATUS: Record<RunStatus, { tone: Tone; icon: typeof CircleCheck }> = {
  queued: { tone: 'plain', icon: CircleDashed },
  running: { tone: 'info', icon: Loader2 },
  waiting: { tone: 'warn', icon: Hand },
  succeeded: { tone: 'ok', icon: CircleCheck },
  failed: { tone: 'bad', icon: CircleX },
  cancelled: { tone: 'plain', icon: Ban },
  timed_out: { tone: 'bad', icon: Timer },
}

/** TES-844: `waiting` of a run: a paused one (not one still finishing its step) reads Paused. TES-932: `stopped`: it hit a limit before it was done. */
export function RunStatusBadge({ status, waiting, stopped, className }: { status: RunStatus; waiting?: { kind: string } | null; stopped?: object | null; className?: string }) {
  const paused = status === 'waiting' && waiting?.kind === 'paused'
  const s = paused ? { tone: 'plain' as Tone, icon: CirclePause } : stopped ? { tone: 'warn' as Tone, icon: OctagonMinus } : RUN_STATUS[status] ?? RUN_STATUS.queued
  return (
    <ToneBadge tone={s.tone} className={cn('gap-1 font-normal', className)} data-testid="run-status" data-status={paused ? 'paused' : status} data-stopped={stopped ? true : undefined}>
      <s.icon className={cn('size-3', status === 'running' && 'animate-spin motion-reduce:animate-none')} aria-hidden />{paused ? 'Paused' : stopped ? 'Stopped at a limit' : RUN_STATUS_LABEL[status] ?? status}
    </ToneBadge>
  )
}

const LEVEL_NAME = { instance: 'the server', organization: 'the organization', project: 'this project' } as const

/** Who paused and when, in one line. */
export function pausedLine(s: PauseState, members?: Map<string, string>): string {
  const by = s.by ? whoLabel(s.by, members) : null
  return `Paused${by ? ` by ${by}` : ''}${s.at ? ` ${ago(s.at)}` : ''}`
}

/**
 * The kill switch of one level: on stops every custom agent below it (running runs before their next step, queued and
 * waiting ones at once). The assistant, AI actions and saved actions are not agents runs and keep working.
 */
export function PauseCard({ scopeLabel, queryKey, get, set, canWrite, readOnlyNote, levels, members, testId = 'agents-pause' }: {
  /** "every project on this server", "every project of Acme", "this project" */
  scopeLabel: string
  queryKey: readonly unknown[]
  get: () => Promise<PauseState>
  set: (paused: boolean) => Promise<PauseState>
  canWrite: boolean
  readOnlyNote?: string
  /** The project's view: the levels above it, to say which one pauses. */
  levels?: boolean
  members?: Map<string, string>
  testId?: string
}) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey, queryFn: get, retry: false, staleTime: 5_000 })
  const toggle = async (paused: boolean) => {
    if (paused && !(await confirmDialog({
      title: 'Pause all agents?',
      description: `Every custom agent of ${scopeLabel} stops: running runs end before their next step, queued and waiting ones are cancelled, and no new run starts until you resume. The assistant, AI actions and saved actions keep working.`,
      confirmLabel: 'Pause agents', destructive: true,
    }))) return
    try {
      const r = await set(paused)
      qc.setQueryData(queryKey, (old: PauseState | undefined) => ({ ...(old ?? {}), ...r }))
      void qc.invalidateQueries({ queryKey })
      void qc.invalidateQueries({ queryKey: ['ai-agents'] })
      void qc.invalidateQueries({ queryKey: ['ai-runs'] })
      toast.success(paused ? 'Agents paused' : 'Agents resumed', { description: paused ? (r.stoppedRuns ? `${r.stoppedRuns} active run${r.stoppedRuns === 1 ? '' : 's'} stopped.` : 'No run was active.') : 'New runs can start again.' })
    } catch (e) { toastError(e) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-24 rounded-xl" aria-label="Loading the kill switch" />
  const s = q.data
  const above = (s.levels ?? []).filter((l) => l.paused && l.level !== s.level)
  const state: ReactNode = s.paused ? pausedLine(s, members) : above.length ? `Running is paused from ${LEVEL_NAME[above[0].level]}` : 'Not paused: agents can run'
  return (
    <section className={cn('rounded-xl border bg-card px-4 py-3.5 shadow-xs', (s.paused || above.length > 0) && 'border-amber-500/40 bg-amber-500/5')} aria-labelledby={`${testId}-title`}
      data-testid={testId} data-paused={s.paused} data-paused-above={above.length > 0 || undefined}>
      <div className="flex items-start gap-3">
        <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border', s.paused || above.length ? 'border-amber-500/40 text-amber-700 dark:text-amber-400' : 'bg-muted text-muted-foreground')} aria-hidden>
          <OctagonPause className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id={`${testId}-title`} className="text-sm font-semibold">Pause all agents</h3>
          <p className="text-xs text-muted-foreground">
            A kill switch for {scopeLabel}: custom agents stop at once and no new run starts. The assistant, AI actions and saved actions are not affected.
          </p>
          <p className={cn('flex flex-wrap items-center gap-1.5 text-xs', s.paused || above.length ? 'font-medium text-amber-800 dark:text-amber-300' : 'text-muted-foreground')} data-testid={`${testId}-state`}>
            {s.paused || above.length ? <Clock className="size-3.5" aria-hidden /> : <CirclePlay className="size-3.5" aria-hidden />}<span title={s.at ? fullDate(s.at) : undefined}>{state}</span>
          </p>
          {levels && above.length > 0 && (
            <ul className="space-y-0.5 text-xs text-muted-foreground" data-testid={`${testId}-levels`}>
              {above.map((l) => <li key={l.level}>{l.level === 'instance' ? 'Server' : 'Organization'}: {pausedLine(l, members).toLowerCase()}. {l.level === 'instance' ? 'An instance admin resumes it in Server admin › AI.' : 'An organization administrator resumes it on the organization’s AI instructions page.'}</li>)}
            </ul>
          )}
          {!canWrite && readOnlyNote && <p className="text-xs text-muted-foreground">{readOnlyNote}</p>}
        </div>
        <Switch checked={s.paused} onCheckedChange={toggle} disabled={!canWrite} aria-label={`Pause all agents of ${scopeLabel}`} data-testid={`${testId}-switch`} className="mt-1 data-[state=checked]:bg-amber-600" />
      </div>
    </section>
  )
}

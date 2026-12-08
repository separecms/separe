// WS-O: instance health for instance admins: the checks of `separe doctor`, run by the server on itself
// (GET /v1/instance/doctor). Fixes are host operations (.env, restart); every warning carries a one-line hint.
// TES-509: the one check with an action is `file_moves` (files that did not follow their document's visibility):
// "Retry now" tries them again (POST /v1/instance/file-moves/retry) and runs the checks again.
import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CircleCheck, CircleAlert, CircleX, CircleMinus, RefreshCw, RotateCw, Stethoscope, Terminal } from 'lucide-react'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { useAuth } from '@/lib/auth'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { CopyButton, ErrorState, PageHeader } from '@/components/app/common'
import { Section } from '@/screens/identity/Shell'
import { cn } from '@/lib/utils'
import { withCode as codeSpans } from '@/components/app/code-text'
/** `code` spans in check messages and hints (they come from the server as plain text). */
const withCode = (text: string) => codeSpans(text, 'rounded bg-background/60 px-1 font-mono text-[0.92em]')

type Status = 'ok' | 'warn' | 'fail' | 'skip'
interface Check { id: string; title: string; status: Status; message: string; hint?: string; ms?: number
  /** data_integrity (TES-514): the projects whose stored documents hold data their schema does not describe. */
  details?: { projects?: { id: string; name: string; dataset: string; affected: number; issues: number }[] } }
interface RetryResult { retried: number; done: number; remaining: { error: string | null }[] }
interface Report { ok: boolean; version: string; mode: string; generatedAt: string; summary: Record<Status, number>; checks: Check[] }

const ICON = { ok: CircleCheck, warn: CircleAlert, fail: CircleX, skip: CircleMinus }
const TONE = { ok: 'text-emerald-600 dark:text-emerald-400', warn: 'text-amber-600 dark:text-amber-400', fail: 'text-destructive', skip: 'text-muted-foreground' }
const ORDER: Status[] = ['fail', 'warn', 'ok', 'skip']

/** Server admin › Health (0.17: a tab of the Server admin area, /instance/health). */
export function HealthPanel() {
  const { me } = useAuth()
  const [offline, setOffline] = useState(false)
  const q = useQuery({ queryKey: ['instance-doctor', offline], queryFn: () => api<Report>('/v1/instance/doctor', { query: { offline: offline ? '1' : undefined } }), enabled: !!me?.user.isInstanceAdmin, staleTime: 0, refetchOnWindowFocus: false })
  const r = q.data
  const retry = useMutation({
    mutationFn: () => api<RetryResult>('/v1/instance/file-moves/retry', { method: 'POST', body: {} }),
    onSuccess: (res) => {
      const left = res.remaining.length
      if (!res.retried) toast.success('No file moves are waiting')
      else if (!left) toast.success(`${res.done} file move${res.done === 1 ? '' : 's'} finished`)
      else toast.warning(`${left} file move${left === 1 ? ' is' : 's are'} still waiting`, { description: res.remaining.find((j) => j.error)?.error ?? 'They are still running. Run the checks again in a moment.' })
      void q.refetch()
    },
    onError: (e) => { toastError(e) },
  })
  const sorted = r ? [...r.checks].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)) : []
  return (
    <>
      <PageHeader title="Health" description="Configuration, storage, email, URL, clock, disk, memory and backups of this server: the same checks as separe doctor."
        actions={<Button variant="outline" onClick={() => q.refetch()} disabled={q.isFetching}><RefreshCw className={cn(q.isFetching && 'animate-spin')} />Run again</Button>} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {r ? (
          <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
            <Badge variant={r.summary.fail ? 'destructive' : 'secondary'} className="gap-1">{r.summary.fail ? <CircleX className="size-3" /> : <CircleCheck className="size-3" />}{r.summary.fail ? `${r.summary.fail} failed` : 'No failures'}</Badge>
            <span className="text-muted-foreground">{r.summary.warn} warning{r.summary.warn === 1 ? '' : 's'} · {r.summary.ok} ok · {r.summary.skip} skipped · Separe {r.version} · checked {ago(r.generatedAt)}</span>
          </div>
        ) : <Skeleton className="h-6 w-72" />}
        <div className="flex items-center gap-2 sm:ml-auto"><Switch id="offline" checked={offline} onCheckedChange={setOffline} /><Label htmlFor="offline" className="text-sm font-normal text-muted-foreground">Skip network checks</Label></div>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <Section title={<span className="flex items-center gap-2"><Stethoscope className="size-4 text-muted-foreground" />Checks</span>} description="Failures first. Fix them in the server's .env (or the host) and restart; then run the checks again.">
          {q.isLoading ? <div className="space-y-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10" />)}</div> : (
            <ul className="-my-1 divide-y" data-testid="health-checks">
              {sorted.map((c) => {
                const Icon = ICON[c.status]
                return (
                  <li key={c.id} className="flex items-start gap-3 py-3" data-status={c.status} data-check={c.id}>
                    <Icon className={cn('mt-0.5 size-4 shrink-0', TONE[c.status])} aria-label={c.status} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2"><span className="text-sm font-medium">{c.title}</span>{c.ms !== undefined && c.ms > 50 && <span className="text-[11px] text-muted-foreground tabular-nums">{c.ms} ms</span>}</div>
                      <p className={cn('text-sm break-words', c.status === 'skip' ? 'text-muted-foreground' : 'text-foreground/80')}>{withCode(c.message)}</p>
                      {c.hint && c.status !== 'ok' && c.status !== 'skip' && (
                        <div className="flex items-start gap-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-xs"><Terminal className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 break-words">{withCode(c.hint)}</span><CopyButton text={c.hint} size="xs" variant="ghost" label="Copy" className="-my-0.5 h-5" /></div>
                      )}
                      {c.id === 'data_integrity' && !!c.details?.projects?.length && (
                        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="health-data-integrity">
                          {c.details.projects.slice(0, 12).map((x) => (
                            <li key={`${x.id}:${x.dataset}`}><Link className="font-medium underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground" to={`/p/${x.id}/${x.dataset}/schema`}>{x.name} ({x.dataset})</Link> <span className="text-muted-foreground tabular-nums">{x.affected} document {x.affected === 1 ? 'version' : 'versions'}</span></li>
                          ))}
                        </ul>
                      )}
                      {c.id === 'file_moves' && (c.status === 'warn' || c.status === 'fail') && (
                        <Button size="sm" variant="outline" onClick={() => retry.mutate()} disabled={retry.isPending} data-testid="file-moves-retry"><RotateCw className={cn(retry.isPending && 'animate-spin')} />Retry now</Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Section>
      )}
      <p className="text-sm text-muted-foreground">On the server, <code className="font-mono text-xs">separe doctor</code> runs these checks before the server starts and can send a test email (<code className="font-mono text-xs">--send-test you@example.com</code>). Agents use the MCP tool <code className="font-mono text-xs">get_instance_status</code>.</p>
    </>
  )
}

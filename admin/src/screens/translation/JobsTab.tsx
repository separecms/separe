// WS-T (TES-246): translation jobs with live progress. Each job opens on its own page (JobPage.tsx,
// translations/jobs/<id>; 2026-11-16, it was a sheet).
import { useMemo } from 'react'
import { Link, useLocation } from 'react-router'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Bot, ChevronRight, Languages, Sparkles } from 'lucide-react'
import { useProject } from '@/lib/project'
import { JOB_STATUS, trKeys, translationApi, type Job, type Overview } from '@/lib/translation'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useLanguageName } from './dialogs'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { namedType } from '@/lib/schema'

export const ACTIVE = new Set(['queued', 'running'])

export function JobStatusBadge({ status }: { status: Job['status'] }) {
  const s = JOB_STATUS[status]
  return <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"><span className={cn('size-2 rounded-full', s.tone, status === 'running' && 'animate-pulse')} />{s.label}</span>
}

export function Progress({ job }: { job: Job }) {
  const pct = job.progress.percent
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Job ${job.id} progress`}>
      <div className={cn('h-full transition-[width]', job.status === 'failed' ? 'bg-red-500' : job.status === 'cancelled' ? 'bg-muted-foreground/40' : 'bg-emerald-500')} style={{ width: `${pct}%` }} />
    </div>
  )
}

export const what = (j: Job, title: (t: string) => string) => j.selection.type ? title(j.selection.type) : `${j.selection.ids?.length ?? 0} document${j.selection.ids?.length === 1 ? '' : 's'}`
export const useTypeTitle = () => { const p = useProject(); return (t: string) => namedType(p.schema, t)?.title ?? t }

export function JobsTab({ overview, onNew }: { overview: UseQueryResult<Overview>; onNew?: () => void }) {
  const p = useProject()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const typeTitle = useTypeTitle()
  const language = useLanguageName()
  const { search } = useLocation()
  const q = useQuery({
    queryKey: trKeys.jobs(p.pid, p.ds), queryFn: () => tr.jobs(),
    refetchInterval: (query) => ((query.state.data ?? []).some((j) => ACTIVE.has(j.status)) ? 1500 : false),
  })
  if (overview.data && !overview.data.types.length) return (
    <EmptyState icon={Languages} title="Nothing to translate yet">
      Mark fields as <code className="text-xs">localized</code> or set <code className="text-xs">"i18n": "document"</code> on a type in the <Link className="underline underline-offset-4" to={p.to('schema')}>schema</Link>, and add a second language under <Link className="underline underline-offset-4" to={p.to('settings', 'languages')}>Settings › Languages & URLs</Link>.
    </EmptyState>
  )
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (q.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}</div>
  const jobs = q.data ?? []
  return (
    <>
      {!jobs.length ? (
        <EmptyState icon={Sparkles} title="No translation jobs yet" action={onNew && <Button size="sm" onClick={onNew}><Sparkles />Translate documents</Button>}>
          Translate a whole type into one or more languages with the server's AI or an agent connected over MCP. Results wait for your review.
        </EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border" data-testid="jobs-list">
          {jobs.map((j) => (
            <li key={j.id}>
              <Link to={`${p.to('translations', 'jobs', j.id)}${search}`} data-job={j.id} className="grid w-full gap-2 px-4 py-3 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent sm:grid-cols-[minmax(0,1fr)_10rem_9rem_1rem] sm:items-center sm:gap-4" aria-label={`Open job ${what(j, typeTitle)}`}>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate font-medium">{what(j, typeTitle)}</span>
                    <Badge variant="outline" className="text-[10px]">{language(j.sourceLocale)} → {j.targetLocales.map(language).join(', ')}</Badge>
                    <Badge variant="secondary" className="text-[10px]">{j.provider === 'agent' ? <><Bot className="size-3" />agent</> : j.provider}</Badge>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">{j.createdByLabel} · <TimeAgo date={j.createdAt} />{j.error ? ` · ${j.error}` : ''}</span>
                </span>
                <span className="grid gap-1"><Progress job={j} /><span className="text-xs text-muted-foreground tabular-nums">{j.progress.done} of {j.total}{j.counts.translated ? ` · ${j.counts.translated} to review` : ''}</span></span>
                <span className="sm:justify-self-end"><JobStatusBadge status={j.status} /></span>
                <ChevronRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

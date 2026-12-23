// Translations › Jobs › <job> (translations/jobs/<id>): one translation job on a page of its own, replacing the job
// sheet. The job's facts and progress, then every document and language it covers: status, segments,
// memory hits, glossary and completeness issues, and accept, publish or reject for translations waiting for review (the
// Review tab's actions, per document). An accepted translation that is still a draft can be published here (TES-936). Cancel, resume and Review in the header. Active jobs poll every 1.5 s.
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Ban, BookOpenCheck, Check, ExternalLink, Loader2, RotateCcw, SearchX, Send, X } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { fullDate } from '@/lib/time'
import { ITEM_STATUS, SCOPE_LABEL, trKeys, translationApi, type ItemStatus, type Job, type JobItem } from '@/lib/translation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError, Page, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { ACTIVE, JobStatusBadge, Progress, useTypeTitle, what } from './JobsTab'
import { useLanguageName } from './dialogs'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { BackLink, DetailMissing } from '@/components/app/detail-page'
import { PublishTranslationsDialog } from './PublishTranslationsDialog'


const ITEM_TONE: Record<ItemStatus, Tone> = {
  pending: 'plain', waiting: 'violet', translated: 'warn', accepted: 'ok', rejected: 'bad', failed: 'bad', skipped: 'plain', cancelled: 'plain',
}

/** Back to the jobs list, with its query string (the Workflow tab's state). */
function BackToJobs() {
  const p = useProject()
  const { search } = useLocation()
  return <BackLink to={`${p.to('translations', 'jobs')}${search}`} testId="job-back">Translation jobs</BackLink>
}

export function JobPage({ id }: { id: string }) {
  const p = useProject()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const q = useQuery({
    queryKey: trKeys.job(p.pid, p.ds, id), queryFn: () => tr.job(id),
    refetchInterval: (query) => (query.state.data && ACTIVE.has(query.state.data.status) ? 1500 : false),
  })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <Page>
        <DetailMissing back={<BackToJobs />} testId="job-page" missing={missing} icon={SearchX} title="Job not found"
          backTo={p.to('translations', 'jobs')} backLabel="Back to the jobs" heading="Translation job" error={q.error} onRetry={() => q.refetch()}>
          No translation job in “{p.ds}” has this ID.
        </DetailMissing>
      </Page>
    )
  }
  if (!q.data) {
    return (
      <Page data-testid="job-page" data-state="loading" aria-busy="true" aria-label="Loading the job">
        <Skeleton className="h-4 w-32" />
        <div className="space-y-2"><Skeleton className="h-7 w-72" /><Skeleton className="h-4 w-96 max-w-full" /></div>
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </Page>
    )
  }
  return <JobBody job={q.data} />
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-1 text-sm [overflow-wrap:anywhere]">{children}</dd></div>
}

function JobBody({ job: j }: { job: Job & { items: JobItem[] } }) {
  const p = useProject()
  const qc = useQueryClient()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const typeTitle = useTypeTitle()
  const language = useLanguageName()
  const [busy, setBusy] = useState<string | null>(null)
  const canWrite = p.can('content:write')
  const canPublish = p.can('content:publish')
  const [publishing, setPublishing] = useState<JobItem[] | null>(null)
  const drafts = j.items.filter((i) => i.status === 'accepted' && i.draft)
  const refresh = () => { qc.invalidateQueries({ queryKey: trKeys.all(p.pid) }); qc.invalidateQueries({ queryKey: ['translations', p.pid, p.ds] }) }
  const act = async (kind: 'cancel' | 'resume') => {
    if (kind === 'cancel' && !(await confirmDialog({ title: 'Cancel this job?', description: 'Documents not translated yet are skipped. Translations already written stay in the review queue.', confirmLabel: 'Cancel job', destructive: true }))) return
    setBusy(kind)
    try { await (kind === 'cancel' ? tr.cancel(j.id) : tr.resume(j.id)); refresh(); toast.success(kind === 'cancel' ? 'Job cancelled' : 'Job resumed') } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const decide = async (decision: 'accept' | 'reject', i: JobItem) => {
    if (decision === 'reject' && !(await confirmDialog({ title: 'Reject this translation?', description: 'A new translation document is discarded; localized values written by the job are restored to what they were before.', confirmLabel: 'Reject', destructive: true }))) return
    setBusy(`${decision}:${i.documentId}:${i.targetLocale}`)
    try {
      const r = await tr.decide(decision, [{ jobId: j.id, documentId: i.documentId, locale: i.targetLocale }])
      const failed = r.results.find((x) => x.error)
      if (failed) toast.error(decision === 'accept' ? 'Could not accept the translation' : 'Could not reject the translation', { description: failed.error?.message })
      else toast.success(decision === 'accept' ? 'Translation accepted' : 'Translation rejected', decision === 'accept' ? { description: 'Kept as a draft. Nothing is published.' } : undefined)
      refresh()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const canCancel = ['queued', 'running', 'waiting'].includes(j.status) && canWrite
  const canResume = ['failed', 'cancelled'].includes(j.status) && canWrite
  const counts = (Object.entries(j.counts) as [ItemStatus, number][]).filter(([, n]) => n > 0)
  return (
    <Page data-testid="job-page" data-state="ready" data-job={j.id} data-status={j.status}>
      <header className="space-y-4">
        <BackToJobs />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{what(j, typeTitle)}<JobStatusBadge status={j.status} /></h1>
            <p className="text-sm text-muted-foreground">{j.provider} · <span>{language(j.sourceLocale)} → {j.targetLocales.map(language).join(', ')}</span> · started <TimeAgo date={j.createdAt} /> by {j.createdByLabel}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {canCancel && <Button size="sm" variant="outline" onClick={() => act('cancel')} disabled={!!busy}>{busy === 'cancel' ? <Loader2 className="animate-spin" /> : <Ban />}Cancel job</Button>}
            {canResume && <Button size="sm" variant="outline" onClick={() => act('resume')} disabled={!!busy}>{busy === 'resume' ? <Loader2 className="animate-spin" /> : <RotateCcw />}Resume</Button>}
            {canPublish && drafts.length > 0 && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setPublishing(drafts)} data-testid="job-publish-accepted"><Send />Publish {drafts.length} accepted…</Button>}
            {j.counts.translated > 0 && <Button size="sm" asChild><Link to={p.to('translations', 'review')}><BookOpenCheck />Review all {j.counts.translated}</Link></Button>}
          </div>
        </div>
      </header>

      <div className="min-w-0" data-testid="job-facts">
        <SectionCard title="Job" description={j.status === 'waiting' ? <>An agent connected over MCP picks the work up with <code>get_translation_work</code> and sends it back with <code>submit_translations</code>.</> : 'Progress, languages and who started it.'}>
          <div className="space-y-5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-sm"><span>{j.progress.done} of {j.total} done</span><span className="text-xs text-muted-foreground tabular-nums">{j.progress.percent}%</span></div>
              <Progress job={j} />
              {j.error && <ActionError error={{ message: j.error }} />}
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-4">
              <Fact label="Status"><JobStatusBadge status={j.status} /></Fact>
              <Fact label="Provider">{j.provider}</Fact>
              <Fact label="Languages"><span>{language(j.sourceLocale)} → {j.targetLocales.map(language).join(', ')}</span></Fact>
              <Fact label="Scope">{SCOPE_LABEL[j.selection.scope ?? 'missing']}</Fact>
              <Fact label="Started">{fullDate(j.createdAt)}</Fact>
              <Fact label="Started by">{j.createdByLabel}</Fact>
              <Fact label="Updated"><TimeAgo date={j.updatedAt} /></Fact>
              <Fact label="Finished">{j.finishedAt ? fullDate(j.finishedAt) : 'Not yet'}</Fact>
            </dl>
            {counts.length > 0 && (
              <div className="flex flex-wrap gap-1.5" aria-label="Documents by status">
                {counts.map(([s, n]) => <ToneBadge key={s} tone={ITEM_TONE[s]} className="font-normal tabular-nums">{ITEM_STATUS[s]} {n}</ToneBadge>)}
              </div>
            )}
          </div>
        </SectionCard>
      </div>

      <div className="min-w-0" data-testid="job-items">
        <SectionCard title="Documents" description="Each document and language of the job. Accepted translations stay drafts until you publish them." bodyClassName="p-0 sm:p-0">
          {j.items.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">No documents (or none you may read).</p> : (
            <ul className="divide-y" aria-label="Documents">
              {j.items.map((i) => {
                const k = `${i.documentId}:${i.targetLocale}`
                const docTo = p.to('content', i.type, i.targetId ?? i.documentId)
                return (
                  <li key={k} className="space-y-2 px-4 py-3 sm:px-5" data-testid="job-item" data-document={i.documentId} data-locale={i.targetLocale} data-status={i.status}>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <Badge variant="outline" className="mt-0.5 shrink-0 text-[10px]">{language(j.sourceLocale)} → {language(i.targetLocale)}</Badge>
                        <div className="min-w-0">
                          <Link to={docTo} className="block text-sm font-medium [overflow-wrap:anywhere] hover:underline">{i.title || i.documentId}</Link>
                          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {typeTitle(i.type)} · {i.segments} segment{i.segments === 1 ? '' : 's'}{i.characters ? ` · ${i.characters.toLocaleString('en')} characters` : ''} · updated <TimeAgo date={i.updatedAt} />
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[3.25rem] sm:pl-0">
                        <ToneBadge tone={ITEM_TONE[i.status]} className="font-normal" data-testid="job-item-status">{ITEM_STATUS[i.status]}{i.status === 'accepted' && i.draft ? ', not published' : ''}</ToneBadge>
                        {canPublish && i.draft && (i.status === 'translated' || i.status === 'accepted') && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setPublishing([i])} aria-label={`Publish ${i.title || i.documentId} (${language(i.targetLocale)})…`}><Send />Publish…</Button>}
                        {i.status === 'translated' && canWrite && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => decide('reject', i)} aria-label={`Reject ${i.title || i.documentId} (${language(i.targetLocale)})`}>{busy === `reject:${k}` ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>}
                        {i.status === 'translated' && canWrite && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => decide('accept', i)} aria-label={`Accept ${i.title || i.documentId} (${language(i.targetLocale)})`}>{busy === `accept:${k}` ? <Loader2 className="animate-spin" /> : <Check />}Accept</Button>}
                        <Button variant="ghost" size="icon-sm" asChild aria-label={`Open ${i.title || i.documentId} (${language(i.targetLocale)})`}><Link to={docTo}><ExternalLink /></Link></Button>
                      </div>
                    </div>
                    {i.error && <p className="flex gap-1.5 text-xs text-destructive"><AlertTriangle className="mt-0.5 size-3 shrink-0" />{i.error}</p>}
                    {i.issues.length > 0 && (
                      <Notice size="sm" role="note" data-testid="job-item-issues"><ul className="space-y-1" aria-label="Issues">
                        {i.issues.slice(0, 20).map((x, n) => (
                          <li key={n}>{x.message}{x.segment && <span className="ml-1 font-mono text-muted-foreground">{x.segment}</span>}</li>
                        ))}
                        {i.issues.length > 20 && <li className="text-muted-foreground">and {i.issues.length - 20} more</li>}
                      </ul></Notice>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </SectionCard>
      </div>
      {publishing && <PublishTranslationsDialog items={publishing} onClose={() => setPublishing(null)} onDone={refresh} />}
    </Page>
  )
}

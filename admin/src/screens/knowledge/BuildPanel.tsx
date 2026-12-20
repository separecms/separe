// TES-763 (M3): the builds of a knowledge base on Work › Knowledge. "Build…" opens a preview (the dry run: the topics a
// build would write and why, the sources it reads, the release it writes into, the estimate, whether AI is available to
// the person) and starts the build from there; the panel shows the newest build while it runs (polling, Cancel) and its
// report after: what it wrote, what stopped it, the release to review and the issues waiting in Tasks.
// Server: src/knowledge/build.ts, POST/GET …/knowledge/:base/builds.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, Hammer, Loader2, Square } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { fmtUsd } from '@/lib/ai-governance'
import { taskKeys } from '@/lib/tasks'
import { ENTRY_TYPE, knowledgeApi, knowledgeKeys, type Build, type BuildReason, type BuildReport, type BuildTopic, type KnowledgeBase } from '@/lib/knowledge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { StatusChip, ToneBadge, type StatusInfo } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ErrorState } from '@/components/app/common'
import { runPath } from '@/components/ai/runs/RunTimeline'
import { tasksTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

const STATUS: Record<Build['status'], StatusInfo> = {
  running: { label: 'Running', tone: 'info' }, succeeded: { label: 'Done', tone: 'ok' }, failed: { label: 'Failed', tone: 'bad' }, cancelled: { label: 'Cancelled', tone: 'muted' },
}
const REASON: Record<BuildReason, string> = {
  new: 'New topic', changed: 'Sources changed', sources_added: 'New sources', sources_gone: 'Sources gone', resolution: 'Resolved issue', full: 'Full rebuild', group: 'Group',
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function BuildPanel({ base }: { base: KnowledgeBase }) {
  const p = useProject()
  const qc = useQueryClient()
  const api = useMemo(() => knowledgeApi(p.pid), [p.pid])
  const builds = useQuery({ queryKey: knowledgeKeys.builds(p.pid, base.id), queryFn: () => api.builds(base.id),
    refetchInterval: (q) => (q.state.data?.[0]?.status === 'running' ? 2000 : false) })
  const [previewing, setPreviewing] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const latest = builds.data?.[0]
  const canBuild = p.can('content:write') && p.canReadType(ENTRY_TYPE) && base.dataset === p.ds
  const running = latest?.status === 'running'

  // When a build ends: the outline and Tasks change.
  const was = useRef<string | null>(null)
  useEffect(() => {
    const key = latest ? `${latest.id}:${latest.status}` : null
    if (was.current && latest && was.current === `${latest.id}:running` && latest.status !== 'running') {
      void qc.invalidateQueries({ queryKey: knowledgeKeys.outline(p.pid, base.id) })
      void qc.invalidateQueries({ queryKey: taskKeys.all(p.pid) })
      const n = latest.report?.topics.filter((t) => t.written).length ?? 0
      if (latest.status === 'succeeded') toast.success(`The build wrote ${plural(n, 'entry', 'entries')} into a release`, { description: latest.report?.issues.length ? `${plural(latest.report.issues.length, 'issue')} wait in All tasks.` : undefined })
      else if (latest.status === 'failed') toast.error('The build failed', { description: latest.error?.message })
    }
    was.current = key
  }, [latest, qc, p.pid, base.id])

  const cancel = async () => {
    if (!latest) return
    setCancelling(true)
    try { await api.cancelBuild(base.id, latest.id); toast.success('The build stops before its next step'); void builds.refetch() } catch (e) { toastError(e) } finally { setCancelling(false) }
  }

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs" aria-labelledby="knowledge-builds-title" data-testid="knowledge-builds">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h2 id="knowledge-builds-title" className="font-semibold">Build</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">
            The AI actions agent writes one entry per topic from the sources into a release for you to review. Only topics whose sources changed are rewritten; entries written by hand stay as they are. Sources that disagree become tasks.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {running && canBuild && <Button variant="outline" onClick={() => void cancel()} disabled={cancelling} data-testid="knowledge-build-cancel">{cancelling ? <Loader2 className="animate-spin" /> : <Square />}Cancel</Button>}
          {canBuild && <Button onClick={() => setPreviewing(true)} disabled={running} data-testid="knowledge-build-start"><Hammer />Build…</Button>}
        </div>
      </div>
      {!canBuild && base.dataset !== p.ds && <p className="text-sm text-muted-foreground">Switch to the <span className="font-mono">{base.dataset}</span> dataset to build this base.</p>}

      {builds.error ? <ErrorState error={builds.error} onRetry={() => builds.refetch()} />
        : !builds.data ? <Skeleton className="h-16 rounded-lg" aria-label="Loading the builds" />
        : !latest ? <p className="text-sm text-muted-foreground" data-testid="knowledge-builds-empty">No build yet. {canBuild ? 'Build… shows what a build would write and what it costs before anything runs.' : 'A person who may write the base\'s dataset starts one.'}</p>
        : <LatestBuild build={latest} older={builds.data.length - 1} />}

      {previewing && <PreviewDialog base={base} onClose={() => setPreviewing(false)} onStarted={() => { setPreviewing(false); void builds.refetch() }} />}
    </section>
  )
}

function LatestBuild({ build: b, older }: { build: Build; older: number }) {
  const p = useProject()
  const r = b.report
  const written = r?.topics.filter((t) => t.written) ?? []
  return (
    <div className="space-y-2" data-testid="knowledge-build" data-status={b.status}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <StatusChip status={b.status} map={STATUS} data-testid="knowledge-build-status" />
        {b.status === 'running' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Running" />}
        <span className="text-muted-foreground">Started <TimeAgo date={b.createdAt} />{b.full && ' · full rebuild'}{older > 0 && ` · ${plural(older, 'earlier build')}`}</span>
        {r && b.status !== 'running' && (
          <span className="tabular-nums text-muted-foreground" data-testid="knowledge-build-stats">
            {plural(written.length, 'entry', 'entries')} written · {r.unchanged} unchanged{r.issues.length > 0 && ` · ${plural(r.issues.length, 'issue')}`} · {fmtUsd(r.costUsd)}
          </span>
        )}
      </div>
      {b.error && (
        <Alert variant="destructive" data-testid="knowledge-build-error"><AlertTriangle /><AlertTitle>{b.error.message}</AlertTitle>{b.error.hint && <AlertDescription>{b.error.hint}</AlertDescription>}</Alert>
      )}
      {r?.stopped && (
        <Alert data-testid="knowledge-build-stopped"><AlertTriangle className="text-amber-600" /><AlertTitle>Stopped early: {r.stopped.message}</AlertTitle>
          <AlertDescription>What it wrote stays in the release. The next build continues with what is left.</AlertDescription></Alert>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {b.releaseId && <Link to={p.to('releases', b.releaseId)} className="font-medium underline-offset-4 hover:underline" data-testid="knowledge-build-release">Review the release{r?.release?.title ? `: ${r.release.title}` : ''}</Link>}
        {r && r.issues.length > 0 && <Link to={tasksTo(p.to, 'review')} className="underline-offset-4 hover:underline" data-testid="knowledge-build-issues">{plural(r.issues.length, 'issue')} in All tasks</Link>}
        {b.runId && p.moduleOn('ai') && <Link to={runPath(p.to, b.runId)} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" data-testid="knowledge-build-run">The AI run</Link>}
      </div>
      {written.length > 0 && <TopicList topics={written} label="What it wrote" />}
    </div>
  )
}

function TopicList({ topics, label, defaultOpen = false }: { topics: BuildTopic[]; label: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const shown = topics.slice(0, 100)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="-ml-2 h-7 text-muted-foreground" data-testid="knowledge-build-topics-toggle">
          <ChevronRight className={open ? 'rotate-90 transition-transform' : 'transition-transform'} />{label} ({topics.length})
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-1 divide-y rounded-lg border text-sm" data-testid="knowledge-build-topics">
          {shown.map((t, i) => (
            <li key={i} className="flex items-center gap-3 px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate"><span className="font-medium">{t.title}</span>{t.path && <> <span className="font-mono text-xs text-muted-foreground">{t.path}</span></>}</span>
              <ToneBadge tone={t.action === 'create' ? 'info' : 'plain'} className="shrink-0 font-normal">{t.action === 'create' ? REASON[t.reason] : `Update: ${REASON[t.reason].toLowerCase()}`}</ToneBadge>
            </li>
          ))}
        </ul>
        {topics.length > shown.length && <p className="mt-1 text-xs text-muted-foreground">And {topics.length - shown.length} more.</p>}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The dry run, then the start: what a build would write, from what, into which release, at what cost. */
function PreviewDialog({ base, onClose, onStarted }: { base: KnowledgeBase; onClose: () => void; onStarted: () => void }) {
  const p = useProject()
  const api = useMemo(() => knowledgeApi(p.pid), [p.pid])
  const [full, setFull] = useState(false)
  const [starting, setStarting] = useState(false)
  const preview = useQuery({ queryKey: [...knowledgeKeys.builds(p.pid, base.id), 'preview', full], queryFn: () => api.preview(base.id, { full }), staleTime: 0, gcTime: 0 })
  const r: BuildReport | undefined = preview.data
  const creates = r?.topics.filter((t) => t.action === 'create').length ?? 0
  const updates = (r?.topics.length ?? 0) - creates
  const blocked = r?.ai && !r.ai.canUse
  const nothing = !!r && r.topics.length === 0

  const start = async () => {
    setStarting(true)
    try { await api.startBuild(base.id, full ? { full: true } : {}); toast.success('The build started', { description: 'It runs in the background; this page shows its progress.' }); onStarted() } catch (e) { toastError(e) } finally { setStarting(false) }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !starting) onClose() }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" data-testid="knowledge-build-preview">
        <DialogHeader>
          <DialogTitle>Build {base.name}</DialogTitle>
          <DialogDescription>A preview: nothing runs and nothing is written until you start the build.</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Switch id="knowledge-build-full" checked={full} onCheckedChange={setFull} data-testid="knowledge-build-full" />
          <Label htmlFor="knowledge-build-full" className="font-normal">Rewrite every built entry, not only those whose sources changed</Label>
        </div>
        {preview.error ? <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
          : !r ? <div className="space-y-2" aria-busy="true" aria-label="Reading the sources">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 rounded-md" />)}</div>
          : (
            <div className="space-y-3 text-sm" data-testid="knowledge-build-preview-report">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">Writes</dt>
                <dd data-testid="knowledge-build-preview-topics">{nothing ? 'Nothing: no source changed since the last build' : `${plural(r.topics.length, 'entry', 'entries')} (${creates} new, ${updates} updated)`}</dd>
                <dt className="text-muted-foreground">Unchanged</dt><dd>{plural(r.unchanged, 'entry', 'entries')}</dd>
                <dt className="text-muted-foreground">Reads</dt><dd>{plural(r.sources.read, 'source')}{r.sources.new > 0 && `, ${r.sources.new} not in any entry yet`}{r.sources.truncated && ' (the first ones only)'}</dd>
                <dt className="text-muted-foreground">Into</dt><dd>{r.release ? <>the open release <span className="font-medium">{r.release.title}</span></> : 'a new release, for review'}</dd>
                <dt className="text-muted-foreground">Estimate</dt>
                <dd className="tabular-nums" data-testid="knowledge-build-estimate">{plural(r.estimate.calls, 'model call')}{r.estimate.priced ? ` · about ${fmtUsd(r.estimate.usd)}${r.estimate.maxUsd != null ? `, at most ${fmtUsd(r.estimate.maxUsd)}` : ''}` : ' · the model has no price set'}{r.estimate.model && <span className="text-muted-foreground"> · {r.estimate.model}</span>}</dd>
              </dl>
              {blocked && <Alert variant="destructive" data-testid="knowledge-build-ai-blocked"><AlertTriangle /><AlertTitle>AI is not available to you here</AlertTitle><AlertDescription>{r.ai?.message ?? 'Ask a project admin to turn AI on for your role.'}</AlertDescription></Alert>}
              {r.topics.length > 0 && <TopicList topics={r.topics} label="Topics" defaultOpen={r.topics.length <= 8} />}
            </div>
          )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={starting}>Cancel</Button>
          <Button onClick={() => void start()} disabled={!r || starting || !!blocked || nothing} data-testid="knowledge-build-confirm">{starting ? <Loader2 className="animate-spin" /> : <Hammer />}Start the build</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

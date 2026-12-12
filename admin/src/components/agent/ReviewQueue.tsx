// Agent drafts waiting for review (approve = publish, reject = discard). 0.17 (WS-C): a section of Tasks; the data
// comes from the Tasks queue (kind draft_review).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { Bot, Check, CircleAlert, FilePen, Inbox, Loader2, SearchX, UserRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { agentApi, agentKeys, agentLabel, type ReviewItem } from '@/lib/agent'
import { qk } from '@/lib/queries'
import { taskKeys } from '@/lib/tasks'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, StatusBadge } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { sentenceCase } from '@/lib/labels'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { PeekButton, peekAttrs } from '@/components/app/PeekHost' // TES-788: peek at the draft
import { TaskTabHeader, matchesSearch, useTaskTabView } from '@/components/tasks/TaskTabHeader'
import { BulkDecideButtons } from '@/components/tasks/BulkDecide'

export function ReviewQueue({ q }: { q: UseQueryResult<ReviewItem[]> }) {
  const p = useProject()
  const qc = useQueryClient()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const items = q.data ?? []
  const canPublish = p.can('content:publish')
  const canWrite = p.can('content:write')
  const act = async (kind: 'approve' | 'reject', list: string[]) => {
    if (!list.length) return
    if (kind === 'reject' && !(await confirmDialog({ title: `Reject ${list.length} proposal${list.length === 1 ? '' : 's'}?`, description: 'The drafts are discarded. Documents that were never published disappear; history keeps a copy.', confirmLabel: 'Reject', destructive: true }))) return
    setBusy(kind + list.join())
    try {
      const r = await agentApi(p.papi).review(p.ds, kind === 'approve' ? { approve: list } : { reject: list })
      qc.setQueryData(agentKeys.reviews(p.pid, p.ds), r.items)
      const failed = r.results.filter((x) => !x.ok)
      const ok = r.results.length - failed.length
      if (ok) toast.success(`${kind === 'approve' ? 'Published' : 'Rejected'} ${ok} document${ok === 1 ? '' : 's'}`)
      for (const f of failed) toast.error(`${f.id}: ${f.error?.message ?? 'failed'}`)
      setSelected(new Set())
      qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
      qc.invalidateQueries({ queryKey: qk.overview(p.pid, p.ds) })
      qc.invalidateQueries({ queryKey: ['activity', p.pid] }) // 0.34: the activity log
      qc.invalidateQueries({ queryKey: taskKeys.all(p.pid) })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  // TES-796: the list header of the Tasks tabs; the bulk bar's Approve and Reject confirm with a dry run (BulkDecide).
  const view = useTaskTabView()
  const shown = items.filter((it) => matchesSearch(view.q, it.title, it.typeTitle, it.type, it.id, agentLabel(it.agent, it.proposedBy)))
  const picked = shown.filter((it) => selected.has(it.id))
  const header = (
    <TaskTabHeader id="tasks-drafts" view={view} noun="proposal" count={q.isLoading ? undefined : shown.length} placeholder="Search title, type, agent…"
      refresh={{ onRefresh: () => { void q.refetch() }, fetching: q.isFetching }}
      intro="Drafts AI agents created or edited. Approve publishes the draft; Reject discards it."
      selection={{ count: picked.length, total: shown.length, onSelectAll: () => setSelected(new Set(shown.map((i) => i.id))), onClear: () => setSelected(new Set()), testId: 'review-selection',
        actions: canWrite ? <BulkDecideButtons tasks={picked.map((it) => ({ id: `review:${p.ds}:${it.id}`, title: it.title || it.id }))} approveLabel="Approve & publish" onDone={() => setSelected(new Set())} /> : undefined }} />
  )
  if (q.error) return <div className="space-y-3">{header}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  if (q.isLoading) return <div className="space-y-3">{header}<div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div></div>
  if (!items.length) return (
    <div className="space-y-3">
      {header}
      <EmptyState icon={Inbox} title="Nothing to review" variant="card">
        When an agent creates or edits a draft through MCP or the API, it shows up here for a person to approve or reject.
      </EmptyState>
    </div>
  )
  if (!shown.length) return (
    <div className="space-y-3">
      {header}
      <EmptyState icon={SearchX} title="Nothing matches the search" action={<Button size="sm" variant="outline" onClick={() => view.clearAll()}>Clear the search</Button>}>Try other words.</EmptyState>
    </div>
  )
  const all = picked.length === shown.length
  return (
    <div className="space-y-3">
      {header}
      <ul className="divide-y overflow-hidden rounded-xl border" aria-label="Agent drafts">
        {/* The list's head row: select all (like a table's header checkbox). */}
        <li className="flex items-center gap-3 bg-muted/60 px-3 py-2 text-xs font-medium text-muted-foreground" data-testid="review-head">
          <Checkbox checked={all ? true : picked.length ? 'indeterminate' : false} onCheckedChange={(v) => setSelected(v === true ? new Set(shown.map((i) => i.id)) : new Set())} aria-label="Select all proposals" data-testid="select-all" />
          <span>Proposal</span>
        </li>
        {shown.map((it) => (
          <li key={it.id} {...peekAttrs({ id: it.id, type: it.type, title: it.title })} className={cn('flex flex-wrap items-start gap-3 p-3 sm:flex-nowrap sm:items-center', selected.has(it.id) && 'bg-muted/40')}>{/* TES-730: on a phone the checkbox sits on the title's line and the title wraps */}
            <Checkbox className="max-sm:mt-0.5" checked={selected.has(it.id)} onCheckedChange={(v) => setSelected((s) => { const n = new Set(s); if (v === true) n.add(it.id); else n.delete(it.id); return n })} aria-label={`Select ${it.title || it.id}`} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex min-w-0 items-center gap-2">
                <Link to={p.to('content', it.type, it.id)} className="font-medium [overflow-wrap:anywhere] hover:underline sm:truncate">{it.title || <span className="text-muted-foreground italic">Untitled</span>}</Link>
                <StatusBadge status={it.status} compact />
                <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px] font-normal">{it.typeTitle}</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><Bot className="size-3" />{agentLabel(it.agent, it.proposedBy)}</span>
                <TimeAgo date={it.updatedAt} />
                {it.edits > 1 && <span>{it.edits} edits</span>}
                {it.humanEdited && <span className="flex items-center gap-1"><UserRound className="size-3" />edited by a person</span>}
                {it.changedFields.length > 0 && <ChangedFields item={it} />}
                {it.errors > 0 && <span className="flex items-center gap-1 text-destructive"><CircleAlert className="size-3" />{it.errors} error{it.errors === 1 ? '' : 's'}</span>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 max-sm:w-full max-sm:justify-end">
              <PeekButton target={{ id: it.id, type: it.type, title: it.title }} />{/* TES-788 */}
              <Button variant="ghost" size="sm" asChild><Link to={p.to('content', it.type, it.id)}><FilePen />Open</Link></Button>
              <Button variant="outline" size="sm" disabled={!canWrite || !!busy} onClick={() => act('reject', [it.id])}>{busy === 'reject' + it.id ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>
              <Tooltip><TooltipTrigger asChild><span tabIndex={it.errors || !canPublish ? 0 : -1}>
                <Button size="sm" disabled={!canPublish || it.errors > 0 || !!busy} onClick={() => act('approve', [it.id])}>{busy === 'approve' + it.id ? <Loader2 className="animate-spin" /> : <Check />}Approve</Button>
              </span></TooltipTrigger><TooltipContent>{!canPublish ? 'Publishing needs content:publish' : it.errors ? 'Fix the validation errors first' : 'Publish this draft'}</TooltipContent></Tooltip>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}


/** TES-791: the changed fields by their schema titles ("Title, Published at"); the whole list on hover and focus. */
function ChangedFields({ item }: { item: ReviewItem }) {
  const titles = item.changedFieldTitles ?? item.changedFields.map(sentenceCase)
  const shown = titles.slice(0, 4).join(', ')
  const more = titles.length - 4
  const lead = item.status === 'changed' ? 'Changed' : 'Fields'
  if (more <= 0) return <span className="truncate" data-testid="review-changed-fields">{lead}: {shown}</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={`${lead}: ${titles.join(', ')}`} className="truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="review-changed-fields">
          {lead}: {shown} and {more} more
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{titles.join(', ')}</TooltipContent>
    </Tooltip>
  )
}

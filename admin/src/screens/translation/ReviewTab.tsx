// WS-T (TES-246): the translation review queue. Accept publishes the draft; reject reverts the localized values the job
// wrote, or discards a new translation document.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BookOpenCheck, Check, ExternalLink, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { trKeys, translationApi, type ReviewItem } from '@/lib/translation'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'

const keyOf = (i: ReviewItem) => `${i.jobId}:${i.documentId}:${i.targetLocale}`

export function ReviewTab({ onChange }: { onChange: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const q = useQuery({ queryKey: trKeys.review(p.pid, p.ds), queryFn: () => tr.review() })
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const items = q.data ?? []
  const canAccept = p.can('content:publish')
  const canReject = p.can('content:write')
  const selected = items.filter((i) => sel.has(keyOf(i)))

  const decide = async (decision: 'accept' | 'reject', list: ReviewItem[]) => {
    if (!list.length) return
    if (decision === 'reject' && !(await confirmDialog({
      title: `Reject ${list.length === 1 ? 'this translation' : `${list.length} translations`}?`,
      description: 'New translation documents are discarded; localized values written by the job are restored to what they were before.', confirmLabel: 'Reject', destructive: true,
    }))) return
    setBusy(list.length === 1 ? keyOf(list[0]) + decision : decision)
    try {
      const r = await tr.decide(decision, list.map((i) => ({ jobId: i.jobId, documentId: i.documentId, locale: i.targetLocale })))
      const failed = r.results.filter((x) => x.error)
      if (failed.length) toast.error(`${failed.length} could not be ${decision === 'accept' ? 'published' : 'rejected'}`, { description: failed[0].error?.message })
      if (r.summary.ok) toast.success(decision === 'accept' ? `Published ${r.summary.ok} translation(s)` : `Rejected ${r.summary.ok} translation(s)`)
      setSel(new Set())
      qc.invalidateQueries({ queryKey: trKeys.all(p.pid) })
      qc.invalidateQueries({ queryKey: ['translations', p.pid, p.ds] })
      onChange()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (q.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
  if (!items.length) return <EmptyState icon={BookOpenCheck} title="Nothing to review">Translations from jobs appear here as drafts until you accept or reject them.</EmptyState>
  const all = sel.size === items.length
  return (
    <div className="space-y-3" data-testid="review-queue">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={all ? true : sel.size ? 'indeterminate' : false} onCheckedChange={(c) => setSel(c ? new Set(items.map(keyOf)) : new Set())} aria-label="Select all" />
          {sel.size ? `${sel.size} selected` : `${items.length} waiting`}
        </label>
        <div className="ml-auto flex gap-2">
          {canReject && <Button size="sm" variant="outline" disabled={!selected.length || !!busy} onClick={() => decide('reject', selected)}>{busy === 'reject' ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>}
          {canAccept && <Button size="sm" disabled={!selected.length || !!busy} onClick={() => decide('accept', selected)}>{busy === 'accept' ? <Loader2 className="animate-spin" /> : <Check />}Accept and publish</Button>}
        </div>
      </div>
      <ul className="divide-y rounded-lg border">
        {items.map((i) => {
          const k = keyOf(i)
          return (
            <li key={k} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:flex-nowrap">
              <Checkbox checked={sel.has(k)} onCheckedChange={(c) => setSel((s) => { const n = new Set(s); if (c) n.add(k); else n.delete(k); return n })} aria-label={`Select ${i.title || i.documentId} (${i.targetLocale})`} />
              <Badge variant="outline" className="shrink-0 font-mono text-[10px] uppercase">{i.job.sourceLocale} → {i.targetLocale}</Badge>
              <span className="min-w-0 flex-1 basis-40">
                <Link to={p.to('content', i.type, i.targetId ?? i.documentId)} className="block truncate text-sm font-medium hover:underline">{i.title || i.documentId}</Link>
                <span className="block truncate text-xs text-muted-foreground">{i.type} · {i.job.provider} · {i.segments} segment(s) · <TimeAgo date={i.updatedAt} /></span>
                {i.issues.length > 0 && (
                  <span className="mt-1 flex items-start gap-1 text-xs text-amber-700 dark:text-amber-400"><AlertTriangle className="mt-0.5 size-3 shrink-0" /><span className="line-clamp-2">{i.issues.map((x) => x.message).slice(0, 3).join(' · ')}{i.issues.length > 3 ? ` · +${i.issues.length - 3}` : ''}</span></span>
                )}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="icon-sm" asChild aria-label={`Open ${i.title || i.documentId}`}><Link to={p.to('content', i.type, i.targetId ?? i.documentId)}><ExternalLink /></Link></Button>
                {canReject && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => decide('reject', [i])} aria-label={`Reject ${i.title || i.documentId} (${i.targetLocale})`}>{busy === k + 'reject' ? <Loader2 className="animate-spin" /> : <X />}<span className="hidden sm:inline">Reject</span></Button>}
                {canAccept && <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => decide('accept', [i])} aria-label={`Accept ${i.title || i.documentId} (${i.targetLocale})`}>{busy === k + 'accept' ? <Loader2 className="animate-spin" /> : <Check />}<span className="hidden sm:inline">Accept</span></Button>}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// WS-T (TES-246): the translation review queue. Accept keeps the translation in the draft and publishes nothing; Publish is
// its own confirmed step (TES-936, as for agents' drafts); reject reverts the localized values the job wrote, or discards
// a new translation document.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BookOpenCheck, Check, ExternalLink, Loader2, Send, X } from 'lucide-react'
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
import { useLanguageName } from './dialogs'
import { toastError } from '@/lib/toast'
import { PublishTranslationsDialog } from './PublishTranslationsDialog'

const keyOf = (i: ReviewItem) => `${i.jobId}:${i.documentId}:${i.targetLocale}`

export function ReviewTab({ onChange }: { onChange: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const language = useLanguageName()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  const q = useQuery({ queryKey: trKeys.review(p.pid, p.ds), queryFn: () => tr.review() })
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const items = q.data ?? []
  const canDecide = p.can('content:write')
  const canPublish = p.can('content:publish')
  const [publishing, setPublishing] = useState<ReviewItem[] | null>(null)
  const selected = items.filter((i) => sel.has(keyOf(i)))

  const refresh = () => {
    qc.invalidateQueries({ queryKey: trKeys.all(p.pid) })
    qc.invalidateQueries({ queryKey: ['translations', p.pid, p.ds] })
    onChange()
  }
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
      if (failed.length) toast.error(`${failed.length} could not be ${decision === 'accept' ? 'accepted' : 'rejected'}`, { description: failed[0].error?.message })
      if (r.summary.ok) toast.success(`${decision === 'accept' ? 'Accepted' : 'Rejected'} ${r.summary.ok} translation${r.summary.ok === 1 ? '' : 's'}`, decision === 'accept' ? { description: 'Kept as drafts. Nothing is published.' } : undefined)
      setSel(new Set())
      refresh()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (q.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>
  if (!items.length) return <EmptyState icon={BookOpenCheck} title="Nothing to review">Translations from jobs appear here until you accept, publish or reject them.</EmptyState>
  const all = sel.size === items.length
  return (
    <div className="space-y-3" data-testid="review-queue">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={all ? true : sel.size ? 'indeterminate' : false} onCheckedChange={(c) => setSel(c ? new Set(items.map(keyOf)) : new Set())} aria-label="Select all" />
          {sel.size ? `${sel.size} selected` : `${items.length} waiting`}
        </label>
        <div className="ml-auto flex gap-2">
          {canDecide && <Button size="sm" variant="outline" disabled={!selected.length || !!busy} onClick={() => decide('reject', selected)}>{busy === 'reject' ? <Loader2 className="animate-spin" /> : <X />}Reject</Button>}
          {canPublish && <Button size="sm" variant="outline" disabled={!selected.length || !!busy} onClick={() => setPublishing(selected)}><Send />Publish…</Button>}
          {canDecide && <Button size="sm" disabled={!selected.length || !!busy} onClick={() => decide('accept', selected)}>{busy === 'accept' ? <Loader2 className="animate-spin" /> : <Check />}Accept</Button>}
        </div>
      </div>
      <ul className="divide-y rounded-lg border">
        {items.map((i) => {
          const k = keyOf(i)
          return (
            <li key={k} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:flex-nowrap">
              <Checkbox checked={sel.has(k)} onCheckedChange={(c) => setSel((s) => { const n = new Set(s); if (c) n.add(k); else n.delete(k); return n })} aria-label={`Select ${i.title || i.documentId} (${language(i.targetLocale)})`} />
              <Badge variant="outline" className="shrink-0 text-[10px]">{language(i.job.sourceLocale)} → {language(i.targetLocale)}</Badge>
              <span className="min-w-0 flex-1 basis-40">
                <Link to={p.to('content', i.type, i.targetId ?? i.documentId)} className="block truncate text-sm font-medium hover:underline">{i.title || i.documentId}</Link>
                <span className="block truncate text-xs text-muted-foreground">{i.type} · {i.job.provider} · {i.segments} segment(s) · <TimeAgo date={i.updatedAt} /></span>
                {i.issues.length > 0 && (
                  <span className="mt-1 flex items-start gap-1 text-xs text-amber-700 dark:text-amber-400"><AlertTriangle className="mt-0.5 size-3 shrink-0" /><span className="line-clamp-2">{i.issues.map((x) => x.message).slice(0, 3).join(' · ')}{i.issues.length > 3 ? ` · +${i.issues.length - 3}` : ''}</span></span>
                )}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="icon-sm" asChild aria-label={`Open ${i.title || i.documentId}`}><Link to={p.to('content', i.type, i.targetId ?? i.documentId)}><ExternalLink /></Link></Button>
                {canPublish && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setPublishing([i])} aria-label={`Publish ${i.title || i.documentId} (${language(i.targetLocale)})…`}><Send /><span className="hidden sm:inline">Publish…</span></Button>}
                {canDecide && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => decide('reject', [i])} aria-label={`Reject ${i.title || i.documentId} (${language(i.targetLocale)})`}>{busy === k + 'reject' ? <Loader2 className="animate-spin" /> : <X />}<span className="hidden sm:inline">Reject</span></Button>}
                {canDecide && <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => decide('accept', [i])} aria-label={`Accept ${i.title || i.documentId} (${language(i.targetLocale)})`}>{busy === k + 'accept' ? <Loader2 className="animate-spin" /> : <Check />}<span className="hidden sm:inline">Accept</span></Button>}
              </span>
            </li>
          )
        })}
      </ul>
      {publishing && <PublishTranslationsDialog items={publishing} onClose={() => setPublishing(null)} onDone={() => { setSel(new Set()); refresh() }} />}
    </div>
  )
}

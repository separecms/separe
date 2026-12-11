// TES-586: a note's discussion below the note (docs/guides/notes.md): the note's threads, resolved ones folded under
// "Show N resolved", and "Add a comment…". Documents have one comments surface, the editor's side panel (TES-623).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, MessagesSquare } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { commentKeys, commentsApi, invalidateComments, type Thread } from '@/lib/comments'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { Avatar } from '@/fields/UserInput'
import { cn } from '@/lib/utils'
import { CommentComposer } from './CommentComposer'
import { ThreadCard } from './Thread'

/** The document's threads (open and resolved), shared with the side panel. */
export function useDocumentThreads(documentId: string, enabled = true) {
  const p = useProject()
  return useQuery({
    queryKey: [...commentKeys.doc(p.pid, p.ds, documentId), 'all'], enabled, refetchInterval: 30_000, refetchOnWindowFocus: true, retry: false,
    queryFn: () => commentsApi(p.pid, p.ds).threads(documentId, 'all'),
  })
}

function useAddThread(documentId: string) {
  const p = useProject()
  const qc = useQueryClient()
  return async (body: string, attachments: string[]) => {
    try {
      await commentsApi(p.pid, p.ds).add({ documentId, body, ...(attachments.length ? { attachments } : {}) })
      await invalidateComments(qc, p.pid)
    } catch (e) { toastError(e); throw e }
  }
}

const byFirst = (a: Thread, b: Thread) => a.comments[0]?.createdAt.localeCompare(b.comments[0]?.createdAt ?? '') || a.id.localeCompare(b.id)

export function DiscussionSection({ documentId, onOpenPanel, className, numbered }: { documentId: string; onOpenPanel: () => void; className?: string
  /** Number the threads #1, #2, … in the order they were started. */
  numbered?: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const q = useDocumentThreads(documentId)
  const add = useAddThread(documentId)
  const [showResolved, setShowResolved] = useState(false)
  const threads = q.data?.threads ?? []
  const page = threads.filter((t) => !t.anchor)
  const open = page.filter((t) => t.status === 'open').sort(byFirst)
  const resolved = page.filter((t) => t.status === 'resolved').sort(byFirst)
  const anchored = threads.filter((t) => t.anchor && t.status === 'open').length
  const refresh = () => invalidateComments(qc, p.pid)
  const order = new Map([...page].sort(byFirst).map((t, i) => [t.id, i + 1]))
  const card = (t: Thread, cls: string) => {
    const c = <ThreadCard key={t.id} thread={t} documentId={documentId} anchorLabel={(f) => f} onChanged={refresh} className={cls} />
    if (!numbered) return c
    const n = order.get(t.id)!
    return (
      <div key={t.id} id={`comment-${n}`} className="scroll-mt-4 space-y-1" data-testid="discussion-numbered">
        <a href={`#comment-${n}`} className="text-xs font-medium text-muted-foreground tabular-nums hover:text-foreground" aria-label={`Comment #${n}`}>#{n}</a>
        {c}
      </div>
    )
  }
  return (
    <section aria-labelledby="discussion-title" data-testid="discussion-section" className={cn('mx-auto w-full max-w-3xl space-y-3 px-4 pt-2 pb-16 sm:px-8', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-6">
        <h2 id="discussion-title" className="flex items-center gap-2 text-base font-semibold"><MessagesSquare className="size-4 text-muted-foreground" aria-hidden />Comments</h2>
        {anchored > 0 && (
          <Button variant="link" size="sm" className="h-auto px-0 text-muted-foreground" onClick={onOpenPanel} data-testid="discussion-anchored-link">
            {anchored} {anchored === 1 ? 'comment' : 'comments'} on the content
          </Button>
        )}
      </div>
      {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <div className="space-y-3" aria-busy="true" aria-label="Loading comments">{[0, 1].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>
        : <>
            {!open.length && !resolved.length && <p className="text-sm text-muted-foreground" data-testid="discussion-empty">No comments yet. Ask a question or share a file; mention someone with @ to notify them.</p>}
            {open.map((t) => card(t, 'bg-background'))}
            {resolved.length > 0 && (
              <div className="space-y-3">
                <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" aria-expanded={showResolved} onClick={() => setShowResolved((v) => !v)} data-testid="discussion-show-resolved">
                  <ChevronDown className={cn('transition-transform', !showResolved && '-rotate-90')} />{showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
                </Button>
                {showResolved && resolved.map((t) => card(t, 'bg-muted/30'))}
              </div>
            )}
          </>}
      <ComposerRow documentId={documentId} onSubmit={add} />
    </section>
  )
}

function ComposerRow({ documentId, onSubmit }: { documentId: string; onSubmit: (body: string, attachments: string[]) => Promise<void> }) {
  const { me } = useAuth()
  return (
    <div className="flex items-start gap-2 pt-1" data-testid="discussion-composer">
      {me && <span className="mt-1.5 hidden sm:block"><Avatar id={me.user.id} name={me.user.name || me.user.email} /></span>}
      <CommentComposer className="min-w-0 flex-1" documentId={documentId} placeholder="Add a comment…" submitLabel="Comment" testId="discussion-new" onSubmit={onSubmit} />
    </div>
  )
}

// TES-521: the comments panel of a document (the editor's side panel, docked next to the form from xl, over it below).
// Open and resolved comments in tabs; a new thread on the whole document, or on a field or a block when it was
// started from there (`draft`); replies, edit your own, move to the Trash (yours, or any as an admin) with Undo,
// resolve and reopen. `focus` (a comment id from ?comment=, e.g. from a notification) scrolls to its thread and flashes it.
// TES-649: trashed comments are in the one Trash screen (Trash › Comments). TES-538: a person whose account is gone
// shows as "Former member" with a neutral avatar.
// feat/comment-attachments: formatting, attachments and reactions (the shared thread UI in Thread.tsx); a thread whose
// quoted text changed says so, and threads whose block was removed are listed under "Detached".
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, MessageSquare, Unlink, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { anchorState, commentKeys, commentsApi, invalidateComments, type CommentAnchor } from '@/lib/comments'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ErrorState } from '@/components/app/common'
import { EmptyState } from '@/components/app/layout'
import { CommentComposer } from './CommentComposer'
import { AnchorChip, ThreadCard } from './Thread'

type Tab = 'open' | 'resolved'

export function CommentsPanel({ documentId, anchorLabel, draft, onDraftDone, focus, onClose, onJump, doc }: {
  documentId: string
  /** A field path as people read it ("Body", "SEO › Title"). */
  anchorLabel: (field: string) => string
  /** A new thread started from a field or a block. */
  draft: CommentAnchor | null
  onDraftDone: () => void
  /** A comment to show (?comment=…). */
  focus: string | null
  onClose: () => void
  onJump: (anchor: CommentAnchor) => void
  /** The document as it is in the form now: where each anchor stands (text changed, block removed). */
  doc?: Record<string, unknown> | null
}) {
  const p = useProject()
  const qc = useQueryClient()
  const api = commentsApi(p.pid, p.ds)
  const [tab, setTab] = useState<Tab>('open')
  const q = useQuery({ queryKey: [...commentKeys.doc(p.pid, p.ds, documentId), 'all'], queryFn: () => api.threads(documentId, 'all'), refetchInterval: 30_000, refetchOnWindowFocus: true })
  const threads = q.data?.threads ?? []
  const open = threads.filter((t) => t.status === 'open')
  const resolved = threads.filter((t) => t.status === 'resolved')
  const refresh = () => invalidateComments(qc, p.pid)

  // A comment from the URL: its tab, then scroll to it and flash it once.
  const listRef = useRef<HTMLDivElement>(null)
  const focused = useRef<string | null>(null)
  useEffect(() => {
    if (!focus || focused.current === focus || !q.data) return
    const t = threads.find((x) => x.comments.some((c) => c.id === focus) || x.id === focus)
    if (!t) return
    focused.current = focus
    setTab(t.status)
    setTimeout(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-thread="${CSS.escape(t.id)}"]`)
      if (!el) return
      el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      el.setAttribute('data-highlight', '')
      setTimeout(() => el.removeAttribute('data-highlight'), 2600)
    }, 60)
  }, [focus, q.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (draft) setTab('open') }, [draft])

  const add = useMutation({
    mutationFn: (input: { body: string; anchor?: CommentAnchor | null; threadId?: string; attachments?: string[] }) => api.add({ documentId, ...input }),
    onSuccess: () => refresh(),
    onError: (e) => toastError(e),
  })
  const submitNew = async (body: string, anchor: CommentAnchor | null, attachments: string[]) => { await add.mutateAsync({ body, anchor, ...(attachments.length ? { attachments } : {}) }); if (anchor) onDraftDone() }

  const all = tab === 'open' ? open : resolved
  const status = (t: (typeof threads)[number]) => anchorState(doc, t.anchor)
  // feat/comment-attachments: threads whose block (or array item) is gone are listed apart, under "Detached".
  const list = all.filter((t) => status(t) !== 'detached')
  const detached = all.filter((t) => status(t) === 'detached')
  return (
    <aside aria-label="Comments" data-testid="comments-panel" className="absolute inset-y-0 right-0 z-20 flex w-full max-w-sm flex-col border-l bg-background shadow-lg xl:static xl:z-auto xl:w-80 xl:shrink-0 xl:shadow-none">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <MessageSquare className="size-4 text-muted-foreground" aria-hidden />
        <h2 className="flex-1 truncate text-sm font-medium">Comments</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Close comments" onClick={onClose} data-testid="comments-close"><X /></Button>
      </div>
      <div className="shrink-0 border-b px-3 py-2">
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList className="w-full">
            <TabsTrigger value="open" className="flex-1 gap-1.5" data-testid="comments-tab-open">Open{open.length > 0 && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">{open.length}</Badge>}</TabsTrigger>
            <TabsTrigger value="resolved" className="flex-1 gap-1.5" data-testid="comments-tab-resolved">Resolved{resolved.length > 0 && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">{resolved.length}</Badge>}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3" data-testid="comments-list">
        {tab === 'open' && draft && (
          <div className="space-y-2 rounded-lg border border-primary/40 bg-card p-3" data-testid="comment-draft">
            <AnchorChip anchor={draft} label={anchorLabel} />
            <CommentComposer documentId={documentId} autoFocus placeholder="Comment on this part…" submitLabel="Comment" busy={add.isPending} testId="comment-draft-composer"
              onSubmit={(body, files) => submitNew(body, draft, files)} onCancel={onDraftDone} />
          </div>
        )}
        {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-3" aria-busy="true" aria-label="Loading comments">{[0, 1].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>
          : !all.length && !(tab === 'open' && draft) ? (
            <EmptyState size="compact" icon={tab === 'open' ? MessageSquare : CheckCircle2} title={tab === 'open' ? 'No open comments' : 'No resolved comments'} data-testid="comments-empty">
              {tab === 'open' ? 'Ask a question or suggest a change below. Mention someone with @ to notify them.' : 'Threads you resolve move here.'}
            </EmptyState>
          )
          : <>
            {list.map((t) => <ThreadCard key={t.id} thread={t} documentId={documentId} anchorLabel={anchorLabel} onJump={onJump} onChanged={refresh} status={status(t)} focus={focus} />)}
            {detached.length > 0 && (
              <section className="space-y-3 pt-2" aria-label="Detached threads" data-testid="comments-detached">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Unlink className="size-3.5" aria-hidden />Detached: the part they were on was removed</h3>
                {detached.map((t) => <ThreadCard key={t.id} thread={t} documentId={documentId} anchorLabel={anchorLabel} onChanged={refresh} status="detached" focus={focus} />)}
              </section>
            )}
          </>}
      </div>
      {tab === 'open' && !q.error && (
        <div className="shrink-0 border-t p-3">
          <CommentComposer documentId={documentId} placeholder="Comment on this document…" submitLabel="Comment" busy={add.isPending && !draft} testId="comment-new" onSubmit={(body, files) => submitNew(body, null, files)} />
        </div>
      )}
    </aside>
  )
}

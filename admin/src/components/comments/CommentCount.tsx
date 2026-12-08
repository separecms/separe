// TES-521: the open comment threads of a document in a list row or a card (from CommentCountsCtx). Nothing when there
// are none, the list has no counts, or the type has no comments.
import { useMemo, type ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import { CommentCountsCtx, useCommentCountOf, useCommentCounts } from '@/lib/comments'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'

/** The counts of these documents for what is inside (a view's rows, a board column's cards). */
export function CommentCountsProvider({ typeDef, ids, children }: { typeDef: Pick<TypeDef, 'options'> | undefined; ids: string[]; children: ReactNode }) {
  const counts = useCommentCounts(typeDef, ids)
  const countOf = useMemo(() => (counts.data ? (id: string) => counts.data![id] : null), [counts.data])
  return <CommentCountsCtx.Provider value={countOf}>{children}</CommentCountsCtx.Provider>
}

export function CommentCount({ id, className }: { id: string; className?: string }) {
  const c = useCommentCountOf(id)
  if (!c?.open) return null
  const label = `${c.open} open comment thread${c.open === 1 ? '' : 's'}`
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums', className)} title={label} aria-label={label} data-testid="row-comments">
      <MessageSquare className="size-3.5" aria-hidden />{c.open}
    </span>
  )
}

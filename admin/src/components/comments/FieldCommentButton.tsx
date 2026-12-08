// TES-521: the comment button next to a field's label in the form editor: shows the open threads on that field and
// starts a new one anchored to it. Hidden until the field is hovered or focused (always on touch screens and while the
// field has threads); nothing when the document has no comments.
import { MessageSquare, MessageSquarePlus } from 'lucide-react'
import { useDocumentComments } from '@/lib/comments'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function FieldCommentButton({ path, title }: { path: string; title: string }) {
  const c = useDocumentComments()
  if (!c) return null
  const n = c.countFor(path)
  const label = n ? `${n} open comment${n === 1 ? '' : 's'} on ${title}; add one` : `Comment on ${title}`
  // A plain title, no tooltip: a tooltip opened by focus would take the Escape that closes a sheet around the field.
  return (
    <Button type="button" variant="ghost" size="sm" aria-label={label} title={label} onClick={() => c.start({ field: path })} data-testid="field-comment"
      className={cn('ml-auto h-6 gap-1 px-1.5 text-muted-foreground', !n && 'opacity-0 group-hover/field:opacity-100 group-focus-within/field:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100')}>
      {n ? <><MessageSquare className="size-3.5" /><span className="text-xs tabular-nums">{n}</span></> : <MessageSquarePlus className="size-3.5" />}
    </Button>
  )
}

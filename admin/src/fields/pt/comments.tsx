// TES-521: comment on a block of a Portable Text field. The toolbar button comments on the block the caret is in; the
// selection toolbar's button quotes the selected words (the block button: the start of the block's text). Both open the
// editor's comments panel with a new thread anchored to { field, block, text } (lib/comments.ts CommentsCtx); nothing
// shows when the document has no comments.
import { useEditor, useEditorSelector } from '@portabletext/editor'
import * as selectors from '@portabletext/editor/selectors'
import { MessageSquarePlus } from 'lucide-react'
import { useDocumentComments } from '@/lib/comments'
import { ToolbarButton } from './format'

const keyOf = (s: { context: { selection?: { focus: { path: unknown[] } } | null } }) => (s.context.selection?.focus.path[0] as { _key?: string } | undefined)?._key ?? null

export function CommentOnBlock({ field, quote, className, labelled }: { field: string; /** quote the selected words */ quote?: boolean; className?: string; /** a row with the word "Comment" (the selection card of a page) */ labelled?: boolean }) {
  const c = useDocumentComments()
  const editor = useEditor()
  const key = useEditorSelector(editor, keyOf as never) as string | null
  const text = useEditorSelector(editor, selectors.getSelectionText)
  if (!c) return null
  const start = () => {
        const blocks = (editor.getSnapshot().context.value ?? []) as { _key?: string; children?: { text?: unknown }[] }[]
        const k = key ?? blocks[0]?._key
        // The selected words, else the start of the block's text, so the thread shows which block it is about.
        const own = blocks.find((b) => b._key === k)?.children?.map((x) => (typeof x.text === 'string' ? x.text : '')).join('') ?? ''
        const words = (quote ? text : own).replace(/\s+/g, ' ').trim()
        const quoted = quote ? words.slice(0, 500) : words.length > 120 ? `${words.slice(0, 119)}…` : words
        c.start({ field, ...(k ? { block: k } : {}), ...(quoted ? { text: quoted } : {}) })
  }
  const label = quote ? 'Comment on the selection' : key ? 'Comment on this paragraph' : 'Comment on a paragraph (place the caret in it first)'
  return (
    <span data-testid={quote ? 'pt-comment-selection' : 'pt-comment-block'} className="contents">
      {labelled
        ? <button type="button" aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={start} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"><MessageSquarePlus className="size-4 text-muted-foreground" />Comment</button>
        : <ToolbarButton className={className} label={label} onClick={start}><MessageSquarePlus className="size-4" /></ToolbarButton>}
    </span>
  )
}

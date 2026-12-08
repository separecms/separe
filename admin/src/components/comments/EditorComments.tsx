// TES-521: comments in the document editor. useEditorComments keeps the panel's state in the URL (?comments, or
// ?comment=<id> to show one comment, e.g. from a notification or an email) and gives field labels and the Portable Text
// editor `start(anchor)` through CommentsCtx. CommentsButton is the header button with the open threads' count;
// EditorCommentsPanel is the side panel (docked next to the form from xl, asking the desk for room).
// feat/comment-attachments: the context also gives the editor the open threads of a block (inline markers) and of a
// field's quoted texts (highlights); `open(threadId)` opens the panel at a thread. TES-623: the panel is the one place of
// a document's comments; a link to any comment (?comment=…) opens it there.
import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { MessageSquare } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useMediaQuery } from '@/lib/hooks'
import { fieldTitle, pathSegments } from '@/lib/schema'
import { commentKeys, commentsApi, useCommentsOn, type CommentAnchor, type CommentsContextValue } from '@/lib/comments'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useDeskEditorExtra } from '@/components/structure/paneControls'
import { CommentsPanel } from './CommentsPanel'

export const COMMENTS_PARAM = 'comments'
export const COMMENT_PARAM = 'comment'

export function useEditorComments(typeDef: TypeDef, id: string, onOpen: () => void) {
  const p = useProject()
  const on = useCommentsOn(typeDef)
  const [sp, setSp] = useSearchParams()
  const focus = sp.get(COMMENT_PARAM)
  const [draft, setDraft] = useState<CommentAnchor | null>(null)
  const documentId = id.replace(/^drafts\./, '')
  const threads = useQuery({
    queryKey: [...commentKeys.doc(p.pid, p.ds, documentId), 'all'], enabled: on, refetchInterval: 30_000, refetchOnWindowFocus: true, retry: false,
    queryFn: () => commentsApi(p.pid, p.ds).threads(documentId, 'all'),
  })
  // A comment from a link (a notification, an email) opens the panel at it.
  const open = on && (sp.has(COMMENTS_PARAM) || (!!focus && !!threads.data))
  const setOpen = useCallback((v: boolean) => {
    if (v) onOpen()
    setSp((cur) => {
      const n = new URLSearchParams(cur)
      if (v) n.set(COMMENTS_PARAM, '')
      else { n.delete(COMMENTS_PARAM); n.delete(COMMENT_PARAM) }
      return n
    }, { replace: true })
  }, [setSp, onOpen])
  const openThreads = (threads.data?.threads ?? []).filter((t) => t.status === 'open')
  const openAt = useCallback((threadId?: string) => {
    onOpen()
    setSp((cur) => {
      const n = new URLSearchParams(cur)
      n.set(COMMENTS_PARAM, '')
      if (threadId) n.set(COMMENT_PARAM, threadId)
      return n
    }, { replace: true })
  }, [setSp, onOpen])
  const ctx = useMemo<CommentsContextValue | null>(() => (on ? {
    start: (anchor) => { setDraft(anchor); setOpen(true) },
    countFor: (field) => openThreads.filter((t) => t.anchor?.field === field && !t.anchor.block).length,
    open: openAt,
    forBlock: (field, key) => openThreads.filter((t) => t.anchor?.field === field && t.anchor.block === key),
    textThreads: (field) => openThreads.filter((t) => t.anchor?.field === field && !!t.anchor.block && !!t.anchor.text),
    canComment: true,
  } : null), [on, setOpen, openAt, threads.data]) // eslint-disable-line react-hooks/exhaustive-deps
  return { on, open, setOpen, draft, setDraft, focus, ctx, openCount: openThreads.length, documentId }
}

export function CommentsButton({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  const label = count ? `Comments, ${count} open` : 'Comments'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* One icon's width with or without threads (the header stays on one row in a narrow desk column); the count is a badge. */}
        <Button variant={open ? 'secondary' : 'ghost'} size="icon-sm" className="relative" aria-label={label} aria-pressed={open} onClick={onToggle} data-testid="open-comments">
          <MessageSquare />{count > 0 && <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums" data-testid="open-comments-count">{count > 99 ? '99+' : count}</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A field path as people read it: "Body", "SEO › Title". */
function anchorLabelFor(typeDef: TypeDef) {
  return (path: string) => {
    const segs = pathSegments(path).filter((s): s is string => typeof s === 'string')
    let fields = typeDef.fields
    const out: string[] = []
    for (const s of segs) {
      const f = fields?.find((x) => x.name === s)
      if (!f) break
      out.push(fieldTitle(f))
      fields = (f.fields ?? []) as typeof fields
    }
    return out.join(' › ') || path
  }
}

type PanelProps = { state: ReturnType<typeof useEditorComments>; typeDef: TypeDef; onJumpField: (path: string) => void; doc?: Record<string, unknown> | null }

/** Mounted only while open: it asks the desk for room then, and never overrides a plugin panel's room while closed. */
export function EditorCommentsPanel(props: PanelProps) {
  return props.state.open ? <OpenCommentsPanel {...props} /> : null
}

function OpenCommentsPanel({ state, typeDef, onJumpField, doc }: PanelProps) {
  const docked = useMediaQuery('(min-width: 1280px)')
  useDeskEditorExtra(docked ? 320 : 0)
  const [, setSp] = useSearchParams()
  const label = useMemo(() => anchorLabelFor(typeDef), [typeDef])
  const jump = (a: CommentAnchor) => {
    if (a.field) onJumpField(a.field)
    if (a.block) showBlock(setSp, a.block)
    if (!docked) state.setOpen(false) // over the form on narrow screens: show the part it points at
  }
  return (
    <CommentsPanel documentId={state.documentId} anchorLabel={label} draft={state.draft} onDraftDone={() => state.setDraft(null)} focus={state.focus} doc={doc}
      onClose={() => { state.setDraft(null); state.setOpen(false) }} onJump={jump} />
  )
}

/** useBlockHighlight (and array items) scroll to ?block=<key> and flash it; set it again to show the same block twice. */
function showBlock(setSp: ReturnType<typeof useSearchParams>[1], key: string) {
  // From the address bar, not the hook's last render: two updates in a row must not undo each other.
  const now = () => new URLSearchParams(window.location.search)
  setSp(() => { const n = now(); n.delete('block'); return n }, { replace: true })
  setTimeout(() => setSp(() => { const n = now(); n.set('block', key); return n }, { replace: true }), 30)
}

// TES-521: one comment thread, shared by the editor's side panel, a note's discussion and the discussion posts
// (feat/comment-attachments): its anchor, the comments with their formatted text, files and reactions, replies,
// edit your own, move to the Trash with Undo, resolve and reopen. Hovering or focusing a thread marks its anchor in
// the editor (lib/comments.ts setActiveThread), and a thread whose anchor is marked in the editor is highlighted here.
// Replies hang under the first comment (indented, a thread line, "N replies", the middle of a long thread folded), and
// Reply opens its composer at the end of them. A note's discussion uses it too; the Discussions module's thread page
// lays its numbered replies out at full width with CommentItem on its own.
import { Fragment, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Bot, CheckCircle2, ChevronDown, MessageSquareQuote, MoreHorizontal, Pencil, RotateCcw, Trash2, Unlink, UserRound, TextCursorInput } from 'lucide-react'
import { useProject } from '@/lib/project'
import { commentsApi, useCommentsApi, getActiveThread, setActiveThread, subscribeActiveThread, toEditable, type Comment, type CommentAnchor, type Thread } from '@/lib/comments'
import { fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { undoable } from '@/lib/undo'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Avatar } from '@/fields/UserInput'
import { cn } from '@/lib/utils'
import { CommentComposer } from './CommentComposer'
import { CommentMarkdown } from './CommentMarkdown'
import { AttachmentList } from './Attachments'
import { ReactionBar } from './Reactions'
import { TimeAgo } from '@/components/app/TimeAgo'

export type AnchorStatus = 'ok' | 'text-changed' | 'detached'

export function AnchorChip({ anchor, label, onJump, status = 'ok' }: { anchor: CommentAnchor; label: (field: string) => string; onJump?: () => void; status?: AnchorStatus }) {
  const text = [anchor.field && label(anchor.field), anchor.block && !anchor.text && 'a block'].filter(Boolean).join(' · ')
  const inner = (
    <>
      <MessageSquareQuote className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{text || 'This document'}</span>
        {anchor.text && <span className={cn('line-clamp-2 italic', status === 'text-changed' && 'line-through decoration-muted-foreground/60')}>“{anchor.text}”</span>}
      </span>
      {status === 'text-changed' && <Badge variant="outline" className="h-5 shrink-0 gap-1 px-1.5 text-[10px]" data-testid="comment-text-changed"><TextCursorInput className="size-3" />Text changed</Badge>}
      {status === 'detached' && <Badge variant="outline" className="h-5 shrink-0 gap-1 px-1.5 text-[10px]" data-testid="comment-detached"><Unlink className="size-3" />Removed</Badge>}
    </>
  )
  const cls = 'flex w-full items-start gap-1.5 rounded-r-md border-l-2 border-primary/50 bg-muted/50 px-2 py-1 text-left text-xs text-muted-foreground'
  return onJump && status !== 'detached'
    ? <button type="button" onClick={onJump} className={cn(cls, 'hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none')} title="Show this part of the document" data-testid="comment-anchor">{inner}</button>
    : <div className={cls} data-testid="comment-anchor">{inner}</div>
}

const useActive = () => useSyncExternalStore(subscribeActiveThread, getActiveThread)

/** Replies shown in full up to this many; more fold the middle ones behind "Show N more replies" (the first and the last two stay). */
const FOLD_AFTER = 3

export function ThreadCard({ thread, documentId, anchorLabel, onJump, onChanged, status, hideAnchor, focus, className }: {
  thread: Thread; documentId: string; anchorLabel: (f: string) => string; onJump?: (a: CommentAnchor) => void; onChanged: () => Promise<unknown>
  /** Where its anchor stands in the document now. */
  status?: AnchorStatus; hideAnchor?: boolean
  /** A comment to show (?comment=…): when it is a folded reply, the thread opens unfolded. */
  focus?: string | null; className?: string
}) {
  const p = useProject()
  const api = commentsApi(p.pid, p.ds)
  const [replying, setReplying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const firstUnfolded = useRef<HTMLLIElement>(null)
  const active = useActive() === thread.id
  const resolved = thread.status === 'resolved'
  // The first comment, then its replies indented under it; more than three replies show the first, "Show N more
  // replies" and the last two.
  const [root, ...replies] = thread.comments
  const folded = replies.length > FOLD_AFTER ? replies.slice(1, -2) : []
  const fold = folded.length > 0 && !expanded && !folded.some((c) => c.id === focus)
  const shown = fold ? [replies[0], ...replies.slice(-2)] : replies
  const unfold = () => {
    setExpanded(true)
    // The button goes away: keyboard focus moves on to the first reply it showed.
    requestAnimationFrame(() => firstUnfolded.current?.focus({ preventScroll: true }))
  }
  const composing = replying && !resolved
  const countId = useId()
  const toggle = async () => {
    setBusy(true)
    try {
      await api.resolve(thread.id, !resolved)
      undoable(resolved ? 'Thread reopened' : 'Thread resolved', { undone: resolved ? 'Thread resolved again' : 'Thread reopened', undo: async () => { await api.resolve(thread.id, resolved); await onChanged() } }) // TES-787
      await onChanged()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const reply = async (body: string, attachments: string[]) => {
    try { await api.add({ documentId, body, threadId: thread.id, ...(attachments.length ? { attachments } : {}) }); setReplying(false); await onChanged() } catch (e) { toastError(e); throw e }
  }
  const mark = (on: boolean) => { if (thread.anchor && !resolved) setActiveThread(on ? thread.id : null) }
  return (
    <article data-testid="comment-thread" data-thread={thread.id} data-status={thread.status} data-active={active || undefined} aria-label={`Comment thread by ${root?.author.name ?? 'someone'}`}
      onMouseEnter={() => mark(true)} onMouseLeave={() => mark(false)} onFocus={() => mark(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) mark(false) }}
      className={cn('space-y-3 rounded-lg border bg-card p-3 transition-shadow data-[highlight]:ring-3 data-[highlight]:ring-primary/40', active && 'ring-2 ring-primary/40', className)}>
      {thread.anchor && !hideAnchor && <AnchorChip anchor={thread.anchor} label={anchorLabel} status={status} onJump={onJump ? () => onJump(thread.anchor!) : undefined} />}
      {root && <CommentItem comment={root} onChanged={onChanged} />}
      {(replies.length > 0 || composing) && (
        // The thread line runs down from the middle of the first comment's avatar (24px wide: 11px in, then the 1px line).
        <div className="ml-[11px] space-y-2 border-l border-border pl-2.5 sm:pl-3.5" data-testid="comment-replies">
          {replies.length > 0 && <>
            <p id={countId} className="text-xs font-medium text-muted-foreground" data-testid="comment-reply-count">{replies.length} {replies.length === 1 ? 'reply' : 'replies'}</p>
            <ol className="space-y-2.5" aria-labelledby={countId}>
              {shown.map((c, i) => {
                const first = !fold && c.id === folded[0]?.id
                return (
                  <Fragment key={c.id}>
                    {fold && i === 1 && (
                      <li>
                        <Button variant="ghost" size="sm" className="-ml-2 h-7 px-2 text-xs text-muted-foreground" onClick={unfold} aria-expanded={false} data-testid="comment-show-replies">
                          <ChevronDown />Show {folded.length} more {folded.length === 1 ? 'reply' : 'replies'}
                        </Button>
                      </li>
                    )}
                    <li ref={first ? firstUnfolded : undefined} tabIndex={first ? -1 : undefined} className={cn(first && 'rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50')}>
                      <CommentItem comment={c} onChanged={onChanged} reply />
                    </li>
                  </Fragment>
                )
              })}
            </ol>
          </>}
          {composing && <CommentComposer documentId={documentId} autoFocus placeholder="Reply…" submitLabel="Reply" busy={busy} testId="comment-reply-composer" onSubmit={reply} onCancel={() => setReplying(false)} />}
        </div>
      )}
      {resolved && thread.resolved && <p className="text-xs text-muted-foreground">Resolved by {thread.resolved.by.name} <TimeAgo date={thread.resolved.at} /></p>}
      {!composing && (
        <div className="flex flex-wrap items-center gap-1">
          {!resolved && <Button variant="ghost" size="sm" onClick={() => setReplying(true)} data-testid="comment-reply">Reply</Button>}
          <div className="flex-1" />
          <Button variant="ghost" size="sm" onClick={toggle} disabled={busy} data-testid={resolved ? 'comment-reopen' : 'comment-resolve'}>
            {resolved ? <><RotateCcw />Reopen</> : <><CheckCircle2 />Resolve</>}
          </Button>
        </div>
      )}
    </article>
  )
}

export function CommentItem({ comment, onChanged, label, actions, reply, bodyClassName }: { comment: Comment; onChanged: () => Promise<unknown>
  /** TES-585: shown after the time (a discussion reply's "#2", an "Answer" badge). */ label?: ReactNode
  /** TES-585: more menu items (a discussion's "Mark as answer"). */ actions?: ReactNode
  /** A reply under a thread's first comment: a smaller avatar. */ reply?: boolean
  /** The text's classes: a discussion's posts cap its line length (READING_MEASURE) in a wide page. */ bodyClassName?: string }) {
  const api = useCommentsApi()
  const [editing, setEditing] = useState(false)
  const [reacting, setReacting] = useState(false)
  const names = useMemo(() => new Map(comment.mentions.map((m) => [m.id, m.name])), [comment.mentions])
  if (comment.trashed) return <p className="text-sm text-muted-foreground italic" data-testid="comment-trashed">This comment is in the Trash.</p>
  const trashIt = async () => {
    try {
      await api.trash(comment.id)
      undoable('Comment moved to the Trash', { undone: 'Comment restored', undo: async () => { await api.restore(comment.id); await onChanged() } }) // TES-787
      await onChanged()
    } catch (e) { toastError(e) }
  }
  const save = async (body: string, attachments: string[]) => {
    try { await api.edit(comment.id, body, attachments); setEditing(false); await onChanged() } catch (e) { toastError(e); throw e }
  }
  const react = async (emoji: string, on: boolean) => {
    setReacting(true)
    try { await api.react(comment.id, emoji, on); await onChanged() } catch (e) { toastError(e) } finally { setReacting(false) }
  }
  const editable = editing ? toEditable(comment.body, names) : null
  return (
    <div className="space-y-1.5" data-testid="comment" data-comment={comment.id}>
      <div className="flex items-start gap-2">
        <AuthorAvatar author={comment.author} small={reply} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
            <span className="font-medium">{comment.author.name}</span>
            <TimeAgo date={comment.createdAt} className="text-xs text-muted-foreground" />
            {comment.editedAt && <span className="text-xs text-muted-foreground" title={`Edited ${fullDate(comment.editedAt)}`}>(edited)</span>}
            {label}
          </p>
          {comment.author.agent && <p className="flex items-center gap-1 text-xs text-muted-foreground"><Bot className="size-3" aria-hidden />via {comment.author.agent.label}</p>}
        </div>
        {(comment.can.edit || comment.can.trash || !!actions) && !editing && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="-mt-1 -mr-1" aria-label="Comment actions" data-testid="comment-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {comment.can.edit && <DropdownMenuItem onSelect={() => setEditing(true)} data-testid="comment-edit"><Pencil />Edit</DropdownMenuItem>}
              {actions}
              {comment.can.trash && <DropdownMenuItem onSelect={() => void trashIt()} data-testid="comment-trash"><Trash2 />Move to Trash</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {editing && editable
        ? <CommentComposer documentId={comment.documentId} autoFocus initial={editable.text} initialMentions={editable.mentions} initialAttachments={comment.attachments ?? []} placeholder="Edit your comment" submitLabel="Save" testId="comment-edit-composer" onSubmit={save} onCancel={() => setEditing(false)} />
        : <>
            {comment.body && <CommentBody comment={comment} className={bodyClassName} />}
            <AttachmentList attachments={comment.attachments ?? []} />
            <ReactionBar reactions={comment.reactions ?? []} canReact={!!comment.can.react} onToggle={react} busy={reacting} />
          </>}
    </div>
  )
}

/** A person's initials avatar; a former member's (the account is gone) a neutral one. */
export function AuthorAvatar({ author, small }: { author: Comment['author']; small?: boolean }) {
  if (author.former) return <span aria-hidden className={cn('flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground', small && 'size-5')} data-testid="comment-former-avatar"><UserRound className={small ? 'size-3' : 'size-3.5'} /></span>
  return <Avatar id={author.id} name={author.name} className={small ? 'size-5 text-[8px]' : undefined} />
}

/** The comment's text: its Markdown subset with mentions (CommentMarkdown). */
export function CommentBody({ comment, className }: { comment: Pick<Comment, 'body' | 'mentions'>; className?: string }) {
  return <CommentMarkdown body={comment.body} mentions={comment.mentions} className={className} />
}

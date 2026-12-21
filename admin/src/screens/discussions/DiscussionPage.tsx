// TES-585: one discussion (Work › Discussions › a thread). The title and the first post, then the replies numbered #1,
// #2, … with the shared comment components (formatting, mentions, files, reactions, edit your own, the Trash), and the
// reply composer at the end. The right column (below on phones): the category, the followers with Follow / Unfollow,
// Pinned and Locked for project admins, Move to Trash and the history of changes. Opening it marks it read; a post in
// the URL (?post=…, from the bell or an email) is scrolled to and highlighted.
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, CircleOff, History, Lock, MessagesSquare, Pencil, Pin, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { undoable } from '@/lib/undo'
import { discussionKeys, discussionsApi, invalidateDiscussions, useDiscussion, useDiscussionCategories, type DiscussionView, type PostView } from '@/lib/discussions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ErrorState } from '@/components/app/common'
import { EmptyState, Page, READING_MEASURE } from '@/components/app/layout'
import { CommentItem } from '@/components/comments/Thread'
import { CommentComposer } from '@/components/comments/CommentComposer'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { CategoryBadge, DiscussionApi, StateIcons } from './parts'
import { FollowersSection } from '@/components/app/FollowersSection' // TES-824
import { TimeAgo } from '@/components/app/TimeAgo'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { BackLink } from '@/components/app/detail-page'
import { ToneBadge } from '@/components/app/ToneBadge'

const NONE = '__none'
/** 2026-12-21: the page is as wide as the Discussions list; the side column sits at its right edge, the posts' text keeps READING_MEASURE. */
const SIDE_GRID = 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]'

export function DiscussionPage() {
  const p = useProject()
  const { id = '' } = useParams()
  const q = useDiscussion(id)
  const back = p.to('discussions')
  useAssistantLocation({ screen: 'discussion', label: 'Discussions › Discussion', params: { discussion: id, title: q.data?.title } })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <Page>
        <BackToDiscussions to={back} />
        {missing
          ? <EmptyState variant="card" icon={MessagesSquare} title="This discussion is not here" data-testid="discussion-missing" action={<Button asChild variant="outline"><Link to={back}>All discussions</Link></Button>}>It was moved to the Trash or deleted.</EmptyState>
          : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </Page>
    )
  }
  if (!q.data) {
    return (
      <Page aria-busy="true" aria-label="Loading the discussion">
        <BackToDiscussions to={back} />
        <Skeleton className="h-8 w-2/3" />
        <div className={SIDE_GRID}><div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-lg" />)}</div><Skeleton className="h-48 rounded-lg" /></div>
      </Page>
    )
  }
  return <DiscussionApi pid={p.pid} ds={p.ds}><Thread d={q.data} /></DiscussionApi>
}

const BackToDiscussions = ({ to }: { to: string }) => <BackLink to={to} testId="discussion-back">Discussions</BackLink>

function Thread({ d }: { d: DiscussionView }) {
  const p = useProject()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const refresh = () => invalidateDiscussions(qc, p.pid)
  const api = discussionsApi(p.pid)
  const [first, ...replies] = d.posts
  const listRef = useRef<HTMLDivElement>(null)

  // Mark it read when it opens and whenever a newer post arrives while it is open.
  const last = d.posts.at(-1)?.id
  const marked = useRef<string | null>(null)
  useEffect(() => {
    if (!last || marked.current === last || d.trashed) return
    marked.current = last
    void api.read(d.id).then(() => Promise.all([qc.invalidateQueries({ queryKey: discussionKeys.unread(p.pid) }), qc.invalidateQueries({ queryKey: ['discussions', p.pid, 'list'] }), qc.invalidateQueries({ queryKey: ['inbox', p.pid] })]), () => undefined)
  }, [d.id, last]) // eslint-disable-line react-hooks/exhaustive-deps

  // A post from the URL: scroll to it and flash it once.
  const focus = params.get('post')
  const focused = useRef<string | null>(null)
  useEffect(() => { if (focus && focused.current !== focus) { focused.current = focus; setTimeout(() => flash(listRef.current, focus), 80) } }, [focus])

  const reply = async (body: string, attachments: string[]) => {
    try { await api.reply(d.id, body, attachments); await refresh() } catch (e) { toastError(e); throw e }
  }
  const setAnswer = async (post: PostView | null) => {
    try {
      await api.update(d.id, { answerId: post?.id ?? null })
      toast.success(post ? `Reply #${post.number} marked as the answer` : 'Answer taken back')
      await refresh()
    } catch (e) { toastError(e) }
  }
  return (
    <Page data-testid="discussion-page" data-discussion={d.id}>
      <BackToDiscussions to={p.to('discussions')} />
      <Title d={d} onChanged={refresh} />
      {d.answered && (
        <button type="button" onClick={() => flash(listRef.current, d.answered!.postId)} data-testid="discussion-answered-link"
          className="flex w-full items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-left text-sm text-emerald-800 outline-none hover:bg-emerald-500/15 focus-visible:ring-3 focus-visible:ring-ring/50 dark:text-emerald-300">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden />Answered in #{d.answered.number}<span className="text-xs opacity-80">by {d.answered.by.name}, {ago(d.answered.at)}</span>
        </button>
      )}
      <div className={SIDE_GRID}>
        <div className="min-w-0 space-y-4" ref={listRef}>
          {first && <article className="rounded-lg border bg-card p-4 transition-shadow data-[highlight]:ring-3 data-[highlight]:ring-primary/40" data-post={first.id} data-testid="discussion-first-post" aria-label="First post"><CommentItem comment={first} onChanged={refresh} bodyClassName={READING_MEASURE} /></article>}
          <h2 className="text-sm font-semibold text-muted-foreground" data-testid="discussion-reply-count">{replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet'}</h2>
          {!!replies.length && (
            <ol className="space-y-3" aria-label="Replies">
              {replies.map((r) => (
                <li key={r.id} id={`post-${r.id}`} data-post={r.id} data-testid="discussion-reply" data-number={r.number} data-answer={r.answer ? 'true' : 'false'}
                  className={cn('rounded-lg border bg-card p-4 transition-shadow data-[highlight]:ring-3 data-[highlight]:ring-primary/40', r.answer && 'border-emerald-500/40')}>
                  <CommentItem comment={r} onChanged={refresh} bodyClassName={READING_MEASURE}
                    label={<>
                      <a href={`#post-${r.id}`} className="text-xs font-medium text-muted-foreground tabular-nums hover:underline" data-testid="discussion-reply-number" onClick={(e) => { e.preventDefault(); flash(listRef.current, r.id) }}>#{r.number}</a>
                      {r.answer && <ToneBadge tone="ok" className="h-5 gap-1 px-1.5 text-[10px]" data-testid="discussion-answer-badge"><CheckCircle2 className="size-3" />Answer</ToneBadge>}
                    </>}
                    actions={d.can.answer && !r.trashed ? (r.answer
                      ? <DropdownMenuItem onSelect={() => void setAnswer(null)} data-testid="discussion-unmark-answer"><CircleOff />Unmark answer</DropdownMenuItem>
                      : <DropdownMenuItem onSelect={() => void setAnswer(r)} data-testid="discussion-mark-answer"><CheckCircle2 />Mark as answer</DropdownMenuItem>) : undefined} />
                </li>
              ))}
            </ol>
          )}
          {d.can.reply
            ? <section className="space-y-2 border-t pt-4" aria-label="Reply">
                {d.locked && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="size-3.5" aria-hidden />Locked: only project admins can reply.</p>}
                <CommentComposer documentId={d.id} placeholder="Write a reply… Mention people with @" submitLabel="Reply" testId="discussion-reply-composer" onSubmit={reply} />
              </section>
            : !d.trashed && <p className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground" data-testid="discussion-locked-note">
                {d.locked ? <><Lock className="size-4 shrink-0" aria-hidden />This discussion is locked: it takes no new replies.</> : 'You can read this discussion but not reply.'}
              </p>}
        </div>
        <Aside d={d} onChanged={refresh} />
      </div>
    </Page>
  )
}

function flash(root: HTMLElement | null, postId: string) {
  const el = root?.querySelector<HTMLElement>(`[data-post="${CSS.escape(postId)}"]`)
  if (!el) return
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  el.setAttribute('data-highlight', '')
  setTimeout(() => el.removeAttribute('data-highlight'), 2600)
}

function Title({ d, onChanged }: { d: DiscussionView; onChanged: () => Promise<unknown> }) {
  const p = useProject()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(d.title)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const t = value.trim()
    if (!t || t === d.title) { setEditing(false); return }
    setBusy(true)
    try { await discussionsApi(p.pid).update(d.id, { title: t }); await onChanged(); setEditing(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <header className="space-y-2">
      {editing ? (
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <Label htmlFor="discussion-title-input" className="sr-only">Title</Label>
          <Input id="discussion-title-input" value={value} maxLength={200} autoFocus onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setEditing(false); setValue(d.title) } }} className="text-base font-semibold" data-testid="discussion-title-input" />
          <div className="flex gap-2"><Button type="submit" disabled={busy || !value.trim()}>Save</Button><Button type="button" variant="ghost" onClick={() => { setEditing(false); setValue(d.title) }}>Cancel</Button></div>
        </form>
      ) : (
        <div className="flex min-w-0 items-start gap-2">
          <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]" data-testid="discussion-title">{d.title}</h1>
          {d.can.edit && <Button variant="ghost" size="icon-sm" aria-label="Rename the discussion" onClick={() => { setValue(d.title); setEditing(true) }} data-testid="discussion-rename"><Pencil /></Button>}
        </div>
      )}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <StateIcons d={d} />
        <CategoryBadge category={d.category} />
        <span>Started by <span className="font-medium text-foreground">{d.author.name}</span></span>
        <TimeAgo date={d.createdAt} />
      </p>
    </header>
  )
}

function Aside({ d, onChanged }: { d: DiscussionView; onChanged: () => Promise<unknown> }) {
  const p = useProject()
  const navigate = useNavigate()
  const cats = useDiscussionCategories()
  const api = discussionsApi(p.pid)
  const [busy, setBusy] = useState<string | null>(null)
  const [history, setHistory] = useState(false)
  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key)
    try { await fn(); await onChanged(); if (done) toast.success(done) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const trash = async () => {
    setBusy('trash')
    try {
      await api.trash(d.id)
      undoable('Discussion moved to the Trash', { description: d.title || undefined, undone: 'Discussion restored', undo: async () => { await api.restore(d.id, p.ds); await onChanged(); navigate(p.to('discussions', d.id)) } }) // TES-787
      await onChanged()
      navigate(p.to('discussions'))
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <aside className="space-y-5 lg:border-l lg:pl-6" aria-label="About this discussion" data-testid="discussion-aside">
      <section className="space-y-1.5">
        <h2 className="text-xs font-medium text-muted-foreground">Category</h2>
        {d.can.edit && !!cats.data?.length
          ? (
            <Select value={d.category?.id ?? NONE} onValueChange={(v) => void run('category', () => api.update(d.id, { categoryId: v === NONE ? null : v }), 'Category changed')} disabled={busy === 'category'}>
              <SelectTrigger size="sm" className="w-full" aria-label="Category" data-testid="discussion-category-select"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>No category</SelectItem>
                {cats.data.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )
          : d.category ? <CategoryBadge category={d.category} /> : <p className="text-sm text-muted-foreground">None</p>}
      </section>
      <FollowersSection people={d.followers} following={!!d.following} canFollow={d.can.follow} busy={busy === 'follow'}
        onFollow={(f) => void run('follow', () => api.follow(d.id, f), f ? 'You follow it: replies notify you' : 'You no longer follow it')}
        empty="Nobody follows it." hint="Followers hear about every reply. You follow what you start or reply to."
        testIds={{ section: 'discussion-followers', follow: 'discussion-follow', unfollow: 'discussion-unfollow' }} />
      {d.can.moderate && (
        <section className="space-y-3" aria-label="Moderation">
          <h2 className="text-xs font-medium text-muted-foreground">Moderation</h2>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="discussion-pinned" className="flex items-center gap-2 font-normal"><Pin className="size-4 text-muted-foreground" aria-hidden />Pinned to top</Label>
            <Switch id="discussion-pinned" checked={!!d.pinned} disabled={busy === 'pin'} data-testid="discussion-pin" onCheckedChange={(v) => void run('pin', () => api.update(d.id, { pinned: v }), v ? 'Pinned to the top' : 'Unpinned')} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="discussion-locked" className="flex items-center gap-2 font-normal"><Lock className="size-4 text-muted-foreground" aria-hidden />Locked</Label>
            <Switch id="discussion-locked" checked={!!d.locked} disabled={busy === 'lock'} data-testid="discussion-lock" onCheckedChange={(v) => void run('lock', () => api.update(d.id, { locked: v }), v ? 'Locked: no new replies' : 'Unlocked')} />
          </div>
        </section>
      )}
      <section className="space-y-1 border-t pt-3">
        <Button variant="ghost" size="sm" className="-mx-2 w-[calc(100%+1rem)] justify-start px-2" onClick={() => setHistory(true)} data-testid="discussion-history"><History />History of changes</Button>
        {d.can.trash && <Button variant="ghost" size="sm" className="-mx-2 w-[calc(100%+1rem)] justify-start px-2 text-destructive hover:text-destructive" disabled={busy === 'trash'} onClick={() => void trash()} data-testid="discussion-trash"><Trash2 />Move to Trash</Button>}
      </section>
      <HistorySheet id={d.id} open={history} onOpenChange={setHistory} />
    </aside>
  )
}

function HistorySheet({ id, open, onOpenChange }: { id: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const q = useQuery({ queryKey: discussionKeys.history(p.pid, id), enabled: open, retry: false, queryFn: () => discussionsApi(p.pid).history(id) })
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md" data-testid="discussion-history-sheet">
        <SheetHeader>
          <SheetTitle>History of changes</SheetTitle>
          <SheetDescription>Who started, replied, edited and moderated this discussion.</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
            : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the history">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
            : !q.data.length ? <EmptyState size="compact" icon={History} title="Nothing recorded">The activity log keeps this history; it may be off for content.</EmptyState>
            : (
              <ol className="space-y-3 border-l pl-4" data-testid="discussion-history-list">
                {q.data.map((e) => (
                  <li key={e.id} className="space-y-0.5">
                    <p className="text-sm"><span className="font-medium">{e.actor || 'Someone'}</span> {lower(e.summary)}</p>
                    <TimeAgo date={e.at} className="text-xs text-muted-foreground" />
                  </li>
                ))}
              </ol>
            )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : '')

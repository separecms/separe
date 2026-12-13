// TES-585: Work › Discussions, the project's forum (docs/guides/discussions.md). The list: pinned discussions first,
// then newest activity; filters (Unread, Mine, Following, Answered, Unanswered, Waiting for me) with counts, a category
// and a search over titles and posts. "New discussion" (also ⌘K, ?new=1) opens the composer; admins manage categories.
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Clock, Inbox, MessageSquare, Plus, Tags } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { toastError } from '@/lib/toast'
import { DISCUSSION_FILTERS, FILTER_LABELS, discussionsApi, invalidateDiscussions, useDiscussionCategories, useDiscussions, type DiscussionFilter, type DiscussionSummary } from '@/lib/discussions'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { EmptyState, Page, PageHeader, Toolbar } from '@/components/app/layout'
import { CommentComposer } from '@/components/comments/CommentComposer'
import { Avatar } from '@/fields/UserInput'
import { cn } from '@/lib/utils'
import { CategoriesDialog } from './Categories'
import { CategoryBadge, DiscussionApi, People, StateIcons } from './parts'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SearchField } from '@/components/app/SearchField'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776

const NONE = '__none'
const ANY = '__any'

export function DiscussionsPage() {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  const filter = (DISCUSSION_FILTERS as readonly string[]).includes(params.get('filter') ?? '') ? params.get('filter') as DiscussionFilter : 'all'
  const category = params.get('category') ?? ''
  const [search, setSearch] = useState(params.get('q') ?? '')
  const q = useDebounced(search.trim(), 300)
  const set = (k: string, v: string) => setParams((cur) => { const n = new URLSearchParams(cur); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  useEffect(() => { if ((params.get('q') ?? '') !== q) set('q', q) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = useDiscussions({ filter, category, q })
  const cats = useDiscussionCategories()
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const creating = params.get('new') === '1'
  const canWrite = p.can('discussions:write')
  const admin = p.can('admin')
  const counts = list.data?.counts
  // TES-825: a view with nothing in it is no choice: All, the chosen view and the views with discussions show.
  const views = DISCUSSION_FILTERS.filter((f) => f === 'all' || f === filter || !counts || counts[f] > 0)
  const filtered = filter !== 'all' || !!category || !!q
  const rows = list.data?.discussions ?? []
  useAssistantLocation({ screen: 'discussions', label: 'Discussions', params: { shown: list.data ? rows.length : undefined } }) // filter, category and search are in the URL
  return (
    <DiscussionApi pid={p.pid} ds={p.ds}>
      <Page data-testid="discussions-page">
        <PageHeader title="Discussions" description="Announcements, questions and ideas for everyone on this project. Only members see them."
          actions={<>
            {admin && <Button variant="outline" onClick={() => setCategoriesOpen(true)} data-testid="discussion-categories"><Tags />Categories</Button>}
            {canWrite && <Button onClick={() => set('new', '1')} data-testid="discussion-new"><Plus />New discussion</Button>}
          </>} />
        {/* Two rows: what to show (chips from 1024 px, a select below; only the views with discussions), then search and the category. */}
        <div className="space-y-3">
          {views.length > 1 && <div className="-mx-1 hidden overflow-x-auto px-1 pb-1 [scrollbar-width:thin] lg:block">
            <ToggleGroup type="single" variant="outline" size="sm" value={filter} onValueChange={(v) => { if (v) set('filter', v === 'all' ? '' : v) }} aria-label="Show" data-testid="discussion-filter">
              {views.map((f) => (
                <ToggleGroupItem key={f} value={f} className="gap-1.5 px-2.5 whitespace-nowrap" data-testid={`discussion-filter-${f}`}>
                  {f === 'waiting' && <Clock className="size-3.5" aria-hidden />}{FILTER_LABELS[f]}
                  {counts && <span className="text-xs text-muted-foreground tabular-nums">{counts[f]}</span>}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>}
          <Toolbar label="Filters">
          <SearchField className="w-full sm:w-72" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search titles and posts" aria-label="Search discussions" inputClassName="h-8" data-testid="discussion-search" />
          <Select value={filter} onValueChange={(v) => set('filter', v === 'all' ? '' : v)}>
            <SelectTrigger size="sm" className="min-w-0 flex-1 sm:w-44 sm:flex-none lg:hidden" aria-label="Show" data-testid="discussion-filter-select"><SelectValue /></SelectTrigger>
            <SelectContent>{views.map((f) => <SelectItem key={f} value={f}>{FILTER_LABELS[f]}{counts ? ` (${counts[f]})` : ''}</SelectItem>)}</SelectContent>
          </Select>
          {!!cats.data?.length && (
            <Select value={category || ANY} onValueChange={(v) => set('category', v === ANY ? '' : v)}>
              <SelectTrigger size="sm" className="min-w-0 flex-1 sm:w-44 sm:flex-none" aria-label="Category" data-testid="discussion-category-filter"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>All categories</SelectItem>
                {cats.data.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                <SelectItem value="none">No category</SelectItem>
              </SelectContent>
            </Select>
          )}
          </Toolbar>
        </div>
        {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
          : !list.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading discussions">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>
          : !rows.length ? (
            <EmptyState variant="card" icon={filter === 'waiting' ? Inbox : MessageSquare} data-testid="discussions-empty"
              title={filtered ? (filter === 'waiting' ? 'Nothing waits for you' : 'No discussion matches') : 'No discussions yet'}
              action={!filtered && canWrite ? <Button onClick={() => set('new', '1')}><Plus />New discussion</Button> : filtered ? <Button variant="outline" onClick={() => { setSearch(''); setParams({}, { replace: true }) }}>Show all</Button> : undefined}>
              {filter === 'waiting' ? 'Discussions where someone mentioned you, or answered one you started, show here.' : filtered ? 'Try another filter or search.' : 'Start one to share news, ask a question or collect ideas. Mention people with @ to notify them.'}
            </EmptyState>
          ) : (
            <ul className="divide-y overflow-hidden rounded-lg border bg-card" data-testid="discussion-list">
              {rows.map((d) => <Row key={d.id} d={d} />)}
            </ul>
          )}
        {creating && <NewDiscussionDialog onClose={() => set('new', '')} defaultCategory={category && category !== 'none' ? category : ''} />}
        <CategoriesDialog open={categoriesOpen} onOpenChange={setCategoriesOpen} />
      </Page>
    </DiscussionApi>
  )
}

function Row({ d }: { d: DiscussionSummary }) {
  const p = useProject()
  return (
    <li className={cn('relative flex items-start gap-3 px-3 py-3 hover:bg-accent/40 focus-within:bg-accent/40 sm:px-4', d.pinned && 'bg-primary/[0.03]')} data-testid="discussion-row" data-discussion={d.id} data-unread={d.unread ? 'true' : 'false'}>
      <span className="mt-0.5 hidden sm:block"><Avatar id={d.author.id} name={d.author.name} className="size-8 text-xs" /></span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <StateIcons d={d} />
          <Link to={p.to('discussions', d.id)} className={cn('min-w-0 text-sm [overflow-wrap:anywhere] outline-none after:absolute after:inset-0 focus-visible:underline', d.unread ? 'font-semibold' : 'font-medium')} data-testid="discussion-link">
            {d.title}
          </Link>
          {d.unread && <Badge className="h-5 px-1.5 text-[10px]" data-testid="discussion-unread">New</Badge>}
          <CategoryBadge category={d.category} />
        </div>
        {d.waiting
          ? <p className="line-clamp-1 text-sm text-muted-foreground"><span className="font-medium text-foreground">{d.waiting.author.name}</span> {d.waiting.reason === 'mention' ? 'mentioned you' : 'answered'}: {d.waiting.excerpt}</p>
          : d.excerpt && <p className="line-clamp-1 text-sm text-muted-foreground">{d.excerpt}</p>}
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{d.author.name}</span>
          <span aria-hidden>·</span>
          <TimeAgo date={d.lastActivityAt} prefix="Active " />
          <span aria-hidden>·</span>
          <span data-testid="discussion-replies">{d.replies} {d.replies === 1 ? 'reply' : 'replies'}</span>
        </p>
      </div>
      <People people={d.participants} total={d.participantCount} label="Participants" className="relative z-10 mt-1 hidden sm:flex" />
    </li>
  )
}

/** The new-discussion composer: title, category and the first post (the shared comment composer: mentions, files, formatting). */
export function NewDiscussionDialog({ onClose, defaultCategory = '' }: { onClose: () => void; defaultCategory?: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const cats = useDiscussionCategories()
  const [title, setTitle] = useState('')
  const [categoryId, setCategoryId] = useState(defaultCategory)
  const [titleError, setTitleError] = useState(false)
  const submit = async (body: string, attachments: string[]) => {
    if (!title.trim()) { setTitleError(true); document.getElementById('new-discussion-title')?.focus(); throw new Error('title') }
    try {
      const d = await discussionsApi(p.pid).start({ title: title.trim(), body, categoryId: categoryId || null, ...(attachments.length ? { attachments } : {}) })
      await invalidateDiscussions(qc, p.pid)
      onClose()
      navigate(p.to('discussions', d.id))
    } catch (e) { toastError(e); throw e }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-2xl" data-testid="new-discussion-dialog" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>New discussion</DialogTitle>
          <DialogDescription>Everyone on the project can read it. You follow it, so you hear about replies.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
            <div className="space-y-1.5">
              <Label htmlFor="new-discussion-title">Title</Label>
              <Input id="new-discussion-title" value={title} maxLength={200} autoFocus aria-invalid={titleError || undefined} aria-describedby={titleError ? 'new-discussion-title-error' : undefined}
                onChange={(e) => { setTitle(e.target.value); setTitleError(false) }} placeholder="What is it about?" data-testid="new-discussion-title" />
              {titleError && <p id="new-discussion-title-error" className="text-xs text-destructive">Give the discussion a title.</p>}
            </div>
            {!!cats.data?.length && (
              <div className="space-y-1.5">
                <Label htmlFor="new-discussion-category">Category</Label>
                <Select value={categoryId || NONE} onValueChange={(v) => setCategoryId(v === NONE ? '' : v)}>
                  <SelectTrigger id="new-discussion-category" className="w-full" data-testid="new-discussion-category"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>No category</SelectItem>
                    {cats.data.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <CommentComposer documentId="new" placeholder="Write the first post… Mention people with @" submitLabel="Start discussion" testId="new-discussion-composer" onSubmit={submit} onCancel={onClose} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

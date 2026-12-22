// TES-771: the one Inbox of a person in a project.
//   Needs you   what waits for them: tasks they may decide, comment threads waiting for their answer, and direct asks
//               (review requests, agent questions, mentions) until they open them. TES-879: its count is the one
//               number of the Inbox (src/inbox/service.ts inboxCounts), on this tab, the bell and the dashboard
//   Updates     what happened that concerns them: mentions, replies, review requests, agent questions, failed
//               automation runs, saved view matches, notes they follow; unread rows are bold, with no number
//   My work     what they started and is still in flight: drafts, scheduled publishes, agent runs, what they asked others
//   All tasks   TES-879: every task of the project, by view (screens/inbox/InboxTasks; it was the Tasks screen)
// Each item can be snoozed (it leaves the list until then) and an update marked done. Show: open, snoozed, done.
// The search and the kind filter are in the URL (ListHeader). The same lists for agents: list_inbox, update_inbox.
import { useMemo } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlarmClock, BookOpen, CalendarClock, CheckCheck, FilePen, Inbox, ListChecks, Send, Settings2, Sparkles } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { inboxApi, inboxKeys, refreshInbox, useInboxCounts, usePoll, type InboxItem, type InboxPageTab, type InboxView, type MyItem } from '@/lib/inbox'
import { fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { PageTabs } from '@/components/app/PageTabs'
import { TimeAgo } from '@/components/app/TimeAgo'
import { EmptyState, ErrorState, NoMatches, Page, PageHeader, SectionCard } from '@/components/app/common'
import { ListHeader, useListUrlState, type ListViewSpec } from '@/components/app/list-header'
import { InboxRows, itemHref, itemKindLabel } from '@/components/inbox/InboxRows'
import { InboxTasks } from './InboxTasks' // TES-879

const VIEWS: { id: InboxView; label: string }[] = [{ id: 'open', label: 'Open' }, { id: 'snoozed', label: 'Snoozed' }, { id: 'done', label: 'Done' }]

export function InboxPage() {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  const { taskId } = useParams()
  const navigate = useNavigate()
  const asked = params.get('tab')
  // On an automation task's address (/inbox/tasks/:taskId) a tab swap leaves the address too.
  const pickTab = (v: string) => { if (taskId) navigate(`${p.to('inbox')}${v === 'needs' ? '' : `?tab=${v}`}`, { replace: true }); else setParams(v === 'needs' ? {} : { tab: v }, { replace: true }) }
  const tab: InboxPageTab = taskId || asked === 'tasks' ? 'tasks' : asked === 'updates' || asked === 'mine' ? asked : 'needs'
  const counts = useInboxCounts(p.pid)
  return (
    <Page data-testid="inbox-page" outerClassName="[scrollbar-gutter:stable]">
      <PageHeader title="Inbox"
        description="What needs you, what happened that concerns you, the work you started and every task of the project. Snooze what can wait; mark updates done."
        actions={<>
          <Button variant="ghost" size="sm" asChild><Link to="/account/notifications"><Settings2 />Email settings</Link></Button>
          <Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug('manual/inbox.md')}`}><BookOpen />Guide</Link></Button>
        </>} />
      {/* A tab swap starts from a clean URL (an automation task's address too): each tab's filters are its own. */}
      <PageTabs label="Inbox" testIdPrefix="inbox-tab-" value={tab} onChange={pickTab}
        tabs={[
          { id: 'needs', label: 'Needs you', count: counts.data?.needs, hint: 'Tasks you may decide, comment threads waiting for your answer, and review requests, agent questions and mentions until you open them. Snoozed and done items are not counted' },
          { id: 'updates', label: 'Updates', hint: 'What happened that concerns you; unread ones are bold' },
          { id: 'mine', label: 'My work', hint: 'What you started that is still in flight' },
          { id: 'tasks', label: 'All tasks', hint: 'Every task of the project, also those for others: AI proposals, agent drafts, requests, automation approvals and failed schedules' },
        ]} />
      {tab === 'mine' ? <MyWorkView /> : tab === 'tasks' ? <InboxTasks /> : <ItemsView key={tab} tab={tab} />}
    </Page>
  )
}

function ItemsView({ tab }: { tab: 'needs' | 'updates' }) {
  const p = useProject()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const view = (VIEWS.find((x) => x.id === params.get('show'))?.id ?? 'open') as InboxView
  const shown: InboxView = tab === 'needs' && view === 'done' ? 'open' : view
  const poll = usePoll(p.pid, 30_000) // TES-843: none while the live stream is open
  const list = useQuery({ queryKey: inboxKeys.list(p.pid, tab, shown), queryFn: () => inboxApi(p.pid).list(tab, shown), refetchInterval: poll, placeholderData: (prev) => prev })
  const kinds = useMemo(() => {
    const m = new Map<string, { label: string; count: number }>()
    for (const it of list.data?.items ?? []) { const e = m.get(it.kind) ?? { label: itemKindLabel(it), count: 0 }; e.count++; m.set(it.kind, e) }
    return [...m].map(([value, e]) => ({ value, label: e.label, count: e.count }))
  }, [list.data])
  const spec = useMemo(() => ({ dims: [{ id: 'kind', label: 'Kind', hint: 'What the item is: a task kind, a mention, a review request, a reminder…' }] }) satisfies ListViewSpec, [])
  const v = useListUrlState(spec)
  const want = v.dims.kind?.in
  const q = v.q.trim().toLowerCase()
  const items = (list.data?.items ?? []).filter((it: InboxItem) => (!want?.length || want.includes(it.kind)) && (!q || `${it.title} ${it.summary}`.toLowerCase().includes(q)))
  const setView = (x: string) => { if (x) setParams((next) => { if (x === 'open') next.delete('show'); else next.set('show', x); return next }, { replace: true }) }
  const unread = items.filter((it) => it.tab === 'updates' && !it.readAt).map((it) => it.id)
  const readAll = async () => { try { await inboxApi(p.pid).state(unread, { read: true }); refreshInbox(qc, p.pid) } catch (e) { toastError(e) } }
  return (
    <div className="space-y-3" data-testid={`inbox-${tab}`}>
      <ListHeader id={`inbox-${tab}`} view={v} dims={spec.dims} facets={(d) => (d === 'kind' ? kinds : undefined)} search={{ placeholder: 'Search the Inbox…', label: 'Search the Inbox' }}
        refresh={{ onRefresh: () => { void list.refetch() }, fetching: list.isFetching }}
        count={list.data ? `${items.length.toLocaleString()} ${items.length === 1 ? 'item' : 'items'}${tab === 'updates' && shown === 'open' && unread.length ? `, ${unread.length.toLocaleString()} unread` : ''}` : undefined}
        leading={(
          <ToggleGroup type="single" variant="outline" size="sm" value={shown} onValueChange={setView} aria-label="Show" data-testid="inbox-show">
            {VIEWS.filter((x) => tab === 'updates' || x.id !== 'done').map((x) => <ToggleGroupItem key={x.id} value={x.id} className="px-3 text-xs" data-testid={`inbox-show-${x.id}`}>{x.label}{x.id === 'snoozed' && !!list.data?.counts.snoozed && <span className="ml-1 tabular-nums text-muted-foreground">{list.data.counts.snoozed}</span>}</ToggleGroupItem>)}
          </ToggleGroup>
        )}
        actions={tab === 'updates' && shown === 'open' ? <Button variant="ghost" size="sm" disabled={!unread.length} onClick={() => void readAll()} data-testid="inbox-read-all"><CheckCheck />Mark all read</Button> : undefined} />
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
        : !list.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the Inbox">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
        : !items.length ? (v.q || v.count ? <NoMatches query={v.q} filtered={v.count > (v.q ? 1 : 0)} onClear={() => v.clearAll()} /> : <Empty tab={tab} view={shown} />)
        : <InboxRows items={items} view={shown} testId={`inbox-list-${tab}`} />}
    </div>
  )
}

function Empty({ tab, view }: { tab: 'needs' | 'updates'; view: InboxView }) {
  if (view === 'snoozed') return <EmptyState icon={AlarmClock} title="Nothing snoozed" variant="card">Snooze an item to hide it until later; it comes back by itself.</EmptyState>
  if (view === 'done') return <EmptyState icon={CheckCheck} title="Nothing done yet" variant="card">Updates you mark done move here.</EmptyState>
  return tab === 'needs'
    ? <EmptyState icon={ListChecks} title="Nothing needs you" variant="card" data-testid="inbox-needs-empty">Tasks you may decide, comment threads waiting for your answer, review requests, agents' questions and mentions show here.</EmptyState>
    : <EmptyState icon={Inbox} title="No updates" variant="card" data-testid="inbox-updates-empty">Mentions, replies, review requests, agents' questions, failed automation runs and changes to notes you follow show here.</EmptyState>
}

function MyWorkView() {
  const p = useProject()
  const q = useQuery({ queryKey: inboxKeys.list(p.pid, 'mine', 'open'), queryFn: () => inboxApi(p.pid).mine(), refetchInterval: 60_000 }) // My work is not in the live stream (drafts, schedules, runs)
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="grid gap-4 lg:grid-cols-2" aria-busy="true" aria-label="Loading your work">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40" />)}</div>
  const m = q.data
  return (
    <div className="space-y-4" data-testid="inbox-mine">
      <div className="grid gap-4 lg:grid-cols-2">
        <MineCard title="My drafts" description="Documents you changed in the last 30 days that are not published as they are." icon={FilePen} items={m.drafts} testId="mine-drafts" empty="No unpublished changes of yours." />
        <MineCard title="Scheduled by me" description="Publishes and unpublishes you scheduled." icon={CalendarClock} items={m.scheduled} testId="mine-scheduled" empty="Nothing scheduled." />
        <MineCard title="My agent runs" description="Background runs you started that are running, wait for a person, or failed this week." icon={Sparkles} items={m.runs} testId="mine-runs" empty="No agent runs in flight." />
        <MineCard title="Asked of others" description="Open tasks you asked for, waiting for someone's decision." icon={Send} items={m.asked} testId="mine-asked" empty="Nothing waits for others." />
      </div>
    </div>
  )
}

function MineCard({ title, description, icon: Icon, items, testId, empty }: { title: string; description: string; icon: typeof Inbox; items: MyItem[]; testId: string; empty: string }) {
  const p = useProject()
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" aria-hidden />{title}{items.length > 0 && <span className="text-xs font-normal text-muted-foreground tabular-nums">{items.length}</span>}</span>} description={description} bodyClassName="p-0">
      {items.length ? (
        <ul className="divide-y" data-testid={testId}>
          {items.map((it) => (
            <li key={it.id}>
              <Link to={itemHref(p.pid, it)} className="flex items-start gap-3 px-4 py-2 text-sm hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{it.title}</span>{it.summary && <span className="block truncate text-xs text-muted-foreground">{it.summary}</span>}</span>
                <span className="shrink-0 text-xs text-muted-foreground" title={fullDate(it.at)}><TimeAgo date={it.at} /></span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-6 text-center text-sm text-muted-foreground" data-testid={`${testId}-empty`}>{empty}</p>}
    </SectionCard>
  )
}

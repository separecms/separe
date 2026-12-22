// The approval queues of agents: Tasks › Agent requests (MCP calls held by a policy, ./ApprovalRequests) and Tasks › Needs
// you (TES-771: AI proposals, held calls and proposed instructions, components/tasks/ReviewInbox). One frame (an intro, Waiting / All,
// the loading, error and empty states, the list) and one card per request; each queue brings its API and its decisions.
import type { ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { TaskTabHeader, type useTaskTabView } from '@/components/tasks/TaskTabHeader'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import type { TaskApproval } from '@/lib/tasks'

/** The states of a held request (`pending` for agent requests, `open` for tasks); `cancelled` reads per queue. */
export const APPROVAL_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting', tone: 'warn' },
  open: { label: 'Waiting', tone: 'warn' },
  approved: { label: 'Approved', tone: 'ok' },
  used: { label: 'Approved and run', tone: 'ok' },
  rejected: { label: 'Rejected', tone: 'plain' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'plain' },
  expired: { label: 'Expired', tone: 'plain' },
}
export function ApprovalBadge({ status, cancelled }: { status: string; /** The label of `cancelled` ("Withdrawn"). */ cancelled?: string }) {
  const s = APPROVAL_STATUS[status] ?? APPROVAL_STATUS.pending
  return <ToneBadge tone={s.tone} className="h-5 text-[11px] font-normal">{status === 'cancelled' && cancelled ? cancelled : s.label}</ToneBadge>
}

/** `waiting` is the filter value of "Waiting" (`pending` or `open`). */
export function ApprovalQueue<F extends string>({ intro, filter, waiting, onFilter, error, onRetry, loading, count, empty, testId, header, hint, children }: {
  intro: ReactNode; filter: F; waiting: F; onFilter: (f: F) => void
  error: unknown; onRetry: () => void; loading: boolean; count: number
  empty: { icon: LucideIcon; waiting: string; all: string; text: ReactNode; testId?: string }
  testId?: string
  /**
   * TES-796: a Tasks tab shows the list header (components/tasks/TaskTabHeader): the search, Refresh, the count. `count`
   * is then the rows after the search, and `total` the rows loaded.
   */
  header?: { id: string; view: ReturnType<typeof useTaskTabView>; noun: string; total: number; onRefresh: () => void; fetching: boolean; placeholder?: string
    /** TES-771: the bulk bar while items are selected. */
    selection?: Parameters<typeof TaskTabHeader>[0]['selection'] }
  /** TES-771: a line under the header (the keyboard hint). */
  hint?: ReactNode
  children: ReactNode
}) {
  const show = (
    <ToggleGroup type="single" size="sm" variant="outline" value={filter} onValueChange={(v) => v && onFilter(v as F)} aria-label="Show">
      <ToggleGroupItem value={waiting} className="px-3 text-xs">Waiting</ToggleGroupItem>
      <ToggleGroupItem value="all" className="px-3 text-xs">All</ToggleGroupItem>
    </ToggleGroup>
  )
  const searched = !!header?.view.q && header.total > 0
  return (
    <div className="space-y-3" data-testid={testId}>
      {header ? (
        <TaskTabHeader id={header.id} view={header.view} intro={intro} show={show} noun={header.noun} placeholder={header.placeholder} count={loading ? undefined : count}
          refresh={{ onRefresh: header.onRefresh, fetching: header.fetching }} selection={header.selection} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{intro}</p>
          {show}
        </div>
      )}
      {hint}
      {error ? <ErrorState error={error} onRetry={onRetry} />
        : loading ? <div className="space-y-2" aria-busy="true">{[0, 1].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>
        : !count ? (searched
          ? <NoMatches query={header!.view.q} onClear={() => header!.view.clearAll()} />
          : <EmptyState icon={empty.icon} title={filter === waiting ? empty.waiting : empty.all} variant="card" data-testid={empty.testId}>{empty.text}</EmptyState>
        ) : <ul className="space-y-2">{children}</ul>}
    </div>
  )
}

/** One request: an icon, a header line (who, what, the status), details below, the decision buttons on the right. */
export function ApprovalCard({ icon: Icon, header, children, actions, ...rest }: {
  icon: LucideIcon; header: ReactNode; children?: ReactNode; actions?: ReactNode
  'data-testid'?: string; 'data-id'?: string; 'data-status'?: string; 'data-tool'?: string; 'aria-label'?: string
}) {
  return (
    <article className="rounded-lg border bg-card" {...rest}>
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted" aria-hidden><Icon className="size-4" /></div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">{header}</div>
          {children}
        </div>
        {actions}
      </div>
    </article>
  )
}

/** A held call's arguments (and result), folded; `null` values are left out. */
export function CallArgs({ label, values, testId, toggleTestId }: { label: string; values: unknown[]; testId?: string; toggleTestId?: string }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid={toggleTestId}>
        <ChevronDown className="size-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden />{label}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {values.filter((v) => v != null).map((v, i) => (
          <pre key={i} className="mt-2 max-h-64 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[11px] whitespace-pre-wrap break-all" data-testid={i === 0 ? testId : undefined}>{JSON.stringify(v, null, 2)}</pre>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** TES-771: "1 of 2 approvals", with who approved and why the caller may not approve (a rule names other people, or they did). */
export function ApprovalProgress({ a, publish }: { a: TaskApproval; /** TES-931: the approvals to publish an agent's draft */ publish?: boolean }) {
  const why = a.reason === 'already_approved' ? 'You approved it; it waits for another person.' : a.reason === 'not_an_approver' ? `An approval rule names other approvers${a.approvers ? `: ${a.approvers}` : ''}.` : a.reason === 'author' ? 'You changed it, so somebody else approves it.' : a.reason === 'not_a_person' ? 'Only people approve it.' : null
  const who = a.by.length ? `Approved by ${a.by.map((x) => x.name).join(', ')}.` : ''
  return <ToneBadge tone={a.mayApprove ? 'info' : 'muted'} className="font-normal tabular-nums" data-testid="task-approvals" title={[who, why, a.rules.length ? `Rules: ${a.rules.join(', ')}` : ''].filter(Boolean).join(' ')}>{a.by.length} of {a.need} approvals{publish ? ' to publish' : ''}</ToneBadge>
}

export const HIDDEN_ARGS = 'Arguments hidden: your role cannot read what this call changes.'

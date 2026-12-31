// WS-O: the "Getting started" checklist on the project dashboard. Computed by the server from the project's real state
// (GET /v1/projects/:pid/onboarding); each open item links to the screen that fixes it. Dismissing hides it for the
// current user only (PUT …/onboarding { dismissed }); the dashboard header then offers to show it again.
// 0.12 WS-B: the next step comes first, as its own card with one primary action (connecting an agent opens the dialog
// right here); the remaining steps follow as the guide. 0.14: with the new-project wizard gone this is where a new,
// empty project is set up: content model, first document, website (its own dialog: address, framework, CORS, preview,
// read token), team, forms, email, backups and an agent.
// TES-518: a dashboard widget (the shared WidgetCard shell). Once at least half of the steps are done it is compact:
// the next step with its action, and the other steps behind "Show all steps".
// TES-517 (B15): the card itself is ChecklistCard, shared with the server's checklist on the organization dashboard
// (ServerGettingStarted: site address, email, first project and backups, which the first-run wizard used to ask).
// TES-905: an open step with a `person` part (TES-875: what the agent boundaries keep for a person) lists those steps
// under "Your part", each labelled "Only a person" or "Agent asks, you approve", with a link to the step's screen, and
// ticked on its own once it is taken (TES-913).
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BookOpen, Check, ChevronDown, Circle, ListChecks, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { WidgetCard } from '@/components/dashboard/WidgetCard'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ConnectAgentDialog } from '@/components/agent/ConnectAgentDialog'
import { ConnectWebsiteDialog } from '@/components/websites/ConnectWebsiteDialog'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { setupApi, setupKey, useSetupStatus } from '@/lib/siteAddress'
import { SETTINGS } from '@/lib/nav'
import { locate } from '@/lib/nav-tree'

/** TES-875: a person's part of a step: `studio` no agent can do, `approval` an agent's call waits for a person. */
export interface PersonPart { steps: { what: string; tier: 'studio' | 'approval'; /** TES-913 */ done: boolean }[]; url: string }
export interface ChecklistItem { id: string; title: string; description: string; done: boolean; detail: string; href: string; docs: string; adminOnly?: boolean; person?: PersonPart }
export interface OnboardingStatus { items: ChecklistItem[]; done: number; total: number; complete: boolean; dismissed: boolean; dismissedAt: string | null }

export const onboardingKey = (pid: string) => ['onboarding', pid] as const

export function useOnboarding() {
  const p = useProject()
  return useQuery({ queryKey: onboardingKey(p.pid), queryFn: () => p.papi.get<OnboardingStatus>('/onboarding'), staleTime: 30_000, refetchOnMount: 'always' }) // back from a step's screen: tick it now
}

function useDismiss() {
  const p = useProject()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dismissed: boolean) => p.papi.send<OnboardingStatus>('/onboarding', { method: 'PUT', body: { dismissed } }),
    onSuccess: (r, dismissed) => { qc.setQueryData(onboardingKey(p.pid), r); if (dismissed) toast('Checklist hidden', { description: 'Show it again from “Getting started” at the top of the dashboard.' }) },
    onError: (e) => { toastError(e) },
  })
}

/** Visible items for this person: admin-only items need the admin permission. */
function visible(items: ChecklistItem[], isAdmin: boolean) { return items.filter((i) => isAdmin || !i.adminOnly) }

/** What the step's button says. */
const ACTION: Record<string, string> = { content_model: 'Open the schema', first_publish: 'Open content', website: 'Connect the website', team: 'Invite people', email: 'Set up email', backups: 'Schedule backups', agent: 'Connect an agent' }


/** Header button that brings a dismissed, unfinished checklist back. */
export function GettingStartedRestore() {
  const p = useProject()
  const q = useOnboarding()
  const m = useDismiss()
  const items = visible(q.data?.items ?? [], p.can('admin'))
  if (!q.data?.dismissed || items.every((i) => i.done)) return null
  return <Button variant="ghost" onClick={() => m.mutate(false)} disabled={m.isPending} data-testid="getting-started-restore"><ListChecks />Getting started<span className="text-muted-foreground tabular-nums">{items.filter((i) => i.done).length}/{items.length}</span></Button>
}

/** The action of a step: a link to where it is set up, or a dialog (agent; the website dialog lives in GettingStarted). */
function StepAction({ item, primary, onWebsite }: { item: ChecklistItem; primary?: boolean; onWebsite: () => void }) {
  const p = useProject()
  const href = item.href.startsWith('/') ? item.href : p.to(...item.href.split('/'))
  const label = primary ? ACTION[item.id] ?? 'Set up' : 'Set up'
  const linked = item.id !== 'agent' && item.id !== 'website'
  const btn = (child: ReactNode, onClick?: () => void) => primary
    ? <Button asChild={linked} onClick={onClick} className="w-full sm:w-auto">{child}</Button>
    : <Button variant="outline" size="sm" asChild={linked} onClick={onClick} className="self-start sm:self-auto">{child}</Button>
  if (item.id === 'agent') return <ConnectAgentDialog>{btn(<>{label}<ArrowRight /></>)}</ConnectAgentDialog>
  if (item.id === 'website') return btn(<>{label}<ArrowRight /></>, onWebsite)
  return btn(<Link to={href}>{label}<ArrowRight /></Link>)
}

/** "Settings › API › Connections" for a step's screen (settings/api/connections), from the settings navigation. */
function screenName(href: string): string | null {
  const [root, ...rest] = href.split('/')
  const at = root === 'settings' ? locate(SETTINGS, rest) : null
  return at && ['Settings', at.node.label, ...(at.page && at.page.label !== at.node.label ? [at.page.label] : [])].join(' › ')
}

const TIER: Record<PersonPart['steps'][number]['tier'], string> = { studio: 'Only a person', approval: 'Agent asks, you approve' }

/** TES-905: the steps of an open item that are a person's (the server's `person` part), with the screen to open. */
function PersonSteps({ item }: { item: ChecklistItem }) {
  const p = useProject()
  if (item.done || !item.person?.steps.length) return null
  const where = screenName(item.href)
  return (
    <div className="mt-2" data-testid={`checklist-person-${item.id}`}>
      <p className="text-xs font-medium text-foreground/80">
        Your part{where && <> in <Link to={p.to(...item.href.split('/'))} className="rounded underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{where}</Link></>}
      </p>
      <ul className="mt-1 space-y-1" aria-label={`Your part of “${item.title}”`}>
        {item.person.steps.map((s) => (
          <li key={s.what} className="flex items-start gap-2 text-xs text-muted-foreground" data-tier={s.tier} data-done={s.done || undefined}>
            {s.done ? <Check strokeWidth={3} className="mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Circle className="mt-0.5 size-3 shrink-0" aria-hidden />}
            <span className="min-w-0"><span className="sr-only">{s.done ? 'Done: ' : 'To do: '}</span>{s.what}<Badge variant={s.tier === 'approval' ? 'secondary' : 'outline'} className="ml-2 align-middle">{TIER[s.tier]}</Badge></span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The checklist as a dashboard card: progress, the next step with one clear action, the other open steps, and the
 * completed ones on demand. Renders nothing when every step is done.
 */
export function ChecklistCard({ id, items, action, details, docsHref, onHide, hiding }: {
  id: string
  items: ChecklistItem[]
  /** The button of a step (`primary` for the next step). */
  action: (item: ChecklistItem, primary: boolean) => ReactNode
  /** More about an open step, below its text (the project's checklist: the person's part). */
  details?: (item: ChecklistItem) => ReactNode
  /** Where "How it works" opens for a step. */
  docsHref: (item: ChecklistItem) => string
  onHide: () => void
  hiding?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const done = items.filter((i) => i.done)
  const open = items.filter((i) => !i.done)
  if (!open.length) return null
  const [first, ...rest] = open
  const pct = Math.round((done.length / items.length) * 100)
  // Mostly set up: only the next step, the rest on demand. A new project shows every open step.
  const compact = done.length * 2 >= items.length
  const showRest = rest.length > 0 && (!compact || expanded)
  const hidden = compact ? rest.length + done.length : done.length
  return (
    <WidgetCard id={id} title="Getting started" flush
      hint={(
        <span className="flex items-center gap-3">
          <span className="block h-1.5 w-24 overflow-hidden rounded-full bg-muted sm:w-40" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done.length} aria-label="Setup progress">
            <span className="block h-full rounded-full bg-emerald-600 transition-all" style={{ width: `${pct}%` }} />
          </span>
          <span className="shrink-0 tabular-nums">{done.length} of {items.length} done</span>
        </span>
      )}
      actions={(
        <Tooltip><TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="-my-1 -mr-1.5" onClick={onHide} disabled={hiding} aria-label="Hide the checklist">{hiding ? <Loader2 className="animate-spin" /> : <X />}</Button>
        </TooltipTrigger><TooltipContent>Hide for me</TooltipContent></Tooltip>
      )}>
      {/* The next step: one clear action. */}
      <div className={cn('flex flex-col gap-4 bg-muted/30 px-4 sm:flex-row sm:items-center sm:px-5', compact ? 'py-4' : 'py-5')} data-testid={`checklist-${first.id}`} data-next-step data-compact={compact || undefined}>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted-foreground uppercase">Next step</p>
          <p className="mt-0.5 text-base font-semibold" data-testid="next-step-title">{first.title}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{!compact && <>{first.description} </>}<span className="text-foreground/70">{first.detail}.</span></p>
          {details?.(first)}
        </div>
        <div className="flex flex-col gap-2 sm:items-end">
          {action(first, true)}
          <Link to={docsHref(first)} className="inline-flex items-center gap-1 self-start rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none sm:self-auto"><BookOpen className="size-3.5" />How it works</Link>
        </div>
      </div>
      {showRest && (
        <ul className="divide-y border-t" data-testid="checklist-rest">
          {rest.map((i) => (
            <li key={i.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5" data-testid={`checklist-${i.id}`}>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{i.title}</p>
                <p className="text-xs text-muted-foreground">{i.description} <span className="text-foreground/70">{i.detail}.</span></p>
                {details?.(i)}
              </div>
              {action(i, false)}
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <div className="border-t px-4 py-2 sm:px-5">
          <button type="button" onClick={() => setExpanded(!expanded)} className="flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-expanded={expanded} data-testid="checklist-toggle">
            <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} />
            {compact ? `${expanded ? 'Hide' : 'Show'} all steps (${rest.length} more to do, ${done.length} completed)` : `${expanded ? 'Hide' : 'Show'} completed (${done.length})`}
          </button>
          {expanded && done.length > 0 && (
            <ul className="mt-2 space-y-1.5 pb-1">
              {done.map((i) => <li key={i.id} className="flex min-w-0 items-center gap-2 text-sm"><Check className="size-4 shrink-0 text-emerald-600" /><span className="shrink-0 font-medium">{i.title}</span><span className="truncate text-xs text-muted-foreground">{i.detail}</span></li>)}
            </ul>
          )}
        </div>
      )}
    </WidgetCard>
  )
}

export function GettingStarted() {
  const p = useProject()
  const q = useOnboarding()
  const m = useDismiss()
  const [website, setWebsite] = useState(false)
  const dialog = p.can('admin') && <ConnectWebsiteDialog open={website} onOpenChange={setWebsite} />
  if (q.isLoading) return <Skeleton className="h-28 rounded-xl" />
  if (q.error || !q.data || q.data.dismissed) return dialog || null // the checklist is a helper; errors never block the dashboard
  return (
    <>
      <ChecklistCard id="getting-started" items={visible(q.data.items, p.can('admin'))} onHide={() => m.mutate(true)} hiding={m.isPending}
        action={(item, primary) => <StepAction item={item} primary={primary} onWebsite={() => setWebsite(true)} />}
        details={(item) => <PersonSteps item={item} />}
        docsHref={(item) => p.to('help', ...item.docs.replace(/\.md$/, '').split('/'))} />
      {dialog}
    </>
  )
}

const SERVER_ACTION: Record<string, string> = { site_address: 'Set the address', email: 'Set up email', project: 'New project', backups: 'Schedule backups' }

/**
 * TES-517 (B15): the server's checklist, for instance admins on the organization dashboard. What the first-run wizard
 * used to ask after the account: the site address, email, the first project and backups. Computed by the server
 * (GET /v1/instance/setup: checklist; agents read it with get_instance_status { part: "setup" }); hidden per person.
 */
export function ServerGettingStarted() {
  const qc = useQueryClient()
  const q = useSetupStatus()
  const m = useMutation({
    mutationFn: () => setupApi.update({ dismissed: true }),
    onSuccess: (r) => { qc.setQueryData(setupKey, r); toast('Checklist hidden', { description: 'The same steps are in Server admin: Site address, Email, Backups.' }) },
    onError: (e) => { toastError(e) },
  })
  if (q.isLoading) return <Skeleton className="h-28 rounded-xl" />
  if (q.error || !q.data || q.data.checklist.dismissed) return null // a helper: errors never block the dashboard
  return (
    <ChecklistCard id="server-getting-started" items={q.data.checklist.items} onHide={() => m.mutate()} hiding={m.isPending}
      action={(item, primary) => primary
        ? <Button asChild className="w-full sm:w-auto"><Link to={item.href}>{SERVER_ACTION[item.id] ?? 'Set up'}<ArrowRight /></Link></Button>
        : <Button variant="outline" size="sm" asChild className="self-start sm:self-auto"><Link to={item.href}>Set up<ArrowRight /></Link></Button>}
      docsHref={(item) => `/help/${item.docs.replace(/\.md$/, '')}`} />
  )
}

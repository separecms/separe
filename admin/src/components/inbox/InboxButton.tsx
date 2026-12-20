// TES-879: the bell in the project bar. It links straight to the Inbox and carries the Studio's only Inbox number:
// Needs you (tasks waiting for you, comment threads waiting for your answer, review requests, agent questions and
// mentions until you open them; snoozed and done items left out). When nothing needs you and there are unread updates,
// a status dot says so, without a number. The count is live (useInboxStream in the project layout).
import { Link, useLocation } from 'react-router'
import { Bell } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useInboxCounts } from '@/lib/inbox'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CountBadge } from '@/components/app/CountBadge'

/** What the bell says to assistive technology and in its tooltip. */
export const inboxLabel = (needs: number, updates: number) =>
  needs > 0 ? `Inbox, ${needs} ${needs === 1 ? 'needs' : 'need'} you` : updates > 0 ? 'Inbox, unread updates' : 'Inbox'

export function InboxButton() {
  const p = useProject()
  const counts = useInboxCounts(p.pid).data
  const needs = counts?.needs ?? 0
  const updates = counts?.updates ?? 0
  const label = inboxLabel(needs, updates)
  const active = useLocation().pathname.split('/')[4] === 'inbox' // /p/:pid/:ds/inbox
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative" asChild>
          <Link to={p.to('inbox')} aria-label={label} aria-current={active ? 'page' : undefined} data-testid="inbox-button" data-needs={counts ? needs : undefined} data-updates={updates > 0 ? 'unread' : 'none'}>
            <Bell />
            <CountBadge count={needs} testId="inbox-button-count" />
            {needs === 0 && updates > 0 && <span className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-background" aria-hidden data-testid="inbox-button-dot" />}
          </Link>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

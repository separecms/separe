// TES-824: the one Followers block of a page's side panel (a discussion, a note). The count in the heading, Follow or
// Unfollow for yourself, the people with their avatars and one "(you)" marker, an optional Remove per person and an
// "Add people" slot, then a line that says what following brings. The testids are the page's own (`testIds`).
import type { ReactNode } from 'react'
import { Bell, BellOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/fields/UserInput'
import { useAuth } from '@/lib/auth'
import { YouMarker } from './UserAvatar'

export interface Follower { id: string; name: string }

export function FollowersSection({ people, following, canFollow, onFollow, busy, onRemove, add, hint, empty, max = 12, testIds }: {
  people: Follower[]; following: boolean; canFollow: boolean; onFollow: (follow: boolean) => void; busy?: boolean
  /** Remove someone else (the people who may edit). */ onRemove?: (p: Follower) => void
  /** A control that adds people, under the list. */ add?: ReactNode
  hint: string; empty: string; max?: number
  testIds: { section: string; follow: string; unfollow: string; person?: string }
}) {
  const { me } = useAuth()
  const shown = people.slice(0, max)
  const more = people.length - shown.length
  return (
    <section className="space-y-2" data-testid={testIds.section}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">Followers <span className="tabular-nums">{people.length}</span></h2>
        {canFollow && (following
          ? <Button variant="ghost" size="xs" disabled={busy} onClick={() => onFollow(false)} data-testid={testIds.unfollow}><BellOff />Unfollow</Button>
          : <Button variant="ghost" size="xs" disabled={busy} onClick={() => onFollow(true)} data-testid={testIds.follow}><Bell />Follow</Button>)}
      </div>
      <ul className="space-y-1.5" aria-label="Followers">
        {shown.map((s) => (
          <li key={s.id} className="group flex items-center gap-2 text-sm" data-testid={testIds.person}>
            <Avatar id={s.id} name={s.name} /><span className="flex min-w-0 flex-1 items-center gap-1"><span className="truncate">{s.name}</span>{s.id === me?.user.id && <YouMarker />}</span>
            {onRemove && s.id !== me?.user.id && <Button variant="ghost" size="icon-xs" className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Remove ${s.name}`} onClick={() => onRemove(s)}><X /></Button>}
          </li>
        ))}
        {more > 0 && <li className="text-xs text-muted-foreground">and {more} more</li>}
        {!people.length && <li className="text-sm text-muted-foreground">{empty}</li>}
      </ul>
      {add}
      <p className="text-xs text-muted-foreground">{hint}</p>
    </section>
  )
}

// TES-824: one wording for who sees a person's profile: "Public" (the project's websites may show it) or "Team only"
// (people signed in to the Studio). The members list, a member's page, Profiles and the account's profile form use it.
import { Globe } from 'lucide-react'
import { Badge } from '@/components/ui/badge'

export const PROFILE_VISIBILITY = { public: 'Public', team: 'Team only' } as const

export function ProfileVisibilityBadge({ isPublic, className, testId }: { isPublic: boolean; className?: string; testId?: string }) {
  return isPublic
    ? <Badge variant="secondary" className={className} data-testid={testId}><Globe />{PROFILE_VISIBILITY.public}</Badge>
    : <Badge variant="outline" className={className} data-testid={testId}>{PROFILE_VISIBILITY.team}</Badge>
}

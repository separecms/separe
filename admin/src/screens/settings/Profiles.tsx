// TES-483: Settings › Members › Profiles (the profiles module). The profiles of a project's members as you may see
// them; a card opens the person's page (./MemberPage.tsx: the profile, contact, the project part and the details).
// The basic fields (name, picture, bio, links, phone) belong to the account: Account › Profile.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Globe, SlidersHorizontal, Users } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import type { TypeDef } from '@/lib/types'
import { profilesApi, projectProfilesKey, type Profile } from '@/lib/profiles'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { SettingsHeader } from './shared'
import { UserAvatar } from '@/components/app/UserAvatar'
import { SearchField } from '@/components/app/SearchField'

function ProfileAvatar({ profile, className }: { profile: Pick<Profile, 'name' | 'avatar'>; className?: string }) {
  return <UserAvatar name={profile.name} src={profile.avatar?.url} className={className} />
}
const publicBadge = (p: Profile) => (p.public ? <Badge variant="secondary"><Globe />Public</Badge> : <Badge variant="outline">Team only</Badge>)

export function ProfilesSettings() {
  const p = useProject()
  const { me } = useAuth()
  const [text, setText] = useState('')
  const q = useQuery({ queryKey: projectProfilesKey(p.pid), queryFn: () => profilesApi.list(p.pid) })
  const myId = me?.user.id
  const all = q.data?.profiles ?? []
  const mine = all.find((x) => x._id === myId)
  const needle = text.trim().toLowerCase()
  const others = all.filter((x) => x._id !== myId && (!needle || [x.name, x.title, x.slug].some((v) => v?.toLowerCase().includes(needle))))
  const profileType = p.storedSchema.types.find((t) => t.type === 'object' && (t as TypeDef).profile === true)
  const schemaLink = p.can('schema:write') && p.schemaOwner === 'live'
  const card = (x: Profile, own = false) => (
    <li key={x._id}>
      <Link to={p.to('settings', 'members', 'profiles', x._id)} data-testid="profile-card" data-user={x._id}
        className="flex h-full min-w-0 items-start gap-3 rounded-xl border bg-card p-4 transition-colors hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ProfileAvatar profile={x} className="size-11" />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="truncate text-sm font-medium">{x.name ?? 'No name yet'}</span>{own && <span className="text-xs text-muted-foreground">(you)</span>}</span>
          {x.title && <span className="block truncate text-sm text-muted-foreground">{x.title}</span>}
          <span className="flex flex-wrap items-center gap-1.5 pt-0.5">{publicBadge(x)}</span>
        </span>
      </Link>
    </li>
  )
  return (
    <div className="space-y-6">
      <SettingsHeader title="Profiles" description="What the people of this project share about themselves: with the team here, and on the website when a profile is public."
        actions={schemaLink && (
          <Button variant="outline" asChild data-testid="profile-fields-link">
            <Link to={profileType ? `${p.to('schema', profileType.name)}?edit=1` : p.to('schema')}><SlidersHorizontal />{profileType ? 'Profile fields' : 'Add profile fields'}</Link>
          </Button>
        )} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <div className="grid gap-3 sm:grid-cols-2" aria-busy="true" aria-label="Loading profiles">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
        : (
          <>
            {mine && (
              <section aria-labelledby="your-profile" className="space-y-3">
                <h2 id="your-profile" className="text-sm font-semibold">Your profile</h2>
                <ul className="grid gap-3 sm:grid-cols-2">{card(mine, true)}</ul>
                <p className="text-sm text-muted-foreground">Your name, picture, bio and links are the same in every project: <Link to="/account/profile" className="underline underline-offset-4">Account › Profile</Link>.</p>
              </section>
            )}
            <section aria-labelledby="team-profiles" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="team-profiles" className="text-sm font-semibold">Team</h2>
                {all.length > 8 && (
                  <SearchField className="w-full sm:w-64" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search profiles" aria-label="Search profiles" />
                )}
              </div>
              {others.length === 0
                ? <EmptyState icon={Users} title={needle ? 'No profile matches' : 'No other members yet'} variant="card">{needle ? 'Try another name or title.' : 'Invite people under People; each member gets a profile.'}</EmptyState>
                : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="profile-list">{others.map((x) => card(x))}</ul>}
            </section>
          </>
        )}
    </div>
  )
}

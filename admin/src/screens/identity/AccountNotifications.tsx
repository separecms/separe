// TES-530: Account › Notifications: the person's email switches, one per kind (GET/PATCH /v1/auth/notifications; agents:
// call_api /v1/auth/notifications over MCP). Every kind is on until the person turns it off; account and security emails and
// invitations always go out. The conventions: docs/reference/emails.md.
// TES-819: Digests: the digests administrators defined that the person gets or may subscribe to, a switch each.
// TES-825: one select per kind (Right away, In the daily digest where the kind can wait, Off), in three groups.
// 0.77: the daily digest. Kinds that can wait (mentions, replies, approvals, Submission assignments) can come as one email a
// day instead of one each ("Right away" or "Daily digest" per kind), at an hour in the person's time zone.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { browserZone, timeZones } from '@/lib/releases'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ErrorState } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { Section } from './Shell'

interface NotificationKind { id: string; label: string; description: string; email: boolean; digestible: boolean; digest?: boolean }
interface NotificationSettings {
  email: Record<string, boolean>
  digest: Record<string, boolean>
  digestHour: number
  timeZone: string | null
  digestTimeZone: { zone: string; source: 'person' | 'project' | 'instance' }
  kinds: NotificationKind[]
}
interface Patch { email?: Record<string, boolean>; digest?: Record<string, boolean>; digestHour?: number; timeZone?: string | null }

const KEY = ['account', 'notifications']
const notificationsApi = {
  get: () => api<NotificationSettings>('/v1/auth/notifications'),
  update: (patch: Patch) => api<NotificationSettings>('/v1/auth/notifications', { method: 'PATCH', body: patch }),
}
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`
type When = 'now' | 'digest' | 'off'
/** TES-825: the three groups of the list; a kind of an area not named here falls into Your work. */
const GROUPS = [
  { id: 'work', label: 'Your work' },
  { id: 'conversations', label: 'Mentions and replies' },
  { id: 'admin', label: 'Administration' },
] as const
const CONVERSATIONS = ['comments.', 'content.mention', 'discussions.', 'notes.']
const ADMIN = ['webhooks.', 'organizations.', 'server.']
const groupOf = (id: string) => (CONVERSATIONS.some((p) => id.startsWith(p)) ? 'conversations' : ADMIN.some((p) => id.startsWith(p)) ? 'admin' : 'work')
const ZONE_SOURCE = { person: 'your choice', project: 'the time zone of your projects', instance: 'the server default' }

export function NotificationsSection() {
  const q = useQuery({ queryKey: KEY, queryFn: notificationsApi.get })
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-72 rounded-xl" aria-busy="true" aria-label="Loading your notifications" />
  return <NotificationsForm key={JSON.stringify([q.data.email, q.data.digest, q.data.digestHour, q.data.timeZone])} data={q.data} />
}

function NotificationsForm({ data }: { data: NotificationSettings }) {
  const qc = useQueryClient()
  const [email, setEmail] = useState<Record<string, boolean>>(data.email)
  const [digest, setDigest] = useState<Record<string, boolean>>(data.digest)
  const [hour, setHour] = useState(data.digestHour)
  // The zone picker shows the person's zone, else the browser's (saved only when they change it or turn a digest on).
  const [zone, setZone] = useState<string>(data.timeZone ?? '')
  const [busy, setBusy] = useState(false)
  const zones = useMemo(timeZones, [])
  const here = browserZone()
  const changedEmail = Object.fromEntries(Object.entries(email).filter(([k, v]) => data.email[k] !== v))
  const changedDigest = Object.fromEntries(Object.entries(digest).filter(([k, v]) => data.digest[k] !== v))
  const usesDigest = Object.entries(digest).some(([k, v]) => v && email[k] !== false)
  // Turning a digest on for the first time also stores the browser's zone, so it comes at the hour the person means.
  const nextZone = zone || (usesDigest && Object.keys(changedDigest).length && !data.timeZone && data.digestTimeZone.source === 'instance' ? here : '')
  const patch: Patch = {
    ...(Object.keys(changedEmail).length ? { email: changedEmail } : {}),
    ...(Object.keys(changedDigest).length ? { digest: changedDigest } : {}),
    ...(hour !== data.digestHour ? { digestHour: hour } : {}),
    ...(nextZone !== (data.timeZone ?? '') ? { timeZone: nextZone || null } : {}),
  }
  const dirty = Object.keys(patch).length > 0
  const save = async () => {
    setBusy(true)
    try {
      const next = await notificationsApi.update(patch)
      qc.setQueryData(KEY, next)
      toast.success('Notifications saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const shownZone = (zone || nextZone || data.digestTimeZone.zone).replace(/_/g, ' ')
  // TES-825: one select per kind (Right away, In the daily digest, Off), in three groups.
  const groups = GROUPS.map((g) => ({ ...g, kinds: data.kinds.filter((k) => groupOf(k.id) === g.id) })).filter((g) => g.kinds.length)
  const whenOf = (k: NotificationKind): When => (email[k.id] === false ? 'off' : k.digestible && digest[k.id] ? 'digest' : 'now')
  const choose = (k: NotificationKind, v: When) => {
    setEmail((d) => ({ ...d, [k.id]: v !== 'off' }))
    if (k.digestible && v !== 'off') setDigest((d) => ({ ...d, [k.id]: v === 'digest' }))
  }
  return (
    <Section title="Email notifications" description="Choose which emails Separe sends you about your work. Your Inbox in each project shows every notification whatever you choose here. Account and security emails and invitations always go out. Every email you can turn off has an unsubscribe link at the bottom."
      footer={<Button size="sm" onClick={save} disabled={!dirty || busy} data-testid="account-notifications-save">{busy && <Loader2 className="animate-spin" />}Save</Button>}>
      <div className="space-y-6" data-testid="account-notifications">
        {groups.map((g) => (
          <section key={g.id} aria-labelledby={`notify-group-${g.id}`} data-group={g.id}>
            <h3 id={`notify-group-${g.id}`} className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.label}</h3>
            <ul className="divide-y">
              {g.kinds.map((k) => (
                <li key={k.id} className="flex items-center justify-between gap-4 py-2.5" data-kind={k.id}>
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor={`notify-${k.id}`} className="text-sm font-medium">{k.label}</Label>
                    <p id={`notify-${k.id}-hint`} className="text-sm text-muted-foreground">{k.description}</p>
                  </div>
                  <Select value={whenOf(k)} onValueChange={(v) => choose(k, v as When)} disabled={busy}>
                    <SelectTrigger id={`notify-${k.id}`} size="sm" className="w-[11rem] shrink-0" aria-describedby={`notify-${k.id}-hint`} data-testid={`notify-${k.id}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="now">Right away</SelectItem>
                      {k.digestible && <SelectItem value="digest">In the daily digest</SelectItem>}
                      <SelectItem value="off">Off</SelectItem>
                    </SelectContent>
                  </Select>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="mt-4 space-y-3 rounded-lg border p-4" data-testid="account-digest">
        <div className="space-y-0.5">
          <h3 className="text-sm font-medium">Daily digest</h3>
          <p className="text-sm text-muted-foreground" aria-live="polite">{usesDigest
            ? `Kinds set to "In the daily digest" come as one email a day at ${hourLabel(hour)} (${shownZone}). Approval reminders and alerts always come right away.`
            : 'Kinds that can wait (mentions, replies, approvals, Submission assignments) can come as one email a day: choose "In the daily digest" for them above, then pick its time.'}</p>
        </div>
        {usesDigest && <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <div className="space-y-1.5">
            <Label htmlFor="digest-hour">Time</Label>
            <Select value={String(hour)} onValueChange={(v) => setHour(Number(v))} disabled={busy}>
              <SelectTrigger id="digest-hour" className="w-full" data-testid="digest-hour"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="digest-zone">Time zone</Label>
            <Select value={zone || '__default'} onValueChange={(v) => setZone(v === '__default' ? '' : v)} disabled={busy}>
              <SelectTrigger id="digest-zone" className="w-full min-w-0 [&>span]:truncate" data-testid="digest-zone"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="__default">Default (your projects' zone, else UTC)</SelectItem>
                {zones.map((z) => <SelectItem key={z} value={z}>{z.replace(/_/g, ' ')}{z === here ? ' (this browser)' : ''}</SelectItem>)}
              </SelectContent>
            </Select>
            {!zone && <p className="text-xs text-muted-foreground">Now {data.digestTimeZone.zone.replace(/_/g, ' ')}, {ZONE_SOURCE[data.digestTimeZone.source]}.</p>}
          </div>
        </div>}
      </div>
    </Section>
  )
}

// ------------------------------------------------------------------------------------------------ TES-819: defined digests
interface DefinedDigest {
  id: string; name: string; description: string | null; level: 'project' | 'organization'; mode: 'assigned' | 'subscribe'
  place: { id: string; name: string }; schedule: string; receives: boolean; state: 'subscribed' | 'unsubscribed' | null; problem?: string
}
const DIGESTS_KEY = ['account', 'digests']

/**
 * The digests of the digests module that the person gets or may subscribe to (GET /v1/auth/digests): a switch each.
 * Turning one off unsubscribes them; only they can turn it on again (an administrator who names them cannot).
 */
export function DefinedDigestsSection() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: DIGESTS_KEY, queryFn: () => api<{ digests: DefinedDigest[] }>('/v1/auth/digests') })
  const [busy, setBusy] = useState<string | null>(null)
  if (q.isSuccess && !q.data.digests.length) return null
  const choose = async (d: DefinedDigest, on: boolean) => {
    if (busy) return
    setBusy(d.id)
    try {
      await api(`/v1/auth/digests/${encodeURIComponent(d.id)}/subscription`, { method: 'PUT', body: { subscribed: on } })
      toast.success(on ? 'Subscribed' : 'Unsubscribed', { description: d.name })
      await qc.invalidateQueries({ queryKey: DIGESTS_KEY })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <Section title="Digests" description="Scheduled emails that administrators of your projects and organizations set up. Each one shows only what you may read. Turn one off and nobody else can turn it on for you.">
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <Skeleton className="h-20 w-full" /> : (
        <ul className="divide-y" data-testid="account-digests">
          {q.data.digests.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-4 py-2.5" data-digest={d.id}>
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor={`digest-${d.id}`} className="text-sm font-medium">{d.name}</Label>
                <p id={`digest-${d.id}-hint`} className="text-sm text-muted-foreground">{[d.place.name, d.schedule, d.description].filter(Boolean).join(' · ')}</p>
                {d.problem && <p className="text-xs text-destructive">{d.problem}</p>}
              </div>
              <Switch id={`digest-${d.id}`} checked={d.receives || (d.state === 'subscribed' && !d.problem)} aria-busy={busy === d.id} aria-describedby={`digest-${d.id}-hint`}
                onCheckedChange={(on) => void choose(d, on)} data-testid={`account-digest-${d.id}`} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

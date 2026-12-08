// TES-377: sign-in history and active sessions, shared by Server admin › Users (any user) and the Account page (yourself).
import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ExternalLink, History, Laptop, Loader2, MapPin, ShieldCheck, Smartphone, Tablet, Terminal } from 'lucide-react'
import { stepUpUntilText } from '@/components/identity/StepUp' // TES-693

import { api } from '@/lib/api'
import { countryName, deviceKind, deviceOf, signInMethodLabel, type SessionInfo, type SignIn, type SignInPage } from '@/lib/identity'
import { fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

const KIND_ICON = { desktop: Laptop, mobile: Smartphone, tablet: Tablet, script: Terminal, unknown: Laptop } as const

function DeviceIcon({ ua, device, className }: { ua: string | null; device?: SessionInfo['device']; className?: string }) {
  const kind = deviceKind(ua, device)
  const Icon = KIND_ICON[kind] ?? Laptop
  return <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-muted-foreground', className)} title={kind}><Icon className="size-4" aria-hidden /></span>
}

/** "203.0.113.0 · Slovakia", leaving out what is unknown. */
function where(ip: string | null, country: string | null | undefined) {
  const parts = [ip, countryName(country)].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Unknown location'
}

const RESULT: Record<SignIn['result'], { label: string; tone: Tone }> = {
  signed_in: { label: 'Signed in', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  blocked: { label: 'Blocked', tone: 'bad' },
  two_factor_failed: { label: '2FA failed', tone: 'warn' },
  locked: { label: 'Locked', tone: 'bad' },
}

/** Active sessions with device, IP, location, sign-in time and last activity; `onRevoke` adds a Sign out button. */
/** TES-429: "in 11 hours", "in 29 days". */
function endsIn(iso: string) {
  const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60_000))
  const unit = (n: number, w: string) => `in ${n} ${w}${n === 1 ? '' : 's'}`
  return m >= 2880 ? unit(Math.round(m / 1440), 'day') : m >= 120 ? unit(Math.round(m / 60), 'hour') : unit(m, 'minute')
}

export function SessionList({ sessions, onRevoke, revokeCurrent = false, empty = 'No active sessions.', onAskAgain }: {
  sessions: SessionInfo[]; onRevoke?: (s: SessionInfo) => void; revokeCurrent?: boolean; empty?: string
  /** TES-693: "Ask me again" on the current session's remembered confirmation. */
  onAskAgain?: () => void
}) {
  if (!sessions.length) return <p className="py-2 text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="divide-y" data-testid="session-list">
      {sessions.map((s) => (
        <li key={s.id} className="flex items-center gap-3 py-3" data-testid="session-row">
          <DeviceIcon ua={s.userAgent} device={s.device} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
              <span className="truncate" title={s.userAgent ?? undefined}>{deviceOf(s.userAgent, s.device)}</span>
              {s.current && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">This device</Badge>}
              {s.remember !== undefined && <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal" data-testid="session-kind">{s.remember ? 'Remembered' : 'Browser session'}</Badge>}
            </div>
            <div className="truncate text-xs text-muted-foreground">{where(s.ip, s.country)}</div>
            <div className="truncate text-xs text-muted-foreground">
              <TimeAgo date={s.createdAt} prefix="Signed in " />{s.method ? ` with ${signInMethodLabel(s.method).toLowerCase()}` : ''} · <TimeAgo date={s.lastSeenAt} prefix="active " />
            </div>
            {s.endsBy && <div className="truncate text-xs text-muted-foreground"><span title={fullDate(s.expiresAt)}>{s.endsBy === 'max' ? 'Ends' : 'Ends without activity'} {endsIn(s.expiresAt)}</span></div>}
            {s.stepUpUntil && (
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" data-testid="session-step-up">
                <span className="flex min-w-0 items-center gap-1"><ShieldCheck className="size-3.5 shrink-0 text-emerald-600" aria-hidden />
                  <span title={fullDate(s.stepUpUntil)}>Not asked to confirm changes until {stepUpUntilText(s.stepUpUntil)}</span></span>
                {s.current && onAskAgain && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onAskAgain} data-testid="session-ask-again">Ask me again</Button>}
              </div>
            )}
          </div>
          {onRevoke && (!s.current || revokeCurrent) && <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onRevoke(s)} aria-label={`Sign out ${deviceOf(s.userAgent, s.device)}, ${where(s.ip, s.country)}`}>Sign out</Button>}
        </li>
      ))}
    </ul>
  )
}

/** A paged sign-in history from `path` (newest first) with Show more; `activityHref` links to the full Activity view. */
export function SignInHistory({ path, activityHref, pageSize = 10 }: { path: string; activityHref?: string; pageSize?: number }) {
  const q = useInfiniteQuery({
    queryKey: ['sign-ins', path, pageSize], initialPageParam: 1,
    queryFn: ({ pageParam }) => api<SignInPage>(path, { query: { page: pageParam, pageSize } }),
    getNextPageParam: (last) => (last.page < last.pages ? last.page + 1 : undefined),
  })
  if (q.isLoading) return <div className="space-y-2 py-2" aria-busy="true" aria-label="Loading sign-ins"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  const rows = q.data?.pages.flatMap((p) => p.signIns) ?? []
  const total = q.data?.pages[0]?.total ?? 0
  if (!rows.length) return (
    <div className="flex flex-col items-center gap-2 py-6 text-center text-sm text-muted-foreground"><History className="size-5" aria-hidden />No sign-ins recorded yet.</div>
  )
  // One sign-in per row, like a table: result, when, device, location, method. From sm the row is a
  // grid under a column header; on phones the same cells wrap into two lines.
  const cols = 'sm:grid sm:grid-cols-[6.5rem_minmax(7.5rem,0.8fr)_minmax(0,1.4fr)_minmax(0,1.1fr)_minmax(5rem,0.6fr)] sm:items-center sm:gap-x-4'
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border">
        <div className={cn('hidden border-b bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground', cols)} aria-hidden>
          <span>Result</span><span>When</span><span>Device</span><span>Location</span><span>Method</span>
        </div>
        <ul className="divide-y" data-testid="sign-in-list">
          {rows.map((e) => {
            const r = RESULT[e.result] ?? RESULT.failed
            const Icon = KIND_ICON[deviceKind(e.userAgent, e.device)] ?? Laptop
            return (
              <li key={e.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm', cols)} data-testid="sign-in-row">
                <span><ToneBadge tone={r.tone} className="h-5 px-1.5 text-[11px]">{r.label}</ToneBadge></span>
                <TimeAgo date={e.ts} className="tabular-nums" />
                <span className="flex w-full min-w-0 items-center gap-1.5 text-muted-foreground sm:w-auto" title={e.userAgent ?? undefined}>
                  <Icon className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{deviceOf(e.userAgent, e.device)}</span>
                </span>
                <span className="flex min-w-0 items-center gap-1 text-muted-foreground"><MapPin className="size-3.5 shrink-0 sm:hidden" aria-hidden /><span className="truncate font-mono text-xs">{where(e.ip, e.country)}</span></span>
                <span className="truncate text-xs text-muted-foreground">{signInMethodLabel(e.method)}</span>
              </li>
            )
          })}
        </ul>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length} of {total}</span>
        <div className="flex flex-wrap gap-2">
          {q.hasNextPage && <Button variant="outline" size="sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>{q.isFetchingNextPage && <Loader2 className="animate-spin" />}Show more</Button>}
          {activityHref && <Button variant="ghost" size="sm" asChild><Link to={activityHref}><ExternalLink />Open in Activity</Link></Button>}
        </div>
      </div>
    </div>
  )
}

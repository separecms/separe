// TES-767: the one event table of Sign-ins and Live traffic (the shared DataTable, cards on phones): its columns per
// screen, the card of a row, the expanded detail (the sentence, the account, the session with Revoke, the network,
// the client read, the request, the firewall decision, and the address's counts), the row's actions, and the live list
// (Server-Sent Events, never polling per row; it pauses while you point at it or scroll down).
import { fullDate } from '@/lib/time'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Ban, ExternalLink, MoreHorizontal, ListFilter, LogOut, ShieldCheck, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import type { ApiQuery } from '@/lib/analytics-filters'
import { useEventStream, useLiveRows } from '@/lib/live-stream'
import { factorLabel, methodLabel, securityApi, securityKeys, type SecurityEvent, type SecurityScreen } from '@/lib/security'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { DataTable, type Column, type DataTableProps } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { METHOD_CLS, Ms, StatusCode } from '@/screens/analytics/shared'
import { Address, ClientName, Country, Drill, HitBadge, ResultBadge, When, countryName, exactTime, useSecurityUi } from './parts'

// ------------------------------------------------------------------------------------------------ cells
const flags = (e: SecurityEvent) => {
  const d = e.details ?? {}
  return [d.newDevice ? 'New device' : null, d.newCountry ? 'New country' : d.newNetwork ? 'New network' : null].filter(Boolean) as string[]
}
const remember = (e: SecurityEvent) => e.details?.remember === true

function Method({ e }: { e: SecurityEvent }) {
  if (!e.method) return <span className="text-muted-foreground">–</span>
  const f = factorLabel(e.factor)
  return (
    <span className="block min-w-0 text-xs">
      <Drill dim="method" value={e.method}>{methodLabel(e.method)}</Drill>
      {(f || remember(e)) && <span className="block truncate text-[11px] text-muted-foreground">{[f && `+ ${f.toLowerCase()}`, remember(e) && 'remember me'].filter(Boolean).join(' · ')}</span>}
    </span>
  )
}

function Account({ e }: { e: SecurityEvent }) {
  if (e.userId) {
    return (
      <span className="flex min-w-0 flex-col">
        <Link to={`/instance/users/${encodeURIComponent(e.userId)}`} className="truncate text-sm underline-offset-4 hover:underline" onClick={(ev) => ev.stopPropagation()}>{e.userName ?? e.account ?? e.userId}</Link>
        {e.account && e.userName && e.userName !== e.account && <Drill dim="account" value={e.account} className="text-[11px] text-muted-foreground">{e.account}</Drill>}
      </span>
    )
  }
  if (e.account) return <span className="flex min-w-0 flex-col"><Drill dim="account" value={e.account} className="text-sm">{e.account}</Drill><span className="text-[11px] text-muted-foreground">no account</span></span>
  return <span className="text-muted-foreground">–</span>
}

function Flags({ e }: { e: SecurityEvent }) {
  const f = flags(e)
  return f.length ? <span className="flex flex-wrap gap-1">{f.map((x) => <ToneBadge key={x} tone="info" className="h-5 px-1.5 text-[11px]">{x}</ToneBadge>)}</span> : null
}

function Request({ e }: { e: SecurityEvent }) {
  if (!e.path) return <span className="block truncate text-sm">{e.kind === 'sign_in' ? `Sign-in: ${e.label.toLowerCase()}` : e.label}</span>
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={`${e.httpMethod ?? ''} ${e.path}`}>
      {e.httpMethod && <span className={cn('w-11 shrink-0 font-mono text-xs font-semibold', METHOD_CLS[e.httpMethod])}>{e.httpMethod}</span>}
      <span className="min-w-0 truncate font-mono text-xs">{e.path}</span>
    </span>
  )
}
/** The line under a request: what happened to it, the ban's reason, or how someone signed in. */
function requestNote(e: SecurityEvent): string | null {
  if (e.path) return e.label
  if (e.kind === 'ban') return typeof e.details?.reason === 'string' ? e.details.reason : e.rule
  if (e.kind === 'sign_in') return e.method ? methodLabel(e.method) : null
  return null
}

/** How someone signed in, and with what. */
function How({ e }: { e: SecurityEvent }) {
  return <span className="block min-w-0 max-w-52"><Method e={e} /><ClientName e={e} /></span>
}

/** Who made a request: the account, the bot, the agent, or the client read from its user agent. */
function Who({ e }: { e: SecurityEvent }) {
  if (e.userId || e.account) return <Account e={e} />
  if (e.kind === 'ban') return <span className="block truncate text-xs">{e.details?.auto ? 'The firewall (automatic ban)' : 'An administrator'}</span>
  const actor = typeof e.details?.actor === 'string' ? e.details.actor : null
  return actor ? <span className="block truncate text-xs">{actor}</span> : <ClientName e={e} />
}

// ------------------------------------------------------------------------------------------------ columns
export function eventColumns(screen: SecurityScreen, actions: (e: SecurityEvent) => ReactNode): Column<SecurityEvent>[] {
  const act: Column<SecurityEvent> = { id: 'actions', header: <span className="sr-only">Actions</span>, width: '2.5rem', align: 'right', cell: (e) => actions(e) }
  if (screen === 'sign-ins') {
    return [
      { id: 'time', header: 'Time', width: '7.5rem', cell: (e) => <When iso={e.time} count={e.count} last={e.lastTime} /> },
      { id: 'result', header: 'Result', primary: true, cell: (e) => <span className="flex min-w-36 flex-wrap items-center gap-1"><ResultBadge e={e} /><Flags e={e} /></span> },
      { id: 'account', header: 'Account', cell: (e) => <span className="block max-w-56"><Account e={e} /></span> },
      { id: 'ip', header: 'Address', showFrom: 'lg', cell: (e) => <Address e={e} /> },
      { id: 'how', header: 'Method and client', showFrom: '2xl', cell: (e) => <How e={e} /> },
      act,
    ]
  }
  return [
    { id: 'hit', header: 'Type', width: '6.5rem', cell: (e) => <HitBadge hit={e.hit} /> },
    { id: 'request', header: 'Request', primary: true, cell: (e) => { const note = requestNote(e); return <span className="block max-w-[12rem] @5xl:max-w-[16rem] @6xl:max-w-[19rem]"><Request e={e} />{note && <span className="block truncate text-[11px] text-muted-foreground">{note}</span>}</span> } },
    { id: 'time', header: 'Time', width: '7.5rem', cell: (e) => <When iso={e.time} count={e.count} last={e.lastTime} /> },
    { id: 'ip', header: 'Address and location', showFrom: 'lg', cell: (e) => <Address e={e} /> },
    { id: 'status', header: 'Status', showFrom: 'md', width: '4rem', cell: (e) => (e.status ? <Drill dim="status" value={String(e.status)} className="no-underline hover:no-underline"><StatusCode status={e.status} /></Drill> : <span className="text-muted-foreground">–</span>) },
    { id: 'who', header: 'Who', showFrom: 'xl', cell: (e) => <span className="block max-w-36"><Who e={e} /></span> },
    // TES-820: from a width where the row fits it (the event's details always show the time); never wraps.
    { id: 'ms', header: 'Duration', showFrom: '5xl', align: 'right', width: '5.5rem', className: 'whitespace-nowrap', cell: (e) => <Ms ms={typeof e.details?.ms === 'number' ? e.details.ms : null} /> },
    act,
  ]
}

/** A row as a card (phones). */
export function eventCard(screen: SecurityScreen, actions: (e: SecurityEvent) => ReactNode) {
  return function EventCard(e: SecurityEvent) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <span className="flex min-w-0 flex-wrap items-center gap-1">{screen === 'traffic' ? <HitBadge hit={e.hit} /> : null}<ResultBadge e={e} />{screen === 'sign-ins' && <Flags e={e} />}</span>
          <span className="flex shrink-0 items-center gap-1"><When iso={e.time} count={e.count} last={e.lastTime} />{actions(e)}</span>
        </div>
        {screen === 'traffic' && e.path && <Request e={e} />}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          {screen === 'sign-ins' ? <span className="min-w-0 max-w-full"><Account e={e} /></span> : <span className="min-w-0 max-w-full"><Who e={e} /></span>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {e.ip && <Drill dim="ip" value={e.ip}>{e.ip}</Drill>}
          {e.country && <Country code={e.country} />}
          <span className="min-w-0 truncate">{e.ua.bot ? e.ua.bot.name : e.ua.label}</span>
          {screen === 'sign-ins' && e.method && <span>{methodLabel(e.method)}</span>}
        </div>
      </div>
    )
  }
}

// ------------------------------------------------------------------------------------------------ row actions
export function RowActions({ e }: { e: SecurityEvent }) {
  const ui = useSecurityUi()
  const qc = useQueryClient()
  const allow = useMutation({
    mutationFn: () => securityApi.allow({ target: e.ip!, reason: 'Allowed from Live traffic' }),
    onSuccess: () => { toast.success(`Allowed ${e.ip}`, { description: 'Added to the allowed-clients rule of the server\'s firewall.' }); qc.invalidateQueries({ queryKey: securityKeys.all }) },
    onError: (err) => toast.error(describeError(err).title, { description: describeError(err).description }),
  })
  const revoke = useRevoke(e)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${e.label} ${e.ip ?? ''}`} data-testid="event-actions" onClick={(ev) => ev.stopPropagation()}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56" onClick={(ev) => ev.stopPropagation()}>
        {e.ip && ui.firewallOn && <DropdownMenuItem onSelect={() => ui.openBlock(e.ip!, e.network)} data-testid="action-block"><Ban />Block…</DropdownMenuItem>}
        {e.ip && ui.firewallOn && ui.screen === 'traffic' && <DropdownMenuItem onSelect={() => allow.mutate()}><ShieldCheck />Allow</DropdownMenuItem>}
        {e.ip && <DropdownMenuItem onSelect={() => ui.filters.drill('ip', e.ip!)}><ListFilter />See all from this address</DropdownMenuItem>}
        {e.ip && <DropdownMenuItem onSelect={() => ui.openClient(e.ip!, e.account)} data-testid="action-client"><ExternalLink />Look up the client</DropdownMenuItem>}
        {(e.userId || (e.sessionId && e.result === 'success')) && <DropdownMenuSeparator />}
        {e.userId && <DropdownMenuItem asChild><Link to={`/instance/users/${encodeURIComponent(e.userId)}`}><UserRound />Open the user</Link></DropdownMenuItem>}
        {e.userId && e.sessionId && e.result === 'success' && <DropdownMenuItem onSelect={() => revoke.mutate()} variant="destructive"><LogOut />Revoke the session</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function useRevoke(e: SecurityEvent) {
  return useMutation({
    mutationFn: () => securityApi.revokeSession(e.userId!, e.sessionId!),
    onSuccess: () => toast.success('Session revoked', { description: `${e.userName ?? e.account ?? 'The user'} is signed out of that browser.` }),
    onError: (err) => err instanceof ApiError && err.status === 404 ? toast.info('That session has ended already') : toast.error(describeError(err).title, { description: describeError(err).description }),
  })
}

// ------------------------------------------------------------------------------------------------ detail
/** The expanded row: everything the event says, and the address's numbers (from the client detail). */
export function EventDetail({ e }: { e: SecurityEvent }) {
  const ui = useSecurityUi()
  const c = useQuery({ queryKey: securityKeys.of('client', e.ip, e.account ?? null), queryFn: () => securityApi.client(e.ip!, e.account), enabled: !!e.ip && e.kind !== 'request', staleTime: 30_000 })
  const revoke = useRevoke(e)
  const d = e.details ?? {}
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : null)
  const banned = c.data?.firewall.bans ?? []
  return (
    <div className="space-y-3 pt-1 text-sm" data-testid="event-detail">
      <p className="font-medium">{e.sentence}</p>
      <dl className="grid gap-x-6 gap-y-1.5 @lg:grid-cols-2">
        <Field k="Time">{exactTime(e.time)}{e.count > 1 && <span className="text-muted-foreground"> · {e.count} times until {exactTime(e.lastTime)}</span>}</Field>
        <Field k="Event"><span className="font-mono text-xs">{e.action}</span></Field>
        {e.kind === 'sign_in' && <Field k="Method">{methodLabel(e.method)}{e.factor && ` + ${factorLabel(e.factor)?.toLowerCase()}`}{remember(e) && ' · remember me'}{flags(e).length > 0 && ` · ${flags(e).join(', ').toLowerCase()}`}</Field>}
        {(e.userId || e.account) && <Field k="Account"><Account e={e} /></Field>}
        {e.sessionId && e.userId && (
          <Field k="Session">
            <span className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{e.sessionId.slice(0, 12)}…</span>
              {e.result === 'success' && <Button size="xs" variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate()}><LogOut />Revoke</Button>}
              <Link to={`/instance/users/${encodeURIComponent(e.userId)}?tab=sessions`} className="text-xs underline-offset-4 hover:underline">The user's sessions</Link></span>
          </Field>
        )}
        {e.ip && <Field k="Address"><span className="font-mono text-xs">{e.ip}</span>{e.network && <span className="text-muted-foreground"> · network <Drill dim="ip" value={e.network}>{e.network}</Drill></span>} <CopyButton text={e.ip} size="xs" variant="ghost" label="Copy" /></Field>}
        {(e.hostName || c.data?.hostName) && <Field k="Host name"><span className="font-mono text-xs break-all">{e.hostName ?? c.data?.hostName}</span></Field>}
        {(e.country || c.data?.country) && <Field k="Place">{[c.data?.city, countryName(e.country ?? c.data?.country)].filter(Boolean).join(', ')}</Field>}
        <Field k="Client">{e.ua.bot ? `${e.ua.bot.name} (${e.ua.bot.category}, ${e.ua.bot.list})` : e.ua.label}{e.ua.class !== 'browser' && !e.ua.bot && <span className="text-muted-foreground"> · {e.ua.class}</span>}
          {e.userAgent && <span className="block truncate font-mono text-[11px] text-muted-foreground" title={e.userAgent}>{e.userAgent}</span>}</Field>
        {e.path && <Field k="Request"><span className="font-mono text-xs break-all">{e.httpMethod} {e.path}</span>{e.status && <> <StatusCode status={e.status} /></>}</Field>}
        {str('group') && <Field k="Route group"><span className="font-mono text-xs">{str('group')}</span></Field>}
        {(e.scope || str('dataset')) && <Field k="Project">{e.scope ? <span className="font-mono text-xs">{e.scope}</span> : 'the server'}{str('dataset') && <span className="text-muted-foreground"> · dataset <span className="font-mono text-xs">{str('dataset')}</span></span>}</Field>}
        {(str('referer') || str('origin')) && <Field k="Referrer">{[str('referer'), str('origin') && `origin ${str('origin')}`].filter(Boolean).join(' · ')}</Field>}
        {typeof d.ms === 'number' && <Field k="Time and size"><Ms ms={d.ms as number} />{typeof d.bytes === 'number' && <span className="text-muted-foreground"> · {(d.bytes as number).toLocaleString('en')} bytes</span>}</Field>}
        {str('query') && <Field k="Query"><span className="font-mono text-xs break-all">?{str('query')}</span><span className="block text-[11px] text-muted-foreground">Secret values are redacted.</span></Field>}
        {e.requestId && <Field k="Request id"><span className="font-mono text-xs">{e.requestId}</span></Field>}
        {(e.rule || str('reason')) && <Field k="Firewall">{e.rule && <>rule <Drill dim="rule" value={e.rule}>{e.rule}</Drill></>}{str('reason') && <span className="text-muted-foreground"> · {str('reason')}</span>}</Field>}
      </dl>
      {e.ip && e.kind !== 'request' && (
        <div className="rounded-lg border bg-card p-2.5" aria-label="This address">
          {c.isLoading ? <Skeleton className="h-10" /> : c.data && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs @lg:grid-cols-4">
              <Stat k="Events, last hour" v={c.data.counts.lastHour} />
              <Stat k="Events, 24 hours" v={c.data.counts.last24h} />
              <Stat k="Accounts tried" v={c.data.accountsTotal} />
              {c.data.account ? <Stat k="Addresses on this account" v={c.data.account.ipsTotal} /> : <Stat k="Failed, 24 hours" v={c.data.counts.failed24h} />}
              <div className="col-span-2 @lg:col-span-4"><dt className="sr-only">Seen</dt><dd className="text-muted-foreground">First seen <TimeAgo date={c.data.firstSeen} fallback="never" />, last seen <TimeAgo date={c.data.lastSeen} fallback="never" />
                {banned.length > 0 ? <ToneBadge tone="bad" className="ml-2 gap-1"><Ban className="size-3" aria-hidden />Banned now</ToneBadge> : c.data.firewall.rules.some((r) => r.action === 'block') ? <ToneBadge tone="bad" className="ml-2">Blocked by a rule</ToneBadge> : null}</dd></div>
            </dl>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {e.ip && ui.firewallOn && <Button size="sm" variant="destructive" onClick={() => ui.openBlock(e.ip!, e.network)}><Ban />Block…</Button>}
        {e.ip && <Button size="sm" variant="outline" onClick={() => ui.openClient(e.ip!, e.account)}><ExternalLink />Look up the client</Button>}
        {e.ip && <Button size="sm" variant="ghost" onClick={() => ui.filters.drill('ip', e.ip!)}><ListFilter />See all from this address</Button>}
      </div>
    </div>
  )
}
function Field({ k, children }: { k: string; children: ReactNode }) {
  return <div className="grid min-w-0 grid-cols-[7rem_1fr] gap-2"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0">{children}</dd></div>
}
function Stat({ k, v }: { k: string; v: number }) {
  return <div><dt className="text-muted-foreground">{k}</dt><dd className="text-base font-semibold tabular-nums">{v.toLocaleString('en')}</dd></div>
}

// ------------------------------------------------------------------------------------------------ the table
/** The event table with expandable rows; `extra` passes the DataTable's paging, states and empty view. */
export function EventTable(props: Omit<DataTableProps<SecurityEvent>, 'columns' | 'rowKey' | 'label' | 'cards'> & { label: string }) {
  const ui = useSecurityUi()
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = useCallback((e: SecurityEvent) => setOpen((s) => { const n = new Set(s); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n }), [])
  const actions = useCallback((e: SecurityEvent) => <RowActions e={e} />, [])
  const columns = useMemo(() => eventColumns(ui.screen, actions), [ui.screen, actions])
  const card = useMemo(() => eventCard(ui.screen, actions), [ui.screen, actions])
  return (
    <DataTable<SecurityEvent> {...props} columns={columns} rowKey={(e) => e.id} cards={{ render: card }} dense
      onRowClick={toggle} isExpanded={(e) => open.has(e.id)} renderExpanded={(e) => <EventDetail e={e} />}
      rowLabel={(e) => `${e.label}, ${e.account ?? e.path ?? ''} ${e.ip ? `from ${e.ip}` : ''}, ${fullDate(e.time, { seconds: true })}`}
      rowProps={(e) => ({ 'data-kind': e.kind, 'data-result': e.result ?? undefined, 'data-hit': e.hit, 'data-ip': e.ip ?? undefined, ...props.rowProps?.(e, 0) })} />
  )
}

// ------------------------------------------------------------------------------------------------ live
const MAX_LIVE = 500
const mergeLive = (news: SecurityEvent[], cur: SecurityEvent[]) => { const ids = new Set(news.map((e) => e.id)); return [...news, ...cur.filter((e) => !ids.has(e.id))].slice(0, MAX_LIVE) }
const liveId = (e: SecurityEvent) => e.id

/**
 * The live list of a screen: the last hour first, then the stream (Server-Sent Events) with the filters; a folded event
 * that repeats moves to the top with its new count. While you point at the list or scroll down it pauses (new events
 * wait), and resumes when you leave.
 */
export function useSecurityLive(screen: SecurityScreen, query: ApiQuery, enabled: boolean) {
  const live = useMemo(() => { const q = { ...query }; delete q.range; delete q.from; delete q.to; delete q.page; delete q.pageSize; return q }, [query])
  const key = JSON.stringify(live)
  const list = useLiveRows(mergeLive, liveId)
  const mode = useEventStream(enabled ? (alive) => {
    list.clear()
    const add = (items: SecurityEvent[]) => { if (alive() && items.length) list.add(items) }
    return {
      start: async () => add((await securityApi.list(screen, { ...live, range: '1h', page: 1, pageSize: 50 })).events),
      url: () => securityApi.liveUrl(screen, live),
      on: { event: (data) => add([JSON.parse(data)]), update: (data) => add([JSON.parse(data)]) },
      poll: async () => add((await securityApi.list(screen, { ...live, range: '15m', page: 1, pageSize: 100 })).events),
      pollMs: 5000,
    }
  } : null, `${screen} ${key}`)
  // Pause while pointing at the list or scrolled down; resume on leaving (only a pause this hook made).
  const auto = useRef(false)
  const hold = useCallback(() => { if (!list.paused) { auto.current = true; list.pause() } }, [list])
  const release = useCallback(() => { if (auto.current) { auto.current = false; list.resume() } }, [list])
  const [hovering, setHovering] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const on = () => setScrolled(window.scrollY > 160)
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [enabled])
  useEffect(() => { if (!enabled) return; if (hovering || scrolled) hold(); else release() }, [hovering, scrolled, enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  const manualPause = useCallback(() => { auto.current = false; list.pause() }, [list])
  const resume = useCallback(() => { auto.current = false; list.resume() }, [list])
  return {
    mode, rows: list.rows, waiting: list.waiting.length, paused: list.paused, autoPaused: list.paused && auto.current, fresh: list.fresh, clear: list.clear,
    pause: manualPause, resume, hoverProps: { onPointerEnter: () => setHovering(true), onPointerLeave: () => setHovering(false) },
  }
}

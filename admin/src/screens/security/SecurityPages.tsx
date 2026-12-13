// TES-767: Server admin › Security › Live traffic: the Traffic tab (the firewall module) and the Sign-ins tab (core; TES-825,
// its own page before). One page frame for both:
// the filters in the URL, the client sheet (?client=…), the Block dialog, the summary and the event list, as a paged
// list of a period or live (Server-Sent Events). Agents use list_sign_ins, list_traffic, block_client, unblock_client.
import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Ban, LogIn, Play, Radio, ShieldAlert, Trash2 } from 'lucide-react'
import { Navigate, useNavigate } from 'react-router'
import { useInstanceModuleOn } from '@/lib/modules'
import { useUrlFilters } from '@/lib/url-filters'
import { SECURITY_FILTER_SPEC, securityApi, securityKeys, type SecurityScreen } from '@/lib/security'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { EmptyState, PageHeader } from '@/components/app/layout'
import { Kbd } from '@/components/app/common'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fmtCount } from '@/lib/analytics-filters'
import { cn } from '@/lib/utils'
import { adminHref, useAdminSub } from '@/screens/instance/nav'
import { useTableState } from '@/components/app/data-table'
import { SecurityUiProvider, useSecurityUi, type SecurityUi } from './parts'
import { SecurityFilterBar } from './FilterBar'
import { SecuritySummary } from './Summary'
import { EventTable, useSecurityLive } from './EventTable'
import { ClientSheet } from './ClientSheet'
import { useBlockDialog } from './BlockDialog'
import { BansSheet, useBans } from './BansSheet'
import { SecuritySettingsButton } from './SettingsPopover'

/** The frame both pages share: the context, the client sheet and the Block dialog. */
function SecurityFrame({ screen, children }: { screen: SecurityScreen; children: ReactNode }) {
  const filters = useUrlFilters(SECURITY_FILTER_SPEC)
  const firewallOn = useInstanceModuleOn('firewall') === true
  const block = useBlockDialog()
  const client = filters.params.get('client')
  const ui = useMemo<SecurityUi>(() => ({
    screen, filters, firewallOn,
    openClient: (ip, account) => filters.set({ client: ip, account: account ?? null }),
    openBlock: block.open,
  }), [screen, filters, firewallOn, block.open])
  return (
    <SecurityUiProvider value={ui}>
      {children}
      <ClientSheet ip={client} account={filters.params.get('account')} firewallOn={firewallOn} onClose={() => filters.set({ client: null, account: null })}
        onBlock={block.open} onSeeAll={(v) => filters.drill('ip', v)} />
      {block.element}
    </SecurityUiProvider>
  )
}

type Live = ReturnType<typeof useSecurityLive>

/** The live state, run by the page: the switch in the filter bar shows it and the list draws its rows. */
function usePageLive(screen: SecurityScreen, on: boolean, all?: boolean) {
  const ui = useFiltersOnly()
  const query = useMemo(() => ({ ...ui.query, ...(all ? { all: 'true' } : {}) }), [ui.query, all])
  return useSecurityLive(screen, query, on)
}

function PagedList({ screen, all }: { screen: SecurityScreen; all?: boolean }) {
  const ui = useFiltersOnly()
  const t = useTableState({ defaultSort: 'time', resetOn: [ui.query, all] })
  const args = { ...ui.query, ...t.query, ...(all ? { all: 'true' } : {}) }
  const q = useQuery({ queryKey: securityKeys.of(screen, 'list', args), queryFn: () => securityApi.list(screen, args), placeholderData: (prev) => prev, refetchInterval: t.page === 1 ? 15_000 : false })
  const filtered = Object.keys(ui.f.dims).length > 0 || !!ui.f.q
  return (
    <>
      {q.data?.ignoredFilters?.length ? <p className="text-xs text-amber-800 dark:text-amber-300" role="status">All traffic cannot filter by {q.data.ignoredFilters.join(', ')}; those filters are left out.</p> : null}
      <EventTable label={screen === 'sign-ins' ? 'Sign-in events' : 'Traffic events'} rows={q.data?.events} total={q.data?.total} state={t} loading={q.isLoading} fetching={q.isFetching && !q.isLoading}
        error={q.error} onRetry={() => q.refetch()} itemLabel="events" pageKeys testId="security-events"
        empty={<EmptyState icon={screen === 'sign-ins' ? LogIn : ShieldAlert} title={filtered ? 'No event matches these filters' : screen === 'sign-ins' ? 'No sign-in attempts in this period' : 'No security traffic in this period'}
          action={filtered ? <Button size="sm" variant="outline" onClick={() => ui.clearAll()}>Clear filters</Button> : undefined}>
          {filtered ? 'Widen the period or remove a filter.' : screen === 'sign-ins' ? 'Every sign-in, failed attempt and sign-in link shows up here within a second.' : 'Firewall decisions, probes of secret paths, refused requests and bans show up here as they happen.'}
        </EmptyState>}
        footer={<span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="hidden items-center gap-1 sm:inline-flex"><Kbd>j</Kbd><Kbd>k</Kbd> move · <Kbd>Enter</Kbd> details · <Kbd>/</Kbd> search</span>
          <span>{all ? q.data?.note : 'Repeats within a minute are one row with a count. No password, token or code is ever stored.'}</span></span>} />
    </>
  )
}

/** The live list: its rows and, while it is held (pointing at it or scrolled down), Resume with the rows that wait. */
function LiveList({ screen, live }: { screen: SecurityScreen; live: Live }) {
  return (
    <div className="space-y-2" data-testid="security-live">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        {live.paused && <>
          <span className="text-xs text-muted-foreground" role="status">{live.autoPaused ? 'Held while you read; move away to go on.' : 'Paused.'}</span>
          <Button size="sm" onClick={live.resume} data-testid="security-live-resume"><Play />Resume{live.waiting > 0 && <span className="rounded-full bg-primary-foreground/20 px-1.5 text-[11px] tabular-nums">{fmtCount(live.waiting)} new</span>}</Button>
        </>}
        <span className="text-xs text-muted-foreground sm:ml-auto">{live.rows.length.toLocaleString('en')} shown · newest first · at most 500</span>
        <Button size="sm" variant="ghost" onClick={live.clear} disabled={!live.rows.length}><Trash2 />Clear</Button>
      </div>
      <div {...live.hoverProps}>
        <EventTable label={screen === 'sign-ins' ? 'Live sign-in events' : 'Live traffic'} rows={live.rows} loading={live.mode === 'connecting' && !live.rows.length} maxHeight="calc(100svh - 16rem)" testId="security-events"
          rowProps={(e) => ({ className: live.fresh.has(e.id) ? 'animate-in fade-in slide-in-from-top-1 duration-500 motion-reduce:animate-none' : undefined })}
          empty={<EmptyState icon={Radio} title="Waiting for events">{live.paused ? 'Resume to see new events.' : 'New events that match the filters appear here as they happen.'}</EmptyState>} />
      </div>
    </div>
  )
}

// The lists read only the filters from the context (the frame owns them).
const useFiltersOnly = () => useSecurityUi().filters

/**
 * TES-825: the one live control. Off: the period's list. On: the events as they happen, and the switch says how
 * (Live, checking every 5 s, connecting, held while you read); the status light is a real status, not decoration.
 */
function LiveSwitch({ on, onChange, live }: { on: boolean; onChange: (v: boolean) => void; live: Live }) {
  const ok = live.mode === 'live' || live.mode === 'polling'
  const label = !on ? 'Live' : live.paused ? 'Live: held' : live.mode === 'live' ? 'Live' : live.mode === 'polling' ? 'Live (every 5 s)' : live.mode === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'
  return (
    <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm" title={on ? 'Showing events as they happen; turn off for the period\'s list' : 'Show events as they happen; the period does not apply'}>
      <Switch checked={on} onCheckedChange={onChange} aria-label="Live" data-testid="security-live-toggle" />
      {on && (
        <span className="relative flex size-2" aria-hidden data-testid="live-status" data-mode={live.paused ? 'paused' : live.mode}>
          {!live.paused && ok && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:hidden" />}
          <span className={cn('relative inline-flex size-2 rounded-full', live.paused ? 'bg-muted-foreground' : ok ? 'bg-emerald-500' : 'bg-amber-500')} />
        </span>
      )}
      <span role="status" aria-live="polite">{label}</span>
    </label>
  )
}

// ------------------------------------------------------------------------------------------------ the page
/**
 * TES-825: Server admin › Live traffic, with two tabs: Traffic (/instance/traffic, the firewall module) and Sign-ins
 * (/instance/traffic/sign-ins, core; /instance/sign-ins before). While the firewall is off, the page is Sign-ins only.
 */
export function LiveTrafficPanel() {
  const sub = useAdminSub()
  const firewallOn = useInstanceModuleOn('firewall')
  if (firewallOn === undefined) return null
  const tab: SecurityScreen = sub === 'sign-ins' || !firewallOn ? 'sign-ins' : 'traffic'
  if (sub && sub !== 'sign-ins' && sub !== 'requests') return <Navigate to={adminHref('traffic')} replace />
  return (
    <SecurityFrame screen={tab} key={tab}>
      {tab === 'sign-ins' ? <SignIns tabs={firewallOn} /> : <Traffic />}
    </SecurityFrame>
  )
}

const PAGE_DESCRIPTION = 'What reaches this server as it happens: firewall decisions, probes of secret paths, refused requests, bans and every sign-in attempt. Block a client in two clicks.'
const SIGN_INS_DESCRIPTION = 'Every attempt to sign in to this server: who, from where, with what, and how it ended. Unknown accounts included; passwords and codes never.'

function PageTabs({ current }: { current: SecurityScreen }) {
  const navigate = useNavigate()
  return (
    <Tabs value={current} onValueChange={(v) => navigate(v === 'sign-ins' ? adminHref('traffic', 'sign-ins') : adminHref('traffic'))}>
      <TabsList aria-label="Live traffic pages">
        <TabsTrigger value="traffic" data-testid="traffic-tab-requests">Traffic</TabsTrigger>
        <TabsTrigger value="sign-ins" data-testid="traffic-tab-sign-ins">Sign-ins</TabsTrigger>
      </TabsList>
    </Tabs>
  )
}

function SignIns({ tabs }: { tabs: boolean }) {
  const ui = useSecurityUi()
  const on = ui.filters.params.get('live') === '1'
  const live = usePageLive('sign-ins', on)
  return (
    <div className="space-y-4" data-testid="sign-ins-page">
      <PageHeader title={tabs ? 'Live traffic' : 'Sign-ins'} description={tabs ? PAGE_DESCRIPTION : SIGN_INS_DESCRIPTION} actions={<SecuritySettingsButton />} />
      {tabs && <PageTabs current="sign-ins" />}
      <SecurityFilterBar exportLabel="Sign-in events" live={on}>
        <LiveSwitch on={on} live={live} onChange={(v) => ui.filters.set({ live: v ? '1' : null })} />
      </SecurityFilterBar>
      {!on && <SecuritySummary />}
      {on ? <LiveList screen="sign-ins" live={live} /> : <PagedList screen="sign-ins" />}
    </div>
  )
}

function Traffic() {
  const ui = useSecurityUi()
  const p = ui.filters.params
  // Live by default (?live=0 for the period's list); all traffic reads the analytics request log.
  const on = p.get('live') !== '0'
  const all = p.get('all') === '1'
  const live = usePageLive('traffic', on, all)
  const analyticsOn = useInstanceModuleOn('analytics') === true
  const [bansOpen, setBansOpen] = useState(p.get('bans') === '1')
  const bans = useBans(true)
  return (
    <div className="space-y-4" data-testid="traffic-page">
      <PageHeader title="Live traffic" description={PAGE_DESCRIPTION}
        actions={<>
          <Button size="sm" variant="outline" onClick={() => setBansOpen(true)} data-testid="open-bans"><Ban />Bans{bans.data?.length ? <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{bans.data.length}</span> : null}</Button>
          <SecuritySettingsButton traffic />
        </>} />
      <PageTabs current="traffic" />
      <SecurityFilterBar exportLabel={all ? null : 'Traffic events'} live={on}>
        <LiveSwitch on={on} live={live} onChange={(v) => ui.filters.set({ live: v ? null : '0' })} />
        {analyticsOn && (
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm" title="Every request from the analytics request log, not only security traffic">
            <Switch checked={all} onCheckedChange={(v) => ui.filters.set({ all: v ? '1' : null })} aria-label="All traffic" data-testid="security-all-toggle" /><span>All traffic</span>
          </label>
        )}
      </SecurityFilterBar>
      {!on && !all && <SecuritySummary />}
      {on ? <LiveList screen="traffic" live={live} /> : <PagedList screen="traffic" all={all} />}
      <BansSheet open={bansOpen} onOpenChange={setBansOpen} onClient={(ip) => { setBansOpen(false); ui.openClient(ip) }} />
    </div>
  )
}

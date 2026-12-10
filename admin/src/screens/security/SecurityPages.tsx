// TES-767: Server admin › Security › Sign-ins (core) and Live traffic (the firewall module). One page frame for both:
// the filters in the URL, the client sheet (?client=…), the Block dialog, the summary and the event list, as a paged
// list of a period or live (Server-Sent Events). Agents use list_sign_ins, list_traffic, block_client, unblock_client.
import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Ban, LogIn, Radio, ShieldAlert, Trash2 } from 'lucide-react'
import { useInstanceModuleOn } from '@/lib/modules'
import { useUrlFilters } from '@/lib/url-filters'
import { SECURITY_FILTER_SPEC, securityApi, securityKeys, type SecurityScreen } from '@/lib/security'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { EmptyState, PageHeader } from '@/components/app/layout'
import { Kbd } from '@/components/app/common'
import { LiveControls } from '@/components/app/LiveControls'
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

/** A paged list of the period, or the live list. */
function EventList({ screen, live, all }: { screen: SecurityScreen; live: boolean; all?: boolean }) {
  return live ? <LiveList screen={screen} all={all} /> : <PagedList screen={screen} all={all} />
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

function LiveList({ screen, all }: { screen: SecurityScreen; all?: boolean }) {
  const ui = useFiltersOnly()
  const query = useMemo(() => ({ ...ui.query, ...(all ? { all: 'true' } : {}) }), [ui.query, all])
  const live = useSecurityLive(screen, query, true)
  return (
    <div className="space-y-2" data-testid="security-live">
      <div className="flex flex-wrap items-center gap-2">
        <LiveControls mode={live.mode} paused={live.paused} waiting={live.waiting} onPause={live.pause} onResume={live.resume} polling="Live (checking every 5 s)" />
        {live.autoPaused && <span className="text-xs text-muted-foreground" role="status">Paused while you read; move away to resume.</span>}
        <Button size="sm" variant="ghost" onClick={live.clear} disabled={!live.rows.length}><Trash2 />Clear</Button>
        <span className="text-xs text-muted-foreground sm:ml-auto">{live.rows.length.toLocaleString('en')} shown · newest first · at most 500</span>
      </div>
      <div {...live.hoverProps}>
        <EventTable label={screen === 'sign-ins' ? 'Live sign-in events' : 'Live traffic'} rows={live.rows} loading={live.mode === 'connecting' && !live.rows.length} maxHeight="calc(100svh - 16rem)" testId="security-events"
          rowProps={(e) => ({ className: live.fresh.has(e.id) ? 'animate-in fade-in slide-in-from-top-1 duration-500 motion-reduce:animate-none' : undefined })}
          empty={<EmptyState icon={Radio} title="Waiting for events">{live.paused ? 'Paused: resume to see new events.' : 'New events that match the filters appear here as they happen.'}</EmptyState>} />
      </div>
    </div>
  )
}

// The lists read only the filters from the context (the frame owns them).
const useFiltersOnly = () => useSecurityUi().filters

function LiveSwitch({ live, onChange, label = 'Live' }: { live: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm" title="Show events as they happen; the period does not apply">
      <Switch checked={live} onCheckedChange={onChange} aria-label={label} data-testid="security-live-toggle" /><span>{label}</span>
    </label>
  )
}

// ------------------------------------------------------------------------------------------------ Sign-ins
export function SignInsPanel() {
  return <SecurityFrame screen="sign-ins"><SignIns /></SecurityFrame>
}
function SignIns() {
  const ui = useSecurityUi()
  const live = ui.filters.params.get('live') === '1'
  return (
    <div className="space-y-4" data-testid="sign-ins-page">
      <PageHeader title="Sign-ins" description="Every attempt to sign in to this server: who, from where, with what, and how it ended. Unknown accounts included; passwords and codes never." actions={<SecuritySettingsButton />} />
      <SecurityFilterBar exportLabel="Sign-in events" live={live}>
        <LiveSwitch live={live} onChange={(v) => ui.filters.set({ live: v ? '1' : null })} />
      </SecurityFilterBar>
      {!live && <SecuritySummary />}
      <EventList screen="sign-ins" live={live} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Live traffic
export function LiveTrafficPanel() {
  return <SecurityFrame screen="traffic"><Traffic /></SecurityFrame>
}
function Traffic() {
  const ui = useSecurityUi()
  const p = ui.filters.params
  // Live by default (?live=0 for the period's list); all traffic reads the analytics request log.
  const live = p.get('live') !== '0'
  const all = p.get('all') === '1'
  const analyticsOn = useInstanceModuleOn('analytics') === true
  const [bansOpen, setBansOpen] = useState(p.get('bans') === '1')
  const bans = useBans(true)
  return (
    <div className="space-y-4" data-testid="traffic-page">
      <PageHeader title="Live traffic" description="Requests the firewall decided on, probes of secret paths, refused requests, bans and sign-ins, as they happen. Block a client in two clicks."
        actions={<>
          <Button size="sm" variant="outline" onClick={() => setBansOpen(true)} data-testid="open-bans"><Ban />Bans{bans.data?.length ? <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{bans.data.length}</span> : null}</Button>
          <SecuritySettingsButton traffic />
        </>} />
      <SecurityFilterBar exportLabel={all ? null : 'Traffic events'} live={live}>
        <LiveSwitch live={live} onChange={(v) => ui.filters.set({ live: v ? null : '0' })} />
        {analyticsOn && (
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm" title="Every request from the analytics request log, not only security traffic">
            <Switch checked={all} onCheckedChange={(v) => ui.filters.set({ all: v ? '1' : null })} aria-label="All traffic" data-testid="security-all-toggle" /><span>All traffic</span>
          </label>
        )}
      </SecurityFilterBar>
      {!live && !all && <SecuritySummary />}
      <EventList screen="traffic" live={live} all={all} />
      <BansSheet open={bansOpen} onOpenChange={setBansOpen} onClient={(ip) => { setBansOpen(false); ui.openClient(ip) }} />
    </div>
  )
}

// TES-767: the summary of a period: totals as tiles, the timeline as stacked bars, and the top addresses, countries,
// accounts, paths, rules and user agents, each a filter on click (Alt-click leaves it out). GET …/summary.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { securityApi, securityKeys, HITS, HIT_ORDER, type SecurityDim, type Summary, type TopValue } from '@/lib/security'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { ErrorState } from '@/components/app/common'
import { C, Kpi, ListSkeleton, Panel, RankedBars } from '@/screens/analytics/shared'
import { TimeChart, type Series } from '@/screens/analytics/charts'
import { countryName, useSecurityUi } from './parts'

const SIGN_IN_SERIES: (Series & { dim?: { result: string } })[] = [
  { key: 'signIns', label: 'Signed in', color: C.aqua, dim: { result: 'success' } },
  { key: 'failures', label: 'Other failures', color: C.orange }, // failed on an existing account: wrong password or code, disabled, links
  { key: 'lockouts', label: 'Locked out', color: C.critical, dim: { result: 'locked' } },
  { key: 'unknownAccounts', label: 'Unknown account', color: C.violet, dim: { result: 'unknown_account' } },
]
const HIT_COLOR = { person: C.blue, bot: C.teal, agent: C.violet, warning: C.warning, blocked: C.critical }
const TRAFFIC_SERIES: Series[] = HIT_ORDER.map((h) => ({ key: h, label: HITS[h].label, color: HIT_COLOR[h] }))

const TOPS: Record<'sign-ins' | 'traffic', { key: string; title: string; dim: SecurityDim; mono?: boolean }[]> = {
  'sign-ins': [{ key: 'ips', title: 'Addresses', dim: 'ip', mono: true }, { key: 'accounts', title: 'Accounts', dim: 'account' }, { key: 'countries', title: 'Countries', dim: 'country' }, { key: 'userAgents', title: 'User agents', dim: 'userAgent' }],
  traffic: [{ key: 'ips', title: 'Addresses', dim: 'ip', mono: true }, { key: 'paths', title: 'Paths', dim: 'path', mono: true }, { key: 'rules', title: 'Firewall rules', dim: 'rule', mono: true }, { key: 'userAgents', title: 'User agents', dim: 'userAgent' }],
}

export function SecuritySummary() {
  const { screen, filters } = useSecurityUi()
  const q = useQuery({ queryKey: securityKeys.of(screen, 'summary', filters.query), queryFn: () => securityApi.summary(screen, filters.query), placeholderData: (prev) => prev, refetchInterval: 30_000 })
  const s = q.data
  const series = screen === 'sign-ins' ? SIGN_IN_SERIES : TRAFFIC_SERIES
  const data = useMemo(() => (s?.timeline ?? []).map((p) => ({ ...p, t: Date.parse(p.time) })), [s])
  if (q.error && !s) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  const total = (k: string) => s?.totals[k] ?? 0
  return (
    <div className="space-y-3" data-testid="security-summary">
      <div className={cn('grid gap-2 sm:gap-3', screen === 'sign-ins' ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-3 md:grid-cols-5')}>
        {screen === 'sign-ins'
          ? SIGN_IN_SERIES.map((x) => <Kpi key={x.key} label={x.label} value={total(x.key).toLocaleString('en')} loading={!s} onClick={x.dim ? () => filters.drill('result', x.dim!.result) : undefined} />)
          : HIT_ORDER.map((h) => { const H = HITS[h].icon; return <Kpi key={h} label={HITS[h].label} icon={<H className="size-3.5" aria-hidden />} value={total(h).toLocaleString('en')} loading={!s} onClick={() => filters.drill('hit', h)} /> })}
      </div>
      <Panel title={screen === 'sign-ins' ? 'Sign-in attempts' : 'Security traffic'} description={s ? `Per ${stepWord(s.range.interval)}` : undefined}>
        {!s ? <Skeleton className="h-[220px]" /> : <TimeChart data={data} interval={s.range.interval ?? 3600} kind="bar" stacked series={series} label={screen === 'sign-ins' ? 'Sign-in attempts over time' : 'Security traffic over time'} />}
      </Panel>
      <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
        {TOPS[screen].map((t) => <Top key={t.key} title={t.title} dim={t.dim} rows={s?.top[t.key]} />)}
      </div>
    </div>
  )
}

const stepWord = (s?: number) => (s === 60 ? 'minute' : s === 600 ? '10 minutes' : s === 86400 ? 'day' : 'hour')

function Top({ title, dim, rows }: { title: string; dim: SecurityDim; rows: Summary['top'][string] | undefined }) {
  const { filters } = useSecurityUi()
  const label = (r: TopValue) => {
    if (dim === 'country') return `${countryName(r.value)} (${r.value})`
    if (dim === 'userAgent') return r.label ?? r.value ?? ''
    if (dim === 'ip' && r.label) return `${r.value} · ${r.label}`
    return r.value ?? ''
  }
  return (
    <Panel title={title} description="Click to filter; Alt-click to leave out">
      {!rows ? <ListSkeleton /> : !rows.length ? <p className="text-sm text-muted-foreground">None in this period.</p> : (
        <RankedBars label={title} rows={rows.filter((r) => r.value !== null).slice(0, 6).map((r) => ({ key: r.value!, label: <span className={dim === 'ip' || dim === 'path' || dim === 'rule' ? 'font-mono text-xs' : undefined} title={r.value ?? ''}>{label(r)}</span>, value: r.count, display: r.count.toLocaleString('en'), title: `Show only ${r.value} (Alt-click to leave it out)` }))}
          onSelect={(key, e) => filters.drill(dim, key, e.altKey)} />
      )}
    </Panel>
  )
}

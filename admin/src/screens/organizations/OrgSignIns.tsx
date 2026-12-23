// Organization settings › Sign-ins (administrators): sign-ins and failed attempts of the organization's own members, from
// the server's security log. The server decides what is in it (src/security/organization.ts): members only, since they
// joined, with shortened addresses. Filters (period, person, result) are in the URL; a sign-in alert links here.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { LogIn, RefreshCw, UserRound } from 'lucide-react'
import { orgApi, orgKeys } from '@/lib/organizations'
import { SECURITY_RANGES, factorLabel, methodLabel, securityApi, securityKeys, type MemberSignIn } from '@/lib/security'
import { useUrlFilters, type UrlFilterSpec } from '@/lib/url-filters'
import { fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { PeriodPicker } from '@/components/app/filter-bar'
import { EmptyState } from '@/components/app/common'
import { PersonCell } from '@/components/app/UserAvatar'
import { SettingsHeader } from '@/screens/settings/shared'
import { ResultBadge, When, countryName } from '@/screens/security/parts'
import { IdsFilter } from '@/screens/identity/UserFilters'
import { useOrg } from './context'

const FILTERS: UrlFilterSpec<never> = { dims: [], ranges: SECURITY_RANGES, defaultRange: '7d', viewParams: new Set(['page', 'pageSize']) }

/** What a result means for the person, or what they can do next: the badge says only what happened. */
const NEXT: Record<string, string> = {
  two_factor: 'Only the code was wrong',
  locked: 'Wait 15 minutes, then try again',
  rate_limited: 'The password was not checked',
  account_disabled: 'A server administrator can enable it',
  account_inactive: 'The account is not set up yet',
  link_expired: 'Ask for a new link',
  link_used: 'A link works once; ask for a new one',
  link_invalid: 'Ask for a new link',
  other_browser: 'Open it in the browser that asked for it',
}

const how = (e: MemberSignIn) => [methodLabel(e.method), e.factor === 'totp' ? 'code' : factorLabel(e.factor)?.toLowerCase()].filter(Boolean).join(' + ')
const client = (e: MemberSignIn) => [e.client.browser, e.client.os].filter(Boolean).join(' on ') || 'Unknown browser'

const columns: Column<MemberSignIn>[] = [
  { id: 'time', header: 'Time', width: '7rem', cell: (e) => <When iso={e.time} count={e.count} last={e.lastTime} /> },
  { id: 'person', header: 'Person', primary: true, cell: (e) => <div className="max-w-46"><PersonCell name={e.user.name} email={e.user.email} /></div> },
  { id: 'result', header: 'Result', cell: (e) => (
    <span className="block max-w-46 min-w-34"><ResultBadge e={{ result: e.result, label: e.label, kind: 'sign_in' }} drill={false} />
      {e.result && NEXT[e.result] && <span className="mt-0.5 block text-xs text-pretty text-muted-foreground">{NEXT[e.result]}</span>}</span>
  ) },
  { id: 'how', header: 'Method and browser', showFrom: 'md', cell: (e) => <TwoLines a={how(e)} b={client(e)} /> },
  { id: 'from', header: 'From', showFrom: 'xl', cell: (e) => <From e={e} /> },
]

export function OrgSignIns() {
  const { oid, org } = useOrg()
  const { f, query, params, set } = useUrlFilters(FILTERS)
  const user = params.get('user'), failed = params.get('result') === 'failed'
  const filters = useMemo(() => ({ ...query, user: user ?? undefined, result: failed ? 'failed' : undefined }), [query, user, failed])
  const t = useTableState({ defaultSort: 'time', resetOn: [filters] })
  const args = { ...filters, ...t.query }
  const q = useQuery({ queryKey: securityKeys.of('organization', oid, args), queryFn: () => securityApi.memberSignIns(oid, args), placeholderData: (prev) => prev })
  const members = useQuery({ queryKey: orgKeys.members(oid), queryFn: () => orgApi.members(oid) })
  const people = useMemo(() => {
    const list = (members.data?.members ?? []).map((m) => ({ id: m.userId, name: m.name || m.email, hint: m.name ? m.email : undefined }))
    return user && !list.some((m) => m.id === user) ? [...list, { id: user, name: members.isLoading ? 'Loading…' : 'Not a member', hint: undefined }] : list
  }, [members.data, members.isLoading, user])
  const filtered = !!user || failed
  return (
    <div className="space-y-4" data-testid="org-sign-ins">
      <SettingsHeader title="Sign-ins" description={`When members of ${org.name} signed in to this server, and the attempts that failed.`} />
      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
        <PeriodPicker value={f} ranges={SECURITY_RANGES} onChange={set} />
        <IdsFilter single size="sm" label="Person" plural="people" icon={UserRound} options={people} loading={members.isLoading} value={user ? [user] : []} onChange={([id]) => set({ user: id ?? null })} testId="sign-ins-person" />
        <Select value={failed ? 'failed' : 'all'} onValueChange={(v) => set({ result: v === 'failed' ? 'failed' : null })}>
          <SelectTrigger size="sm" className="w-40" aria-label="Filter by result" data-testid="sign-ins-result"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All results</SelectItem><SelectItem value="failed">Failed only</SelectItem></SelectContent>
        </Select>
        {filtered && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => set({ user: null, result: null })}>Clear</Button>}
        <Button variant="ghost" size="sm" className="sm:ml-auto" onClick={() => void q.refetch()} disabled={q.isFetching} aria-label="Refresh" title="Refresh"><RefreshCw className={cn(q.isFetching && 'animate-spin')} /></Button>
      </div>
      <DataTable<MemberSignIn> label="Sign-ins" testId="org-sign-ins-table" columns={columns} rows={q.data?.signIns} total={q.data?.total} state={t} loading={q.isLoading} fetching={q.isFetching && !q.isLoading}
        error={q.error} onRetry={() => void q.refetch()} rowKey={(e) => `${e.time} ${e.user.id} ${e.result} ${e.address} ${e.client.browser} ${e.count}`} itemLabel="sign-ins" maxHeight={null}
        rowLabel={(e) => `${e.label}, ${e.user.name || e.user.email}, ${fullDate(e.time, { seconds: true })}`} rowProps={(e) => ({ 'data-result': e.result ?? undefined, 'data-user': e.user.email })}
        empty={<EmptyState icon={LogIn} title={failed ? 'No failed attempts in this period' : 'No sign-ins in this period'}
          action={filtered ? <Button size="sm" variant="outline" onClick={() => set({ user: null, result: null })}>Clear filters</Button> : undefined}>
          {failed ? 'An attempt with a mistyped email address is not listed. Ask the person which address they use.' : 'People who are signed in already appear when they sign in again.'}
        </EmptyState>}
        footer={q.data ? `Kept for ${q.data.retentionDays} ${q.data.retentionDays === 1 ? 'day' : 'days'}, from the day a person joined. Addresses are shortened.` : undefined} />
    </div>
  )
}

function TwoLines({ a, b }: { a: string; b: string }) {
  return <span className="block max-w-34 min-w-0"><span className="block truncate text-sm" title={a}>{a}</span><span className="block truncate text-xs text-muted-foreground" title={b}>{b}</span></span>
}

/** The country, when the server knows it, and the shortened address. */
function From({ e }: { e: MemberSignIn }) {
  const country = countryName(e.country)
  if (!country && !e.address) return <span className="text-muted-foreground">–</span>
  return (
    <span className="block max-w-32 min-w-0">
      {country && <span className="block truncate text-sm" title={country}>{country}</span>}
      {e.address && <span className="block truncate font-mono text-xs text-muted-foreground" title={e.address}>{e.address}</span>}
    </span>
  )
}

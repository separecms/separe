// TES-767: the one client detail (Sign-ins, Live traffic): an address's network, host name, place and network owner
// (RDAP, looked up only on click), its attempts in the last hour and day, the accounts it tried, the addresses that
// tried the same account, its user agents, the bans and rules that cover it, and Block, Unblock and See all.
// GET /v1/instance/security/clients/:ip; agents use list_traffic { client }.
import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Ban, Globe, ListFilter, Loader2, Search, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { securityApi, securityKeys, type ClientDetail } from '@/lib/security'
import { fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton, ErrorState } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { countryName } from './parts'

export function ClientSheet({ ip, account, onClose, onBlock, onSeeAll, firewallOn }: {
  ip: string | null; account?: string | null; onClose: () => void
  onBlock?: (target: string, network?: string | null) => void
  /** Show every event of the address (or network) in the list. */
  onSeeAll?: (value: string) => void
  firewallOn: boolean
}) {
  const q = useQuery({ queryKey: securityKeys.of('client', ip, account ?? null), queryFn: () => securityApi.client(ip!, account), enabled: !!ip })
  const c = q.data
  return (
    <Sheet open={!!ip} onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-md" data-testid="client-sheet">
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2 font-mono text-base">{ip}{ip && <CopyButton text={ip} label="Copy" size="xs" variant="ghost" />}</SheetTitle>
          <SheetDescription>{c ? [c.hostName, [c.city, countryName(c.country)].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'No host name or place known' : 'Who this client is and what it did'}</SheetDescription>
          {ip && (
            <div className="flex flex-wrap gap-2 pt-2">
              {firewallOn && onBlock && <Button size="sm" variant="destructive" onClick={() => onBlock(ip, c?.network)} data-testid="client-block"><Ban />Block…</Button>}
              {onSeeAll && <Button size="sm" variant="outline" onClick={() => { onSeeAll(ip); onClose() }}><ListFilter />See all from this address</Button>}
              {onSeeAll && c?.network && <Button size="sm" variant="ghost" onClick={() => { onSeeAll(c.network!); onClose() }}>Its network</Button>}
            </div>
          )}
        </SheetHeader>
        <div className="space-y-5 p-4">
          {q.isLoading ? <div className="space-y-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12" />)}</div>
            : q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
            : c && <Detail c={c} firewallOn={firewallOn} />}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function Detail({ c, firewallOn }: { c: ClientDetail; firewallOn: boolean }) {
  return (
    <>
      <Section title="Activity" note={`From the security log (kept ${c.retentionDays} day${c.retentionDays === 1 ? '' : 's'}).`}>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Num label="Events, last hour" value={c.counts.lastHour} />
          <Num label="Events, 24 hours" value={c.counts.last24h} />
          <Num label="Failed sign-ins, 24 h" value={c.counts.failed24h} warn={c.counts.failed24h >= 5} />
          <Num label="Sign-in attempts, 24 h" value={c.counts.signIns24h} />
          <Num label="Accounts tried" value={c.accountsTotal} warn={c.accountsTotal >= 3} />
          {c.network24h && <Num label="Its network, 24 h" value={c.network24h.last24h} />}
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">First seen <TimeAgo date={c.firstSeen} fallback="never" />, last seen <TimeAgo date={c.lastSeen} fallback="never" />.</p>
      </Section>

      <Section title="Network">
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
          <Row k="Network">{c.network ? <span className="font-mono text-xs">{c.network}</span> : '–'}</Row>
          <Row k="Host name">{c.reverseDns === 'off' ? <span className="text-muted-foreground">Reverse DNS is off</span> : c.hostName ? <span className="font-mono text-xs break-all">{c.hostName}</span> : <span className="text-muted-foreground">None</span>}</Row>
          <Row k="Place">{[c.city, c.region, countryName(c.country)].filter(Boolean).join(', ') || <span className="text-muted-foreground">Unknown (no GeoIP database, or a private address)</span>}</Row>
          {c.asn && <Row k="Provider">{c.asn}</Row>}
        </dl>
        <Rdap ip={c.ip} />
      </Section>

      {(c.accounts.length > 0 || c.account) && (
        <Section title="Accounts" note={c.accountsTotal > c.accounts.length ? `${c.accountsTotal} in all; the 20 most tried.` : undefined}>
          <ul className="space-y-1 text-sm">
            {c.accounts.map((a) => (
              <li key={a.account} className="flex items-center justify-between gap-3">
                {a.userId ? <Link to={`/instance/users/${encodeURIComponent(a.userId)}`} className="min-w-0 truncate underline-offset-4 hover:underline">{a.account}</Link> : <span className="min-w-0 truncate">{a.account} <span className="text-xs text-muted-foreground">(no account)</span></span>}
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{a.count}×</span>
              </li>
            ))}
          </ul>
          {c.account && (
            <div className="mt-3">
              <p className="text-xs font-medium text-muted-foreground">Other addresses that tried {c.account.address} (24 h): {c.account.ipsTotal}</p>
              <ul className="mt-1 space-y-1 text-sm">
                {c.account.ips.map((x) => <li key={x.ip} className="flex justify-between gap-3"><span className="font-mono text-xs">{x.ip}{x.country ? ` (${x.country})` : ''}</span><span className="text-xs text-muted-foreground tabular-nums">{x.count}×{x.failed ? `, ${x.failed} failed` : ''}</span></li>)}
              </ul>
            </div>
          )}
        </Section>
      )}

      {c.userAgents.length > 0 && (
        <Section title="User agents">
          <ul className="space-y-1.5 text-sm">
            {c.userAgents.map((u) => (
              <li key={u.userAgent} className="min-w-0">
                <p className="flex justify-between gap-3"><span className="truncate">{u.bot ? `${u.bot.name} (${u.bot.category})` : u.label}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{u.count}×</span></p>
                <p className="truncate font-mono text-[11px] text-muted-foreground" title={u.userAgent}>{u.userAgent}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Firewall">
        <Firewall c={c} firewallOn={firewallOn} />
      </Section>
    </>
  )
}

function Firewall({ c, firewallOn }: { c: ClientDetail; firewallOn: boolean }) {
  const qc = useQueryClient()
  const lift = useMutation({
    mutationFn: (b: { target: string; scope: string }) => securityApi.unblock(b),
    onSuccess: (_r, b) => { toast.success(`Unblocked ${b.target}`); qc.invalidateQueries({ queryKey: securityKeys.all }) },
    onError: (e) => toast.error(describeError(e).title, { description: describeError(e).description }),
  })
  const { bans, rules } = c.firewall
  return (
    <div className="space-y-2 text-sm">
      {!bans.length && !rules.length && <p className="flex items-center gap-1.5 text-muted-foreground"><ShieldCheck className="size-4" aria-hidden />No ban or rule names this address.</p>}
      {bans.map((b) => (
        <div key={`${b.scope}-${b.target}`} className="rounded-lg border p-2.5" data-testid="client-ban">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5"><ToneBadge tone="bad" className="gap-1"><Ban className="size-3" aria-hidden />Banned</ToneBadge><span className="font-mono text-xs">{b.target}</span></span>
            {firewallOn && <Button size="xs" variant="outline" disabled={lift.isPending} onClick={() => lift.mutate({ target: b.target, scope: b.scope ?? 'instance' })}>Unblock</Button>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{b.reason} · {b.scope ? `project ${b.scope}` : 'the whole server'} · until {fullDate(b.until)} · {b.hits} hit{b.hits === 1 ? '' : 's'}{b.auto ? ' · automatic' : ''}</p>
        </div>
      ))}
      {rules.map((r) => (
        <p key={`${r.scope}-${r.ruleId}-${r.entry}`} className="text-xs"><ToneBadge tone={r.action === 'allow' ? 'ok' : 'bad'}>{r.action === 'allow' ? 'Allowed' : 'Blocked'}</ToneBadge> by rule <span className="font-mono">{r.ruleId}</span> ({r.entry}){r.scope ? ` in project ${r.scope}` : ''}</p>
      ))}
      {c.lastDecision && <p className="text-xs text-muted-foreground">Last decision: {c.lastDecision.action.replace('firewall.', '')}{c.lastDecision.rule ? ` by ${c.lastDecision.rule}` : ''}, <TimeAgo date={c.lastDecision.time} />.</p>}
      <p className="text-xs text-muted-foreground">The server's firewall is {c.firewall.instanceMode === 'enforce' ? 'enforcing its rules' : c.firewall.instanceMode === 'monitor' ? 'in monitor mode (it records, it does not block)' : 'off'}.</p>
    </div>
  )
}

/** The network's owner from RDAP: an outbound query, so only on click (cached a day on the server). */
function Rdap({ ip }: { ip: string }) {
  const [on, setOn] = useState(false)
  const q = useQuery({ queryKey: securityKeys.of('rdap', ip), queryFn: () => securityApi.rdap(ip), enabled: on, retry: false, staleTime: 3600_000 })
  if (!on) return <Button size="sm" variant="outline" className="mt-3" onClick={() => setOn(true)} data-testid="rdap-lookup"><Search />Look up the owner</Button>
  if (q.isLoading) return <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Asking the registry…</p>
  if (q.error) return <p className="mt-3 text-xs text-destructive">{describeError(q.error).title}{describeError(q.error).description ? `: ${describeError(q.error).description}` : ''}</p>
  const r = q.data!
  return (
    <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 rounded-lg border bg-muted/30 p-2.5 text-sm" data-testid="rdap-result">
      <Row k="Owner">{r.owner ?? r.name ?? '–'}</Row>
      {r.range && <Row k="Range"><span className="font-mono text-xs">{r.range}</span></Row>}
      {r.network && <Row k="Network name">{r.network}</Row>}
      {r.country && <Row k="Country">{countryName(r.country)}</Row>}
      {r.abuse && <Row k="Abuse contact"><span className="break-all">{r.abuse}</span></Row>}
      <Row k="Source"><span className="flex items-center gap-1 text-xs text-muted-foreground"><Globe className="size-3" aria-hidden />{r.registry ?? r.source}{r.cached ? ' (cached)' : ''}</span></Row>
    </dl>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </section>
  )
}
function Row({ k, children }: { k: string; children: ReactNode }) {
  return <><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0">{children}</dd></>
}
function Num({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border p-2">
      <dt className="line-clamp-2 break-words text-[11px] leading-tight text-muted-foreground" title={label}>{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value.toLocaleString('en')}{warn && <span className="ml-1 text-xs font-normal text-amber-700 dark:text-amber-400">high</span>}</dd>
    </div>
  )
}

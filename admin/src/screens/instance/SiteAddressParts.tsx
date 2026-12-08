// TES-396 (0.42): parts shared by Server admin › Site address and the first-run wizard: the DNS records to set, the result of a
// reachability check (with the named cause) and what a change affects.
import { CheckCircle2, CircleAlert, CircleX, Info } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { CopyButton } from '@/components/app/common'
import { CAUSE_TITLE, type Affect, type SiteAddressCheck } from '@/lib/siteAddress'

const isIPv6 = (ip: string) => ip.includes(':')

/** The records to add at the DNS provider, from the server's own addresses. */
export function DnsRecords({ host, ips }: { host: string; ips: string[] }) {
  const v4 = ips.filter((i) => !isIPv6(i)), v6 = ips.filter(isIPv6)
  if (!host || !ips.length) return null
  const rows = [...v4.map((ip) => ({ type: 'A', value: ip })), ...v6.map((ip) => ({ type: 'AAAA', value: ip }))]
  return (
    <div className="rounded-lg border bg-muted/30 p-3 text-sm" data-testid="dns-records">
      <p className="font-medium">At your DNS provider</p>
      <p className="mt-0.5 text-xs text-muted-foreground">Create these records, then check. Turn off any proxy (Cloudflare: DNS only) until the certificate exists.</p>
      <ul className="mt-2 space-y-1.5">
        {rows.map((r) => (
          <li key={r.type + r.value} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs">
            <Badge variant="secondary" className="font-mono">{r.type}</Badge>
            <span className="min-w-0 break-all">{host}</span>
            <span className="text-muted-foreground" aria-hidden>→</span>
            <span className="min-w-0 break-all">{r.value}</span>
            <CopyButton text={r.value} size="icon-sm" variant="ghost" label={`Copy the ${r.type} value`} />
          </li>
        ))}
      </ul>
      {!v6.length && <p className="mt-2 text-xs text-muted-foreground">No AAAA record: this server has no public IPv6 address. Remove an old AAAA record if there is one.</p>}
    </div>
  )
}

/** The result of POST /v1/instance/site-address/check (or the checks of a dry run). */
export function CheckResult({ check }: { check: SiteAddressCheck }) {
  const dns = [check.dns.a.length ? `A ${check.dns.a.join(', ')}` : 'no A record', check.dns.aaaa.length ? `AAAA ${check.dns.aaaa.join(', ')}` : 'no AAAA record'].join(' · ')
  return (
    <Alert variant={check.ok ? 'default' : 'destructive'} data-testid="site-check-result" data-ok={check.ok} data-cause={check.cause ?? ''} aria-live="polite">
      {check.ok ? <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" /> : <CircleX />}
      <AlertTitle>{check.ok ? `${check.host} reaches this server` : CAUSE_TITLE[check.cause!] ?? check.message}</AlertTitle>
      <AlertDescription className="space-y-1.5">
        {!check.ok && <p>{check.message}.</p>}
        {check.hint && <p>{check.hint}.</p>}
        <p className="break-words text-xs opacity-80">{check.dns.skipped ? `DNS: ${check.dns.skipped}` : `DNS: ${dns}`}{check.roundTrip.attempts.map((a) => ` · IPv${a.family} ${a.ok ? `ok (${a.ms} ms)` : a.tested ? 'failed' : 'not tested'}`).join('')}</p>
        {check.warnings.map((w) => <p key={w} className="flex gap-1.5 text-xs"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{w}</p>)}
      </AlertDescription>
    </Alert>
  )
}

/** What a change affects (the dry run's `affects`). */
export function AffectsList({ affects }: { affects: Affect[] }) {
  return (
    <ul className="divide-y rounded-lg border text-sm" data-testid="site-affects">
      {affects.map((a) => (
        <li key={a.id} className="flex gap-3 p-3" data-affect={a.id}>
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium">{a.title}{a.count !== undefined && a.count > 0 && <span className="ml-1.5 font-normal text-muted-foreground">({a.count})</span>}</p>
            <p className="text-muted-foreground">{a.impact}</p>
            {!!a.items?.length && <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">{a.items.map((i) => <li key={i} className="break-all">{i}</li>)}</ul>}
          </div>
        </li>
      ))}
    </ul>
  )
}

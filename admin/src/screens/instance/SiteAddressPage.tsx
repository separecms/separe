// TES-396 (0.42): Server admin › Site address. The address of this server (Studio at <address>/admin/, API at /v1, MCP at /mcp):
// where it comes from (the setting, or SEPARE_PUBLIC_URL, which locks it), the previous address that still redirects,
// and the change: check (DNS and a token round-trip), review (what it affects), change (certificate, switch, 301 from
// the old address). API: GET|PUT /v1/instance/site-address, POST …/check, DELETE …/previous. MCP: get_instance_status (site_address),
// call_api PUT /v1/instance/site-address. Guide: docs/self-hosting/site-address.md. TES-417: the project hosts' base domain below it.
// Site address guard: the page leads read-only (the address, its status, the previous address, project hosts); the change sits in a
// collapsed "Change the site address" card at the bottom, and every change asks for a step-up confirmation (StepUpDialog, TES-537).
// TES-399: Check from outside (OutsideCheck.tsx) below the current address, and for a new address after its check.
import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, CircleAlert, ExternalLink, Globe, Loader2, Lock, RefreshCw, SearchCheck, ShieldCheck, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { fullDate } from '@/lib/time'
import { CAUSE_TITLE, siteAddressApi, siteAddressKey, toOrigin, useSiteAddress, type ChangeResult, type SiteAddressCheck, type SiteAddressView } from '@/lib/siteAddress'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ErrorState, PageHeader } from '@/components/app/common'
import { Section } from '@/screens/identity/Shell'
import { FormError } from '@/components/project-setup/parts'
import { AffectsList, CheckResult, DnsRecords } from './SiteAddressParts'
import { ProjectHostsCard } from './ProjectHostsCard' // TES-417
import { OutsideCheck, OutsideCheckCard } from './OutsideCheck' // TES-399
import { useStepUp } from '@/components/identity/StepUp' // site address guard (TES-537: the step-up confirmation)

const SOURCE: Record<SiteAddressView['source'], string> = { stored: 'Setting', env: 'SEPARE_PUBLIC_URL', default: 'Default' }

export function SiteAddressPanel() {
  const q = useSiteAddress()
  return (
    <>
      <PageHeader title="Site address" description="The address of this server: the Studio is at /admin/, the API at /v1 and MCP at /mcp. It is usually set once, in the first-run setup." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? (
        <div className="space-y-4" aria-busy="true"><Skeleton className="h-40" /><Skeleton className="h-56" /></div>
      ) : (
        <>
          <CurrentCard view={q.data} />
          {q.data.locked && <LockedNote view={q.data} />}
          <OutsideCheckCard view={q.data} />
          <ProjectHostsCard view={q.data} />
          {!q.data.locked && <ChangeZone view={q.data} />}
        </>
      )}
    </>
  )
}

function CurrentCard({ view: v }: { view: SiteAddressView }) {
  const qc = useQueryClient()
  const reauth = useStepUp()
  const endRedirect = () => reauth.ask({ action: 'site-address', 
    title: 'Stop redirecting the old address?',
    description: <>Requests to <span className="break-all font-mono">{v.previous!.url}</span> stop being redirected now, and its certificate is not renewed. Links to it break.</>,
    confirmLabel: 'Stop redirecting', destructive: true,
    run: async (r) => { qc.setQueryData(siteAddressKey, await siteAddressApi.endRedirect(r)); toast.success('The old address no longer redirects') },
  })
  return (
    <Section title={<span className="flex items-center gap-2"><Globe className="size-4 text-muted-foreground" />Current address</span>}>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]" data-testid="site-current">
        <dt className="text-muted-foreground">Address</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          <a href={`${v.url}/admin/`} className="break-all font-mono font-medium underline-offset-4 hover:underline" data-testid="site-url">{v.url}</a>
          <Badge variant={v.locked ? 'outline' : 'secondary'} className="gap-1">{v.locked && <Lock className="size-3" />}{SOURCE[v.source]}</Badge>
        </dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd><AddressStatus url={v.url} /></dd>
        <dt className="text-muted-foreground">Certificates</dt>
        <dd>{v.url.startsWith('https://') ? (v.tls.onDemand ? 'Caddy gets them on demand from Let\'s Encrypt' : 'Your proxy provides them') : 'None: the address is not https'}{v.tls.staging && <Badge variant="outline" className="ml-2">Let's Encrypt staging</Badge>}</dd>
        {v.mediaUrl && <><dt className="text-muted-foreground">Media host</dt><dd className="break-all font-mono">{v.mediaUrl}</dd></>}
        {v.previous && (
          <>
            <dt className="text-muted-foreground">Previous address</dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-2" data-testid="site-previous">
              <span className="break-all font-mono">{v.previous.url}</span>
              {v.previous.redirecting
                ? <><span className="text-muted-foreground">redirects here until <time dateTime={v.previous.until} title={fullDate(v.previous.until)}>{fullDate(v.previous.until)}</time></span>
                  <Button variant="ghost" size="sm" onClick={endRedirect} data-testid="site-end-redirect"><Undo2 />Stop redirecting</Button></>
                : <span className="text-muted-foreground">no longer redirected</span>}
            </dd>
          </>
        )}
        {v.pending && <><dt className="text-muted-foreground">Change under way</dt><dd className="break-all font-mono">{v.pending.url} <span className="font-sans text-muted-foreground">(since <TimeAgo date={v.pending.since} />)</span></dd></>}
        {v.updatedAt && <><dt className="text-muted-foreground">Changed</dt><dd><TimeAgo date={v.updatedAt} /></dd></>}
      </dl>
      {reauth.dialog}
    </Section>
  )
}

/** The current address's DNS and round-trip check (POST …/check, read-only), run when the page opens. */
function AddressStatus({ url }: { url: string }) {
  const q = useQuery({ queryKey: ['instance-site-address-status', url], queryFn: () => siteAddressApi.check(url), staleTime: 5 * 60_000, retry: false })
  const again = <Button variant="ghost" size="sm" className="-my-1 h-7" onClick={() => q.refetch()} disabled={q.isFetching} aria-label="Check the address again">{q.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}Check again</Button>
  if (q.isPending) return <span className="flex items-center gap-2 text-muted-foreground" data-testid="site-status" data-state="checking"><Loader2 className="size-4 animate-spin" />Checking DNS and the way in…</span>
  if (q.error) return <span className="flex flex-wrap items-center gap-2 text-muted-foreground" data-testid="site-status" data-state="error"><CircleAlert className="size-4 shrink-0" />Could not check: {describeError(q.error).title}{again}</span>
  const c = q.data
  const dns = c.dns.skipped ? `DNS: ${c.dns.skipped}` : [c.dns.a.length ? `A ${c.dns.a.join(', ')}` : 'no A record', c.dns.aaaa.length ? `AAAA ${c.dns.aaaa.join(', ')}` : null].filter(Boolean).join(' · ')
  return (
    <div className="space-y-1" data-testid="site-status" data-state={c.ok ? 'ok' : 'failed'} data-cause={c.cause ?? ''}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {c.ok ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
        <span className="font-medium">{c.ok ? 'Reaches this server' : CAUSE_TITLE[c.cause!] ?? c.message}</span>
        {again}
      </p>
      <p className="break-words text-xs text-muted-foreground">{dns}</p>
      {!c.ok && c.hint && <p className="text-xs text-muted-foreground">{c.hint}.</p>}
    </div>
  )
}

function LockedNote({ view: v }: { view: SiteAddressView }) {
  return (
    <Alert data-testid="site-locked">
      <Lock />
      <AlertTitle>Set in the server's environment</AlertTitle>
      <AlertDescription>{v.lockHint}.</AlertDescription>
    </Alert>
  )
}

type Phase = { kind: 'idle' } | { kind: 'checked'; check: SiteAddressCheck } | { kind: 'reviewed'; review: ChangeResult }

/**
 * Site address guard: the change, collapsed at the bottom like a repository's danger zone: what a change affects in short, then
 * check → review → change. The change asks for the password (and the two-factor code).
 */
function ChangeZone({ view: v }: { view: SiteAddressView }) {
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState<ChangeResult | null>(null)
  if (done) return <ChangedNote result={done} />
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section aria-labelledby="site-change-title" className="min-w-0 rounded-xl border border-destructive/40 bg-card" data-testid="site-change-zone" data-open={open}>
        <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5 sm:py-4">
          <div className="min-w-0 space-y-1">
            <h2 id="site-change-title" className="text-sm font-semibold">Change the site address</h2>
            <p className="text-sm text-muted-foreground">Rarely needed: the address is usually set once, after the install. A change signs everyone out, changes the MCP URL and the links in emails, and websites need the new address. Your password confirms it.</p>
          </div>
          <CollapsibleTrigger asChild>
            <Button variant="outline" className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive" data-testid="site-change-toggle">
              {open ? 'Close' : 'Change the address'}<ChevronDown className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="border-t px-4 py-4 sm:px-5">
          <ChangeForm view={v} onDone={setDone} />
        </CollapsibleContent>
      </section>
    </Collapsible>
  )
}

function ChangedNote({ result: r }: { result: ChangeResult }) {
  return (
    <Alert data-testid="site-changed">
      <ShieldCheck className="text-emerald-600 dark:text-emerald-400" />
      <AlertTitle>The site address is {r.to}</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>{r.certificate ? `Certificate: ${r.certificate.issuer ?? 'issued'}. ` : ''}{r.previous ? `${r.from} redirects here until ${fullDate(r.previous.until)}. ` : ''}{r.assets && r.assets.rewritten > 0 ? `${r.assets.rewritten} media URLs now use the new address. ` : ''}This page still runs on the old address: {r.handoff ? 'open the new one within 10 minutes and you stay signed in (once, in this browser).' : 'open the new one and sign in there.'}</p>
        {/* TES-398: the one-time ticket rides in the fragment, which browsers never send to a server or in a Referer. */}
        <Button asChild><a href={r.handoff ? `${r.to}/admin/instance/site#handoff=${encodeURIComponent(r.handoff.ticket)}` : `${r.to}/admin/instance/site`} data-testid="site-open-new"><ExternalLink />Open {r.to}</a></Button>
      </AlertDescription>
    </Alert>
  )
}

function ChangeForm({ view: v, onDone }: { view: SiteAddressView; onDone: (r: ChangeResult) => void }) {
  const qc = useQueryClient()
  const reauth = useStepUp()
  const [address, setAddress] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [busy, setBusy] = useState<null | 'check' | 'review'>(null)
  const [error, setError] = useState<unknown>(null)
  const [graceDays, setGraceDays] = useState('30')
  const [skipChecks, setSkipChecks] = useState(false)
  const [skipCertificate, setSkipCertificate] = useState(false)
  const target = toOrigin(address)
  const host = (() => { try { return new URL(target).hostname.replace(/^\[|\]$/g, '') } catch { return '' } })()
  const grace = Number(graceDays)
  const graceOk = Number.isInteger(grace) && grace >= 0 && grace <= 365
  const opts = { graceDays: grace, skipChecks, skipCertificate }

  const act = async (what: 'check' | 'review') => {
    setBusy(what); setError(null)
    try {
      if (what === 'check') {
        const check = await siteAddressApi.check(target)
        setPhase({ kind: 'checked', check })
        if (check.tlsByProxy) setSkipCertificate(true) // TES-440: a proxy in front holds the certificate
      }
      else setPhase({ kind: 'reviewed', review: await siteAddressApi.change(target, { ...opts, dryRun: true }) })
    } catch (e) { setError(e) } finally { setBusy(null) }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (host) void act('check') }
  const change = () => reauth.ask({ action: 'site-address', 
    title: `Move to ${target}?`,
    description: <p>Everyone else signs in again on the new address (you get a one-time link that keeps you signed in), and agents connected with OAuth connect again. {grace > 0 ? <>The old address redirects for {grace} day{grace === 1 ? '' : 's'}.</> : <>The old address stops working at once.</>}</p>,
    confirmLabel: 'Change the address',
    busyNote: 'Checking again and getting the certificate. This takes up to a minute.',
    run: async (r) => {
      const res = await siteAddressApi.change(target, { ...opts, ...r })
      qc.setQueryData(siteAddressKey, res.siteAddress)
      toast.success('The site address changed', { description: res.to })
      onDone(res)
    },
  })

  return (<>
    <form className="space-y-4" onSubmit={submit} data-testid="site-change-form">
      <p className="text-sm text-muted-foreground">A domain such as cms.example.com: point its DNS at this server first. The check proves the way in (DNS, firewall, proxy) before anything changes.</p>
      <div className="space-y-2">
        <Label htmlFor="site-address">New address</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input id="site-address" value={address} onChange={(e) => { setAddress(e.target.value); setPhase({ kind: 'idle' }); setError(null) }} placeholder="cms.example.com" autoComplete="off" spellCheck={false} className="font-mono sm:flex-1" />
          <Button type="submit" variant="outline" disabled={!host || !!busy} data-testid="site-check">{busy === 'check' ? <Loader2 className="animate-spin" /> : <SearchCheck />}Check</Button>
        </div>
        {host && target !== v.url && <p className="text-xs text-muted-foreground">The Studio will be at <span className="break-all font-mono">{target}/admin/</span></p>}
      </div>
      {host && !/^[\d.]+$/.test(host) && !host.includes(':') && <DnsRecords host={host} ips={v.serverIps} />}
      {phase.kind === 'checked' && <CheckResult check={phase.check} />}
      {/* TES-399: the new address seen from the internet, before anything changes (on a click only). */}
      {host && target !== v.url && <OutsideCheck key={target} url={target} probe={v.reachProbe} compact />}
      {phase.kind === 'reviewed' && (
        <div className="space-y-3" data-testid="site-review">
          {phase.review.checks && <CheckResult check={phase.review.checks} />}
          <p className="text-sm font-medium">What the change affects</p>
          <AffectsList affects={phase.review.affects} />
        </div>
      )}
      {/* The options appear with an address to move to, without a heading of their own (an empty "Options" line confused people). */}
      {host && (
        <div className="space-y-3 rounded-lg border p-3 text-sm" data-testid="site-change-options">
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <Label htmlFor="grace-days" className="sm:w-56">Redirect the old address for</Label>
            <div className="flex items-center gap-2"><Input id="grace-days" type="number" min={0} max={365} value={graceDays} onChange={(e) => setGraceDays(e.target.value)} className="w-24" aria-invalid={!graceOk || undefined} /><span className="text-muted-foreground">days</span></div>
          </div>
          <label className="flex items-start gap-2"><Checkbox checked={skipChecks} onCheckedChange={(c) => setSkipChecks(c === true)} className="mt-0.5" /><span>Skip the checks <span className="block text-xs text-muted-foreground">Only when a proxy in front cannot pass /.well-known/separe-check/ to Separe.</span></span></label>
          <label className="flex items-start gap-2"><Checkbox checked={skipCertificate} onCheckedChange={(c) => setSkipCertificate(c === true)} className="mt-0.5" /><span>Skip the certificate <span className="block text-xs text-muted-foreground">Only when TLS ends at your own proxy, which has a certificate for the new address.</span></span></label>
        </div>
      )}
      <FormError error={error} />
      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" disabled={!host || !graceOk || !!busy || target === v.url} onClick={() => act('review')} data-testid="site-review-button">{busy === 'review' ? <Loader2 className="animate-spin" /> : <SearchCheck />}Review the change</Button>
        <Button type="button" variant="destructive" disabled={phase.kind !== 'reviewed' || !!busy || !graceOk || (!!phase.review.checks && !phase.review.checks.ok)} onClick={change} data-testid="site-change-button"><ArrowRight />Change the address</Button>
      </div>
    </form>
    {reauth.dialog}
  </>)
}

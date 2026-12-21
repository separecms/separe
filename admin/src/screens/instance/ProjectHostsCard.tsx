// TES-417 (0.44): Server admin › Site address › Project hosts. The base domain of project hosts: with api.example.com, every
// project's API also answers at https://<projectId>.api.example.com/v1 (like Sanity's <projectId>.api.sanity.io).
// Check runs the wildcard DNS lookup (a dry run); Save stores it; Turn off clears it.
// API: PUT /v1/instance/site-address/base-domain. MCP: call_api on the same route. Guide: docs/self-hosting/project-hosts.md.
import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, CircleAlert, Loader2, Network, PowerOff, Save, SearchCheck } from 'lucide-react'
import { toast } from 'sonner'
import { siteAddressApi, siteAddressKey, type BaseDomainChange, type Reauth, type SiteAddressView } from '@/lib/siteAddress'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { useStepUp } from '@/components/identity/StepUp' // site address guard (TES-537: the step-up confirmation)
import { Section } from '@/screens/identity/Shell'
import { FormError } from '@/components/project-setup/parts'
import { DnsRecords } from './SiteAddressParts'

const SOURCE = { stored: 'Setting', none: 'Off' } as const

/** "https://API.example.com/" → "api.example.com", as the server cleans it (display and the DNS hint only). */
/** `https://<projectId>.<domain>` with the site address's scheme and port, as the server builds it. */
const hostPattern = (siteUrl: string, domain: string) => { try { const u = new URL(siteUrl); return `${u.protocol}//<projectId>.${domain}${u.port ? `:${u.port}` : ''}` } catch { return `https://<projectId>.${domain}` } }
const clean = (s: string) => s.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/\/+$/, '').replace(/^\*\./, '').replace(/\.$/, '')

export function ProjectHostsCard({ view: v }: { view: SiteAddressView }) {
  const qc = useQueryClient()
  const reauth = useStepUp() // Site address guard: saving and turning off ask for the password
  const ph = v.projectHosts
  const [domain, setDomain] = useState(ph?.domain ?? '')
  const [result, setResult] = useState<BaseDomainChange | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  if (!ph) return null
  const target = clean(domain)
  const check = async () => {
    setBusy(true); setError(null)
    try { setResult(await siteAddressApi.baseDomain(target, true)) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const apply = async (what: 'save' | 'off', creds: Reauth) => {
    const r = await siteAddressApi.baseDomain(what === 'off' ? null : target, false, creds)
    setResult(what === 'off' ? null : r)
    setError(null)
    qc.setQueryData(siteAddressKey, r.siteAddress)
    qc.invalidateQueries({ queryKey: ['project'] })
    if (what === 'off') setDomain('')
    toast.success(what === 'off' ? 'Project hosts are off' : `Project hosts: https://<projectId>.${r.to}`)
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (target) void check() }
  const save = () => reauth.ask(ph.domain
    ? { action: 'site-address', title: `Move project hosts to ${target}?`, description: <p>Websites that use <span className="break-all font-mono">{ph.pattern}</span> stop reaching the API until they use the new domain.</p>, confirmLabel: 'Change the base domain', destructive: true, run: (r) => apply('save', r) }
    : { action: 'site-address', title: `Turn project hosts on at ${target}?`, description: <p>Every project's API also answers at <span className="break-all font-mono">{hostPattern(v.url, target)}/v1</span>.</p>, confirmLabel: 'Turn on', run: (r) => apply('save', r) })
  const turnOff = () => reauth.ask({ action: 'site-address',  title: 'Turn project hosts off?', description: <p>Websites and apps that use <span className="break-all font-mono">{ph.pattern}/v1</span> stop working. The API keeps answering on the site address.</p>, confirmLabel: 'Turn off', destructive: true, run: (r) => apply('off', r) })
  return (
    <Section id="project-hosts" title={<span className="flex items-center gap-2"><Network className="size-4 text-muted-foreground" />Project hosts</span>}
      description="Each project's API on its own host, like Sanity's <projectId>.api.sanity.io. Websites and apps use it with a token or anonymously; the Studio, MCP and sign-in stay on the site address.">
      <div className="space-y-4" data-testid="project-hosts">
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted-foreground">In use</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-2">
            {ph.domain ? <span className="break-all font-mono font-medium" data-testid="project-hosts-domain">{ph.domain}</span> : <span className="text-muted-foreground" data-testid="project-hosts-domain">None: project hosts are off</span>}
            {ph.domain && <Badge variant="secondary" className="gap-1">{SOURCE[ph.source]}</Badge>}
          </dd>
          {ph.pattern && <><dt className="text-muted-foreground">Project API</dt><dd className="break-all font-mono" data-testid="project-hosts-pattern">{ph.pattern}/v1</dd></>}
          {ph.updatedAt && ph.source === 'stored' && <><dt className="text-muted-foreground">Changed</dt><dd><TimeAgo date={ph.updatedAt} /></dd></>}
        </dl>
        <form className="space-y-4" onSubmit={submit} data-testid="project-hosts-form">
          <div className="space-y-2">
            <Label htmlFor="base-domain">Base domain</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input id="base-domain" value={domain} onChange={(e) => { setDomain(e.target.value); setResult(null); setError(null) }} placeholder="api.example.com" autoComplete="off" spellCheck={false} className="font-mono sm:flex-1" />
              <Button type="submit" variant="outline" disabled={!target || busy} data-testid="project-hosts-check">{busy ? <Loader2 className="animate-spin" /> : <SearchCheck />}Check</Button>
            </div>
            {target && <p className="text-xs text-muted-foreground">Project APIs will be at <span className="font-mono break-all">{hostPattern(v.url, target)}/v1</span></p>}
          </div>
          {target && !target.endsWith('localhost') && <DnsRecords host={`*.${target}`} ips={v.serverIps} />}
          {result?.check && (
            <Alert variant={result.check.ok ? 'default' : 'destructive'} data-testid="project-hosts-result" data-ok={result.check.ok} aria-live="polite">
              {result.check.ok ? <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" /> : <CircleAlert />}
              <AlertTitle>{result.check.message}</AlertTitle>
              <AlertDescription className="space-y-1.5">
                {result.check.hint && <p>{result.check.hint}.</p>}
                {!result.check.ok && <p>You can save anyway: project hosts start working once the record exists.</p>}
                {result.warnings.filter((w) => !w.startsWith(result.check!.message)).map((w) => <p key={w} className="flex gap-1.5 text-xs"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{w}</p>)}
              </AlertDescription>
            </Alert>
          )}
          <p className="text-xs text-muted-foreground">Certificates: Caddy gets one per project host on demand, only for existing project ids. For many projects, a wildcard certificate with a DNS challenge works too (see the guide).</p>
          <FormError error={error} />
          <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">
            {ph.domain && <Button type="button" variant="outline" disabled={busy} onClick={turnOff} data-testid="project-hosts-off"><PowerOff />Turn off</Button>}
            <Button type="button" disabled={!target || target === ph.domain || busy} onClick={save} data-testid="project-hosts-save"><Save />Save</Button>
          </div>
        </form>
      </div>
      {reauth.dialog}
    </Section>
  )
}

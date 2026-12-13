// TES-399 (0.79): Server admin › Site address › Check from outside. The status above is checked from this server, which
// cannot see a cloud firewall in front of it; this asks a probe on the internet (by default https://separe.dev/api/reach/)
// to fetch a check token (valid for 10 minutes) from http://<host>/.well-known/separe-check/ over IPv4 and IPv6. Only on a click, never
// automatically. The probe URL is a setting here (a change asks for the step-up confirmation).
// API: POST /v1/instance/site-address/check-outside, PUT …/reach-probe. MCP: call_api on the same
// routes. Guide: docs/self-hosting/site-address.md#check-from-outside.
import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, CircleMinus, CircleX, Loader2, Pencil, PowerOff, Radar, RotateCcw, Save } from 'lucide-react'
import { toast } from 'sonner'
import { siteAddressApi, siteAddressKey, type OutsideCheck as OutsideResult, type ReachProbeView, type Reauth, type SiteAddressView } from '@/lib/siteAddress'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useStepUp } from '@/components/identity/StepUp'
import { Section } from '@/screens/identity/Shell'
import { FormError } from '@/components/project-setup/parts'
import { Switch } from '@/components/ui/switch'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { instanceModulesKey, useInstanceModules, type ModulesView } from '@/lib/modules'
import { confirmTurnOff, LearnMore } from '@/components/modules/ModulesPlugins'

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase() } catch { return '' } }
/** Addresses nobody outside can reach (the server refuses them too: reach_probe_local). */
export function isLocalAddress(url: string): boolean {
  const h = hostOf(url)
  return !h || h === 'localhost' || h.endsWith('.localhost') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '::1' || /^f[cd][0-9a-f]{2}:|^fe80:/.test(h)
}

/** The Check from outside button for one address and its result (Server admin › Site address, and the change form). */
export function OutsideCheck({ url, probe, compact = false }: { url: string; probe: ReachProbeView | undefined; compact?: boolean }) {
  const [result, setResult] = useState<OutsideResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const off = !probe?.enabled
  const local = !off && isLocalAddress(url)
  const run = async () => {
    setBusy(true); setError(null); setResult(null)
    try { setResult(await siteAddressApi.checkOutside(url)) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <div className="space-y-3" data-testid="outside-check">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" variant="outline" onClick={run} disabled={busy || local || off} data-testid="outside-check-button" className="sm:w-auto">
          {busy ? <Loader2 className="animate-spin" /> : <Radar />}{busy ? 'Checking from outside…' : 'Check from outside'}
        </Button>
        <p className="text-xs text-muted-foreground" data-testid="outside-check-note">
          {off ? 'Off: no probe is set.'
            : local ? 'Available once the address is public: nobody outside can reach a local or private address.'
            : compact ? <>Asks the probe at <span className="break-all font-mono">{safeOrigin(probe!.url)}</span> to fetch a check token over IPv4 and IPv6.</>
            : <>Sends the host name and a check token, valid for 10 minutes, to <span className="break-all font-mono">{safeOrigin(probe!.url)}</span>; it stores nothing.</>}
        </p>
      </div>
      <FormError error={error} />
      {result && <OutsideResults result={result} />}
    </div>
  )
}

const safeOrigin = (url: string) => { try { return new URL(url).origin } catch { return url } }
const validUrl = (s: string) => { try { const u = new URL(s.trim()); return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.hash } catch { return false } }

function OutsideResults({ result: r }: { result: OutsideResult }) {
  return (
    <div className="space-y-2" aria-live="polite" data-testid="outside-results" data-ok={r.ok}>
      <p className="flex items-start gap-2 text-sm font-medium">
        {r.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" />}
        <span className="min-w-0 break-words">{r.message}</span>
      </p>
      <ul className="divide-y rounded-lg border text-sm">
        {r.results.map((f) => (
          <li key={f.family} className="flex gap-3 p-3" data-testid={`outside-row-${f.family}`} data-state={f.ok === null ? 'skipped' : f.ok ? 'ok' : 'failed'}>
            {f.ok === null ? <CircleMinus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Not tested" />
              : f.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Passed" />
              : <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Failed" />}
            <div className="min-w-0 space-y-0.5">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Badge variant="secondary" className="font-mono">IPv{f.family}</Badge>
                <span className="font-medium">{f.title}</span>
                {f.ok !== null && <span className="text-xs text-muted-foreground">{f.status ? `HTTP ${f.status} · ` : ''}{f.ms} ms</span>}
              </p>
              {f.hint && <p className="break-words text-muted-foreground">{f.hint}.</p>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Server admin › Site address: the card with the button for the current address and the probe setting. */
export function OutsideCheckCard({ view: v }: { view: SiteAddressView }) {
  return (
    <Section id="check-outside" title={<span className="flex items-center gap-2"><Radar className="size-4 text-muted-foreground" />Check from outside</span>}
      description="The status above is checked from this server, so it cannot see a firewall in front of it. A probe on the internet fetches a short-lived check token from the address over IPv4 and IPv6. The probe learns the host name and this server's IP address; it runs only when you click and stores nothing.">
      <div className="space-y-4">
        <OutsideCheck url={v.url} probe={v.reachProbe} />
        <ProbeSetting probe={v.reachProbe} />
        <ServeAsProbe />
      </div>
    </Section>
  )
}

function ProbeSetting({ probe: p }: { probe: ReachProbeView | undefined }) {
  const qc = useQueryClient()
  const reauth = useStepUp()
  const [editing, setEditing] = useState(false)
  const [url, setUrl] = useState(p?.url ?? '')
  if (!p) return null
  const apply = async (to: string, creds: Reauth) => {
    const r = await siteAddressApi.reachProbe(to, creds)
    qc.setQueryData(siteAddressKey, r.siteAddress)
    setEditing(false); setUrl(r.reachProbe.url)
    toast.success(r.reachProbe.enabled ? `Check from outside asks ${safeOrigin(r.reachProbe.url)}` : 'Check from outside is off')
  }
  const ask = (to: string) => reauth.ask(to === ''
    ? { action: 'site-address', title: 'Turn Check from outside off?', description: <p>The button stops working until a probe is set again.</p>, confirmLabel: 'Turn off', run: (r) => apply('', r) }
    : { action: 'site-address', title: 'Use this probe?', description: <p>Check from outside sends the host name and a check token, valid for 10 minutes, to <span className="break-all font-mono">{to}</span>.</p>, confirmLabel: 'Use this probe', run: (r) => apply(to, r) })
  const submit = (e: FormEvent) => { e.preventDefault(); const to = url.trim(); if (validUrl(to) && to !== p.url) ask(to) }
  return (
    <div className="space-y-3 border-t pt-4" data-testid="reach-probe">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted-foreground">Probe</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          {p.enabled ? <span className="break-all font-mono" data-testid="reach-probe-url">{p.url}</span> : <span className="text-muted-foreground" data-testid="reach-probe-url">Off</span>}
          {p.enabled && <Badge variant="secondary">{p.source === 'default' ? 'Default' : 'Setting'}</Badge>}
          {!editing && <Button type="button" variant="ghost" size="sm" className="-my-1 h-7" onClick={() => { setUrl(p.url || p.defaultUrl); setEditing(true) }} data-testid="reach-probe-edit"><Pencil />Change</Button>}
        </dd>
      </dl>
      {editing && (
        <form className="space-y-3" onSubmit={submit} data-testid="reach-probe-form">
          <div className="space-y-2">
            <Label htmlFor="reach-probe-url">Probe URL</Label>
            <Input id="reach-probe-url" value={url} onChange={(e) => setUrl(e.target.value)} aria-invalid={(!!url.trim() && !validUrl(url)) || undefined} placeholder={p.defaultUrl} autoComplete="off" spellCheck={false} className="font-mono" />
            <p className="text-xs text-muted-foreground">The default is <span className="break-all font-mono">{p.defaultUrl}</span>. Any Separe server with the Reachability probe module on answers at <span className="font-mono">/v1/reach-probe</span>.</p>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            {p.enabled && <Button type="button" variant="outline" onClick={() => ask('')} data-testid="reach-probe-off"><PowerOff />Turn off</Button>}
            {p.source === 'stored' && <Button type="button" variant="outline" onClick={() => ask(p.defaultUrl)} data-testid="reach-probe-default"><RotateCcw />Use the default</Button>}
            <Button type="submit" disabled={!validUrl(url) || url.trim() === p.url} data-testid="reach-probe-save"><Save />Save</Button>
          </div>
        </form>
      )}
      {reauth.dialog}
    </div>
  )
}

/**
 * TES-629: the reach_probe module's switch (it was a row of Server admin › Modules & plugins): this server answers
 * POST /v1/reach-probe for other Separe servers. The same write as before (PATCH /v1/instance/modules { reach_probe });
 * MCP update_settings { scope: "instance", section: "modules" } and `separe-server instance on reach_probe` still switch it.
 */
function ServeAsProbe() {
  const qc = useQueryClient()
  const view = useInstanceModules()
  const m = view.data?.modules.find((x) => x.name === 'reach_probe')
  const save = useMutation({
    mutationFn: (on: boolean) => api<ModulesView>('/v1/instance/modules', { method: 'PATCH', body: { modules: { reach_probe: on } } }),
    onSuccess: (r, on) => { qc.setQueryData(instanceModulesKey, r); toast.success(on ? 'This server answers checks from other Separe servers' : 'This server no longer answers checks from other servers') },
    onError: toastError,
  })
  if (!m) return null
  const toggle = async (on: boolean) => {
    if (!on && !(await confirmTurnOff({ kind: 'module', title: m.title, level: { phrase: 'for this server' }, summary: m.offSummary }))) return
    save.mutate(on)
  }
  return (
    <div className="flex items-start gap-3 border-t pt-4" data-testid="reach-probe-serve" data-module="reach_probe">
      <div className="min-w-0 flex-1">
        <Label htmlFor="reach-probe-serve" className="text-sm font-medium">Be a probe for other servers</Label>
        <p className="mt-0.5 text-sm text-muted-foreground">Other Separe servers can use this one for their Check from outside. Turn it on only on a server that should be someone's probe; this server's own check does not need it.</p>
        <div className="-ml-2 mt-1"><LearnMore docs={m.docs} title={m.title} /></div>
      </div>
      <Switch id="reach-probe-serve" checked={m.enabled} disabled={save.isPending} onCheckedChange={toggle} aria-label="Be a probe for other servers" />
    </div>
  )
}

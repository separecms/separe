// TES-700: the settings of the client details module at one level (Server admin › Client details, an organization's
// settings, a project's Settings › Client details). One form for the three levels: the areas (forms, security), how the
// IP address is kept (truncated, hashed or not at all, never in full; TES-823: also how the activity log, the request
// log, sessions and token use keep it, the server's one IP setting; the instance's choice is the most the others may pick) and the
// retention. Agents use get_settings / update_settings (section clientDetails, scope project, organization or instance).
// TES-838: while the module is off at this level the form shows the IP row alone (it still decides how every log keeps
// addresses) and a line on turning the module on; the server refuses the other keys then.
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { ActionError, ErrorState } from '@/components/app/common'
import { KeptFor, SettingRow } from '@/screens/settings/shared'

export type ClientIpMode = 'truncated' | 'hashed' | 'none'
interface Settings { forms?: boolean; security?: boolean; ip?: ClientIpMode; retentionDays?: number }
interface Effective { forms: boolean; security: boolean; ip: ClientIpMode; retentionDays: number }
export interface ClientDetailsView {
  level: 'instance' | 'organization' | 'project'
  settings: Settings
  effective: Effective
  cap: { ip: ClientIpMode; retentionDays: number }
  defaults: Effective
  canManage: boolean
  geoip: { database: boolean; trustedProxy: boolean }
  /** TES-838: the client_details switch at this level; source is the level that decided. */
  module: { enabled: boolean; source: 'default' | 'instance' | 'organization' | 'project' }
}

const ABOVE = { instance: 'the default', organization: 'the server', project: 'the organization or the server' } as const
const RANK: Record<ClientIpMode, number> = { none: 0, hashed: 1, truncated: 2 }

/**
 * `path`: the level's route (/v1/instance/client-details, /v1/organizations/<id>/client-details, /v1/projects/<id>/client-details).
 * `retentionTo` (projects, TES-823): the project's Data retention page, where its days are set; the form shows them with a link.
 * `modulesTo` (TES-838): this level's Modules & plugins page, linked while the module is off.
 */
export function ClientDetailsSettings({ path, retentionTo, modulesTo }: { path: string; retentionTo?: string | null; modulesTo: string }) {
  const qc = useQueryClient()
  const { me } = useAuth()
  const key = ['client-details', path]
  const q = useQuery({ queryKey: key, queryFn: () => api<ClientDetailsView>(path) })
  const v = q.data
  const [forms, setForms] = useState(true)
  const [security, setSecurity] = useState(true)
  const [ip, setIp] = useState<ClientIpMode | 'inherit'>('inherit')
  const [days, setDays] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const reset = (x: ClientDetailsView) => {
    setForms(x.settings.forms ?? true); setSecurity(x.settings.security ?? true)
    setIp(x.settings.ip ?? (x.level === 'instance' ? x.defaults.ip : 'inherit')); setDays(x.settings.retentionDays ? String(x.settings.retentionDays) : '')
  }
  useEffect(() => { if (v) reset(v) }, [v]) // eslint-disable-line react-hooks/exhaustive-deps

  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-3" aria-busy="true" aria-label="Loading the client details settings"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>

  const instance = v.level === 'instance'
  const moduleOn = v.module?.enabled !== false
  const daysElsewhere = v.level === 'project' // TES-823: a project's days are set on Data retention
  const daysNum = !daysElsewhere && days.trim() ? Number(days) : null
  const maxDays = instance ? 3650 : v.cap.retentionDays
  const daysBad = daysNum !== null && !(Number.isInteger(daysNum) && daysNum >= 1 && daysNum <= maxDays)
  const next: Settings = {
    forms, security,
    ...(ip !== 'inherit' ? { ip } : {}),
    ...(daysNum !== null ? { retentionDays: daysNum } : {}),
  }
  const change: Record<string, unknown> = {}
  const keys = !moduleOn ? ['ip'] : daysElsewhere ? ['forms', 'security', 'ip'] : ['forms', 'security', 'ip', 'retentionDays'] // TES-838: only ip while the module is off
  for (const k of keys as ('forms' | 'security' | 'ip' | 'retentionDays')[]) {
    const was = v.settings[k], now = next[k]
    // An area switch at its default (on) is not stored: the level above decides.
    // So is the server's IP mode at its default while nothing is stored (the form shows it selected).
    const nowStored = ((k === 'forms' || k === 'security') && now === true) || (k === 'ip' && instance && was === undefined && now === v.defaults.ip) ? undefined : now
    if (was !== nowStored) change[k] = nowStored ?? null
  }
  const changed = Object.keys(change).length > 0
  const disabled = !v.canManage || busy
  const daysInvalid = moduleOn && daysBad

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const r = await api<ClientDetailsView>(path, { method: 'PATCH', body: change })
      qc.setQueryData(key, r)
      toast.success('Client details settings saved')
    } catch (err) { setError(err) } finally { setBusy(false) }
  }

  return (
    <form onSubmit={save} className="space-y-6" data-testid="client-details-settings" data-module={moduleOn ? 'on' : 'off'}>
      {!moduleOn && <ModuleOffNote level={v.level} source={v.module.source} modulesTo={modulesTo} instanceAdmin={!!me?.user.isInstanceAdmin} />}
      {moduleOn && !v.geoip.database && !v.geoip.trustedProxy && (
        <Alert data-testid="client-details-no-country">
          <AlertTitle>No country source</AlertTitle>
          <AlertDescription>Countries are left out: the server has no country database (SEPARE_GEOIP_DB) and trusts no proxy's geo header. See Country database in the deployment guide.</AlertDescription>
        </Alert>
      )}
      {/* TES-730: one form saved with one button, so rows as on Settings › General, not cards. */}
      <div className="divide-y border-b">
        {moduleOn && (
        <SettingRow label="What is recorded" description={`Browser, operating system, device type and country, parsed on the server. ${instance ? 'Off here is off for every organization and project.' : `An area ${ABOVE[v.level]} keeps off stays off here.`}`}>
        <div className="space-y-4">
          <AreaSwitch id="cd-forms" label="Form submissions" checked={forms} onChange={setForms} disabled={disabled}
            hint="Each submission, with the IP address as chosen below and the screen size the website sends. Shown in Submissions." effective={v.effective.forms} />
          <AreaSwitch id="cd-security" label="Security" checked={security} onChange={setSecurity} disabled={disabled}
            hint="Device and country of every activity entry made in a request, the country of each session, and the client of the last use of project tokens, personal tokens and OAuth connections." effective={v.effective.security} />
        </div>
        </SettingRow>
        )}
        <SettingRow label="IP address" description={`How every address is kept here: client details, the activity log, the analytics request log, sessions and token use. The full address is never kept. ${instance ? 'Organizations and projects can keep less, never more than this.' : `This server allows ${v.cap.ip} at most.`}`}>
        <RadioGroup value={ip} onValueChange={(x) => setIp(x as ClientIpMode | 'inherit')} className="space-y-3" aria-label="How the IP address is kept" disabled={disabled}>
          {!instance && (
            <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="inherit" className="mt-0.5" />
              <span><span className="font-medium">As {ABOVE[v.level]} says</span><span className="block text-xs text-muted-foreground">In effect now: {v.effective.ip}.</span></span></label>
          )}
          <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="truncated" className="mt-0.5" disabled={!instance && RANK.truncated > RANK[v.cap.ip]} data-testid="cd-ip-truncated" />
            <span><span className="font-medium">Truncated</span><span className="block text-xs text-muted-foreground">The last part dropped: 203.0.113.0 for IPv4, the first 48 bits for IPv6. Enough for the network, not the device.</span></span></label>
          <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="hashed" className="mt-0.5" disabled={!instance && RANK.hashed > RANK[v.cap.ip]} data-testid="cd-ip-hashed" />
            <span><span className="font-medium">Hashed</span><span className="block text-xs text-muted-foreground" data-testid="cd-ip-hashed-hint">A keyed hash that cannot be read back. Logs get a new hash each day; form submissions keep the same hash within the project, so repeat senders stand out.</span></span></label>
          <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="none" className="mt-0.5" data-testid="cd-ip-none" />
            <span><span className="font-medium">Not kept</span><span className="block text-xs text-muted-foreground">No address in client details, activity entries, sessions or the request log. The security log still keeps addresses for a few days to block attacks.</span></span></label>
        </RadioGroup>
        </SettingRow>
        {!moduleOn ? null : daysElsewhere ? (
          <SettingRow label="Retention" description={`Client details are deleted after this many days; the records themselves stay. This server keeps them ${v.cap.retentionDays} days at most.`}>
            <KeptFor kept={`${v.effective.retentionDays} day${v.effective.retentionDays === 1 ? '' : 's'}`} to={v.canManage ? retentionTo ?? null : null} />
          </SettingRow>
        ) : (
        <SettingRow label="Retention" htmlFor="cd-days" description={`Client details are deleted after this many days; the records themselves stay. ${instance ? 'Organizations and projects can keep them shorter, never longer.' : `This server keeps them ${v.cap.retentionDays} days at most. Each project sets its own on its Data retention page.`}`}>
          <div className="max-w-xs space-y-1.5">
          <Input id="cd-days" type="number" inputMode="numeric" min={1} max={maxDays} placeholder={`${instance ? v.defaults.retentionDays : v.effective.retentionDays} (${instance ? 'default' : 'in effect'})`}
            value={days} onChange={(e) => setDays(e.target.value)} disabled={disabled} aria-invalid={daysBad || undefined} data-testid="cd-days" />
          {daysBad && <p className="text-xs text-destructive">A whole number from 1 to {maxDays}.</p>}
          </div>
        </SettingRow>
        )}
      </div>
      {error ? <ActionError error={error} /> : null}
      <div className="flex justify-end">{v.canManage ? <Button type="submit" disabled={disabled || !changed || daysInvalid} data-testid="client-details-save">{busy && <Loader2 className="animate-spin" />}Save</Button> : <p className="text-xs text-muted-foreground">Only administrators change these settings.</p>}</div>
      {moduleOn && <p className="text-xs text-muted-foreground">Agents can read browser, system, device and country of what they may read, never the address.{v.geoip.database ? ' Countries come from the server\'s country database' + (v.geoip.trustedProxy ? ' or the proxy\'s geo header.' : '.') : v.geoip.trustedProxy ? ' Countries come from the proxy\'s geo header.' : ''}</p>}
    </form>
  )
}

/**
 * TES-838: the one line while the module is off here: the IP choice above still applies to every log, the rest is
 * recorded only with the module on. The link goes to the Modules & plugins page that can turn it on.
 */
function ModuleOffNote({ level, source, modulesTo, instanceAdmin }: { level: ClientDetailsView['level']; source: ClientDetailsView['module']['source']; modulesTo: string; instanceAdmin: boolean }) {
  // Off for the whole server (by default or by an instance admin): only an instance admin turns it on, for the server.
  const serverOff = level !== 'instance' && (source === 'default' || source === 'instance')
  // Off for the organization, seen from a project: the organization's administrators turn it on again.
  const orgOff = level === 'project' && source === 'organization'
  const to = serverOff ? (instanceAdmin ? '/instance/modules' : null) : orgOff ? null : modulesTo
  return (
    <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground" data-testid="client-details-module-off">
      Browser, device, country and screen size are recorded only while the Client details module is on.{' '}
      {to ? <Link to={to} className="font-medium text-foreground underline underline-offset-4" data-testid="client-details-module-link">Turn it on in {serverOff ? 'Server admin › ' : ''}Modules & plugins</Link>
        : orgOff ? <>The organization keeps it off: its administrators turn it on in Organization settings › Modules & plugins.</>
        : <>An instance admin turns it on in Server admin › Modules & plugins.</>}
    </p>
  )
}

function AreaSwitch({ id, label, hint, checked, onChange, disabled, effective }: { id: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled: boolean; effective: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}{checked && !effective ? ' Off above this level.' : ''}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} data-testid={id} />
    </div>
  )
}

// WS-W (TES-266): add or edit one firewall rule (form, or JSON for power users).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Braces, ListChecks } from 'lucide-react'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { ACTION_LABEL, GROUP_LABEL, LAYER_LABEL, PRINCIPAL_LABEL, type Action, type Catalog, type Layer, type Match, type Rule } from './api'
import { ActionError } from '@/components/app/common'

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean)
const uaLines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean) // user agents may contain commas

interface Form {
  id: string; description: string; enabled: boolean; action: Action; layer: Layer
  ip: string; notIp: string; country: string; userAgent: string; userAgentList: string[]; emptyUa: 'any' | 'empty' | 'present'
  path: string; notPath: string; routeGroup: string[]; method: string[]; principal: string[]; tokenId: string; missingHeaders: string
  requests: string; windowSeconds: string; by: 'ip' | 'principal' | 'global'
  /** TES-764: ban repeat offenders (block rules on the CMS layer). */
  ban: boolean; banHits: string; banWindow: string; banSeconds: string
}

function toForm(r: Rule | null): Form {
  const m = r?.match ?? {}
  return {
    id: r?.id ?? '', description: r?.description ?? '', enabled: r?.enabled !== false, action: r?.action ?? 'block', layer: r?.layer ?? 'cms',
    ip: (m.ip ?? []).join('\n'), notIp: (m.not?.ip ?? []).join('\n'), country: (m.country ?? []).join(', '), userAgent: (m.userAgent ?? []).join('\n'),
    userAgentList: m.userAgentList ?? [], emptyUa: m.emptyUserAgent === true ? 'empty' : m.emptyUserAgent === false ? 'present' : 'any',
    path: (m.path ?? []).join('\n'), notPath: (m.not?.path ?? []).join('\n'), routeGroup: m.routeGroup ?? [], method: m.method ?? [], principal: m.principal ?? [],
    tokenId: (m.tokenId ?? []).join('\n'), missingHeaders: (m.missingHeaders ?? []).join(', '),
    requests: String(r?.rateLimit?.requests ?? 60), windowSeconds: String(r?.rateLimit?.windowSeconds ?? 60), by: r?.rateLimit?.by ?? 'ip',
    ban: !!r?.ban, banHits: String(r?.ban?.hits ?? 3), banWindow: String(r?.ban?.windowSeconds ?? 300), banSeconds: String(r?.ban?.banSeconds ?? 3600),
  }
}

function fromForm(f: Form, original: Rule | null): Rule {
  const m: Match = {}
  const set = <K extends keyof Match>(k: K, v: Match[K] | undefined) => { if (v !== undefined && (!Array.isArray(v) || v.length)) m[k] = v }
  set('ip', lines(f.ip)); set('country', lines(f.country).map((c) => c.toUpperCase())); set('userAgent', uaLines(f.userAgent)); set('userAgentList', f.userAgentList)
  if (f.emptyUa !== 'any') m.emptyUserAgent = f.emptyUa === 'empty'
  set('path', lines(f.path)); if (f.layer === 'cms') set('routeGroup', f.routeGroup); set('method', f.method); set('principal', f.principal)
  if (f.layer === 'cms') set('tokenId', lines(f.tokenId))
  set('missingHeaders', lines(f.missingHeaders).map((h) => h.toLowerCase()))
  const not: Match = {}
  if (lines(f.notIp).length) not.ip = lines(f.notIp)
  if (lines(f.notPath).length) not.path = lines(f.notPath)
  // Keep other negated conditions the form does not show.
  const keep = original?.match.not ? Object.fromEntries(Object.entries(original.match.not).filter(([k]) => k !== 'ip' && k !== 'path')) : {}
  if (Object.keys(not).length || Object.keys(keep).length) m.not = { ...keep, ...not }
  const r: Rule = { id: f.id.trim(), action: f.action, match: m }
  if (f.description.trim()) r.description = f.description.trim()
  if (!f.enabled) r.enabled = false
  if (f.layer !== 'cms') r.layer = f.layer
  if (f.action === 'rate_limit') r.rateLimit = { requests: Number(f.requests), windowSeconds: Number(f.windowSeconds), by: f.by }
  if (f.action === 'block' && f.layer === 'cms' && f.ban) r.ban = { hits: Number(f.banHits), windowSeconds: Number(f.banWindow), banSeconds: Number(f.banSeconds) }
  return r
}

function Field({ label, hint, htmlFor, children, className }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Chips({ value, options, onChange, label }: { value: string[]; options: { id: string; label: string }[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <ToggleGroup type="multiple" variant="outline" size="sm" value={value} onValueChange={onChange} aria-label={label} className="flex w-full flex-wrap justify-start gap-1.5" spacing={1}>
      {options.map((o) => <ToggleGroupItem key={o.id} value={o.id} className="h-7 rounded-md px-2.5 text-xs data-[state=on]:border-primary/50 data-[state=on]:bg-primary/10">{o.label}</ToggleGroupItem>)}
    </ToggleGroup>
  )
}

export function RuleSheet({ open, onOpenChange, rule, existingIds, catalog, scope, onSave, serverErrors }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  rule: Rule | null
  existingIds: string[]
  catalog: Catalog
  scope: 'project' | 'instance'
  onSave: (r: Rule) => void
  serverErrors?: string[]
}) {
  const [f, setF] = useState<Form>(() => toForm(rule))
  const [json, setJson] = useState<string | null>(null)
  const [jsonErr, setJsonErr] = useState('')
  useEffect(() => { if (open) { setF(toForm(rule)); setJson(null); setJsonErr('') } }, [open, rule])
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))

  const built = useMemo(() => fromForm(f, rule), [f, rule])
  const errors = useMemo(() => {
    const e: Partial<Record<'id' | 'match' | 'rate' | 'ban', string>> = {}
    if (!ID_RE.test(f.id.trim())) e.id = 'Use 1-64 lowercase letters, digits, - or _ (starting with a letter or digit)'
    else if (existingIds.includes(f.id.trim()) && f.id.trim() !== rule?.id) e.id = 'Another rule already uses this id'
    if (!Object.keys(built.match).length) e.match = 'Add at least one condition. To match every request, use the path /'
    if (f.action === 'rate_limit') {
      const n = Number(f.requests), w = Number(f.windowSeconds)
      if (!Number.isInteger(n) || n < 1 || n > 100000 || !Number.isInteger(w) || w < 1 || w > 86400) e.rate = 'Requests 1-100000 per 1-86400 seconds'
    }
    if (built.ban) {
      const { hits, windowSeconds, banSeconds } = built.ban
      if (!Number.isInteger(hits) || hits < 1 || hits > 10000 || !Number.isInteger(windowSeconds) || windowSeconds < 5 || windowSeconds > 86400 || !Number.isInteger(banSeconds) || banSeconds < 30 || banSeconds > 2592000)
        e.ban = '1-10000 matches within 5-86400 seconds; a ban of 30 seconds to 30 days'
    }
    return e
  }, [f, built, existingIds, rule])

  const switchToJson = () => { setJson(JSON.stringify(built, null, 2)); setJsonErr('') }
  const switchToForm = () => {
    try { const r = JSON.parse(json ?? '{}') as Rule; setF(toForm(r)); setJson(null); setJsonErr('') } catch (e) { setJsonErr((e as Error).message) }
  }
  const submit = () => {
    if (json !== null) {
      try { const r = JSON.parse(json) as Rule; if (!r || typeof r !== 'object') throw new Error('A rule is a JSON object'); onSave(r) } catch (e) { setJsonErr((e as Error).message) }
      return
    }
    if (Object.keys(errors).length) return
    onSave(built)
  }
  const cmsOnly = f.layer === 'cms'
  const groups = catalog.routeGroups.map((g) => ({ id: g, label: GROUP_LABEL[g] ?? g }))
  const country = catalog.geoip || f.layer === 'site'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle>{rule ? `Edit rule ${rule.id}` : 'Add a rule'}</SheetTitle>
          <SheetDescription>Every condition you fill in must match; entries inside one condition are alternatives.</SheetDescription>
        </SheetHeader>
        <form id="fw-rule-form" className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <div className="flex justify-end">
            {json === null
              ? <Button type="button" variant="ghost" size="sm" onClick={switchToJson}><Braces />Edit as JSON</Button>
              : <Button type="button" variant="ghost" size="sm" onClick={switchToForm}><ListChecks />Back to the form</Button>}
          </div>
          {json !== null ? (
            <Field label="Rule (JSON)" htmlFor="fw-json" hint="The same shape the API and MCP tools use. Unknown fields are rejected on save.">
              <Textarea id="fw-json" value={json} onChange={(e) => setJson(e.target.value)} className="min-h-96 font-mono text-xs" spellCheck={false} aria-invalid={!!jsonErr} />
              {jsonErr && <p className="text-sm text-destructive">{jsonErr}</p>}
            </Field>
          ) : (
            <>
              <section className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Id" htmlFor="fw-id">
                    <Input id="fw-id" value={f.id} onChange={(e) => set('id', e.target.value)} placeholder="block-scrapers" className="font-mono" aria-invalid={!!errors.id} autoFocus={!rule} />
                    {errors.id && f.id && <p className="text-xs text-destructive">{errors.id}</p>}
                  </Field>
                  <Field label="Action" htmlFor="fw-action">
                    <Select value={f.action} onValueChange={(v) => set('action', v as Action)}>
                      <SelectTrigger id="fw-action" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>{(['block', 'rate_limit', 'log', 'allow'] as Action[]).map((a) => <SelectItem key={a} value={a}>{ACTION_LABEL[a]}</SelectItem>)}</SelectContent>
                    </Select>
                  </Field>
                </div>
                <Field label="Description" htmlFor="fw-desc">
                  <Input id="fw-desc" value={f.description} onChange={(e) => set('description', e.target.value)} placeholder="What this rule is for" maxLength={200} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  {scope === 'project' && (
                    <Field label="Applies to" htmlFor="fw-layer" hint={f.layer !== 'cms' ? 'Website rules run in withSepareFirewall (Next.js proxy).' : undefined}>
                      <Select value={f.layer} onValueChange={(v) => set('layer', v as Layer)}>
                        <SelectTrigger id="fw-layer" className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>{catalog.layers.map((l) => <SelectItem key={l} value={l}>{LAYER_LABEL[l]}</SelectItem>)}</SelectContent>
                      </Select>
                    </Field>
                  )}
                  <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 sm:self-end">
                    <Label htmlFor="fw-enabled" className="font-normal">Enabled</Label>
                    <Switch id="fw-enabled" checked={f.enabled} onCheckedChange={(v) => set('enabled', v)} />
                  </div>
                </div>
                {f.action === 'rate_limit' && (
                  <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      <Field label="Requests" htmlFor="fw-req"><Input id="fw-req" type="number" min={1} value={f.requests} onChange={(e) => set('requests', e.target.value)} /></Field>
                      <Field label="Per seconds" htmlFor="fw-win"><Input id="fw-win" type="number" min={1} value={f.windowSeconds} onChange={(e) => set('windowSeconds', e.target.value)} /></Field>
                      <Field label="Counted per" htmlFor="fw-by" className="col-span-2 sm:col-span-1">
                        <Select value={f.by} onValueChange={(v) => set('by', v as Form['by'])}>
                          <SelectTrigger id="fw-by" className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="ip">Client IP</SelectItem>
                            {cmsOnly && <SelectItem value="principal">Token or user</SelectItem>}
                            <SelectItem value="global">All matching requests</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>
                    {errors.rate ? <p className="text-xs text-destructive">{errors.rate}</p> : <p className="text-xs text-muted-foreground">Excess requests get 429 with Retry-After. IPv6 clients are counted per /64.</p>}
                  </div>
                )}
                {f.action === 'block' && cmsOnly && (
                  <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="fw-ban" className="font-normal">Ban repeat offenders</Label>
                      <Switch id="fw-ban" checked={f.ban} onCheckedChange={(v) => set('ban', v)} />
                    </div>
                    {f.ban && (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        <Field label="Matches" htmlFor="fw-ban-hits"><Input id="fw-ban-hits" type="number" min={1} value={f.banHits} onChange={(e) => set('banHits', e.target.value)} /></Field>
                        <Field label="Within seconds" htmlFor="fw-ban-win"><Input id="fw-ban-win" type="number" min={5} value={f.banWindow} onChange={(e) => set('banWindow', e.target.value)} /></Field>
                        <Field label="Ban seconds" htmlFor="fw-ban-len" className="col-span-2 sm:col-span-1"><Input id="fw-ban-len" type="number" min={30} value={f.banSeconds} onChange={(e) => set('banSeconds', e.target.value)} /></Field>
                      </div>
                    )}
                    {errors.ban ? <p className="text-xs text-destructive">{errors.ban}</p> : <p className="text-xs text-muted-foreground">Anonymous clients only, per IP (IPv6 per /64). In monitor mode the activity log says who would be banned.</p>}
                  </div>
                )}
              </section>

              <section className="space-y-4 border-t pt-5">
                <h3 className="text-sm font-semibold">Conditions</h3>
                {errors.match && <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">{errors.match}</p>}
                <Field label="IP addresses and ranges" htmlFor="fw-ip" hint="One per line: 203.0.113.7, 10.0.0.0/8, 2001:db8::/32">
                  <Textarea id="fw-ip" value={f.ip} onChange={(e) => set('ip', e.target.value)} className="min-h-16 font-mono text-xs" spellCheck={false} />
                </Field>
                <Field label="User-agent lists" hint={`Curated lists, version ${catalog.lists.version}`}>
                  <Chips label="User-agent lists" value={f.userAgentList} onChange={(v) => set('userAgentList', v)}
                    options={Object.entries(catalog.lists.names).map(([id, n]) => ({ id, label: `${id} (${n})` }))} />
                </Field>
                <Field label="User agents" htmlFor="fw-ua" hint="One per line. Case-insensitive text, or /regex/">
                  <Textarea id="fw-ua" value={f.userAgent} onChange={(e) => set('userAgent', e.target.value)} className="min-h-16 font-mono text-xs" spellCheck={false} placeholder="BadBot" />
                </Field>
                <Field label="User-agent header" htmlFor="fw-emptyua">
                  <Select value={f.emptyUa} onValueChange={(v) => set('emptyUa', v as Form['emptyUa'])}>
                    <SelectTrigger id="fw-emptyua" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="any">Any</SelectItem><SelectItem value="empty">Missing or empty</SelectItem><SelectItem value="present">Present</SelectItem></SelectContent>
                  </Select>
                </Field>
                <Field label="Paths" htmlFor="fw-path" hint="One per line. Prefix match; * matches anything; end with $ for an exact path">
                  <Textarea id="fw-path" value={f.path} onChange={(e) => set('path', e.target.value)} className="min-h-16 font-mono text-xs" spellCheck={false} placeholder={cmsOnly ? '/p/*/v1/data/query/' : '/checkout'} />
                </Field>
                {cmsOnly && <Field label="Route groups"><Chips label="Route groups" value={f.routeGroup} onChange={(v) => set('routeGroup', v)} options={groups} /></Field>}
                <Field label="Methods"><Chips label="Methods" value={f.method} onChange={(v) => set('method', v)} options={METHODS.map((m) => ({ id: m, label: m }))} /></Field>
                <Field label="Callers" hint={!cmsOnly ? 'Website visitors are always anonymous.' : undefined}>
                  <Chips label="Callers" value={f.principal} onChange={(v) => set('principal', v)} options={catalog.principals.map((p) => ({ id: p, label: PRINCIPAL_LABEL[p] ?? p }))} />
                </Field>
                {country ? (
                  <Field label="Countries" htmlFor="fw-country" hint={f.layer === 'site' ? 'Two-letter codes, from the platform header (x-vercel-ip-country, cf-ipcountry)' : 'Two-letter ISO codes (GeoIP database)'}>
                    <Input id="fw-country" value={f.country} onChange={(e) => set('country', e.target.value)} placeholder="KP, RU" className="font-mono" />
                  </Field>
                ) : null}
                <Field label="Missing headers" htmlFor="fw-headers" hint="Matches when any of these request headers is absent, e.g. accept-language">
                  <Input id="fw-headers" value={f.missingHeaders} onChange={(e) => set('missingHeaders', e.target.value)} className="font-mono" />
                </Field>
                {cmsOnly && (
                  <Field label="API token ids" htmlFor="fw-tok" hint="One per line (Settings › API › Tokens)">
                    <Textarea id="fw-tok" value={f.tokenId} onChange={(e) => set('tokenId', e.target.value)} className="min-h-12 font-mono text-xs" spellCheck={false} />
                  </Field>
                )}
              </section>

              <section className="space-y-4 border-t pt-5">
                <h3 className="text-sm font-semibold">Exceptions</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Except these IPs" htmlFor="fw-notip"><Textarea id="fw-notip" value={f.notIp} onChange={(e) => set('notIp', e.target.value)} className="min-h-16 font-mono text-xs" spellCheck={false} /></Field>
                  <Field label="Except these paths" htmlFor="fw-notpath"><Textarea id="fw-notpath" value={f.notPath} onChange={(e) => set('notPath', e.target.value)} className="min-h-16 font-mono text-xs" spellCheck={false} /></Field>
                </div>
              </section>
            </>
          )}
          {serverErrors?.length ? (
            <ActionError title="The server refused the rule" error={{ message: serverErrors[0] }}>{serverErrors.slice(1).map((e) => <p key={e}>{e}</p>)}</ActionError>
          ) : null}
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t px-5 py-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" form="fw-rule-form" disabled={json === null && Object.keys(errors).length > 0}>{rule ? 'Update rule' : 'Add rule'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

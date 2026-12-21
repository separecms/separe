// WS-W (TES-266): simulate a request and see which rule decides it, and why the others did not match.
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { CheckCircle2, CircleSlash, FlaskConical, Gauge, Loader2, ScrollText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TOGGLE_CHIP, ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { ACTION_LABEL, PRINCIPAL_LABEL, actionTone, type FirewallApi, type Settings, type TestResult } from './api'

const AGENTS: { label: string; ua: string | null }[] = [
  { label: 'Browser', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' },
  { label: 'GPTBot', ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)' },
  { label: 'ClaudeBot', ua: 'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)' },
  { label: 'curl', ua: 'curl/8.7.1' },
  { label: 'No user agent', ua: null },
]

export function TestConsole({ fw, scope, defaultPath, draft, dirty }: { fw: FirewallApi; scope: 'project' | 'instance'; defaultPath: string; draft: Settings; dirty: boolean }) {
  const [ip, setIp] = useState('203.0.113.10')
  const [ua, setUa] = useState<string | null>(AGENTS[1].ua)
  const [path, setPath] = useState(defaultPath)
  const [method, setMethod] = useState('GET')
  const [principal, setPrincipal] = useState('anonymous')
  const [layer, setLayer] = useState<'cms' | 'site'>('cms')
  const [useDraft, setUseDraft] = useState(true)
  const run = useMutation({
    mutationFn: () => fw.test({ ip: ip.trim() || undefined, userAgent: ua, path: path.trim() || undefined, method, principal: layer === 'site' ? 'anonymous' : principal, layer,
      ...(dirty && useDraft ? { settings: { mode: draft.mode, presets: draft.presets, rules: draft.rules, autoBan: draft.autoBan } } : {}) }),
  })
  const r = run.data
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <form className="space-y-4 rounded-xl border p-4" onSubmit={(e) => { e.preventDefault(); run.mutate() }} aria-label="Simulated request">
        {scope === 'project' && (
          <div className="space-y-1.5">
            <Label htmlFor="fwt-layer">Where</Label>
            <Select value={layer} onValueChange={(v) => { setLayer(v as 'cms' | 'site'); setPath(v === 'site' ? '/' : defaultPath) }}>
              <SelectTrigger id="fwt-layer" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="cms">CMS API</SelectItem><SelectItem value="site">Website (withSepareFirewall)</SelectItem></SelectContent>
            </Select>
          </div>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
          <div className="space-y-1.5"><Label htmlFor="fwt-path">Path</Label><Input id="fwt-path" value={path} onChange={(e) => setPath(e.target.value)} className="font-mono text-xs" /></div>
          <div className="space-y-1.5">
            <Label htmlFor="fwt-method">Method</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger id="fwt-method" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="fwt-ip">Client IP</Label><Input id="fwt-ip" value={ip} onChange={(e) => setIp(e.target.value)} className="font-mono text-xs" /></div>
          {layer === 'cms' && (
            <div className="space-y-1.5">
              <Label htmlFor="fwt-principal">Caller</Label>
              <Select value={principal} onValueChange={setPrincipal}>
                <SelectTrigger id="fwt-principal" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(PRINCIPAL_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fwt-ua">User agent</Label>
          <ToggleGroup type="single" variant="outline" size="sm" spacing={1} aria-label="Sample user agents" className="flex w-full flex-wrap justify-start gap-1.5"
            value={AGENTS.find((a) => a.ua === ua)?.label ?? ''} onValueChange={(v) => { const a = AGENTS.find((x) => x.label === v); if (a) setUa(a.ua) }}>
            {AGENTS.map((a) => <ToggleGroupItem key={a.label} value={a.label} className={TOGGLE_CHIP}>{a.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <Input id="fwt-ua" value={ua ?? ''} onChange={(e) => setUa(e.target.value || null)} placeholder="(none)" className="font-mono text-xs" />
        </div>
        {dirty && (
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={useDraft} onCheckedChange={(v) => setUseDraft(v === true)} />Test my unsaved changes</label>
        )}
        <Button type="submit" disabled={run.isPending} className="w-full sm:w-auto">{run.isPending ? <Loader2 className="animate-spin" /> : <FlaskConical />}Run test</Button>
      </form>
      <div aria-live="polite" className="min-w-0">
        {run.error ? <ErrorState error={run.error} /> : !r ? (
          <EmptyState icon={FlaskConical} title="No test run yet" variant="card" className="h-full min-h-40">Describe a request and run the test. Nothing is counted or logged.</EmptyState>
        ) : <Result r={r} />}
      </div>
    </div>
  )
}

function Result({ r }: { r: TestResult }) {
  const blocked = r.outcome.startsWith('blocked'), limited = r.outcome.startsWith('rate limited'), logged = r.outcome.startsWith('logged')
  const Icon = blocked ? CircleSlash : limited ? Gauge : logged ? ScrollText : CheckCircle2
  return (
    <div className="space-y-4">
      <div className={cn('flex items-start gap-3 rounded-xl border p-4', blocked ? 'border-red-500/40 bg-red-500/5' : limited ? 'border-amber-500/40 bg-amber-500/5' : logged ? 'border-sky-500/40 bg-sky-500/5' : 'border-emerald-500/40 bg-emerald-500/5')}>
        <Icon className={cn('mt-0.5 size-5 shrink-0', blocked ? 'text-red-600 dark:text-red-400' : limited ? 'text-amber-600 dark:text-amber-400' : logged ? 'text-sky-600 dark:text-sky-400' : 'text-emerald-600 dark:text-emerald-400')} />
        <div className="min-w-0 space-y-1">
          <p className="font-medium first-letter:uppercase">{r.outcome}</p>
          <p className="text-xs break-all text-muted-foreground">
            {r.request.method} {r.request.path} · {r.request.ip}{r.request.country ? ` (${r.request.country})` : ''} · route group <span className="font-mono">{r.request.group}</span>
          </p>
        </div>
      </div>
      {r.scopes.map((s) => (
        <section key={s.scope} className="rounded-xl border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
            <h4 className="text-sm font-semibold">{s.scope === 'instance' ? 'Instance rules' : 'Project rules'}</h4>
            <div className="flex items-center gap-1.5">
              <Badge variant="outline" className="capitalize">{s.mode}</Badge>
              {s.decision && <Badge variant="outline" className={actionTone(s.decision.action)}>{ACTION_LABEL[s.decision.action]}: {s.decision.ruleId}</Badge>}
            </div>
          </div>
          {s.trace.length === 0 ? <EmptyState size="compact" title="No rules" /> : (
            <ol className="divide-y text-sm">
              {s.trace.map((t, i) => (
                <li key={`${t.ruleId}-${i}`} className={cn('flex items-start gap-3 px-4 py-2', t.result === 'not_reached' && 'opacity-50')}>
                  <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', t.result === 'match' ? (t.action === 'allow' ? 'bg-emerald-500' : t.action === 'log' ? 'bg-sky-500' : 'bg-red-500') : 'bg-muted-foreground/30')} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 font-mono text-xs break-all">{t.ruleId}{t.action && <span className="font-sans text-muted-foreground">{ACTION_LABEL[t.action]}</span>}</p>
                    <p className="text-xs text-muted-foreground">{t.result === 'not_reached' ? 'Not reached (an earlier rule decided)' : t.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {s.rateLimits.length > 0 && <p className="border-t px-4 py-2 text-xs text-muted-foreground">{s.rateLimits.map((l) => `${l.ruleId}: ${l.note}`).join(' · ')}</p>}
        </section>
      ))}
    </div>
  )
}

// WS-W (TES-266): the firewall screen, shared by project settings (Settings → Firewall) and the instance page.
// Mode changes save at once (enforce asks first); presets, rules and auto-ban are edited as a draft and saved together,
// so the server can check the whole change for self-lockout.
import { useEffect, useMemo, useState } from 'react'
import { UnsavedChangesGuard } from '@/lib/unsaved-guard'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BookOpen, ChevronDown, Info, Copy as CopyIcon, Eye, Loader2, MoreHorizontal, Pencil, Plus, Power, ShieldCheck, ShieldOff, Trash2, ArrowUp, ArrowDown } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ErrorState, EmptyState, CodeBlock } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { ApiError } from '@/lib/api'
import { ago } from '@/lib/time'
import { cn } from '@/lib/utils'
import { SortableList, DragHandle } from '@/screens/schema/sortable'
import { ACTION_LABEL, LAYER_LABEL, LISTS_SOURCE_LABEL, actionTone, duration, firewallApi, matchSummary, type AutoBan, type Catalog, type Mode, type Rule, type Settings } from './api'
import { RuleSheet } from './RuleSheet'
import { TestConsole } from './TestConsole'
import { toastError } from '@/lib/toast'
import { ActivityView, BansView } from './Activity'
import { ListsCard } from './ListsCard' // WS-R: sources, check, apply, history

const MODES: { id: Mode; label: string; icon: typeof Power; text: string }[] = [
  { id: 'off', label: 'Off', icon: ShieldOff, text: 'No rule, rate limit or ban runs.' },
  { id: 'monitor', label: 'Monitor', icon: Eye, text: 'Rules run and log what they would do. Nothing is blocked.' },
  { id: 'enforce', label: 'Enforce', icon: ShieldCheck, text: 'Blocks, rate limits and bans apply.' },
]
const STATUSES = [401, 403, 404, 429]
const pick = (s: Settings) => ({ presets: s.presets, rules: s.rules, autoBan: s.autoBan })
const same = (a: Settings, b: Settings) => JSON.stringify(pick(a)) === JSON.stringify(pick(b))

interface SaveProblem { title: string; lines: string[]; hint?: string }
function problemOf(e: unknown): SaveProblem | null {
  if (!(e instanceof ApiError)) return null
  const d = e.details as { errors?: { path: string; message: string }[]; problems?: { who: string; request: string; ruleId: string }[] } | undefined
  if (e.code === 'firewall_self_lockout') return { title: 'This change would lock out an admin', lines: (d?.problems ?? []).map((p) => `${p.who}: ${p.request} matches rule ${p.ruleId}`), hint: e.hint }
  if (d?.errors?.length) return { title: e.message.split(':')[0], lines: d.errors.map((x) => `${x.path} ${x.message}`), hint: e.hint }
  return null
}

export function FirewallPanel({ base, scope, defaultPath, helpTo, intro }: { base: string; scope: 'project' | 'instance'; defaultPath: string; helpTo: string; intro: React.ReactNode }) {
  const fw = useMemo(() => firewallApi(base), [base])
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['firewall', base], queryFn: fw.get })
  const [draft, setDraft] = useState<Settings | null>(null)
  const [tab, setTab] = useState('protection')
  const [saving, setSaving] = useState(false)
  const [modeBusy, setModeBusy] = useState<Mode | null>(null)
  const [problem, setProblem] = useState<SaveProblem | null>(null)
  const saved = q.data?.firewall
  useEffect(() => { if (saved && (!draft || same(draft, saved))) setDraft(saved) }, [saved]) // eslint-disable-line react-hooks/exhaustive-deps
  if (q.error) return <div className="space-y-6"><Header intro={intro} helpTo={helpTo} /><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  if (!q.data || !draft || !saved) return <div className="space-y-6"><Header intro={intro} helpTo={helpTo} /><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
  const { catalog, status, canWrite } = q.data
  const dirty = !same(draft, saved)
  const reload = () => qc.invalidateQueries({ queryKey: ['firewall', base] })

  const setMode = async (m: Mode) => {
    if (m === saved.mode || !canWrite) return
    if (m === 'enforce' && !(await confirmDialog({ title: 'Enforce the firewall?', description: 'Matching requests will be blocked or rate limited. Check the activity in monitor mode first if you have not. You can switch back at any time.', confirmLabel: 'Enforce' }))) return
    setModeBusy(m); setProblem(null)
    try { await fw.save({ mode: m }); await reload(); toast.success(`Firewall ${m === 'off' ? 'turned off' : m === 'monitor' ? 'in monitor mode' : 'enforcing'}`) }
    catch (e) { const p = problemOf(e); if (p) setProblem(p); else toastError(e) }
    finally { setModeBusy(null) }
  }
  const save = async () => {
    setSaving(true); setProblem(null)
    try { const r = await fw.save(pick(draft)); setDraft(r.firewall); qc.setQueryData(['firewall', base], { ...q.data!, firewall: r.firewall, status: r.status }); toast.success('Firewall saved') }
    catch (e) { const p = problemOf(e); if (p) setProblem(p); else toast.error((e as Error).message, { description: e instanceof ApiError ? e.hint : undefined }) }
    finally { setSaving(false) }
  }

  return (
    <div className="space-y-6 pb-20">
      <Header intro={intro} helpTo={helpTo} badge={<StatusBadge mode={saved.mode} />} />
      <ModePicker value={saved.mode} busy={modeBusy} disabled={!canWrite} onChange={setMode} />
      {!canWrite && <Alert><ShieldCheck /><AlertTitle>Read-only</AlertTitle><AlertDescription>Changing the firewall needs the firewall:write permission (project admins have it).</AlertDescription></Alert>}
      {problem && (
        <Alert variant="destructive" role="alert">
          <AlertTriangle /><AlertTitle>{problem.title}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-4">{problem.lines.slice(0, 6).map((l) => <li key={l} className="break-words">{l}</li>)}</ul>
            {problem.hint && <p className="mt-2 break-words">{problem.hint}</p>}
          </AlertDescription>
        </Alert>
      )}
      <Tabs value={tab} onValueChange={setTab} className="gap-5">
        <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
          <TabsList variant="line" className="w-max">
            <TabsTrigger value="protection">Protection</TabsTrigger>
            <TabsTrigger value="rules">Rules{draft.rules.length ? <Badge variant="secondary" className="ml-1 h-5 px-1.5 tabular-nums">{draft.rules.length}</Badge> : null}</TabsTrigger>
            <TabsTrigger value="test">Test</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="bans">Bans{status.bans ? <Badge variant="secondary" className="ml-1 h-5 px-1.5 tabular-nums">{status.bans}</Badge> : null}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="protection" className="space-y-6">
          <Presets catalog={catalog} enabled={draft.presets} disabled={!canWrite} onChange={(presets) => setDraft({ ...draft, presets })} />
          <AutoBanCard value={draft.autoBan} disabled={!canWrite} onChange={(autoBan) => setDraft({ ...draft, autoBan })} />
          {scope === 'project' && <WebsiteCard draft={draft} catalog={catalog} pidPath={base} />}
          {scope === 'instance' && <ListsCard lists={catalog.lists} shared={status.shared} fw={fw} canWrite={canWrite} onChanged={reload} />}
        </TabsContent>
        <TabsContent value="rules"><RulesEditor rules={draft.rules} catalog={catalog} scope={scope} disabled={!canWrite} onChange={(rules) => setDraft({ ...draft, rules })} /></TabsContent>
        <TabsContent value="test"><TestConsole fw={fw} scope={scope} defaultPath={defaultPath} draft={draft} dirty={dirty} /></TabsContent>
        <TabsContent value="activity"><ActivityView fw={fw} canWrite={canWrite} /></TabsContent>
        <TabsContent value="bans"><BansView fw={fw} canWrite={canWrite} /></TabsContent>
      </Tabs>
      {saved.updatedAt && <p className="text-xs text-muted-foreground">Last changed {ago(saved.updatedAt)}{saved.updatedBy ? ` by ${saved.updatedBy}` : ''}.</p>}
        <UnsavedChangesGuard dirty={dirty && canWrite} />
      {dirty && canWrite && (
        <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6" role="region" aria-label="Unsaved changes">
          <p className="text-sm text-muted-foreground">Unsaved firewall changes{saved.mode === 'off' ? ' (the firewall is off)' : ''}</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => { setDraft(saved); setProblem(null) }} disabled={saving}>Discard</Button>
            <Button onClick={save} disabled={saving}>{saving && <Loader2 className="animate-spin" />}Save changes</Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The page title: Server admin › Firewall and (0.32) a project's Settings › Firewall. */
function Header({ intro, helpTo, badge, level = 1 }: { intro: React.ReactNode; helpTo: string; badge?: React.ReactNode; level?: 1 | 2 }) {
  const H = level === 2 ? 'h2' : 'h1'
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-6">
      <div className="min-w-0 space-y-1">
        <H className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight">Firewall{badge}</H>
        <p className="max-w-2xl text-sm text-muted-foreground">{intro}</p>
      </div>
      <Button variant="outline" size="sm" asChild><Link to={helpTo}><BookOpen />Guide</Link></Button>
    </div>
  )
}

function StatusBadge({ mode }: { mode: Mode }) {
  if (mode === 'enforce') return <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">Enforcing</Badge>
  if (mode === 'monitor') return <Badge variant="outline" className="border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300">Monitoring</Badge>
  return <Badge variant="outline" className="text-muted-foreground">Off</Badge>
}

function ModePicker({ value, busy, disabled, onChange }: { value: Mode; busy: Mode | null; disabled: boolean; onChange: (m: Mode) => void }) {
  return (
    <div role="radiogroup" aria-label="Firewall mode" className="grid gap-2 sm:grid-cols-3"
      onKeyDown={(e) => {
        const i = MODES.findIndex((m) => m.id === value)
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); onChange(MODES[(i + 1) % 3].id) }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); onChange(MODES[(i + 2) % 3].id) }
      }}>
      {MODES.map((m) => {
        const on = m.id === value
        return (
          <button key={m.id} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} disabled={disabled && !on} onClick={() => onChange(m.id)}
            className={cn('flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed',
              on ? 'border-primary/60 bg-primary/5 ring-1 ring-primary/30' : 'hover:bg-accent/50 disabled:opacity-60')}>
            <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg border', on ? 'border-primary/40 bg-primary/10 text-primary' : 'bg-muted/50 text-muted-foreground')}>
              {busy === m.id ? <Loader2 className="size-4 animate-spin" /> : <m.icon className="size-4" />}
            </span>
            <span className="min-w-0 space-y-0.5"><span className="block text-sm font-medium">{m.label}</span><span className="block text-xs text-muted-foreground">{m.text}</span></span>
          </button>
        )
      })}
    </div>
  )
}

function layersOf(rules: Rule[]) {
  const s = new Set<string>()
  for (const r of rules) { const l = r.layer ?? 'cms'; if (l === 'both') { s.add('cms'); s.add('site') } else s.add(l) }
  return (['cms', 'site'] as const).filter((l) => s.has(l)) // always CMS API first, then Website: the same order on every card
}

function Presets({ catalog, enabled, disabled, onChange }: { catalog: Catalog; enabled: string[]; disabled: boolean; onChange: (v: string[]) => void }) {
  return (
    <section aria-labelledby="fw-presets" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="fw-presets" className="text-sm font-semibold">Presets</h2>
        <span className="text-xs text-muted-foreground" title={`Curated lists ${LISTS_SOURCE_LABEL[catalog.lists.source]}`}>Curated lists {catalog.lists.version}{catalog.lists.source !== 'builtin' ? ' (updated)' : ''}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {catalog.presets.map((p) => {
          const on = enabled.includes(p.id)
          return (
            <div key={p.id} className={cn('flex flex-col rounded-xl border p-4 transition-colors', on && 'border-primary/50 bg-primary/[0.03]')}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-medium" id={`fw-preset-${p.id}`}>{p.title}</h3>
                  <div className="flex flex-wrap gap-1">{layersOf(p.rules).map((l) => <Badge key={l} variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{l === 'site' ? 'Website' : 'CMS API'}</Badge>)}</div>
                </div>
                <Switch checked={on} disabled={disabled} aria-labelledby={`fw-preset-${p.id}`} aria-describedby={p.tradeoff ? `fw-preset-tradeoff-${p.id}` : undefined} onCheckedChange={(v) => onChange(v ? [...enabled, p.id] : enabled.filter((x) => x !== p.id))} />
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{p.description}</p>
              {p.tradeoff ? (
                <p id={`fw-preset-tradeoff-${p.id}`} className={cn('mt-2 flex items-start gap-1.5 text-sm', p.tradeoffLevel === 'warning' ? 'text-amber-700 dark:text-amber-400' : 'text-foreground')}>
                  {p.tradeoffLevel === 'warning' ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  <span>{p.tradeoff}</span>
                </p>
              ) : null}
              <Collapsible className="mt-3">
                <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                  <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />{p.rules.length} {p.rules.length === 1 ? 'rule' : 'rules'}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="mt-2 space-y-1.5">
                    {p.rules.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge variant="outline" className={cn('h-5 px-1.5 text-[11px]', actionTone(r.action))}>{ACTION_LABEL[r.action]}{r.rateLimit ? ` ${r.rateLimit.requests}/${duration(r.rateLimit.windowSeconds)}` : ''}{r.ban ? `, ban after ${r.ban.hits}` : ''}</Badge>
                        <span className="text-muted-foreground">{r.description}</span>
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function AutoBanCard({ value, disabled, onChange }: { value: AutoBan; disabled: boolean; onChange: (v: AutoBan) => void }) {
  const num = (k: 'threshold' | 'windowSeconds' | 'banSeconds', v: string) => onChange({ ...value, [k]: Math.max(0, Math.floor(Number(v) || 0)) })
  return (
    <section aria-labelledby="fw-autoban" className="rounded-xl border">
      <div className="flex items-start justify-between gap-4 p-4">
        <div className="min-w-0 space-y-1">
          <h2 id="fw-autoban" className="text-sm font-semibold">Auto-ban</h2>
          <p className="text-sm text-muted-foreground">Temporarily bans an address (IPv6: its /64) after repeated failed anonymous requests, like fail2ban. Signed-in users and API tokens are never counted or banned.</p>
        </div>
        <Switch checked={value.enabled} disabled={disabled} aria-labelledby="fw-autoban" onCheckedChange={(enabled) => onChange({ ...value, enabled })} />
      </div>
      {value.enabled && (
        <div className="space-y-4 border-t p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5"><Label htmlFor="fw-ab-n">Failed requests</Label><Input id="fw-ab-n" type="number" min={3} value={value.threshold} disabled={disabled} onChange={(e) => num('threshold', e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="fw-ab-w">Within (seconds)</Label><Input id="fw-ab-w" type="number" min={5} value={value.windowSeconds} disabled={disabled} onChange={(e) => num('windowSeconds', e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="fw-ab-b">Ban for (seconds)</Label><Input id="fw-ab-b" type="number" min={30} value={value.banSeconds} disabled={disabled} onChange={(e) => num('banSeconds', e.target.value)} /></div>
          </div>
          <p className="text-xs text-muted-foreground">{value.threshold} counted responses within {duration(value.windowSeconds)} ban the address for {duration(value.banSeconds)}.</p>
          <div className="space-y-1.5">
            <Label id="fw-ab-st">Counted responses</Label>
            <ToggleGroup type="multiple" variant="outline" size="sm" value={value.statuses.map(String)} disabled={disabled} aria-labelledby="fw-ab-st" spacing={1} className="flex-wrap justify-start"
              onValueChange={(v) => v.length && onChange({ ...value, statuses: v.map(Number).sort() })}>
              {STATUSES.map((s) => <ToggleGroupItem key={s} value={String(s)} className="h-7 px-2.5 font-mono text-xs data-[state=on]:border-primary/50 data-[state=on]:bg-primary/10">{s}</ToggleGroupItem>)}
            </ToggleGroup>
            {value.statuses.includes(404) && <p className="text-xs text-amber-700 dark:text-amber-400">404 also counts your website's lookups of missing documents when it calls the API without a token.</p>}
          </div>
          <label className="flex items-center justify-between gap-3 text-sm"><span>Keep bans across restarts</span><Switch checked={value.persist} disabled={disabled} onCheckedChange={(persist) => onChange({ ...value, persist })} /></label>
        </div>
      )}
    </section>
  )
}

function WebsiteCard({ draft, catalog, pidPath }: { draft: Settings; catalog: Catalog; pidPath: string }) {
  const pid = pidPath.split('/')[3]
  const n = draft.rules.filter((r) => r.enabled !== false && (r.layer === 'site' || r.layer === 'both')).length
    + catalog.presets.filter((p) => draft.presets.includes(p.id)).reduce((s, p) => s + p.rules.filter((r) => r.layer === 'site' || r.layer === 'both').length, 0)
  const code = `// proxy.ts (Next 16) or middleware.ts (Next 15)
import { withSepareFirewall } from 'separe/next'

export const proxy = withSepareFirewall({
  apiUrl: process.env.SEPARE_URL!,          // ${window.location.origin}
  projectId: '${pid}',
  token: process.env.SEPARE_READ_TOKEN!,    // a read token (Settings › API › Tokens)
})`
  return (
    <section aria-labelledby="fw-site" className="space-y-3 rounded-xl border p-4">
      <div className="space-y-1">
        <h2 id="fw-site" className="text-sm font-semibold">On your website</h2>
        <p className="text-sm text-muted-foreground">
          {n ? `${n} ${n === 1 ? 'rule applies' : 'rules apply'} to the website.` : 'No rule applies to the website yet.'} Bots mostly visit the website, not the API: the Next.js helper evaluates these rules in your proxy with no round trip, and reports what it blocked back here.
        </p>
      </div>
      <CodeBlock code={code} label="proxy.ts" lang="ts" />
    </section>
  )
}

function RulesEditor({ rules, catalog, scope, disabled, onChange }: { rules: Rule[]; catalog: Catalog; scope: 'project' | 'instance'; disabled: boolean; onChange: (r: Rule[]) => void }) {
  const [editing, setEditing] = useState<{ index: number; rule: Rule | null } | null>(null)
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= rules.length) return; const next = [...rules]; [next[i], next[j]] = [next[j], next[i]]; onChange(next) }
  const remove = async (i: number) => {
    if (!(await confirmDialog({ title: `Delete rule ${rules[i].id}?`, description: 'The rule is removed from the draft; save to apply.', confirmLabel: 'Delete rule', destructive: true }))) return
    onChange(rules.filter((_, k) => k !== i))
  }
  const duplicate = (i: number) => {
    let id = `${rules[i].id}-copy`.slice(0, 64), n = 2
    while (rules.some((r) => r.id === id)) id = `${rules[i].id}-copy-${n++}`.slice(0, 64)
    const next = [...rules]; next.splice(i + 1, 0, { ...structuredClone(rules[i]), id }); onChange(next)
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">Allow rules run first and skip everything else; then bans; then the other rules from top to bottom. Block stops at the first match, log continues, rate limits stop only when used up. Presets run after your rules.</p>
        {!disabled && <Button size="sm" onClick={() => setEditing({ index: -1, rule: null })}><Plus />Add rule</Button>}
      </div>
      {rules.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="No custom rules" variant="card" action={!disabled ? <Button size="sm" variant="outline" onClick={() => setEditing({ index: -1, rule: null })}><Plus />Add rule</Button> : undefined}>
          Presets cover the common cases. Add a rule to allow your office, block an address range, or rate limit a path.
        </EmptyState>
      ) : (
        <SortableList items={rules} onReorder={onChange} disabled={disabled} idPrefix="fw-rule" className="divide-y overflow-hidden rounded-xl border">
          {(r, i, handle, dragging) => (
            <div className={cn('flex items-start gap-2 bg-card px-2 py-2.5 sm:px-3', dragging && 'shadow-lg ring-1 ring-primary/30', r.enabled === false && 'opacity-60')}>
              <DragHandle handle={handle} disabled={disabled} label={`Drag rule ${r.id} to reorder`} />
              <div className="min-w-0 flex-1 space-y-1 py-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className={cn('h-5 px-1.5 text-[11px]', actionTone(r.action))}>{ACTION_LABEL[r.action]}{r.rateLimit ? ` ${r.rateLimit.requests}/${duration(r.rateLimit.windowSeconds)}` : ''}{r.ban ? `, ban after ${r.ban.hits}` : ''}</Badge>
                  <button type="button" className="min-w-0 rounded font-mono text-sm break-all hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" onClick={() => setEditing({ index: i, rule: r })}>{r.id}</button>
                  {scope === 'project' && (r.layer ?? 'cms') !== 'cms' && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{LAYER_LABEL[r.layer!]}</Badge>}
                  {r.enabled === false && <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">Disabled</Badge>}
                </div>
                {r.description && <p className="text-sm text-muted-foreground">{r.description}</p>}
                <div className="flex flex-wrap gap-1">{matchSummary(r.match).map((s) => <span key={s} className="rounded bg-muted px-1.5 py-0.5 text-[11px] break-all text-muted-foreground">{s}</span>)}</div>
              </div>
              {!disabled && (
                <div className="flex shrink-0 items-center gap-1">
                  <Switch checked={r.enabled !== false} aria-label={`Enable rule ${r.id}`} onCheckedChange={(v) => onChange(rules.map((x, k) => (k === i ? (v ? (({ enabled: _e, ...rest }) => rest)(x) : { ...x, enabled: false }) : x)))} />
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for rule ${r.id}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setEditing({ index: i, rule: r })}><Pencil />Edit</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => duplicate(i)}><CopyIcon />Duplicate</DropdownMenuItem>
                      <DropdownMenuItem disabled={i === 0} onSelect={() => move(i, -1)}><ArrowUp />Move up</DropdownMenuItem>
                      <DropdownMenuItem disabled={i === rules.length - 1} onSelect={() => move(i, 1)}><ArrowDown />Move down</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => remove(i)}><Trash2 />Delete</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
            </div>
          )}
        </SortableList>
      )}
      <RuleSheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} rule={editing?.rule ?? null} catalog={catalog} scope={scope}
        existingIds={rules.map((r) => r.id)}
        onSave={(r) => { onChange(editing && editing.index >= 0 ? rules.map((x, k) => (k === editing.index ? r : x)) : [...rules, r]); setEditing(null) }} />
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { sentenceCase } from '@/lib/labels'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, KeyRound, Loader2, Pencil, Plus, RefreshCw, Send, Trash2, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { Delivery, Webhook } from '@/lib/types'
import { fullDate, inTime } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState, SecretField } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList' // TES-517 (B14): the shared log list
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'
import { optimistic } from '@/lib/optimistic' // TES-787
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'

const EVENTS = ['published', 'unpublished', 'deleted', 'submitted'] // WS-I: submitted = new form submission
/** TES-010: release lifecycle events (the server's RELEASE_EVENTS). */
const RELEASE_EVENTS = ['release.published', 'release.scheduled', 'release.unscheduled', 'release.failed', 'release.archived', 'release.unarchived', 'release.deleted']
/** TES-528: a failed single-document schedule and a changed profile (the server's OTHER_EVENTS). */
const OTHER_EVENTS = ['schedule.failed', 'profile.updated']
/** TES-544: media library changes (the server's ASSET_EVENTS). */
const ASSET_EVENTS = ['asset.created', 'asset.updated', 'asset.replaced', 'asset.deleted']
/** TES-551 (M2): background runs of custom AI agents (the agents module). */
const AI_RUN_EVENTS = ['ai.run.succeeded', 'ai.run.failed', 'ai.run.waiting']
const DEFAULT_EVENTS = ['published', 'unpublished', 'deleted']
/** TES-820: the events as people read them; the event name stays in the tooltip (it is what the payload carries). */
const EVENT_LABEL: Record<string, string> = {
  published: 'Published', unpublished: 'Unpublished', deleted: 'Deleted', submitted: 'Form submitted',
  'release.published': 'Release published', 'release.scheduled': 'Release scheduled', 'release.unscheduled': 'Release unscheduled', 'release.failed': 'Release failed',
  'release.archived': 'Release archived', 'release.unarchived': 'Release unarchived', 'release.deleted': 'Release deleted',
  'schedule.failed': 'Scheduled publish failed', 'profile.updated': 'Profile changed',
  'asset.created': 'Media added', 'asset.updated': 'Media edited', 'asset.replaced': 'Media file replaced', 'asset.deleted': 'Media deleted',
  'ai.run.succeeded': 'Agent run succeeded', 'ai.run.failed': 'Agent run failed', 'ai.run.waiting': 'Agent run waits for a person',
}
const eventLabel = (e: string) => EVENT_LABEL[e] ?? sentenceCase(e)
/** The server disables a webhook after this many failed attempts in a row. */
const AUTO_DISABLE_FAILURES = 50

/**
 * C4 (TES-517): deploy hooks are webhooks. A preset fills in the name, the deploy events and a 30 second wait; the server
 * (src/webhooks/presets.ts) adds what the provider needs (GitHub: the dispatch URL, the token header and the body).
 */
type PresetId = 'custom' | 'vercel' | 'netlify' | 'cloudflare-pages' | 'github-dispatch'
const PRESETS: { id: PresetId; label: string; name: string; url?: string; help: string }[] = [
  { id: 'custom', label: 'Custom', name: '', help: 'Any URL that accepts a signed JSON POST.' },
  { id: 'vercel', label: 'Vercel', name: 'Vercel', url: 'https://api.vercel.com/v1/integrations/deploy/…', help: 'Vercel › Project › Settings › Git › Deploy Hooks: create a hook and paste its URL.' },
  { id: 'netlify', label: 'Netlify', name: 'Netlify', url: 'https://api.netlify.com/build_hooks/…', help: 'Netlify › Site configuration › Build & deploy › Build hooks: add a hook and paste its URL.' },
  { id: 'cloudflare-pages', label: 'Cloudflare Pages', name: 'Cloudflare Pages', url: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/…', help: 'Cloudflare › Workers & Pages › your project › Settings › Builds › Deploy hooks: add a hook and paste its URL.' },
  { id: 'github-dispatch', label: 'GitHub Actions', name: 'GitHub Actions', help: 'Sends a repository_dispatch event; a workflow with "on: repository_dispatch" builds and deploys the site.' },
]
const PRESET_DEBOUNCE = 30

export function WebhooksSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['hooks', p.pid], queryFn: () => p.papi.get<{ hooks: Webhook[] }>('/hooks').then((r) => r.hooks), enabled: p.can('admin') })
  const [open, setOpen] = useState(false)
  const ro = !p.can('admin')
  return (
    <div className="space-y-6">
      <SettingsHeader title="Webhooks" description={<>HTTP POSTs when content is published, unpublished or deleted, a form is submitted or a release changes: rebuild a site or purge a cache. Bodies are signed with the webhook secret (<code className="text-xs">separe-signature</code>).</>}
        actions={!ro && <Button onClick={() => setOpen(true)}><Plus />New webhook</Button>} />
      <ReadOnlyNotice hidden="Webhooks, their URLs and their delivery logs are shown to admins only." />
      {ro ? null : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-28 rounded-xl" /> : q.data!.length === 0 ? (
        <EmptyState icon={Zap} title="No webhooks" variant="card" action={<Button onClick={() => setOpen(true)}><Plus />Create a webhook</Button>}>Notify your site or a deploy hook whenever content is published.</EmptyState>
      ) : (
        <div className="space-y-3">{q.data!.map((h) => <HookCard key={h.id} hook={h} onChanged={() => qc.invalidateQueries({ queryKey: ['hooks', p.pid] })} />)}</div>
      )}
      <HookDialog open={open} onOpenChange={setOpen} onSaved={() => qc.invalidateQueries({ queryKey: ['hooks', p.pid] })} />
    </div>
  )
}

function HookCard({ hook, onChanged }: { hook: Webhook; onChanged: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [testing, setTesting] = useState(false)
  // TES-530: ?hook=<id> (the "webhook failing" email) opens that webhook's deliveries and scrolls to it.
  const [params] = useSearchParams()
  const linked = params.get('hook') === hook.id
  const [open, setOpen] = useState(linked)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => { if (linked) card.current?.scrollIntoView({ block: 'start' }) }, [linked])
  const [editing, setEditing] = useState(false)
  const autoDisabled = !hook.enabled && hook.consecutiveFailures >= AUTO_DISABLE_FAILURES
  const headerCount = hook.headers?.length ?? 0
  const dsName = p.datasets.find((d) => d.id === hook.datasetId)?.name ?? hook.datasetId
  // TES-787: the switch flips at once; a refusal flips it back and says why; Undo flips it back.
  const toggle = (enabled: boolean, undoing = false): Promise<unknown> => optimistic(qc, {
    patches: [{ key: ['hooks', p.pid], update: (old: Webhook[] | undefined) => old?.map((h) => (h.id === hook.id ? { ...h, enabled } : h)) }],
    write: () => p.papi.send(`/hooks/${hook.id}`, { method: 'PATCH', body: { enabled } }),
    failed: enabled ? 'Could not switch the webhook on' : 'Could not switch the webhook off', rethrow: undoing,
    done: undoing ? undefined : enabled ? 'Webhook on' : 'Webhook off', description: hook.name,
    undo: undoing ? undefined : () => toggle(!enabled, true), undone: enabled ? 'Webhook off again' : 'Webhook on again',
  })
  const test = async () => {
    setTesting(true)
    try {
      const r = await p.papi.send<{ status: number; error?: string }>(`/hooks/${hook.id}/test`, { method: 'POST' })
      if (r.status >= 200 && r.status < 300) toast.success(`Test delivered — HTTP ${r.status}`)
      else toast.error('Test delivery failed', { description: r.status ? `HTTP ${r.status}` : r.error })
    } catch (e) { toastError(e) } finally { setTesting(false) }
  }
  const [secret, setSecret] = useState<string | null>(null)
  const [rotating, setRotating] = useState(false)
  const rotate = async () => {
    if (!(await confirmDialog({ title: 'Rotate the signing secret?', description: 'Deliveries are signed with the new secret right away. Update the receiving service, or it will reject them.', confirmLabel: 'Rotate secret' }))) return
    setRotating(true)
    try { const r = await p.papi.send<{ secret: string }>(`/hooks/${hook.id}/secret`, { method: 'POST' }); setSecret(r.secret); onChanged() } catch (e) { toastError(e) } finally { setRotating(false) }
  }
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete webhook “${hook.name}”?`, description: 'Its delivery log is deleted too.', confirmLabel: 'Delete webhook', destructive: true }))) return
    try { await p.papi.send(`/hooks/${hook.id}`, { method: 'DELETE' }); onChanged() } catch (e) { toastError(e) }
  }
  return (
    <Collapsible ref={card} open={open} onOpenChange={setOpen} className={cn('scroll-mt-20 rounded-xl border', linked && 'ring-2 ring-ring/40')} data-testid="webhook-card" data-hook={hook.id}>
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{hook.name}</span><Badge variant="secondary">{dsName}</Badge>
            {!hook.enabled && <Badge variant="outline">Disabled</Badge>}{hook.consecutiveFailures > 0 && <Badge variant="destructive" title={hook.failingSince ? `Failing since ${fullDate(hook.failingSince)}` : undefined}>{hook.consecutiveFailures} failures</Badge>}</div>
          <div className="truncate font-mono text-xs text-muted-foreground">{hook.url}</div>
          <div className="flex flex-wrap gap-1">{hook.events.map((e) => <Badge key={e} variant="outline" className="font-normal" title={e}>{eventLabel(e)}</Badge>)}
            {hook.filter && <Badge variant="outline" className="block max-w-full truncate font-mono text-[11px] font-normal" title={hook.filter}>filter: {hook.filter}</Badge>}
            {hook.projection && <Badge variant="outline" className="font-mono text-[11px] font-normal">projection</Badge>}
            {hook.includePrivate && <ToneBadge tone="violet" className="font-normal">private data</ToneBadge>}
            {headerCount > 0 && <Badge variant="outline" className="font-normal">{headerCount === 1 ? '1 header' : `${headerCount} headers`}</Badge>}
            {hook.debounceSeconds > 0 && <Badge variant="outline" className="font-normal" title="Changes within this time go out as one delivery">waits {hook.debounceSeconds} s</Badge>}</div>
          {autoDisabled && <p className="text-sm text-destructive">Turned off after {AUTO_DISABLE_FAILURES} failed attempts in a row. Fix the receiver, check it with Send test, then switch the webhook on: queued deliveries go out again.</p>}
        </div>
        <div className="flex items-center gap-2">
          <Switch checked={hook.enabled} onCheckedChange={(v) => void toggle(v)} aria-label={hook.enabled ? 'Disable webhook' : 'Enable webhook'} />
          <Button variant="outline" size="sm" onClick={test} disabled={testing}>{testing ? <Loader2 className="animate-spin" /> : <Send />}Send test</Button>
          <Button variant="ghost" size="icon-sm" aria-label="Edit webhook" onClick={() => setEditing(true)}><Pencil /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Delete webhook" onClick={remove}><Trash2 /></Button>
        </div>
      </div>
      <div className="flex items-center gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
        <span>Secret</span>
        {hook.secretError ? <span className="min-w-0 flex-1 truncate text-destructive" title={hook.secretError}>Cannot be decrypted — rotate it</span>
          : <code className="min-w-0 flex-1 truncate font-mono" aria-label="Secret (hidden)">{hook.secretHint ? `••••••••${hook.secretHint}` : '••••••••'}</code>}
        <Button variant="ghost" size="sm" onClick={rotate} disabled={rotating}>{rotating ? <Loader2 className="animate-spin" /> : <KeyRound />}Rotate</Button>
        <CollapsibleTrigger asChild><Button variant="ghost" size="sm">Deliveries<ChevronDown className={cn('transition-transform', open && 'rotate-180')} /></Button></CollapsibleTrigger>
      </div>
      <CollapsibleContent className="border-t">{open && <Deliveries hook={hook} />}</CollapsibleContent>
      <SecretDialog secret={secret} onClose={() => setSecret(null)} title="New signing secret" description={hook.name} />
      <HookDialog hook={hook} open={editing} onOpenChange={setEditing} onSaved={onChanged} />
    </Collapsible>
  )
}

function Deliveries({ hook }: { hook: Webhook }) {
  const p = useProject()
  // TES-364: server paging; the state stays in memory (several webhooks share the page).
  const t = useTableState({ local: true, defaultSort: 'time', defaultPageSize: 25 })
  const q = useQuery({ queryKey: ['deliveries', hook.id, t.query], placeholderData: (prev) => prev,
    queryFn: () => p.papi.send<{ deliveries: Delivery[]; total: number }>(`/hooks/${hook.id}/deliveries`, { method: 'GET', query: t.query }) })
  const retry = async (d: Delivery) => { try { await p.papi.send(`/hooks/deliveries/${d.id}/retry`, { method: 'POST' }); toast.success(d.status === 'pending' ? 'Sending now' : 'Queued for retry'); setTimeout(() => q.refetch(), 1500) } catch (e) { toastError(e) } }
  const ok = (s: string) => s === 'succeeded' || s === 'success' || s === 'delivered'
  const columns: Column<Delivery>[] = [
    { id: 'time', header: 'When', sortable: true, className: 'text-muted-foreground whitespace-nowrap', cell: (d) => <TimeAgo date={d.createdAt} /> },
    { id: 'document', header: 'Document', sortable: true, firstOrder: 'asc', className: 'max-w-40 truncate font-mono text-xs', cell: (d) => d.documentId },
    { id: 'operation', header: 'Event', showFrom: 'sm', cell: (d) => d.operation },
    { id: 'status', header: 'Status', sortable: true, firstOrder: 'asc', cell: (d) => <><Badge variant={ok(d.status) ? 'secondary' : d.status === 'pending' ? 'outline' : 'destructive'}>{d.status}{d.lastStatus ? ` · ${d.lastStatus}` : ''}</Badge>
      {d.status === 'pending' && d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now() && <div className="mt-1 text-xs text-muted-foreground" title={fullDate(d.nextAttemptAt)}>sends {inTime(d.nextAttemptAt)}</div>}
      {d.lastError && <div className="mt-1 max-w-56 truncate text-xs text-destructive" title={d.lastError}>{d.lastError}</div>}
      {!ok(d.status) && d.lastResponse && <div className="mt-0.5 max-w-56 truncate font-mono text-[11px] text-muted-foreground" title={d.lastResponse}>{d.lastResponse}</div>}</> },
    { id: 'attempts', header: 'Attempts', sortable: true, align: 'right', showFrom: 'md', className: 'tabular-nums text-muted-foreground', cell: (d) => d.attempts },
    { id: 'retry', header: <span className="sr-only">Retry</span>, width: '5.5rem', cell: (d) => d.status === 'failed' ? <Button size="xs" variant="outline" onClick={() => retry(d)}>Retry</Button>
      : d.status === 'pending' && d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now() ? <Button size="xs" variant="outline" onClick={() => retry(d)} title="Send it now instead of waiting">Send now</Button> : null },
  ]
  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center justify-end"><Button variant="ghost" size="sm" onClick={() => q.refetch()}><RefreshCw />Refresh</Button></div>
      <LogList label={`Deliveries of ${hook.name}`} columns={columns} rows={q.data?.deliveries} total={q.data?.total} rowKey={(d) => d.id} state={t} itemLabel="deliveries" maxHeight={null} dense
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()}
        retention={{ kept: '30 days', to: p.to('settings', 'retention') }}
        empty={<EmptyState icon={Send} title="No deliveries yet">Publish a document in this dataset to trigger one.</EmptyState>} />
    </div>
  )
}

/** TES-242: the signing secret is shown once (after creating a webhook or rotating its secret). */
function SecretDialog({ secret, onClose, title, description }: { secret: string | null; onClose: () => void; title: string; description: string }) {
  return (
    <Dialog open={!!secret} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        {secret && <SecretField label="Signing secret" secret={secret} autoFocus testId="webhook-secret" valueTestId="webhook-secret-value" note={<>The receiving service checks the <code className="text-xs">separe-signature</code> header with it.</>} />}
        <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** "Name: value" lines → the headers object. */
function parseHeaders(text: string): { headers: Record<string, string>; error: string } {
  const headers: Record<string, string> = {}
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue
    const at = line.indexOf(':')
    const name = at > 0 ? line.slice(0, at).trim() : ''
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) return { headers, error: `Line ${i + 1}: write "Name: value"` }
    headers[name] = line.slice(at + 1).trim()
  }
  return { headers, error: '' }
}

/** Create a webhook, or edit one (`hook`): everything except its dataset and secret. C4: a new one may start from a deploy hook preset. */
function HookDialog({ hook, open, onOpenChange, onSaved }: { hook?: Webhook; open: boolean; onOpenChange: (o: boolean) => void; onSaved: () => void }) {
  const p = useProject()
  const init = () => hook
    ? { preset: 'custom' as PresetId, name: hook.name, url: hook.url, dataset: p.datasets.find((d) => d.id === hook.datasetId)?.name ?? p.ds, events: [...hook.events], filter: hook.filter ?? '', projection: hook.projection ?? '', headers: '', removed: [] as string[], includePrivate: !!hook.includePrivate, debounce: String(hook.debounceSeconds ?? 0), repo: '', token: '', eventType: '' }
    : { preset: 'custom' as PresetId, name: '', url: '', dataset: p.ds, events: [...DEFAULT_EVENTS], filter: '', projection: '', headers: '', removed: [] as string[], includePrivate: false, debounce: '0', repo: '', token: '', eventType: '' }
  const [f, setF] = useState(init)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null)
  const preset = PRESETS.find((x) => x.id === f.preset)!
  const github = f.preset === 'github-dispatch'
  const custom = f.preset === 'custom'
  const urlErr = !github && f.url && !/^https?:\/\//.test(f.url) ? 'Must start with http:// or https://' : ''
  const repoErr = github && f.repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(f.repo) ? 'Write owner/name, e.g. acme/website' : ''
  const debounce = Number(f.debounce)
  const debounceErr = f.debounce !== '' && (!Number.isInteger(debounce) || debounce < 0 || debounce > 3600) ? 'A whole number of seconds from 0 to 3600' : ''
  const parsed = parseHeaders(f.headers)
  const ready = github ? !!f.repo && !!f.token && !repoErr : !!f.url && !urlErr
  const close = (o: boolean) => onOpenChange(o)
  // Opening starts from the webhook as it is now (or an empty form).
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) { setWasOpen(open); if (open) setF(init()) }
  const toggleEvent = (ev: string, on: boolean) => setF({ ...f, events: on ? [...f.events, ev] : f.events.filter((x) => x !== ev) })
  const choose = (id: PresetId) => {
    const next = PRESETS.find((x) => x.id === id)!
    const wasDefault = !f.name || PRESETS.some((x) => x.name === f.name)
    setF({ ...f, preset: id, name: wasDefault ? next.name : f.name, events: id === 'custom' ? f.events : [...DEFAULT_EVENTS], debounce: id === 'custom' ? f.debounce : String(PRESET_DEBOUNCE) })
  }
  const submit = async () => {
    if (!f.events.length) return toast.error('Pick at least one event')
    setBusy(true)
    try {
      const debounceSeconds = f.debounce === '' ? 0 : debounce
      const common = { name: f.name, events: f.events, filter: f.filter || undefined, debounceSeconds }
      if (hook) {
        // TES-450: header values are write-only; PATCH merges: new or replaced values, null for the removed ones.
        const headers = { ...Object.fromEntries(f.removed.map((k) => [k, null])), ...parsed.headers }
        await p.papi.send(`/hooks/${hook.id}`, { method: 'PATCH', body: { ...common, filter: f.filter, url: f.url, projection: f.projection, includePrivate: f.includePrivate, ...(Object.keys(headers).length ? { headers } : {}) } })
        toast.success('Webhook saved'); onSaved(); onOpenChange(false)
      } else {
        const body = github ? { ...common, dataset: f.dataset, preset: f.preset, repo: f.repo.trim(), token: f.token.trim(), ...(f.eventType.trim() ? { eventType: f.eventType.trim() } : {}) }
          : custom ? { ...common, dataset: f.dataset, url: f.url, headers: parsed.headers, projection: f.projection || undefined, includePrivate: f.includePrivate }
          : { ...common, dataset: f.dataset, preset: f.preset, url: f.url }
        const r = await p.papi.send<{ hook: Webhook; secret: string }>('/hooks', { body })
        toast.success('Webhook created'); onSaved(); onOpenChange(false)
        setCreated({ name: r.hook.name, secret: r.secret })
      }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const eventBox = (ev: string) => (
    <label key={ev} className="flex items-center gap-2 text-sm" title={ev}><Checkbox checked={f.events.includes(ev)} onCheckedChange={(v) => toggleEvent(ev, v === true)} />{eventLabel(ev)}</label>
  )
  return (<>
    <SecretDialog secret={created?.secret ?? null} onClose={() => setCreated(null)} title="Webhook created" description={created?.name ?? ''} />
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (ready && !parsed.error && !debounceErr) submit() }}>
          <DialogHeader><DialogTitle>{hook ? 'Edit webhook' : 'New webhook'}</DialogTitle><DialogDescription>Separe POSTs JSON to this URL and retries failed deliveries.</DialogDescription></DialogHeader>
          {!hook && (
            <div className="space-y-2">
              <Label htmlFor="wh-preset">Send to</Label>
              <Select value={f.preset} onValueChange={(v) => choose(v as PresetId)}>
                <SelectTrigger id="wh-preset" className="w-full" data-testid="webhook-preset"><SelectValue /></SelectTrigger>
                <SelectContent>{PRESETS.map((x) => <SelectItem key={x.id} value={x.id}>{x.id === 'custom' ? 'Custom webhook' : `${x.label} deploy hook`}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{preset.help}</p>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="wh-name">Name</Label><Input id="wh-name" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Rebuild site" /></div>
            <div className="space-y-2"><Label>Dataset</Label><Select value={f.dataset} disabled={!!hook} onValueChange={(v) => setF({ ...f, dataset: v })}><SelectTrigger className="w-full" aria-label="Dataset"><SelectValue /></SelectTrigger><SelectContent>{p.datasets.map((d) => <SelectItem key={d.id} value={d.name}>{d.name}</SelectItem>)}</SelectContent></Select></div>
          </div>
          {github ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2"><Label htmlFor="wh-repo">Repository</Label><Input id="wh-repo" required value={f.repo} onChange={(e) => setF({ ...f, repo: e.target.value })} placeholder="acme/website" className="font-mono text-xs" aria-invalid={!!repoErr} />{repoErr && <p className="text-sm text-destructive">{repoErr}</p>}</div>
              <div className="space-y-2"><Label htmlFor="wh-event-type">Event type <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="wh-event-type" value={f.eventType} onChange={(e) => setF({ ...f, eventType: e.target.value })} placeholder="separe_publish" className="font-mono text-xs" /></div>
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="wh-token">GitHub token</Label><Input id="wh-token" type="password" autoComplete="off" required value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} placeholder="github_pat_…" className="font-mono text-xs" />
                <p className="text-xs text-muted-foreground">A fine-grained token for this repository with Contents: read and write. It is stored encrypted as the Authorization header and never shown again.</p></div>
            </div>
          ) : (
            <div className="space-y-2"><Label htmlFor="wh-url">URL</Label><Input id="wh-url" type="url" required value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder={preset.url ?? 'https://www.example.com/api/revalidate'} className="font-mono text-xs" aria-invalid={!!urlErr} />{urlErr && <p className="text-sm text-destructive">{urlErr}</p>}</div>
          )}
          <fieldset className="space-y-2"><legend className="text-sm font-medium">Events</legend><div className="flex flex-wrap gap-x-4 gap-y-2">{EVENTS.map(eventBox)}</div></fieldset>
          <fieldset className="space-y-2"><legend className="text-sm font-medium">Release events <span className="font-normal text-muted-foreground">(optional)</span></legend><div className="flex flex-wrap gap-x-4 gap-y-2">{RELEASE_EVENTS.map(eventBox)}</div></fieldset>
          <fieldset className="space-y-2"><legend className="text-sm font-medium">Schedule and profile events <span className="font-normal text-muted-foreground">(optional)</span></legend><div className="flex flex-wrap gap-x-4 gap-y-2">{OTHER_EVENTS.map(eventBox)}</div></fieldset>
          <fieldset className="space-y-2" data-testid="wh-asset-events"><legend className="text-sm font-medium">Media events <span className="font-normal text-muted-foreground">(optional)</span></legend><div className="flex flex-wrap gap-x-4 gap-y-2">{ASSET_EVENTS.map(eventBox)}</div>
            <p className="text-xs text-muted-foreground">Uploads, metadata edits, replaced files and deletes in the media library. The filter applies to each file.</p></fieldset>
          {(p.moduleOn('agents') || AI_RUN_EVENTS.some((e) => f.events.includes(e))) && (
            <fieldset className="space-y-2" data-testid="wh-ai-run-events"><legend className="text-sm font-medium">AI agent events <span className="font-normal text-muted-foreground">(optional)</span></legend><div className="flex flex-wrap gap-x-4 gap-y-2">{AI_RUN_EVENTS.map(eventBox)}</div>
              <p className="text-xs text-muted-foreground">A background run of a custom agent finished, failed, or waits for a person in All tasks.</p></fieldset>
          )}
          <div className="space-y-2">
            <Label htmlFor="wh-debounce">Wait for more changes <span className="font-normal text-muted-foreground">(seconds)</span></Label>
            <Input id="wh-debounce" type="number" inputMode="numeric" min={0} max={3600} value={f.debounce} onChange={(e) => setF({ ...f, debounce: e.target.value })} className="w-32" aria-invalid={!!debounceErr} aria-describedby="wh-debounce-help" />
            <p id="wh-debounce-help" className="text-xs text-muted-foreground">0 sends every change on its own. More: changes within that time go out as one delivery (the last change's body), so a burst of publishes starts one deploy.</p>
            {debounceErr && <p className="text-sm text-destructive">{debounceErr}</p>}
          </div>
          <div className="space-y-2"><Label htmlFor="wh-filter">Filter <span className="font-normal text-muted-foreground">(GROQ, optional)</span></Label><Input id="wh-filter" value={f.filter} onChange={(e) => setF({ ...f, filter: e.target.value })} placeholder={'_type == "post"'} className="font-mono text-xs" /></div>
          {(custom || hook) && <>
            <div className="space-y-2"><Label htmlFor="wh-proj">Projection <span className="font-normal text-muted-foreground">(optional body shape)</span></Label><Input id="wh-proj" value={f.projection} onChange={(e) => setF({ ...f, projection: e.target.value })} placeholder={'{_id, _type, "slug": slug.current}'} className="font-mono text-xs" /></div>
            <div className="space-y-2">
              {!!hook?.headers?.length && (
                <ul className="space-y-1" aria-label="Saved headers" data-testid="webhook-saved-headers">
                  {hook.headers.map((name) => {
                    const gone = f.removed.includes(name)
                    return (
                      <li key={name} className="flex items-center gap-2 rounded-md border px-2 py-1 font-mono text-xs">
                        <span className={gone ? 'min-w-0 flex-1 truncate text-muted-foreground line-through' : 'min-w-0 flex-1 truncate'}>{name}: <span aria-hidden>••••••</span><span className="sr-only">value hidden</span></span>
                        <Button type="button" size="sm" variant="ghost" className="h-6 px-2 font-sans" onClick={() => setF({ ...f, removed: gone ? f.removed.filter((x) => x !== name) : [...f.removed, name] })} aria-label={gone ? `Keep header ${name}` : `Remove header ${name}`}>{gone ? 'Keep' : 'Remove'}</Button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {hook?.headersError && <p className="text-sm text-destructive">{hook.headersError}</p>}
              <Label htmlFor="wh-headers">{hook?.headers?.length ? 'Add or replace headers' : 'Headers'} <span className="font-normal text-muted-foreground">(optional, one "Name: value" per line)</span></Label>
              <Textarea id="wh-headers" rows={2} value={f.headers} onChange={(e) => setF({ ...f, headers: e.target.value })} placeholder="Authorization: Bearer …" className="font-mono text-xs" aria-invalid={!!parsed.error} />
              <p className="text-xs text-muted-foreground">Values are encrypted and never shown again; send a header again to replace its value.</p>
              {parsed.error && <p className="text-sm text-destructive">{parsed.error}</p>}</div>
            <label className="flex items-start justify-between gap-4 rounded-lg border p-3 text-sm">
              <span><span className="font-medium">Include private documents</span><span className="block text-muted-foreground">Send events for private types (e.g. leads to a CRM). Off: private documents never reach this URL and dereference to null in projections. The <code>submitted</code> event is always delivered when selected.</span></span>
              <Switch checked={f.includePrivate} onCheckedChange={(v) => setF({ ...f, includePrivate: v })} aria-label="Include private documents" />
            </label>
          </>}
          <DialogFooter sticky><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !ready || !!parsed.error || !!debounceErr}>{busy && <Loader2 className="animate-spin" />}{hook ? 'Save' : 'Create webhook'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>)
}

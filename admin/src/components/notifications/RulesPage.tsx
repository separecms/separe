// Notifications › Rules (Server admin, Organization settings, a project's Settings): which activity of the level goes to
// which channel, with a template, a burst window, a limit and quiet hours. The preview is the dry run agents get from
// upsert_notification_rule. A rule never sends a private type unless it says so.
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { BellRing, Loader2, MoreHorizontal, Pencil, Play, Plus, Power, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { fullDate, browserZone } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/app/layout'
import { DatasetPicker, ProjectPicker, TypePicker } from '@/components/app/scope-pickers'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, CodeBlock, EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { StatusChip, type StatusInfo } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { SearchField } from '@/components/app/SearchField'
import { PauseButton, PauseNotice, usePause, type NotificationLevel } from './pause'
import { channelKind } from './kinds'
import { CHANNEL_STATUS, kindLabel, useChannels, useRefresh, useRules, type Catalog, type Channel, type Message, type Preview, type Quiet, type Rule } from './api'
import { FailingChannels } from './ChannelsPage'

/** TES-853: a rule shows only what is not normal (TES-824): Off or Failing, no chip while it is on. */
const RULE_STATUS: Record<string, StatusInfo> = { on: null, failing: { label: 'Failing', tone: 'warn' }, off: { label: 'Off', tone: 'muted' } }
const BATCH: { value: string; label: string }[] = [{ value: '0', label: 'Each entry on its own' }, { value: '60', label: 'Collect for 1 minute' }, { value: '300', label: 'Collect for 5 minutes' }, { value: '900', label: 'Collect for 15 minutes' }, { value: '3600', label: 'Collect for 1 hour' }]

/** The rules of a level: which activity goes to which channel. */
export function RulesPage({ base, level, description, channelsTo }: { base: string; level: NotificationLevel; description: ReactNode; /** The Channels page. */ channelsTo: string }) {
  const navigate = useNavigate()
  const refresh = useRefresh(base)
  const pause = usePause(base, 'rules')
  const rules = useRules(base), channelsQ = useChannels(base)
  const channels = channelsQ.data?.channels
  const canManage = rules.data?.canManage ?? false
  const [editing, setEditing] = useState<Rule | 'new' | null>(null)
  const catalog = useCatalog(base)
  const toggle = async (r: Rule) => {
    try { await api(`${base}/notification-rules/${r.id}`, { method: 'PATCH', body: { enabled: !r.enabled } }); toast.success(r.enabled ? 'Rule off' : 'Rule on', { description: r.name }); refresh() } catch (e) { toastError(e) }
  }
  const remove = async (r: Rule) => {
    if (!(await confirmDialog({ title: `Delete the rule “${r.name}”?`, description: 'Its channels stay. Turn the rule off instead to keep it for later.', confirmLabel: 'Delete rule', destructive: true }))) return
    try { await api(`${base}/notification-rules/${r.id}`, { method: 'DELETE' }); toast.success('Rule deleted', { description: r.name }); refresh() } catch (e) { toastError(e) }
  }
  const columns: Column<Rule>[] = [
    { id: 'name', header: 'Name', primary: true, cell: (r) => <span className="font-medium">{r.name}</span> },
    { id: 'what', header: 'What it sends', cell: (r) => <ActionBadges actions={r.filters.action ?? []} catalog={catalog.data} /> },
    { id: 'to', header: 'To', cell: (r) => r.channels.length ? <span className="text-sm">{r.channels.map((c) => c.name).join(', ')}</span> : <span className="text-sm text-destructive">No channel</span> },
    { id: 'status', header: 'Status', cell: (r) => <StatusChip status={!r.enabled ? 'off' : r.channels.some((c) => c.state === 'paused' || c.state === 'failing') ? 'failing' : 'on'} map={RULE_STATUS} data-testid="rule-status" /> },
    { id: 'last', header: 'Last sent', showFrom: 'md', className: 'whitespace-nowrap text-muted-foreground', cell: (r) => (r.lastMatchedAt ? <TimeAgo date={r.lastMatchedAt} /> : 'Never') },
    { id: 'menu', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (r) => canManage && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`} onClick={(e) => e.stopPropagation()}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem onSelect={() => setEditing(r)}><Pencil />Edit</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void toggle(r)}><Power />{r.enabled ? 'Turn off' : 'Turn on'}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void remove(r)}><Trash2 />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) },
  ]
  const noChannels = channels && channels.length === 0
  return (
    <div className="space-y-6" data-testid="notification-rules-page" data-level={level}>
      <PageHeader title="Notification rules" description={description}
        actions={canManage && (rules.data?.rules.length ?? 0) > 0 ? <><PauseButton control={pause} /><Button onClick={() => setEditing('new')} disabled={noChannels} data-testid="notifications-new-rule"><Plus />New rule</Button></> : null} />
      <PauseNotice control={pause} level={level} />
      <FailingChannels channels={channels} channelsTo={channelsTo} />
      <DataTable label="Notification rules" columns={columns} rows={rules.data?.rules} rowKey={(r) => r.id} loading={rules.isLoading} error={rules.error} onRetry={() => rules.refetch()} maxHeight={null}
        onRowClick={canManage ? (r) => setEditing(r) : undefined} rowLabel={(r) => `Edit the rule ${r.name}`} rowProps={(r) => ({ 'data-rule': r.id })} itemLabel="rules" hidePager testId="notification-rules"
        empty={noChannels
          ? <EmptyState icon={BellRing} title="Add a channel first" variant="card" action={canManage ? <Button onClick={() => navigate(channelsTo)}><Plus />Add a channel</Button> : undefined}>A rule sends to a channel: a team chat, email addresses or phones.</EmptyState>
          : <EmptyState icon={BellRing} title="No rules yet" variant="card" action={canManage ? <Button onClick={() => setEditing('new')}><Plus />New rule</Button> : undefined}>Send published pages, failed automations or security events to your team as they happen.</EmptyState>} />
      {editing && <RuleSheet base={base} level={level} rule={editing === 'new' ? null : editing} channels={channels ?? []} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  )
}

/** The activity a rule can name, with a sentence each (shared by the rules list and the rule sheet). */
const useCatalog = (base: string) => useQuery({ queryKey: ['notifications', base, 'actions'], queryFn: () => api<Catalog>(`${base}/notification-rules/actions`), staleTime: 300_000 })
/** An action's sentence from the catalog ("A document was published"), a pattern's description, or the name itself. */
const actionText = (a: string, catalog?: Catalog) => (a === '*' ? 'Every action' : catalog?.groups.flatMap((g) => g.actions).find((x) => x.action === a)?.description ?? catalog?.wildcards.find((w) => w.pattern === a)?.description ?? a)

function ActionBadges({ actions, catalog }: { actions: string[]; catalog?: Catalog }) {
  const shown = actions.slice(0, 3)
  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((a) => { const text = actionText(a, catalog); return <Badge key={a} variant="outline" className={cn('max-w-64 font-normal', text === a && 'font-mono text-[11px]')} title={a} data-action={a}><span className="truncate">{text}</span></Badge> })}
      {actions.length > shown.length && <Badge variant="outline" className="font-normal">+{actions.length - shown.length}</Badge>}
    </div>
  )
}

function RuleSheet({ base, level, rule, channels, onClose, onSaved }: { base: string; level: NotificationLevel; rule: Rule | null; channels: Channel[]; onClose: () => void; onSaved: () => void }) {
  const catalog = useCatalog(base)
  const [name, setName] = useState(rule?.name ?? '')
  const [enabled, setEnabled] = useState(rule?.enabled ?? true)
  const [actions, setActions] = useState<string[]>(rule?.filters.action ?? [])
  const [docType, setDocType] = useState<string[]>(rule?.filters.docType ?? [])
  const [dataset, setDataset] = useState<string[]>(rule?.filters.dataset ?? [])
  const [project, setProject] = useState<string[]>(rule?.filters.project ?? [])
  const [actor, setActor] = useState((rule?.filters.actorKind ?? []).join(',') || 'any')
  const [chosen, setChosen] = useState<string[]>(rule?.channels.map((c) => c.id) ?? (channels.length === 1 ? [channels[0].id] : []))
  const [title, setTitle] = useState(rule?.template?.title ?? '')
  const [text, setText] = useState(rule?.template?.text ?? '')
  const [batch, setBatch] = useState(String(rule?.batchSeconds ?? 0))
  const [limit, setLimit] = useState(rule?.maxPerHour ? String(rule.maxPerHour) : '')
  const [quiet, setQuiet] = useState<Quiet | null>(rule?.quietHours ?? null)
  const [priv, setPriv] = useState(rule?.includePrivate ?? false)
  const [busy, setBusy] = useState<'save' | 'preview' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const others = (rule?.filters ? Object.fromEntries(Object.entries(rule.filters).filter(([k]) => !['action', 'docType', 'dataset', 'project', 'actorKind'].includes(k))) : {})
  const body = () => ({
    name: name.trim(), enabled, channels: chosen,
    filters: { ...others, action: actions, ...(docType.length ? { docType } : {}), ...(dataset.length ? { dataset } : {}),
      ...(level !== 'project' && project.length ? { project } : {}), ...(actor !== 'any' ? { actorKind: actor.split(',') } : {}) },
    template: title.trim() || text.trim() ? { ...(title.trim() ? { title: title.trim() } : {}), ...(text.trim() ? { text: text.trim() } : {}) } : null,
    batchSeconds: Number(batch), maxPerHour: limit.trim() ? Number(limit) : null, quietHours: quiet, includePrivate: priv,
  })
  const send = async (dryRun: boolean) => {
    setBusy(dryRun ? 'preview' : 'save'); setError(null)
    try {
      const path = rule ? `${base}/notification-rules/${rule.id}` : `${base}/notification-rules`
      const r = await api<{ preview?: Preview }>(path, { method: rule ? 'PATCH' : 'POST', body: { ...body(), ...(dryRun ? { dryRun: true } : {}) } })
      if (dryRun) setPreview(r.preview ?? null)
      else { toast.success(rule ? 'Rule saved' : 'Rule created', { description: name }); onSaved(); onClose() }
    } catch (e) { setError(e) } finally { setBusy(null) }
  }
  const ready = !!name.trim() && actions.length > 0 && chosen.length > 0
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="notification-rule-sheet">
        <SheetHeader className="border-b">
          <SheetTitle>{rule ? `Edit “${rule.name}”` : 'New rule'}</SheetTitle>
          <SheetDescription>Which activity goes to which channel. A rule sends only what this level's administrators read in its activity log.</SheetDescription>
        </SheetHeader>
        <form className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); if (ready) void send(false) }}>
          <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
            <div className="space-y-1.5"><Label htmlFor="rule-name">Name</Label><Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Published posts to the team chat" maxLength={100} autoFocus /></div>
            <div className="flex items-center gap-2 pb-2"><Switch id="rule-on" checked={enabled} onCheckedChange={setEnabled} /><Label htmlFor="rule-on">On</Label></div>
          </div>
          <Section title="When" description="The activity this rule sends. Pick actions, or type a pattern such as forms.* or auth.2fa.*.">
            <ActionPicker catalog={catalog.data} loading={catalog.isLoading} error={catalog.error} value={actions} onChange={setActions} />
            {actions.includes(FORM_SUBMITTED) && !priv && <p className="text-xs text-amber-700 dark:text-amber-300" role="status" data-testid="rule-private-hint">Form submissions are private: this rule sends them only with <b className="font-medium">Include private types and datasets</b> on, below. The message names the form, never what was written.</p>}
          </Section>
          <Section title="Only" description="Leave a field empty to send for all.">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="rule-types">Document types</Label><TypePicker id="rule-types" value={docType} onChange={setDocType} testId="rule-types" /></div>
              <div className="space-y-1.5"><Label htmlFor="rule-datasets">Datasets</Label><DatasetPicker id="rule-datasets" value={dataset} onChange={setDataset} testId="rule-datasets" /></div>
              <div className="space-y-1.5"><Label htmlFor="rule-actor">Done by</Label>
                <Select value={actor} onValueChange={setActor}>
                  <SelectTrigger id="rule-actor" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="any">Anyone</SelectItem><SelectItem value="user">People</SelectItem><SelectItem value="agent,token">Agents and tokens</SelectItem><SelectItem value="system">Separe itself (schedules, jobs)</SelectItem></SelectContent>
                </Select></div>
              {level !== 'project' && <div className="space-y-1.5"><Label htmlFor="rule-projects">Projects</Label><ProjectPicker id="rule-projects" value={project} onChange={setProject} options={catalog.data?.projects ?? []} disabled={!catalog.data} placeholder={level === 'organization' ? 'All its projects' : 'All projects'} testId="rule-projects" /></div>}
            </div>
            <div className="flex items-start gap-2 pt-1"><Checkbox id="rule-private" checked={priv} onCheckedChange={(v) => setPriv(v === true)} className="mt-0.5" />
              <Label htmlFor="rule-private" className="block font-normal leading-snug">Include private types and datasets<span className="block text-xs text-muted-foreground">Their activity stays in the Studio unless you choose this: a chat or a phone is outside Separe.</span></Label></div>
          </Section>
          <Section title="Send to" description={channels.length ? undefined : 'This level has no channel yet: add one in Channels.'}>
            <div className="grid gap-2 sm:grid-cols-2">
              {channels.map((c) => {
                const Icon = channelKind(c.kind).icon
                const on = chosen.includes(c.id)
                return (
                  <label key={c.id} className={cn('flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50', on && 'border-primary bg-accent/40')}>
                    <Checkbox checked={on} onCheckedChange={(v) => setChosen((x) => (v === true ? [...x, c.id] : x.filter((y) => y !== c.id)))} aria-label={c.name} />
                    <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.name}</span><span className="block truncate text-xs text-muted-foreground">{kindLabel(c)}</span></span>
                    <StatusChip status={c.state} map={CHANNEL_STATUS} />
                  </label>
                )
              })}
            </div>
          </Section>
          <Section title="Pace" description="Collecting puts a burst of activity into one message.">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="rule-batch">Bursts</Label>
                <Select value={batch} onValueChange={setBatch}><SelectTrigger id="rule-batch" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{BATCH.map((b) => <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1.5"><Label htmlFor="rule-limit">Most messages an hour, per channel</Label><Input id="rule-limit" type="number" min={1} max={1000} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="No limit" /></div>
            </div>
            <div className="space-y-2 pt-1">
              <div className="flex items-center gap-2"><Switch id="rule-quiet" checked={!!quiet} onCheckedChange={(v) => setQuiet(v ? { from: '22:00', to: '07:00', timeZone: browserZone() } : null)} /><Label htmlFor="rule-quiet">Quiet hours</Label></div>
              {quiet && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5"><Label htmlFor="quiet-from">From</Label><DateTimeInput kind="time" id="quiet-from" value={quiet.from} onChange={(v) => setQuiet({ ...quiet, from: v })} timeClassName="w-full" /></div>
                  <div className="space-y-1.5"><Label htmlFor="quiet-to">Until</Label><DateTimeInput kind="time" id="quiet-to" value={quiet.to} onChange={(v) => setQuiet({ ...quiet, to: v })} timeClassName="w-full" /></div>
                  <div className="space-y-1.5"><Label htmlFor="quiet-zone">Time zone</Label><Input id="quiet-zone" value={quiet.timeZone} onChange={(e) => setQuiet({ ...quiet, timeZone: e.target.value })} /></div>
                  <p className="text-xs text-muted-foreground sm:col-span-3">Activity during quiet hours waits and goes out as one message when they end.</p>
                </div>
              )}
            </div>
          </Section>
          <Section title="Message" description={<>Leave empty for the default of each action. Placeholders: {Object.keys(catalog.data?.placeholders ?? { summary: '', actor: '', where: '', url: '' }).map((k) => <code key={k} className="mr-1 text-[11px]">{`{${k}}`}</code>)}</>}>
            <div className="space-y-3">
              <div className="space-y-1.5"><Label htmlFor="rule-title">Title</Label><Input id="rule-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={catalog.data?.defaultTemplate.title ?? '{summary}'} maxLength={200} /></div>
              <div className="space-y-1.5"><Label htmlFor="rule-text">Text</Label><Textarea id="rule-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={catalog.data?.defaultTemplate.text || 'Optional. Who, what and when are shown with the message.'} maxLength={1000} /></div>
            </div>
          </Section>
          <Section title="Preview" description="What this rule would have sent of the latest 50 activity entries, and the message each channel gets." actions={<Button type="button" variant="outline" size="sm" onClick={() => void send(true)} disabled={!actions.length || !chosen.length || busy !== null}>{busy === 'preview' ? <Loader2 className="animate-spin" /> : <Play />}Preview</Button>}>
            {preview ? <PreviewView preview={preview} /> : <p className="text-sm text-muted-foreground">{!actions.length || !chosen.length ? 'Choose the activity and a channel first.' : 'Run the preview before you save.'}</p>}
          </Section>
          {error ? <ActionError error={error} /> : null}
          <button type="submit" hidden />
        </form>
        <SheetFooter className="mt-0 flex-row justify-end gap-2 border-t bg-background">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={() => void send(false)} disabled={!ready || busy !== null}>{busy === 'save' && <Loader2 className="animate-spin" />}{rule ? 'Save rule' : 'Create rule'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function Section({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex items-start justify-between gap-3">
        <div><h3 className="text-sm font-semibold">{title}</h3>{description && <p className="text-xs text-muted-foreground">{description}</p>}</div>
        {actions}
      </div>
      {children}
    </section>
  )
}

/** A visitor sent a form (its entry in the log is the created document of a private type). */
const FORM_SUBMITTED = 'form.submitted'
/** What most rules send, listed first in the picker (each also stays in its own area). */
const COMMON_ACTIONS = ['document.published', 'document.deleted', FORM_SUBMITTED, 'automation.run.failed', 'ai.agent.escalated', 'auth.2fa.policy_updated']

function ActionPicker({ catalog, loading, error, value, onChange }: { catalog?: Catalog; loading: boolean; error: unknown; value: string[]; onChange: (v: string[]) => void }) {
  const [q, setQ] = useState('')
  const [pattern, setPattern] = useState('')
  const groups = useMemo(() => {
    const s = q.trim().toLowerCase()
    const all = catalog?.groups.flatMap((g) => g.actions) ?? []
    const common = { category: 'common', title: 'Common', actions: COMMON_ACTIONS.flatMap((a) => all.filter((x) => x.action === a)) }
    return [...(common.actions.length ? [common] : []), ...(catalog?.groups ?? [])].map((g) => ({ ...g, actions: g.actions.filter((a) => !s || a.action.includes(s) || a.description.toLowerCase().includes(s)) })).filter((g) => g.actions.length)
  }, [catalog, q])
  const toggle = (a: string, on: boolean) => onChange(on ? [...new Set([...value, a])] : value.filter((x) => x !== a))
  const add = () => { const p = pattern.trim(); if (p) { toggle(p, true); setPattern('') } }
  if (error) return <ErrorState error={error} size="compact" />
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Chosen activity">
          {value.map((a) => <Badge key={a} variant="secondary" className="gap-1 font-normal" title={a}>{actionText(a, catalog)}
            <button type="button" className="rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`Remove ${a}`} onClick={() => toggle(a, false)}><X className="size-3" /></button></Badge>)}
        </div>
      )}
      <div className="flex gap-2">
        <SearchField className="flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search activity" aria-label="Search activity" />
        <Input className="w-44 font-mono text-xs" value={pattern} onChange={(e) => setPattern(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder="forms.*" aria-label="Add a pattern" />
        <Button type="button" variant="outline" onClick={add} disabled={!pattern.trim()}>Add</Button>
      </div>
      <div className="max-h-64 overflow-y-auto rounded-lg border" data-testid="action-picker">
        {loading ? <div className="space-y-2 p-3"><Skeleton className="h-5" /><Skeleton className="h-5" /><Skeleton className="h-5" /></div> : groups.length === 0 ? <p className="p-3 text-sm text-muted-foreground">No activity matches. Add it as a pattern instead.</p> : groups.map((g) => (
          <div key={g.category}>
            <div className="sticky top-0 border-b bg-muted/80 px-3 py-1 text-xs font-medium text-muted-foreground backdrop-blur">{g.title}</div>
            {g.actions.map((a) => (
              <label key={a.action} className="flex cursor-pointer items-start gap-2 px-3 py-1.5 text-sm hover:bg-accent/50">
                <Checkbox className="mt-0.5" checked={value.includes(a.action)} onCheckedChange={(v) => toggle(a.action, v === true)} />
                <span className="min-w-0" title={a.action}>{a.description}</span>
              </label>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function PreviewView({ preview }: { preview: Preview }) {
  return (
    <div className="space-y-3" data-testid="notification-preview">
      <p className="text-sm">{preview.matched === 0 ? `None of the latest ${preview.checked} entries match.` : `${preview.matched} of the latest ${preview.checked} entries match.`}
        {preview.quietUntil && <span className="text-muted-foreground"> Quiet hours now: messages wait until {fullDate(preview.quietUntil)}.</span>}</p>
      {preview.entries.length > 0 && (
        <ul className="max-h-40 divide-y overflow-y-auto rounded-lg border text-sm">
          {preview.entries.slice(0, 20).map((e) => <li key={e.id} className="flex items-center justify-between gap-3 px-3 py-1.5"><span className="min-w-0 truncate">{e.summary}</span><TimeAgo date={e.ts} className="shrink-0 text-xs text-muted-foreground" /></li>)}
        </ul>
      )}
      {preview.channels.map((c) => (
        <div key={c.id} className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">{c.name} · {channelKind(c.kind).label}</div>
          {c.kind === 'webhook' ? <CodeBlock code={JSON.stringify(c.payload, null, 2)} lang="json" label={`${c.name} payload`} />
            : c.kind === 'sms' ? <ChatBubble text={c.text ?? ''} />
            : c.kind === 'email' ? <div className="rounded-lg border p-3 text-sm"><div className="font-medium">{c.subject}</div><div className="text-muted-foreground">{c.text}</div></div>
            : preview.message ? <MessageCard message={preview.message} /> : null}
        </div>
      ))}
    </div>
  )
}

/** A chat message as its card reads: the title, where it happened, the facts and the Open in Separe button. */
function MessageCard({ message: m }: { message: Message }) {
  return (
    <div className="max-w-xl space-y-2 rounded-xl border bg-muted/40 p-3 text-sm" data-testid="notification-message-card">
      <div><div className="font-medium">{m.title}</div>{m.subtitle && <div className="text-xs text-muted-foreground">{m.subtitle}</div>}</div>
      {m.text && <p>{m.text}</p>}
      {(m.facts?.length ?? 0) > 0 && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">{m.facts!.map((f) => <Fragment key={f.label}><dt className="text-muted-foreground">{f.label}</dt><dd className="min-w-0 break-words">{f.value}</dd></Fragment>)}</dl>}
      {m.lines.length > 0 && <ul className="list-disc space-y-0.5 pl-4 text-xs">{m.lines.map((l, i) => <li key={i}>{l.text}</li>)}{m.more > 0 && <li className="list-none text-muted-foreground">And {m.more} more.</li>}</ul>}
      {m.url && <div><span className="inline-flex rounded-md border bg-background px-2 py-1 text-xs font-medium">Open in Separe</span></div>}
    </div>
  )
}

/** A chat message as text: *bold* and <url|label> links shown as they read. */
function ChatBubble({ text }: { text: string }) {
  const shown = text.replace(/<([^|>]+)\|([^>]+)>/g, '$2 ↗').replace(/\*([^*\n]+)\*/g, '$1')
  return <div className="max-w-xl rounded-2xl rounded-tl-sm border bg-muted/50 px-3 py-2 text-sm whitespace-pre-wrap">{shown}</div>
}

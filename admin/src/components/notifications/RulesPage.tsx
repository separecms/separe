// Notifications › Rules (Server admin, Organization settings, a project's Settings): which activity of the level goes to
// which channel, with a template, a burst window, a limit and quiet hours. The preview is the dry run agents get from
// upsert_notification_rule. A rule never sends a private type unless it says so.
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { BellRing, ClipboardCheck, DatabaseBackup, Filter, Gauge, Globe, Inbox, Loader2, Lock, Moon, MoreHorizontal, Pencil, Play, Plus, Server, ShieldAlert, Timer, Trash2, Users, Workflow, X, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useOptionalProject } from '@/lib/project'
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
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { StatusChip } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { SearchField } from '@/components/app/SearchField'
import { PauseButton, PauseNotice, usePause, type NotificationLevel } from './pause'
import { channelKind } from './kinds'
import { CHANNEL_STATUS, kindLabel, useChannels, useRefresh, useRules, type Catalog, type Channel, type Message, type Preview, type Quiet, type Rule } from './api'
import { FailingChannels } from './ChannelsPage'

const BATCH = [0, 60, 300, 900, 3600]

/** The rules of a level: which activity goes to which channel. */
export function RulesPage({ base, level, description, note, channelsTo }: { base: string; level: NotificationLevel; description: ReactNode; /** Which other rules apply as well, under the list. */ note: ReactNode; /** The Channels page. */ channelsTo: string }) {
  const navigate = useNavigate()
  const refresh = useRefresh(base)
  const pause = usePause(base, 'rules')
  const rules = useRules(base), channelsQ = useChannels(base)
  const channels = channelsQ.data?.channels
  const list = rules.data?.rules
  const canManage = rules.data?.canManage ?? false
  const [editing, setEditing] = useState<{ rule: Rule | null; start?: Suggestion } | null>(null)
  const catalog = useCatalog(base)
  const remove = async (r: Rule) => {
    if (!(await confirmDialog({ title: `Delete the rule “${r.name}”?`, description: 'Its channels stay. Turn the rule off instead to keep it for later.', confirmLabel: 'Delete rule', destructive: true }))) return
    try { await api(`${base}/notification-rules/${r.id}`, { method: 'DELETE' }); toast.success('Rule deleted', { description: r.name }); refresh() } catch (e) { toastError(e) }
  }
  const noChannels = channels && channels.length === 0
  const paused = !!pause.state?.effective
  return (
    <div className="space-y-6" data-testid="notification-rules-page" data-level={level}>
      <PageHeader title="Notification rules" description={description}
        actions={canManage && (list?.length ?? 0) > 0 ? <><PauseButton control={pause} /><Button onClick={() => setEditing({ rule: null })} disabled={noChannels} data-testid="notifications-new-rule"><Plus />New rule</Button></> : null} />
      <PauseNotice control={pause} level={level} />
      <FailingChannels channels={channels} channelsTo={channelsTo} />
      {rules.error ? <ErrorState error={rules.error} onRetry={() => rules.refetch()} />
        : !list || !channels && channelsQ.isLoading ? <div className="divide-y rounded-xl border" aria-busy="true" aria-label="Loading the rules">{[0, 1, 2].map((i) => <div key={i} className="space-y-2 p-4"><Skeleton className="h-5 w-56" /><Skeleton className="h-4 w-96 max-w-full" /></div>)}</div>
        : list.length > 0 ? (
          <ul className="divide-y rounded-xl border bg-card" aria-label="Notification rules" data-testid="notification-rules">
            {list.map((r) => <RuleRow key={r.id} base={base} rule={r} catalog={catalog.data} canManage={canManage} paused={paused} onEdit={() => setEditing({ rule: r })} onDelete={() => void remove(r)} onChanged={refresh} />)}
          </ul>
        ) : noChannels
          ? <EmptyState icon={BellRing} title="Add a channel first" variant="card" action={canManage ? <Button onClick={() => navigate(channelsTo)}><Plus />Add a channel</Button> : undefined}>A rule sends to a channel: a team chat, email addresses or phones.</EmptyState>
          : <EmptyState icon={BellRing} title="No rules yet" variant="card" action={canManage ? <Button onClick={() => setEditing({ rule: null })}><Plus />New rule</Button> : undefined}>Send published pages, failed automations or security events to your team as they happen.</EmptyState>}
      {canManage && list && channels && channels.length > 0 && <Suggestions level={level} rules={list} catalog={catalog.data} onPick={(s) => setEditing({ rule: null, start: s })} />}
      <p className="text-sm text-muted-foreground">{note}</p>
      {editing && <RuleSheet base={base} level={level} rule={editing.rule} start={editing.start} channels={channels ?? []} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  )
}

/** One rule: what it sends and under which conditions, where it goes, and its switch. The whole row opens it. */
function RuleRow({ base, rule: r, catalog, canManage, paused, onEdit, onDelete, onChanged }: { base: string; rule: Rule; catalog?: Catalog; canManage: boolean; paused: boolean; onEdit: () => void; onDelete: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const facts = useRuleFacts(r, catalog)
  const toggle = async (on: boolean) => {
    setBusy(true)
    try { await api(`${base}/notification-rules/${r.id}`, { method: 'PATCH', body: { enabled: on } }); toast.success(on ? 'Rule on' : 'Rule off', { description: r.name }); await onChanged() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <li className="relative grid items-start gap-x-6 gap-y-3 p-4 transition-colors has-[[data-rule-open]:hover]:bg-accent/40 md:grid-cols-[minmax(0,1fr)_minmax(0,15rem)_auto]" data-rule={r.id}>
      <div className="min-w-0 space-y-1.5">
        <h2 className="text-sm font-semibold [overflow-wrap:anywhere]">
          {canManage ? <button type="button" data-rule-open className="rounded-sm text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring/60" aria-label={`Edit the rule ${r.name}`} onClick={onEdit}>{r.name}</button> : r.name}
        </h2>
        <p className="text-sm" data-testid="rule-what">{whatItSends(r.filters.action ?? [], catalog)}</p>
        {facts.length > 0 && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Conditions" data-testid="rule-facts">
            {facts.map(({ icon: Icon, text }) => <li key={text} className="flex min-w-0 items-center gap-1.5"><Icon className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0">{text}</span></li>)}
          </ul>
        )}
      </div>
      <div className="min-w-0 space-y-1.5">
        {r.channels.length ? r.channels.map((c) => {
          const kind = channelKind(c.kind)
          return (
            <div key={c.id} className="flex min-w-0 items-center gap-2 text-sm">
              <kind.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate" title={`${c.name} (${kind.label})`}>{c.name}<span className="sr-only"> ({kind.label})</span></span>
              <StatusChip status={c.state} map={CHANNEL_STATUS} data-testid="rule-status" />
            </div>
          )
        }) : <p className="text-sm text-destructive">No channel: it sends nothing</p>}
        <p className="text-xs text-muted-foreground">{r.lastMatchedAt ? <>Last sent <TimeAgo date={r.lastMatchedAt} /></> : 'Nothing sent yet'}</p>
      </div>
      <div className="relative z-10 flex items-center gap-1.5">
        <span className="w-12 text-right text-xs text-muted-foreground" aria-hidden>{!r.enabled ? 'Off' : paused ? 'Paused' : 'On'}</span>
        <Switch checked={r.enabled} disabled={!canManage || busy} onCheckedChange={(v) => void toggle(v)} aria-label={`Send “${r.name}”`} />
        {canManage && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEdit}><Pencil />Edit</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  )
}

const DONE_BY: Record<string, string> = { user: 'people', agent: 'agents', token: 'tokens', system: 'Separe itself' }
const KNOWN_FILTERS = ['action', 'docType', 'dataset', 'project', 'actorKind']
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)
const pace = (seconds: number) => (seconds >= 3600 && seconds % 3600 === 0 ? `${seconds / 3600} ${seconds === 3600 ? 'hour' : 'hours'}` : seconds % 60 === 0 ? `${seconds / 60} ${seconds === 60 ? 'minute' : 'minutes'}` : `${seconds} seconds`)

/** "Published, unpublished or deleted a document": the first three actions in words, then how many more. */
function whatItSends(actions: string[], catalog?: Catalog) {
  let texts = actions.map((a) => actionText(a, catalog))
  // The same thing three times over reads once: "Published, unpublished or deleted a document".
  const things = texts.map((t) => t.replace(/^\S+ /, ''))
  const thing = texts.length > 1 && texts.length < 5 && things[0].startsWith('a') && things.every((t) => t === things[0]) ? ` ${things[0]}` : ''
  if (thing) texts = texts.map((t) => t.slice(0, -thing.length))
  const shown = texts.length > 4 ? texts.slice(0, 3) : texts
  const words = shown.map((t, i) => (i ? lowerFirst(t) : t))
  if (texts.length > shown.length) return `${words.join(', ')} and ${texts.length - shown.length} more`
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}${thing}`
}

/** The conditions of a rule as short facts: which content, who, how often. Nothing for what is the default. */
function useRuleFacts(r: Rule, catalog?: Catalog) {
  const types = useOptionalProject()?.schema?.types
  const f = r.filters
  const only = [
    ...(f.docType?.length ? [f.docType.map((t) => types?.find((x) => x.name === t)?.title ?? t).join(', ')] : []),
    ...(f.dataset?.length ? [`in ${f.dataset.join(', ')}`] : []),
    ...(f.project?.length ? [`in ${f.project.map((id) => catalog?.projects?.find((p) => p.id === id)?.name ?? id).join(', ')}`] : []),
    ...(f.actorKind?.length ? [`by ${f.actorKind.map((k) => DONE_BY[k] ?? k).join(' and ')}`] : []),
  ]
  const more = Object.keys(f).filter((k) => !KNOWN_FILTERS.includes(k)).length
  return [
    ...(only.length ? [{ icon: Filter, text: `Only ${only.join(' ')}` }] : []),
    ...(more ? [{ icon: Filter, text: more === 1 ? '1 more condition' : `${more} more conditions` }] : []),
    ...(r.batchSeconds ? [{ icon: Timer, text: `Collected for ${pace(r.batchSeconds)}` }] : []),
    ...(r.maxPerHour ? [{ icon: Gauge, text: `At most ${r.maxPerHour} an hour` }] : []),
    ...(r.quietHours ? [{ icon: Moon, text: `Quiet ${r.quietHours.from} to ${r.quietHours.to}` }] : []),
    ...(r.includePrivate ? [{ icon: Lock, text: 'Private content too' }] : []),
  ]
}

interface Suggestion { name: string; text: string; icon: LucideIcon; actions: string[]; includePrivate?: boolean }
const FAILED_AUTOMATIONS: Suggestion = { name: 'Failed automations', text: 'An automation stopped and somebody should look.', icon: Workflow, actions: ['automation.run.failed'] }
/** What a level usually wants to know first. A click opens the rule filled in; nothing is made before it is saved. */
const SUGGESTIONS: Record<NotificationLevel, Suggestion[]> = {
  project: [
    { name: 'Published content', text: 'A page or a post went live.', icon: Globe, actions: ['document.published'] },
    { name: 'New form answers', text: 'A visitor sent a form. The message never says what they wrote.', icon: Inbox, actions: ['form.submitted'], includePrivate: true },
    { name: 'Content taken down', text: 'A page was unpublished or deleted.', icon: Trash2, actions: ['document.unpublished', 'document.deleted'] },
    { name: 'Asked for a review', text: 'A document waits for a review before it is published.', icon: ClipboardCheck, actions: ['review.requested'] },
    FAILED_AUTOMATIONS,
  ],
  organization: [
    { name: 'Failed backups', text: 'A backup of a project failed or is late.', icon: DatabaseBackup, actions: ['organization.backup.failed'] },
    { name: 'Suspicious sign-ins', text: 'Many failed sign-ins against one member.', icon: ShieldAlert, actions: ['organization.sign_in_alert'] },
    { name: 'Changes of members', text: 'Somebody joined, left or got another role.', icon: Users, actions: ['organization.member.added', 'organization.member.removed', 'organization.member.role_changed'] },
    FAILED_AUTOMATIONS,
  ],
  instance: [
    { name: 'Failed backups', text: 'A backup of a project failed or is late.', icon: DatabaseBackup, actions: ['organization.backup.failed'] },
    { name: 'Suspicious sign-ins', text: 'Many failed sign-ins in a short time.', icon: ShieldAlert, actions: ['security.sign_in_alert'] },
    { name: 'Server updates', text: 'An update of the server started or ended.', icon: Server, actions: ['instance.update_started', 'instance.update_finished'] },
    FAILED_AUTOMATIONS,
  ],
}

/** Up to three rules this level does not have yet. */
function Suggestions({ level, rules, catalog, onPick }: { level: NotificationLevel; rules: Rule[]; catalog?: Catalog; onPick: (s: Suggestion) => void }) {
  if (!catalog) return null
  const known = new Set(catalog.groups.flatMap((g) => g.actions.map((a) => a.action)))
  const covered = (a: string) => rules.some((r) => (r.filters.action ?? []).some((x) => x === a || x === '*' || (x.endsWith('.*') && a.startsWith(x.slice(0, -1)))))
  const left = SUGGESTIONS[level].filter((s) => s.actions.every((a) => known.has(a)) && !s.actions.some(covered)).slice(0, 3)
  if (!left.length) return null
  return (
    <section className="space-y-3" aria-labelledby="rule-suggestions" data-testid="rule-suggestions">
      <h2 id="rule-suggestions" className="text-sm font-semibold">Suggested rules</h2>
      <ul className="grid gap-3 md:grid-cols-3">
        {left.map((s) => (
          <li key={s.name}>
            <button type="button" onClick={() => onPick(s)} className="flex h-full w-full items-start gap-3 rounded-xl border border-dashed p-4 text-left outline-none transition-colors hover:border-solid hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/60">
              <s.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 space-y-0.5"><span className="block text-sm font-medium">{s.name}</span><span className="block text-xs text-muted-foreground">{s.text}</span></span>
              <Plus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The activity a rule can name, with a sentence each (shared by the rules list and the rule sheet). */
const useCatalog = (base: string) => useQuery({ queryKey: ['notifications', base, 'actions'], queryFn: () => api<Catalog>(`${base}/notification-rules/actions`), staleTime: 300_000 })
/** An action's sentence from the catalog ("A document was published"), a pattern's description, or the name itself. */
const actionText = (a: string, catalog?: Catalog) => (a === '*' ? 'Every action' : catalog?.groups.flatMap((g) => g.actions).find((x) => x.action === a)?.description ?? catalog?.wildcards.find((w) => w.pattern === a)?.description ?? a)

function RuleSheet({ base, level, rule, start, channels, onClose, onSaved }: { base: string; level: NotificationLevel; rule: Rule | null; /** What a new rule starts with. */ start?: Suggestion; channels: Channel[]; onClose: () => void; onSaved: () => void }) {
  const catalog = useCatalog(base)
  const [name, setName] = useState(rule?.name ?? start?.name ?? '')
  const [enabled, setEnabled] = useState(rule?.enabled ?? true)
  const [actions, setActions] = useState<string[]>(rule?.filters.action ?? start?.actions ?? [])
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
  const [priv, setPriv] = useState(rule?.includePrivate ?? start?.includePrivate ?? false)
  const [busy, setBusy] = useState<'save' | 'preview' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const others = (rule?.filters ? Object.fromEntries(Object.entries(rule.filters).filter(([k]) => !KNOWN_FILTERS.includes(k))) : {})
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
                  <SelectContent>{[...new Set([...BATCH, Number(batch)])].sort((a, b) => a - b).map((b) => <SelectItem key={b} value={String(b)}>{b ? `Collect for ${pace(b)}` : 'Each entry on its own'}</SelectItem>)}</SelectContent></Select></div>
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

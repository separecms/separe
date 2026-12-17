// The notifications module (src/notifications/) in the Studio: one page for the three levels (Server admin ›
// Notifications, Organization settings › Notifications, a project's Settings › Notifications). Rules say which activity
// of the level goes to which channel; channels are a chat's incoming webhook (Google Chat, Slack, Microsoft Teams,
// Discord) or signed JSON, typed-in email addresses, phone numbers through an SMS connector, or (a project's, with the
// chat module, TES-833) a space the project's chat app posts to. The delivery log says
// what went out. Agents use the notification tools (list_notification_rules, upsert_notification_rule with dryRun as the
// preview, …) on the same routes.
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BellRing, Loader2, Mail, MessageSquareText, MessagesSquare, MoreHorizontal, Pencil, Play, Plus, Power, RefreshCw, Search, Send, Smartphone, Trash2, Webhook, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { chatConnectionsApi } from '@/lib/chat'
import { useOptionalProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { fullDate, inTime, browserZone } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { PageTabs } from '@/components/app/PageTabs'
import { PageHeader } from '@/components/app/layout'
import { DatasetPicker, ProjectPicker, TypePicker } from '@/components/app/scope-pickers'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, CodeBlock, EmptyState, ErrorState, SecretOnce } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { LogList } from '@/components/app/LogList'
import { StatusChip, type StatusInfo } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'

// ----------------------------------------------------------------------------------------------------- the API's shapes
export type NotificationLevel = 'instance' | 'organization' | 'project'
type Kind = 'webhook' | 'email' | 'sms' | 'chat'
type Format = 'google_chat' | 'slack' | 'teams' | 'discord' | 'json'
type Provider = 'twilio' | 'vonage' | 'http'
interface ChannelConfig { format?: Format; threads?: boolean; addresses?: string[]; provider?: Provider; sender?: string; numbers?: string[]; dailyCap?: number; accountSid?: string; apiKey?: string; shortLinks?: boolean
  /** TES-833: kind chat */ connectionId?: string; space?: string }
interface Channel {
  id: string; name: string; kind: Kind; config: ChannelConfig; target: string | null; secrets: Record<string, { set: boolean; hint: string | null }>
  enabled: boolean; state: 'active' | 'failing' | 'paused' | 'off'; pausedAt: string | null; pausedReason: string | null; consecutiveFailures: number
  lastSentAt: string | null; lastError: string | null; smsToday?: number; usedBy?: { id: string; name: string }[]
}
type Filters = Record<string, string[]>
interface Template { title?: string; text?: string }
interface Quiet { from: string; to: string; timeZone: string }
interface Rule {
  id: string; name: string; enabled: boolean; filters: Filters; channels: { id: string; name: string; kind: string; state: string }[]; template: Template | null
  batchSeconds: number; maxPerHour: number | null; quietHours: Quiet | null; includePrivate: boolean; lastMatchedAt: string | null
}
interface Catalog { groups: { category: string; title: string; actions: { action: string; description: string }[] }[]; wildcards: { pattern: string; description: string }[]; placeholders: Record<string, string>; defaultTemplate: Required<Template>
  /** TES-847: the projects an organization's or the server's rule may name (absent for a project's rule). */
  projects?: { id: string; name: string }[] }
interface Message { title: string; text: string; url: string | null; lines: { text: string; url: string | null }[]; more: number; subtitle?: string | null; facts?: { label: string; value: string }[] }
interface Preview {
  checked: number; matched: number; entries: { id: string; ts: string; action: string; summary: string; actor: string | null; url: string }[]; message: Message | null
  channels: { id: string; name: string; kind: Kind; format?: Format; payload?: Record<string, unknown>; text?: string; subject?: string }[]; quietUntil?: string
}
interface Delivery {
  id: string; channelId: string; ruleId: string | null; status: 'pending' | 'sent' | 'failed' | 'skipped'; message: Message; eventCount: number; test: boolean; attempts: number
  nextAttemptAt: string | null; lastStatus: number | null; lastError: string | null; lastResponse: string | null; createdAt: string; channelName?: string; ruleName?: string | null
}

const FORMATS: { id: Format; label: string; placeholder: string; help: string }[] = [
  { id: 'google_chat', label: 'Google Chat', placeholder: 'https://chat.googleapis.com/v1/spaces/…/messages?key=…&token=…', help: 'In the space: Apps and integrations › Webhooks › Add webhook, then copy its URL.' },
  { id: 'slack', label: 'Slack', placeholder: 'https://hooks.slack.com/services/…', help: 'In Slack: create an app with Incoming Webhooks, add a webhook to a channel and copy its URL.' },
  { id: 'teams', label: 'Microsoft Teams', placeholder: 'https://….logic.azure.com/workflows/…', help: 'In the channel: Workflows › “Post to a channel when a webhook request is received”, then copy its URL.' },
  { id: 'discord', label: 'Discord', placeholder: 'https://discord.com/api/webhooks/…', help: 'In the channel: Edit channel › Integrations › Webhooks › New webhook › Copy webhook URL.' },
  { id: 'json', label: 'Signed JSON', placeholder: 'https://example.com/separe-notifications', help: 'Any URL: a JSON body signed like content webhooks (separe-signature). The signing secret is shown once.' },
]
const formatLabel = (f?: Format) => FORMATS.find((x) => x.id === f)?.label ?? 'Webhook'
const PROVIDERS: { id: Provider; label: string }[] = [{ id: 'twilio', label: 'Twilio' }, { id: 'vonage', label: 'Vonage' }, { id: 'http', label: 'HTTP gateway' }]
const KIND_ICON: Record<Kind, typeof Webhook> = { webhook: Webhook, email: Mail, sms: Smartphone, chat: MessagesSquare }
const kindLabel = (c: Pick<Channel, 'kind' | 'config'>) => (c.kind === 'webhook' ? formatLabel(c.config.format) : c.kind === 'email' ? 'Email' : c.kind === 'chat' ? 'Chat app' : `SMS · ${PROVIDERS.find((p) => p.id === c.config.provider)?.label ?? ''}`)
const CHANNEL_STATUS: Record<string, StatusInfo> = { active: null, failing: { label: 'Failing', tone: 'warn' }, paused: { label: 'Paused', tone: 'bad' }, off: { label: 'Off', tone: 'muted' } }
/** TES-853: a rule shows only what is not normal (TES-824): Off or Failing, no chip while it is on. */
const RULE_STATUS: Record<string, StatusInfo> = { on: null, failing: { label: 'Failing', tone: 'warn' }, off: { label: 'Off', tone: 'muted' } }
const DELIVERY_STATUS: Record<string, StatusInfo> = { sent: { label: 'Sent', tone: 'ok' }, pending: { label: 'Waiting', tone: 'info' }, failed: { label: 'Failed', tone: 'bad' }, skipped: { label: 'Skipped', tone: 'muted' } }
const BATCH: { value: string; label: string }[] = [{ value: '0', label: 'Each entry on its own' }, { value: '60', label: 'Collect for 1 minute' }, { value: '300', label: 'Collect for 5 minutes' }, { value: '900', label: 'Collect for 15 minutes' }, { value: '3600', label: 'Collect for 1 hour' }]
const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean)

export interface NotificationsSettingsProps {
  /** The level's API prefix: /v1/instance, /v1/organizations/<id>, /v1/projects/<id>. */
  base: string
  level: NotificationLevel
  /** TES-847: the page's header (as on the other module settings pages): what the level's rules send, in one sentence. */
  description: ReactNode
  /** Where the other levels' rules live, for the header's description (a link each when the person may open it). */
  related?: { label: string; to?: string }[]
}

/**
 * The page of a level: its header (TES-847: the title, the description with the other levels, and the open tab's New
 * rule or New channel, as on the other module settings pages), then the tabs Rules, Channels and Delivery log.
 * `?tab=channels&channel=<id>` opens a channel (TES-833: the links of a chat connection that channels still use).
 */
export function NotificationsSettings({ base, level, description, related = [] }: NotificationsSettingsProps) {
  const [search, setSearch] = useSearchParams()
  const linked = search.get('channel')
  const [tab, setTab] = useState<'rules' | 'channels' | 'log'>(() => (search.get('tab') === 'channels' || linked ? 'channels' : search.get('tab') === 'log' ? 'log' : 'rules'))
  const [ruleEditing, setRuleEditing] = useState<Rule | 'new' | null>(null)
  const [channelEditing, setChannelEditing] = useState<Channel | 'new' | null>(null)
  const channels = useQuery({ queryKey: ['notifications', base, 'channels'], queryFn: () => api<{ canManage: boolean; channels: Channel[] }>(`${base}/notification-channels`) })
  useEffect(() => {
    if (!linked || !channels.data) return
    const hit = channels.data.channels.find((c) => c.id === linked)
    if (hit && channels.data.canManage) setChannelEditing(hit)
    setSearch((s) => { s.delete('channel'); s.delete('tab'); return s }, { replace: true })
  }, [linked, channels.data, setSearch])
  const rules = useQuery({ queryKey: ['notifications', base, 'rules'], queryFn: () => api<{ canManage: boolean; rules: Rule[] }>(`${base}/notification-rules`) })
  const canManage = channels.data?.canManage ?? rules.data?.canManage ?? false
  const failing = (channels.data?.channels ?? []).filter((c) => c.state === 'paused' || c.state === 'failing')
  // The open tab's New button (an empty list offers it in its empty state instead).
  const action = !canManage ? null
    : tab === 'rules' && (rules.data?.rules.length ?? 0) > 0 ? <Button onClick={() => setRuleEditing('new')} disabled={channels.data?.channels.length === 0} data-testid="notifications-new-rule"><Plus />New rule</Button>
    : tab === 'channels' && (channels.data?.channels.length ?? 0) > 0 ? <Button onClick={() => setChannelEditing('new')} data-testid="notifications-new-channel"><Plus />New channel</Button>
    : null
  return (
    <div className="space-y-6" data-testid="notifications-settings" data-level={level}>
      <PageHeader title="Notifications to channels" actions={action} description={<>
        {description}{' '}
        {related.length > 0 && <>Rules of {related.map((r, i) => <span key={r.label}>{i > 0 && (i === related.length - 1 ? ' and ' : ', ')}{r.to ? <Link className="underline underline-offset-4 hover:text-foreground" to={r.to}>{r.label}</Link> : r.label}</span>)} apply as well.</>}
        {related.length > 0 && ' '}Your own notifications are in <Link className="underline underline-offset-4 hover:text-foreground" to="/account/notifications">Account › Notifications</Link>.
      </>} />
      {failing.length > 0 && (
        <Alert variant="destructive" data-testid="notifications-failing">
          <AlertTitle>{failing.length === 1 ? `The channel “${failing[0].name}” ${failing[0].state === 'paused' ? 'is paused' : 'is failing'}` : `${failing.length} channels need attention`}</AlertTitle>
          <AlertDescription>{failing[0].pausedReason ?? failing[0].lastError ?? 'Its last attempts failed.'} Fix the address or the credentials in Channels, check it with Send a test, then resume it.</AlertDescription>
        </Alert>
      )}
      <div className="space-y-3">
        <PageTabs label="Notifications" value={tab} onChange={setTab} testIdPrefix="notifications-tab-"
          tabs={[{ id: 'rules', label: 'Rules', count: rules.data?.rules.length }, { id: 'channels', label: 'Channels', count: channels.data?.channels.length }, { id: 'log', label: 'Delivery log' }]} />
        {tab === 'rules' && <RulesTab base={base} level={level} rules={rules} channels={channels.data?.channels} canManage={canManage} goChannels={() => setTab('channels')} editing={ruleEditing} setEditing={setRuleEditing} />}
        {tab === 'channels' && <ChannelsTab base={base} q={channels} canManage={canManage} editing={channelEditing} setEditing={setChannelEditing} />}
        {tab === 'log' && <DeliveriesTab base={base} channels={channels.data?.channels ?? []} rules={rules.data?.rules ?? []} canManage={canManage} />}
      </div>
    </div>
  )
}

const useRefresh = (base: string) => {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['notifications', base] })
}

// ---------------------------------------------------------------------------------------------------------------- rules
function RulesTab({ base, level, rules, channels, canManage, goChannels, editing, setEditing }: {
  base: string; level: NotificationLevel; rules: ReturnType<typeof useQuery<{ canManage: boolean; rules: Rule[] }>>; channels?: Channel[]; canManage: boolean; goChannels: () => void
  editing: Rule | 'new' | null; setEditing: (r: Rule | 'new' | null) => void
}) {
  const refresh = useRefresh(base)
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
    <div className="space-y-3">
      <DataTable label="Notification rules" columns={columns} rows={rules.data?.rules} rowKey={(r) => r.id} loading={rules.isLoading} error={rules.error} onRetry={() => rules.refetch()} maxHeight={null}
        onRowClick={canManage ? (r) => setEditing(r) : undefined} rowLabel={(r) => `Edit the rule ${r.name}`} rowProps={(r) => ({ 'data-rule': r.id })} itemLabel="rules" hidePager testId="notification-rules"
        empty={noChannels
          ? <EmptyState icon={BellRing} title="Add a channel first" variant="card" action={canManage ? <Button onClick={goChannels}><Plus />Add a channel</Button> : undefined}>A rule sends to a channel: a team chat, email addresses or phones.</EmptyState>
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
                const Icon = KIND_ICON[c.kind]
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

/** What most rules send, listed first in the picker (each also stays in its own area). */
const COMMON_ACTIONS = ['document.published', 'document.deleted', 'automation.run.failed', 'ai.agent.escalated', 'auth.2fa.policy_updated']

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
        <div className="relative flex-1"><Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden /><Input className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search activity" aria-label="Search activity" /></div>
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
                <span className="min-w-0"><span className="block">{a.description}</span><span className="block font-mono text-[11px] text-muted-foreground">{a.action}</span></span>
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
          <div className="text-xs font-medium text-muted-foreground">{c.name} · {c.kind === 'webhook' ? formatLabel(c.format) : c.kind === 'email' ? 'Email' : c.kind === 'chat' ? 'Chat app' : 'SMS'}</div>
          {(c.kind === 'chat' || (c.kind === 'webhook' && c.format !== 'json')) && preview.message ? <MessageCard message={preview.message} />
            : c.kind === 'webhook' ? <CodeBlock code={JSON.stringify(c.payload, null, 2)} lang="json" label={`${c.name} payload`} />
            : c.kind === 'sms' ? <ChatBubble text={c.text ?? ''} />
            : <div className="rounded-lg border p-3 text-sm"><div className="font-medium">{c.subject}</div><div className="text-muted-foreground">{c.text}</div></div>}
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

// ------------------------------------------------------------------------------------------------------------- channels
function ChannelsTab({ base, q, canManage, editing, setEditing }: { base: string; q: ReturnType<typeof useQuery<{ canManage: boolean; channels: Channel[] }>>; canManage: boolean
  editing: Channel | 'new' | null; setEditing: (c: Channel | 'new' | null) => void }) {
  const refresh = useRefresh(base)
  const [testing, setTesting] = useState<string | null>(null)
  const [result, setResult] = useState<{ name: string; ok: boolean; status: number | null; response: string | null; error: string | null } | null>(null)
  const test = async (c: Channel) => {
    setTesting(c.id); setResult(null)
    try {
      const r = await api<{ ok: boolean; status: number | null; response: string | null; error: string | null }>(`${base}/notification-channels/${c.id}/test`, { method: 'POST' })
      setResult({ name: c.name, ...r }); refresh()
    } catch (e) { toastError(e) } finally { setTesting(null) }
  }
  const resume = async (c: Channel) => {
    try { await api(`${base}/notification-channels/${c.id}`, { method: 'PATCH', body: { paused: false, enabled: true } }); toast.success('Channel resumed', { description: 'Waiting messages go out now.' }); refresh() } catch (e) { toastError(e) }
  }
  const remove = async (c: Channel) => {
    const used = c.usedBy?.length ?? 0
    if (!(await confirmDialog({ title: `Delete the channel “${c.name}”?`, description: used ? `${used === 1 ? 'One rule sends' : `${used} rules send`} to it (${c.usedBy!.map((r) => r.name).join(', ')}); they lose this channel. Its delivery log is deleted too.` : 'Its delivery log is deleted too.', confirmLabel: 'Delete channel', destructive: true }))) return
    try { await api(`${base}/notification-channels/${c.id}`, { method: 'DELETE' }); toast.success('Channel deleted', { description: c.name }); refresh() } catch (e) { toastError(e) }
  }
  const columns: Column<Channel>[] = [
    { id: 'name', header: 'Name', primary: true, cell: (c) => { const Icon = KIND_ICON[c.kind]; return <span className="flex items-center gap-2 font-medium"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />{c.name}</span> } },
    { id: 'kind', header: 'Kind', cell: (c) => <span className="text-sm">{kindLabel(c)}</span> },
    { id: 'target', header: 'Where', showFrom: 'md', className: 'max-w-64', cell: (c) => <span className="block truncate font-mono text-xs text-muted-foreground" title={c.target ?? undefined}>{c.target}</span> },
    { id: 'status', header: 'Status', cell: (c) => <><StatusChip status={c.state} map={CHANNEL_STATUS} />{c.state !== 'active' && (c.pausedReason || c.lastError) && <div className="mt-1 max-w-56 truncate text-xs text-destructive" title={c.pausedReason ?? c.lastError ?? undefined}>{c.pausedReason ?? c.lastError}</div>}</> },
    { id: 'last', header: 'Last sent', showFrom: 'lg', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => (c.lastSentAt ? <TimeAgo date={c.lastSentAt} /> : 'Never') },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '11rem', cell: (c) => canManage && (
      <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        {c.state === 'paused' ? <Button size="xs" variant="outline" onClick={() => void resume(c)}><Power />Resume</Button>
          : <Button size="xs" variant="outline" onClick={() => void test(c)} disabled={testing !== null}>{testing === c.id ? <Loader2 className="animate-spin" /> : <Send />}Send a test</Button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${c.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setEditing(c)}><Pencil />Edit</DropdownMenuItem>
            {c.state === 'paused' && <DropdownMenuItem onSelect={() => void test(c)}><Send />Send a test</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => void remove(c)}><Trash2 />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    ) },
  ]
  return (
    <div className="space-y-3">
      {result && (
        <Alert variant={result.ok ? 'default' : 'destructive'} data-testid="channel-test-result">
          <AlertTitle className="flex items-center justify-between gap-2">{result.ok ? `Test sent to “${result.name}”` : `The test to “${result.name}” failed`}{result.status ? ` · HTTP ${result.status}` : ''}
            <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => setResult(null)}><X /></Button></AlertTitle>
          <AlertDescription>{result.error && <p>{result.error}</p>}{result.response && <code className="block max-h-24 overflow-auto font-mono text-xs break-all">{result.response}</code>}</AlertDescription>
        </Alert>
      )}
      <DataTable label="Notification channels" columns={columns} rows={q.data?.channels} rowKey={(c) => c.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} maxHeight={null} hidePager itemLabel="channels"
        onRowClick={canManage ? (c) => setEditing(c) : undefined} rowLabel={(c) => `Edit the channel ${c.name}`} rowProps={(c) => ({ 'data-channel': c.id })} testId="notification-channels"
        empty={<EmptyState icon={MessageSquareText} title="No channels yet" variant="card" action={canManage ? <Button onClick={() => setEditing('new')}><Plus />New channel</Button> : undefined}>A channel is where messages go: a Google Chat space, a Slack, Teams or Discord channel, any URL, email addresses or phones.</EmptyState>} />
      {editing && <ChannelSheet base={base} channel={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  )
}

function ChannelSheet({ base, channel, onClose, onSaved }: { base: string; channel: Channel | null; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<Kind>(channel?.kind ?? 'webhook')
  const [name, setName] = useState(channel?.name ?? '')
  const [enabled, setEnabled] = useState(channel?.enabled ?? true)
  const [format, setFormat] = useState<Format>(channel?.config.format ?? 'google_chat')
  const [threads, setThreads] = useState(channel?.config.threads !== false)
  const [url, setUrl] = useState('')
  const [addresses, setAddresses] = useState((channel?.config.addresses ?? []).join('\n'))
  const [provider, setProvider] = useState<Provider>(channel?.config.provider ?? 'twilio')
  const [numbers, setNumbers] = useState((channel?.config.numbers ?? []).join('\n'))
  const [sender, setSender] = useState(channel?.config.sender ?? '')
  const [cap, setCap] = useState(String(channel?.config.dailyCap ?? 50))
  const [short, setShort] = useState(channel ? channel.config.shortLinks === true : true) // TES-847: on for a new SMS channel
  const [sid, setSid] = useState(channel?.config.accountSid ?? '')
  const [apiKey, setApiKey] = useState(channel?.config.apiKey ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [signing, setSigning] = useState<string | null>(null)
  // TES-833: a project's channel can post as the project's chat app (the chat module), to a space the app was added to.
  const project = useOptionalProject()
  const projectId = project && base === `/v1/projects/${encodeURIComponent(project.pid)}` ? project.pid : null
  const chatOn = !!projectId && !!project?.moduleOn('chat')
  const connections = useQuery({ queryKey: chatConnectionsApi(projectId ?? '').key(), queryFn: chatConnectionsApi(projectId ?? '').list, enabled: !!projectId && chatOn })
  const [connectionId, setConnectionId] = useState(channel?.config.connectionId ?? '')
  const [space, setSpace] = useState(channel?.config.space ?? '')
  const kinds: Kind[] = ['webhook', 'email', 'sms', ...(chatOn ? ['chat' as const] : [])]
  const has = (k: string) => !!channel?.secrets[k]?.set
  const fmt = FORMATS.find((f) => f.id === format)!
  const save = async () => {
    setBusy(true); setError(null)
    const b: Record<string, unknown> = { name: name.trim(), enabled, ...(channel ? {} : { kind }) }
    if (kind === 'webhook') { b.format = format; if (url.trim()) b.url = url.trim(); if (format === 'google_chat') b.threads = threads }
    if (kind === 'email') b.addresses = lines(addresses)
    if (kind === 'chat') Object.assign(b, { connectionId: connectionId || connections.data?.[0]?.id, space: space.trim(), threads })
    if (kind === 'sms') {
      Object.assign(b, { provider, numbers: lines(numbers), sender: sender.trim(), dailyCap: Number(cap), shortLinks: short })
      if (provider === 'twilio') { b.accountSid = sid.trim(); if (secret.trim()) b.authToken = secret.trim() }
      if (provider === 'vonage') { b.apiKey = apiKey.trim(); if (secret.trim()) b.apiSecret = secret.trim() }
      if (provider === 'http') { if (url.trim()) b.url = url.trim(); if (secret.trim()) b.token = secret.trim() }
    }
    try {
      const r = await api<{ warnings: string[]; signingSecret?: string }>(channel ? `${base}/notification-channels/${channel.id}` : `${base}/notification-channels`, { method: channel ? 'PATCH' : 'POST', body: b })
      for (const w of r.warnings ?? []) toast.warning(w)
      toast.success(channel ? 'Channel saved' : 'Channel added', { description: name })
      onSaved()
      if (r.signingSecret) setSigning(r.signingSecret)
      else onClose()
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <>
      <Sheet open={!signing} onOpenChange={(o) => { if (!o) onClose() }}>
        <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl" data-testid="notification-channel-sheet">
          <SheetHeader className="border-b">
            <SheetTitle>{channel ? `Edit “${channel.name}”` : 'New channel'}</SheetTitle>
            <SheetDescription>Addresses and credentials are stored encrypted and never shown again.</SheetDescription>
          </SheetHeader>
          <form className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
            {!channel && (
              <div className="space-y-1.5"><Label>Kind</Label>
                <div className={cn('grid gap-2', kinds.length === 4 ? 'grid-cols-4' : 'grid-cols-3')} role="radiogroup" aria-label="Kind">
                  {kinds.map((k) => { const Icon = KIND_ICON[k]; return (
                    <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                      className={cn('flex flex-col items-center gap-1 rounded-lg border p-3 text-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none', kind === k ? 'border-primary bg-accent/40 font-medium' : 'hover:bg-accent/40')}>
                      <Icon className="size-5" aria-hidden />{k === 'webhook' ? 'Chat or webhook' : k === 'email' ? 'Email' : k === 'chat' ? 'Chat app' : 'SMS'}
                    </button>
                  ) })}
                </div></div>
            )}
            <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
              <div className="space-y-1.5"><Label htmlFor="ch-name">Name</Label><Input id="ch-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'webhook' || kind === 'chat' ? 'Team chat' : kind === 'email' ? 'Web team' : 'On-call phones'} maxLength={100} autoFocus /></div>
              <div className="flex items-center gap-2 pb-2"><Switch id="ch-on" checked={enabled} onCheckedChange={setEnabled} /><Label htmlFor="ch-on">On</Label></div>
            </div>
            {kind === 'webhook' && <>
              <div className="space-y-1.5"><Label htmlFor="ch-format">Sends to</Label>
                <Select value={format} onValueChange={(v) => setFormat(v as Format)}><SelectTrigger id="ch-format" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{FORMATS.map((f) => <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1.5"><Label htmlFor="ch-url">Webhook URL</Label>
                <Input id="ch-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={has('url') ? `Saved (${channel?.target ?? 'hidden'}). Paste a new URL to replace it.` : fmt.placeholder} autoComplete="off" spellCheck={false} className="font-mono text-xs" />
                <p className="text-xs text-muted-foreground">{fmt.help} Treat the URL as a password: anyone with it can post to the channel.</p></div>
              {format === 'google_chat' && <div className="flex items-start gap-3 rounded-lg border p-3">
                <Switch id="ch-threads" checked={threads} onCheckedChange={setThreads} className="mt-0.5" />
                <div className="space-y-0.5"><Label htmlFor="ch-threads">Reply in threads</Label>
                  <p className="text-xs text-muted-foreground">Messages about the same document, rule or run go to one thread of the space.</p></div>
              </div>}
            </>}
            {kind === 'chat' && <>
              {connections.isLoading ? <Skeleton className="h-16 rounded-lg" /> : connections.error ? <ActionError error={connections.error} />
                : !connections.data?.length ? <Alert><MessagesSquare /><AlertTitle>No chat app connected</AlertTitle><AlertDescription>Connect one in Settings › AI › Chat channels first.</AlertDescription></Alert> : <>
                  <div className="space-y-1.5"><Label htmlFor="ch-connection">Chat app</Label>
                    <Select value={connectionId || connections.data[0].id} onValueChange={setConnectionId}><SelectTrigger id="ch-connection" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>{connections.data.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.state !== 'active' ? ` (${c.state})` : ''}</SelectItem>)}</SelectContent></Select></div>
                  <div className="space-y-1.5"><Label htmlFor="ch-space">Space</Label>
                    <Input id="ch-space" value={space} onChange={(e) => setSpace(e.target.value)} placeholder="spaces/AAAA…" className="font-mono text-xs" autoComplete="off" spellCheck={false} />
                    <p className="text-xs text-muted-foreground">Add the app to the space first. The space's address ends with /space/&lt;id&gt;: write spaces/&lt;id&gt;. Messages come from the app, not from a webhook.</p></div>
                  <div className="flex items-start gap-3 rounded-lg border p-3">
                    <Switch id="ch-threads" checked={threads} onCheckedChange={setThreads} className="mt-0.5" />
                    <div className="space-y-0.5"><Label htmlFor="ch-threads">Reply in threads</Label>
                      <p className="text-xs text-muted-foreground">Messages about the same document, rule or run go to one thread of the space.</p></div>
                  </div>
                </>}
            </>}
            {kind === 'email' && <div className="space-y-1.5"><Label htmlFor="ch-addresses">Email addresses</Label>
              <Textarea id="ch-addresses" rows={3} value={addresses} onChange={(e) => setAddresses(e.target.value)} placeholder="web-team@example.org" />
              <p className="text-xs text-muted-foreground">One per line, up to 20. Sent through this level's email settings, with their limits and suppressions.</p></div>}
            {kind === 'sms' && <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-provider">Connector</Label>
                  <Select value={provider} onValueChange={(v) => setProvider(v as Provider)}><SelectTrigger id="ch-provider" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{PROVIDERS.map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-1.5"><Label htmlFor="ch-cap">Most messages a day</Label><Input id="ch-cap" type="number" min={1} max={1000} value={cap} onChange={(e) => setCap(e.target.value)} /></div>
              </div>
              <div className="space-y-1.5"><Label htmlFor="ch-numbers">Phone numbers</Label><Textarea id="ch-numbers" rows={2} value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="+421900123456" />
                <p className="text-xs text-muted-foreground">One per line, with a plus and the country code. Every message costs money; the daily cap stops the rest.</p></div>
              <div className="space-y-1.5"><Label htmlFor="ch-sender">Sender</Label><Input id="ch-sender" value={sender} onChange={(e) => setSender(e.target.value)} placeholder={provider === 'twilio' ? '+15005550006 or a Messaging Service SID' : provider === 'vonage' ? 'Separe or +15005550006' : 'Optional'} /></div>
              {provider === 'twilio' && <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-sid">Account SID</Label><Input id="ch-sid" value={sid} onChange={(e) => setSid(e.target.value)} placeholder="AC…" className="font-mono text-xs" /></div>
                <div className="space-y-1.5"><Label htmlFor="ch-secret">Auth token</Label><Input id="ch-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={has('authToken') ? 'Saved' : ''} autoComplete="off" /></div></div>}
              {provider === 'vonage' && <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-key">API key</Label><Input id="ch-key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} className="font-mono text-xs" /></div>
                <div className="space-y-1.5"><Label htmlFor="ch-secret">API secret</Label><Input id="ch-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={has('apiSecret') ? 'Saved' : ''} autoComplete="off" /></div></div>}
              {provider === 'http' && <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ch-url">Gateway URL</Label><Input id="ch-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={has('url') ? 'Saved' : 'https://sms.example.com/send'} className="font-mono text-xs" autoComplete="off" /></div>
                <div className="space-y-1.5"><Label htmlFor="ch-secret">Bearer token</Label><Input id="ch-secret" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={has('token') ? 'Saved' : 'Optional'} autoComplete="off" /></div></div>}
              <div className="flex items-start gap-3 rounded-lg border p-3">
                <Switch id="ch-short" checked={short} onCheckedChange={setShort} className="mt-0.5" data-testid="channel-short-links" />
                <div className="space-y-0.5"><Label htmlFor="ch-short">Short links</Label>
                  <p className="text-xs text-muted-foreground">The link in the text is a short one of this server (/n/…), which opens the Studio page. It leaves room for the title and works for 30 days.</p></div>
              </div>
            </>}
            {channel?.state === 'paused' && <Alert variant="destructive"><AlertTitle>Paused</AlertTitle><AlertDescription>{channel.pausedReason} Save, then resume it from the list.</AlertDescription></Alert>}
            {error ? <ActionError error={error} /> : null}
            <button type="submit" hidden />
          </form>
          <SheetFooter className="mt-0 flex-row justify-end gap-2 border-t bg-background">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="button" onClick={() => void save()} disabled={busy || !name.trim()}>{busy && <Loader2 className="animate-spin" />}{channel ? 'Save channel' : 'Add channel'}</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <Dialog open={!!signing} onOpenChange={(o) => { if (!o) { setSigning(null); onClose() } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Signing secret</DialogTitle><DialogDescription>The receiver checks the separe-signature header with it.</DialogDescription></DialogHeader>
          <SecretOnce>{signing}</SecretOnce>
          <DialogFooter><Button onClick={() => { setSigning(null); onClose() }}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ------------------------------------------------------------------------------------------------------- delivery log
function DeliveriesTab({ base, channels, rules, canManage }: { base: string; channels: Channel[]; rules: Rule[]; canManage: boolean }) {
  const [channel, setChannel] = useState('all')
  const [status, setStatus] = useState('all')
  const t = useTableState({ local: true, defaultPageSize: 25, resetOn: `${channel}|${status}` })
  const q = useQuery({ queryKey: ['notifications', base, 'deliveries', channel, status, t.query], placeholderData: (prev) => prev,
    queryFn: () => api<{ deliveries: Delivery[]; total: number }>(`${base}/notification-deliveries`, { query: { channel: channel === 'all' ? undefined : channel, status: status === 'all' ? undefined : status, page: t.query.page, pageSize: t.query.pageSize } }) })
  const retry = async (d: Delivery) => { try { await api(`${base}/notification-deliveries/${d.id}/retry`, { method: 'POST' }); toast.success('Sending now'); setTimeout(() => q.refetch(), 1500) } catch (e) { toastError(e) } }
  const channelName = (id: string) => channels.find((c) => c.id === id)?.name ?? 'Deleted channel'
  const ruleName = (id: string | null) => (id ? rules.find((r) => r.id === id)?.name ?? 'Deleted rule' : null)
  const columns: Column<Delivery>[] = [
    { id: 'time', header: 'When', className: 'whitespace-nowrap text-muted-foreground', cell: (d) => <TimeAgo date={d.createdAt} /> },
    { id: 'channel', header: 'Channel', cell: (d) => <span className="text-sm">{channelName(d.channelId)}</span> },
    { id: 'message', header: 'Message', className: 'max-w-80', cell: (d) => <><span className="block truncate text-sm" title={d.message.title}>{d.message.title}</span>
      <span className="block truncate text-xs text-muted-foreground">{d.test ? 'Test' : ruleName(d.ruleId)}{d.eventCount > 1 ? ` · ${d.eventCount} entries` : ''}</span></> },
    { id: 'status', header: 'Status', cell: (d) => <><StatusChip status={d.status} map={DELIVERY_STATUS} />{d.lastStatus ? <span className="ml-1 text-xs text-muted-foreground">HTTP {d.lastStatus}</span> : null}
      {d.status === 'pending' && d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now() && <div className="mt-1 text-xs text-muted-foreground" title={fullDate(d.nextAttemptAt)}>sends {inTime(d.nextAttemptAt)}</div>}
      {d.lastError && <div className="mt-1 max-w-56 truncate text-xs text-destructive" title={d.lastError}>{d.lastError}</div>}</> },
    { id: 'attempts', header: 'Attempts', align: 'right', showFrom: 'md', className: 'tabular-nums text-muted-foreground', cell: (d) => d.attempts },
    { id: 'retry', header: <span className="sr-only">Retry</span>, width: '6rem', cell: (d) => canManage && (d.status === 'failed' ? <Button size="xs" variant="outline" onClick={() => void retry(d)}>Retry</Button>
      : d.status === 'pending' && d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now() ? <Button size="xs" variant="outline" onClick={() => void retry(d)}>Send now</Button> : null) },
  ]
  return (
    <LogList label="Notification deliveries" columns={columns} rows={q.data?.deliveries} total={q.data?.total} rowKey={(d) => d.id} state={t} itemLabel="deliveries" maxHeight={null} dense
      loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} retention={{ kept: '30 days' }} testId="notification-deliveries"
      toolbar={<div className="flex flex-wrap items-center gap-2">
        <Select value={channel} onValueChange={setChannel}><SelectTrigger className="w-48" aria-label="Channel"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every channel</SelectItem>{channels.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select>
        <Select value={status} onValueChange={setStatus}><SelectTrigger className="w-40" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every status</SelectItem><SelectItem value="sent">Sent</SelectItem><SelectItem value="pending">Waiting</SelectItem><SelectItem value="failed">Failed</SelectItem><SelectItem value="skipped">Skipped</SelectItem></SelectContent></Select>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => q.refetch()}><RefreshCw />Refresh</Button>
      </div>}
      empty={<EmptyState icon={Send} title="Nothing sent yet" size="compact">Messages show here when a rule matches activity, and after Send a test.</EmptyState>} />
  )
}

// TES-819: the digests module (src/digest/) in the Studio: one page for a project (Settings › Digests), an
// organization (Organization settings › Digests) and the server (Server admin › Digests, instance admins). A digest is a name, sections (the dashboard widgets that can tell
// what happened in a period, with their settings form), recipients and a schedule. The editor shows the email live as
// the person editing gets it, the next runs, a preview as any recipient, a test to yourself and the history of runs.
// The page pauses every digest of its place at once (PUT …/digests/pause); a pause of a level above shows as a note.
// Agents use the digest tools (list_digests, upsert_digest with dryRun as the preview, send_digest, …) on the same routes.
// TES-819: a digest can open with an AI summary and go to notification channels besides people (a project's also to
// chat spaces): Targets, rendered as an audience role (none for the server's), with a preview of the Markdown the
// channels get. Targets are set here only: agents are refused (403 studio_only). An organization's or the server's
// summary uses the server's models, with no budget. The next runs show in the zone each goes out in.
import { useAuth } from '@/lib/auth'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Eye, Hash, Loader2, MessageSquare, MoreHorizontal, Newspaper, Pause, Pencil, Play, Plus, Power, Send, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { fullDate } from '@/lib/time'
import { timeZones } from '@/lib/releases'
import { savedViewsApi } from '@/lib/saved-views'
import type { DocumentView } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PageHeader, EmptyState } from '@/components/app/layout'
import { PageTabs } from '@/components/app/PageTabs'
import { ActionError, ErrorState } from '@/components/app/StateScreen'
import { DataTable, type Column } from '@/components/app/data-table'
import { StatusChip, type StatusInfo } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { confirmDialog } from '@/components/app/confirm'
import { RolesPeoplePicker, type RolesPeopleSource } from '@/components/app/scope-pickers'
import { WidgetSettingsForm, type JsonSchema } from '@/components/dashboard/WidgetSettingsForm'
import { Preview as EmailPreview } from '@/screens/email/EmailLog'

// ----------------------------------------------------------------------------------------------------- the API's shapes
export type DigestLevel = 'project' | 'organization' | 'instance'
type Preset = 'daily' | 'weekly' | 'monthly' | 'custom'
interface Schedule { preset: Preset; hour: number; weekday: number; monthDay: number; cron: string; timeZone: string; quietWeekdays: number[]; recipientZones?: boolean }
interface Section { key?: string; source: string; title: string | null; settings: Record<string, unknown> }
interface Recipients { mode: 'assigned' | 'subscribe'; people: string[]; roles: string[] }
interface Run { id: string; kind: 'scheduled' | 'manual'; startedAt: string; finishedAt: string | null; recipients: number; sent: number; skipped: number; failed: number; aiCalls?: number }
/** A target as the API shows it (name null: the channel or connection was deleted). */
interface TargetView { key: string; kind: 'channel' | 'chat'; channel?: string; chat?: string; space?: string; name: string | null; detail: string | null; state: string }
type Target = { channel: string } | { chat: string; space: string }
type AudienceRole = 'viewer' | 'contributor' | 'editor' | 'developer'
interface Digest {
  id: string; name: string; description: string | null; enabled: boolean; dataset: string | null; sections: Section[]; recipients: Recipients; schedule: Schedule
  scheduleLabel: string; skipWhenEmpty: boolean; nextRunAt: string | null; lastRun: Run | null; paused?: boolean
  aiSummary?: { enabled: boolean }; targets?: TargetView[]; audienceRole?: AudienceRole
}
/** A pause of every digest of a place: this level's own, or one above it (effective). */
interface DigestPause { level: DigestLevel; id: string | null; until: string | null; by: string | null; at: string }
interface PauseState { own: DigestPause | null; effective: DigestPause | null }
interface Source { id: string; title: string; description: string; category: string; settingsSchema: JsonSchema | null; repeatable: boolean; visibleToYou: boolean }
/** What a digest can go to besides people, and whether it can have an AI summary now (GET …/digest-sources). */
interface Catalog {
  targets?: { notifications: boolean; chat: boolean; audienceRoles: AudienceRole[]; channels: { id: string; name: string; kind: string; format: string | null; target: string | null; state: string }[]; chatConnections: { id: string; name: string; platform: string; state: string }[] }
  aiSummary?: { available: boolean; reason: string | null; message: string | null; hint: string | null }
}
type Outcome = 'shown' | 'empty' | 'hidden' | 'unavailable' | 'error'
interface PreviewOut {
  subject: string; html: string; markdown: string; period: { from: string; to: string; timeZone?: string; text?: string }; as: { id: string; name: string | null; email: string } | null
  sections: { key: string; source: string; title: string; outcome: Outcome; error?: string }[]; empty: boolean; wouldSend: boolean
  recipients: { id: string; name: string | null; email: string; state: 'ok' | 'opted_out' | 'unreachable' }[]
  /** What the targets get: the audience role's rendering and its Markdown. */
  audience?: { role: AudienceRole; available: boolean; sections: PreviewOut['sections']; markdown: string; empty: boolean; wouldSend?: boolean }
}
interface Delivery {
  id: string; userId: string; status: 'sent' | 'skipped_empty' | 'opted_out' | 'unreachable' | 'failed'; error: string | null; periodFrom: string | null; periodTo: string; user: { name: string | null; email: string } | null
  target?: { key: string; kind: string; name: string | null; detail: string | null } | null; summary?: string | null
}

const DIGEST_STATUS: Record<string, StatusInfo> = { on: { label: 'On', tone: 'ok' }, off: { label: 'Off', tone: 'muted' }, paused: { label: 'Paused', tone: 'warn' } }
const DELIVERY_STATUS: Record<string, StatusInfo> = { sent: { label: 'Sent', tone: 'ok' }, skipped_empty: { label: 'Nothing new', tone: 'muted' }, opted_out: { label: 'Unsubscribed', tone: 'muted' }, unreachable: { label: 'No address', tone: 'warn' }, failed: { label: 'Failed', tone: 'bad' } }
const OUTCOME: Record<Outcome, StatusInfo> = { shown: { label: 'Shown', tone: 'ok' }, empty: { label: 'Nothing new', tone: 'muted' }, hidden: { label: 'Not visible', tone: 'warn' }, unavailable: { label: 'Unavailable', tone: 'warn' }, error: { label: 'Failed', tone: 'bad' } }
const ROLE_LABEL: Record<AudienceRole, string> = { viewer: 'Viewer', contributor: 'Contributor', editor: 'Editor', developer: 'Developer' }
const TARGET_STATE: Record<string, StatusInfo> = { off: { label: 'Off', tone: 'muted' }, paused: { label: 'Paused', tone: 'warn' }, failing: { label: 'Failing', tone: 'bad' }, setup: { label: 'Not set up', tone: 'warn' }, missing: { label: 'Deleted', tone: 'bad' } }
const targetOf = (t: TargetView): Target => (t.kind === 'chat' ? { chat: t.chat!, space: t.space ?? '' } : { channel: t.channel! })
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ORG_ROLES = [{ id: 'administrator', label: 'Administrator' }, { id: 'developer', label: 'Developer' }, { id: 'member', label: 'Member' }]
const INSTANCE_ROLES = [{ id: 'admin', label: 'Instance admins' }]
const LEVEL_WORD: Record<DigestLevel, string> = { project: 'project', organization: 'organization', instance: 'server' }
/** How long a pause lasts: until someone resumes, or for a while (hours). */
const PAUSE_FOR = [{ label: 'Until I resume them', hours: 0 }, { label: 'For a day', hours: 24 }, { label: 'For a week', hours: 7 * 24 }, { label: 'For 30 days', hours: 30 * 24 }]
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`
const recipientsLabel = (r: Recipients) => (r.mode === 'subscribe'
  ? `Members who subscribe${r.roles.length ? ` (${r.roles.join(', ')})` : ''}`
  : [r.roles.length ? r.roles.join(', ') : '', r.people.length ? `${r.people.length} ${r.people.length === 1 ? 'person' : 'people'}` : ''].filter(Boolean).join(' · ') || 'Nobody yet')

export interface DigestsSettingsProps {
  /** The level's API prefix: /v1/organizations/<id>, /v1/projects/<id>. */
  base: string
  level: DigestLevel
  description: ReactNode
  /** The digest open in the editor (the page's sub path), and the page's own path to change it. */
  openId?: string
  pagePath: string
  /** Project digests: the project and its dataset (saved views for the View and Query sections). */
  project?: { id: string; dataset: string }
  /** Organization digests: its members for the people picker; the server's: its instance admins. */
  members?: RolesPeopleSource['people']
}

export function DigestsSettings({ base, level, description, openId, pagePath, project, members }: DigestsSettingsProps) {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const q = useQuery({ queryKey: ['digests', base], queryFn: () => api<{ canManage: boolean; digests: Digest[]; pause?: PauseState }>(`${base}/digests`) })
  const sources = useQuery({ queryKey: ['digests', base, 'sources'], queryFn: () => api<{ sources: Source[] } & Catalog>(`${base}/digest-sources`), staleTime: 300_000, select: (r) => r.sources })
  const canManage = q.data?.canManage ?? false
  const refresh = useRefresh(base)
  const open = (id: string | null) => navigate(id ? `${pagePath}/${encodeURIComponent(id)}` : pagePath)
  const editing = creating ? 'new' : openId ? q.data?.digests.find((d) => d.id === openId) ?? null : null

  const toggle = async (d: Digest) => {
    try { await api(`${base}/digests/${d.id}`, { method: 'PATCH', body: { enabled: !d.enabled } }); toast.success(d.enabled ? 'Digest off' : 'Digest on', { description: d.name }); refresh() } catch (e) { toastError(e) }
  }
  const remove = async (d: Digest) => {
    if (!(await confirmDialog({ title: `Delete the digest “${d.name}”?`, description: 'Its history and its subscriptions go with it. Turn it off instead to keep it for later.', confirmLabel: 'Delete digest', destructive: true }))) return
    try { await api(`${base}/digests/${d.id}`, { method: 'DELETE' }); toast.success('Digest deleted', { description: d.name }); refresh() } catch (e) { toastError(e) }
  }
  const columns: Column<Digest>[] = [
    { id: 'name', header: 'Name', primary: true, cell: (d) => <span className="min-w-0"><span className="block font-medium">{d.name}</span>{d.description && <span className="block truncate text-xs text-muted-foreground">{d.description}</span>}</span> },
    { id: 'when', header: 'Schedule', cell: (d) => <span className="text-sm">{d.scheduleLabel}</span> },
    { id: 'to', header: 'Recipients', showFrom: 'md', cell: (d) => <span className="text-sm">{recipientsLabel(d.recipients)}</span> },
    { id: 'status', header: 'Status', cell: (d) => <StatusChip status={!d.enabled ? 'off' : d.paused ? 'paused' : 'on'} map={DIGEST_STATUS} /> },
    { id: 'last', header: 'Last sent', showFrom: 'md', className: 'whitespace-nowrap text-muted-foreground', cell: (d) => (d.lastRun ? <span title={`${d.lastRun.sent} sent, ${d.lastRun.skipped} skipped${d.lastRun.failed ? `, ${d.lastRun.failed} failed` : ''}`}><TimeAgo date={d.lastRun.startedAt} /> · {d.lastRun.sent} sent</span> : 'Never') },
    { id: 'menu', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (d) => canManage && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${d.name}`} onClick={(e) => e.stopPropagation()}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem onSelect={() => open(d.id)}><Pencil />Edit</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void toggle(d)}><Power />{d.enabled ? 'Turn off' : 'Turn on'}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void remove(d)}><Trash2 />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) },
  ]
  return (
    <div className="space-y-6" data-testid="digests-settings" data-level={level}>
      <PageHeader title="Digests" description={description}
        actions={canManage && (q.data?.digests.length ?? 0) > 0 ? (
          <div className="flex items-center gap-2">
            <PauseMenu base={base} level={level} pause={q.data?.pause ?? null} onChange={refresh} />
            <Button onClick={() => setCreating(true)} data-testid="digests-new"><Plus />New digest</Button>
          </div>
        ) : null} />
      {q.data?.pause?.effective && <PauseNotice base={base} level={level} pause={q.data.pause} canManage={canManage} onChange={refresh} />}
      <DataTable label="Digests" columns={columns} rows={q.data?.digests} rowKey={(d) => d.id} loading={q.isLoading} error={q.error} onRetry={() => q.refetch()} maxHeight={null}
        onRowClick={canManage ? (d) => open(d.id) : undefined} rowLabel={(d) => `Edit the digest ${d.name}`} rowProps={(d) => ({ 'data-digest': d.id })} itemLabel="digests" hidePager testId="digests-list"
        empty={<EmptyState icon={Newspaper} title="No digests yet" variant="card" action={canManage ? <Button onClick={() => setCreating(true)} data-testid="digests-new-empty"><Plus />New digest</Button> : undefined}>
          {level === 'organization'
            ? 'A digest is one email on a schedule with what happened: projects that need attention, usage and activity. Each recipient sees only what they may read.'
            : level === 'instance'
              ? 'A digest is one email on a schedule for the instance admins: failing health checks, backups that failed, low disk space, new releases. Nothing new, no email.'
              : 'A digest is one email on a schedule with what happened: recent edits, tasks, submissions, activity, project health. Each recipient sees only what they may read.'}</EmptyState>} />
      {openId && q.isSuccess && !editing && <EmptyState icon={Newspaper} title="This digest does not exist" variant="card" action={<Button variant="outline" onClick={() => open(null)}>Back to Digests</Button>}>It may have been deleted.</EmptyState>}
      {editing && (
        <DigestSheet key={editing === 'new' ? 'new' : editing.id} base={base} level={level} digest={editing === 'new' ? null : editing} sources={sources} canManage={canManage} project={project} members={members} paused={!!q.data?.pause?.effective}
          onClose={() => { setCreating(false); if (openId) open(null) }} onSaved={(id) => { refresh(); if (creating) { setCreating(false); open(id) } }} />
      )}
    </div>
  )
}

const useRefresh = (base: string) => {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['digests', base] })
}

// ------------------------------------------------------------------------------------------------------------- pause
const untilLabel = (until: string | null) => (until ? `until ${fullDate(until)}` : 'until someone resumes them')

/** Pause every digest of this place at once (a holiday, an incident), for a while or until resumed. */
function PauseMenu({ base, level, pause, onChange }: { base: string; level: DigestLevel; pause: PauseState | null; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const set = async (body: { paused: boolean; until?: string }) => {
    setBusy(true)
    try {
      await api(`${base}/digests/pause`, { method: 'PUT', body })
      toast.success(body.paused ? 'Digests paused' : 'Digests resumed', { description: body.paused ? `Every digest of this ${LEVEL_WORD[level]} ${untilLabel(body.until ?? null)}.` : `Every digest of this ${LEVEL_WORD[level]} goes out on its schedule again.` })
      onChange()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  if (pause?.own) return <Button variant="outline" onClick={() => void set({ paused: false })} disabled={busy} data-testid="digests-resume">{busy ? <Loader2 className="animate-spin" /> : <Play />}Resume all</Button>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" disabled={busy} data-testid="digests-pause">{busy ? <Loader2 className="animate-spin" /> : <Pause />}Pause all</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {PAUSE_FOR.map((p) => <DropdownMenuItem key={p.hours} onSelect={() => void set({ paused: true, ...(p.hours ? { until: new Date(Date.now() + p.hours * 3600e3).toISOString() } : {}) })}>{p.label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The pause in force: this level's own (Resume), or one of the organization or the server (only they lift it). */
function PauseNotice({ base, level, pause, canManage, onChange }: { base: string; level: DigestLevel; pause: PauseState; canManage: boolean; onChange: () => void }) {
  const p = pause.effective!
  const own = !!pause.own && p.level === level
  const resume = async () => {
    try { await api(`${base}/digests/pause`, { method: 'PUT', body: { paused: false } }); toast.success('Digests resumed'); onChange() } catch (e) { toastError(e) }
  }
  return (
    <Alert variant="warn" data-testid="digests-paused">
      <Pause />
      <AlertTitle>Every digest {own ? 'here' : `of the ${LEVEL_WORD[p.level]}`} is paused {untilLabel(p.until)}</AlertTitle>
      <AlertDescription>
        <p>Scheduled digests are skipped and each person's next digest covers the time since their last one. Sending now is refused; a test to yourself still works.
          {!own && ` An ${p.level === 'instance' ? 'instance admin' : 'administrator of the organization'} resumes them.`}</p>
        {own && canManage && <Button size="sm" variant="outline" className="mt-2" onClick={() => void resume()}><Play />Resume now</Button>}
      </AlertDescription>
    </Alert>
  )
}

// ------------------------------------------------------------------------------------------------------------ the editor
const NEW_SCHEDULE = (): Schedule => ({ preset: 'weekly', hour: 8, weekday: 1, monthDay: 1, cron: '0 8 * * 1', timeZone: '', quietWeekdays: [] })

function DigestSheet({ base, level, digest, sources, canManage, project, members, paused, onClose, onSaved }: {
  base: string; level: DigestLevel; digest: Digest | null; sources: ReturnType<typeof useQuery<Source[]>>; canManage: boolean
  project?: DigestsSettingsProps['project']; members?: DigestsSettingsProps['members']; paused: boolean; onClose: () => void; onSaved: (id: string) => void
}) {
  const [tab, setTab] = useState<'edit' | 'history'>('edit')
  const [name, setName] = useState(digest?.name ?? '')
  const [about, setAbout] = useState(digest?.description ?? '')
  const [enabled, setEnabled] = useState(digest?.enabled ?? true)
  const [sections, setSections] = useState<Section[]>(digest?.sections ?? [])
  const [recipients, setRecipients] = useState<Recipients>(digest?.recipients ?? { mode: 'assigned', people: [], roles: level === 'project' ? ['editor'] : level === 'organization' ? ['administrator'] : ['admin'] })
  const [schedule, setSchedule] = useState<Schedule>(digest?.schedule ?? NEW_SCHEDULE())
  const [skipEmpty, setSkipEmpty] = useState(digest?.skipWhenEmpty ?? true)
  const [aiSummary, setAiSummary] = useState(digest?.aiSummary?.enabled ?? false)
  const [targets, setTargets] = useState<Target[]>((digest?.targets ?? []).map(targetOf))
  const [audienceRole, setAudienceRole] = useState<AudienceRole>(digest?.audienceRole ?? 'viewer')
  // The same request as the sections' catalogue (one fetch): the channels, chat connections and the AI summary's state.
  const catalog = useQuery({ queryKey: ['digests', base, 'sources'], queryFn: () => api<{ sources: Source[] } & Catalog>(`${base}/digest-sources`), staleTime: 300_000, select: (r): Catalog => ({ targets: r.targets, aiSummary: r.aiSummary }) })
  const [busy, setBusy] = useState<'save' | 'test' | 'send' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const body = useMemo(() => ({
    name: name.trim() || 'Untitled digest', description: about.trim() || null, enabled, skipWhenEmpty: skipEmpty,
    sections: sections.map((s) => ({ ...(s.key ? { key: s.key } : {}), source: s.source, ...(s.title?.trim() ? { title: s.title.trim() } : {}), settings: s.settings })),
    recipients: recipients.mode === 'subscribe' ? { mode: 'subscribe', roles: recipients.roles } : recipients,
    schedule: { preset: schedule.preset, hour: schedule.hour, weekday: schedule.weekday, monthDay: schedule.monthDay, quietWeekdays: schedule.quietWeekdays, recipientZones: schedule.recipientZones !== false,
      ...(schedule.timeZone ? { timeZone: schedule.timeZone } : {}), ...(schedule.preset === 'custom' ? { cron: schedule.cron } : {}) },
    aiSummary: { enabled: aiSummary }, targets, ...(level === 'instance' ? {} : { audienceRole }),
  }), [name, about, enabled, skipEmpty, sections, recipients, schedule, level, aiSummary, targets, audienceRole])
  const live = useLivePreview(base, digest?.id ?? null, body)
  const save = async () => {
    setBusy('save'); setError(null)
    try {
      const r = await api<{ digest: Digest }>(digest ? `${base}/digests/${digest.id}` : `${base}/digests`, { method: digest ? 'PATCH' : 'POST', body: { ...body, name: name.trim() } })
      toast.success(digest ? 'Digest saved' : 'Digest created', { description: r.digest.scheduleLabel })
      onSaved(r.digest.id)
      if (digest) onClose()
    } catch (e) { setError(e) } finally { setBusy(null) }
  }
  const test = async () => {
    if (!digest) return
    setBusy('test')
    try { const r = await api<{ to: string }>(`${base}/digests/${digest.id}/test`, { method: 'POST', body: {} }); toast.success('Test sent', { description: `To ${r.to}, with what you may see.` }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const sendNow = async () => {
    if (!digest) return
    setBusy('send')
    try {
      const dry = await api<{ wouldSend: number; recipients: { outcome: string }[]; targets?: { outcome: string }[] }>(`${base}/digests/${digest.id}/send`, { method: 'POST', body: { dryRun: true } })
      const all = dry.recipients.length + (dry.targets?.length ?? 0)
      const ok = await confirmDialog({ title: `Send “${digest.name}” now?`, confirmLabel: 'Send now',
        description: dry.wouldSend ? `${dry.wouldSend} of ${all} ${dry.targets?.length ? 'recipients and channels' : 'recipients'} get it now (the others have nothing new, unsubscribed or have no address). The next scheduled digest covers only what happens after this one.` : 'Nobody would get it now: there is nothing new for anyone.' })
      if (!ok) return
      const r = await api<{ run: Run }>(`${base}/digests/${digest.id}/send`, { method: 'POST', body: {} })
      toast.success('Digest sent', { description: `${r.run.sent} sent, ${r.run.skipped} skipped${r.run.failed ? `, ${r.run.failed} failed` : ''}` })
      onSaved(digest.id)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const ready = !!name.trim() && sections.length > 0 && (recipients.mode === 'subscribe' || recipients.roles.length + recipients.people.length > 0 || targets.length > 0)
    && targets.every((t) => !('chat' in t) || /^spaces\/[A-Za-z0-9_-]+$/.test(t.space))
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-6xl" data-testid="digest-sheet">
        <SheetHeader className="border-b">
          <SheetTitle>{digest ? digest.name : 'New digest'}</SheetTitle>
          <SheetDescription>One email on a schedule. Each recipient's copy is rendered with their own access: a section they may not see is left out, and nobody gets an empty digest.</SheetDescription>
        </SheetHeader>
        {digest && <div className="border-b px-4 pt-2"><PageTabs label="Digest" value={tab} onChange={setTab} testIdPrefix="digest-tab-" tabs={[{ id: 'edit', label: 'Settings' }, { id: 'history', label: 'History' }]} /></div>}
        {tab === 'history' && digest ? <History base={base} digestId={digest.id} /> : (
          <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <form className="min-h-0 space-y-6 overflow-y-auto border-r p-4" onSubmit={(e) => { e.preventDefault(); if (ready && canManage) void save() }} aria-label="Digest settings">
              <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
                <div className="space-y-1.5"><Label htmlFor="digest-name">Name</Label><Input id="digest-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={level === 'instance' ? 'Weekly server report' : 'Weekly editorial digest'} maxLength={80} autoFocus={!digest} data-testid="digest-name" /></div>
                <div className="flex items-center gap-2 pb-2"><Switch id="digest-on" checked={enabled} onCheckedChange={setEnabled} /><Label htmlFor="digest-on">On</Label></div>
              </div>
              <div className="space-y-1.5"><Label htmlFor="digest-about">Description <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="digest-about" value={about} onChange={(e) => setAbout(e.target.value)} placeholder={level === 'instance' ? 'Failing checks, backups, disk space and updates' : 'What the team edited and what waits'} maxLength={300} /><p className="text-xs text-muted-foreground">Shown to people in Account › Notifications.</p></div>
              <Block title="Sections" description="In this order. A section with nothing new in the period is left out.">
                <SectionsEditor sources={sources} value={sections} onChange={setSections} project={project} />
              </Block>
              <Block title="Recipients" description={recipients.mode === 'assigned' ? 'The roles and people you choose get it. Each of them can unsubscribe, and only they can subscribe again.' : 'Members choose it in Account › Notifications. Roles, when chosen, limit who may.'}>
                <Select value={recipients.mode} onValueChange={(v) => setRecipients((r) => ({ ...r, mode: v as Recipients['mode'] }))}>
                  <SelectTrigger className="w-full" aria-label="Who gets it" data-testid="digest-mode"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="assigned">People and roles you choose</SelectItem><SelectItem value="subscribe">Members who subscribe</SelectItem></SelectContent>
                </Select>
                <RolesPeoplePicker id="digest-recipients" value={{ roles: recipients.roles, users: recipients.mode === 'assigned' ? recipients.people : [] }} peopleLabel={recipients.mode === 'assigned' ? 'People' : 'People (not used: members subscribe themselves)'}
                  onChange={(v) => setRecipients((r) => ({ ...r, roles: v?.roles ?? [], people: v?.users ?? [] }))}
                  source={level === 'organization' ? { roles: ORG_ROLES, people: members?.map((m) => ({ id: m.id, name: m.name, email: m.email })) }
                    : level === 'instance' ? { roles: INSTANCE_ROLES, people: members?.map((m) => ({ id: m.id, name: m.name, email: m.email })) } : undefined} />
              </Block>
              <Block title="Channels" description={CHANNELS_ABOUT[level]}>
                <TargetsEditor level={level} catalog={catalog} value={targets} onChange={setTargets} role={audienceRole} onRole={setAudienceRole} known={digest?.targets ?? []} />
              </Block>
              <Block title="Schedule"><ScheduleEditor value={schedule} onChange={setSchedule} level={level} /></Block>
              <div className="flex items-start gap-3 rounded-md border p-3">
                <Switch id="digest-skip" checked={skipEmpty} onCheckedChange={setSkipEmpty} />
                <div className="space-y-0.5"><Label htmlFor="digest-skip">Skip when there is nothing new</Label><p className="text-xs text-muted-foreground">A recipient whose sections are all empty gets no email. A note alone does not count as news.</p></div>
              </div>
              {/* The AI summary: a project's model and budget, or above projects the server's models (no budget). */}
                <div className="flex items-start gap-3 rounded-md border p-3" data-testid="digest-ai-summary">
                  <Switch id="digest-ai" checked={aiSummary} onCheckedChange={setAiSummary} />
                  <div className="space-y-0.5">
                    <Label htmlFor="digest-ai" className="gap-1.5"><Sparkles className="size-3.5 text-muted-foreground" aria-hidden />Open with an AI summary</Label>
                    <p className="text-xs text-muted-foreground">{SUMMARY_ABOUT[level]}</p>
                    {aiSummary && catalog.data?.aiSummary && !catalog.data.aiSummary.available && (
                      <p className="text-xs text-warning" role="status">Not available now: {sentence(catalog.data.aiSummary.message)}{catalog.data.aiSummary.hint ? ` ${sentence(catalog.data.aiSummary.hint)}` : ''}</p>
                    )}
                  </div>
                </div>
              {error != null && <ActionError error={error} title="The digest was not saved" />}
            </form>
            <LivePane live={live} base={base} digest={digest} />
          </div>
        )}
        <SheetFooter className="flex-row flex-wrap justify-end gap-2 border-t">
          {digest && canManage && <Button type="button" variant="outline" onClick={() => void test()} disabled={!!busy} data-testid="digest-test">{busy === 'test' ? <Loader2 className="animate-spin" /> : <Send />}Send a test to me</Button>}
          {digest && canManage && digest.enabled && <Button type="button" variant="outline" onClick={() => void sendNow()} disabled={!!busy || paused} title={paused ? 'The digests here are paused: resume them to send now' : undefined} data-testid="digest-send">{busy === 'send' && <Loader2 className="animate-spin" />}Send now</Button>}
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          {canManage && <Button type="button" onClick={() => void save()} disabled={!ready || !!busy} data-testid="digest-save">{busy === 'save' && <Loader2 className="animate-spin" />}{digest ? 'Save' : 'Create digest'}</Button>}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function Block({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-3" aria-label={title}>
      <div className="space-y-0.5"><h3 className="text-sm font-medium">{title}</h3>{description && <p className="text-xs text-muted-foreground">{description}</p>}</div>
      {children}
    </section>
  )
}

// ---------------------------------------------------------------------------------------------------------- sections
function SectionsEditor({ sources, value, onChange, project }: { sources: ReturnType<typeof useQuery<Source[]>>; value: Section[]; onChange: (v: Section[]) => void; project?: DigestsSettingsProps['project'] }) {
  const [open, setOpen] = useState<number | null>(null)
  const views = useQuery({
    queryKey: ['docs', project?.id, project?.dataset, 'digest-views'], enabled: !!project, staleTime: 30_000,
    queryFn: () => savedViewsApi<DocumentView>('documents', { scope: `project:${project!.id}`, dataset: project!.dataset }).list(),
  })
  const byId = new Map((sources.data ?? []).map((s) => [s.id, s]))
  const set = (i: number, s: Partial<Section>) => onChange(value.map((x, j) => (j === i ? { ...x, ...s } : x)))
  const move = (i: number, d: -1 | 1) => { const next = [...value]; const [x] = next.splice(i, 1); next.splice(i + d, 0, x); onChange(next); setOpen(open === i ? i + d : open) }
  const used = new Set(value.map((s) => s.source))
  const addable = (sources.data ?? []).filter((s) => s.repeatable || !used.has(s.id))
  if (sources.isLoading) return <Skeleton className="h-24 w-full" />
  if (sources.error) return <ErrorState error={sources.error} onRetry={() => sources.refetch()} size="compact" />
  return (
    <div className="space-y-2" data-testid="digest-sections">
      {value.length === 0 && <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">Add a section to start. Each one is a dashboard widget that tells what happened in the period.</p>}
      <ol className="space-y-2">
        {value.map((s, i) => {
          const src = byId.get(s.source)
          const expanded = open === i
          return (
            <li key={`${s.key ?? 'new'}-${i}`} className="rounded-md border" data-section={s.source}>
              <div className="flex items-center gap-2 p-2">
                <Button type="button" variant="ghost" size="icon-sm" aria-expanded={expanded} aria-label={`${expanded ? 'Close' : 'Open'} the settings of ${s.title || src?.title || s.source}`} onClick={() => setOpen(expanded ? null : i)}>{expanded ? <ChevronDown /> : <ChevronRight />}</Button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{s.title || src?.title || s.source}</p>
                  {s.title && src && <p className="truncate text-xs text-muted-foreground">{src.title}</p>}
                </div>
                {src && !src.visibleToYou && <Badge variant="outline" className="font-normal" title="You could not see this widget; recipients who can, will">Not visible to you</Badge>}
                {!src && <Badge variant="destructive" className="font-normal">Unavailable</Badge>}
                <Button type="button" variant="ghost" size="icon-sm" disabled={i === 0} aria-label="Move up" onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={i === value.length - 1} aria-label="Move down" onClick={() => move(i, 1)}><ArrowDown /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${s.title || src?.title || s.source}`} onClick={() => { onChange(value.filter((_, j) => j !== i)); setOpen(null) }}><Trash2 /></Button>
              </div>
              {expanded && (
                <div className="space-y-4 border-t p-3">
                  {src && <p className="text-xs text-muted-foreground">{src.description}</p>}
                  <div className="space-y-1.5"><Label htmlFor={`section-title-${i}`}>Heading <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id={`section-title-${i}`} value={s.title ?? ''} onChange={(e) => set(i, { title: e.target.value })} placeholder={src?.title} maxLength={80} /></div>
                  {src?.settingsSchema && <WidgetSettingsForm schema={src.settingsSchema} value={s.settings} onChange={(settings) => set(i, { settings })} views={views.data} />}
                </div>
              )}
            </li>
          )
        })}
      </ol>
      {value.length < 12 && (
        <Select value="" onValueChange={(id) => { onChange([...value, { source: id, title: null, settings: {} }]); setOpen(value.length) }}>
          <SelectTrigger className="w-full" aria-label="Add a section" data-testid="digest-add-section"><span className="flex items-center gap-2 text-muted-foreground"><Plus className="size-4" />Add a section</span></SelectTrigger>
          <SelectContent position="popper" className="max-h-80 w-(--radix-select-trigger-width)">
            {addable.map((s) => <SelectItem key={s.id} value={s.id}><span className="flex flex-col"><span>{s.title}</span><span className="text-xs text-muted-foreground">{s.description}</span></span></SelectItem>)}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

// ----------------------------------------------------------------------------------------------------------- targets
/** A server message as a sentence: its own full stop when it has none. */
const sentence = (t: string | null) => (t ? (/[.!?)]$/.test(t) ? t : `${t}.`) : '')

const CHANNELS_ABOUT: Record<DigestLevel, string> = {
  project: 'Besides people, the digest can go to the project\'s notification channels and chat spaces. They get it as the role you choose sees it, without private types and form submissions.',
  organization: 'Besides people, the digest can go to the organization\'s notification channels. They get it as the role you choose sees it in each project, in public datasets only.',
  instance: 'Besides people, the digest can go to the server\'s notification channels. They get the copy an instance admin gets.',
}
const SUMMARY_ABOUT: Record<DigestLevel, string> = {
  project: '2 to 4 sentences on the period, written from each copy\'s own sections. One model call per distinct copy, paid from the project\'s AI budget. Over the budget or on an error, the digest goes out with one plain line instead.',
  organization: '2 to 4 sentences on the period, written from each copy\'s own sections by the server\'s AI models. One model call per distinct copy; no project\'s budget pays it. On an error, the digest goes out with one plain line instead.',
  instance: '2 to 4 sentences on the period, written from each copy\'s own sections by the server\'s AI models. One model call per distinct copy. On an error, the digest goes out with one plain line instead.',
}
const NO_CHANNELS: Record<DigestLevel, { off: string; none: string }> = {
  project: { off: 'Turn on Notifications to channels or Chat channels for this project to send the digest to a team chat or a webhook.', none: 'This project has no notification channel or chat connection yet. Add one in Settings › Notifications or Settings › AI › Chat channels.' },
  organization: { off: 'Turn on Notifications to channels for this organization to send the digest to a team chat or a webhook.', none: 'This organization has no notification channel yet. Add one in Organization settings › Notifications.' },
  instance: { off: 'Turn on Notifications to channels in Server admin › Modules to send the digest to a team chat or a webhook.', none: 'The server has no notification channel yet. Add one in Server admin › Notifications.' },
}

function TargetsEditor({ level, catalog, value, onChange, role, onRole, known }: {
  level: DigestLevel; catalog: ReturnType<typeof useQuery<Catalog>>; value: Target[]; onChange: (v: Target[]) => void; role: AudienceRole; onRole: (r: AudienceRole) => void; known: TargetView[]
}) {
  if (catalog.isLoading) return <Skeleton className="h-16 w-full" />
  if (catalog.error) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} size="compact" />
  const c = catalog.data?.targets
  if (!c) return null
  const channels = new Map(c.channels.map((x) => [x.id, x]))
  const conns = new Map(c.chatConnections.map((x) => [x.id, x]))
  const knownBy = new Map(known.map((k) => [k.key, k]))
  const keyOf = (t: Target) => ('channel' in t ? `channel:${t.channel}` : `chat:${t.chat}:${t.space}`)
  const usedChannels = new Set(value.flatMap((t) => ('channel' in t ? [t.channel] : [])))
  const addable = c.channels.filter((x) => !usedChannels.has(x.id))
  const setAt = (i: number, t: Target) => onChange(value.map((x, j) => (j === i ? t : x)))
  if (!c.notifications && !c.chat && !value.length) {
    return <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{NO_CHANNELS[level].off}</p>
  }
  return (
    <div className="space-y-3" data-testid="digest-targets">
      {value.length > 0 && (
        <ul className="space-y-2" aria-label="Channels">
          {value.map((t, i) => {
            const k = knownBy.get(keyOf(t))
            if ('channel' in t) {
              const ch = channels.get(t.channel)
              const state = ch?.state ?? (k?.name ? k.state : 'missing')
              return (
                <li key={`ch-${t.channel}`} className="flex items-center gap-2 rounded-md border p-2" data-target={t.channel}>
                  <Hash className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{ch?.name ?? k?.name ?? 'A deleted channel'}</p>{ch?.target && <p className="truncate text-xs text-muted-foreground">{ch.target}</p>}</div>
                  {state !== 'active' && <StatusChip status={state} map={TARGET_STATE} />}
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${ch?.name ?? 'the channel'}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 /></Button>
                </li>
              )
            }
            const conn = conns.get(t.chat)
            const bad = !!t.space && !/^spaces\/[A-Za-z0-9_-]+$/.test(t.space)
            return (
              <li key={`chat-${i}`} className="space-y-2 rounded-md border p-2" data-target={t.chat}>
                <div className="flex items-center gap-2">
                  <MessageSquare className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <p className="min-w-0 flex-1 truncate text-sm font-medium">{conn?.name ?? k?.name ?? 'A deleted chat connection'}</p>
                  {(conn?.state ?? 'missing') !== 'active' && <StatusChip status={conn?.state ?? 'missing'} map={TARGET_STATE} />}
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${conn?.name ?? 'the chat space'}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 /></Button>
                </div>
                <div className="space-y-1 pl-6">
                  <Label htmlFor={`digest-space-${i}`} className="text-xs">Space</Label>
                  <Input id={`digest-space-${i}`} value={t.space} onChange={(e) => setAt(i, { chat: t.chat, space: e.target.value.trim() })} placeholder="spaces/AAAA…" className="font-mono" aria-invalid={bad || !t.space} aria-describedby={`digest-space-${i}-hint`} />
                  <p id={`digest-space-${i}-hint`} className={cn('text-xs', bad ? 'text-destructive' : 'text-muted-foreground')}>{bad ? 'A Google Chat space is spaces/<id>.' : 'Open the space in Google Chat: its address ends with /space/<id>. Add the app to the space first.'}</p>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {(addable.length > 0 || c.chatConnections.length > 0) && value.length < 10 && (
        <Select value="" onValueChange={(v) => onChange([...value, v.startsWith('chat:') ? { chat: v.slice(5), space: '' } : { channel: v }])}>
          <SelectTrigger className="w-full" aria-label="Add a channel" data-testid="digest-add-target"><span className="flex items-center gap-2 text-muted-foreground"><Plus className="size-4" />Add a channel</span></SelectTrigger>
          <SelectContent position="popper" className="max-h-80 w-(--radix-select-trigger-width)">
            {addable.map((x) => <SelectItem key={x.id} value={x.id}><span className="flex flex-col"><span>{x.name}</span><span className="text-xs text-muted-foreground">{x.target ?? x.kind}</span></span></SelectItem>)}
            {c.chatConnections.map((x) => <SelectItem key={x.id} value={`chat:${x.id}`}><span className="flex flex-col"><span>{x.name}</span><span className="text-xs text-muted-foreground">A space of this chat connection</span></span></SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {!addable.length && !c.chatConnections.length && !value.length && (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">{NO_CHANNELS[level].none}</p>
      )}
      {value.length > 0 && c.audienceRoles.length > 0 && (
        <div className="grid gap-1.5 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-3">
          <Label htmlFor="digest-audience">Channels see it as</Label>
          <Select value={role} onValueChange={(v) => onRole(v as AudienceRole)}>
            <SelectTrigger id="digest-audience" className="w-full sm:w-56" data-testid="digest-audience"><SelectValue /></SelectTrigger>
            <SelectContent>{c.audienceRoles.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
    </div>
  )
}

function AudiencePreview({ audience }: { audience: NonNullable<PreviewOut['audience']> }) {
  return (
    <section className="space-y-2" aria-label="What the channels get" data-testid="digest-audience-preview">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Channels get · as {ROLE_LABEL[audience.role].toLowerCase()}</h4>
      {!audience.available ? <p className="rounded-md border border-dashed bg-background p-3 text-sm text-muted-foreground">The digest reads a private dataset: channels get nothing.</p> : (
        <>
          <ul className="flex flex-wrap gap-1.5" aria-label="Sections for channels">
            {audience.sections.map((s) => <li key={s.key}><Badge variant="outline" className="gap-1.5 font-normal" title={s.error}>{s.title}<StatusChip status={s.outcome} map={OUTCOME} /></Badge></li>)}
          </ul>
          {audience.empty && <p className="text-xs text-muted-foreground" role="status">{audience.wouldSend ? 'Nothing new for the channels; they still get it.' : 'Nothing new for the channels in this period: they would get nothing now.'}</p>}
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-3 font-mono text-xs [overflow-wrap:anywhere]" tabIndex={0} aria-label="The Markdown the channels get">{audience.markdown}</pre>
        </>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------------------------------------- schedule
function ScheduleEditor({ value: s, onChange, level }: { value: Schedule; onChange: (s: Schedule) => void; level: DigestLevel }) {
  const zones = useMemo(timeZones, [])
  const set = (p: Partial<Schedule>) => onChange({ ...s, ...p })
  return (
    <div className="space-y-3" data-testid="digest-schedule">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="digest-preset">Repeat</Label>
          <Select value={s.preset} onValueChange={(v) => set({ preset: v as Preset })}>
            <SelectTrigger id="digest-preset" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="daily">Every day</SelectItem><SelectItem value="weekly">Every week</SelectItem><SelectItem value="monthly">Every month</SelectItem><SelectItem value="custom">Custom (cron)</SelectItem></SelectContent>
          </Select>
        </div>
        {s.preset === 'weekly' && (
          <div className="space-y-1.5"><Label htmlFor="digest-weekday">On</Label>
            <Select value={String(s.weekday)} onValueChange={(v) => set({ weekday: Number(v) })}><SelectTrigger id="digest-weekday" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{DAYS.map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}</SelectContent></Select>
          </div>
        )}
        {s.preset === 'monthly' && (
          <div className="space-y-1.5"><Label htmlFor="digest-monthday">On day</Label>
            <Select value={String(s.monthDay)} onValueChange={(v) => set({ monthDay: Number(v) })}><SelectTrigger id="digest-monthday" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{Array.from({ length: 28 }, (_, i) => <SelectItem key={i} value={String(i + 1)}>{i + 1}</SelectItem>)}</SelectContent></Select>
          </div>
        )}
        {s.preset !== 'custom' && (
          <div className="space-y-1.5"><Label htmlFor="digest-hour">At</Label>
            <Select value={String(s.hour)} onValueChange={(v) => set({ hour: Number(v) })}><SelectTrigger id="digest-hour" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>)}</SelectContent></Select>
          </div>
        )}
        {s.preset === 'custom' && (
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="digest-cron">Cron</Label><Input id="digest-cron" value={s.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 8 * * 1-5" className="font-mono" aria-describedby="digest-cron-hint" />
            <p id="digest-cron-hint" className="text-xs text-muted-foreground">Minute, hour, day, month, weekday. At most four runs a day.</p></div>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="digest-zone">Time zone</Label>
        <Select value={s.timeZone || '__default'} onValueChange={(v) => set({ timeZone: v === '__default' ? '' : v })}>
          <SelectTrigger id="digest-zone" className="w-full min-w-0 [&>span]:truncate"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-72"><SelectItem value="__default">{level === 'project' ? "The project's time zone, else UTC" : 'UTC'}</SelectItem>{zones.map((z) => <SelectItem key={z} value={z}>{z.replace(/_/g, ' ')}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {s.preset !== 'custom' && (
        <div className="flex items-start gap-3">
          <Switch id="digest-own-zone" checked={s.recipientZones !== false} onCheckedChange={(v) => set({ recipientZones: v })} data-testid="digest-own-zone" />
          <div className="space-y-0.5"><Label htmlFor="digest-own-zone">At this hour in each recipient's own time zone</Label>
            <p className="text-xs text-muted-foreground">A person who set a time zone in Account › Notifications gets it at {hourLabel(s.hour)} there; everyone else in the zone above.</p></div>
        </div>
      )}
      <div className="space-y-1.5">
        <p className="text-sm font-medium" id="digest-quiet">Quiet days</p>
        <div role="group" aria-labelledby="digest-quiet" className="flex flex-wrap gap-1.5">
          {DAYS.map((d, i) => {
            const on = s.quietWeekdays.includes(i)
            return <Button key={d} type="button" size="xs" variant={on ? 'secondary' : 'outline'} aria-pressed={on} className="font-normal" onClick={() => set({ quietWeekdays: on ? s.quietWeekdays.filter((x) => x !== i) : [...s.quietWeekdays, i].sort() })}>{d.slice(0, 3)}</Button>
          })}
        </div>
        <p className="text-xs text-muted-foreground">No digest goes out on these days; the next one covers them.</p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------- the live preview
/** A next run: when (UTC), the zone it goes out in with its clock time there, and who gets theirs then. */
interface Upcoming { at: string; timeZone: string; local: string; recipients: number; channels: number }
interface Live { data: { preview: PreviewOut | null; nextRuns: string[]; upcoming?: Upcoming[] } | null; error: unknown; loading: boolean }

/** The upsert's dry run, a moment after the last change: the email as the person editing gets it, and the next runs. */
function useLivePreview(base: string, id: string | null, body: Record<string, unknown>): Live {
  const [state, setState] = useState<Live>({ data: null, error: null, loading: true })
  const key = JSON.stringify(body)
  const seq = useRef(0)
  useEffect(() => {
    const mine = ++seq.current
    setState((s) => ({ ...s, loading: true }))
    const t = setTimeout(() => {
      api<NonNullable<Live['data']>>(id ? `${base}/digests/${id}` : `${base}/digests`, { method: id ? 'PATCH' : 'POST', body: { ...JSON.parse(key), dryRun: true } })
        .then((r) => { if (mine === seq.current) setState({ data: r, error: null, loading: false }) })
        .catch((e) => { if (mine === seq.current) setState((s) => ({ data: s.data, error: e, loading: false })) })
    }, 500)
    return () => clearTimeout(t)
  }, [base, id, key])
  return state
}

/**
 * The next three runs, each on the clock of the zone it goes out in (the recipient's own or the digest's), with the
 * zone named; when several zones take part, how many people get theirs then. Your own time is in the title.
 */
function NextRuns({ runs }: { runs: Upcoming[] }) {
  const zones = new Set(runs.map((r) => r.timeZone)).size
  return (
    <div className="space-y-1"><h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Next runs</h4>
      <ul className="space-y-0.5 text-sm" data-testid="digest-next-runs">
        {runs.map((r) => {
          const who = [r.recipients ? `${r.recipients} ${r.recipients === 1 ? 'person' : 'people'}` : '', r.channels ? `${r.channels} ${r.channels === 1 ? 'channel' : 'channels'}` : ''].filter(Boolean).join(', ')
          return (
            <li key={`${r.at}-${r.timeZone}`} className="flex flex-wrap items-baseline gap-x-2" title={`Your time: ${fullDate(r.at)}`}>
              <span className="tabular-nums">{r.local}</span>
              <span className="text-muted-foreground">{r.timeZone.replace(/_/g, ' ')}</span>
              {zones > 1 && who && <span className="text-xs text-muted-foreground">· {who}</span>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function LivePane({ live, base, digest }: { live: Live; base: string; digest: Digest | null }) {
  const [as, setAs] = useState<string>('')
  const myId = useAuth().me?.user.id // "As you" is the first option; the list leaves you out
  const asQ = useQuery({
    queryKey: ['digests', base, digest?.id, 'as', as], enabled: !!digest && !!as,
    queryFn: () => api<PreviewOut>(`${base}/digests/${digest!.id}/preview`, { method: 'POST', body: { as } }),
  })
  const mine = live.data?.preview ?? null
  const shown = as && asQ.data ? asQ.data : mine
  const recipients = mine?.recipients ?? []
  return (
    <aside className="min-h-0 space-y-4 overflow-y-auto bg-muted/30 p-4" aria-label="Preview" data-testid="digest-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium"><Eye className="size-4" />Preview {live.loading && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Updating" />}</h3>
        {digest && recipients.length > 0 && (
          <Select value={as || '__me'} onValueChange={(v) => setAs(v === '__me' ? '' : v)}>
            <SelectTrigger size="sm" className="w-60 [&>span]:truncate" aria-label="Preview as" data-testid="digest-preview-as"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72"><SelectItem value="__me">As you</SelectItem>{recipients.filter((r) => r.state === 'ok' && r.id !== myId).map((r) => <SelectItem key={r.id} value={r.id}>As {r.name || r.email}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>
      {live.error != null && !live.data && <ActionError error={live.error} title="The preview is not available" />}
      {live.error != null && live.data && <p className="text-xs text-destructive" role="status">The last change has a problem: {(live.error as Error).message}. The preview shows the last valid version.</p>}
      {asQ.error != null && <ActionError error={asQ.error} title="The preview as this person is not available" />}
      {!shown && !live.error && <Skeleton className="h-96 w-full" />}
      {shown && (
        <>
          <div className="space-y-1 text-sm">
            <p><span className="text-muted-foreground">Subject </span><span className="font-medium" data-testid="digest-preview-subject">{shown.subject}</span></p>
            {/* The period in the zone this copy follows (the digest's, or the recipient's own), as the email says it. */}
            <p className="text-xs text-muted-foreground" data-testid="digest-preview-period">Period {shown.period.text ? shown.period.text.replace(/^from /, '') : `${fullDate(shown.period.from)} to ${fullDate(shown.period.to)}`}{shown.as ? ` · as ${shown.as.name || shown.as.email}` : ''}</p>
          </div>
          <ul className="flex flex-wrap gap-1.5" aria-label="Sections">
            {shown.sections.map((s) => <li key={s.key}><Badge variant="outline" className="gap-1.5 font-normal" title={s.error}>{s.title}<StatusChip status={s.outcome} map={OUTCOME} /></Badge></li>)}
          </ul>
          {shown.empty && <p className="rounded-md border border-dashed bg-background p-3 text-sm text-muted-foreground" role="status">{shown.wouldSend ? 'Nothing new in this period; the digest still goes out (Skip when there is nothing new is off).' : 'Nothing new in this period: nobody in this position would get an email now.'}</p>}
          <EmailPreview html={shown.html} />
        </>
      )}
      {mine?.audience && !as && <AudiencePreview audience={mine.audience} />}
      {(live.data?.upcoming?.length ?? 0) > 0 && <NextRuns runs={live.data!.upcoming!} />}
      {recipients.length > 0 && (
        <div className="space-y-1"><h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recipients now ({recipients.length})</h4>
          <ul className="space-y-0.5 text-sm">{recipients.slice(0, 50).map((r) => <li key={r.id} className={cn('flex justify-between gap-2', r.state !== 'ok' && 'text-muted-foreground')}><span className="truncate">{r.name || r.email}</span>{r.state !== 'ok' && <span className="shrink-0 text-xs">{r.state === 'opted_out' ? 'Unsubscribed' : 'No address'}</span>}</li>)}</ul></div>
      )}
    </aside>
  )
}

// ------------------------------------------------------------------------------------------------------------- history
function History({ base, digestId }: { base: string; digestId: string }) {
  const [page, setPage] = useState(1)
  const q = useQuery({ queryKey: ['digests', base, digestId, 'runs', page], queryFn: () => api<{ runs: (Run & { deliveries: Delivery[] })[]; total: number; pageSize: number }>(`${base}/digests/${digestId}/runs?page=${page}`) })
  if (q.isLoading) return <div className="space-y-2 p-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
  if (q.error) return <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
  const runs = q.data?.runs ?? []
  if (!runs.length) return <div className="p-4"><EmptyState icon={Newspaper} title="Not sent yet" variant="card">Each run appears here with every recipient and what happened: sent, nothing new, unsubscribed.</EmptyState></div>
  const pages = Math.max(1, Math.ceil((q.data?.total ?? 0) / (q.data?.pageSize ?? 20)))
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" data-testid="digest-history">
      {runs.map((r) => (
        <details key={r.id} className="rounded-md border" data-run={r.id}>
          <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
            <span className="font-medium">{fullDate(r.startedAt)}</span>
            <Badge variant="outline" className="font-normal">{r.kind === 'manual' ? 'Sent by hand' : 'Scheduled'}</Badge>
            <span className="text-muted-foreground">{r.sent} sent · {r.skipped} skipped{r.failed ? ` · ${r.failed} failed` : ''}{r.aiCalls ? ` · ${r.aiCalls} AI ${r.aiCalls === 1 ? 'summary' : 'summaries'}` : ''}</span>
          </summary>
          <ul className="divide-y border-t">
            {r.deliveries.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  {d.target
                    ? <span className="flex items-center gap-1.5 truncate">{d.target.kind === 'chat' ? <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <Hash className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}{d.target.name ?? 'A deleted channel'}{d.target.detail && <span className="truncate text-xs text-muted-foreground">{d.target.detail}</span>}</span>
                    : <span className="block truncate">{d.user?.name || d.user?.email || 'A former member'}</span>}
                  {d.error && <span className="block truncate text-xs text-destructive" title={d.error}>{d.error}</span>}
                  {d.summary && d.summary !== 'written' && <span className="block truncate text-xs text-muted-foreground" title={d.summary}>{d.summary}</span>}
                </span>
                <StatusChip status={d.status} map={DELIVERY_STATUS} />
              </li>
            ))}
          </ul>
        </details>
      ))}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <span className="text-muted-foreground">Page {page} of {pages}</span>
          <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
    </div>
  )
}

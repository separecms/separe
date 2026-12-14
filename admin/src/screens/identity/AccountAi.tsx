// TES-551 (M4): Account › AI (/account/ai). The person's own AI preferences: instructions at the level user ("Answer in
// Slovak", "Short answers") that every AI they drive follows (the assistant, AI actions, their MCP agents), each with
// optional surfaces, an on/off switch and an expiry; "Proposed for you": what the assistant or an agent asked to remember
// (pending until the person accepts it, with edits, or rejects it); the reads of them by instance admins, with their
// reasons (TES-551; shown when there is one); and the download of the person's AI data.
// Server: src/server/routes/ai-memory.ts (GET|POST /v1/auth/ai/instructions, …/:id, …/:id/accept|reject, /v1/auth/ai/export).
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Bot, CalendarClock, Check, Download, Loader2, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { preferencesApi, preferencesKey, usePreferences, type PreferenceInput, type PreferenceList, type PreferenceSave } from '@/lib/ai-memory'
import { renderedChars, SURFACE_LABEL, type Instruction, type Surface } from '@/lib/instructions'
import { ago, dateOnly, fullDate } from '@/lib/time'
import { saveBlob } from '@/lib/download'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { BudgetMeter } from '@/components/ai/instructions/parts'
import { cn } from '@/lib/utils'
import { Section } from './Shell'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SavedFromChat } from '@/components/ai/SavedFromChat'
import { AdminReadsList } from '@/components/ai/PreferenceReads' // TES-551

/** The surfaces a preference can be limited to (a person's own AI; not automation labels or custom agents' runs). */
const PREF_SURFACES: Surface[] = ['assistant', 'action', 'translation', 'plugin', 'mcp']
const MAX_TITLE = 80

const isExpired = (i: Pick<Instruction, 'expiresAt'>) => !!i.expiresAt && Date.parse(i.expiresAt) <= Date.now()
/** The always-on characters the person's prompts carry: enabled, active, not expired. */
const alwaysChars = (rows: Instruction[], skip?: string) => rows.filter((i) => i.id !== skip && i.enabled && !isExpired(i)).reduce((n, i) => n + renderedChars(i.title, i.body), 0)
const dateOf = (iso?: string | null) => (iso ? iso.slice(0, 10) : '')
const dayLabel = (iso: string) => dateOnly(iso, { timeZone: 'UTC' })

/** Saved with warnings (it looks like personal data, or links to an unknown site): saved anyway, but say so. */
function showWarnings(r: Pick<PreferenceSave, 'warnings'>) {
  for (const w of r.warnings ?? []) toast.warning('Saved, but check it', { description: w.message })
}

type Editing = { kind: 'new' } | { kind: 'edit'; i: Instruction } | { kind: 'accept'; i: Instruction }

export function AiSection() {
  const q = usePreferences()
  const [editing, setEditing] = useState<Editing | null>(null)
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-4" aria-busy="true" aria-label="Loading your AI preferences">{[0, 1].map((n) => <Skeleton key={n} className="h-40 rounded-xl" />)}</div>
  const data = q.data
  return (
    <>
      <PreferencesCard data={data} onAdd={() => setEditing({ kind: 'new' })} onEdit={(i) => setEditing({ kind: 'edit', i })} />
      <ProposalsCard data={data} onAccept={(i) => setEditing({ kind: 'accept', i })} />
      {/* TES-551 (design §7.2): every read of your preferences by an instance admin, with their reason. */}
      {data.adminReads.length > 0 && (
        <Section title="Read by an instance admin" id="ai-preference-reads" description="Instance admins can read your preferences for a support request or an abuse report. Every read is recorded with its reason.">
          <AdminReadsList reads={data.adminReads} />
        </Section>
      )}
      <ExportCard />
      <PreferenceDialog editing={editing} data={data} onClose={() => setEditing(null)} />
    </>
  )
}

function PreferencesCard({ data, onAdd, onEdit }: { data: PreferenceList; onAdd: () => void; onEdit: (i: Instruction) => void }) {
  const rows = data.instructions
  const full = rows.length >= data.limits.perPerson
  const used = alwaysChars(rows)
  return (
    <Section title="Your AI preferences" id="ai-preferences"
      description="Instructions every AI you use follows: the assistant, AI actions and your agents. Only you see them, and they add to what your admins set."
      actions={rows.length > 0 && <Button size="sm" onClick={onAdd} disabled={full} title={full ? `You can keep ${data.limits.perPerson} preferences` : undefined} data-testid="ai-pref-add"><Plus />Add preference</Button>}>
      {rows.length === 0 ? (
        <EmptyState icon={Sparkles} title="No preferences yet" data-testid="ai-prefs-empty"
          action={<Button size="sm" onClick={onAdd} data-testid="ai-pref-add-first"><Plus />Add preference</Button>}>
          Tell every AI how you like to work, for example “Answer in Slovak” or “Short answers, bullet points”.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <ul className="-my-1 divide-y" data-testid="ai-prefs">
            {rows.map((i) => <PreferenceRow key={i.id} i={i} rows={rows} limit={data.limits.alwaysChars} onEdit={() => onEdit(i)} />)}
          </ul>
          <BudgetMeter chars={used} limit={data.limits.alwaysChars} label="Your preferences that are on, in every prompt" />
        </div>
      )}
    </Section>
  )
}

function PreferenceRow({ i, rows, limit, onEdit }: { i: Instruction; rows: Instruction[]; limit: number; onEdit: () => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const expired = isExpired(i)
  const toggle = async (enabled: boolean) => {
    // Turning one on that would not fit is refused by the server too; say it before the request.
    if (enabled && alwaysChars(rows, i.id) + renderedChars(i.title, i.body) > limit) {
      toast.error('Too long to turn on', { description: `Your preferences that are on would be over ${limit.toLocaleString('en')} characters. Shorten one or turn another off.` })
      return
    }
    setBusy(true)
    try {
      const r = await preferencesApi.update(i.id, { enabled })
      qc.setQueryData<PreferenceList>(preferencesKey, (d) => d && { ...d, instructions: d.instructions.map((x) => (x.id === i.id ? r.instruction : x)) })
      toast.success(enabled ? 'Preference on' : 'Preference off')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete this preference?', description: `“${i.title}” is deleted. The AI stops following it right away.`, confirmLabel: 'Delete', destructive: true }))) return
    try {
      await preferencesApi.remove(i.id)
      qc.setQueryData<PreferenceList>(preferencesKey, (d) => d && { ...d, instructions: d.instructions.filter((x) => x.id !== i.id) })
      toast.success('Preference deleted')
    } catch (e) { toastError(e) }
  }
  const sw = `ai-pref-${i.id}`
  return (
    <li className="flex min-w-0 items-start gap-3 py-3" data-testid="ai-pref" data-slug={i.slug} data-enabled={i.enabled} data-expired={expired || undefined}>
      <div className={cn('min-w-0 flex-1 space-y-1', (!i.enabled || expired) && 'opacity-70')}>
        <Label htmlFor={sw} className="text-sm font-medium [overflow-wrap:anywhere]">{i.title}</Label>
        <p className="line-clamp-2 text-sm whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]" data-testid="ai-pref-body">{i.body}</p>
        {/* TES-770: saved with "Remember" in an assistant chat: a click opens that chat. */}
        <SavedFromChat i={i} />
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
          <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal" data-testid="ai-pref-surfaces">
            {i.appliesTo.surfaces?.length ? i.appliesTo.surfaces.map((s) => SURFACE_LABEL[s] ?? s).join(', ') : 'Every AI you use'}
          </Badge>
          {i.expiresAt && (
            <Badge variant="outline" className={cn('h-5 gap-1 px-1.5 text-[11px] font-normal', expired && 'border-amber-500/40 text-amber-700 dark:text-amber-400')} title={fullDate(i.expiresAt)} data-testid="ai-pref-expiry">
              <CalendarClock className="size-3" aria-hidden />{expired ? 'Expired' : `Until ${dayLabel(i.expiresAt)}`}
            </Badge>
          )}
          <span title={i.lastUsedAt ? fullDate(i.lastUsedAt) : undefined} data-testid="ai-pref-used">{i.lastUsedAt ? `Last used ${ago(i.lastUsedAt)}` : 'Not used yet'}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Switch id={sw} checked={i.enabled} disabled={busy} onCheckedChange={(v) => void toggle(v)} aria-label={`Use “${i.title}”`} data-testid="ai-pref-switch" className="mr-1" />
        <Button variant="ghost" size="icon-sm" aria-label={`Edit “${i.title}”`} onClick={onEdit} data-testid="ai-pref-edit"><Pencil /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Delete “${i.title}”`} onClick={() => void remove()} data-testid="ai-pref-delete"><Trash2 /></Button>
      </div>
    </li>
  )
}

function ProposalsCard({ data, onAccept }: { data: PreferenceList; onAccept: (i: Instruction) => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const reject = async (i: Instruction) => {
    if (!(await confirmDialog({ title: 'Reject this proposal?', description: `“${i.title}” is deleted and never applies.`, confirmLabel: 'Reject', destructive: true }))) return
    setBusy(i.id)
    try {
      await preferencesApi.reject(i.id)
      qc.setQueryData<PreferenceList>(preferencesKey, (d) => d && { ...d, proposals: d.proposals.filter((x) => x.id !== i.id) })
      toast.success('Proposal rejected')
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const rows = data.proposals
  return (
    <Section title={<>Proposed for you {rows.length > 0 && <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>}</>} id="ai-proposals"
      description={`The assistant or an agent asked to remember these. Nothing an AI proposes applies until you accept it; a proposal expires after ${data.limits.proposalDays} days.`}>
      {rows.length === 0 ? (
        <EmptyState size="compact" icon={Bot} title="Nothing proposed" data-testid="ai-proposals-empty">When an AI asks to remember a preference of yours, it waits here for you.</EmptyState>
      ) : (
        <ul className="-my-1 divide-y" data-testid="ai-proposals">
          {rows.map((i) => (
            <li key={i.id} className="flex min-w-0 flex-col gap-3 py-3 sm:flex-row sm:items-start" data-testid="ai-proposal" data-slug={i.slug}>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{i.title}</p>
                <p className="line-clamp-3 text-sm whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{i.body}</p>
                {i.proposal?.reason && <p className="text-xs text-foreground/80 [overflow-wrap:anywhere]" data-testid="ai-proposal-reason">Why: {i.proposal.reason}</p>}
                <p className="text-xs text-muted-foreground">
                  {i.proposal?.byLabel ? <>By {i.proposal.byLabel}</> : 'By an AI'}
                  {i.proposal?.at && <> · <TimeAgo date={i.proposal.at} /></>}
                  {i.expiresAt && <> · <TimeAgo date={i.expiresAt} prefix="expires " /></>}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void reject(i)} disabled={busy === i.id} data-testid="ai-proposal-reject"><X />Reject</Button>
                <Button size="sm" onClick={() => onAccept(i)} disabled={busy === i.id} data-testid="ai-proposal-accept"><Check />Review and accept</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function ExportCard() {
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try {
      const data = await api<unknown>(preferencesApi.exportUrl)
      saveBlob(JSON.stringify(data, null, 2), 'separe-ai-data.json', 'application/json')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Section title="Your AI data" description="Your preferences, proposals, ratings of answers and assistant conversations, as one JSON file."
      actions={<Button variant="outline" size="sm" onClick={() => void download()} disabled={busy} data-testid="ai-export">{busy ? <Loader2 className="animate-spin" /> : <Download />}Download my AI data</Button>} />
  )
}

/** Add or edit a preference, or review a proposal before accepting it (the same fields). */
function PreferenceDialog({ editing, data, onClose }: { editing: Editing | null; data: PreferenceList; onClose: () => void }) {
  return (
    <Dialog open={!!editing} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="ai-pref-dialog">
        {editing && <PreferenceForm key={editing.kind === 'new' ? 'new' : editing.i.id} editing={editing} data={data} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function PreferenceForm({ editing, data, onClose }: { editing: Editing; data: PreferenceList; onClose: () => void }) {
  const qc = useQueryClient()
  const i = editing.kind === 'new' ? null : editing.i
  const [title, setTitle] = useState(i?.title ?? '')
  const [body, setBody] = useState(i?.body ?? '')
  const [surfaces, setSurfaces] = useState<Surface[]>(i?.appliesTo.surfaces?.filter((s) => PREF_SURFACES.includes(s)) ?? [])
  // Surfaces this form does not offer (a proposal may name one) are kept as they are.
  const others = i?.appliesTo.surfaces?.filter((s) => !PREF_SURFACES.includes(s)) ?? []
  // A proposal's expiry is when the proposal lapses, not the preference's: accepting starts without one.
  const [expires, setExpires] = useState(editing.kind === 'edit' ? dateOf(i?.expiresAt) : '')
  const [busy, setBusy] = useState(false)
  const L = data.limits
  // The always-on total with this draft (an edit replaces itself; an off preference counts nothing).
  const on = editing.kind === 'edit' ? i!.enabled : true
  const total = alwaysChars(data.instructions, i?.id) + (on && !(expires && Date.parse(`${expires}T23:59:59Z`) <= Date.now()) && (title.trim() || body.trim()) ? renderedChars(title.trim(), body) : 0)
  const tooLong = body.length > L.body
  const overTotal = total > L.alwaysChars
  const valid = !!title.trim() && title.trim().length <= MAX_TITLE && !!body.trim() && !tooLong && !overTotal
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    const input: PreferenceInput = { title: title.trim(), body, appliesTo: { surfaces: [...surfaces, ...others] }, expiresAt: expires || null }
    setBusy(true)
    try {
      if (editing.kind === 'accept') {
        const r = await preferencesApi.accept(editing.i.id, input)
        toast.success('Proposal accepted', { description: 'Every AI you use follows it from now on.' })
        showWarnings(r)
      } else {
        const r = editing.kind === 'edit' ? await preferencesApi.update(editing.i.id, input) : await preferencesApi.create(input)
        toast.success(editing.kind === 'edit' ? 'Preference saved' : 'Preference added')
        showWarnings(r)
      }
      await qc.invalidateQueries({ queryKey: preferencesKey })
      onClose()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  const heading = editing.kind === 'accept' ? 'Accept this proposal' : editing.kind === 'edit' ? 'Edit preference' : 'New preference'
  return (
    <form onSubmit={submit} className="space-y-5">
      <DialogHeader>
        <DialogTitle>{heading}</DialogTitle>
        <DialogDescription>
          {editing.kind === 'accept'
            ? `${editing.i.proposal?.byLabel ?? 'An AI'} proposed it. Change it if you like; it applies once you accept.`
            : 'Every AI you use reads it in every prompt, so keep it to a sentence or two.'}
        </DialogDescription>
      </DialogHeader>
      {editing.kind === 'accept' && editing.i.proposal?.reason && <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm [overflow-wrap:anywhere]"><span className="text-muted-foreground">Why: </span>{editing.i.proposal.reason}</p>}
      <div className="space-y-2">
        <Label htmlFor="pref-title">Title</Label>
        <Input id="pref-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={MAX_TITLE} required autoFocus placeholder="Answer in Slovak" data-testid="ai-pref-title" />
      </div>
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <Label htmlFor="pref-body">Instruction</Label>
          <span id="pref-body-count" className={cn('text-xs tabular-nums', tooLong ? 'font-medium text-destructive' : 'text-muted-foreground')} aria-live="polite" data-testid="ai-pref-count">
            {body.length.toLocaleString('en')} / {L.body.toLocaleString('en')}
          </span>
        </div>
        <Textarea id="pref-body" value={body} onChange={(e) => setBody(e.target.value)} rows={4} required aria-describedby="pref-body-count" aria-invalid={tooLong || undefined}
          placeholder="Answer in Slovak, even when I write in English." className="max-h-64 text-sm" data-testid="ai-pref-body-input" />
        <BudgetMeter chars={total} limit={L.alwaysChars} label="All your preferences that are on" />
        {overTotal && <p className="text-xs text-destructive" role="alert">Over the limit: shorten this one, or turn another preference off.</p>}
      </div>
      <div className="space-y-2">
        <Label id="pref-surfaces">Where</Label>
        <ToggleGroup type="multiple" variant="outline" size="sm" value={surfaces} onValueChange={(v) => setSurfaces(v as Surface[])} aria-labelledby="pref-surfaces" className="flex-wrap justify-start" data-testid="ai-pref-surfaces-input">
          {PREF_SURFACES.map((s) => <ToggleGroupItem key={s} value={s} className="px-2.5" data-testid={`ai-pref-surface-${s}`}>{SURFACE_LABEL[s]}</ToggleGroupItem>)}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">{surfaces.length ? `Only ${surfaces.map((s) => SURFACE_LABEL[s]).join(', ')}.` : 'None picked: every AI you use.'}</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="pref-expires">Expires <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <div className="flex items-center gap-2">
          <DateTimeInput id="pref-expires" value={expires} onChange={setExpires} data-testid="ai-pref-expires" />
          {expires && <Button type="button" variant="ghost" size="sm" onClick={() => setExpires('')}>Clear</Button>}
        </div>
        <p className="text-xs text-muted-foreground">After this day the AI stops following it. It stays here until you delete it.</p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" disabled={busy || !valid} data-testid="ai-pref-save">{busy && <Loader2 className="animate-spin" />}{editing.kind === 'accept' ? 'Accept' : 'Save'}</Button>
      </DialogFooter>
    </form>
  )
}

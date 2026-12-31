// TES-771: Tasks › AI proposals, one review inbox for what AI work waits for a person to decide:
//   ai_proposal     a change an AI agent proposed (or a schema change the assistant sent here): the field diff, a checkbox
//                   per field (partial approve), Edit (change a text value before approving), Apply or Reject
//   ai_call         a call an agent's run holds ("Ask a person first", the fixed floor): Approve (with a comment) or Reject
//   tool_call       an MCP agent's call its policy holds (the card of Tasks › Requests)
//   ai_instruction  an instruction or a personal preference (memory) an agent proposed: Accept (with edits) or Reject
// Items are grouped by the run they come from (else the document, else their kind). Keyboard triage: J and K move the
// focus, A approves, R rejects, E edits, X selects; the selection is approved or rejected together (BulkDecide, with its
// dry run first). A rejection takes a reason the agent reads, and offers it as a proposed instruction for the agent.
// The tab value is `review`; `agents` (the tab's name before) opens it too.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, BookOpenCheck, Check, Clock, FileDiff, FilePlus2, Hand, ListTree, Loader2, Pencil, Shapes, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { tasksApi, taskKeys, type DecideExtra, type Task } from '@/lib/tasks'
import type { CallPreview as CallPreviewData } from '@/lib/agent'
import { docPath } from '@/lib/links'
import { holdReason, type ReadBefore } from '@/lib/ai-agents'
import type { Change, SchemaCard } from '@/lib/assistant'
import { useShortcut } from '@/lib/hooks'
import { qk, useDocInfo } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FieldChangeList, editableChange, sameAsProposed, type DiffRefs } from '@/components/app/FieldDiff'
import { ShortcutKeys } from '@/components/app/ShortcutKeys'
import { fieldAt, isObj, namedType } from '@/lib/schema'
import { hasDocumentVisibility, inheritsVisibility, isPrivateDocument } from '@/lib/forms'
import type { SchemaDef } from '@/lib/types'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SchemaChangeBody } from '@/components/assistant/SchemaProposalCard'
import { ApprovalBadge, ApprovalCard, ApprovalProgress, ApprovalQueue, CallArgs, HIDDEN_ARGS } from '@/components/agent/ApprovalQueue'
import { HeldCallCard, LIMITED_APPROVER } from '@/components/agent/ApprovalRequests'
import { CallPreview, EffectBadges, callHeadline } from '@/components/agent/CallPreview'
import { BulkDecideButtons } from './BulkDecide'
import { matchesSearch, useTaskTabView } from './TaskTabHeader'

/** The kinds the inbox shows. */
export const REVIEW_KINDS = ['ai_proposal', 'ai_call', 'tool_call', 'ai_instruction'] as const

type RunRef = { id: string; status: string; task?: string } | null
type AgentRef = { id: string; slug: string; name: string } | null
interface CallDetails {
  approvalId: string; runId: string; agent: AgentRef; tool: string; reason: string; /** TES-935 */ because?: ReadBefore | null; dataset: string
  args: Record<string, unknown> | null; expiresAt: string; decidedBy: string | null; comment: string | null; runStatus: string | null; hidden?: boolean; run?: RunRef; /** TES-933 */ preview?: CallPreviewData
}
interface Decision { reason?: string; appliedPaths?: string[]; skippedPaths?: string[]; editedPaths?: string[]; instructionId?: string; /** TES-931: closed without a person */ replacedBy?: string; reverted?: true }
interface ProposalDetails {
  proposalId: string; runId: string | null; expiresAt: string | null; run?: RunRef; agent?: AgentRef; refs?: DiffRefs; decision?: Decision | null
  view: { type?: string; typeTitle?: string; title?: string; summary?: string; created?: boolean; changes?: Change[]; kind?: 'schema'; schema?: SchemaCard }
}
interface InstructionDetails {
  instructionId: string; level: string; memory: boolean; levelLabel: string; dataset: string | null; agent: AgentRef
  slug: string; title: string; body: string; activation: string; reason: string | null; via: string | null; runId: string | null; expiresAt: string | null
}
const det = <T,>(t: Task) => t.details as unknown as T

/**
 * A proposal's draft in the inbox: the fields the person unticked and the values they edited (text as a string;
 * TES-843: references and images as their value, with the titles and thumbnails of what they picked in `picked`).
 */
interface Draft { skipped: ReadonlySet<string>; values: Readonly<Record<string, unknown>>; picked?: DiffRefs; editing: boolean }
const EMPTY: Draft = { skipped: new Set(), values: {}, editing: false }
const textOf = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback)

/** The agent a task comes from (learn offers the reason to it). */
const agentOf = (t: Task): AgentRef => (t.kind === 'ai_call' ? det<CallDetails>(t).agent : t.kind === 'ai_proposal' ? det<ProposalDetails>(t).agent ?? null : null)

// ------------------------------------------------------------------------------------------------ grouping

interface Group { key: string; label: string; sub?: string; runId?: string; items: Task[] }
function groupKey(t: Task): Omit<Group, 'items'> {
  const run = (t.details as { run?: RunRef }).run
  if (run) {
    const agent = agentOf(t)?.name ?? t.requestedBy?.label ?? 'An agent'
    return { key: `run:${run.id}`, label: `Run of ${agent}`, sub: run.task, runId: run.id }
  }
  if (t.document) return { key: `doc:${t.document.dataset}:${t.document.id}`, label: t.document.title || t.document.id }
  if (t.kind === 'ai_instruction') return { key: 'instructions', label: 'Instructions and memory' }
  if (t.kind === 'ai_proposal') return { key: 'schema', label: 'Schema changes' }
  return { key: `kind:${t.kind}`, label: t.kind === 'tool_call' ? 'Agent requests' : 'Held calls' }
}
/** Groups, newest activity first; inside a group, in the order the agent worked. */
export function groupTasks(tasks: Task[]): Group[] {
  const m = new Map<string, Group>()
  for (const t of tasks) {
    const g = groupKey(t)
    const e = m.get(g.key) ?? { ...g, items: [] }
    e.items.push(t)
    m.set(g.key, e)
  }
  const newest = (g: Group) => g.items.reduce((x, t) => (t.createdAt > x ? t.createdAt : x), '')
  return [...m.values()].map((g) => ({ ...g, items: [...g.items].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) })).sort((a, b) => newest(b).localeCompare(newest(a)))
}

// ------------------------------------------------------------------------------------------------ the inbox

type Ask = { task: Task; decision: 'approve' | 'reject' }

export function ReviewInbox() {
  const p = useProject()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const q = useQuery({ queryKey: [...taskKeys.all(p.pid), 'review', filter], queryFn: () => tasksApi(p.pid).list({ kind: [...REVIEW_KINDS], status: filter, limit: 500 }), refetchInterval: 15_000 })
  const view = useTaskTabView()
  const shown = useMemo(() => (q.data?.tasks ?? []).filter((t) => matchesSearch(view.q, t.title, t.summary, t.requestedBy?.label, t.document?.title, (t.details as { tool?: string }).tool,
    (t.details as { run?: RunRef }).run?.task)), [q.data, view.q])
  const groups = useMemo(() => groupTasks(shown), [shown])
  const order = useMemo(() => groups.flatMap((g) => g.items), [groups])

  const [busy, setBusy] = useState<string | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draftOf = (id: string) => drafts[id] ?? EMPTY
  const patchDraft = (id: string, f: (d: Draft) => Draft) => setDrafts((all) => ({ ...all, [id]: f(all[id] ?? EMPTY) }))
  const [focused, setFocused] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const decidable = order.filter((t) => t.canDecide && t.status === 'open')
  const chosen = decidable.filter((t) => selected.has(t.id))
  const focus = order.find((t) => t.id === focused) ?? null

  // The focus follows the list: the first item at first, the next one when the focused item is decided.
  const prevOrder = useRef<string[]>([])
  useEffect(() => {
    const ids = order.map((t) => t.id)
    if (!ids.length) { setFocused(null); prevOrder.current = ids; return }
    if (!focused || !ids.includes(focused)) {
      const was = prevOrder.current.indexOf(focused ?? '')
      const next = was >= 0 ? prevOrder.current.slice(was + 1).find((id) => ids.includes(id)) ?? ids[Math.min(was, ids.length - 1)] : ids[0]
      setFocused(next ?? ids[0])
    }
    prevOrder.current = ids
  }, [order, focused])
  useEffect(() => { if (focused) document.querySelector(`[data-review-item="${CSS.escape(focused)}"]`)?.scrollIntoView({ block: 'nearest' }) }, [focused])

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: taskKeys.all(p.pid) })
    void qc.invalidateQueries({ queryKey: ['ai-runs', p.pid] })
    void qc.invalidateQueries({ queryKey: ['docs', p.pid] })
    void qc.invalidateQueries({ queryKey: ['agent-approvals', p.pid] })
  }
  const decide = async (t: Task, decision: 'approve' | 'reject', extra: DecideExtra = {}) => {
    setBusy(t.id + decision)
    try {
      const res = await tasksApi(p.pid).decide(t.id, decision, extra)
      const learned = (res.details as { instructionId?: string; decision?: Decision | null }).instructionId ?? (res.details as { decision?: Decision | null }).decision?.instructionId
      const schema = t.kind === 'ai_proposal' && det<ProposalDetails>(t).view?.kind === 'schema'
      toast.success(schema && decision === 'approve' ? 'Schema updated' : DONE[t.kind][decision], learned ? { description: 'The reason waits as a proposed instruction for the agent.' } : undefined)
      if (schema && decision === 'approve') void qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      setAsk(null)
      setDrafts(({ [t.id]: _gone, ...rest }) => rest)
      setSelected((s) => { const n = new Set(s); n.delete(t.id); return n })
      refresh()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  /** Approve: a proposal with its ticked fields and edits, an instruction with its edits; a held call asks for a comment first. */
  const approve = (t: Task) => {
    if (!t.canDecide || t.status !== 'open' || busy) return
    if (t.kind === 'ai_call' || t.kind === 'tool_call') { setAsk({ task: t, decision: 'approve' }); return }
    if (t.kind === 'ai_instruction') {
      const d = draftOf(t.id), i = det<InstructionDetails>(t)
      const values = Object.fromEntries(Object.entries(d.values).filter(([k, v]) => v !== (k === 'title' ? i.title : k === 'body' ? i.body : undefined)))
      void decide(t, 'approve', Object.keys(values).length ? { values } : {})
      return
    }
    const v = det<ProposalDetails>(t).view ?? {}
    if (v.kind === 'schema') { void decide(t, 'approve', v.schema?.forceRequired ? { input: { force: true } } : {}); return }
    const sel = proposalSelection(t, draftOf(t.id))
    if (!sel) { toast.error('Tick at least one field to apply, or reject the proposal'); return }
    void decide(t, 'approve', sel)
  }
  const reject = (t: Task) => { if (t.canDecide && t.status === 'open' && !busy) setAsk({ task: t, decision: 'reject' }) }
  const edit = (t: Task) => {
    if (!t.canDecide || t.status !== 'open') return
    if (t.kind === 'ai_proposal' && det<ProposalDetails>(t).view?.kind !== 'schema' && (det<ProposalDetails>(t).view?.changes ?? []).some(editableChange)) patchDraft(t.id, (d) => ({ ...d, editing: !d.editing }))
    if (t.kind === 'ai_instruction') patchDraft(t.id, (d) => ({ ...d, editing: !d.editing }))
  }
  const move = (by: number) => {
    if (!order.length) return
    const i = order.findIndex((t) => t.id === focused)
    setFocused(order[Math.max(0, Math.min(order.length - 1, (i < 0 ? 0 : i + by)))].id)
  }
  const toggle = (id: string, on?: boolean) => setSelected((s) => { const n = new Set(s); if (on ?? !n.has(id)) n.add(id); else n.delete(id); return n })
  const keys = !ask && order.length > 0
  useShortcut('list.next', (e) => { e.preventDefault(); move(1) }, keys)
  useShortcut('list.prev', (e) => { e.preventDefault(); move(-1) }, keys)
  useShortcut('list.select', (e) => { if (focus?.canDecide && focus.status === 'open') { e.preventDefault(); toggle(focus.id) } }, keys)
  useShortcut('review.approve', (e) => { if (focus) { e.preventDefault(); approve(focus) } }, keys)
  useShortcut('review.reject', (e) => { if (focus) { e.preventDefault(); reject(focus) } }, keys)
  useShortcut('review.edit', (e) => { if (focus) { e.preventDefault(); edit(focus) } }, keys)

  const item = (t: Task) => {
    const common = { t, busy, focused: t.id === focused, onFocus: () => setFocused(t.id), selected: selected.has(t.id), onSelect: (on: boolean) => toggle(t.id, on), onApprove: () => approve(t), onReject: () => reject(t) }
    if (t.kind === 'ai_proposal') return <ProposalItem {...common} draft={draftOf(t.id)} onDraft={(f) => patchDraft(t.id, f)} />
    if (t.kind === 'ai_instruction') return <InstructionItem {...common} draft={draftOf(t.id)} onDraft={(f) => patchDraft(t.id, f)} />
    if (t.kind === 'ai_call') return <CallItem {...common} />
    return <RequestItem {...common} />
  }

  return (
    <>
      <ApprovalQueue testId="agent-run-tasks" filter={filter} waiting="open" onFilter={(f) => { setFilter(f); setSelected(new Set()) }}
        intro="What AI agents wait for you to decide: changes they propose, calls they may not make alone, and instructions they want remembered. Nothing here happens until a person decides."
        error={q.error} onRetry={() => q.refetch()} loading={q.isLoading} count={shown.length}
        header={{ id: 'tasks-review', view, noun: 'item', total: q.data?.tasks.length ?? 0, onRefresh: () => { void q.refetch() }, fetching: q.isFetching, placeholder: 'Search agent, document, run, tool…',
          selection: { count: chosen.length, total: decidable.length, onSelectAll: () => setSelected(new Set(decidable.map((t) => t.id))), onClear: () => setSelected(new Set()), testId: 'review-selection',
            actions: <BulkDecideButtons tasks={chosen} onDone={() => { setSelected(new Set()); refresh() }} /> } }}
        hint={shown.length > 0 && <KeyHint />}
        empty={{ icon: BookOpenCheck, waiting: 'Nothing needs you', all: 'Nothing yet', testId: 'agent-run-tasks-empty', text: 'When an AI agent proposes a change, holds a call for a person, or proposes an instruction to remember, it waits here until you decide.' }}>
        {groups.map((g) => {
          const open = g.items.filter((t) => t.canDecide && t.status === 'open')
          const all = open.length > 0 && open.every((t) => selected.has(t.id))
          return (
            <li key={g.key} className="space-y-2" data-testid="review-group" data-group={g.key}>
              <div className="flex min-w-0 items-center gap-2 pt-1">
                {open.length > 1 && <Checkbox checked={all ? true : open.some((t) => selected.has(t.id)) ? 'indeterminate' : false} onCheckedChange={(v) => setSelected((s) => { const n = new Set(s); for (const t of open) if (v === true) n.add(t.id); else n.delete(t.id); return n })}
                  aria-label={`Select the ${open.length} items of ${g.label}`} data-testid="review-group-select" />}
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-medium">{g.label}<span className="ml-2 font-normal text-muted-foreground tabular-nums">{g.items.length}</span></h3>
                  {g.sub && <p className="truncate text-xs text-muted-foreground" title={g.sub}>{g.sub}</p>}
                </div>
                {g.runId && <RunLink runId={g.runId} />}
              </div>
              <ul className="space-y-2">{g.items.map((t) => <li key={t.id}>{item(t)}</li>)}</ul>
            </li>
          )
        })}
      </ApprovalQueue>
      <DecideDialog ask={ask} busy={!!busy} onClose={() => setAsk(null)} onDecide={(extra) => ask && void decide(ask.task, ask.decision, extra)} />
    </>
  )
}

const DONE: Record<Task['kind'], { approve: string; reject: string }> = {
  ai_proposal: { approve: 'Applied to the draft', reject: 'Proposal rejected' },
  ai_call: { approve: 'Approved: the run goes on', reject: 'Rejected: the run goes on without it' },
  tool_call: { approve: 'Approved: the call ran', reject: 'Request rejected' },
  ai_instruction: { approve: 'Instruction accepted', reject: 'Proposed instruction rejected' },
  draft_review: { approve: 'Kept in the draft', reject: 'The change was undone' }, automation_step: { approve: 'Approved', reject: 'Rejected' }, schedule_failed: { approve: '', reject: 'Schedule cancelled' }, publish_waiting: { approve: '', reject: 'Plan cancelled' }, publish_review: { approve: 'Approved', reject: 'Not approved' },
}

/**
 * TES-843: the document types a reference field of the proposal may point to (its `to`, or its array's members'), for
 * the document picker of edit before approve; undefined when the schema does not say (the picker then offers the types
 * the proposal refers to).
 */
function refTypesOf(schema: SchemaDef | undefined, type: string | undefined, path: string): string[] | undefined {
  const field = fieldAt(schema, type, path)
  const to = field?.to ?? field?.of?.flatMap((m) => m.to ?? [])
  return to?.length ? to.map((t) => t.type) : undefined
}

/** The fields to apply and the edited values of a proposal; null when no field is ticked. */
function proposalSelection(t: Task, d: Draft): DecideExtra | null {
  const changes = det<ProposalDetails>(t).view?.changes ?? []
  const all = changes.map((c) => c.path)
  const kept = all.filter((k) => !d.skipped.has(k))
  if (!kept.length) return null
  const values: Record<string, unknown> = {}
  for (const c of changes) {
    const v = d.values[c.path]
    if (v === undefined || !kept.includes(c.path) || sameAsProposed(v, c.after)) continue
    values[c.path] = typeof c.after === 'number' && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v
  }
  return { ...(kept.length < all.length ? { fields: kept } : {}), ...(Object.keys(values).length ? { values } : {}) }
}

function KeyHint() {
  const k = (id: Parameters<typeof ShortcutKeys>[0]['id'], label: string) => <span className="inline-flex items-center gap-1"><ShortcutKeys id={id} capClassName="h-4 min-w-4 text-[10px]" />{label}</span>
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" data-testid="review-keys">
      <span className="inline-flex items-center gap-1"><ShortcutKeys id="list.next" capClassName="h-4 min-w-4 text-[10px]" /><ShortcutKeys id="list.prev" capClassName="h-4 min-w-4 text-[10px]" />move</span>
      {k('review.approve', 'approve')}{k('review.reject', 'reject')}{k('review.edit', 'edit')}{k('list.select', 'select')}
    </p>
  )
}

function RunLink({ runId }: { runId: string | null }) {
  const p = useProject()
  if (!runId || !p.moduleOn('ai')) return null
  return <Link to={p.to('settings', 'ai', 'calls', runId)} className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" data-testid="task-run-link"><ListTree className="size-3" aria-hidden />Its run</Link>
}

// ------------------------------------------------------------------------------------------------ the items

interface ItemProps { t: Task; busy: string | null; focused: boolean; onFocus: () => void; selected: boolean; onSelect: (on: boolean) => void; onApprove: () => void; onReject: () => void }

/** The frame of an item: the focus ring, the checkbox for the bulk bar, the card. */
function Item({ t, focused, onFocus, selected, onSelect, children }: Pick<ItemProps, 't' | 'focused' | 'onFocus' | 'selected' | 'onSelect'> & { children: ReactNode }) {
  const can = t.canDecide && t.status === 'open'
  return (
    <div className={cn('flex items-start gap-2 rounded-lg', focused && 'ring-2 ring-ring/60 ring-offset-2 ring-offset-background')} data-review-item={t.id} data-focused={focused || undefined}
      aria-current={focused || undefined} onPointerDown={onFocus} onFocusCapture={onFocus}>
      <div className="w-4 shrink-0 pt-4">{can && <Checkbox checked={selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Select ${t.title}`} data-testid="review-select" />}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function Buttons({ t, busy, onApprove, onReject, approve = 'Approve', reject = 'Reject', cannot, testIds }: Pick<ItemProps, 't' | 'busy' | 'onApprove' | 'onReject'> & { approve?: string; reject?: string; /** Why this person may not decide it, when it is not a missing permission */ cannot?: string; testIds: { approve: string; reject: string } }) {
  if (t.status !== 'open') return null
  if (!t.canDecide) return <p className="shrink-0 text-xs text-muted-foreground sm:max-w-44 sm:text-right">{cannot ?? <>You cannot decide it: it needs the permission it uses{t.kind === 'ai_instruction' ? ', as a person signed in' : ''}.</>}</p>
  // TES-771: an approval rule covers it: the approvals so far, and why the caller may not add one.
  const a = t.approval
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
      {a && <ApprovalProgress a={a} />}
      <Button size="sm" variant="outline" disabled={!!busy} onClick={onReject} data-testid={testIds.reject} aria-keyshortcuts="R">{busy === t.id + 'reject' ? <Loader2 className="animate-spin" /> : <X />}{reject}</Button>
      <Button size="sm" disabled={!!busy || (!!a && !a.mayApprove)} onClick={onApprove} data-testid={testIds.approve} aria-keyshortcuts="A">{busy === t.id + 'approve' ? <Loader2 className="animate-spin" /> : <Check />}{approve}</Button>
    </div>
  )
}

function Meta({ children }: { children: ReactNode }) {
  return <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">{children}</p>
}
const Expires = ({ at }: { at: string | null | undefined }) => (at ? <span className="inline-flex items-center gap-1"><Clock className="size-3" aria-hidden />expires <TimeAgo date={at} /></span> : null)

/** What was decided: the reason of a rejection, the fields applied and edited. */
function DecisionLine({ t, d }: { t: Task; d?: Decision | null }) {
  if (t.status === 'open' || !d) return null
  const parts = [
    d.appliedPaths && d.skippedPaths?.length ? `${d.appliedPaths.length} of ${d.appliedPaths.length + d.skippedPaths.length} fields applied` : null,
    d.editedPaths?.length ? `${d.editedPaths.length} edited by the reviewer` : null,
  ].filter(Boolean)
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground" data-testid="review-decision">
      {parts.length > 0 && <p>{parts.join(' · ')}</p>}
      {d.replacedBy && <p>A newer proposal for the same document replaced this one.</p>}
      {d.reverted && <p>The run was reverted, so this closed by itself.</p>}
      {d.reason && <p>Reason: “{d.reason}”</p>}
      {d.instructionId && <p>Offered to the agent as a proposed instruction.</p>}
    </div>
  )
}

/**
 * TES-1011: is the document a proposal changes private? Its type says so, or the document itself where each one chooses
 * (read only then, while the fields are edited). A new page takes it from the parent page the proposal gives it.
 */
function useProposalPrivate(t: Task, v: Partial<ProposalDetails['view']>, editing: boolean): boolean {
  const p = useProject()
  const type = namedType(p.schema, v.type ?? '')
  const parent = v.created && inheritsVisibility(type) ? v.changes?.find((c) => c.path === 'parent')?.after : undefined
  const id = v.created ? (isObj(parent) && typeof parent._ref === 'string' ? parent._ref : '') : t.document?.id ?? ''
  const info = useDocInfo(p.papi, p.pid, t.document?.dataset ?? p.ds, id, editing && !!id && hasDocumentVisibility(type))
  return isPrivateDocument(type, (info.data?.draft ?? info.data?.published) as Record<string, unknown> | null | undefined)
}

function ProposalItem({ draft, onDraft, ...props }: ItemProps & { draft: Draft; onDraft: (f: (d: Draft) => Draft) => void }) {
  const { t, busy } = props
  const p = useProject()
  const d = det<ProposalDetails>(t)
  const v = d.view ?? {}
  const changes = v.changes ?? []
  const Icon = v.kind === 'schema' ? Shapes : v.created ? FilePlus2 : FileDiff
  const open = t.status === 'open' && t.canDecide
  const kept = changes.filter((c) => !draft.skipped.has(c.path)).length
  const editable = open && v.kind !== 'schema' && changes.some(editableChange)
  const isPrivate = useProposalPrivate(t, v, editable && draft.editing)
  const label = v.kind === 'schema' ? (v.schema?.forceRequired ? 'Apply anyway' : 'Apply') : kept < changes.length ? `Apply ${kept} of ${changes.length}` : 'Apply to draft'
  return (
    <Item {...props}>
      <ApprovalCard icon={Icon} data-testid="ai-proposal-task" data-id={t.id} data-status={t.status} aria-label={t.title}
        header={<>
          {t.document?.type && !v.created && v.kind !== 'schema' ? <Link to={docPath(p.to, t.document.type, t.document.id)} className="min-w-0 truncate text-sm font-medium hover:underline">{t.title}</Link> : <span className="min-w-0 truncate text-sm font-medium">{t.title}</span>}
          {v.type && <Badge variant="secondary" className="h-5 text-[11px] font-normal">{v.kind === 'schema' ? 'Schema change' : v.created ? `New ${v.typeTitle ?? v.type}` : v.typeTitle ?? v.type}</Badge>}
          {t.status !== 'open' && <ApprovalBadge status={t.status} />}{/* TES-771: an open item needs no "Waiting" chip */}
        </>}
        actions={<div className="flex shrink-0 flex-col items-end gap-2">
          <Buttons {...props} approve={label} testIds={{ approve: 'ai-proposal-apply', reject: 'ai-proposal-reject' }} />
          {editable && <Button size="sm" variant="ghost" className="h-7" onClick={() => onDraft((x) => ({ ...x, editing: !x.editing }))} aria-pressed={draft.editing} aria-keyshortcuts="E" data-testid="ai-proposal-edit"><Pencil />{draft.editing ? 'Done editing' : 'Edit'}</Button>}
        </div>}>
        {t.summary && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.summary}</p>}
        <Meta>
          <span>Proposed by {t.requestedBy?.label ?? 'an agent'}</span>
          <TimeAgo date={t.createdAt} />
          {t.status === 'open' && <Expires at={d.expiresAt} />}
        </Meta>
        <DecisionLine t={t} d={d.decision} />
        {v.kind === 'schema' && v.schema ? <div className="pt-1"><SchemaChangeBody card={v.schema} /></div> : changes.length > 0 && (
          <div className="pt-1" data-testid="ai-proposal-changes">
            <FieldChangeList idPrefix={`review-${t.id}`} refs={d.refs} max={30}
              changes={changes.map((c) => ({ key: c.path, label: c.label || c.path, path: c.label && c.label !== c.path ? c.path : undefined, before: c.before, after: c.after, refTypes: refTypesOf(p.schema, v.type, c.path), field: c.path.includes('[') ? undefined : fieldAt(p.schema, v.type, c.path) }))}
              selection={open && changes.length > 1 ? { skipped: draft.skipped, disabled: !!busy, toggle: (k, on) => onDraft((x) => { const s = new Set(x.skipped); if (on) s.delete(k); else s.add(k); return { ...x, skipped: s } }) } : undefined}
              notApplied={!open && d.decision?.skippedPaths ? new Set(d.decision.skippedPaths) : null} edited={!open && d.decision?.editedPaths ? new Set(d.decision.editedPaths) : null}
              editing={open ? { open: draft.editing, values: draft.values, picked: draft.picked, disabled: !!busy, private: isPrivate, set: (k, val, picked) => onDraft((x) => { const { [k]: _old, ...rest } = x.values; return { ...x, values: val === undefined ? rest : { ...rest, [k]: val }, picked: picked ? { ...x.picked, ...picked } : x.picked } }) } : undefined} />
          </div>
        )}
      </ApprovalCard>
    </Item>
  )
}

function CallItem(props: ItemProps) {
  const p = useProject()
  const { t } = props
  const d = det<CallDetails>(t)
  const question = d.reason === 'escalation' // TES-773: the agent asks the person something
  return (
    <Item {...props}>
      <ApprovalCard icon={Hand} data-testid="ai-call-task" data-id={t.id} data-status={t.status} data-tool={d.tool} aria-label={t.title}
        header={<><span className="min-w-0 text-sm font-medium break-words" data-testid="approval-headline">{question ? `${d.agent?.name ?? 'An agent'} asks you a question` : callHeadline(d.preview, d.tool)}</span>{d.preview && <EffectBadges preview={d.preview} />}{t.status !== 'open' && <ApprovalBadge status={t.status} />}</>}
        actions={<Buttons {...props} cannot={p.limited && !t.canDecide ? LIMITED_APPROVER : undefined} testIds={{ approve: 'ai-call-approve', reject: 'ai-call-reject' }} />}>
        <p className="text-xs text-foreground/80" data-testid="ai-call-reason">{holdReason(d.reason, d.because)}.</p>
        {d.preview ? <CallPreview preview={d.preview} to={p.to} dataset={p.ds} /> : t.summary && <p className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]', question ? 'text-sm' : 'text-xs text-muted-foreground')}>{t.summary}</p>}
        <Meta>
          {!question && <span>{d.agent?.name ?? 'An agent'}</span>}
          <span className="font-mono">{d.dataset}</span>
          <TimeAgo date={t.createdAt} />
          {t.status === 'open' && <Expires at={d.expiresAt} />}
        </Meta>
        {t.status !== 'open' && d.comment && <p className="text-xs text-muted-foreground">{t.status === 'rejected' ? 'Reason' : 'Comment'}: “{d.comment}”</p>}
        {d.hidden || !d.args ? <p className="text-xs text-muted-foreground">{HIDDEN_ARGS}</p> : <CallArgs label="The whole call" values={[d.args]} testId="ai-call-args" toggleTestId="ai-call-args-toggle" />}
      </ApprovalCard>
    </Item>
  )
}

/** An MCP agent's held call: the card of Tasks › Requests. */
function RequestItem(props: ItemProps) {
  const p = useProject()
  const { t, busy } = props
  return (
    <Item {...props}>
      <HeldCallCard t={t} busy={busy} to={p.to} dataset={p.ds} limited={p.limited} onDecide={(v) => (v === 'approve' ? props.onApprove() : props.onReject())} />
    </Item>
  )
}

function InstructionItem({ draft, onDraft, ...props }: ItemProps & { draft: Draft; onDraft: (f: (d: Draft) => Draft) => void }) {
  const { t, busy } = props
  const d = det<InstructionDetails>(t)
  const open = t.status === 'open' && t.canDecide
  const set = (k: 'title' | 'body', v: string) => onDraft((x) => ({ ...x, values: { ...x.values, [k]: v } }))
  return (
    <Item {...props}>
      <ApprovalCard icon={d.memory ? Bot : BookOpenCheck} data-testid="ai-instruction-task" data-id={t.id} data-status={t.status} aria-label={t.title}
        header={<>
          <span className="min-w-0 truncate text-sm font-medium">{textOf(draft.values.title, t.title)}</span>
          <Badge variant="secondary" className="h-5 text-[11px] font-normal">{d.memory ? 'Your preference' : d.agent ? `For ${d.agent.name}` : d.level === 'dataset' ? `Dataset ${d.dataset}` : 'Project instruction'}</Badge>
          {t.status !== 'open' && <ApprovalBadge status={t.status} />}{/* TES-771: an open item needs no "Waiting" chip */}
        </>}
        actions={<div className="flex shrink-0 flex-col items-end gap-2">
          <Buttons {...props} approve="Accept" testIds={{ approve: 'ai-instruction-accept', reject: 'ai-instruction-reject' }} />
          {open && <Button size="sm" variant="ghost" className="h-7" onClick={() => onDraft((x) => ({ ...x, editing: !x.editing }))} aria-pressed={draft.editing} aria-keyshortcuts="E" data-testid="ai-instruction-edit"><Pencil />{draft.editing ? 'Done editing' : 'Edit'}</Button>}
        </div>}>
        <p className="text-xs text-muted-foreground">{t.summary}</p>
        <Meta>
          <span>Proposed by {t.requestedBy?.label ?? 'an agent'}</span>
          <TimeAgo date={t.createdAt} />
          {t.status === 'open' && <Expires at={d.expiresAt} />}
        </Meta>
        {d.reason && <p className="text-xs text-foreground/80">Why: {d.reason}</p>}
        {open && draft.editing ? (
          <div className="grid gap-2 pt-1">
            <div className="grid gap-1"><Label htmlFor={`instr-title-${t.id}`} className="text-xs">Title</Label>
              <Input id={`instr-title-${t.id}`} value={textOf(draft.values.title, d.title)} onChange={(e) => set('title', e.target.value)} disabled={!!busy} maxLength={80} className="h-8 text-sm" data-testid="ai-instruction-title" /></div>
            <div className="grid gap-1"><Label htmlFor={`instr-body-${t.id}`} className="text-xs">Instruction</Label>
              <Textarea id={`instr-body-${t.id}`} value={textOf(draft.values.body, d.body)} onChange={(e) => set('body', e.target.value)} disabled={!!busy} rows={4} className="text-sm" data-testid="ai-instruction-body" /></div>
          </div>
        ) : <p className="rounded-md border bg-muted/20 p-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="ai-instruction-text">{textOf(draft.values.body, d.body)}</p>}
      </ApprovalCard>
    </Item>
  )
}

// ------------------------------------------------------------------------------------------------ the decide dialog

/**
 * Approve a held call (with an optional comment), or reject any item with a reason. For an AI agent's work the reason
 * can be offered to the agent as a proposed instruction (an admin accepts it here before it applies).
 */
function DecideDialog({ ask, busy, onClose, onDecide }: { ask: Ask | null; busy: boolean; onClose: () => void; onDecide: (extra: DecideExtra) => void }) {
  const [comment, setComment] = useState('')
  const [learn, setLearn] = useState(false)
  const t = ask?.task
  const approve = ask?.decision === 'approve'
  const agent = t ? agentOf(t) : null
  const canLearn = !approve && (t?.kind === 'ai_call' || t?.kind === 'ai_proposal')
  const close = () => { onClose(); setComment(''); setLearn(false) }
  // TES-773: an agent's question to a person (escalate_to_person) is answered with the comment.
  const question = t?.kind === 'ai_call' && det<CallDetails>(t).reason === 'escalation'
  // TES-933: a held call is named by what it does, in the card's words.
  const call = t?.kind === 'ai_call' || t?.kind === 'tool_call' ? callHeadline(det<CallDetails>(t).preview, det<CallDetails>(t).tool) : null
  const describe = !t ? '' : question
    ? (approve ? `${agent?.name ?? 'The agent'} gets your answer and goes on.` : `${agent?.name ?? 'The agent'} is told nobody answers and goes on without it.`)
    : approve
    ? (t.kind === 'ai_call' ? `${agent?.name ?? 'The agent'} runs exactly these arguments once, as its next step, with its own credential. You need the same permission yourself.`
      : 'The call runs now with the agent\'s permissions. You need the same permission yourself.')
    : t.kind === 'ai_call' ? `${agent?.name ?? 'The agent'} is told the call was rejected, with your reason, and goes on without it.`
    : t.kind === 'ai_proposal' ? 'Nothing is written. The agent\'s run keeps your reason.'
    : t.kind === 'ai_instruction' ? 'The proposed instruction is deleted. The activity log keeps your reason.'
    : 'The call is refused. The agent sees your reason with the request.'
  return (
    <Dialog open={!!ask} onOpenChange={(o) => { if (!o && !busy) close() }}>
      <DialogContent className="sm:max-w-md" data-testid="ai-call-decide-dialog">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{question ? (approve ? `Answer ${agent?.name ?? 'the agent'}` : `Decline to answer ${agent?.name ?? 'the agent'}?`) : call ? `${approve ? 'Approve' : 'Reject'}: ${call}?` : approve ? `Approve ${t?.title}?` : `Reject ${t?.title}?`}</DialogTitle>
          <DialogDescription>{describe}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="ai-call-comment">{question && approve ? 'Answer' : approve ? 'Comment' : 'Reason'} <span className="font-normal text-muted-foreground">(optional{canLearn && learn ? ', needed to offer it' : ''})</span></Label>
          <Textarea id="ai-call-comment" rows={3} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={approve ? 'Why it is fine' : 'Why not, so the agent can do better'} data-testid="ai-call-comment" />
        </div>
        {canLearn && (
          <div className="flex items-start gap-2">
            <Checkbox id="review-learn" checked={learn} onCheckedChange={(v) => setLearn(v === true)} className="mt-0.5" data-testid="review-learn" />
            <Label htmlFor="review-learn" className="block text-sm font-normal leading-snug">
              Suggest this reason as an instruction for {agent?.name ?? 'the project\'s AI'}
              <span className="block text-xs text-muted-foreground">It waits as a proposed instruction until a project admin accepts it.</span>
            </Label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
          <Button variant={approve ? 'default' : 'destructive'} disabled={busy || (learn && canLearn && !comment.trim()) || (question && approve && !comment.trim())} data-testid="ai-call-decide-confirm"
            onClick={() => { onDecide({ ...(comment.trim() ? { comment: comment.trim() } : {}), ...(learn && canLearn ? { learn: true } : {}) }); setComment(''); setLearn(false) }}>
            {busy ? <Loader2 className="animate-spin" /> : approve ? <Check /> : <X />}{question ? (approve ? 'Send answer' : 'Decline') : approve ? 'Approve' : 'Reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

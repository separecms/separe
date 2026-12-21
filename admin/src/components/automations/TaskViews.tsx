// TES-281 (0.10): approval tasks in the Studio. An `approval` step creates a task and its run waits; the people in the
// task's assignees (and owners and admins) approve or reject it here, with a comment and the task's own form. Shared by
// the Tasks page, the document editor's task card and the run detail.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleCheck, CircleX, Clock, FileText, Loader2, ShieldCheck, Users, Workflow, X } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { ago, fullDate } from '@/lib/time'
import { baseId } from '@/lib/schema'
import { documentTypes } from '@/lib/schema'
import { display, titleSelectExpr } from '@/lib/preview'
import { TASK_STATUS, automationsApi, invalidateTasks, useAutomations, type AutomationTask, type TaskDecision } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { SchemaFields, type JsonSchema } from './SchemaForm'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { DelegateButton } from '@/components/ai/agents/CustomAgents' // TES-772

export type Decision = TaskDecision['decision']
interface Member { id: string; name?: string; email?: string }
export interface DocRef { _id: string; _type: string; title?: unknown }

/** Type and title of the documents tasks are about, so they can link to the editor. */
export function useDocRefs(ids: string[]) {
  const p = useProject()
  const uniq = [...new Set(ids.filter(Boolean))].sort()
  const types = documentTypes(p.schema)
  return useQuery({
    queryKey: ['task-docs', p.pid, p.ds, uniq.join(',')], enabled: uniq.length > 0 && p.can('content:read'), staleTime: 60_000, retry: false,
    queryFn: async () => {
      const rows = await p.papi.query<DocRef[]>(p.ds, `*[_id in $ids]{_id, _type, "title": ${titleSelectExpr(types)}}`, { ids: uniq.flatMap((i) => [i, `drafts.${i}`]), lang: p.defaultLocale }, 'raw')
      const out = new Map<string, DocRef>()
      for (const r of rows) { const id = baseId(r._id); if (!out.has(id) || !r._id.startsWith('drafts.')) out.set(id, r) }
      return out
    },
  })
}

const ROLE_LABEL: Record<string, string> = { owner: 'Owners', admin: 'Admins', editor: 'Editors', viewer: 'Viewers' }
export function assigneeText(a: AutomationTask['assignees'] | undefined, members?: Member[]): string {
  const roles = (a?.roles ?? []).map((r) => ROLE_LABEL[r] ?? r)
  const users = (a?.users ?? []).map((u) => { const m = members?.find((x) => x.id === u); return m?.name || m?.email || u })
  const all = [...roles, ...users]
  return all.length ? all.join(', ') : 'Owners and admins'
}
const personName = (id: string | null | undefined, members?: Member[]) => { if (!id) return 'someone'; const m = members?.find((x) => x.id === id); return m?.name || m?.email || id }

export function TaskStatusBadge({ status, className }: { status: AutomationTask['status']; className?: string }) {
  const s = TASK_STATUS[status] ?? TASK_STATUS.open
  return <ToneBadge tone={s.tone} className={cn('font-medium', className)} data-task-status={status}>{s.label}</ToneBadge>
}

/** Due time: "due in 3 days", red once it is past (the engine applies onTimeout then). */
export function DueLabel({ at, className }: { at?: string | null; className?: string }) {
  if (!at) return null
  const overdue = new Date(at).getTime() < Date.now()
  const soon = !overdue && new Date(at).getTime() - Date.now() < 24 * 36e5
  return <span className={cn('inline-flex items-center gap-1', overdue ? 'text-destructive' : soon && 'text-amber-700 dark:text-amber-400', className)} title={fullDate(at)}><Clock className="size-3.5" />{overdue ? `was due ${ago(at)}` : `due ${ago(at)}`}</span>
}

/** One task: what to decide, about which automation and document, who may decide, and the buttons. */
export function TaskCard({ task, doc, automationTitle, members, canDecide, onDecide, highlight, compact }: {
  task: AutomationTask; doc?: DocRef; automationTitle?: string; members?: Member[]; canDecide: boolean
  onDecide: (task: AutomationTask, d: Decision) => void; highlight?: boolean; compact?: boolean
}) {
  const p = useProject()
  const open = task.status === 'open'
  return (
    <li id={`task-${task.id}`} data-task={task.id} data-status={task.status}
      className={cn('rounded-xl border bg-card p-3 sm:p-4', highlight && 'ring-3 ring-primary/40', open ? '' : 'bg-muted/20')}>
      <div className="flex items-start gap-3">
        <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg', open ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'bg-muted text-muted-foreground')}><ShieldCheck className="size-4" /></span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 font-medium break-words">{task.title}</h3>
            {!open && <TaskStatusBadge status={task.status} className="h-5 text-[10px]" />}
          </div>
          {task.description && !compact && <p className="line-clamp-3 text-sm whitespace-pre-line text-muted-foreground">{task.description}</p>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {!compact && (p.can('automations:read')
              ? <Link to={p.to('automations', task.automationId, 'runs', task.runId)} className="inline-flex min-w-0 items-center gap-1 hover:text-foreground hover:underline"><Workflow className="size-3.5 shrink-0" /><span className="truncate">{automationTitle ?? task.automationId}</span></Link>
              : <span className="inline-flex min-w-0 items-center gap-1"><Workflow className="size-3.5 shrink-0" /><span className="truncate">{automationTitle ?? task.automationId}</span></span>)}
            {task.documentId && !compact && (doc
              ? <Link to={p.to('content', doc._type, task.documentId)} className="inline-flex min-w-0 items-center gap-1 hover:text-foreground hover:underline" data-testid="task-document"><FileText className="size-3.5 shrink-0" /><span className="max-w-56 truncate">{display(doc.title, p.defaultLocale) || task.documentId}</span></Link>
              : <span className="inline-flex min-w-0 items-center gap-1 font-mono"><FileText className="size-3.5 shrink-0" /><span className="max-w-56 truncate">{task.documentId}</span></span>)}
            {open && <DueLabel at={task.dueAt} />}
            <span className="inline-flex min-w-0 items-center gap-1" title="Who may decide"><Users className="size-3.5 shrink-0" /><span className="truncate">{assigneeText(task.assignees, members)}</span></span>
          </div>
          {!open && (
            <p className="text-xs text-muted-foreground">
              {task.status === 'approved' || task.status === 'rejected' ? <>{TASK_STATUS[task.status].label} by {personName(task.decidedBy, members)} <TimeAgo date={task.decidedAt} /></> : task.status === 'expired' ? <>Nobody decided before {fullDate(task.dueAt)}</> : <>The run was cancelled</>}
              {task.comment ? <>: <q className="text-foreground">{task.comment}</q></> : null}
            </p>
          )}
        </div>
      </div>
      {open && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {!canDecide && <span className="mr-auto text-xs text-muted-foreground">You are not an assignee of this task.</span>}
          {task.documentId && <DelegateButton documents={[{ id: task.documentId, title: doc ? display(doc.title, p.defaultLocale) || '' : '' }]}
            initialTask={`Prepare the document for this task, so a person can decide it: “${task.title}”.${task.description ? ` ${task.description}` : ''}\n`} />}
          <Button size="sm" variant="outline" disabled={!canDecide} onClick={() => onDecide(task, 'rejected')} data-testid="task-reject"><X />Reject</Button>
          <Button size="sm" disabled={!canDecide} onClick={() => onDecide(task, 'approved')} data-testid="task-approve"><Check />Approve</Button>
        </div>
      )}
    </li>
  )
}

/** Approve or reject: the choice (switchable), a comment and the task's form (literal values, generated from task.form). */
export function DecideDialog({ task, decision, onOpenChange, automationTitle, docTitle }: {
  task: AutomationTask | null; decision: Decision; onOpenChange: (open: boolean) => void; automationTitle?: string; docTitle?: string
}) {
  const p = useProject()
  const qc = useQueryClient()
  const [choice, setChoice] = useState<Decision>(decision)
  const [comment, setComment] = useState('')
  const schema = task?.form && typeof task.form === 'object' && (task.form as JsonSchema).properties ? task.form as JsonSchema : null
  const defaults = useMemo(() => Object.fromEntries(Object.entries(schema?.properties ?? {}).filter(([, s]) => s.default !== undefined).map(([k, s]) => [k, s.default])), [schema])
  const [input, setInput] = useState<Record<string, unknown>>(defaults)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (task) { setChoice(decision); setComment(''); setInput(defaults) } }, [task?.id, decision]) // eslint-disable-line react-hooks/exhaustive-deps
  const missing = choice === 'approved' ? (schema?.required ?? []).filter((k) => input[k] === undefined || input[k] === '') : []
  const submit = async () => {
    if (!task) return
    setBusy(true)
    try {
      const body: TaskDecision = { decision: choice, ...(comment.trim() ? { comment: comment.trim() } : {}), ...(schema && Object.keys(input).length ? { input } : {}) }
      await automationsApi(p.pid).decide(task.id, body)
      toast.success(choice === 'approved' ? 'Approved' : 'Rejected', { description: 'The run continues with your decision.' })
      onOpenChange(false)
    } catch (e) {
      const d = describeError(e)
      toast.error(d.title, { description: d.description })
      if ((e as { status?: number })?.status === 409) onOpenChange(false)
    } finally {
      setBusy(false)
      invalidateTasks(qc, p.pid)
    }
  }
  return (
    <Dialog open={!!task} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="flex max-h-[min(90svh,44rem)] flex-col sm:max-w-lg" data-testid="decide-dialog">
        <DialogHeader>
          <DialogTitle className="break-words">{task?.title}</DialogTitle>
          <DialogDescription>
            {automationTitle ? <>From <strong>{automationTitle}</strong>{docTitle ? <> about <strong>{docTitle}</strong></> : null}. </> : null}
            The automation waits for this decision{task?.dueAt ? <>; {new Date(task.dueAt).getTime() < Date.now() ? 'it was due' : 'it is due'} <TimeAgo date={task.dueAt} /></> : null}.
          </DialogDescription>
        </DialogHeader>
        <form className="min-h-0 flex-1 space-y-4 overflow-y-auto px-0.5 pb-0.5" onSubmit={(e) => { e.preventDefault(); if (!missing.length) void submit() }} id="decide-form">
          {task?.description && <p className="rounded-md border bg-muted/30 p-3 text-sm whitespace-pre-line">{task.description}</p>}
          <div className="space-y-1.5">
            <Label id="decision-label">Decision</Label>
            <ToggleGroup type="single" variant="outline" value={choice} onValueChange={(v) => v && setChoice(v as Decision)} aria-labelledby="decision-label" className="w-full">
              <ToggleGroupItem value="approved" className="flex-1 data-[state=on]:border-emerald-500/50 data-[state=on]:bg-emerald-500/10 data-[state=on]:text-emerald-700 dark:data-[state=on]:text-emerald-300" data-testid="choice-approve"><CircleCheck />Approve</ToggleGroupItem>
              <ToggleGroupItem value="rejected" className="flex-1 data-[state=on]:border-destructive/50 data-[state=on]:bg-destructive/10 data-[state=on]:text-destructive" data-testid="choice-reject"><CircleX />Reject</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {schema && (
            <fieldset className="space-y-3 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">{schema.title ?? 'Details'}</legend>
              {schema.description && <p className="text-xs text-muted-foreground">{schema.description}</p>}
              <SchemaFields schema={schema} value={input} onChange={setInput} ctx={{ idPrefix: `task-${task?.id}`, pathPrefix: 'input', completions: [], literalOnly: true, disabled: busy }} />
            </fieldset>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="decide-comment">Comment <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="decide-comment" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} disabled={busy}
              placeholder={choice === 'rejected' ? 'Why not? The automation and the run log keep it.' : 'Anything the next steps or your team should know'} />
          </div>
          {missing.length > 0 && <p className="text-xs text-muted-foreground" role="status">Answer {missing.map((k) => schema?.properties?.[k]?.title ?? k).join(', ')} to approve.</p>}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button type="submit" form="decide-form" disabled={busy || missing.length > 0} variant={choice === 'rejected' ? 'destructive' : 'default'} data-testid="decide-submit">
            {busy ? <Loader2 className="animate-spin" /> : choice === 'approved' ? <Check /> : <X />}{choice === 'approved' ? 'Approve' : 'Reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The decide dialog with its state, for screens that list tasks. */
export function useDecide() {
  const [state, setState] = useState<{ task: AutomationTask; decision: Decision } | null>(null)
  return { state, open: (task: AutomationTask, decision: Decision) => setState({ task, decision }), close: () => setState(null) }
}

/** Automation titles by id, for task rows (only for people who may read automations; others see the id). */
export function useAutomationTitles(): Map<string, string> {
  const p = useProject()
  const q = useAutomations(p.pid, p.can('automations:read'))
  return useMemo(() => new Map((q.data ?? []).map((a) => [a.id, a.title])), [q.data])
}

export function TaskSection({ title, children }: { title: ReactNode; children: ReactNode }) {
  return <section className="space-y-2"><h2 className="text-sm font-medium text-muted-foreground">{title}</h2>{children}</section>
}

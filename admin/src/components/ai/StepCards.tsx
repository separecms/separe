// TES-770: the tool steps of an assistant answer as compact cards, one shared component for the chat (AssistantPanel)
// and the audit transcript (AiConversationPage). Each step is one line: an icon, the tool's plain title, what it worked
// on (the document it read, the words it searched), its status and time. A click opens its input and output
// (formatted JSON, cut with "Show more"). Consecutive reads that went well fold into one line ("4 reads: Documents,
// Query"), which opens to its steps. The step status styles are shared with the run page (STEP_STATUS).
import { useState, type ReactNode } from 'react'
import { ChevronRight, CircleCheck, CircleX, Eye, Hand, Loader2, SkipForward, Wrench } from 'lucide-react'
import type { Step as ChatStep } from '@/lib/assistant'

/** A step as both the chat and the audit transcript have it. */
export type Step = Pick<ChatStep, 'id' | 'tool' | 'title' | 'args' | 'status' | 'summary' | 'target' | 'read' | 'ms' | 'input' | 'output'> & { held?: unknown; memory?: unknown }
import { cn } from '@/lib/utils'

/** The status of a run or tool step: its label, colour and icon (also the run page's). */
export const STEP_STATUS: Record<'running' | 'ok' | 'error' | 'skipped' | 'held', { label: string; cls: string; icon: typeof CircleCheck }> = {
  running: { label: 'Running', cls: 'text-sky-700 dark:text-sky-300', icon: Loader2 },
  ok: { label: 'Done', cls: 'text-emerald-700 dark:text-emerald-400', icon: CircleCheck },
  error: { label: 'Failed', cls: 'text-red-700 dark:text-red-400', icon: CircleX },
  skipped: { label: 'Skipped', cls: 'text-muted-foreground', icon: SkipForward },
  held: { label: 'Held for a person', cls: 'text-amber-700 dark:text-amber-400', icon: Hand },
}

/** The assistant's own wording for its tools (past tense); any other tool shows its title. */
const TOOL_LABEL: Record<string, string> = {
  get_schema: 'Read the content model', query: 'Queried content', get_documents: 'Read documents', search_documents: 'Searched documents', search_knowledge: 'Searched the knowledge base',
  read_page: 'Read a page', list_child_pages: 'Listed child pages', propose_edit: 'Proposed an edit', propose_create: 'Proposed a new document',
  read_instruction: 'Read an instruction', propose_schema_change: 'Proposed a schema change', load_tools: 'Loaded tools', propose_instruction: 'Offered to remember',
  read_docs: 'Read the docs', search_docs: 'Searched the docs', delegate_to_agent: 'Delegated to', read_result: 'Read a stored result', // TES-772: agent-only tools
}
/** A step's label: the assistant's own wording, else the tool's title, else its name. */
export const stepLabel = (s: Pick<Step, 'tool' | 'title'>) => TOOL_LABEL[s.tool] ?? s.title ?? s.tool
/** A step's time is shown when it says something: under a tenth of a second it does not. */
const worthTelling = (ms: number | undefined): ms is number => ms !== undefined && ms >= 100
export const duration = (ms: number) => (ms < 1000 ? `${Math.max(0, ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`)

/** Steps in display order: runs of two or more finished reads fold into a group. */
type Item = { kind: 'step'; step: Step } | { kind: 'group'; steps: Step[] }
const foldable = (s: Step) => s.read === true && s.status === 'ok' && !s.held && !s.memory
export function foldSteps(steps: Step[]): Item[] {
  const out: Item[] = []
  let run: Step[] = []
  const flush = () => { if (run.length > 1) out.push({ kind: 'group', steps: run }); else if (run.length) out.push({ kind: 'step', step: run[0] }); run = [] }
  for (const s of steps) { if (foldable(s)) run.push(s); else { flush(); out.push({ kind: 'step', step: s }) } }
  flush()
  return out
}

export function StepCards<S extends Step>({ steps, testId = 'assistant-step-card', extra }: { steps: S[]; testId?: string; extra?: (s: S) => ReactNode }) {
  if (!steps.length) return null
  return (
    <ol className="space-y-1" aria-label="Tool steps" data-testid="assistant-step-cards">
      {foldSteps(steps).map((it) => it.kind === 'step'
        ? <li key={it.step.id}><StepCard s={it.step as S} testId={testId} extra={extra} /></li>
        : <li key={it.steps[0].id}><StepGroup steps={it.steps as S[]} testId={testId} extra={extra} /></li>)}
    </ol>
  )
}

const row = 'flex w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/30 px-2 py-1 text-left text-xs hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'

function StepGroup<S extends Step>({ steps, testId, extra }: { steps: S[]; testId: string; extra?: (s: S) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const titles = [...new Set(steps.map(stepLabel))]
  const ms = steps.reduce((n, s) => n + (s.ms ?? 0), 0)
  return (
    <div data-testid="assistant-step-group" data-count={steps.length}>
      <button type="button" className={row} aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
        <Eye className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="shrink-0 font-medium">{steps.length} reads</span>
        <span className="min-w-0 truncate text-muted-foreground">{titles.join(', ')}</span>
        <StatusMark status="ok" />
        {worthTelling(ms) && <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{duration(ms)}</span>}
      </button>
      {open && <ol className="mt-1 ml-3 space-y-1 border-l pl-2">{steps.map((s) => <li key={s.id}><StepCard s={s} testId={testId} extra={extra} /></li>)}</ol>}
    </div>
  )
}

function StatusMark({ status }: { status: Step['status'] }) {
  const st = STEP_STATUS[status] ?? STEP_STATUS.ok
  return (
    <span className={cn('ml-auto inline-flex shrink-0 items-center gap-1 pl-1', st.cls)} title={st.label}>
      <st.icon className={cn('size-3', status === 'running' && 'animate-spin motion-reduce:animate-none')} aria-hidden />
      <span className={status === 'ok' ? 'sr-only' : 'text-[10px]'}>{st.label}</span>
    </span>
  )
}

export function StepCard<S extends Step>({ s, testId = 'assistant-step-card', extra }: { s: S; testId?: string; extra?: (s: S) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const detail = !!(s.input || s.output || s.summary)
  return (
    <div data-testid={testId} data-tool={s.tool} data-status={s.status}>
      <button type="button" className={row} aria-expanded={detail ? open : undefined} onClick={() => detail && setOpen(!open)} disabled={!detail && s.status !== 'running'}>
        <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90', !detail && 'invisible')} aria-hidden />
        <Wrench className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="shrink-0 font-medium">{stepLabel(s)}{s.status === 'running' ? '…' : ''}</span>
        {s.target && <span className="min-w-0 truncate text-muted-foreground" data-testid="assistant-step-target">{s.target}</span>}
        <StatusMark status={s.status} />
        {worthTelling(s.ms) && s.status !== 'running' && <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{duration(s.ms)}</span>}
      </button>
      {extra?.(s)}
      {open && (
        <div className="mt-1 ml-4 space-y-1.5 rounded-md border bg-background p-2 text-xs" data-testid="assistant-step-detail">
          {s.summary && <p className={cn('[overflow-wrap:anywhere]', s.status === 'error' ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground')}>{s.summary}</p>}
          {s.input && <Json label="Input" text={s.input} />}
          {s.output && <Json label="Output" text={s.output} />}
          {!s.input && s.args && <Json label="Input" text={s.args} />}
        </div>
      )}
    </div>
  )
}

/** Formatted JSON (or text), its first lines; "Show more" opens the rest the server kept. */
function Json({ label, text }: { label: string; text: string }) {
  const [all, setAll] = useState(false)
  const LIMIT = 600
  const long = text.length > LIMIT
  return (
    <div className="min-w-0">
      <p className="mb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <pre className="max-h-72 overflow-auto rounded bg-muted p-1.5 font-mono text-[10.5px] leading-snug whitespace-pre-wrap [overflow-wrap:anywhere]">{all || !long ? text : `${text.slice(0, LIMIT)}…`}</pre>
      {long && <button type="button" className="mt-0.5 text-[11px] text-brand underline-offset-2 hover:underline" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show more (${text.length.toLocaleString('en')} characters)`}</button>}
    </div>
  )
}

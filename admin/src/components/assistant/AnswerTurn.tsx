// One answer of the assistant, the same in every surface: its tool steps (compact cards), the text with numbered sources,
// the changes it proposes and the calls it holds as cards, an error with the next step, and the quiet line under it
// (copy, rating, Remember, Details). Images in answers are never loaded (AssistantMarkdown).
// TES-551 (W-G2): each answer is a run of the assistant agent: its steps (model calls and tool calls, with status, time
// and result size) load from GET /v1/projects/:pid/ai/runs/:id when Details is opened.
import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { AlertCircle, BookOpen, Bookmark, ChevronRight, FileText, Loader2, RotateCcw, ScrollText, Square } from 'lucide-react'
import { AnswerFeedback } from '@/components/ai/AnswerFeedback'
import { RunTimeline } from '@/components/ai/runs/RunTimeline' // TES-772
import { StepCards, duration, stepLabel } from '@/components/ai/StepCards'
import { CopyButton } from '@/components/app/common'
import { ActionError, ErrorState } from '@/components/app/StateScreen' // TES-808, TES-809
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { aiAgentKeys, aiRunsApi } from '@/lib/ai-agents' // TES-772: the run timeline reads the run
import { fmtTokens, fmtUsd } from '@/lib/ai-governance'
import { ApiError } from '@/lib/api'
import { citationPath, DOCS_DATASET, totalsLabel, type Citation, type ContextNote, type MemoryCard, type Proposal, type RunSummary, type Totals } from '@/lib/assistant'
import { turnErrorNext, type TurnError, type TurnErrorWho } from '@/lib/assistant-errors'
import { cardAnchor } from '@/lib/craft'
import { cn } from '@/lib/utils'
import { AssistantMarkdown, CiteNumber, keepChat } from './AssistantMarkdown'
import { ApplyAll } from './ApplyAll'
import { CallCard } from './CallCard'
import { ProposalCard } from './ProposalCard'
import { RememberCard } from './RememberCard'
import { SchemaProposalCard } from './SchemaProposalCard'
import type { Chat, Turn } from './useAssistantChat'

/** TES-934: what the assistant is doing in a reply that is still coming; nothing while the answer itself is being written. */
export function liveLine(t: Turn | undefined): string | null {
  if (!t?.streaming || t.role !== 'assistant') return null
  const step = t.steps.findLast((s) => s.status === 'running')
  return step ? step.doing ?? stepLabel(step) : t.writing ? null : 'Thinking'
}

/**
 * TES-770: a failed turn on the shared error state (compact): what happened, and the next step: Send again, the
 * settings that fix it (for someone who may change them), or who can help.
 */
function TurnErrorView({ error, who, onRetry }: { error: TurnError; who: TurnErrorWho; onRetry?: () => void }) {
  const next = turnErrorNext(error, who)
  const err = useMemo(() => new ApiError(next.status, { code: error.code, message: error.message, hint: error.hint }), [next.status, error.code, error.message, error.hint])
  return (
    <ErrorState size="compact" error={err} title={next.title ?? error.message} description={next.description} className="text-left"
      action={<>
        {next.retry && onRetry && <Button type="button" size="xs" variant="outline" onClick={onRetry} data-testid="assistant-retry"><RotateCcw />Send again</Button>}
        {next.link && <Button asChild size="xs" variant="outline"><Link to={next.link.to} onClick={keepChat} data-testid="assistant-error-link">{next.link.label}</Link></Button>}
      </>} />
  )
}

/** TES-770: copy an answer's text (Markdown) to the clipboard. */
function CopyAnswer({ text }: { text: string }) {
  return <CopyButton text={text} size="icon-xs" variant="ghost" className="text-muted-foreground [&_svg]:size-3.5" label="Copy the answer" toast="Answer copied" testId="assistant-copy" />
}

export function AnswerTurn({ turn: t, chat, onRetry }: { turn: Turn; chat: Chat; onRetry?: () => void }) {
  const { pid, ds, busy, secrets, memory, appliesFirst, errorWho } = chat
  const name = chat.status.name
  const pathOf = (pr: Proposal) => (pr.kind === 'schema' ? `/p/${pid}/${pr.dataset}/schema/${pr.type}?edit=1` : `/p/${pid}/${pr.dataset}/content/${pr.type}/${pr.documentId}`)
  const line = liveLine(t)
  const craft = chat.surface === 'craft' // TES-1000: its list of changes goes to the cards
  const anchor = (id: string) => (craft ? cardAnchor(id) : undefined)
  const card = (stepId: string | null, c: MemoryCard, editable = false) => (
    <RememberCard key={stepId ?? 'manual'} card={memory.view(c)} pid={pid} ds={ds} editable={editable} busy={!!t.streaming || memory.busy === (stepId ?? t.key)}
      onSave={(target, text) => void memory.save(t, stepId, target, text)} onDismiss={() => void memory.save(t, stepId, 'dismiss')} onUndo={() => void memory.undo(t, stepId, c)} />
  )
  const used = t.usage && t.usage.inputTokens + t.usage.outputTokens > 0
  return (
    <div className="space-y-2" data-testid="assistant-answer">
      {t.context && <ContextMarker note={t.context} />}
      {/* TES-770: one compact line per tool step; reads in a row fold into one; a click shows the input and output. */}
      <StepCards steps={t.streaming ? t.steps.filter((s) => s.status !== 'running') : t.steps} extra={(s) => (s.memory ? <div className="mt-1.5">{card(s.id, s.memory)}</div> : null)} />
      {t.content && <div className={cn(t.streaming && 'assistant-streaming')} data-streaming={t.streaming || undefined}><AssistantMarkdown text={t.content} pid={pid} ds={ds} citations={t.citations} /></div>}
      {/* TES-934: one line that says what it is doing now; the finished steps are above it. LiveStatus reads it out. */}
      {line && <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" data-testid="assistant-doing"><Loader2 className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden /><span className="min-w-0 truncate" title={line}>{line}…</span></div>}
      {/* TES-1000: in a conversation of someone else (an admin reads it) the cards say what happened and do nothing. */}
      {(t.proposals.length > 0 || t.steps.some((s) => s.held)) && <fieldset disabled={chat.readOnly} className="min-w-0 space-y-2">
      {t.proposals.map((pr) => pr.kind === 'schema' && pr.schema
        ? <SchemaProposalCard key={pr.id} anchor={anchor(pr.id)} proposal={{ ...pr, schema: pr.schema }} href={pathOf(pr)} tasksHref={`/p/${pid}/${pr.dataset}/inbox?tab=tasks&view=review`} busy={busy?.id === pr.id && busy.kind !== 'run' && busy.kind !== 'cancel' ? busy.kind : null} onApply={(o) => void chat.decide(pr, 'apply', o)} onDiscard={() => void chat.decide(pr, 'discard')} onRequest={() => void chat.request(pr)} onUndo={() => void chat.undo(pr)} name={name} termsHref={(x) => `/p/${pid}/${pr.dataset}/content/${encodeURIComponent(x)}`} />
        : <ProposalCard key={pr.id} anchor={anchor(pr.id)} proposal={pr} name={name} href={pathOf(pr)} readOnly={chat.readOnly} busy={busy?.id === pr.id && (busy.kind === 'apply' || busy.kind === 'discard') ? busy.kind : null} onApply={(paths) => void chat.decide(pr, 'apply', paths ? { paths } : {})} onDiscard={() => void chat.decide(pr, 'discard')} />)}
      {t.steps.filter((s) => s.held).map((s) => (
        <CallCard key={s.held!.approvalId} anchor={anchor(s.held!.approvalId)} call={s.held!} {...(pid ? { to: (...x: (string | undefined)[]) => `/p/${pid}/${ds}/${x.map((s) => encodeURIComponent(s ?? '')).join('/')}`, dataset: ds, onNavigate: keepChat } : {})} appliesFirst={appliesFirst(s.held!)} secrets={secrets[s.held!.approvalId]} busy={busy?.id === s.held!.approvalId && (busy.kind === 'run' || busy.kind === 'cancel') ? busy.kind : null}
          onRun={() => void chat.decideCall(s.held!, 'run')} onCancel={() => void chat.decideCall(s.held!, 'cancel')} />
      ))}
      </fieldset>}
      {craft && <ApplyAll turn={t} chat={chat} />}
      {t.citations.length > 0 && <Sources citations={t.citations} />}
      {t.error && <div data-testid="assistant-error" data-code={t.error.code}><TurnErrorView error={t.error} who={errorWho} onRetry={t.retried ? undefined : onRetry} /></div>}
      {t.stopped && !t.error && <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="status" data-testid="assistant-stopped"><Square className="size-2.5 fill-current" aria-hidden />Stopped{t.content ? '' : ' before an answer'}
        {onRetry && !t.retried && <Button type="button" size="xs" variant="ghost" onClick={onRetry} data-testid="assistant-ask-again"><RotateCcw />Ask again</Button>}</p>}
      {t.remember && card(null, t.remember, t.remember.status === 'pending')}
      {!t.streaming && ((t.messageId && t.content) || used || t.runId) && (
        <RunLine runId={t.runId ?? null} summary={t.runSummary ?? null} usage={used ? t.usage! : null} model={t.model ?? null} pid={pid} ds={ds}
          leading={<>
            {t.content && <CopyAnswer text={t.content} />}
            {t.messageId && t.content && pid && !chat.readOnly && <AnswerFeedback pid={pid} target={{ messageId: t.messageId }} value={chat.ratings.byMessage.get(t.messageId) ?? null} onChange={(v) => t.messageId && chat.ratings.set(t.messageId, v)} />}
            {memory.can && t.content && !t.remember && !chat.readOnly && (
              <Tooltip><TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="icon-xs" className="size-6 text-muted-foreground" aria-label="Remember something from this chat" onClick={() => memory.start(t)} data-testid="assistant-remember-start"><Bookmark className="size-3.5" /></Button>
              </TooltipTrigger><TooltipContent>Remember…</TooltipContent></Tooltip>
            )}
          </>} />
      )}
    </div>
  )
}

/** TES-770: the sources of an answer, numbered like the chips in its text; one the person cannot open is unavailable. */
function Sources({ citations }: { citations: Citation[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5" aria-label="Sources" data-testid="assistant-sources">
      <span className="text-[11px] text-muted-foreground">Sources</span>
      {citations.map((c, i) => c.unavailable ? (
        <span key={`gone-${i}`} className="inline-flex items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-[11px] text-muted-foreground" title="You cannot open this document now (no access, or it was deleted)" aria-disabled data-testid="assistant-citation-unavailable">
          <CiteNumber n={i + 1} /><span>Unavailable</span>
        </span>
      ) : (
        <Link key={`${c.dataset}/${c.id}`} to={citationPath(c)} onClick={keepChat} title={c.breadcrumb?.length ? [...c.breadcrumb, c.title].join(' › ') : c.dataset === DOCS_DATASET ? `Separe docs: ${c.path}` : undefined}
          className="inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="assistant-citation" data-kind={c.dataset === DOCS_DATASET ? 'docs' : 'document'}>
          <CiteNumber n={i + 1} />{c.dataset === DOCS_DATASET ? <BookOpen className="size-3 shrink-0" aria-hidden /> : <FileText className="size-3 shrink-0" aria-hidden />}<span className="truncate">{c.title}</span>
        </Link>
      ))}
    </div>
  )
}

/** 0.43 (TES-378): where the oldest turns of a long conversation were summarized, or left out when that failed. */
function ContextMarker({ note }: { note: ContextNote }) {
  const turns = `${note.turns} earlier message${note.turns === 1 ? '' : 's'}`
  return (
    <div className="flex items-center gap-2 text-[11px] text-muted-foreground" role="note" data-testid="assistant-context" data-kind={note.kind}>
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span className="flex shrink-0 items-center gap-1">
        {note.kind === 'summarized' ? <><ScrollText className="size-3" aria-hidden />{turns} summarized to fit the model</>
          : note.kind === 'cleared' ? <><ScrollText className="size-3" aria-hidden />Old tool results cleared to fit the model</>
          : <><AlertCircle className="size-3" aria-hidden />{turns} left out: the summary failed</>}
      </span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  )
}

/**
 * TES-770: the muted line under an answer (TES-825: "Details"): its run (model calls, tools, time), what it cost, the
 * model and the tokens. TES-551: a click opens the run's durable steps (GET …/ai/runs/:id: model calls and tool calls, with
 * status, time and result size), loaded when opened.
 */
function RunLine({ runId, summary, usage, model, pid, ds, leading }: { runId: string | null; summary: RunSummary | null; usage: Totals | null; model: string | null; pid: string; ds: string; leading?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const run = useQuery({ queryKey: aiAgentKeys.run(pid, runId ?? ''), queryFn: () => aiRunsApi(pid).get(runId!), enabled: open && !!runId && !!pid, retry: false, staleTime: 60_000 })
  const durable = run.data?.steps ?? null
  const errors = durable ? durable.filter((s) => s.status === 'error').length : summary?.failed ?? 0
  const models = durable ? durable.filter((s) => s.kind === 'model').length : summary?.modelCalls ?? 0
  const tools = durable ? durable.filter((s) => s.kind === 'tool').length : summary?.toolCalls ?? 0
  const ms = run.data?.run.startedAt && run.data.run.finishedAt ? Date.parse(run.data.run.finishedAt) - Date.parse(run.data.run.startedAt) : summary?.ms ?? null
  const runText = durable || summary ? [`${models} model call${models === 1 ? '' : 's'}`, `${tools} tool${tools === 1 ? '' : 's'}`, ms !== null ? duration(ms) : null].filter(Boolean).join(' · ') : null
  // TES-770: the model, quietly, at the end (its last path segment: "anthropic/claude-x" reads "claude-x").
  const shortModel = model ? model.split('/').pop()!.slice(0, 32) : null
  const label = [runText, errors ? `${errors} failed` : null, usage ? totalsLabel(usage) : null, shortModel].filter(Boolean).join(' · ')
  const canOpen = !!runId && !!pid
  const detail = usage ? [model, `${fmtTokens(usage.inputTokens)} in · ${fmtTokens(usage.outputTokens)} out`, usage.cachedTokens ? `${fmtTokens(usage.cachedTokens)} cached` : null, fmtUsd(usage.costUsd)].filter(Boolean).join(' · ') : model
  const cls = 'flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left text-[10.5px] text-muted-foreground/90 tabular-nums'
  // TES-825: the run's numbers (calls, time, tokens, cost, model) are not in the default view: "Details" opens them with
  // the run's steps.
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
        {leading}
        {canOpen && label && (
          <button type="button" className={cn(cls, 'hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none')} onClick={() => setOpen(!open)} aria-expanded={open} data-testid="assistant-steps" aria-label={`${open ? 'Hide' : 'Show'} the details of this answer`}>
            <ChevronRight className={cn('size-3 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />Details
            {open && run.isFetching && <Loader2 className="size-3 shrink-0 animate-spin" aria-label="Loading the run" />}
          </button>
        )}
      </div>
      {open && (
        <div className="mt-1 ml-2.5 space-y-1.5 border-l pl-3">
          <p className="text-[10.5px] text-muted-foreground tabular-nums [overflow-wrap:anywhere]" data-testid="assistant-run-summary">{label}{detail && detail !== model ? <span className="block" data-testid="assistant-usage-detail">{detail}</span> : null}</p>
          {/* TES-551: the run page (rate it, turn it into an eval case of the assistant). */}
          {runId && pid && ds && <Link to={`/p/${pid}/${ds}/settings/ai/calls/${encodeURIComponent(runId)}`} onClick={keepChat} className="inline-flex items-center gap-1 text-[10.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" data-testid="assistant-run-open">Open the run<ChevronRight className="size-3" aria-hidden /></Link>}
          {run.data && (
            // TES-772: the run's steps as the one run timeline (compact), the same as on the run page.
            <div data-testid="assistant-run" data-run={runId ?? undefined} data-status={run.data.run.status}>
              <RunTimeline d={run.data} compact testId="assistant-run-steps" stepTestId="assistant-step" />
              {run.data.run.error && <ActionError error={run.data.run.error} title="The run failed" framed={false} className="text-xs" data-testid="assistant-run-error" />}
            </div>
          )}
          {run.error && <ErrorState size="compact" framed={false} title="The run’s details could not be loaded" error={run.error} onRetry={() => run.refetch()} />}
        </div>
      )}
    </div>
  )
}

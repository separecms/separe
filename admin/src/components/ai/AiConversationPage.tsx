// 2026-11-16 (owner): one assistant conversation on a page of its own, replacing the narrow transcript sheet (0.37,
// TES-374): Server admin › AI › Calls › <conversation> (/instance/ai/calls/<id>) and a project's Settings › AI ›
// Calls › <conversation> (/p/<pid>/<ds>/settings/ai/calls/<id>). Read-only, for audit: who, where, when,
// the models, tokens and cost, the turns, tool steps and proposals at a glance, the summary of earlier turns, and the
// full transcript with each turn's tool steps, proposals (before → after), sources and usage. Opening it is recorded
// server-side (ai.conversation_viewed). The back link keeps the list's filters and page.
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { Bot, CircleAlert, CircleCheck, CircleDashed, Eye, FileText, MapPin, MessagesSquare, ScrollText, SearchX, User, Wrench } from 'lucide-react'
import { aiKeys, conversationsApi, fmtTokens, fmtUsd, isMissingRoute, type AiScope, type ConversationDetail, type ConversationMessage } from '@/lib/ai-governance'
import { fmtDateTime, fmtFull, displayTz } from '@/lib/analytics-filters'
import { ApiError } from '@/lib/api'
import { aiActivityList, conversationStats } from '@/lib/detail-pages'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyButton, EmptyState, SectionCard } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, Fact, Facts, When } from '@/components/app/detail-page'
import { cn } from '@/lib/utils'
import type { AiPaths } from './AiCallPage'
import { who } from './AiConversations'
import { TimeAgo } from '@/components/app/TimeAgo'

export function AiConversationPage({ scope, id, paths }: { scope: AiScope; id: string; paths: AiPaths }) {
  const { search } = useLocation()
  const listTo = aiActivityList(paths.calls, search, 'conversations')
  const back = <BackLink to={listTo} testId="ai-conversation-back">Conversations</BackLink>
  const q = useQuery({ queryKey: [...aiKeys.scope(scope), 'conversation', id], queryFn: () => conversationsApi(scope).get(id), retry: false, staleTime: 60_000 })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <DetailMissing back={back} testId="ai-conversation-page" missing={missing} icon={SearchX} title={isMissingRoute(q.error) ? 'No assistant on this server yet' : 'Conversation not found'} heading="Conversation"
        backTo={listTo} backLabel="Back to Conversations" error={q.error} onRetry={() => q.refetch()}>
        {isMissingRoute(q.error) ? 'This server does not keep assistant conversations.' : 'No conversation has this ID here. Conversations are deleted with the AI log retention after their last message.'}
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the conversation" testId="ai-conversation-page" cards={3} />
  return <Body d={q.data} back={back} scope={scope} paths={paths} />
}

/** 2026-11-24: what happened to a call the assistant held for the person's click. */
const CALL_STATUS: Record<string, string> = { pending: 'Waiting for the person\'s click', ran: 'Run by the person', failed: 'Run by the person; it failed', cancelled: 'Cancelled by the person', expired: 'Expired without a click' }

function Body({ d, back, scope, paths }: { d: ConversationDetail; back: ReactNode; scope: AiScope; paths: AiPaths }) {
  const c = d.conversation
  const loc = useLocation()
  const share = `${window.location.origin}/admin${loc.pathname}${loc.search}`
  const s = conversationStats(d.messages)
  const models = s.models.length ? s.models : c.model ? [c.model] : []
  const calls = `${paths.calls}?${new URLSearchParams({ show: 'calls', conversation: c.id, range: '90d' })}`
  const project = scope.kind === 'instance' ? (c.projectId ? c.projectName ?? c.projectId : 'Server') : null
  return (
    <div className="@container space-y-6" data-testid="ai-conversation-page" data-state="ready" data-id={c.id}>
      <DetailHeader back={back}
        leading={<span className="flex size-10 items-center justify-center rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-300" aria-hidden><MessagesSquare className="size-5" /></span>}
        title={c.title || 'Untitled conversation'}
        badges={<>
          <Badge variant="outline" className="gap-1 font-normal"><Eye className="size-3" aria-hidden />Read-only{d.readOnly ? ' (audit; recorded)' : ''}</Badge>
          <Badge variant="outline" className="font-normal tabular-nums">{c.messageCount} messages</Badge>
        </>}
        subtitle={<>{who(c)}{project && <> · {project}</>} · {c.dataset} · last message <TimeAgo date={c.updatedAt} title={`${fmtFull(c.updatedAt)} (${displayTz()})`} /></>}
        actions={<>
          <Button size="sm" variant="outline" asChild><Link to={calls} data-testid="ai-conversation-calls"><ScrollText />AI calls of this conversation</Link></Button>
          <CopyButton text={share} label="Copy link" size="sm" />
        </>} />

      <div className="grid items-start gap-6 @5xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6 order-2" data-testid="ai-conversation-facts">
          <SectionCard title="Conversation" description="Who, where, the models and what it cost.">
            <Facts className="sm:grid-cols-2 @5xl:grid-cols-1">
              <Fact label="Person">{who(c)}{c.user?.email && c.user.email !== who(c) && <span className="block text-xs text-muted-foreground">{c.user.email}</span>}</Fact>
              {project && <Fact label="Project">{project}</Fact>}
              <Fact label="Dataset" mono>{c.dataset}</Fact>
              <Fact label="Started"><When iso={c.createdAt} exact={fmtFull(c.createdAt)} /></Fact>
              <Fact label="Last message"><When iso={c.updatedAt} exact={fmtFull(c.updatedAt)} /></Fact>
              <Fact label={models.length === 1 ? 'Model' : 'Models'}>{models.length ? models.map((m) => <span key={m} className="block font-mono text-xs">{m}</span>) : '–'}</Fact>
              <Fact label="Tokens"><span className="tabular-nums">{fmtTokens(c.inputTokens)} in · {fmtTokens(c.outputTokens)} out</span>{c.cachedTokens > 0 && <span className="block text-xs text-muted-foreground tabular-nums">{fmtTokens(c.cachedTokens)} cached</span>}</Fact>
              <Fact label="Cost"><span className="tabular-nums" data-testid="ai-conversation-cost">{fmtUsd(c.costUsd)}</span></Fact>
              <Fact label="Turns"><span className="tabular-nums">{s.turns}</span>{s.errors > 0 && <span className="block text-xs text-red-700 dark:text-red-400">{s.errors} failed</span>}</Fact>
              <Fact label="Tool steps"><span className="tabular-nums">{s.steps}</span>{s.failedSteps > 0 && <span className="block text-xs text-red-700 dark:text-red-400">{s.failedSteps} failed</span>}</Fact>
              <Fact label="Proposals" testId="ai-conversation-proposals">{Object.keys(s.proposals).length ? Object.entries(s.proposals).map(([k, n]) => <span key={k} className="block">{n} {PROPOSAL[k]?.toLowerCase() ?? k}</span>) : 'None'}</Fact>
              <Fact label="Conversation id" mono>{c.id}</Fact>
            </Facts>
          </SectionCard>
        </div>
        <div className="min-w-0 space-y-6 order-1">
          {c.summary?.text && (
            <details className="rounded-xl border bg-muted/30 px-4 py-3 text-sm" data-testid="ai-transcript-summary">
              <summary className="cursor-pointer font-medium">Summary of the earlier turns <span className="font-normal text-muted-foreground">(the model reads it instead of messages 1–{c.summary.throughSeq}; made {fmtDateTime(c.summary.at, false)})</span></summary>
              <p className="mt-2 break-words whitespace-pre-wrap text-muted-foreground">{c.summary.text}</p>
            </details>
          )}
          <SectionCard title="Transcript" description={`Times in ${displayTz()}. Each answer shows its tool steps, proposals, sources and usage.`}>
            {d.messages.length === 0 ? <EmptyState icon={MessagesSquare} title="No messages" /> : (
              <ol className="space-y-4" data-testid="ai-transcript">{d.messages.map((m) => <MessageItem key={m.id} m={m} />)}</ol>
            )}
          </SectionCard>
        </div>
      </div>
    </div>
  )
}

const STEP_ICON = { ok: CircleCheck, error: CircleAlert, running: CircleDashed, held: CircleDashed }

function MessageItem({ m }: { m: ConversationMessage }) {
  const user = m.role === 'user'
  return (
    <li className={cn('flex gap-2.5', user && 'flex-row-reverse')} data-testid="ai-transcript-message" data-role={m.role}>
      <span className={cn('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border', user ? 'bg-muted' : 'bg-violet-500/10 text-violet-700 dark:text-violet-300')} aria-hidden>{user ? <User className="size-3.5" /> : <Bot className="size-3.5" />}</span>
      <div className={cn('min-w-0 max-w-[85%] space-y-2', user && 'items-end')}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><span className="font-medium text-foreground">{user ? 'Person' : 'Assistant'}</span><span title={fmtFull(m.createdAt)}>{fmtDateTime(m.createdAt, false)}</span></div>
        {m.steps.length > 0 && (
          <ul className="space-y-1" aria-label="Tool steps">
            {m.steps.map((s) => {
              const Icon = STEP_ICON[s.status] ?? CircleDashed
              return (
                <li key={s.id} className="flex min-w-0 items-start gap-1.5 rounded-md border bg-muted/30 px-2 py-1 text-xs" data-testid="ai-transcript-step">
                  <Wrench className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1"><span className="font-mono">{s.tool}</span>{s.args && <span className="ml-1 break-all text-muted-foreground">{s.args}</span>}{s.summary && !s.held && <span className="block text-muted-foreground">{s.summary}</span>}
                    {s.held && <span className="block text-muted-foreground" data-testid="ai-transcript-call" data-status={s.held.status}>{CALL_STATUS[s.held.status]}{s.held.result ? `: ${s.held.result}` : ''}</span>}</span>
                  <Icon className={cn('mt-0.5 size-3 shrink-0', s.status === 'error' ? 'text-red-600' : s.status === 'ok' ? 'text-emerald-600' : 'text-muted-foreground')} aria-label={s.status} />
                </li>
              )
            })}
          </ul>
        )}
        {m.content && <div className={cn('rounded-lg px-3 py-2 text-sm break-words whitespace-pre-wrap', user ? 'bg-primary text-primary-foreground' : 'border bg-card')}>{m.content}</div>}
        {m.location && (
          // TES-776: where the person asked it (the screen, its dataset and the open document); the path on hover.
          <p className="flex min-w-0 items-center justify-end gap-1 text-xs text-muted-foreground" title={m.location.path} data-testid="ai-transcript-location" data-screen={m.location.screen.id}>
            <MapPin className="size-3 shrink-0" aria-hidden />
            <span className="truncate">Asked on {m.location.screen.label}{typeof m.location.params?.dataset === 'string' ? ` · ${m.location.params.dataset}` : ''}{m.location.selection ? ` · ${m.location.selection.count} selected` : ''}{m.location.documentId ? ` · ${m.location.documentId} open` : ''}</span>
          </p>
        )}
        {m.context && <p className="text-xs text-muted-foreground" data-testid="ai-transcript-context">{m.context.kind === 'summarized' ? `Summarized ${m.context.turns} earlier turn${m.context.turns === 1 ? '' : 's'} to fit the model.` : m.context.kind === 'cleared' ? `Cleared ${m.context.cleared ?? 0} tool result${m.context.cleared === 1 ? '' : 's'} of ${m.context.turns} earlier turn${m.context.turns === 1 ? '' : 's'} to fit the model.` : `Left out ${m.context.turns} earlier turn${m.context.turns === 1 ? '' : 's'}: the summary failed (${m.context.error ?? 'error'}).`}</p>}
        {m.error && <div className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs"><span className="font-mono font-medium">{m.error.code}</span> {m.error.message}</div>}
        {m.proposals.map((p) => (
          <div key={p.id} className="space-y-1.5 rounded-lg border px-3 py-2 text-sm" data-testid="ai-transcript-proposal" data-status={p.status}>
            <div className="flex flex-wrap items-center gap-2"><FileText className="size-3.5 text-muted-foreground" aria-hidden /><span className="font-medium">{p.created ? 'New ' : ''}{p.typeTitle ?? p.type}: {p.title}</span><ProposalStatus s={p.status} /></div>
            {p.summary && <p className="text-xs text-muted-foreground">{p.summary}</p>}
            {p.changes.length > 0 && (
              <ul className="space-y-1">
                {p.changes.map((ch) => (
                  <li key={ch.path} className="grid gap-0.5 text-xs">
                    <span className="font-medium">{ch.label}</span>
                    <span className="break-words whitespace-pre-wrap text-red-700/90 line-through decoration-red-400/50 dark:text-red-400/90">{preview(ch.before)}</span>
                    <span className="break-words whitespace-pre-wrap text-emerald-800 dark:text-emerald-400">{preview(ch.after)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {m.citations.length > 0 && <p className="flex flex-wrap gap-1 text-xs text-muted-foreground">Sources: {m.citations.map((ci) => <Badge key={`${ci.dataset}/${ci.id}`} variant="outline" className="font-normal">{ci.title}</Badge>)}</p>}
        {!user && (m.inputTokens > 0 || m.costUsd > 0 || m.model) && (
          <p className="text-[11px] text-muted-foreground tabular-nums" data-testid="ai-transcript-usage">{[m.model, `${fmtTokens(m.inputTokens)} in · ${fmtTokens(m.outputTokens)} out`, m.cachedTokens ? `${fmtTokens(m.cachedTokens)} cached` : null, fmtUsd(m.costUsd)].filter(Boolean).join(' · ')}</p>
        )}
      </div>
    </li>
  )
}

const preview = (v: unknown): ReactNode => (v === null || v === undefined || v === '' ? <span className="text-muted-foreground italic no-underline">empty</span> : typeof v === 'string' ? v : JSON.stringify(v))
const PROPOSAL: Record<string, string> = { pending: 'Not decided', applied: 'Applied to the draft', discarded: 'Discarded', expired: 'Expired' }
function ProposalStatus({ s }: { s: string }) {
  return <Badge variant="outline" className={cn('font-normal', s === 'applied' && 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400', s === 'discarded' && 'text-muted-foreground')}>{PROPOSAL[s] ?? s}</Badge>
}

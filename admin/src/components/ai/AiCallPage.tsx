// 2026-11-16 (owner): one AI call on a page of its own, replacing the call drawer of the AI log (0.37, TES-374):
// Server admin › AI › Calls › <call> (/instance/ai/calls/<call-id>) and a project's Settings › AI › Calls › <call>
// (/p/<pid>/<ds>/settings/ai/calls/<call-id>). Who and where (the project, or Server for the server's own calls), the
// agent run it belongs to, the model (requested and answered, a fallback), tokens with the prompt cache, cost, latency
// and the error; the prompt (system prompt, each message, tools, options) and the response (text or JSON, tool calls,
// stop reason, usage as the provider reported it), and the raw body. Reading a body is recorded server-side
// (activity ai.log_viewed). The back link returns to AI › Calls with its filters and page.
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { Bot, ChevronRight, Eye, FileWarning, MessagesSquare, SearchX } from 'lucide-react'
import { aiKeys, aiLogApi, featureLabel, fmtRatio, fmtUsd, type AiCall, type AiCallDetail, type AiScope } from '@/lib/ai-governance'
import { fmtFull, fmtMs, displayTz } from '@/lib/analytics-filters'
import { ApiError } from '@/lib/api'
import { aiActivityList } from '@/lib/detail-pages'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyButton, EmptyState, SectionCard } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, Fact, Facts, When } from '@/components/app/detail-page'
import { JsonView } from '@/screens/analytics/JsonView'
import { callWho, whoKind } from './AiLog'
import { AiStatusBadge } from './parts'
import { formatBytes } from '@/lib/format'
import { useProjects } from '@/lib/queries'
import { TimeAgo } from '@/components/app/TimeAgo'

/**
 * Where AI › Calls of a scope lives (Server admin › AI › Calls or a project's Settings › AI › Calls): its list is
 * `<calls>?show=…` and each run, call and conversation is `<calls>/<id>`.
 */
export interface AiPaths { calls: string }

export function AiCallPage({ scope, id, paths }: { scope: AiScope; id: string; paths: AiPaths }) {
  const { search } = useLocation()
  const listTo = aiActivityList(paths.calls, search, 'calls')
  const back = <BackLink to={listTo} testId="ai-call-back">AI calls</BackLink>
  const q = useQuery({ queryKey: [...aiKeys.scope(scope), 'call', id], queryFn: () => aiLogApi(scope).call(id), retry: false, staleTime: 60_000 })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <DetailMissing back={back} testId="ai-call-page" missing={missing} icon={SearchX} title="AI call not found" heading="AI call" backTo={listTo} backLabel="Back to the AI calls" error={q.error} onRetry={() => q.refetch()}>
        No call in this log has this ID. Calls are deleted after the AI log retention (default 90 days).
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the AI call" testId="ai-call-page" cards={3} />
  return <CallBody d={q.data} back={back} scope={scope} paths={paths} />
}

function CallBody({ d, back, scope, paths }: { d: AiCallDetail; back: ReactNode; scope: AiScope; paths: AiPaths }) {
  const c = d.call
  // Server admin › AI: the project's name (instance admins list every project).
  const projects = useProjects(scope.kind === 'instance')
  const projectName = projects.data?.find((x) => x.id === c.projectId)?.name
  const loc = useLocation()
  const share = `${window.location.origin}/admin${loc.pathname}${loc.search}`
  const model = c.modelAnswered ?? c.modelRequested
  return (
    <div className="@container space-y-6" data-testid="ai-call-page" data-state="ready" data-id={c.id}>
      <DetailHeader back={back}
        leading={<span className="flex size-10 items-center justify-center rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-300" aria-hidden><Bot className="size-5" /></span>}
        title={<>{featureLabel(c.feature)} <span className="font-normal text-muted-foreground">by</span> {callWho(c)}</>}
        badges={<><AiStatusBadge status={c.status} />{c.fallback && <Badge variant="outline" className="border-amber-500/40 font-normal text-amber-700 dark:text-amber-400">Fallback answered</Badge>}</>}
        subtitle={<>{model ? <span className="font-mono text-xs">{model}</span> : 'No model'} · <TimeAgo date={c.ts} title={`${fmtFull(c.ts)} (${displayTz()})`} /></>}
        actions={<>
          {c.conversationId && <Button size="sm" variant="outline" asChild><Link to={`${paths.calls}/${encodeURIComponent(c.conversationId)}`} data-testid="ai-call-conversation"><MessagesSquare />Open the conversation</Link></Button>}
          <CopyButton text={share} label="Copy link" size="sm" />
        </>} />

      {(c.errorCode || c.errorMessage) && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm" data-testid="ai-call-error">
          {c.errorCode && <p className="font-mono text-xs font-medium">{c.errorCode}</p>}
          {c.errorMessage && <p className="mt-0.5 text-muted-foreground">{c.errorMessage}</p>}
        </div>
      )}

      <div className="grid items-start gap-6 @4xl:grid-cols-2">
        <div className="min-w-0" data-testid="ai-call-facts">
          <SectionCard title="Call" description="Who made it, where and when.">
            <Facts>
              <Fact label="When" wide><When iso={c.ts} exact={fmtFull(c.ts)} note={displayTz()} /></Fact>
              <Fact label="Who">{callWho(c)}<span className="block text-xs text-muted-foreground">{whoKind[c.principal.kind] ?? c.principal.kind}{c.principal.id && <> · <span className="font-mono">{c.principal.id}</span></>}</span></Fact>
              <Fact label="Feature">{featureLabel(c.feature)}{c.plugin && <span className="block font-mono text-xs text-muted-foreground">{c.plugin}</span>}</Fact>
              {scope.kind === 'instance' && <Fact label="Project">{c.projectId ? <>{projectName ?? c.projectId}{projectName && <span className="block font-mono text-xs text-muted-foreground">{c.projectId}</span>}</> : 'Server'}</Fact>}
              {c.dataset && <Fact label="Dataset" mono>{c.dataset}</Fact>}
              {c.conversationId && <Fact label="Conversation" mono><Link to={`${paths.calls}/${encodeURIComponent(c.conversationId)}`} className="underline-offset-4 hover:underline">{c.conversationId}</Link></Fact>}
              {c.runId && <Fact label="Agent run" mono>{scope.kind === 'project' ? <Link to={`${paths.calls}/${encodeURIComponent(c.runId)}`} className="underline-offset-4 hover:underline" data-testid="ai-call-run">{c.runId}</Link> : c.runId}{c.stepSeq != null && <span className="block font-sans text-xs text-muted-foreground">Step {c.stepSeq}</span>}</Fact>}
              {c.automationRunId && <Fact label="Automation run" mono>{c.automationRunId}</Fact>}
              {c.requestId && <Fact label="Request" mono>{c.requestId}</Fact>}
              <Fact label="Call id" mono>{c.id}</Fact>
            </Facts>
          </SectionCard>
        </div>
        <div className="min-w-0" data-testid="ai-call-usage">
          <SectionCard title="Model and usage" description="The model that answered, what it cost and how long it took.">
            <Facts>
              <Fact label="Model" wide><span className="font-mono text-xs">{model ?? '–'}</span>{c.modelRequested && c.modelAnswered && c.modelRequested !== c.modelAnswered && <span className="block text-xs text-muted-foreground">Requested <span className="font-mono">{c.modelRequested}</span></span>}<span className="block text-xs text-muted-foreground">{[c.provider, c.connectionId && `connection ${c.connectionId}`].filter(Boolean).join(' · ')}</span></Fact>
              <Fact label="Tokens"><span className="tabular-nums">{c.tokens.input.toLocaleString('en')} in · {c.tokens.output.toLocaleString('en')} out</span>{c.tokens.cached > 0 && <span className="block text-xs text-muted-foreground tabular-nums">{c.tokens.cached.toLocaleString('en')} cached ({fmtRatio(c.tokens.input ? c.tokens.cached / c.tokens.input : null)} of input from the prompt cache)</span>}</Fact>
              <Fact label="Cost"><span className="tabular-nums">{fmtUsd(c.costUsd)}</span>{c.costUsd === null && <span className="block text-xs text-muted-foreground">No price known for this model (set one in Server admin › AI › Providers)</span>}</Fact>
              <Fact label="Latency"><span className="tabular-nums">{fmtMs(c.latencyMs)}</span></Fact>
              <Fact label="Status"><AiStatusBadge status={c.status} /></Fact>
            </Facts>
            {c.details && Object.keys(c.details).length > 0 && <JsonView className="mt-4" text={JSON.stringify(c.details)} label="Details" maxHeight="max-h-40" />}
          </SectionCard>
        </div>
      </div>
      <Bodies c={c} body={d.body} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ prompt and response
interface Msg { role?: string; content?: unknown; images?: { mediaType: string; bytes: number }[]; toolCalls?: unknown; tool_calls?: unknown; name?: string }
const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const hasTruncation = (v: unknown): boolean => typeof v === 'string' ? v.includes('…[truncated') : Array.isArray(v) ? v.some(hasTruncation) : isObj(v) ? Object.values(v).some(hasTruncation) : false

function Bodies({ c, body }: { c: AiCall; body: AiCallDetail['body'] }) {
  if (!body) {
    return <EmptyState icon={FileWarning} title="No prompt or response kept" variant="card">{c.status === 'refused' || c.status === 'budget' ? 'The call was stopped before it reached a model.' : 'This call was logged without its bodies.'}</EmptyState>
  }
  const raw = body.body
  const request = isObj(raw) ? (isObj(raw.request) ? raw.request : raw) : null
  const response = isObj(raw) && isObj(raw.response) ? raw.response : null
  const truncated = body.truncated || hasTruncation(raw)
  return (
    <>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Eye className="mt-px size-3.5 shrink-0" aria-hidden />Opening this call was recorded in the activity log. Secrets and image data are never kept.</p>
      {truncated && <p className="rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300" data-testid="ai-call-truncated">Truncated: the stored body was shortened to fit 256 KB ({formatBytes(body.bytes)} kept). Long texts end with “…[truncated]”.</p>}
      <div className="grid items-start gap-6 @6xl:grid-cols-2">
        {request && <RequestSection request={request} />}
        {response && <ResponseSection response={response} />}
      </div>
      <SectionCard title="Raw body" description={`The stored body as JSON, ${formatBytes(body.bytes)}.`}>
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="sm" className="group gap-1" data-testid="ai-call-raw-toggle"><ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />Show the raw body</Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-3"><JsonView text={JSON.stringify(raw)} label="Body" meta={formatBytes(body.bytes)} /></CollapsibleContent>
        </Collapsible>
      </SectionCard>
    </>
  )
}

function Block({ title, text, testId, meta }: { title: ReactNode; text: string; testId?: string; meta?: ReactNode }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border bg-muted/30" data-testid={testId}>
      <div className="flex min-h-9 items-center justify-between gap-2 border-b bg-muted/40 py-1 pr-1 pl-3">
        <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{title}{meta && <span className="font-normal"> · {meta}</span>}</span>
        <CopyButton text={text} size="xs" variant="ghost" label="Copy" />
      </div>
      <pre className="max-h-[32rem] overflow-auto p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap">{text || <span className="text-muted-foreground">(empty)</span>}</pre>
    </div>
  )
}

function RequestSection({ request: r }: { request: Record<string, unknown> }) {
  const system = typeof r.system === 'string' ? r.system : r.system != null ? asText(r.system) : ''
  const messages = (Array.isArray(r.messages) ? r.messages : []) as Msg[]
  const tools = Array.isArray(r.tools) ? r.tools : []
  const rest = Object.fromEntries(Object.entries(r).filter(([k]) => !['system', 'messages', 'tools'].includes(k)))
  return (
    <div className="min-w-0" data-testid="ai-call-request">
      <SectionCard title="Prompt" description={`The system prompt, ${messages.length} message${messages.length === 1 ? '' : 's'}${tools.length ? ` and ${tools.length} tool${tools.length === 1 ? '' : 's'}` : ''}.`}>
        <div className="space-y-2.5">
          {system && <Block title="System prompt" text={system} testId="ai-call-system" meta={`${system.length.toLocaleString('en')} characters`} />}
          {messages.map((m, i) => (
            <Block key={i} title={<span className="capitalize">{m.role ?? 'message'}{m.name ? ` · ${m.name}` : ''}</span>} testId="ai-call-message"
              text={[asText(m.content ?? ''), m.toolCalls || m.tool_calls ? `Tool calls:\n${asText(m.toolCalls ?? m.tool_calls)}` : ''].filter(Boolean).join('\n\n')}
              meta={m.images?.length ? `${m.images.length} image${m.images.length === 1 ? '' : 's'} (not kept)` : undefined} />
          ))}
          {tools.length > 0 && <JsonView text={JSON.stringify(tools)} label={`Tools (${tools.length})`} maxHeight="max-h-60" />}
          {Object.keys(rest).length > 0 && <JsonView text={JSON.stringify(rest)} label="Options" maxHeight="max-h-60" />}
        </div>
      </SectionCard>
    </div>
  )
}

function ResponseSection({ response: r }: { response: Record<string, unknown> }) {
  const out = r.output ?? r.text ?? r.content
  const toolCalls = Array.isArray(r.toolCalls) ? r.toolCalls : []
  const err = isObj(r.error) ? r.error : null
  return (
    <div className="min-w-0" data-testid="ai-call-response">
      <SectionCard title="Response" description="What the model answered."
        actions={typeof r.stopReason === 'string' && <Badge variant="outline" className="font-mono text-[11px] font-normal" data-testid="ai-call-stop">stop: {r.stopReason}</Badge>}>
        <div className="space-y-2.5">
          {err && <Block title="Error" text={asText(err)} />}
          {out !== undefined && out !== null && (typeof out === 'string' ? <Block title="Text" text={out} testId="ai-call-output" /> : <JsonView text={JSON.stringify(out)} label="Output (JSON)" />)}
          {toolCalls.length > 0 && <div data-testid="ai-call-tool-calls"><JsonView text={JSON.stringify(toolCalls)} label={`Tool calls (${toolCalls.length})`} maxHeight="max-h-60" /></div>}
          {r.usage != null && <JsonView text={JSON.stringify(r.usage)} label="Usage (as the provider reported it)" maxHeight="max-h-40" />}
          {Array.isArray(r.fallbackFrom) && r.fallbackFrom.length > 0 && <JsonView text={JSON.stringify(r.fallbackFrom)} label="Models that failed first" maxHeight="max-h-40" />}
          {out == null && !err && !toolCalls.length && <p className="text-sm text-muted-foreground">No output.</p>}
        </div>
      </SectionCard>
    </div>
  )
}

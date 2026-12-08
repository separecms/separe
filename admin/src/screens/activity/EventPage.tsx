// 2026-11-16 (owner): one activity event on a page of its own, replacing the event drawer (0.34, TES-365): the project's
// /p/<pid>/<ds>/activity/<event-id>, Server admin › Activity (/instance/activity/<event-id>) and an organization's
// (/organizations/<oid>/settings/activity/<event-id>). The address can be shared and reloaded; the back link returns to
// the events with the same filters and page. Archived events have no detail route: they are read from the archived
// month's list (the address keeps ?archive=YYYY-MM).
// 0.121 (workstream H: "very clear what is what, including the details"): top to bottom, the header
// (a short title, the outcome, when, Copy link / Copy JSON / Export JSON); What happened in plain words (who did what
// to what, through which channel, the error's message and hint, the tool and the route a call_api reached, the
// arguments); the changes; the facts grouped once each (Who, with the person an agent acted for; Where; How; Origin);
// the technical ids in full; related events with this one marked; the event's JSON as a tree with copy and download.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { ChartNoAxesCombined, Download, FileText, History, SearchX, ShieldX, TriangleAlert } from 'lucide-react'
import { activityKeys, CATEGORY_LABEL, VIA_HINT, type ActivityEvent } from '@/lib/activity'
import { countryName } from '@/lib/identity'
import { fmtClock, fmtDateTime, fmtFull, displayTz, setDisplayTz } from '@/lib/analytics-filters'
import { useOptionalProject } from '@/lib/project'
import { changedFields, changeText, eventChanges, eventSentence, fieldLabel, searchWithout, sentenceText } from '@/lib/detail-pages'
import { saveBlob } from '@/lib/download'
import { ago } from '@/lib/time'
import { ApiError } from '@/lib/api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CopyButton, ErrorState, SectionCard } from '@/components/app/common'
import { JsonTree } from '@/components/app/JsonTree'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton } from '@/components/app/detail-page'
import { cn } from '@/lib/utils'
import { ActorAvatar, actorName, behalfName, channelName, DocumentList, OutcomeBadge, targetPath } from './parts'
import { useActivityFilters, useActivitySource } from './source'
import { clientDevice } from '@/components/client-details/ClientSummary' // TES-700

/** The event's address on this Activity page, keeping the list's search (filters, page). */
export const useEventHref = () => {
  const src = useActivitySource()
  const { search } = useLocation()
  return (id: string) => `${src.path(encodeURIComponent(id))}${searchWithout(search)}`
}

export function EventPage({ id }: { id: string }) {
  const src = useActivitySource()
  const { f, query, params } = useActivityFilters()
  setDisplayTz(f.tz) // before anything renders a time: the zone the events list uses
  const { search } = useLocation()
  const back = <BackLink to={`${src.path()}${searchWithout(search)}`} testId="event-back">Activity</BackLink>
  const archived = !!f.archive
  // Archived events have no detail route: read the month's page the list showed (same filters, page and size).
  const page = Math.max(1, Number(params.get('page')) || 1)
  const pageSize = Number(params.get('pageSize')) || 50
  const q = useQuery({
    queryKey: activityKeys.of(src.key, 'event', archived ? { id, query, page, pageSize } : id),
    queryFn: async () => {
      if (!archived) return src.api.event(id)
      const r = await src.api.list({ ...query, page, pageSize, sort: 'time', order: 'desc' })
      const hit = r.items.find((x) => x.id === id)
      if (!hit) throw new ApiError(404, { code: 'not_found', message: `Event ${id} is not on this page of the archive` })
      return { ...hit, archived: true }
    },
    retry: false,
  })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <DetailMissing back={back} testId="event-page" missing={missing} icon={SearchX} title="Event not found" heading="Event"
        backTo={`${src.path()}${searchWithout(search)}`} backLabel="Back to Activity" error={q.error} onRetry={() => q.refetch()}>
        {archived ? 'Open it again from the archived month\'s list.' : 'It may be older than the retention period (search the Archive tab for its month) or outside what you may read.'}
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the event" testId="event-page" cards={3} />
  return <EventBody e={q.data} back={back} />
}

/** The event as the API returned it (the detail's own fields included), for Copy and Export. */
const eventJson = (e: ActivityEvent) => JSON.stringify(e.raw ?? e, null, 2)

/**
 * A short title of what happened: the server's sentence without the error message an MCP failure appends (the message
 * has its own place under What happened).
 */
export function eventTitle(e: Pick<ActivityEvent, 'summary' | 'outcome' | 'action'>): string {
  if (e.outcome !== 'success' && (e.action.startsWith('mcp.') || e.action === 'request.denied')) { const i = e.summary.indexOf(': '); if (i > 0) return e.summary.slice(0, i) }
  return e.summary
}

function EventBody({ e, back }: { e: ActivityEvent; back: ReactNode }) {
  const src = useActivitySource()
  const loc = useLocation()
  const doc = targetPath(src, e)
  const isDoc = !!doc && (e.target?.type === 'document' || !!e.docType)
  const req = src.requestPath(e)
  const share = `${window.location.origin}/admin${loc.pathname}${loc.search}`
  const json = eventJson(e)
  const save = () => saveBlob(json + '\n', `${e.id}.json`, 'application/json')
  return (
    <div className="space-y-6" data-testid="event-page" data-state="ready" data-id={e.id} data-outcome={e.outcome}>
      <DetailHeader back={back} leading={<ActorAvatar e={e} size="lg" />}
        title={<span data-testid="event-title">{eventTitle(e)}</span>}
        badges={<>
          <OutcomeBadge e={e} showSuccess />
          <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{CATEGORY_LABEL[e.category] ?? e.category}</Badge>
          {e.count > 1 && <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{e.count} saves</Badge>}
          {e.archived && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">Archived</Badge>}
        </>}
        subtitle={<span data-testid="event-when"><time dateTime={e.ts}>{ago(e.ts)}</time> · <span className="tabular-nums">{fmtFull(e.ts)}</span> <span className="whitespace-nowrap">({displayTz()})</span></span>}
        actions={<>
          <CopyButton text={share} label="Copy link" size="sm" />
          <CopyButton text={json} label="Copy JSON" size="sm" />
          <Button size="sm" variant="outline" onClick={save} data-testid="export-json"><Download />Export JSON</Button>
        </>} />

      <WhatHappened e={e} doc={doc} isDoc={isDoc} req={req} />
      <Changes e={e} doc={isDoc ? doc : null} />
      {e.documents.length > 0 && (
        <SectionCard title={`${e.documents.length} document${e.documents.length === 1 ? '' : 's'}`} description="Each document this event touched, with its changed fields and its diff." bodyClassName="p-3 sm:p-3">
          <DocumentList e={e} docs={e.documents} />
        </SectionCard>
      )}
      <div className="grid items-stretch gap-6 md:grid-cols-2" data-testid="event-facts">
        <WhoCard e={e} />
        <WhereCard e={e} doc={doc} isDoc={isDoc} />
        <HowCard e={e} />
        <OriginCard e={e} />
      </div>
      <TechnicalIds e={e} />
      {!e.archived && <Related e={e} />}
      <JsonPanel json={json} value={e.raw ?? e} onSave={save} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ what happened
type Args = Record<string, unknown>
const argsOf = (e: ActivityEvent): Args | null => { const a = e.details?.args; return a && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length ? a as Args : null }
/** The route a call_api reached, or a refused HTTP request's route: "PATCH /v1/projects/…/i18n". */
function routeOf(e: ActivityEvent): { method: string; path: string } | null {
  const a = argsOf(e)
  if (e.tool === 'call_api' && typeof a?.method === 'string' && typeof a.path === 'string') return { method: a.method.toUpperCase(), path: a.path }
  const d = e.details ?? {}
  if (typeof d.method === 'string' && typeof d.route === 'string') return { method: d.method.toUpperCase(), path: d.route }
  return null
}

/** Who did what to what, through which channel, with what result: one sentence, the error, the tool, the route, the arguments. */
function WhatHappened({ e, doc, isDoc, req }: { e: ActivityEvent; doc: string | null; isDoc: boolean; req: string | null }) {
  const src = useActivitySource()
  const parts = eventSentence({ actor: actorName(e), behalf: behalfName(e), summary: eventTitle(e), targetLabel: e.target?.label ?? null, docType: e.docType, tool: e.tool, via: String(e.via) })
  const route = routeOf(e)
  const args = argsOf(e)
  const title = typeof e.details?.title === 'string' ? e.details.title : null
  const coalesced = e.count > 1 && e.firstTs
  const person = e.actor.onBehalfOf
  const personHref = person && !person.removed ? src.personPath?.(person.id) ?? null : null
  return (
    <SectionCard title="What happened" headingLevel={2}
      actions={<>
        {doc && <Button size="sm" variant="ghost" asChild><Link to={doc}><FileText />{isDoc ? 'Open document' : 'Open'}</Link></Button>}
        {isDoc && e.revision && <Button size="sm" variant="ghost" asChild><Link to={`${doc}?history=${encodeURIComponent(e.revision)}`} data-testid="open-diff"><History />Diff of this revision</Link></Button>}
        {req && <Button size="sm" variant="ghost" asChild><Link to={req} data-testid="open-request"><ChartNoAxesCombined />Open the request</Link></Button>}
      </>}>
      <div className="space-y-4" data-testid="event-what">
        <p className="text-base leading-relaxed" data-testid="event-summary" data-sentence={sentenceText(parts)}>
          {parts.map((p, i) => p.kind === 'actor' ? <strong key={i} className="font-semibold">{p.text}</strong>
            : p.kind === 'person' ? (personHref ? <Link key={i} to={personHref} className="font-semibold underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground" data-testid="event-person">{p.text}</Link> : <strong key={i} className="font-semibold" data-testid="event-person">{p.text}</strong>)
            : p.kind === 'target' ? (doc
              ? <Link key={i} to={doc} className="font-semibold underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" data-testid="event-sentence-target">{p.text}</Link>
              : <em key={i} className="font-semibold not-italic">{p.text}</em>)
            : p.kind === 'channel' ? <span key={i} className="text-muted-foreground">{p.text}</span>
            : <span key={i}>{p.text}</span>)}
          {e.details?.dryRun === true && <span className="text-muted-foreground"> (a dry run: nothing was saved)</span>}
        </p>
        {e.outcome !== 'success' && <Failure e={e} />}
        {(e.tool || route || coalesced || typeof e.details?.approval === 'string') && (
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
            {e.tool && <Pair label="Tool" testId="event-tool">{title ? <>{title} <code className="ml-1 font-mono text-xs text-muted-foreground">{e.tool}</code></> : <code className="font-mono text-xs">{e.tool}</code>}</Pair>}
            {route && <Pair label={e.tool === 'call_api' ? 'API route called' : 'Route'} testId="event-route"><code className="font-mono text-xs [overflow-wrap:anywhere]"><span className="font-semibold">{route.method}</span> {route.path}</code></Pair>}
            {coalesced && <Pair label="Saves">{e.count} saves from {fmtClock(e.firstTs!)} to {fmtClock(e.ts)}, folded into this event</Pair>}
            {typeof e.details?.approval === 'string' && <Pair label="Approval"><span className="font-mono text-xs">{e.details.approval}</span></Pair>}
          </dl>
        )}
        {args && <ArgList args={route && e.tool === 'call_api' ? withoutRoute(args) : args} />}
      </div>
    </SectionCard>
  )
}
const Pair = ({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) => (
  <div className="contents" data-testid={testId}>
    <dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">{label}</dt>
    <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}</dd>
  </div>
)

/** The error the caller got: its message, what to do (the hint), the code and the HTTP status. */
function Failure({ e }: { e: ActivityEvent }) {
  const denied = e.outcome === 'denied'
  const err = e.error
  const words = err?.code ? err.code.replace(/_/g, ' ') : null
  return (
    <Alert variant={denied ? 'default' : 'destructive'} data-testid="event-error" className={cn(denied && 'border-amber-500/40 bg-amber-500/5')}>
      {denied ? <ShieldX className="text-amber-700 dark:text-amber-300" /> : <TriangleAlert />}
      <AlertTitle className="[overflow-wrap:anywhere] whitespace-normal">{err?.message ?? (denied ? `Not allowed${words ? `: ${words}` : ''}` : `It failed${words ? `: ${words}` : ''}`)}</AlertTitle>
      <AlertDescription>
        {err?.hint && <p className="text-foreground/90" data-testid="event-hint"><span className="font-medium">What to do: </span>{err.hint}</p>}
        <p className="text-xs">
          {err?.code ? <>Error code <code className="font-mono">{err.code}</code></> : 'No error code was recorded'}
          {err?.status ? <> · HTTP {err.status}</> : null}
          {!err?.message && <> · Events recorded before 0.121 keep only the code.</>}
        </p>
      </AlertDescription>
    </Alert>
  )
}

/** call_api's method and path are the route above; the other arguments stay. */
const withoutRoute = (a: Args): Args => { const { method: _m, path: _p, ...rest } = a; return rest }

/** The call's arguments as recorded: ids and switches as given, content as its shape, secrets redacted. */
function ArgList({ args }: { args: Args }) {
  const rows = Object.entries(args).slice(0, 40)
  if (!rows.length) return null
  return (
    <div className="space-y-1.5" data-testid="event-args">
      <h3 className="text-xs font-medium text-muted-foreground">Arguments <span className="font-normal">(as recorded: content values are kept as their size, secrets are removed)</span></h3>
      <dl className="divide-y rounded-lg border">
        {rows.map(([k, v]) => (
          <div key={k} className="grid min-w-0 grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)] gap-3 px-3 py-1.5">
            <dt className="truncate font-mono text-xs text-muted-foreground" title={k}>{k}</dt>
            <dd className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]"><ArgValue v={v} /></dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
function ArgValue({ v }: { v: unknown }) {
  if (v === '[redacted]') return <Badge variant="secondary" className="h-5 px-1.5 font-sans text-[11px] font-normal">redacted</Badge>
  if (typeof v === 'string' && /^\[\d+ (characters|items)\]$/.test(v)) return <span className="font-sans text-muted-foreground">{v.slice(1, -1)}</span>
  if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as { keys?: unknown }).keys) && Object.keys(v).length === 1) {
    const keys = (v as { keys: string[] }).keys
    return <span className="font-sans text-muted-foreground">an object with {keys.length ? keys.slice(0, 12).join(', ') : 'no keys'}{keys.length > 12 ? ', …' : ''}</span>
  }
  if (typeof v === 'string') return <>{v}</>
  const t = JSON.stringify(v)
  return <>{t.length > 400 ? `${t.slice(0, 400)}…` : t}</>
}

// ------------------------------------------------------------------------------------------------ changes
/** Changes: before/after values when the event carries them, and the changed fields by their schema titles (the path on hover). */
function Changes({ e, doc }: { e: ActivityEvent; doc: string | null }) {
  const p = useOptionalProject()
  const schema = p && (!e.projectId || e.projectId === p.pid) ? p.schema : null
  const pairs = eventChanges(e.details)
  if (!pairs.length && !e.changes.length) return null
  const label = (path: string) => fieldLabel(path, e.docType, schema)
  const fields = changedFields(e.changes, label)
  return (
    <div data-testid="event-changes">
      <SectionCard title="Changes" description={pairs.length ? 'The values before and after, as the event recorded them.' : 'The log keeps which fields changed, never their values. The values are in the document\'s history.'}
        actions={doc && e.revision && <Button size="sm" variant="ghost" asChild><Link to={`${doc}?history=${encodeURIComponent(e.revision)}`}><History />Diff in History</Link></Button>}>
        <div className="space-y-4">
          {pairs.length > 0 && <BeforeAfter pairs={pairs} label={label} />}
          {e.changes.length > 0 && (
            <div className="space-y-1.5">
              {pairs.length > 0 && <h3 className="text-xs font-medium text-muted-foreground">Changed fields ({fields.length})</h3>}
              <ul className="grid gap-x-6 sm:grid-cols-2" aria-label={`Changed fields (${fields.length})`} data-testid="changed-fields">
                {fields.slice(0, 200).map((f) => (
                  <li key={f.path} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-dashed py-1.5 last:border-b-0 sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0" data-path={f.path}>
                    <span className="min-w-0 truncate text-sm" title={f.paths.join('\n')}>{f.label}{f.paths.length > 1 && <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">× {f.paths.length}</span>}</span>
                    <code className="max-w-[45%] shrink-0 truncate font-mono text-[11px] text-muted-foreground" title={f.paths.join('\n')}>{f.path}</code>
                  </li>
                ))}
              </ul>
              {fields.length > 200 && <p className="text-xs text-muted-foreground">and {fields.length - 200} more</p>}
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  )
}

function BeforeAfter({ pairs, label }: { pairs: ReturnType<typeof eventChanges>; label: (path: string) => string }) {
  return (
    <ul className="space-y-2" data-testid="event-before-after">
      {pairs.map((p, i) => (
        <li key={`${p.field}-${i}`} className="min-w-0 rounded-lg border">
          {p.field && <div className="flex items-baseline justify-between gap-3 border-b bg-muted/40 px-3 py-1.5 text-xs"><span className="font-medium">{label(p.field)}</span><code className="truncate font-mono text-[11px] text-muted-foreground">{p.field}</code></div>}
          <div className="grid gap-px bg-border sm:grid-cols-2">
            <div className="min-w-0 bg-card px-3 py-2"><div className="text-[11px] font-medium text-muted-foreground">Before</div><Value v={p.before} cls="text-red-700 dark:text-red-400" /></div>
            <div className="min-w-0 bg-card px-3 py-2"><div className="text-[11px] font-medium text-muted-foreground">After</div><Value v={p.after} cls="text-emerald-700 dark:text-emerald-400" /></div>
          </div>
        </li>
      ))}
    </ul>
  )
}
const Value = ({ v, cls }: { v: unknown; cls: string }) => {
  const t = changeText(v)
  return t ? <p className={cn('mt-0.5 font-mono text-xs break-all whitespace-pre-wrap', cls)}>{t}</p> : <p className="mt-0.5 text-xs text-muted-foreground italic">empty</p>
}

// ------------------------------------------------------------------------------------------------ facts
/** A card of facts: a heading, then one row per fact (label left, value right; stacked on phones). */
function FactCard({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="min-w-0 rounded-xl border bg-card" aria-labelledby={`${testId}-h`} data-testid={testId}>
      <h2 id={`${testId}-h`} className="border-b px-4 py-3 text-sm font-semibold sm:px-5">{title}</h2>
      <dl className="divide-y">{children}</dl>
    </section>
  )
}
function Fact({ label, children, testId, hint }: { label: string; children: ReactNode; testId?: string; hint?: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:px-5" data-testid={testId}>
      <dt className="text-xs text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</dd>
    </div>
  )
}

const ACTOR_KIND: Record<string, string> = { user: 'Person', token: 'API token', agent: 'Agent', system: 'The server itself', anonymous: 'Not signed in' }
const CREDENTIAL: Record<string, string> = {
  personal_token: 'Personal access token', oauth_connection: 'OAuth connection (several projects)', personal: 'Personal agent credential',
  oauth_grant: 'OAuth connection (one project)', project_token: 'Project token', organization_token: 'Organization token', instance_token: 'Instance token',
}
const TOKEN_KIND: Record<string, string> = { tok_: 'a project token', otk_: 'an organization token', itk_: 'an instance token' }

/** Who: the person or agent, for whom an agent acted, the credential, who created a token; an administrator acting as someone. */
function WhoCard({ e }: { e: ActivityEvent }) {
  const src = useActivitySource()
  const person = e.actor.onBehalfOf
  const personHref = person && !person.removed ? src.personPath?.(person.id) ?? null : null
  const cred = e.actor.credential
  const tokenKind = e.actor.id ? Object.entries(TOKEN_KIND).find(([p]) => e.actor.id!.startsWith(p))?.[1] : undefined
  const automation = e.details?.automation as { name?: string; run?: string } | undefined
  const agentish = e.actor.kind === 'agent' || e.actor.kind === 'token'
  return (
    <FactCard title="Who" testId="event-who">
      <Fact label={e.actor.kind === 'user' ? 'Person' : e.via === 'automation' ? 'Automation' : e.actor.kind === 'agent' ? 'Agent' : 'Actor'}>
        <span className="flex min-w-0 items-center gap-2">
          <ActorAvatar e={e} size="sm" />
          <span className="min-w-0"><span className="block font-medium">{actorName(e)}</span>
            <span className="block text-xs text-muted-foreground">{ACTOR_KIND[e.actor.kind] ?? e.actor.kind}{e.actor.email && ` · ${e.actor.email}`}</span></span>
        </span>
      </Fact>
      {person && (
        <Fact label="Acting for" testId="fact-behalf" hint={person.removed ? 'This account no longer exists; the name is the one the event recorded.' : 'The person whose connection the agent used: it acts with their access, narrowed by the connection.'}>
          {personHref ? <Link to={personHref} className="font-medium underline-offset-4 hover:underline">{person.name ?? 'A former member'}</Link> : <span className="font-medium">{person.name ?? 'A former member'}</span>}
          {person.email && <span className="text-muted-foreground"> · {person.email}</span>}
          {person.removed && <Badge variant="secondary" className="ml-1.5 h-5 px-1.5 text-[11px] font-normal">removed</Badge>}
        </Fact>
      )}
      {agentish && !person && e.via !== 'automation' && (
        <Fact label="Acting for" testId="fact-behalf">
          <span className="text-muted-foreground">No person: {tokenKind ?? "a token"}</span>
        </Fact>
      )}
      {agentish && e.via !== 'automation' && (cred || e.actor.label) && (
        <Fact label="Credential" testId="fact-credential" hint={cred?.exists === false ? 'Revoked or deleted since.' : undefined}>
          {e.actor.label ?? '–'}{cred && <span className="text-muted-foreground"> · {CREDENTIAL[cred.type] ?? cred.type}</span>}
        </Fact>
      )}
      {e.actor.createdBy && (
        <Fact label="Token created by" testId="fact-token-of">
          <span data-testid="event-token-owner">{e.actor.createdBy.name || e.actor.createdBy.email || e.actor.createdBy.id}{e.actor.createdBy.email && e.actor.createdBy.name ? <span className="text-muted-foreground"> · {e.actor.createdBy.email}</span> : null}</span>
        </Fact>
      )}
      {e.actor.as && <Fact label="Seeing as" hint="An administrator used the Studio as this person.">{e.actor.as.label ?? e.actor.as.id}</Fact>}
      {automation?.run && <Fact label="Automation run"><span className="font-mono text-xs">{automation.run}</span></Fact>}
    </FactCard>
  )
}

/** Where: the project, organization, dataset, target (linked) and revision. */
function WhereCard({ e, doc, isDoc }: { e: ActivityEvent; doc: string | null; isDoc: boolean }) {
  const src = useActivitySource()
  const p = useOptionalProject()
  const project = e.projectId ? e.projectName ?? src.projectName?.(e.projectId) ?? (p?.pid === e.projectId ? p.project.name : null) ?? e.projectId : null
  const targetKind = [e.target?.type, e.docType && e.docType !== e.target?.type ? e.docType : null].filter(Boolean).join(' · ')
  return (
    <FactCard title="Where" testId="event-where">
      <Fact label="Project">{project ?? <span className="text-muted-foreground">{e.organizationId ? 'The organization' : 'The server'}</span>}</Fact>
      {e.organizationName && src.scope === 'instance' && <Fact label="Organization">{e.organizationName}</Fact>}
      {e.dataset && <Fact label="Dataset"><span className="font-mono text-xs">{e.dataset}</span></Fact>}
      {(e.target?.id || e.target?.label) && e.target?.type !== 'tool' && (
        <Fact label="Target" testId="fact-target" hint={targetKind || undefined}>
          {doc ? <Link to={doc} className="font-medium underline-offset-4 hover:underline" data-testid="event-target-link">{e.target!.label ?? e.target!.id}</Link> : <span className="font-medium">{e.target!.label ?? e.target!.id}</span>}
        </Fact>
      )}
      {e.revision && <Fact label="Revision">{isDoc && doc ? <Link to={`${doc}?history=${encodeURIComponent(e.revision)}`} className="font-mono text-xs underline-offset-4 hover:underline">{e.revision}</Link> : <span className="font-mono text-xs">{e.revision}</span>}</Fact>}
    </FactCard>
  )
}

/** How: the channel, the client, the event type and its area. */
function HowCard({ e }: { e: ActivityEvent }) {
  const via = String(e.via)
  return (
    <FactCard title="How" testId="event-how">
      <Fact label="Channel" testId="fact-channel" hint={VIA_HINT[via]}>{channelName(e)}</Fact>
      {e.client && <Fact label="Client" testId="fact-client">{e.client}</Fact>}
      <Fact label="Event type" testId="fact-action"><code className="font-mono text-xs">{e.action}</code></Fact>
      <Fact label="Area">{CATEGORY_LABEL[e.category] ?? e.category}</Fact>
    </FactCard>
  )
}

/**
 * Origin: the IP address as stored (the privacy setting decides its form), the country and, for people in the Studio,
 * the browser and device the client details module recorded. Agents and scripts have no browser: their client is
 * their user agent.
 */
function OriginCard({ e }: { e: ActivityEvent }) {
  const country = countryName(e.clientDetails?.country)
  const studio = e.via === 'studio'
  // A browser only for people in the Studio; an agent or a script reads "A script" (TES-700), never "Browser".
  const device = e.clientDetails && (studio || e.clientDetails.device === 'script') ? clientDevice(e.clientDetails) : null
  if (!e.ip && !country && !device && !e.userAgent) return null // the server's own jobs come from nowhere
  return (
    <FactCard title="Origin" testId="event-origin">
      <Fact label="IP address" hint={e.ip ? 'As stored: the project\'s privacy setting decides whether it is shortened or hashed.' : undefined}>{e.ip ? <span className="font-mono text-xs">{e.ip}</span> : <span className="text-muted-foreground">Not recorded</span>}</Fact>
      {country && <Fact label="Country" testId="fact-country">{country}</Fact>}
      {device && <Fact label="Device" testId="fact-device">{device}</Fact>}
      {!studio && e.userAgent && <Fact label="Software"><span className="font-mono text-xs" title={e.userAgent}>{e.userAgent.length > 120 ? `${e.userAgent.slice(0, 120)}…` : e.userAgent}</span></Fact>}
    </FactCard>
  )
}

/** Every id of the event in full, each with Copy. */
function TechnicalIds({ e }: { e: ActivityEvent }) {
  const ids: [string, string | null | undefined, string][] = [
    ['Event', e.id, 'event-id'], ['Actor', e.actor.id, 'event-actor-id'], ['Person', e.actor.onBehalfOf?.id, 'event-person-id'], ['Request', e.requestId, 'event-request-id'],
    ['Target', e.target?.id, 'event-target-id'], ['Revision', e.revision, 'event-revision'], ['Project', e.projectId, 'event-project-id'],
  ]
  return (
    <SectionCard title="Technical ids" bodyClassName="p-0 sm:p-0">
      <dl className="divide-y" data-testid="event-ids">
        {ids.filter(([, v]) => !!v).map(([label, v, testId]) => (
          <div key={label} className="flex min-w-0 items-center gap-3 px-4 py-2 sm:px-5" data-testid={testId}>
            <dt className="w-20 shrink-0 text-xs text-muted-foreground">{label} id</dt>
            <dd className="min-w-0 flex-1 font-mono text-xs break-all">{v}</dd>
            <CopyButton text={v!} label={`Copy ${label.toLowerCase()} id`} size="icon-sm" variant="ghost" className="size-7 shrink-0 text-muted-foreground" />
          </div>
        ))}
      </dl>
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ related
/**
 * Related: the target's events (90 days) and what the same actor did 30 minutes either side, each list with this
 * event in its place, marked. Only the lists with other events show; when neither has any, one quiet line says so.
 */
function Related({ e }: { e: ActivityEvent }) {
  const src = useActivitySource()
  const { f } = useActivityFilters()
  const t = Date.parse(e.ts)
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const targetQ = useQuery({
    queryKey: activityKeys.of(src.key, 'related-target', e.id),
    queryFn: () => src.api.list({ range: '90d', tz: f.tz, target: e.target!.id!, page: 1, pageSize: 8, sort: 'time', order: 'desc' }),
    enabled: !!e.target?.id, retry: false,
  })
  const actorQ = useQuery({
    queryKey: activityKeys.of(src.key, 'related-actor', e.id),
    queryFn: () => src.api.list({ from: iso(Date.parse(e.firstTs ?? e.ts) - 30 * 60_000), to: iso(t + 30 * 60_000), tz: f.tz, actor: e.actor.id!, page: 1, pageSize: 8, sort: 'time', order: 'desc' }),
    enabled: !!e.actor.id, retry: false,
  })
  if (!e.target?.id && !e.actor.id) return null
  const withThis = (q: typeof targetQ) => {
    const others = q.data?.items.filter((x) => x.id !== e.id).slice(0, 6) ?? []
    return others.length ? [...others, e].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)) : []
  }
  const lists = [
    e.target?.id ? { key: 'target', title: `${e.target.label ?? 'This target'}, last 90 days`, q: targetQ, items: withThis(targetQ) } : null,
    e.actor.id ? { key: 'actor', title: `${actorName(e)}, 30 minutes either side`, q: actorQ, items: withThis(actorQ) } : null,
  ].filter((x) => !!x)
  if (lists.some((l) => l.q.isLoading)) return <div className="space-y-2" aria-busy="true" aria-label="Loading related events" data-testid="event-related" data-state="loading"><Skeleton className="h-5 w-40" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div>
  const failed = lists.find((l) => l.q.error)
  const shown = lists.filter((l) => l.items.length > 0)
  if (!shown.length && !failed) {
    return <p className="px-1 text-sm text-muted-foreground" data-testid="event-related" data-state="empty">No related events: nothing else {e.target?.id ? 'happened to this target in the last 90 days' : ''}{e.target?.id && e.actor.id ? ', and ' : ''}{e.actor.id ? `${actorName(e)} did nothing else 30 minutes either side` : ''}.</p>
  }
  return (
    <div data-testid="event-related" data-state="ready">
      <SectionCard title="Related events" bodyClassName="p-0 sm:p-0">
        <div className="divide-y">
          {failed && <div className="px-4 py-3 sm:px-5"><ErrorState error={failed.q.error} onRetry={() => failed.q.refetch()} /></div>}
          {shown.map((l) => <RelatedList key={l.key} title={l.title} items={l.items} current={e.id} />)}
        </div>
      </SectionCard>
    </div>
  )
}

function RelatedList({ title, items, current }: { title: string; items: ActivityEvent[]; current: string }) {
  const href = useEventHref()
  return (
    <section className="min-w-0 px-4 py-3 sm:px-5" aria-label={title}>
      <h3 className="mb-1.5 text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]">{title}</h3>
      <ul className="-mx-2">
        {items.map((x) => {
          const me = x.id === current
          const body = (
            <>
              <time dateTime={x.ts} className="w-24 shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{fmtDateTime(x.ts, false)}</time>
              <OutcomeBadge e={x} />
              <span className="min-w-0 flex-1 truncate text-sm">{x.summary}</span>
              <span className="hidden max-w-56 shrink-0 truncate text-xs text-muted-foreground sm:inline">{actorName(x)}{behalfName(x) && ` for ${behalfName(x)}`}</span>
            </>
          )
          return (
            <li key={x.id}>
              {me ? (
                <div aria-current="true" className="flex min-w-0 items-center gap-2.5 rounded-md bg-accent px-2 py-1.5" data-testid="related-current">{body}<span className="sr-only">(this event)</span></div>
              ) : (
                <Link to={href(x.id)} data-testid="related-event" className="flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none">{body}</Link>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ JSON
/** The event's JSON: a collapsible tree (keyboard: Tab to a toggle, Enter or Space) or the raw text, with Copy and Download. */
function JsonPanel({ json, value, onSave }: { json: string; value: unknown; onSave: () => void }) {
  const [mode, setMode] = useState<'tree' | 'raw'>('tree')
  return (
    <SectionCard title="Event JSON" description={<>As <code className="font-mono text-xs">GET …/activity/&lt;id&gt;</code> and the <code className="font-mono text-xs">get_activity_event</code> tool return it.</>}
      bodyClassName="p-0 sm:p-0"
      actions={<>
        <ToggleGroup type="single" size="sm" variant="outline" spacing={0} value={mode} onValueChange={(v) => v && setMode(v as 'tree' | 'raw')} aria-label="JSON view">
          <ToggleGroupItem value="tree" className="h-8 px-2.5 text-xs" data-testid="json-tree-mode">Tree</ToggleGroupItem>
          <ToggleGroupItem value="raw" className="h-8 px-2.5 text-xs" data-testid="json-raw-mode">Raw</ToggleGroupItem>
        </ToggleGroup>
        <CopyButton text={json} label="Copy JSON" size="sm" variant="ghost" />
        <Button size="sm" variant="ghost" onClick={onSave}><Download />Export JSON</Button>
      </>}>
      <div className="max-h-[32rem] overflow-auto bg-muted/30 p-4" data-testid="raw-json" data-mode={mode}>
        {mode === 'tree' ? <JsonTree value={value} openDepth={1} label="Event JSON" redacted="[redacted]" /> : <pre className="font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">{json}</pre>}
      </div>
    </SectionCard>
  )
}


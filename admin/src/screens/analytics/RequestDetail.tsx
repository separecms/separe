// TES-357: one request on its own page (Server admin › Analytics › Requests and a project's Analytics › Requests):
// a summary header, then Overview, Timing (waterfall), Request, Error, Query and Related, newer / older within the
// browser's filter, and copy as curl or fetch. 0.32: source, client, origin, tag and the document types, each a link to
// the requests with the same value. TES-517 (0.70): headers and bodies are never stored (debug capture and replay are gone).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Code2, ExternalLink, Lightbulb, ScrollText, Sparkles, Timer } from 'lucide-react'
import { analyticsKeys, fmtBytes, fmtClock, fmtMs, GROUP_LABEL, ACTOR_KIND_LABEL, requestsApi, type Dim, type RequestDetail, type RequestRow } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CopyButton, EmptyState, ErrorState, Kbd, copy } from '@/components/app/common'
import { CodeEditor } from '@/components/app/CodeEditor'
import { ago } from '@/lib/time'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { METHOD_CLS, SourceBadge, StatusCode, useFilters, useTabLink } from './shared'
import { JsonView } from './JsonView'
import { AddressMenu } from '@/screens/security/AddressMenu' // TES-767
import { formatGroq } from '@separecms/groq-format' // the server's formatter (src/query/format.ts), shared with Queries
import { PHASE_LABEL, curlFor, fetchFor, queryPairs, requestFilter, timeWithZone } from './request-utils'

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

export function RequestDetailPage({ id, listPath, detailPath, queryPath }: { id: number; listPath: string; detailPath: (id: number) => string; queryPath: (fp: string) => string }) {
  const src = useAnalyticsSource()
  const api = useMemo(() => requestsApi(src.api.base), [src.api.base])
  const { queryWithHidden, params } = useFilters()
  const loc = useLocation()
  const navigate = useNavigate()
  // One request opens whatever its source: the default "Studio hidden" would make a Studio request "not found".
  const filter = useMemo(() => requestFilter(params, queryWithHidden), [params, queryWithHidden])
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'request', { id, filter }), queryFn: () => api.detail(id, filter), retry: false })
  const [tab, setTab] = useState('overview')
  useEffect(() => { setTab('overview') }, [id])
  const back = `${listPath}${loc.search}`
  const go = (to: number | null | undefined) => { if (to) navigate(`${detailPath(to)}${loc.search}`) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector('[role=dialog]')) return
      if ((e.key === 'j' || e.key === 'k') && q.data?.request.id !== id) return // still loading this request
      if (e.key === 'j') go(q.data?.navigation.older)
      else if (e.key === 'k') go(q.data?.navigation.newer)
      else if (e.key === 'Escape' || e.key === 'u') navigate(back)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const nav = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to={back}><ArrowLeft />All requests</Link></Button>
      <div className="flex items-center gap-1" role="group" aria-label="Within the current filter">
        <Button variant="outline" size="sm" disabled={!q.data?.navigation.newer} onClick={() => go(q.data?.navigation.newer)} aria-keyshortcuts="k"><ChevronLeft />Newer<Kbd className="ml-1 hidden sm:inline-flex">k</Kbd></Button>
        <Button variant="outline" size="sm" disabled={!q.data?.navigation.older} onClick={() => go(q.data?.navigation.older)} aria-keyshortcuts="j">Older<Kbd className="ml-1 hidden sm:inline-flex">j</Kbd><ChevronRight /></Button>
      </div>
    </div>
  )
  if (q.isLoading) return <div className="space-y-4" aria-busy="true">{nav}<Skeleton className="h-36" /><Skeleton className="h-9 w-96 max-w-full" /><Skeleton className="h-64" /></div>
  if (q.error || !q.data) {
    return <div className="space-y-4">{nav}{(q.error as { status?: number })?.status === 404
      ? <EmptyState icon={ScrollText} title="Request not found" variant="card">It may be outside your datasets or older than the log keeps requests. <Link className="underline" to={back}>Back to the requests</Link></EmptyState>
      : <ErrorState error={q.error} onRetry={() => q.refetch()} />}</div>
  }
  const d = q.data
  const r = d.request
  const isError = r.status >= 400 || !!r.error
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return (
    <div className="space-y-4" data-testid="request-detail">
      {nav}
      <RequestSummary d={d} projectName={src.instance ? src.projectName : undefined} actions={
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" variant="outline"><Code2 />Copy as<ChevronDown className="size-3.5 opacity-60" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => copy(curlFor(d, origin), 'curl command copied')}>curl</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => copy(fetchFor(d, origin), 'fetch() call copied')}>fetch (JavaScript)</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      } />
      <Tabs value={tab} onValueChange={setTab}>
        <div className="-mx-4 overflow-x-auto overflow-y-hidden px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
          <TabsList aria-label="Request sections">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="timing">Timing</TabsTrigger>
            <TabsTrigger value="request">Request</TabsTrigger>
            {isError && <TabsTrigger value="error" className="data-[state=inactive]:text-red-700 dark:data-[state=inactive]:text-red-400">Error</TabsTrigger>}
            {d.query && <TabsTrigger value="query">Query</TabsTrigger>}
            <TabsTrigger value="related">Related{d.related.sameRequestId.length + d.related.sameActor.length ? ` (${d.related.sameRequestId.length + d.related.sameActor.length})` : ''}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview" className="mt-4"><Overview d={d} queryPath={queryPath} /></TabsContent>
        <TabsContent value="timing" className="mt-4"><Waterfall r={r} /></TabsContent>
        <TabsContent value="request" className="mt-4 space-y-4">
          <Section title="URL">
            <div className="flex min-w-0 items-start gap-2 rounded-lg border bg-muted/30 p-3 font-mono text-xs break-all">
              <span className={cn('shrink-0 font-semibold', METHOD_CLS[r.method])}>{r.method}</span>
              <span className="min-w-0 flex-1">{r.path ?? r.route}{r.query && <span className="text-muted-foreground">?{r.query}</span>}</span>
              <CopyButton text={`${r.path ?? r.route}${r.query ? `?${r.query}` : ''}`} size="icon-sm" variant="ghost" label="Copy path" />
            </div>
          </Section>
          <Section title="Query parameters">
            {queryPairs(r.query).length ? <KeyValues rows={queryPairs(r.query)} label="Query parameters" /> : <p className="text-sm text-muted-foreground">None.</p>}
          </Section>
          <p className="text-sm text-muted-foreground" data-testid="request-not-stored">
            Headers and bodies are never stored.{r.requestBytes != null ? ` The request body was ${fmtBytes(r.requestBytes)}.` : ''}{r.bytes != null ? ` The response was ${fmtBytes(r.bytes)}.` : ''}
          </p>
        </TabsContent>
        {isError && <TabsContent value="error" className="mt-4"><ErrorPanel r={r} /></TabsContent>}
        {d.query && <TabsContent value="query" className="mt-4"><QueryPanel d={d} queryPath={queryPath} /></TabsContent>}
        <TabsContent value="related" className="mt-4 space-y-6">
          <Section title="Same request id" description={r.requestId ? `Other requests that carried ${r.requestId} (a client's correlation id, or retries).` : undefined}>
            <MiniList rows={d.related.sameRequestId} detailPath={detailPath} search={loc.search} empty="No other request has this request id." />
          </Section>
          <Section title="Same actor, 5 minutes either side" description="What else this token, agent, user or anonymous client did around this time.">
            <MiniList rows={d.related.sameActor} detailPath={detailPath} search={loc.search} empty="No other requests from this actor around this time." />
          </Section>
        </TabsContent>
      </Tabs>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ summary
export function RequestSummary({ d, projectName, actions }: { d: RequestDetail; projectName?: (id: string) => string | null; actions: ReactNode }) {
  const r = d.request
  const who = r.actorLabel ?? ACTOR_KIND_LABEL[r.actorKind] ?? r.actorKind
  return (
    <section className="min-w-0 rounded-xl border bg-card" aria-label="Request summary">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-sm sm:text-base">
            <span className={cn('font-semibold', METHOD_CLS[r.method])}>{r.method}</span>
            <span className="min-w-0 font-medium break-all">{r.path ?? r.route}</span>
          </h2>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>Route <code className="font-mono">{r.route}</code></span><span aria-hidden>·</span><span>{GROUP_LABEL[r.group] ?? r.group}</span>
            {r.tool && <><span aria-hidden>·</span><span>MCP tool <code className="font-mono">{r.tool}</code></span></>}
          </p>
          <p className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="request-sources">
            <SourceBadge source={r.source} />
            {r.client && <FilterLink dim="client" value={r.client} />}
            {r.origin && <FilterLink dim="origin" value={r.origin} />}
            {r.tag && <FilterLink dim="tag" value={r.tag} prefix="tag" />}
            {r.types?.map((t) => <FilterLink key={t} dim="type" value={t} prefix="type" />)}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      </div>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-b-xl border-t bg-border sm:grid-cols-3 2xl:grid-cols-6">
        <Stat label="Status"><span className="flex items-center gap-2"><StatusCode status={r.status} />{r.error && <code className="truncate font-mono text-xs text-red-700 dark:text-red-400">{r.error}</code>}</span></Stat>
        <Stat label="Duration"><span className={cn('font-mono tabular-nums', r.ms >= 500 ? 'text-red-700 dark:text-red-400' : r.ms >= 100 ? 'text-amber-800 dark:text-amber-300' : '')}>{fmtMs(r.ms)}</span></Stat>
        <Stat label="Time"><span className="block font-mono text-xs break-words" title={r.time}>{timeWithZone(r.time)}</span><span className="text-xs text-muted-foreground">{ago(r.time)}</span></Stat>
        <Stat label="Who"><span className="block truncate" title={r.actor ?? undefined}>{who}</span><span className="text-xs text-muted-foreground">{ACTOR_KIND_LABEL[r.actorKind] ?? r.actorKind}</span></Stat>
        <Stat label={projectName ? 'Project / dataset' : 'Dataset'}>
          <span className="block truncate">{projectName ? `${r.project ? projectName(r.project) ?? r.project : 'Instance'}${r.dataset ? ` / ${r.dataset}` : ''}` : r.dataset ?? '–'}</span>
        </Stat>
        <Stat label="Request id">
          {r.requestId ? <span className="flex min-w-0 items-center gap-1"><code className="truncate font-mono text-xs" data-testid="request-id">{r.requestId}</code><CopyButton text={r.requestId} size="icon-sm" variant="ghost" label="Copy request id" /></span> : <span className="text-muted-foreground">–</span>}
        </Stat>
      </dl>
    </section>
  )
}
/** A value that opens the request list filtered to it ("all requests with this tag"). */
function FilterLink({ dim, value, prefix, plain }: { dim: Dim; value: string; prefix?: string; plain?: boolean }) {
  const link = useTabLink()
  return (
    <Link to={link('requests', { [dim]: value, [`not.${dim}`]: null })} title={`All requests with ${dim} ${value}`}
      className={cn('min-w-0 truncate font-mono text-xs underline-offset-2 hover:underline', !plain && 'inline-flex h-5 items-center rounded border bg-muted/40 px-1.5 text-muted-foreground hover:text-foreground')}>
      {prefix && <span className="mr-1 font-sans opacity-70">{prefix}</span>}{value}
    </Link>
  )
}
function Stat({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0 bg-card px-4 py-2.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-0.5 min-w-0 text-sm">{children}</dd></div>
}

// ------------------------------------------------------------------------------------------------ sections
function Section({ title, description, children, actions }: { title: string; description?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><h3 className="text-sm font-semibold">{title}</h3>{description && <p className="text-xs text-muted-foreground">{description}</p>}</div>
        {actions}
      </div>
      {children}
    </section>
  )
}

function KeyValues({ rows, label }: { rows: [string, ReactNode][]; label: string }) {
  return (
    <div className="overflow-hidden rounded-lg border">
      <table className="w-full table-fixed text-xs" aria-label={label}>
        <tbody className="divide-y">
          {rows.map(([k, v], i) => (
            <tr key={`${k}-${i}`} className="align-top">
              <th scope="row" className="w-1/3 px-3 py-1.5 text-left font-mono font-medium break-all text-muted-foreground sm:w-56">{k}</th>
              <td className={cn('px-3 py-1.5 font-mono break-all', v === '[redacted]' && 'text-amber-800 dark:text-amber-300')}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Overview({ d, queryPath }: { d: RequestDetail; queryPath: (fp: string) => string }) {
  const r = d.request
  const rows: [string, ReactNode][] = [
    ['Status', <span key="s" className="flex items-center gap-2"><StatusCode status={r.status} />{r.errorMessage && <span className="truncate">{r.errorMessage}</span>}</span>],
    ['Duration', fmtMs(r.ms)],
    ['Response size', fmtBytes(r.bytes)],
    ['Request size', r.requestBytes != null ? fmtBytes(r.requestBytes) : '–'],
    ['Query cache', r.cache ?? '–'],
    ['Firewall', r.firewall ? `${r.firewall.action === 'rate_limit' ? 'rate-limited' : r.firewall.action}${r.firewall.rule ? ` · rule ${r.firewall.rule}` : ''}` : 'allowed'],
    ['Source', r.source ? <SourceBadge key="src" source={r.source} /> : '–'],
    ['Client', r.client ? <FilterLink key="cl" dim="client" value={r.client} plain /> : '–'],
    ['Origin', r.origin ? <FilterLink key="or" dim="origin" value={r.origin} plain /> : '–'],
    ['Tag', r.tag ? <FilterLink key="tg" dim="tag" value={r.tag} plain /> : '–'],
    ['Document types', r.types?.length ? <span key="ty" className="flex flex-wrap gap-1.5">{r.types.map((t) => <FilterLink key={t} dim="type" value={t} plain />)}</span> : '–'],
    ['Who', `${r.actorLabel ?? '–'} (${ACTOR_KIND_LABEL[r.actorKind] ?? r.actorKind})`],
    ['Actor id', r.actor ? <code key="a" className="font-mono text-xs">{r.actor}</code> : '–'],
    ['Client IP', r.ip ? <AddressMenu key="ip" ip={r.ip} /> : 'not stored'], // TES-767: Open in Live traffic, Block…
    ['User agent', r.userAgent ?? '–'],
    ['Referer', r.referer ?? '–'],
    ['MCP tool', r.tool ?? '–'],
    ['Query fingerprint', r.fingerprint ? <Link key="f" to={queryPath(r.fingerprint)} className="font-mono text-xs underline-offset-2 hover:underline">{r.fingerprint}</Link> : '–'],
  ]
  if (r.errorId) rows.splice(1, 0, ['Error id', <code key="e" className="font-mono text-xs">{r.errorId}</code>])
  return (
    <dl className="grid min-w-0 gap-x-8 rounded-xl border bg-card text-sm md:grid-cols-2" data-testid="request-overview">
      {rows.map(([k, v]) => <div key={k} className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 border-b px-4 py-2 last:border-b-0 md:[&:nth-last-child(2):nth-child(odd)]:border-b-0"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
    </dl>
  )
}

// ------------------------------------------------------------------------------------------------ timing
/** Axis labels with enough precision for short requests (0.08 ms steps would all read "0.1 ms"). */
const tick = (v: number, total: number) => (total < 1 ? `${v.toFixed(2)} ms` : total < 10 ? `${v.toFixed(1)} ms` : fmtMs(v))
export function Waterfall({ r }: { r: RequestDetail['request'] }) {
  const total = Math.max(r.ms, 0.01)
  const phases = [...(r.timing ?? [])].sort((a, b) => a.start - b.start)
  const known = phases.reduce((a, p) => a + p.ms, 0)
  const rest = Math.max(0, total - known)
  const rows = [{ name: 'Request (total)', start: 0, ms: total, cls: 'bg-foreground/25' },
    ...phases.map((p) => ({ name: PHASE_LABEL[p.name] ?? p.name, start: p.start, ms: p.ms, cls: p.name === 'auth' ? 'bg-violet-500' : p.name === 'query.cache' ? 'bg-emerald-500' : 'bg-sky-500' })),
    { name: 'Handler and response (the rest)', start: null as number | null, ms: rest, cls: 'bg-amber-500' }]
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  return (
    <div className="space-y-3">
      <div className="min-w-0 rounded-xl border bg-card p-4" role="img" aria-label={`Timing: ${rows.map((x) => `${x.name} ${fmtMs(x.ms)}`).join(', ')}`} data-testid="waterfall">
        <div className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3.5rem] gap-x-3 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_4rem]">
          <span /><div className="relative mb-1 h-4 text-[10px] text-muted-foreground">{ticks.map((t) => <span key={t} className={cn('absolute -translate-x-1/2 whitespace-nowrap tabular-nums', t === 0 && 'translate-x-0', t === 1 && '-translate-x-full')} style={{ left: `${t * 100}%` }}>{tick(total * t, total)}</span>)}</div><span />
          {rows.map((x) => {
            const left = x.start === null ? Math.min(100, (Math.max(0, total - x.ms) / total) * 100) : Math.min(100, (x.start / total) * 100)
            const width = Math.max(0.6, Math.min(100 - left, (x.ms / total) * 100))
            return (
              <div key={x.name} className="contents">
                <span className="truncate py-1.5 text-xs">{x.name}</span>
                <div className="relative my-1.5 h-3.5 rounded bg-muted/60">
                  {ticks.slice(1, -1).map((t) => <span key={t} className="absolute inset-y-0 w-px bg-border" style={{ left: `${t * 100}%` }} aria-hidden />)}
                  <span className={cn('absolute inset-y-0 rounded', x.cls)} style={{ left: `${left}%`, width: `${width}%` }} />
                </div>
                <span className="py-1.5 text-right font-mono text-xs tabular-nums">{fmtMs(x.ms)}</span>
              </div>
            )
          })}
        </div>
      </div>
      <p className="flex items-start gap-2 text-xs text-muted-foreground"><Timer className="mt-0.5 size-3.5 shrink-0" />
        {phases.length ? 'Measured on the server, from the first middleware to the response. Query phases are the first query of the request; the rest is the route handler, other middleware and writing the response.' : 'No phases were recorded for this request (requests logged before 0.31 have only the total).'}</p>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ error
function ErrorPanel({ r }: { r: RequestDetail['request'] }) {
  return (
    <div className="space-y-4" data-testid="request-error">
      <div className="space-y-2 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
        <div className="flex flex-wrap items-center gap-2"><StatusCode status={r.status} />{r.error && <code className="rounded bg-red-500/10 px-1.5 py-0.5 font-mono text-xs text-red-800 dark:text-red-300">{r.error}</code>}</div>
        <p className="text-sm font-medium break-words">{r.errorMessage ?? 'The response did not say why.'}</p>
        {r.errorHint && <p className="flex items-start gap-2 text-sm text-muted-foreground"><Lightbulb className="mt-0.5 size-4 shrink-0 text-amber-500" />{r.errorHint}</p>}
        {r.errorId && <p className="flex flex-wrap items-center gap-2 text-sm">Error id <code className="font-mono text-xs">{r.errorId}</code><CopyButton text={r.errorId} size="xs" variant="ghost" label="Copy" /><span className="text-xs text-muted-foreground">The client got this id in the response body; the server log has the same id.</span></p>}
      </div>
      {r.errorDetails != null && <JsonView text={JSON.stringify(r.errorDetails)} label="details" />}
      {r.stack && (
        <Section title="Stack trace" description="Server side, for admins only. Secrets are redacted.">
          <pre className="max-h-96 overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap" data-testid="stack">{r.stack}</pre>
        </Section>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ query
function QueryPanel({ d, queryPath }: { d: RequestDetail; queryPath: (fp: string) => string }) {
  const src = useAnalyticsSource()
  const qi = d.query!
  const text = qi.text ? formatGroq(qi.text) : null
  const play = qi.text && d.request.dataset ? src.playground({ project: d.request.project, dataset: d.request.dataset, query: qi.text, params: qi.params ?? undefined }) : null
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {qi.fingerprint && <Button asChild size="sm" variant="outline"><Link to={queryPath(qi.fingerprint)}><Sparkles />Query {qi.fingerprint.slice(0, 8)}… statistics</Link></Button>}
        {play && <Button asChild size="sm" variant="outline"><Link to={play}><ExternalLink />Open in the Query playground</Link></Button>}
      </div>
      {text ? (
        <Section title="GROQ" description={qi.source === 'sample' ? 'A sample of this query fingerprint: the text of a POST query is not logged per request.' : 'From the request\'s query string.'}
          actions={<CopyButton text={qi.text!} size="xs" variant="ghost" label="Copy query" />}>
          <CodeEditor value={text} onChange={() => {}} readOnly label="GROQ query" minHeight={Math.min(420, text.split('\n').length * 20 + 28)} />
        </Section>
      ) : <p className="text-sm text-muted-foreground">The query text was not logged for this request.</p>}
      {qi.params && Object.keys(qi.params).length > 0 && <JsonView text={JSON.stringify(qi.params)} label="Parameters" maxHeight="max-h-64" />}
      {qi.normalized && qi.normalized !== qi.text && (
        <Section title="Fingerprint text" description="The query with literal values replaced by ?, which groups its runs in Queries.">
          <pre className="overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs break-all whitespace-pre-wrap">{qi.normalized}</pre>
        </Section>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ related
function MiniList({ rows, detailPath, search, empty }: { rows: RequestRow[]; detailPath: (id: number) => string; search: string; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
      {rows.map((x) => (
        <li key={x.id}>
          <Link to={`${detailPath(x.id)}${search}`} className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-1.5 text-xs outline-none hover:bg-muted/50 focus-visible:bg-accent">
            <span className="font-mono text-muted-foreground tabular-nums">{fmtClock(x.time)}</span>
            <span className="min-w-0 truncate font-mono"><span className={cn('mr-1.5 font-semibold', METHOD_CLS[x.method])}>{x.method}</span>{x.path ?? x.route}</span>
            <StatusCode status={x.status} />
            <span className="w-14 text-right font-mono tabular-nums">{fmtMs(x.ms)}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

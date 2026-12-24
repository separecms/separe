// WS-A (TES-254): query playground. Runs GROQ-lite through the project's query API (POST /p/:pid/v1/data/query/:dataset)
// as the signed-in user, so read permissions, dataset scopes and private types apply exactly as for any other client.
// Query, params, perspective and dataset live in the URL (shareable); results as a tree, a table or raw JSON, with
// server time, round trip, cache status and size. The analytics query detail opens fingerprints here.
// VV: a Builder | GROQ switch. The builder (QueryBuilder.tsx, builder.ts) writes the GROQ and its parameters; the GROQ
// text is what runs. TES-756: with the GraphQL API module on, a third mode runs GraphQL (GraphqlPane.tsx).
// Editing it by hand leaves the builder until "Start over from the builder" (no reverse parsing).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { BookOpen, Braces, Check, Database, Eye, Link2, Loader2, PencilLine, Play, Rows3, SquareFunction, SquareTerminal, TableProperties, Wand2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { ApiError, getCsrf, studioHeaders } from '@/lib/api'
import { paramNames, paramsFor, playgroundSearch, PERSPECTIVES, type Perspective } from '@/lib/playground'
import { useReleases } from '@/lib/releases' // TES-010
import { fmtBytes, fmtMs } from '@/lib/analytics'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { DataTable, type Column } from '@/components/app/data-table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CodeBlock, copy, CopyButton, EmptyState, ErrorState, Page, PageHeader } from '@/components/app/common'
import { CodeEditor, highlight } from '@/components/app/CodeEditor'
import { HIGHLIGHT_LIMIT } from '@/lib/highlight'
import { JsonTree } from '@/components/app/JsonTree'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { GROQ_FUNCTIONS, functionName } from '@/lib/groq-functions'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { QueryBuilder } from './QueryBuilder'
import { GraphqlPane } from './GraphqlPane'
import { decodeState, defaultState, encodeState, generate, type BuilderContext, type BuilderState } from './builder'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776

interface Run { result: unknown; serverMs: number | null; roundTripMs: number; cache: string | null; bytes: number; at: number; query: string; dataset: string; perspective: Perspective }
type View = 'tree' | 'table' | 'json'
type Mode = 'builder' | 'groq' | 'graphql'
const MODE_KEY = 'separe.query.mode'
const storedMode = (): Mode | null => { try { const v = localStorage.getItem(MODE_KEY); return v === 'builder' || v === 'groq' || v === 'graphql' ? v : null } catch { return null } }

/** Schema screen: the result as highlighted JSON (the Studio's code colours); very large results stay plain text. */
function jsonText(v: unknown) {
  const text = JSON.stringify(v, null, 2) ?? 'undefined'
  return text.length <= HIGHLIGHT_LIMIT ? highlight(text, 'json') : text
}

const OBJECT_HINT = 'Write a JSON object, e.g. { "slug": "hello" }'
/** A JSON object typed by hand; empty is no values. */
function jsonObject(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!text.trim()) return { ok: true, value: {} }
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true, value: v } : { ok: false, error: OBJECT_HINT }
  } catch (e) { return { ok: false, error: (e as Error).message } }
}

export function QueryPlayground() {
  const p = useProject()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const docTypes = useMemo(() => p.schema.types.filter((t) => t.type === 'document' && p.canReadType(t.name)).map((t) => t.name), [p])
  const bctx = useMemo((): BuilderContext => ({ schema: p.schema, locales: p.locales, defaultLocale: p.defaultLocale, types: docTypes }), [p.schema, p.locales, p.defaultLocale, docTypes])
  const [builder, setBuilder] = useState<BuilderState>(() => {
    const fromUrl = decodeState(params.get('builder'))
    if (fromUrl && (fromUrl.type === '' || docTypes.includes(fromUrl.type))) return { ...fromUrl, lang: fromUrl.lang || p.defaultLocale }
    const firstType = ['post', 'page', 'article'].find((t) => docTypes.includes(t)) ?? docTypes[0] ?? ''
    return defaultState(firstType, bctx)
  })
  const graphqlOn = p.moduleOn('graphql')
  const [chosen, setModeState] = useState<Mode>(() => (params.has('graphql') ? 'graphql' : params.get('builder') ? 'builder' : params.get('query') ? 'groq' : storedMode() ?? 'builder'))
  const mode: Mode = chosen === 'graphql' && !graphqlOn ? 'groq' : chosen
  const inGraphql = mode === 'graphql'
  const [gql, setGql] = useState(() => params.get('graphql') ?? '')
  const [variables, setVariables] = useState(() => params.get('variables') ?? '')
  const generated = useMemo(() => generate(builder, bctx), [builder, bctx])
  const [query, setQuery] = useState(() => params.get('query') ?? generated.query)
  const [paramText, setParamText] = useState(() => params.get('params') ?? (params.get('query') ? '' : generated.paramsText))
  // The builder no longer describes the query once it was edited by hand (in the GROQ tab or by a shared link).
  const handEdited = query !== generated.query || paramText.trim() !== generated.paramsText.trim()
  const setMode = (m: Mode) => { setModeState(m); try { localStorage.setItem(MODE_KEY, m) } catch { /* private mode */ } }
  const updateBuilder = (next: BuilderState) => { const g = generate(next, bctx); setBuilder(next); setQuery(g.query); setParamText(g.paramsText) }
  const startOver = () => { setQuery(generated.query); setParamText(generated.paramsText) }
  const builderParam = mode === 'builder' ? encodeState(builder) : undefined
  const urlPerspective = params.get('perspective') ?? ''
  const perspective = (PERSPECTIVES.some((x) => x.id === urlPerspective) || /^release:[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(urlPerspective) ? urlPerspective : 'published') as Perspective
  const releasesQ = useReleases(p.pid, p.ds) // TES-010: open releases as perspectives
  const releaseOptions = (releasesQ.data ?? []).filter((r) => r.state === 'active' || r.state === 'scheduled' || `release:${r.id}` === perspective)
  const perspectiveDesc = PERSPECTIVES.find((x) => x.id === perspective)?.desc ?? `Release “${releasesQ.data?.find((r) => `release:${r.id}` === perspective)?.title ?? perspective.slice(8)}” over published: the site once it publishes`
  const [run, setRun] = useState<Run | null>(null)
  const [error, setError] = useState<unknown>(null)
  // TES-776: the query as it is in the editor (not only as the URL had it), its params, the perspective and its error.
  useAssistantLocation({ screen: 'query', label: 'Query', params: { ...(inGraphql ? { graphql: gql, variables: variables.trim() } : { query, params: paramText.trim() }), perspective, mode,
    error: error instanceof ApiError ? `${error.code}: ${error.message}` : undefined, lastRun: run ? `${run.serverMs ?? run.roundTripMs} ms, ${run.bytes} bytes` : undefined } })
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<View>('tree')
  const autoRan = useRef(false)

  const search = playgroundSearch(inGraphql ? { graphql: gql, variables, perspective } : { query, params: paramText, perspective, builder: builderParam })
  // Keep the URL in step with the editor (debounced), so the address bar is always a shareable link.
  useEffect(() => {
    const t = setTimeout(() => setParams((cur) => {
      const next = new URLSearchParams(search.slice(1))
      return next.toString() === cur.toString() ? cur : next
    }, { replace: true }), 300)
    return () => clearTimeout(t)
  }, [search]) // eslint-disable-line react-hooks/exhaustive-deps

  const parsedParams = useMemo(() => jsonObject(paramText), [paramText])
  const parsedVariables = useMemo(() => jsonObject(variables), [variables])
  const used = useMemo(() => paramNames(query), [query])
  const missing = parsedParams.ok ? used.filter((n) => !(n in parsedParams.value)) : []

  const input = inGraphql ? parsedVariables : parsedParams
  const canRun = (inGraphql ? gql : query).trim() !== '' && input.ok
  const execute = async () => {
    if (!canRun || busy) return
    setBusy(true); setError(null)
    const t0 = performance.now()
    try {
      const api = inGraphql ? 'graphql' : 'query'
      const res = await fetch(`${p.papi.base}/data/${api}/${encodeURIComponent(p.ds)}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', ...studioHeaders(`/data/${api}`, 'studio.query.playground'), ...(getCsrf() ? { 'x-csrf-token': getCsrf() } : {}) },
        body: JSON.stringify(inGraphql ? { query: gql, variables: input.value, perspective } : { query, params: input.value, perspective }),
      })
      const text = await res.text()
      const roundTripMs = performance.now() - t0
      let data: any = null
      try { data = JSON.parse(text) } catch { data = { error: { message: text || res.statusText } } }
      if (!res.ok) throw new ApiError(res.status, data?.error ?? graphqlError(data) ?? { message: res.statusText })
      const result = inGraphql ? data.data : data.result
      const dur = Number(/\bdur=([\d.]+)/.exec(res.headers.get('server-timing') ?? '')?.[1])
      setRun({ result, serverMs: typeof data.ms === 'number' ? data.ms : Number.isFinite(dur) ? dur : null, roundTripMs, cache: res.headers.get('x-separe-cache'), bytes: new Blob([text]).size, at: Date.now(), query, dataset: p.ds, perspective })
      if (view === 'table' && !rowsOf(result)) setView('tree')
    } catch (e) {
      setRun(null)
      setError(e instanceof ApiError ? e : new ApiError(0, { code: 'network', message: 'Cannot reach the Separe server', hint: (e as Error).message }))
    } finally { setBusy(false) }
  }

  // A shared link (or "Run against" from analytics) runs once on open; reads only.
  useEffect(() => { if (!autoRan.current && (params.get('graphql') ? inGraphql : params.get('query'))) { autoRan.current = true; void execute() } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const setPerspective = (v: string) => setParams((cur) => { const n = new URLSearchParams(cur); if (v === 'published') n.delete('perspective'); else n.set('perspective', v); return n }, { replace: true })
  const setDataset = (ds: string) => navigate({ pathname: `/p/${p.pid}/${encodeURIComponent(ds)}/query`, search: search })
  const link = `${location.origin}/admin/p/${p.pid}/${encodeURIComponent(p.ds)}/query${search}`
  const inBuilder = mode === 'builder'
  const fillParams = () => setParamText(paramsFor(query, parsedParams.ok ? parsedParams.value : undefined))

  return (
    <Page className="space-y-5" data-testid="query-playground">
        <PageHeader title="Query" description={`Run ${inGraphql ? 'GraphQL' : 'GROQ'} against this project with your own permissions, exactly as the ${inGraphql ? 'GraphQL' : 'query'} API answers websites and agents.`}
          actions={<>
            <Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug(inGraphql ? 'guides/graphql.md' : 'guides/querying.md')}`}><BookOpen />{inGraphql ? 'Guide' : 'Cookbook'}</Link></Button>
            <Button variant="outline" size="sm" onClick={() => copy(link, 'Link copied')}><Link2 />Copy link</Button>
          </>} />
        <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <section className="min-w-0 space-y-4" aria-label="Query">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 space-y-1">
                <Label htmlFor="pg-dataset" className="text-xs text-muted-foreground">Dataset</Label>
                <Select value={p.ds} onValueChange={setDataset}>
                  <SelectTrigger id="pg-dataset" size="sm" className="w-40"><Database className="size-3.5 opacity-60" /><SelectValue /></SelectTrigger>
                  <SelectContent>{p.datasets.map((d) => <SelectItem key={d.id} value={d.name}>{d.name}{d.visibility === 'public' ? '' : ' (private)'}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1">
                <Label htmlFor="pg-perspective" className="text-xs text-muted-foreground">Perspective</Label>
                <Select value={perspective} onValueChange={setPerspective}>
                  <SelectTrigger id="pg-perspective" size="sm" className="w-36"><Eye className="size-3.5 opacity-60" /><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PERSPECTIVES.map((x) => <SelectItem key={x.id} value={x.id}><span>{x.label}</span><span className="sr-only">: {x.desc}</span></SelectItem>)}
                    {releaseOptions.map((r) => <SelectItem key={r.id} value={`release:${r.id}`}><span className="truncate">Release: {r.title}</span></SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1" />
              <Button onClick={execute} disabled={busy || !canRun} className="gap-2" aria-keyshortcuts="Control+Enter Meta+Enter">
                {busy ? <Loader2 className="animate-spin" /> : <Play />}Run<Kbd className="hidden bg-primary-foreground/15 text-primary-foreground sm:inline-flex">{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'} ↵</Kbd>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{perspectiveDesc}.</p>
            <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)} className="gap-3">
              <TabsList variant="segmented" aria-label="How to write the query">
                <TabsTrigger value="builder" className="px-3">Builder</TabsTrigger>
                <TabsTrigger value="groq" className="px-3">GROQ</TabsTrigger>
                {graphqlOn && <TabsTrigger value="graphql" className="px-3">GraphQL</TabsTrigger>}
              </TabsList>
              <TabsContent value="builder" className="min-w-0">
                {handEdited ? (
                  <div role="status" className="flex flex-col gap-3 rounded-xl border border-dashed bg-muted/30 p-4 sm:flex-row sm:items-center" data-testid="query-hand-edited">
                    <PencilLine className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="text-sm font-medium">The query was edited by hand</p>
                      <p className="text-xs text-muted-foreground">The builder does not read GROQ back. Start over to replace the query with the builder's, or keep editing it as GROQ.</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={startOver}>Start over from the builder</Button>
                      <Button size="sm" variant="ghost" onClick={() => setMode('groq')}>Keep editing GROQ</Button>
                    </div>
                  </div>
                ) : <QueryBuilder state={builder} onChange={updateBuilder} ctx={bctx} />}
              </TabsContent>
            </Tabs>
            {inGraphql ? <GraphqlPane query={gql} onQuery={setGql} variables={variables} onVariables={setVariables} variablesError={parsedVariables.ok ? null : parsedVariables.error} onRun={execute} /> : (
              <>
                <div className="space-y-1.5">
                  <div className="flex min-h-6 items-center justify-between gap-2">
                    <Label htmlFor="pg-query">GROQ query</Label>
                    {!inBuilder && <FunctionPicker onPick={(snippet) => setQuery(insertAtCursor('pg-query', query, snippet))} />}
                  </div>
                  <CodeEditor id="pg-query" label="GROQ query" value={query} onChange={setQuery} onRun={execute} minHeight={inBuilder ? Math.max(120, query.split('\n').length * 20 + 26) : 200} placeholder='*[_type == "post"][0...10]{title}'
                    readOnly={inBuilder} describedBy={inBuilder ? 'pg-query-help' : undefined} />
                  {inBuilder && <p id="pg-query-help" className="text-xs text-muted-foreground">Written by the builder. Switch to GROQ to edit it by hand.</p>}
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="pg-params">Parameters <span className="font-normal text-muted-foreground">(JSON)</span></Label>
                    {!inBuilder && (missing.length > 0 || (!paramText.trim() && used.length > 0)) && <Button variant="ghost" size="xs" onClick={fillParams}><Wand2 />Add {missing.map((m) => `$${m}`).join(', ')}</Button>}
                  </div>
                  <CodeEditor id="pg-params" lang="json" label="Query parameters as JSON" value={paramText} onChange={setParamText} onRun={execute} minHeight={72} invalid={!parsedParams.ok} readOnly={inBuilder}
                    placeholder='{ "slug": "hello-world" }' describedBy="pg-params-help" />
                  <p id="pg-params-help" className={cn('text-xs', parsedParams.ok ? 'text-muted-foreground' : 'text-destructive')} role={parsedParams.ok ? undefined : 'alert'}>
                    {!parsedParams.ok ? parsedParams.error : missing.length ? `The query uses ${missing.map((m) => `$${m}`).join(', ')} without a value: it fails until you add ${missing.length === 1 ? 'it' : 'them'}.` : 'Values for $names in the query. Passing values as parameters keeps the query cacheable.'}
                  </p>
                </div>
              </>
            )}
          </section>

          <section className="min-w-0 space-y-3" aria-label="Result" aria-busy={busy}>
            <div className="flex min-h-8 flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">Result</h2>
              {run && <ResultStats run={run} />}
              <div className="flex-1" />
              {run && (
                <>
                  <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={view} onValueChange={(v) => v && setView(v as View)} aria-label="Result view">
                    <ToggleGroupItem value="tree" className="gap-1 px-2 text-xs" aria-label="Tree"><Rows3 className="size-3.5" /><span className="hidden sm:inline">Tree</span></ToggleGroupItem>
                    <ToggleGroupItem value="table" className="gap-1 px-2 text-xs" aria-label="Table" disabled={!rowsOf(run.result)}><TableProperties className="size-3.5" /><span className="hidden sm:inline">Table</span></ToggleGroupItem>
                    <ToggleGroupItem value="json" className="gap-1 px-2 text-xs" aria-label="JSON"><Braces className="size-3.5" /><span className="hidden sm:inline">JSON</span></ToggleGroupItem>
                  </ToggleGroup>
                  <CopyButton text={JSON.stringify(run.result, null, 2)} label="Copy" size="sm" />
                </>
              )}
            </div>
            <div className="min-h-64 min-w-0 rounded-xl border bg-card">
              {busy && !run ? <div className="space-y-2 p-4">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-5" style={{ width: `${80 - i * 10}%` }} />)}</div>
                : error ? <div className="p-4"><QueryError error={error} /></div>
                : !run ? (
                  <EmptyState icon={SquareTerminal} title="Run a query to see its result">
                    <Kbd>{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'} ↵</Kbd> in the editor runs it. The playground uses the same API, cache and permissions as your website.
                  </EmptyState>
                ) : (
                  <div className={cn('max-h-[70vh] min-w-0 overflow-auto p-3 transition-opacity', busy && 'opacity-60')}>
                    {view === 'table' && rowsOf(run.result) ? <ResultTable rows={rowsOf(run.result)!} />
                      : view === 'json' ? <pre className="font-mono text-[12.5px] leading-5 break-words whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="query-json">{jsonText(run.result)}</pre>
                      : <JsonTree value={run.result} />}
                  </div>
                )}
            </div>
          </section>
        </div>
      </Page>
  )
}

/** Splice `text` into the editor at its cursor (or append it), then put the cursor after it. */
function insertAtCursor(id: string, value: string, text: string): string {
  const el = document.getElementById(id) as HTMLTextAreaElement | null
  const at = el && document.activeElement === el ? el.selectionStart : el?.dataset.caret ? Number(el.dataset.caret) : value.length
  const start = Math.min(Math.max(0, at), value.length)
  const sep = start > 0 && !/[\s([{,]$/.test(value.slice(0, start)) ? ' ' : ''
  const next = value.slice(0, start) + sep + text + value.slice(start)
  // After React has rendered the new value (and the popover has returned focus), put the cursor after the insertion.
  requestAnimationFrame(() => { if (!el) return; el.focus(); const c = start + sep.length + text.length; el.setSelectionRange(c, c) })
  return next
}

/** TES-021: searchable list of GROQ-lite functions; picking one inserts it at the cursor. */
function FunctionPicker({ onPick }: { onPick: (snippet: string) => void }) {
  const [open, setOpen] = useState(false)
  const groups = [...new Set(GROQ_FUNCTIONS.map((f) => f.group))]
  // Remember the caret before the popover takes focus, so the snippet lands where the user was typing.
  const remember = () => { const el = document.getElementById('pg-query') as HTMLTextAreaElement | null; if (el) el.dataset.caret = String(el.selectionStart) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" onMouseDown={remember} onKeyDown={remember} title="Insert a GROQ function"><SquareFunction />Functions</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] p-0">
        <Command>
          <CommandInput placeholder="Search functions…" />
          <CommandList className="max-h-80">
            <CommandEmpty>No function matches.</CommandEmpty>
            {groups.map((g) => (
              <CommandGroup key={g} heading={g}>
                {GROQ_FUNCTIONS.filter((f) => f.group === g).map((f) => (
                  <CommandItem key={f.snippet} value={`${functionName(f)} ${f.description}`} onSelect={() => { onPick(f.snippet); setOpen(false) }} className="flex-col items-start gap-0.5 [&>svg:last-child]:hidden">
                    <span className="flex w-full min-w-0 items-center gap-2">
                      <code className="min-w-0 truncate font-mono text-xs">{f.snippet}</code>
                      {f.note && <Badge variant="outline" className="ml-auto h-4 shrink-0 px-1 text-[10px] font-normal">{f.note}</Badge>}
                    </span>
                    <span className="text-xs text-muted-foreground">{f.description}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function ResultStats({ run }: { run: Run }) {
  const count = Array.isArray(run.result) ? `${run.result.length} result${run.result.length === 1 ? '' : 's'}` : run.result === null ? 'null' : typeof run.result === 'object' ? 'object' : typeof run.result
  const cache = run.cache?.toUpperCase()
  return (
    <ul className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" aria-label="Run statistics">
      <li><Badge variant="secondary" className="h-5 px-1.5 font-normal">{count}</Badge></li>
      {run.serverMs != null && <li title="Time the server spent evaluating the query"><Badge variant="outline" className="h-5 px-1.5 font-normal tabular-nums">server {fmtMs(run.serverMs)}</Badge></li>}
      <li title="Time until the whole response arrived in the browser"><Badge variant="outline" className="h-5 px-1.5 font-normal tabular-nums">round trip {fmtMs(Math.round(run.roundTripMs * 10) / 10)}</Badge></li>
      <li title="Query cache: HIT = answered from the cache, MISS = evaluated and stored, BYPASS = not cacheable (e.g. now())">
        <Badge variant="outline" className={cn('h-5 gap-1 px-1.5 font-normal', cache === 'HIT' && 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400')}>{cache === 'HIT' && <Check className="size-3" />}cache {cache ?? 'n/a'}</Badge>
      </li>
      <li><Badge variant="outline" className="h-5 px-1.5 font-normal tabular-nums">{fmtBytes(run.bytes)}</Badge></li>
    </ul>
  )
}

function QueryError({ error }: { error: unknown }) {
  const e = error as ApiError
  const where = e?.details && typeof e.details === 'object' && !Array.isArray(e.details) && 'position' in e.details ? (e.details as { position: number }).position : null
  const errors = (e?.details as { errors?: { message: string; locations?: { line: number; column: number }[] }[] } | undefined)?.errors
  return (
    <div className="space-y-3">
      <ErrorState error={error} />
      {Array.isArray(errors) && (
        <ul className="space-y-1 text-xs text-muted-foreground" aria-label="Where it went wrong">
          {errors.map((x, i) => <li key={i}>{x.locations?.[0] && <span className="font-medium text-foreground tabular-nums">Line {x.locations[0].line}, column {x.locations[0].column}{errors.length > 1 ? ': ' : ''}</span>}{errors.length > 1 && x.message}</li>)}
        </ul>
      )}
      {(e?.status === 401 || e?.status === 403) && !e.code?.startsWith('sso_') ? <p className="text-sm text-muted-foreground">The playground runs with your permissions. Private datasets and the drafts and raw perspectives need <code className="font-mono text-xs">content:read</code> on the dataset.</p> : null}
      {where != null && <p className="text-xs text-muted-foreground">At character {where}.</p>}
      {e?.code && <CodeBlock label="Error" lang="json" code={JSON.stringify({ code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}), ...(e.details ? { details: e.details } : {}) }, null, 2)} />}
    </div>
  )
}

/** The errors of a GraphQL answer as one error: the first message, and every message with its place in the details. */
function graphqlError(data: { errors?: { message: string; locations?: { line: number; column: number }[]; extensions?: { code?: string; hint?: string; details?: unknown } }[] } | null) {
  const first = data?.errors?.[0]
  if (!first) return undefined
  const { code, hint, details } = first.extensions ?? {}
  const placed = data!.errors!.some((e) => e.locations?.length)
  return { message: first.message, code, hint, details: placed ? { errors: data!.errors!.map(({ message, locations }) => ({ message, locations })) } : details }
}

/** What the table view shows: an array of objects, also as the only field of a GraphQL answer. */
function rowsOf(v: unknown): Record<string, unknown>[] | null {
  if (tableable(v)) return v
  const only = v && typeof v === 'object' && !Array.isArray(v) ? Object.values(v) : []
  return only.length === 1 && tableable(only[0]) ? only[0] : null
}

/** Arrays of plain objects can be shown as a table. */
const tableable = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))

type Row = { n: number; v: Record<string, unknown> }

function ResultTable({ rows }: { rows: Record<string, unknown>[] }) {
  const [limit, setLimit] = useState(200)
  const cols = useMemo(() => {
    const seen: string[] = []
    for (const r of rows.slice(0, 100)) for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k)
    return seen.slice(0, 16)
  }, [rows])
  const cell = (v: unknown) => (v === undefined ? '' : v === null ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v))
  const shown = useMemo(() => rows.slice(0, limit).map((v, n) => ({ n, v })), [rows, limit])
  return (
    <div className="min-w-0">
      <DataTable label="Query result" rows={shown} rowKey={(r) => String(r.n)} maxHeight={null} hidePager dense flush className="font-mono text-xs [&_th]:font-mono"
        columns={cols.map((c) => ({ id: c, header: c, className: 'max-w-[18rem] truncate', cell: (r: Row) => { const t = cell(r.v[c]); return <span title={t.length > 40 ? t : undefined}>{t}</span> } }) satisfies Column<Row>)} />
      {rows.length > limit && <div className="p-2 text-center"><Button variant="ghost" size="sm" onClick={() => setLimit(limit + 200)}>Show more ({rows.length - limit} left)</Button></div>}
    </div>
  )
}

// TES-551 (W-G2): Settings › AI › Instructions › Effective prompt: what a model receives on one surface, part by part, from the server's
// preview (POST /v1/projects/:pid/ai/prompt/preview; no model is called). Each part names its sources (level, the
// instruction, its version) and links to the instruction; the stable parts providers cache come first and a marker ends
// them; the context that goes with the newest message follows; then what the request reaches but leaves out, and why
// (dropped over the budget, replaced, switched off, other surfaces, no match). Pick the surface, the dataset, an open
// document (the assistant) and, for admins, a member to preview as, or a custom agent (agent runs). The choices live
// in the URL.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, FileText, Layers, Loader2, RefreshCw, Search, TriangleAlert, Wrench, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { HIDDEN_REASON, PREVIEW_SURFACES, SURFACE_LABEL, instructionKeys, previewApi, useAgents, type PromptPart, type PromptSource, type Surface } from '@/lib/instructions'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CopyButton, EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { BudgetMeter, LevelBadge, SourceChip } from './parts'
import { useProjectMembers } from '@/lib/queries'

const SURFACE_HINT: Record<string, string> = {
  assistant: 'The Studio assistant: every part, the on-request list and the content model; the open document goes with the message.',
  agent_run: 'A custom agent’s background run: its own instructions, the tools of its toolsets and the content model its role sees; the task goes with the message.',
  action: 'The ✨ AI actions and saved actions, as the built-in actions agent.',
  automation: 'The automation steps ai.classify and ai.extract: only instructions that list automation labels.',
  translation: 'AI translation, from the default language to another.',
  plugin: 'Plugins that call the model (ctx.llm), after the plugin’s own system prompt.',
  mcp: 'What external agents read over MCP: initialize, a resource and get_project_context.',
}
const OPEN_BY_DEFAULT = new Set(['locked', 'agent', 'inherited', 'auto'])

export function PromptPreviewView({ instructionHref }: { instructionHref: (id: string, dataset: string) => string }) {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  const surface = (PREVIEW_SURFACES as string[]).includes(params.get('surface') ?? '') ? params.get('surface') as Surface : 'assistant'
  const dataset = p.datasets.some((d) => d.name === params.get('dataset')) ? params.get('dataset')! : p.ds
  const documentId = surface === 'assistant' ? params.get('document') ?? '' : ''
  const runs = surface === 'agent_run'
  const asUser = runs ? '' : params.get('as') ?? ''
  const agents = useAgents(p.pid, runs)
  const custom = (agents.data ?? []).filter((a) => a.kind === 'custom')
  const agent = runs ? (custom.find((a) => a.slug === params.get('agent')) ?? custom[0])?.slug ?? '' : ''
  /** Set (or delete, for null) several URL parameters in one navigation: two calls in a row do not stack. */
  const putAll = (o: Record<string, string | null>) => setParams((cur) => { const x = new URLSearchParams(cur); for (const [k, v] of Object.entries(o)) { if (v) x.set(k, v); else x.delete(k) } return x }, { replace: true })
  const put = (k: string, v: string | null) => putAll({ [k]: v })
  const members = useProjectMembers(p.pid)
  const q = useQuery({
    queryKey: [...instructionKeys.preview(p.pid), surface, dataset, documentId, asUser, agent],
    queryFn: () => previewApi(p.pid, { surface, dataset, ...(documentId ? { documentId } : {}), ...(asUser ? { asUser } : {}), ...(agent ? { agent } : {}) }), retry: false, staleTime: 5_000,
    enabled: !runs || !!agent,
  })
  const noAgents = runs && agents.isSuccess && custom.length === 0
  const d = q.data
  const sourceHref = (s: PromptSource) => (s.id && ['instance', 'organization', 'project', 'dataset', 'agent'].includes(s.level) ? instructionHref(s.id, dataset) : null)
  const leftOut = useMemo(() => [
    ...(d?.dropped ?? []).map((s) => ({ ...s, reason: 'dropped' as const })),
    ...(d?.hidden ?? []).filter((h) => !(d?.dropped ?? []).some((x) => x.id === h.id)),
  ], [d])
  return (
    <div className="space-y-5" data-testid="prompt-preview" data-surface={surface}>
      <section className="grid gap-3 rounded-xl border bg-card p-4 shadow-xs sm:grid-cols-2 xl:grid-cols-4 dark:border-input dark:bg-secondary/40" aria-label="What to preview">
        <div className="grid gap-1.5">
          <Label htmlFor="prompt-surface">Surface</Label>
          <Select value={surface} onValueChange={(v) => putAll({ surface: v === 'assistant' ? null : v, agent: null })}>
            <SelectTrigger id="prompt-surface" className="w-full" data-testid="prompt-surface"><SelectValue /></SelectTrigger>
            <SelectContent>{PREVIEW_SURFACES.map((s) => <SelectItem key={s} value={s}>{SURFACE_LABEL[s]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="prompt-dataset">Dataset</Label>
          <Select value={dataset} onValueChange={(v) => putAll({ dataset: v === p.ds ? null : v, document: null })}>
            <SelectTrigger id="prompt-dataset" className="w-full" data-testid="prompt-dataset"><SelectValue /></SelectTrigger>
            <SelectContent>{p.datasets.map((x) => <SelectItem key={x.name} value={x.name}><span className="font-mono">{x.name}</span></SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="prompt-document">Open document</Label>
          <DocumentPicker id="prompt-document" dataset={dataset} value={documentId} disabled={surface !== 'assistant'} onChange={(id) => put('document', id)} />
        </div>
        {runs ? (
          <div className="grid gap-1.5">
            <Label htmlFor="prompt-agent">Agent</Label>
            <Select value={agent} onValueChange={(v) => put('agent', v)} disabled={custom.length === 0}>
              <SelectTrigger id="prompt-agent" className="w-full" data-testid="prompt-agent"><SelectValue placeholder={agents.isLoading ? 'Loading…' : 'No custom agents'} /></SelectTrigger>
              <SelectContent>{custom.map((a) => <SelectItem key={a.id} value={a.slug}>{a.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="prompt-as">Preview as</Label>
            <Select value={asUser || '__me'} onValueChange={(v) => put('as', v === '__me' ? null : v)}>
              <SelectTrigger id="prompt-as" className="w-full" data-testid="prompt-as-user"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__me">You</SelectItem>
                {(members.data ?? []).map((m) => <SelectItem key={m.id} value={m.id}>{m.name || m.email}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        <p className="text-xs text-muted-foreground sm:col-span-2 xl:col-span-4">{SURFACE_HINT[surface]}{asUser ? ' Shown as that member gets it: their instructions and tools, without reading their private data.' : ''}</p>
      </section>

      {runs && agents.error ? <ErrorState error={agents.error} onRetry={() => agents.refetch()} />
        : noAgents ? <EmptyState variant="card" title="No custom agents yet" data-testid="prompt-no-agents">Create one under <Link className="underline underline-offset-2" to={p.to('settings', 'ai', 'agents')}>Agents</Link> to preview what its runs send to the model.</EmptyState>
        : q.error ? (q.error instanceof ApiError && q.error.status === 404 && asUser
        ? <Alert variant="destructive"><TriangleAlert /><AlertTitle>No such member</AlertTitle><AlertDescription>{q.error.hint ?? q.error.message}</AlertDescription></Alert>
        : <ErrorState error={q.error} onRetry={() => q.refetch()} />)
        : !d ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the prompt"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>
        ) : (
          <>
            <section className="grid gap-3 sm:grid-cols-3" aria-label="Totals" data-testid="prompt-totals">
              <Stat label="System prompt" value={`${d.chars.toLocaleString('en')} characters`} detail={`about ${Math.ceil(d.chars / 4).toLocaleString('en')} tokens · ${d.segments.length} part${d.segments.length === 1 ? '' : 's'}`} />
              <div className="rounded-xl border bg-card p-3"><BudgetMeter chars={d.totals.alwaysChars} before={d.totals.alwaysCharsBefore} limit={d.totals.limit} label="Always-on instructions" /></div>
              <Stat label="Cached prefix" value={<span className="font-mono" data-testid="prompt-prefix">{d.prefixVersion}</span>}
                detail="Changes when a cached part or the tool list changes: the provider then reads the prefix anew." />
            </section>
            {d.warnings.length > 0 && (
              <div className="space-y-2">
                {d.warnings.map((w, n) => (
                  <Alert key={`${w.code}-${n}`} className="border-amber-500/40 bg-amber-500/5" data-testid="prompt-warning" data-code={w.code}>
                    <TriangleAlert className="text-amber-600" /><AlertTitle className="text-sm">{w.code === 'ai_instructions_dropped' ? 'Instructions were left out' : w.code === 'ai_instruction_locked' ? 'A replace was ignored' : 'Over the budget'}</AlertTitle>
                    <AlertDescription className="text-xs">{w.message}</AlertDescription>
                  </Alert>
                ))}
              </div>
            )}

            <section className="space-y-2" aria-labelledby="prompt-system-h">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="prompt-system-h" className="text-sm font-semibold">System prompt</h2>
                <span className="text-xs text-muted-foreground">in the order a model reads it</span>
                <span className="flex-1" />
                <Button variant="ghost" size="sm" onClick={() => q.refetch()} disabled={q.isFetching} aria-label="Refresh the preview">{q.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}Refresh</Button>
                <CopyButton text={d.system} label="Copy prompt" />
              </div>
              <ol className="space-y-2">
                {d.segments.map((s, n) => <Part key={s.id} n={n + 1} part={s} sourceHref={sourceHref} kind="segment" />)}
              </ol>
              <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground" role="note" data-testid="prompt-cache-marker">
                <span className="h-px flex-1 bg-brand/30" aria-hidden />
                <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-brand/30 bg-brand/5 px-2 py-0.5 text-brand"><Layers className="size-3" aria-hidden />End of the cached prefix</span>
                <span className="h-px flex-1 bg-brand/30" aria-hidden />
              </div>
            </section>

            <section className="space-y-2" aria-labelledby="prompt-context-h">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 id="prompt-context-h" className="text-sm font-semibold">With the newest message</h2>
                <span className="text-xs text-muted-foreground">{surface === 'assistant' ? 'a block that starts “[Separe] Context for this message”: it changes per message, so it stays out of the cache' : 'the task’s own instructions, sent with the task'}</span>
              </div>
              {d.context.length === 0
                ? <EmptyState variant="card" size="compact" title="Nothing goes with the message" data-testid="prompt-context-empty">{surface === 'assistant' ? 'Pick an open document to see it and the auto instructions that match its type.' : 'No auto or named instructions match this task.'}</EmptyState>
                : <ol className="space-y-2">{d.context.map((c, n) => <Part key={c.id} n={n + 1} part={c} sourceHref={sourceHref} kind="context" />)}</ol>}
            </section>

            <section className="space-y-2" aria-labelledby="prompt-left-h">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 id="prompt-left-h" className="text-sm font-semibold">Not in this prompt</h2>
                <span className="text-xs text-muted-foreground">instructions this request reaches but leaves out</span>
              </div>
              {leftOut.length === 0
                ? <EmptyState variant="card" size="compact" title="Every instruction that applies is in the prompt" data-testid="prompt-left-out-empty" />
                : (
                  <ul className="divide-y overflow-hidden rounded-xl border bg-card" data-testid="prompt-left-out">
                    {leftOut.map((h) => {
                      const to = sourceHref(h)
                      const body = (
                        <>
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"><span className="text-sm font-medium [overflow-wrap:anywhere]">{h.title ?? h.slug}</span><LevelBadge level={h.level} />{typeof h.version === 'number' && <span className="font-mono text-[11px] text-muted-foreground">v{h.version}</span>}</span>
                            <span className={cn('block text-xs', h.reason === 'dropped' ? 'text-amber-800 dark:text-amber-300' : 'text-muted-foreground')}>{HIDDEN_REASON[h.reason] ?? h.reason}</span>
                          </span>
                          {to && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                        </>
                      )
                      return (
                        <li key={`${h.id}-${h.reason}`} data-testid="prompt-left-out-row" data-reason={h.reason} data-slug={h.slug}>
                          {to ? <Link to={to} className="flex items-center gap-3 px-4 py-2.5 transition-colors outline-none hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">{body}</Link>
                            : <div className="flex items-center gap-3 px-4 py-2.5">{body}</div>}
                        </li>
                      )
                    })}
                  </ul>
                )}
            </section>

            {(d.tools.length > 0 || d.mcp) && (
              <section className="space-y-2 rounded-xl border bg-card p-4" aria-labelledby="prompt-tools-h">
                <h2 id="prompt-tools-h" className="flex items-center gap-2 text-sm font-semibold"><Wrench className="size-4 text-muted-foreground" aria-hidden />{d.mcp ? 'For MCP clients' : `Tools (${d.tools.length})`}</h2>
                {d.mcp && <p className="text-xs text-muted-foreground" data-testid="prompt-mcp">{d.mcp.initialize.toLocaleString('en')} of {d.mcp.chars.toLocaleString('en')} characters reach <code className="font-mono">initialize</code> (at most 12,000); the rest is in the resource and <code className="font-mono">get_project_context</code>. {Array.isArray(d.mcp.skills) ? d.mcp.skills.length : d.mcp.skills} on-request instructions are skills.</p>}
                {d.tools.length > 0 && <ul className="flex flex-wrap gap-1.5" aria-label="Tools">{d.tools.map((t) => <li key={t.name}><Badge variant="outline" className="h-6 font-mono text-[11px] font-normal" title={t.title}>{t.name}</Badge></li>)}</ul>}
                {d.tools.length > 0 && <p className="text-xs text-muted-foreground">Sorted by name, so the bytes the provider caches stay the same.</p>}
              </section>
            )}
          </>
        )}
    </div>
  )
}

function Stat({ label, value, detail }: { label: string; value: ReactNode; detail: string }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-sm font-semibold tabular-nums">{value}</div>
      <div className="text-[11px] text-muted-foreground">{detail}</div>
    </div>
  )
}

function Part({ n, part: s, sourceHref, kind }: { n: number; part: PromptPart; sourceHref: (s: PromptSource) => string | null; kind: 'segment' | 'context' }) {
  const [open, setOpen] = useState(OPEN_BY_DEFAULT.has(s.id))
  const cached = kind === 'segment' && s.cache === 'stable'
  return (
    <li className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs transition-colors focus-within:border-brand/40 dark:border-input dark:bg-secondary/40" data-testid={kind === 'segment' ? 'prompt-segment' : 'prompt-context-part'} data-id={s.id} data-cache={s.cache ?? 'message'}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4">
          <CollapsibleTrigger asChild>
            <button type="button" className="flex min-w-0 flex-1 basis-56 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={`${open ? 'Hide' : 'Show'} ${s.title}`} data-testid="prompt-part-toggle">
              <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground tabular-nums">{n}</span>
              <span className="min-w-0 truncate text-sm font-medium">{s.title}</span>
              {cached
                ? <Tooltip><TooltipTrigger asChild><Badge variant="outline" className="h-5 shrink-0 border-brand/30 bg-brand/5 px-1.5 text-[11px] font-normal text-brand" data-testid="prompt-cached">Cached</Badge></TooltipTrigger><TooltipContent>Part of the stable prefix: providers cache it between messages.</TooltipContent></Tooltip>
                : <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[11px] font-normal text-muted-foreground">{kind === 'context' ? 'Per message' : 'Per session'}</Badge>}
            </button>
          </CollapsibleTrigger>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{s.chars.toLocaleString('en')} chars · ~{s.tokensEst.toLocaleString('en')} tokens</span>
          {s.sources.length > 0 && (
            <ul className="flex w-full min-w-0 flex-wrap gap-1 pl-6 sm:pl-7" aria-label={`Sources of ${s.title}`}>
              {s.sources.map((x, i) => <li key={`${x.level}-${x.id ?? i}`} className="min-w-0 max-w-full"><SourceChip s={x} to={sourceHref(x)} /></li>)}
            </ul>
          )}
        </div>
        <CollapsibleContent>
          <pre className="max-h-96 overflow-auto border-t bg-muted/30 p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap sm:px-4" data-testid="prompt-part-text">{s.text || '(empty)'}</pre>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** A document of the dataset by search (the assistant's open document), or none. */
function DocumentPicker({ id, dataset, value, disabled, onChange }: { id: string; dataset: string; value: string; disabled: boolean; onChange: (id: string | null) => void }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 200); return () => clearTimeout(t) }, [q])
  const hits = useQuery({ queryKey: ['prompt-doc-search', p.pid, dataset, debounced], enabled: open, staleTime: 30_000, retry: false,
    queryFn: () => p.papi.search(dataset, { q: debounced, pageSize: 8 } as never).then((r) => r.hits) })
  const [label, setLabel] = useState<string | null>(null)
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" className="min-w-0 flex-1 justify-start font-normal" disabled={disabled} data-testid="prompt-document" aria-label={value ? `Open document: ${label ?? value}` : 'Open document: none'}>
            <FileText className="text-muted-foreground" /><span className={cn('min-w-0 truncate', !value && 'text-muted-foreground')}>{disabled ? 'Assistant only' : value ? label ?? value : 'None'}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-0">
          <Command shouldFilter={false}>
            <CommandInput placeholder="Search documents…" value={q} onValueChange={setQ} aria-label="Search documents" />
            <CommandList className="max-h-72">
              {hits.isLoading ? <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Searching…</div>
                : <CommandEmpty>{debounced ? 'No document found.' : 'Type to search.'}</CommandEmpty>}
              {(hits.data ?? []).length > 0 && (
                <CommandGroup>
                  {(hits.data ?? []).map((h) => (
                    <CommandItem key={h.id} value={h.id} onSelect={() => { onChange(h.id); setLabel(h.title || h.id); setOpen(false) }} data-testid="prompt-document-option">
                      <Search className="text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{h.title || h.id}</span><span className="truncate font-mono text-[10px] text-muted-foreground">{h.type}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && !disabled && <Button type="button" variant="ghost" size="icon-sm" aria-label="No open document" onClick={() => { onChange(null); setLabel(null) }}><X /></Button>}
    </div>
  )
}


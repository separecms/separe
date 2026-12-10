// The filters of AI › Usage and AI › Calls (Server admin and a project's Settings › AI): one set of URL filters, one
// filter bar and one query for both pages and both levels. The period is a preset of Analytics and Security (24h … 12
// months, today, this month; ?range=, ?tz=) or a custom from/to; the dimensions are the server's one filter grammar
// (src/lib/filters.ts, src/ai/log.ts AI_CALL_DIMS): ?feature=a,b, not.status=ok, project=(none) for the server's own
// calls, cost and latency ranges (cost=0.05.., latency=10000..), and q for text in the call's metadata. The bar is the
// shared filter-bar core (components/app/filter-bar): Period, Search, Filter +, a chip per filter with include and
// exclude, and quick filters (Failed, Slow, Expensive). Suggestions and labels come from GET …/ai/calls/facets.
import { useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw, X } from 'lucide-react'
import { KIND_LABEL } from '@/lib/ai'
import { aiKeys, aiLogApi, featureLabel, FEATURES, STATUS_LABEL, type AiCallStatus, type AiQuery, type AiScope } from '@/lib/ai-governance'
import { fmtMsRange, RANGES, utcToZoned, zonedToUtc } from '@/lib/analytics-filters'
import { useUrlFilters, type UrlFilters, type UrlFilterSpec } from '@/lib/url-filters'
import { useProjects } from '@/lib/queries'
import { AddFilter, FilterChip, PeriodPicker, SearchInput, TextChip, type DimSource, type FilterDimDef } from '@/components/app/filter-bar'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type AiDim = 'project' | 'feature' | 'model' | 'provider' | 'user' | 'agent' | 'status' | 'cost' | 'latency'
/** The value that stands for no value: the server's own calls (project), calls without a model, provider or agent. */
export const NONE = '(none)'

/** The periods of the AI pages (the server takes the same ids as ?range=). */
export const AI_RANGES = RANGES.filter((r) => ['24h', '7d', '30d', '90d', '1y', 'today', 'yesterday', 'thisMonth', 'lastMonth'].includes(r.id))
/** URL parameters that are not filters: changing them keeps the page (the list's paging and sort, the Calls page's list). */
const VIEW = new Set(['page', 'pageSize', 'sort', 'order', 'show'])
const DIMS_PROJECT: AiDim[] = ['feature', 'model', 'provider', 'user', 'agent', 'status', 'cost', 'latency']
const SPEC_PROJECT: UrlFilterSpec<AiDim> = { dims: DIMS_PROJECT, ranges: AI_RANGES, defaultRange: '30d', viewParams: VIEW }
const SPEC_INSTANCE: UrlFilterSpec<AiDim> = { dims: ['project', ...DIMS_PROJECT], ranges: AI_RANGES, defaultRange: '30d', viewParams: VIEW }
/** The dimensions with values to pick (the Usage page's filters; Calls adds status, cost, latency and the search). */
export const USAGE_DIMS: AiDim[] = ['project', 'feature', 'model', 'provider', 'user', 'agent']
export const CALL_DIMS: AiDim[] = ['project', 'feature', 'model', 'provider', 'user', 'agent', 'status', 'cost', 'latency']

/** A cost range as people read it: "≥ $0.05", "≤ $0.001", "$0.01–$0.10". */
export function fmtUsdRange(v: string): string {
  const m = /^(\d+(?:\.\d+)?)?\.\.(\d+(?:\.\d+)?)?$/.exec(v)
  if (!m) return v
  const usd = (x: string) => `$${x}`
  return m[1] && m[2] ? `${usd(m[1])}–${usd(m[2])}` : m[1] ? `≥ ${usd(m[1])}` : `≤ ${usd(m[2])}`
}

const DEFS: Record<AiDim, FilterDimDef> = {
  project: { id: 'project', label: 'Project', hint: 'The project of the call; Server is the server’s own calls' },
  feature: { id: 'feature', label: 'Feature', hint: 'What made the call: AI actions, the assistant, translation, automations, plugins', values: FEATURES.map((x) => ({ value: x, label: x === 'plugin' ? 'Every plugin' : featureLabel(x) })) },
  model: { id: 'model', label: 'Model', hint: 'The model that answered (or was asked)', mono: true },
  provider: { id: 'provider', label: 'Provider', hint: 'The kind of provider that answered', values: ['anthropic', 'openai', 'openrouter', 'openai-compatible'].map((x) => ({ value: x, label: KIND_LABEL[x] ?? x })) },
  user: { id: 'user', label: 'Person or agent', hint: 'Who made the call: a person, an API token, an automation or a plugin' },
  agent: { id: 'agent', label: 'Agent', hint: 'The AI agent: the assistant, AI actions or a custom agent' },
  status: { id: 'status', label: 'Status', hint: 'Answered, failed, refused (AI off, role not allowed) or over the budget', values: (Object.keys(STATUS_LABEL) as AiCallStatus[]).map((x) => ({ value: x, label: STATUS_LABEL[x] })) },
  cost: { id: 'cost', label: 'Cost', hint: 'US dollars per call; calls without a known price are outside every range',
    range: { unit: 'USD', presets: [{ value: '0.01..', label: '≥ $0.01' }, { value: '0.05..', label: '≥ $0.05' }, { value: '0.1..', label: '≥ $0.10' }, { value: '1..', label: '≥ $1' }], format: fmtUsdRange } },
  latency: { id: 'latency', label: 'Latency', hint: 'How long the call took',
    range: { unit: 'ms', presets: [{ value: '1000..', label: '≥ 1 s' }, { value: '5000..', label: '≥ 5 s' }, { value: '10000..', label: '≥ 10 s' }, { value: '30000..', label: '≥ 30 s' }], format: fmtMsRange } },
}

/** Quick filters: one click for the questions people ask most. */
const QUICK: { id: string; label: string; title: string; dim: AiDim; value: { in: string[]; not: string[] } }[] = [
  { id: 'failed', label: 'Failed', title: 'Calls that did not answer: errors, refused and over the budget', dim: 'status', value: { in: [], not: ['ok'] } },
  { id: 'slow', label: 'Slow', title: 'Calls of 10 seconds or more', dim: 'latency', value: { in: ['10000..'], not: [] } },
  { id: 'expensive', label: 'Expensive', title: 'Calls of $0.05 or more', dim: 'cost', value: { in: ['0.05..'], not: [] } },
]

/** The AI filters of the URL (period, dimensions, search) for a scope, with their API query and setters. */
export function useAiFilters(scope: AiScope) {
  return useUrlFilters<AiDim>(scope.kind === 'instance' ? SPEC_INSTANCE : SPEC_PROJECT)
}
export type AiFilters = ReturnType<typeof useAiFilters>

const SPAN: Record<string, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000, '1y': 365 * 86_400_000 }
/**
 * The period as instants (epoch ms; to null = now), for the routes that take only from and to, and for the charts. `now`
 * is the current minute, so a query key built from it stays the same between renders.
 */
export function periodBounds(f: Pick<UrlFilters<string>, 'range' | 'from' | 'to' | 'tz'>, now = Math.floor(Date.now() / 60_000) * 60_000): { from: number | null; to: number | null } {
  if (!f.range) return { from: f.from ? Date.parse(f.from) : null, to: f.to ? Date.parse(f.to) : null }
  if (SPAN[f.range]) return { from: now - SPAN[f.range], to: null }
  const wall = utcToZoned(now, f.tz)
  const today = zonedToUtc(`${wall.slice(0, 10)}T00:00`, f.tz)
  const month = zonedToUtc(`${wall.slice(0, 7)}-01T00:00`, f.tz)
  if (f.range === 'today') return { from: today, to: null }
  if (f.range === 'yesterday') return { from: zonedToUtc(`${utcToZoned(today - 1, f.tz).slice(0, 10)}T00:00`, f.tz), to: today }
  if (f.range === 'thisMonth') return { from: month, to: null }
  if (f.range === 'lastMonth') return { from: zonedToUtc(`${utcToZoned(month - 1, f.tz).slice(0, 7)}-01T00:00`, f.tz), to: month }
  return { from: null, to: null }
}
/** The period as ISO from/to (the conversations and the per-agent usage take only these). */
export function periodQuery(f: Pick<UrlFilters<string>, 'range' | 'from' | 'to' | 'tz'>): { from?: string; to?: string } {
  const b = periodBounds(f)
  return { ...(b.from !== null ? { from: new Date(b.from).toISOString() } : {}), ...(b.to !== null ? { to: new Date(b.to).toISOString() } : {}) }
}
/** The period's words for comparisons: "the previous 30 days". */
export function previousLabel(f: Pick<UrlFilters<string>, 'range'>): string {
  const p = AI_RANGES.find((r) => r.id === f.range)
  if (!p) return 'the period before, of the same length'
  if (f.range === 'today') return 'yesterday'
  if (f.range === 'yesterday') return 'the day before'
  if (f.range === 'thisMonth' || f.range === 'lastMonth') return 'the month before'
  return `the previous ${p.label.replace(/^Last /, '')}`
}

/** The query without the filters of some dimensions (a facet leaves out its own filter). */
const without = (q: AiQuery, dims: string[]) => Object.fromEntries(Object.entries(q).filter(([k]) => !dims.some((d) => k === d || k === `not.${d}`)))
const periodOf = (q: AiQuery) => Object.fromEntries(Object.entries(q).filter(([k]) => ['range', 'from', 'to', 'tz'].includes(k)))

/**
 * Names of the projects, people and agents (the rows, the chips and the facets read them): those of the period, and on
 * the server every project, so a row shows its project's name before the facets answer.
 */
export function useAiLabels(scope: AiScope, query: AiQuery) {
  const dims = scope.kind === 'instance' ? ['project', 'user', 'agent'] : ['user', 'agent']
  const period = periodOf(query)
  const q = useQuery({ queryKey: [...aiKeys.scope(scope), 'labels', period], queryFn: () => aiLogApi(scope).facets(period, dims, 100), staleTime: 60_000, retry: false })
  const projects = useProjects(scope.kind === 'instance')
  return useMemo(() => {
    const m = new Map<string, string>()
    for (const p of projects.data ?? []) if (p.name) m.set(`project:${p.id}`, p.name)
    for (const [dim, list] of Object.entries(q.data?.facets ?? {})) for (const v of list) if (v.label) m.set(`${dim}:${v.value}`, v.label)
    return m
  }, [q.data, projects.data])
}

/** A value of a dimension as people read it. */
export function aiValueLabel(dim: string, v: string, names?: Map<string, string>): string {
  if (v === NONE) return dim === 'project' ? 'Server' : dim === 'agent' ? 'No agent' : dim === 'model' ? 'No model' : dim === 'provider' ? 'No provider' : 'None'
  if (dim === 'feature') return v === 'plugin' ? 'Every plugin' : featureLabel(v)
  if (dim === 'provider') return KIND_LABEL[v] ?? v
  if (dim === 'status') return STATUS_LABEL[v as AiCallStatus] ?? v
  if (dim === 'cost') return fmtUsdRange(v)
  if (dim === 'latency') return fmtMsRange(v)
  return names?.get(`${dim}:${v}`) ?? v
}

function useDimSource(scope: AiScope, query: AiQuery, dims: AiDim[], names: Map<string, string>): DimSource {
  return useMemo<DimSource>(() => ({
    dims: dims.filter((d) => d !== 'project' || scope.kind === 'instance').map((d) => DEFS[d]),
    facets: (dim) => {
      const q = without(query, [dim])
      return { queryKey: [...aiKeys.scope(scope), 'facets', dim, q], queryFn: async () => (await aiLogApi(scope).facets(q, [dim])).facets[dim]?.map((x) => ({ value: x.value, count: x.count, label: aiValueLabel(dim, x.value, x.label ? new Map([[`${dim}:${x.value}`, x.label]]) : names), ...(x.kind && dim === 'user' ? { note: KIND_NOTE[x.kind] ?? x.kind } : {}) })) ?? [] }
    },
    label: (dim, v) => aiValueLabel(dim, v, names),
  }), [scope, query, dims, names])
}
const KIND_NOTE: Record<string, string> = { user: 'Person', token: 'API token', automation: 'Automation', plugin: 'Plugin', system: 'System', organization: 'Organization token' }

const same = (a: { in: string[]; not: string[] } | undefined, b: { in: string[]; not: string[] }) => !!a && a.in.join() === b.in.join() && a.not.join() === b.not.join()

/**
 * The filter bar of the AI pages: Period, Search (`search`), Filter + over `dims`, quick filters (`quick`), then the
 * page's own actions and Refresh; the active filters as chips under it.
 */
export function AiFilterBar({ scope, filters, dims, search, quick, onRefresh, fetching, actions }: {
  scope: AiScope; filters: AiFilters; dims: AiDim[]; search?: boolean; quick?: boolean
  onRefresh?: () => void; fetching?: boolean; actions?: ReactNode
}) {
  const { f, query, set, setDim, clearAll } = filters
  const names = useAiLabels(scope, query)
  const source = useDimSource(scope, query, dims, names)
  const offered = source.dims.map((d) => d.id as AiDim)
  const chips = offered.filter((d) => f.dims[d])
  const any = chips.length > 0 || (search && !!f.q)
  return (
    <div role="group" aria-label="Filters" className="space-y-2" data-testid="ai-filters">
      <div className="flex flex-wrap items-center gap-2">
        {/* Below sm the page's actions and Refresh share the period's row; from sm they close the row. */}
        <div className="flex w-full min-w-0 items-center gap-2 sm:contents">
          <PeriodPicker value={f} ranges={AI_RANGES} onChange={(patch) => set(patch)} note="Charts count calendar days in UTC." />
          <div className="ml-auto flex items-center gap-2 sm:order-last">
            {actions}
            {onRefresh && <Button variant="ghost" size="sm" onClick={onRefresh} disabled={fetching} aria-label="Refresh" title="Refresh" data-testid="ai-refresh"><RefreshCw className={cn(fetching && 'animate-spin')} /></Button>}
          </div>
        </div>
        {search && <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder="Model, error, caller, id…" label="Search AI calls" />}
        <AddFilter source={source} value={(d) => f.dims[d as AiDim]} onApply={(d, v) => setDim(d as AiDim, v)} />
        {quick && QUICK.filter((x) => offered.includes(x.dim)).map((x) => {
          const on = same(f.dims[x.dim], x.value)
          return (
            <Button key={x.id} size="sm" variant="outline" aria-pressed={on} title={x.title} data-testid={`ai-quick-${x.id}`}
              className={cn(on && 'border-primary/50 bg-primary/10 text-foreground hover:bg-primary/15')} onClick={() => setDim(x.dim, on ? null : x.value)}>
              {x.label}
            </Button>
          )
        })}
      </div>
      {any && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters" role="list" data-testid="ai-filter-chips">
          {chips.map((d) => <FilterChip key={d} source={source} def={DEFS[d]} value={f.dims[d]!} onChange={(v) => setDim(d, v)} />)}
          {search && f.q && <TextChip q={f.q} onClear={() => set({ q: null })} />}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => clearAll()} data-testid="ai-filters-clear"><X />Clear all</Button>
        </div>
      )}
    </div>
  )
}

/** The number of active filters among some dimensions (and the search). */
export const activeAiFilters = (f: AiFilters['f'], dims: AiDim[], search = false) => dims.filter((d) => f.dims[d]).length + (search && f.q ? 1 : 0)

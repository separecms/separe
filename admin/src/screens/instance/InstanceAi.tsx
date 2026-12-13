// 0.21 (WS-W) / 0.22 (TES-336): Server admin › AI. The server's LLM (AI actions, AI steps in automations, AI translation and
// plugins such as AI Assets), built like Server admin › Email:
//  - providers: Anthropic, OpenAI, OpenRouter or a custom OpenAI-compatible endpoint, each with its own form, a sealed
//    key (custom endpoints also sealed extra headers) and "Check key", which lists its models for free;
//  - models: the main model, then fallbacks tried in order when a provider fails; per model "Accepts images" and an
//    optional price per million tokens (OpenRouter reports the cost itself);
//  - Use for (TES-520): per purpose (the assistant, translation) "Default model" or a chain of its own, edited with
//    the same rows as the default chain and saved with it;
//  - Test connection makes one tiny call per model and shows each model's time and answer, without saving; Save tests
//    first and applies at once, without a restart.
// API: GET|PUT|DELETE /v1/instance/ai, POST /v1/instance/ai/test, POST /v1/instance/ai/models.
// 0.37 (TES-374): this is the Providers sub-page; Projects, Instructions (TES-551), Usage and Calls are the others. Usage
// is what AI cost and did on the whole server (components/ai/AiUsage); Calls lists every call to a language model and
// every assistant conversation (?show=calls|conversations; components/ai/AiCalls), each on its own page
// (/instance/ai/calls/<id>). Both read the same filters from the URL (components/ai/filters), so a link from Usage to
// Calls keeps them. Addresses of the former Activity page redirect (AdminPage, lib/detail-pages aiActivityRedirect).
// TES-551 (M5): the Providers page ends with the trace export (components/ai/TraceExportCard).
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Bot, CheckCircle2, ChevronDown, CircleX, Image as ImageIcon, Loader2, PlugZap, Plus, RotateCcw, Save, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { fullDate } from '@/lib/time'
import { useInstanceModuleOn } from '@/lib/modules'
import { instanceAiApi, instanceAiKey, useInstanceAi, KIND_LABEL, type InstanceAiView, type LlmConnection, type LlmKind, type LlmModelEntry, type LlmTestResult } from '@/lib/ai'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ErrorState, PageHeader } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { Section } from '@/screens/identity/Shell'
import { KINDS, ModelRow, ProviderCard, providerName, type GivenSecrets, type ListState } from './InstanceAiEditors'
import { InstanceAiProjects } from './InstanceAiProjects' // 0.37 (TES-374)
import { InstanceAiProjectDetail } from './InstanceAiProjectDetail' // 0.38 (TES-383)
import { PersonasView } from '@/components/ai/personas/PersonasView' // TES-777
import { InstructionsView } from '@/components/ai/instructions/InstructionsView' // TES-551 (W-G2)
import { TestResult } from '@/components/ai/TestResult'
import { AiCallsView } from '@/components/ai/AiCalls'
import { AiCallPage, type AiPaths } from '@/components/ai/AiCallPage'
import { AiConversationPage } from '@/components/ai/AiConversationPage'
import { aiActivityKindOf } from '@/lib/detail-pages'
import { PauseCard } from '@/components/ai/agents/parts' // TES-551 (M2)
import { TraceExportCard } from '@/components/ai/TraceExportCard' // TES-551 (M5)
import { pauseApi, pauseKey } from '@/lib/ai-agents'
import { adminHref, useAdminSub } from './nav'
import { toastError } from '@/lib/toast'
import { AdminSubNav } from './AdminSubNav'
// The charts load with the page that shows them.
const AiUsageView = lazy(() => import('@/components/ai/AiUsage').then((m) => ({ default: m.AiUsageView })))

const kindLabel = (k: string | null) => (k && KIND_LABEL[k]) ?? k ?? ''

/**
 * 0.37 (TES-374): Server admin › AI has sub-pages (nav.ts `subs`): Providers (this page's form, the default), Projects,
 * Instructions, Usage and Calls. The sidebar lists them under AI; below lg a strip of links does.
 */
export function InstanceAiPanel() {
  const sub = useAdminSub() ?? 'providers'
  const detail = decodeURIComponent(useLocation().pathname.split('/')[4] ?? '')
  // 0.38 (TES-383): /instance/ai/projects/<project>: everything about one project's AI on one page.
  if (sub === 'projects' && detail) return <InstanceAiProjectDetail pid={detail} />
  // /instance/ai/calls/<id>: one call (aic_…) or one conversation (conv_…).
  if (sub === 'calls' && detail) {
    const kind = aiActivityKindOf(detail)
    if (kind === 'conversations') return <AiConversationPage key={detail} scope={INSTANCE} id={detail} paths={INSTANCE_PATHS} />
    return <AiCallPage key={detail} scope={INSTANCE} id={detail} paths={INSTANCE_PATHS} />
  }
  const page = AI_PAGES[sub] ?? AI_PAGES.providers
  return (
    <>
      <PageHeader title={page.title} description={page.description} />
      <AdminSubNav item="ai" current={sub} label="AI pages" />
      {page.render()}
    </>
  )
}

const INSTANCE = { kind: 'instance' } as const
const INSTANCE_PATHS: AiPaths = { calls: adminHref('ai', 'calls') }
const AI_PAGES: Record<string, { title: string; description: string; render: () => ReactNode }> = {
  providers: { title: 'AI', description: 'The language models this server uses for AI actions, the assistant, AI steps in automations, AI translation, saved AI actions and plugins such as AI Assets. Projects use them as chosen in AI › Projects; keys are never shown again.', render: () => <ProvidersPage /> },
  projects: { title: 'AI projects', description: 'Which projects may use AI, with which models, within which budget, and how long their AI log is kept. Open a project for all of its AI settings.', render: () => <InstanceAiProjects /> },
  // TES-551 (W-G2): the server's instructions, first in every project's prompts (locked ones as binding policy).
  instructions: { title: 'AI instructions', description: 'Instructions every project on this server follows, before its organization’s and its own: plain language, legal lines, what never to write. Lock one to make it binding policy that no project can replace.', render: () => <InstructionsView scope={{ kind: 'instance' }} canWrite /> },
  personas: { title: 'AI personas', description: 'How the assistant answers, in every project and outside projects: Separe, Short, Detailed, Technical and the server’s own. Organizations and projects may switch them off and add their own.', render: () => <PersonasView scope={{ kind: 'instance' }} canWrite instructionsTo={adminHref('ai', 'instructions')} /> }, // TES-777
  // TES-823: "Pause all agents" sits with the agents at every level: here, Organization settings › AI › Agents and a project's Settings › AI › Agents.
  agents: { title: 'AI agents', description: 'Pause every custom agent on this server at once. Projects build their agents in Settings › AI › Agents; organizations keep templates in their AI settings.', render: () => <AgentsPage /> },
  usage: { title: 'AI usage', description: 'What AI cost and did on this server: cost, calls, tokens and latency against the period before, over time, and by model, feature, person or agent, and project.',
    render: () => <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}><AiUsageView scope={INSTANCE} callsPath={INSTANCE_PATHS.calls} /></Suspense> },
  calls: { title: 'AI calls', description: 'Every call to a language model and every assistant conversation on this server, with their filters. Each call and conversation you open is recorded in the activity log.',
    render: () => <AiCallsView scope={INSTANCE} path={INSTANCE_PATHS.calls} kinds={['calls', 'conversations']} /> },
}


/** TES-551 (M2): the server's kill switch of custom AI agents. */
function AgentsPage() {
  const agentsOn = useInstanceModuleOn('agents')
  return (
    <div className="space-y-4">
      {agentsOn === false && (
        <Alert data-testid="instance-agents-module-off"><Bot /><AlertTitle>The AI agents module is off</AlertTitle>
          <AlertDescription>No custom agent runs on this server now. The switch below still holds when the module is turned on again in Modules & plugins.</AlertDescription></Alert>
      )}
      <PauseCard scopeLabel="every project on this server" queryKey={pauseKey('instance')} get={() => pauseApi('instance').get()} set={(x) => pauseApi('instance').set(x)} canWrite testId="instance-agents-pause" />
    </div>
  )
}

function ProvidersPage() {
  const q = useInstanceAi()
  const v = q.data
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-36 rounded-xl" /><Skeleton className="h-96 rounded-xl" /></div>
  return (
    <div className="space-y-6">
      <StatusCard view={v} />
      <SettingsForm view={v} key={`${v.updatedAt ?? 'default'}-${v.source}`} />
      {/* TES-551 (M5): the AI log as OpenTelemetry traces (off by default). */}
      <TraceExportCard />
    </div>
  )
}

// TES-823: this page is where the models are saved: the badge says Saved, never a link to the page itself.
const sourceText = (v: InstanceAiView) => v.source === 'stored' ? 'Saved' : 'Not configured'
const imagesText = (x: boolean | null) => x === true ? 'Yes' : x === false ? 'No model accepts images' : 'Unknown'

function StatusCard({ view: v }: { view: InstanceAiView }) {
  const qc = useQueryClient()
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<LlmTestResult | { error: unknown } | null>(null)
  const test = async () => {
    setTesting(true); setResult(null)
    try { setResult(await instanceAiApi.test()) } catch (e) { setResult({ error: e }) } finally { setTesting(false); void qc.invalidateQueries({ queryKey: instanceAiKey }) }
  }
  const chain = v.effective.chain
  return (
    <Section title={<span className="flex items-center gap-2"><Bot className="size-4 text-muted-foreground" />Model in use</span>}
      actions={v.effective.available && <Button variant="outline" size="sm" onClick={test} disabled={testing} data-testid="instance-ai-test-current">{testing ? <Loader2 className="animate-spin" /> : <PlugZap />}Test</Button>}>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]" data-testid="instance-ai-status">
        <dt className="text-muted-foreground">Status</dt>
        <dd className="flex flex-wrap items-center gap-2">
          {v.effective.available ? <Badge variant="secondary" className="gap-1"><CheckCircle2 className="size-3 text-emerald-600" />Ready</Badge> : <Badge variant="outline">Off</Badge>}
          <Badge variant="outline" className="gap-1" data-testid="instance-ai-source">{sourceText(v)}</Badge>
        </dd>
        {v.effective.available && <>
          <dt className="text-muted-foreground">{chain.length > 1 ? 'Models' : 'Model'}</dt>
          <dd className="min-w-0">
            <ol className="space-y-1">
              {chain.map((e) => (
                <li key={e.index} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-xs text-muted-foreground">{e.index === 0 ? (chain.length > 1 ? 'Main' : '') : `Fallback ${e.index}`}</span>
                  <span className="font-mono text-xs break-all">{e.model}</span>
                  <span className="text-xs text-muted-foreground">{kindLabel(e.provider)}</span>
                  {e.vision === true && <ImageIcon className="size-3.5 text-muted-foreground" aria-label="Accepts images" />}
                </li>
              ))}
            </ol>
          </dd>
          <dt className="text-muted-foreground">Images</dt><dd data-testid="instance-ai-images">{imagesText(v.effective.canSeeImages)}</dd>
          {v.purposes.filter((p) => v.effective.purposes[p.id]?.source === 'purpose').map((p) => {
            const own = v.effective.purposes[p.id].chain
            return (
              <div key={p.id} className="contents" data-testid={`instance-ai-status-${p.id}`}>
                <dt className="text-muted-foreground">{p.label}</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-mono text-xs break-all">{own[0]?.model}</span>
                  <span className="text-xs text-muted-foreground">{kindLabel(own[0]?.provider ?? null)}{own.length > 1 ? ` · ${own.length - 1} fallback${own.length > 2 ? 's' : ''}` : ''}</span>
                </dd>
              </div>
            )
          })}
        </>}
        {!v.effective.available && !v.problem && <><dt className="text-muted-foreground">Effect</dt><dd className="text-muted-foreground">AI actions, AI steps and AI plugins are unavailable until you choose a provider.</dd></>}
        {v.updatedAt && v.source === 'stored' && <><dt className="text-muted-foreground">Changed</dt><dd>{fullDate(v.updatedAt)}</dd></>}
      </dl>
      {v.problem && <Alert variant="destructive" className="mt-4"><CircleX /><AlertTitle>The saved model cannot be used</AlertTitle><AlertDescription><p>{v.problem.message}</p><p className="text-muted-foreground">{v.problem.hint}</p></AlertDescription></Alert>}
      {result && <div className="mt-4"><TestResult r={result} /></div>}
    </Section>
  )
}

// ------------------------------------------------------------------------------------------------ the form
type Draft = { providers: LlmConnection[]; models: LlmModelEntry[]; purposes: Record<string, LlmModelEntry[]> }
type Outcome = { type: 'verify' | 'saved'; result: LlmTestResult | null } | { type: 'error'; error: unknown }

const newId = (kind: LlmKind, taken: string[]) => {
  const base = kind === 'openai-compatible' ? 'custom' : kind
  let id = base
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`
  return id
}
const emptyConn = (id: string, kind: LlmKind): LlmConnection => ({ id, kind, label: null, baseUrl: null, effort: null, referer: null, title: null, headers: [] })
const emptyModel = (provider: string): LlmModelEntry => ({ provider, model: null, vision: null, priceInput: null, priceOutput: null })
const baseOf = (c: LlmConnection, v: InstanceAiView) => (c.baseUrl ?? v.providers.find((p) => p.id === c.kind)?.defaultBaseUrl ?? '').replace(/\/$/, '')
const plainModel = ({ provider, model, vision, priceInput, priceOutput }: LlmModelEntry) => ({ provider, model, vision, priceInput, priceOutput })
/** The purposes with every list changed by `fn`; a purpose left without models goes back to the default chain. */
const mapPurposes = (p: Draft['purposes'], fn: (list: LlmModelEntry[]) => LlmModelEntry[]): Draft['purposes'] => Object.fromEntries(Object.entries(p).map(([k, l]) => [k, fn(l)] as const).filter(([, l]) => l.length))
const comparable = (d: Draft) => JSON.stringify({ providers: d.providers, models: d.models.map(plainModel),
  purposes: Object.entries(d.purposes ?? {}).filter(([, l]) => l.length).sort(([a], [b]) => a.localeCompare(b)).map(([k, l]) => [k, l.map(plainModel)]) })

/** One model chain as rows (the main model, then the fallbacks): the default chain and each purpose's chain use it. */
function ModelChain({ models, onChange, label, providers, view, lists, onLoadList }: {
  models: LlmModelEntry[]; onChange: (models: LlmModelEntry[]) => void; label: string
  providers: LlmConnection[]; view: InstanceAiView; lists: Record<string, ListState>; onLoadList: (c: LlmConnection) => void
}) {
  const move = (i: number, delta: -1 | 1) => {
    const j = i + delta
    if (j < 0 || j >= models.length) return
    const next = [...models]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  return (
    <ol className="space-y-3" aria-label={label}>
      {models.map((m, i) => (
        <ModelRow key={i} entry={m} index={i} count={models.length} providers={providers} view={view} list={lists[m.provider]}
          onChange={(x) => onChange(models.map((y, j) => j === i ? x : y))} onMove={(d) => move(i, d)} onRemove={() => onChange(models.filter((_, j) => j !== i))}
          onLoadList={() => { const c = providers.find((x) => x.id === m.provider); if (c) onLoadList(c) }} />
      ))}
    </ol>
  )
}

function SettingsForm({ view }: { view: InstanceAiView }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<Draft>(() => ({ providers: view.settings.providers.map((c) => ({ ...c, headers: [...c.headers] })), models: view.settings.models.map((m) => ({ ...m })),
    purposes: mapPurposes(view.settings.purposes ?? {}, (l) => l.map((m) => ({ ...m }))) }))
  const [secrets, setSecrets] = useState<GivenSecrets>({})
  const [lists, setLists] = useState<Record<string, ListState>>({})
  const [busy, setBusy] = useState<null | 'verify' | 'save' | 'reset'>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const typedSecrets = Object.values(secrets).some((g) => g.apiKey !== undefined || Object.keys(g.headers ?? {}).length > 0)
  const dirty = comparable(draft) !== comparable(view.settings) || typedSecrets
  const update = (fn: (d: Draft) => Draft) => { setDraft(fn); setOutcome(null) }
  const savedFor = (c: LlmConnection) => {
    const before = view.settings.providers.find((x) => x.id === c.id)
    return before && before.kind === c.kind && baseOf(before, view) === baseOf(c, view) ? view.secrets.providers[c.id] ?? null : null
  }

  // Providers
  const addProvider = (kind: LlmKind) => update((d) => {
    const id = newId(kind, d.providers.map((c) => c.id))
    return { ...d, providers: [...d.providers, emptyConn(id, kind)], models: d.models.length ? d.models : [emptyModel(id)] }
  })
  const changeProvider = (i: number, next: LlmConnection) => {
    const before = draft.providers[i]
    let c = next
    if (before.kind !== c.kind || before.baseUrl !== c.baseUrl || JSON.stringify(before.headers) !== JSON.stringify(c.headers)) setLists((l) => { const n = { ...l }; delete n[before.id]; return n })
    if (before.kind !== c.kind) {
      // Another kind: its own fields and key; a provider not saved yet also takes an id after its new kind.
      const saved = view.settings.providers.some((x) => x.id === before.id)
      if (!saved) c = { ...c, id: newId(c.kind, draft.providers.filter((_, j) => j !== i).map((x) => x.id)) }
      setSecrets((s) => { const n = { ...s }; delete n[before.id]; return n })
    }
    const rehome = (list: LlmModelEntry[]) => before.kind !== c.kind ? list.map((m) => m.provider === before.id ? { ...emptyModel(c.id) } : m) : list
    update((d) => ({ providers: d.providers.map((x, j) => j === i ? c : x), models: rehome(d.models), purposes: mapPurposes(d.purposes, rehome) }))
  }
  const removeProvider = async (i: number) => {
    const c = draft.providers[i]
    const usedBy = [...draft.models, ...Object.values(draft.purposes).flat()].filter((m) => m.provider === c.id).length
    if (usedBy && !(await confirmDialog({ title: `Remove ${providerName(c)}?`, description: `Its ${usedBy === 1 ? 'model is' : `${usedBy} models are`} removed from the list too. Nothing changes until you save.`, confirmLabel: 'Remove', destructive: true }))) return
    update((d) => ({ providers: d.providers.filter((_, j) => j !== i), models: d.models.filter((m) => m.provider !== c.id), purposes: mapPurposes(d.purposes, (l) => l.filter((m) => m.provider !== c.id)) }))
    setSecrets((s) => { const n = { ...s }; delete n[c.id]; return n })
  }
  const loadList = async (c: LlmConnection) => {
    setLists((l) => ({ ...l, [c.id]: { status: 'loading' } }))
    const g = secrets[c.id]
    const typed = { ...(typeof g?.apiKey === 'string' ? { apiKey: g.apiKey } : {}), ...(g?.headers ? { headers: Object.fromEntries(Object.entries(g.headers).filter(([, v]) => typeof v === 'string')) } : {}) }
    try {
      const data = await instanceAiApi.models({ provider: c, ...(Object.keys(typed).length ? { secrets: typed } : {}) })
      setLists((l) => ({ ...l, [c.id]: { status: 'ok', data } }))
    } catch (e) { setLists((l) => ({ ...l, [c.id]: { status: 'error', error: e } })) }
  }

  // Models
  const addFallback = () => update((d) => ({ ...d, models: [...d.models, emptyModel(d.models.at(-1)?.provider ?? d.providers[0].id)] }))
  // Use for (TES-520): a purpose is on the default chain (no entry) or has a chain of its own.
  const setPurpose = (id: string, list: LlmModelEntry[] | null) => update((d) => {
    const purposes = { ...d.purposes }
    if (list?.length) purposes[id] = list; else delete purposes[id]
    return { ...d, purposes }
  })

  const body = (extra: Record<string, unknown>) => {
    const s = Object.fromEntries(Object.entries(secrets).filter(([id]) => draft.providers.some((c) => c.id === id)).map(([id, g]) => [id, {
      ...(g.apiKey !== undefined ? { apiKey: g.apiKey } : {}),
      ...(g.headers ? { headers: Object.fromEntries(Object.entries(g.headers).filter(([name]) => draft.providers.find((c) => c.id === id)?.headers.includes(name))) } : {}),
    }]))
    const purposes = Object.fromEntries(view.purposes.map((p) => [p.id, draft.purposes[p.id]?.length ? draft.purposes[p.id].map(plainModel) : null]))
    return { providers: draft.providers, models: draft.models.map(plainModel), purposes, ...(Object.keys(s).length ? { secrets: s } : {}), ...extra }
  }
  const run = async (what: 'verify' | 'save') => {
    setBusy(what); setOutcome(null)
    try {
      const r = await instanceAiApi.put(body(what === 'verify' ? { dryRun: true, verify: true } : { verify: draft.models.length > 0 }))
      if (what === 'verify') { setOutcome({ type: 'verify', result: r.verify ?? null }); return }
      const { dryRun: _d, verify: _v, ...rest } = r
      qc.setQueryData(instanceAiKey, rest)
      void qc.invalidateQueries({ queryKey: ['plugin-details'] })
      toast.success('AI settings saved', { description: r.effective.available ? `Using ${r.effective.model}${r.effective.fallbacks ? ` and ${r.effective.fallbacks} fallback${r.effective.fallbacks > 1 ? 's' : ''}` : ''}` : 'AI features are off' })
    } catch (e) { setOutcome({ type: 'error', error: e }) } finally { setBusy(null) }
  }
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Turn the server\'s AI off?', description: 'The saved providers, models and keys are removed. AI actions, AI steps and AI plugins stop working until you set one up again.', confirmLabel: 'Turn off', destructive: true }))) return
    setBusy('reset')
    try { qc.setQueryData(instanceAiKey, await instanceAiApi.reset()); toast.success('AI turned off') } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  const empty = !draft.providers.length
  const addMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={draft.providers.length >= view.limits.providers} data-testid="instance-ai-add-provider"><Plus />Add provider<ChevronDown className="opacity-60" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{KINDS.map((k) => <DropdownMenuItem key={k} onSelect={() => addProvider(k)} data-testid={`instance-ai-add-${k}`}>{KIND_LABEL[k]}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void run('save') }} data-testid="instance-ai-form">
      <Section title="Providers" description="Keys and header values are encrypted and never shown again. Check key lists the models for free."
        actions={<>{view.source === 'stored' && <Button type="button" variant="ghost" size="sm" onClick={reset} disabled={!!busy} data-testid="instance-ai-reset">{busy === 'reset' ? <Loader2 className="animate-spin" /> : <RotateCcw />}Turn off</Button>}{!empty && addMenu}</>}>
        {empty ? (
          <div className="space-y-3 py-2 text-center" data-testid="instance-ai-empty">
            <p className="text-sm text-muted-foreground">AI is off. Choose a provider to start:</p>
            <div className="mx-auto grid max-w-xl gap-2 sm:grid-cols-2">
              {KINDS.map((k) => {
                const info = view.providers.find((p) => p.id === k)!
                return (
                  <button key={k} type="button" onClick={() => addProvider(k)} className="rounded-lg border p-3 text-left transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid={`instance-ai-start-${k}`}>
                    <span className="block text-sm font-medium">{KIND_LABEL[k]}</span>
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{info.description}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {draft.providers.map((c, i) => (
              <ProviderCard key={i} conn={c} view={view} saved={savedFor(c)} given={secrets[c.id]} list={lists[c.id]} used={[...draft.models, ...Object.values(draft.purposes).flat()].some((m) => m.provider === c.id)}
                onChange={(x) => changeProvider(i, x)} onSecrets={(g) => { setSecrets((s) => ({ ...s, [c.id]: g })); setOutcome(null) }} onCheck={() => loadList(c)} onRemove={() => removeProvider(i)} />
            ))}
          </div>
        )}
      </Section>

      {!empty && (
        <Section title="Models" description="The main model answers first; when its provider fails, the fallbacks are tried in order. Images go only to models that accept them."
          actions={<Button type="button" variant="outline" size="sm" onClick={addFallback} disabled={draft.models.length >= view.limits.models} data-testid="instance-ai-add-fallback"><Plus />Add fallback</Button>}>
          {draft.models.length ? (
            <ModelChain models={draft.models} onChange={(models) => update((d) => ({ ...d, models }))} label="Models in order" providers={draft.providers} view={view} lists={lists} onLoadList={(c) => void loadList(c)} />
          ) : (
            <div className="flex flex-col items-center gap-2 py-4 text-center text-sm text-muted-foreground">
              <p>No model yet.</p>
              <Button type="button" size="sm" onClick={() => update((d) => ({ ...d, models: [emptyModel(d.providers[0].id)] }))}><Plus />Add the main model</Button>
            </div>
          )}
          {!draft.models.some((m) => m.vision === true || draft.providers.find((c) => c.id === m.provider)?.kind === 'anthropic' || (draft.providers.find((c) => c.id === m.provider)?.kind === 'openrouter' && m.vision !== false)) && draft.models.length > 0 && (
            <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="instance-ai-no-vision"><TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />No model is known to accept images: alt text and image descriptions need one. Set "Accepts images" on a model that can see them, or add one as a fallback.</p>
          )}
        </Section>
      )}

      {!empty && (
        <Section title="Use for" description="A purpose can have models of its own. Everything else (AI actions, AI steps in automations, plugins) and every purpose on Default model uses the models above. A project with its own models uses those for everything.">
          {!draft.models.length ? (
            <p className="py-2 text-center text-sm text-muted-foreground" data-testid="instance-ai-purposes-empty">Add the main model first. Then you can choose other models for single purposes.</p>
          ) : (
            <div className="divide-y" data-testid="instance-ai-purposes">
              {view.purposes.map((p) => {
                const own = draft.purposes[p.id]
                const main = draft.models[0]
                return (
                  <div key={p.id} className="space-y-3 py-4 first:pt-0 last:pb-0" data-testid={`instance-ai-purpose-${p.id}`} data-source={own ? 'purpose' : 'default'}>
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_13rem] sm:items-center">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{p.label}</p>
                        <p className="text-xs text-muted-foreground">{p.description}</p>
                      </div>
                      <Select value={own ? 'own' : 'default'} onValueChange={(x) => setPurpose(p.id, x === 'own' ? [emptyModel(main.provider)] : null)}>
                        <SelectTrigger className="w-full" aria-label={`Models for ${p.label}`} data-testid={`instance-ai-purpose-select-${p.id}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="default">Default model</SelectItem>
                          <SelectItem value="own">Its own models</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {own ? (
                      <>
                        <ModelChain models={own} onChange={(list) => setPurpose(p.id, list)} label={`Models for ${p.label} in order`} providers={draft.providers} view={view} lists={lists} onLoadList={(c) => void loadList(c)} />
                        <Button type="button" variant="outline" size="sm" onClick={() => setPurpose(p.id, [...own, emptyModel(own.at(-1)?.provider ?? main.provider)])} disabled={own.length >= view.limits.models} data-testid={`instance-ai-purpose-add-${p.id}`}><Plus />Add fallback</Button>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground">Uses the main model{main.model ? <> (<span className="font-mono break-all">{main.model}</span>)</> : ''}{draft.models.length > 1 ? ' and its fallbacks' : ''}.</p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </Section>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!empty && <span className="mr-auto text-xs text-muted-foreground">Test connection makes one tiny call per model (a few tokens each) without saving.</span>}
          {!empty && <Button type="button" variant="outline" onClick={() => run('verify')} disabled={!!busy || !draft.models.length} data-testid="instance-ai-verify">{busy === 'verify' ? <Loader2 className="animate-spin" /> : <PlugZap />}Test connection</Button>}
          <Button type="submit" disabled={!!busy || !dirty} data-testid="instance-ai-save">{busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
        </div>
        {outcome && (outcome.type === 'error' ? <TestResult r={{ error: outcome.error }} /> : outcome.result ? <TestResult r={outcome.result} /> : null)}
      </div>
    </form>
  )
}

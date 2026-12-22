// The AI connections of the server (Server admin › AI › Connections) and of an organization (TES-864: Organization settings ›
// AI › Connections, `org`): the same settings on two levels, so one screen for both.
//  - the status of the models in use, with Test;
//  - Providers, Models (the main one, then fallbacks) and Use for (a chain per purpose), saved together. Keys are write-only.
// API: GET|PATCH|DELETE /v1/instance/ai or /v1/organizations/:oid/ai, with POST …/test and …/models (lib/ai.ts llmApi).
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CheckCircle2, ChevronDown, CircleX, Image as ImageIcon, Loader2, PlugZap, Plus, RotateCcw, Save, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { fullDate } from '@/lib/time'
import { llmApi, llmKey, KIND_LABEL, type InstanceAiView, type LlmConnection, type LlmKind, type LlmModelEntry, type LlmTestResult } from '@/lib/ai'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { Section } from '@/screens/identity/Shell'
import { BudgetBar, BudgetFields, budgetDraftOf, parseBudget, type BudgetDraft } from '@/components/ai/parts'
import { resetAtText, untilText } from '@/lib/ai-governance'
import { Advanced } from '@/components/app/Advanced' // TES-946
import { TestResult } from '@/components/ai/TestResult'
import { toastError } from '@/lib/toast'
import { KINDS, ModelRow, ProviderCard, providerName, type GivenSecrets, type ListState } from './InstanceAiEditors'

const kindLabel = (k: string | null) => (k && KIND_LABEL[k]) ?? k ?? ''

/** Whose connections: an organization's, or the server's when left out. */
export interface LlmOrg { oid: string; name: string }

export function LlmConnections({ org, canWrite = true, footer }: { org?: LlmOrg; canWrite?: boolean; footer?: ReactNode | ((view: InstanceAiView) => ReactNode) }) {
  const q = useQuery({ queryKey: llmKey(org?.oid), queryFn: llmApi(org?.oid).get, staleTime: 10_000 })
  const v = q.data
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-36 rounded-xl" /><Skeleton className="h-96 rounded-xl" /></div>
  return (
    <div className="space-y-6">
      <StatusCard view={v} org={org} canWrite={canWrite} />
      {canWrite ? <SettingsForm view={v} org={org} key={`${v.updatedAt ?? 'default'}-${v.source}`} /> : org && v.source === 'stored' && <SpendingCap view={v} />}
      {typeof footer === 'function' ? footer(v) : footer}
    </div>
  )
}

// TES-823: this page is where the models are saved: the badge says Saved, never a link to the page itself.
const sourceText = (v: InstanceAiView) => v.source === 'stored' ? 'Saved' : 'Not configured'
const imagesText = (x: boolean | null) => x === true ? 'Yes' : x === false ? 'No model accepts images' : 'Unknown'

function StatusCard({ view: v, org, canWrite }: { view: InstanceAiView; org?: LlmOrg; canWrite: boolean }) {
  const qc = useQueryClient()
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<LlmTestResult | { error: unknown } | null>(null)
  const test = async () => {
    setTesting(true); setResult(null)
    try { setResult(await llmApi(org?.oid).test()) } catch (e) { setResult({ error: e }) } finally { setTesting(false); void qc.invalidateQueries({ queryKey: llmKey(org?.oid) }) }
  }
  const chain = v.effective.chain
  return (
    <Section title={<span className="flex items-center gap-2"><Bot className="size-4 text-muted-foreground" />Model in use</span>}
      actions={v.effective.available && canWrite && <Button variant="outline" size="sm" onClick={test} disabled={testing} data-testid="instance-ai-test-current">{testing ? <Loader2 className="animate-spin" /> : <PlugZap />}Test</Button>}>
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
        {!v.effective.available && !v.problem && <><dt className="text-muted-foreground">Effect</dt><dd className="text-muted-foreground">{org ? 'The organization’s projects use the server’s connection, where an instance admin allows it.' : 'AI actions, AI steps and AI plugins are unavailable until you choose a provider.'}</dd></>}
        {v.updatedAt && v.source === 'stored' && <><dt className="text-muted-foreground">Changed</dt><dd>{fullDate(v.updatedAt)}</dd></>}
      </dl>
      {v.problem && <Alert variant="destructive" className="mt-4"><CircleX /><AlertTitle>The saved model cannot be used</AlertTitle><AlertDescription><p>{v.problem.message}</p><p className="text-muted-foreground">{v.problem.hint}</p></AlertDescription></Alert>}
      {result && <div className="mt-4"><TestResult r={result} /></div>}
    </Section>
  )
}

// ------------------------------------------------------------------------------------------------ the form
/** `budget`: the spending cap, on an organization's connection only. */
type Draft = { providers: LlmConnection[]; models: LlmModelEntry[]; purposes: Record<string, LlmModelEntry[]>; budget: BudgetDraft }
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
const comparable = (d: Omit<Draft, 'budget'>) => JSON.stringify({ providers: d.providers, models: d.models.map(plainModel),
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

/**
 * TES-864: the spending cap of an organization's connection and what the connection spent in its period: the same budget
 * as a project's. Saved with the form; without `onChange` it is only shown.
 */
function SpendingCap({ view, draft, onChange }: { view: InstanceAiView; draft?: BudgetDraft; onChange?: (b: BudgetDraft) => void }) {
  const u = view.usage
  if (!u) return null
  const unpriced = [...new Set([...view.effective.chain, ...Object.values(view.effective.purposes).flatMap((p) => p.chain)].filter((m) => !m.cost).map((m) => m.model ?? m.providerId))]
  return (
    <Section title="Spending cap" description="A limit per day, week or month (UTC) on what this connection spends, in every project and in the organization’s digests. At the cap, AI calls on it stop until the period resets; the server’s connection does not take over.">
      <div className="grid gap-4" data-testid="org-ai-cap">
        {u.over && (
          <Alert data-testid="org-ai-cap-reached"><TriangleAlert /><AlertTitle>AI calls on this connection are stopped</AlertTitle>
            <AlertDescription><p>They resume {untilText(u.resetsAt)} ({resetAtText(u.resetsAt)}), or when the cap is raised.</p></AlertDescription></Alert>
        )}
        <div className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)] md:items-start">
          {draft && onChange && <BudgetFields value={draft} onChange={onChange} idPrefix="org-ai-cap" />}
          <div className="min-w-0 rounded-lg border bg-muted/20 p-3" data-testid="org-ai-cap-usage">
            <BudgetBar spent={u.spentUsd} limit={u.limitUsd} period={u.period} resetsAt={u.resetsAt} />
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">{u.calls.toLocaleString('en')} {u.calls === 1 ? 'call' : 'calls'} {u.period === 'day' ? 'today' : `this ${u.period}`}</p>
          </div>
        </div>
        {unpriced.length > 0 && <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="org-ai-cap-unpriced"><TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />No price is known for {unpriced.join(', ')}: its calls count as $0. Enter the prices of the model above so the cap can hold them.</p>}
      </div>
    </Section>
  )
}

function SettingsForm({ view, org }: { view: InstanceAiView; org?: LlmOrg }) {
  const llm = llmApi(org?.oid)
  const key = llmKey(org?.oid)
  const qc = useQueryClient()
  const [draft, setDraft] = useState<Draft>(() => ({ providers: view.settings.providers.map((c) => ({ ...c, headers: [...c.headers] })), models: view.settings.models.map((m) => ({ ...m })),
    purposes: mapPurposes(view.settings.purposes ?? {}, (l) => l.map((m) => ({ ...m }))), budget: budgetDraftOf(view.settings.budget ?? null) }))
  const [secrets, setSecrets] = useState<GivenSecrets>({})
  const [lists, setLists] = useState<Record<string, ListState>>({})
  const [busy, setBusy] = useState<null | 'verify' | 'save' | 'reset'>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const typedSecrets = Object.values(secrets).some((g) => g.apiKey !== undefined || Object.keys(g.headers ?? {}).length > 0)
  const connectionsDirty = comparable(draft) !== comparable(view.settings) || typedSecrets
  const budget = parseBudget(draft.budget)
  const budgetDirty = !!org && JSON.stringify(budget) !== JSON.stringify(view.settings.budget ?? null)
  const dirty = connectionsDirty || budgetDirty
  const update = (fn: (d: Draft) => Draft) => { setDraft(fn); setOutcome(null) }
  const savedFor = (c: LlmConnection) => {
    const before = view.settings.providers.find((x) => x.id === c.id)
    return before && before.kind === c.kind && baseOf(before, view) === baseOf(c, view) ? view.secrets.providers[c.id] ?? null : null
  }

  // Providers
  const addProvider = (kind: LlmKind) => {
    const conn = emptyConn(newId(kind, draft.providers.map((c) => c.id)), kind)
    update((d) => ({ ...d, providers: [...d.providers, conn], models: d.models.length ? d.models : [emptyModel(conn.id)] }))
    if (kind === 'ollama' && view.privateAddresses !== false) void loadList(conn) // TES-943: no key to wait for
  }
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
    update((d) => ({ ...d, providers: d.providers.map((x, j) => j === i ? c : x), models: rehome(d.models), purposes: mapPurposes(d.purposes, rehome) }))
  }
  const removeProvider = async (i: number) => {
    const c = draft.providers[i]
    const usedBy = [...draft.models, ...Object.values(draft.purposes).flat()].filter((m) => m.provider === c.id).length
    if (usedBy && !(await confirmDialog({ title: `Remove ${providerName(c)}?`, description: `Its ${usedBy === 1 ? 'model is' : `${usedBy} models are`} removed from the list too. Nothing changes until you save.`, confirmLabel: 'Remove', destructive: true }))) return
    update((d) => ({ ...d, providers: d.providers.filter((_, j) => j !== i), models: d.models.filter((m) => m.provider !== c.id), purposes: mapPurposes(d.purposes, (l) => l.filter((m) => m.provider !== c.id)) }))
    setSecrets((s) => { const n = { ...s }; delete n[c.id]; return n })
  }
  const loadList = async (c: LlmConnection) => {
    setLists((l) => ({ ...l, [c.id]: { status: 'loading' } }))
    const g = secrets[c.id]
    const typed = { ...(typeof g?.apiKey === 'string' ? { apiKey: g.apiKey } : {}), ...(g?.headers ? { headers: Object.fromEntries(Object.entries(g.headers).filter(([, v]) => typeof v === 'string')) } : {}) }
    try {
      const data = await llm.models({ provider: c, ...(Object.keys(typed).length ? { secrets: typed } : {}) })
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
    return { providers: draft.providers, models: draft.models.map(plainModel), purposes, ...(Object.keys(s).length ? { secrets: s } : {}), ...(budgetDirty && budget !== 'invalid' ? { budget } : {}), ...extra }
  }
  const run = async (what: 'verify' | 'save') => {
    setBusy(what); setOutcome(null)
    try {
      const r = await llm.put(body(what === 'verify' ? { dryRun: true, verify: true } : { verify: connectionsDirty && draft.models.length > 0 })) // a changed cap alone is saved without calling the models
      if (what === 'verify') { setOutcome({ type: 'verify', result: r.verify ?? null }); return }
      const { dryRun: _d, verify: _v, ...rest } = r
      qc.setQueryData(key, rest)
      if (org) void qc.invalidateQueries({ queryKey: ['ai-gov'] }) // its projects' AI settings show the connection
      void qc.invalidateQueries({ queryKey: ['plugin-details'] })
      toast.success('AI settings saved', { description: r.effective.available ? `Using ${r.effective.model}${r.effective.fallbacks ? ` and ${r.effective.fallbacks} fallback${r.effective.fallbacks > 1 ? 's' : ''}` : ''}` : org ? 'The projects use the server’s connection' : 'AI features are off' })
    } catch (e) { setOutcome({ type: 'error', error: e }) } finally { setBusy(null) }
  }
  const reset = async () => {
    if (!(await confirmDialog(org
      ? { title: `Remove the connections of ${org.name}?`, description: 'The saved providers, models and keys are removed, and the spending cap with them. Its projects use the server’s connection from their next call, where an instance admin allows it; elsewhere AI stops.', confirmLabel: 'Remove', destructive: true }
      : { title: 'Turn the server\'s AI off?', description: 'The saved providers, models and keys are removed. AI actions, AI steps and AI plugins stop working until you set one up again.', confirmLabel: 'Turn off', destructive: true }))) return
    setBusy('reset')
    try { qc.setQueryData(key, await llm.reset()); if (org) void qc.invalidateQueries({ queryKey: ['ai-gov'] }); toast.success(org ? 'Connections removed' : 'AI turned off') } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  const listedVision = (m: LlmModelEntry) => { const l = lists[m.provider]; return l?.status === 'ok' && l.data.models.find((x) => x.id === m.model)?.vision === true }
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
      <Section title="Connections" description="Keys and header values are encrypted and never shown again. Check key lists the models for free."
        actions={<>{view.source === 'stored' && <Button type="button" variant="ghost" size="sm" onClick={reset} disabled={!!busy} data-testid="instance-ai-reset">{busy === 'reset' ? <Loader2 className="animate-spin" /> : <RotateCcw />}{org ? 'Remove all' : 'Turn off'}</Button>}{!empty && addMenu}</>}>
        {empty ? (
          <div className="space-y-3 py-2 text-center" data-testid="instance-ai-empty">
            <p className="text-sm text-muted-foreground">{org ? 'No connection yet. Choose a provider to start:' : 'AI is off. Choose a provider to start:'}</p>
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
          {!draft.models.some((m) => m.vision === true || draft.providers.find((c) => c.id === m.provider)?.kind === 'anthropic' || (draft.providers.find((c) => c.id === m.provider)?.kind === 'openrouter' && m.vision !== false) || (m.vision === null && (m.visionDetected || listedVision(m)))) && draft.models.length > 0 && (
            <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="instance-ai-no-vision"><TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />No model is known to accept images: alt text and image descriptions need one. Set "Accepts images" (Images and prices) on a model that can see them, or add one as a fallback.</p>
          )}
        </Section>
      )}

      {!empty && (
        <Advanced className="bg-card" testId="instance-ai-use-for" title="Use for" hint="Other models for the assistant, translation or transcription" inUse={Object.keys(view.settings.purposes ?? {}).length > 0}>
          <p className="text-sm text-muted-foreground">Everything uses the models above. Here one purpose can have models of its own. A project with its own models uses those for everything.</p>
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
        </Advanced>
      )}

      {org && !empty && <SpendingCap view={view} draft={draft.budget} onChange={(b) => update((d) => ({ ...d, budget: b }))} />}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!empty && <span className="mr-auto text-xs text-muted-foreground">Test connection makes one tiny call per model (a few tokens each) without saving.</span>}
          {!empty && <Button type="button" variant="outline" onClick={() => run('verify')} disabled={!!busy || !draft.models.length} data-testid="instance-ai-verify">{busy === 'verify' ? <Loader2 className="animate-spin" /> : <PlugZap />}Test connection</Button>}
          <Button type="submit" disabled={!!busy || !dirty || budget === 'invalid'} data-testid="instance-ai-save">{busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
        </div>
        {outcome && (outcome.type === 'error' ? <TestResult r={{ error: outcome.error }} /> : outcome.result ? <TestResult r={outcome.result} /> : null)}
      </div>
    </form>
  )
}

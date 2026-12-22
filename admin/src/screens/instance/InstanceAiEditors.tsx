// 0.22 (TES-336): the editors of Server admin › AI: one card per provider (each kind has its own fields and a free check that
// lists its models) and the ordered model list (the main model, then fallbacks), with a model picker, "Accepts images"
// and prices. State lives in InstanceAi.tsx; these components only render and report changes.
import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, CheckCircle2, ChevronsUpDown, Image as ImageIcon, ListChecks, Loader2, Plus, Trash2 } from 'lucide-react'
import { describeError } from '@/lib/api'
import { fmtModelPrice } from '@/lib/ai-governance'
import { KIND_LABEL, type InstanceAiView, type LlmConnection, type LlmKind, type LlmModelEntry, type ListedModel, type ModelListResult, type SecretState } from '@/lib/ai'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Field, SecretInput } from '@/screens/email/fields'
import { cn } from '@/lib/utils'
import { Advanced } from '@/components/app/Advanced' // TES-946
import { noAutofill } from '@/lib/autofill'
import { ErrorState } from '@/components/app/StateScreen' // TES-808
import { ActionError } from '@/components/app/common'

export type GivenSecrets = Record<string, { apiKey?: string | null; headers?: Record<string, string | null> }>
export type ListState = { status: 'loading' } | { status: 'ok'; data: ModelListResult } | { status: 'error'; error: unknown }

export const KINDS: LlmKind[] = ['anthropic', 'openai', 'openrouter', 'ollama', 'ollama-cloud', 'openai-compatible']
const KIND_HINT: Record<LlmKind, string> = {
  anthropic: 'An API key from console.anthropic.com.',
  openai: 'An API key from platform.openai.com.',
  openrouter: 'One key from openrouter.ai/keys for hundreds of models. Every answer reports its cost.',
  ollama: 'Models on your own computer or server, without a key. The address is filled in; change it when Ollama runs elsewhere.',
  'ollama-cloud': 'A key from ollama.com/settings/keys. The address is filled in.',
  'openai-compatible': 'Any endpoint with /chat/completions and JSON schema output: LM Studio, vLLM or a gateway.',
}
const ADVANCED_HINT: Partial<Record<LlmKind, string>> = { anthropic: 'Base URL, effort', openai: 'Base URL', openrouter: 'Base URL, how your app shows on OpenRouter', 'ollama-cloud': 'Base URL', 'openai-compatible': 'Extra headers' }
const CUSTOM_PRESETS = [
  { label: 'LM Studio', url: 'http://localhost:1234/v1' },
  { label: 'vLLM', url: 'http://localhost:8000/v1' },
]
const MODEL_PLACEHOLDER: Record<LlmKind, string> = { anthropic: 'claude-sonnet-5-5 (default)', openai: 'e.g. gpt-5.5', openrouter: 'e.g. anthropic/claude-sonnet-5-5', ollama: 'e.g. qwen3:8b', 'ollama-cloud': 'e.g. gemma4:31b', 'openai-compatible': 'e.g. llama3.3:70b' }

const SHORT_KIND: Record<LlmKind, string> = { anthropic: 'Anthropic', openai: 'OpenAI', openrouter: 'OpenRouter', ollama: 'Ollama', 'ollama-cloud': 'Ollama Cloud', 'openai-compatible': 'Custom' }
export const providerName = (c: LlmConnection) => c.label ?? KIND_LABEL[c.kind] ?? c.kind
const unset: SecretState = { set: false, hint: null, updatedAt: null }

// ------------------------------------------------------------------------------------------------ provider card
export function ProviderCard({ conn, view, saved, given, list, used, onChange, onSecrets, onCheck, onRemove }: {
  conn: LlmConnection
  view: InstanceAiView
  /** The saved secrets of this provider, when its kind and base URL are unchanged (else a key is needed again). */
  saved: { apiKey: SecretState; headers: Record<string, SecretState> } | null
  given: GivenSecrets[string] | undefined
  list: ListState | undefined
  used: boolean
  onChange: (c: LlmConnection) => void
  onSecrets: (g: GivenSecrets[string]) => void
  onCheck: () => void
  onRemove: () => void
}) {
  const localOk = view.privateAddresses !== false // TES-864: an organization's address must be public on most servers
  const info = view.providers.find((p) => p.id === conn.kind)!
  const set = <K extends keyof LlmConnection>(k: K, v: LlmConnection[K]) => onChange({ ...conn, [k]: v })
  const headerValue = (name: string) => given?.headers?.[name]
  const setHeaderValue = (name: string, v: string | null | undefined) => {
    const headers = { ...(given?.headers ?? {}) }
    if (v === undefined) delete headers[name]; else headers[name] = v
    onSecrets({ ...given, headers })
  }
  const renameHeader = (i: number, name: string) => {
    const old = conn.headers[i]
    const headers = conn.headers.map((h, j) => j === i ? name : h)
    onChange({ ...conn, headers })
    if (given?.headers && old in given.headers) { const next = { ...given.headers, [name]: given.headers[old] }; delete next[old]; onSecrets({ ...given, headers: next }) }
  }
  const removeHeader = (i: number) => {
    const name = conn.headers[i]
    onChange({ ...conn, headers: conn.headers.filter((_, j) => j !== i) })
    if (given?.headers && name in given.headers) { const next = { ...given.headers }; delete next[name]; onSecrets({ ...given, headers: next }) }
  }
  // TES-946: the address is a main field only where a connection needs one; the rest is under Advanced.
  const addressFirst = info.needsBaseUrl || conn.kind === 'ollama'
  const hasAdvanced = conn.kind !== 'ollama' && (conn.kind !== 'ollama-cloud' || !!conn.baseUrl)
  return (
    <section className="min-w-0 rounded-lg border bg-background" data-testid="instance-ai-provider-card" data-kind={conn.kind} data-id={conn.id} aria-label={`${providerName(conn)} provider`}>
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5 sm:px-4">
        <Select value={conn.kind} onValueChange={(k) => onChange({ id: conn.id, kind: k as LlmKind, label: null, baseUrl: null, effort: null, referer: null, title: null, headers: [] })}>
          <SelectTrigger size="sm" className="w-full font-medium sm:w-60" aria-label="Provider kind" data-testid="instance-ai-provider-kind"><SelectValue /></SelectTrigger>
          <SelectContent>{KINDS.map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}</SelectContent>
        </Select>
        {/* TES-946: the id only tells two connections of one kind apart. */}
        {conn.id !== conn.kind && conn.id !== 'custom' && <Badge variant="outline" className="font-mono text-[11px] font-normal" title="The connection's id, used by the model list and the API">{conn.id}</Badge>}
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" variant="outline" size="sm" onClick={onCheck} disabled={list?.status === 'loading'} data-testid="instance-ai-check-provider">
            {list?.status === 'loading' ? <Loader2 className="animate-spin" /> : <ListChecks />}{conn.kind === 'ollama' ? 'List models' : 'Check key'}
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onRemove} aria-label={`Remove ${providerName(conn)}`} title={used ? 'Remove (its models too)' : 'Remove'} data-testid="instance-ai-remove-provider"><Trash2 /></Button>
        </div>
      </div>
      <div className="space-y-3 px-3 py-3 sm:px-4">
        <p className="text-xs text-muted-foreground">{KIND_HINT[conn.kind]}{conn.kind === 'openai-compatible' && (localOk ? ' Local addresses are allowed.' : ' Its address must be public.')}{conn.kind === 'ollama' && !localOk && ' Its address must be public: an organization reaches no server on the private network.'}</p>
        {conn.kind === 'openai-compatible' && localOk && (
          <div className="flex flex-wrap gap-1.5" aria-label="Presets">
            {CUSTOM_PRESETS.map((p) => <Button key={p.url} type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => set('baseUrl', p.url)}>{p.label}</Button>)}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {addressFirst && <Field label={conn.kind === 'ollama' ? 'Address' : 'Base URL'} className="sm:col-span-2" hint={conn.kind === 'ollama' && localOk ? 'When Separe runs in Docker: http://host.docker.internal:11434/v1' : undefined}>
            <Input value={conn.baseUrl ?? ''} onChange={(e) => set('baseUrl', e.target.value.trim() || null)} placeholder={!localOk && conn.kind === 'ollama' ? 'https://ollama.example.com/v1' : info.defaultBaseUrl ?? (localOk ? 'http://localhost:1234/v1' : 'https://llm.example.com/v1')} autoComplete="off" inputMode="url" data-testid="instance-ai-base-url" />
          </Field>}
          {/* TES-943: with a key typed, Ollama Cloud's models load on their own. */}
          <div className="sm:col-span-2" onBlur={() => { if (conn.kind === 'ollama-cloud' && typeof given?.apiKey === 'string' && given.apiKey && !list) onCheck() }}>
            <SecretInput name={`${conn.id}.apiKey`} label={info.needsKey ? 'API key' : 'API key (optional)'} state={saved?.apiKey ?? unset} value={given?.apiKey} onChange={(v) => onSecrets({ ...given, apiKey: v })}
              hint={!saved && view.secrets.providers[conn.id]?.apiKey.set ? 'A new kind or base URL needs the key again.' : undefined} />
          </div>
        </div>
        {hasAdvanced && (
          <Advanced testId="instance-ai-connection-advanced" hint={ADVANCED_HINT[conn.kind]} inUse={!!conn.effort || !!conn.referer || !!conn.title || conn.headers.length > 0 || (!addressFirst && !!conn.baseUrl)}>
            {conn.kind !== 'openai-compatible' && <div className="grid gap-3 sm:grid-cols-2">
              {!addressFirst && <Field label="Base URL" className="sm:col-span-2" hint="Only for a gateway in front of the provider.">
                <Input value={conn.baseUrl ?? ''} onChange={(e) => set('baseUrl', e.target.value.trim() || null)} placeholder={info.defaultBaseUrl ?? 'https://llm.example.com/v1'} autoComplete="off" inputMode="url" data-testid="instance-ai-base-url" />
              </Field>}
            {conn.kind === 'anthropic' && (
              <Field label="Effort">
                <Select value={conn.effort ?? 'medium'} onValueChange={(x) => set('effort', x === 'medium' ? null : x)}>
                  <SelectTrigger className="w-full" aria-label="Effort" data-testid="instance-ai-effort"><SelectValue /></SelectTrigger>
                  <SelectContent>{view.efforts.map((e) => <SelectItem key={e} value={e}>{e === 'medium' ? 'medium (default)' : e}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
            )}
            {conn.kind === 'openrouter' && (
              <>
                <Field label="Site URL (optional)" hint="Sent as HTTP-Referer: your app on OpenRouter's rankings.">
                  <Input value={conn.referer ?? ''} onChange={(e) => set('referer', e.target.value.trim() || null)} placeholder="https://www.example.com" autoComplete="off" inputMode="url" data-testid="instance-ai-referer" />
                </Field>
                <Field label="App name (optional)" hint="Sent as X-OpenRouter-Title.">
                  <Input value={conn.title ?? ''} onChange={(e) => set('title', e.target.value || null)} placeholder="Example CMS" autoComplete="off" data-testid="instance-ai-title" />
                </Field>
              </>
            )}
            </div>}
            {conn.kind === 'openai-compatible' && (
              <div className="space-y-2" data-testid="instance-ai-headers">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">Extra headers</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ ...conn, headers: [...conn.headers, ''] })} disabled={conn.headers.length >= view.limits.headers} data-testid="instance-ai-add-header"><Plus />Add header</Button>
                </div>
                {!conn.headers.length && <p className="text-xs text-muted-foreground">For gateways that expect their own header (Cloudflare AI Gateway, a proxy). Values are sealed like keys and never shown again.</p>}
                {conn.headers.map((name, i) => {
                  const state = saved?.headers[name] ?? unset
                  const v = headerValue(name)
                  return (
                    <div key={i} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-end sm:border-0 sm:p-0" data-testid="instance-ai-header-row">
                      <Field label="Name"><Input value={name} onChange={(e) => renameHeader(i, e.target.value.trim())} placeholder="X-Api-Key" autoComplete="off" spellCheck={false} data-testid="instance-ai-header-name" /></Field>
                      <Field label="Value">
                        <Input type="password" {...noAutofill(true)} value={typeof v === 'string' ? v : ''} onChange={(e) => setHeaderValue(name, e.target.value || undefined)} disabled={!name}
                          placeholder={state.set ? `Saved${state.hint ? ` (${state.hint})` : ''}; type to replace` : 'Not set'} data-secret={`${conn.id}.header.${name}`} />
                      </Field>
                      <Button type="button" variant="ghost" size="icon" className="justify-self-end" onClick={() => removeHeader(i)} aria-label={`Remove header ${name || i + 1}`}><Trash2 /></Button>
                    </div>
                  )
                })}
              </div>
            )}
          </Advanced>
        )}
        {list && list.status !== 'loading' && <CheckResult list={list} />}
      </div>
    </section>
  )
}

function CheckResult({ list }: { list: Exclude<ListState, { status: 'loading' }> }) {
  if (list.status === 'error') {
    return <ActionError error={list.error} data-testid="instance-ai-check-result" data-result="error" />
  }
  const r = list.data
  return (
    <p className="flex items-start gap-1.5 text-sm" data-testid="instance-ai-check-result" data-result="ok">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />
      <span>{r.keyChecked ? 'Key accepted. ' : ''}{r.count} model{r.count === 1 ? '' : 's'} available<span className="text-muted-foreground"> · {r.ms} ms · pick them below</span>{r.note && <span className="block text-muted-foreground">{r.note}.</span>}</span>
    </p>
  )
}

// ------------------------------------------------------------------------------------------------ model row
export function ModelRow({ entry, index, count, providers, view, list, onChange, onMove, onRemove, onLoadList }: {
  entry: LlmModelEntry
  index: number
  count: number
  providers: LlmConnection[]
  view: InstanceAiView
  list: ListState | undefined
  onChange: (m: LlmModelEntry) => void
  onMove: (delta: -1 | 1) => void
  onRemove: () => void
  onLoadList: () => void
}) {
  const conn = providers.find((c) => c.id === entry.provider)
  const kind = conn?.kind
  const saysVision = view.providers.find((p) => p.id === kind)?.vision === 'listed' // OpenRouter, Ollama
  const listed = list?.status === 'ok' ? list.data.models.find((m) => m.id === entry.model) : undefined
  const set = <K extends keyof LlmModelEntry>(k: K, v: LlmModelEntry[K]) => onChange({ ...entry, [k]: v })
  const detected = listed ? listed.vision : entry.visionDetected
  const autoVision = kind === 'anthropic' ? 'Auto: yes' : saysVision && detected != null ? (detected ? 'Auto: yes' : 'Auto: no') : saysVision ? 'Auto' : 'Auto: unknown'
  const autoHint = kind === 'anthropic' ? 'Every Claude model accepts images.' : saysVision ? 'Auto follows the provider\'s model list.' : 'This provider does not say: set it when the model can see images.'
  const extras = kind === 'openrouter' || kind === 'ollama' ? 'Found by themselves; set them only to correct them' : 'Enter the prices so usage and budgets know the cost'
  const price = (v: string): number | null => { const n = Number(v); return v.trim() === '' || !Number.isFinite(n) || n < 0 ? null : n }
  return (
    <li className="min-w-0 rounded-lg border bg-background p-3 sm:p-4" data-testid="instance-ai-model-row" data-role={index === 0 ? 'main' : 'fallback'}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge variant={index === 0 ? 'default' : 'secondary'}>{index === 0 ? 'Main model' : `Fallback ${index}`}</Badge>
        {index > 0 && <span className="text-xs text-muted-foreground">Used when the models above fail</span>}
        <div className="ml-auto flex items-center gap-0.5">
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => onMove(-1)} disabled={index === 0} aria-label="Move up" data-testid="instance-ai-model-up"><ArrowUp /></Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => onMove(1)} disabled={index === count - 1} aria-label="Move down" data-testid="instance-ai-model-down"><ArrowDown /></Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onRemove} disabled={count === 1} aria-label={index === 0 ? 'Remove the main model' : `Remove fallback ${index}`} data-testid="instance-ai-model-remove"><Trash2 /></Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
        <Field label="Provider">
          <Select value={entry.provider} onValueChange={(p) => onChange({ ...entry, provider: p, model: null, vision: null, visionDetected: null })}>
            <SelectTrigger className="w-full" aria-label={`Provider of ${index === 0 ? 'the main model' : `fallback ${index}`}`} data-testid="instance-ai-model-provider"><SelectValue /></SelectTrigger>
            <SelectContent>{providers.map((c) => <SelectItem key={c.id} value={c.id}>{c.label ?? SHORT_KIND[c.kind]}{c.id !== c.kind && c.id !== 'custom' && <span className="font-mono text-xs text-muted-foreground">{c.id}</span>}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label={kind && view.providers.find((p) => p.id === kind)?.needsModel ? 'Model' : 'Model (optional)'}>
          <ModelPicker value={entry.model} placeholder={kind ? MODEL_PLACEHOLDER[kind] : ''} list={list} onLoad={onLoadList} onChange={(id) => onChange({ ...entry, model: id, visionDetected: null })} />
        </Field>
      </div>
      {listed && <ListedLine m={listed} />}
      <Advanced className="mt-3" testId="instance-ai-model-advanced" title="Images and prices" hint={extras} inUse={entry.vision !== null || entry.priceInput !== null || entry.priceOutput !== null}>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
          <Field label="Accepts images" hint={entry.vision === null ? autoHint : undefined}>
            <Select value={entry.vision === null ? 'auto' : entry.vision ? 'yes' : 'no'} onValueChange={(v) => set('vision', v === 'auto' ? null : v === 'yes')}>
              <SelectTrigger className="w-full" aria-label="Accepts images" data-testid="instance-ai-model-vision"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{autoVision}</SelectItem>
                <SelectItem value="yes">Yes, it accepts images</SelectItem>
                <SelectItem value="no">No, text only</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Input $/1M">
              <Input type="number" min={0} step="0.01" inputMode="decimal" value={entry.priceInput ?? ''} onChange={(e) => set('priceInput', price(e.target.value))} placeholder={kind === 'openrouter' ? 'Reported' : kind === 'ollama' ? 'Free' : listed?.priceInput != null ? String(listed.priceInput) : 'Optional'} data-testid="instance-ai-price-in" />
            </Field>
            <Field label="Output $/1M">
              <Input type="number" min={0} step="0.01" inputMode="decimal" value={entry.priceOutput ?? ''} onChange={(e) => set('priceOutput', price(e.target.value))} placeholder={kind === 'openrouter' ? 'Reported' : kind === 'ollama' ? 'Free' : listed?.priceOutput != null ? String(listed.priceOutput) : 'Optional'} data-testid="instance-ai-price-out" />
            </Field>
          </div>
        </div>
      </Advanced>
    </li>
  )
}

function ListedLine({ m }: { m: ListedModel }) {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {m.name && <span>{m.name}</span>}
      {m.vision === true && <span className="inline-flex items-center gap-1"><ImageIcon className="size-3" />Images</span>}
      {m.contextLength != null && <span>{Intl.NumberFormat('en', { notation: 'compact' }).format(m.contextLength)} context</span>}
      {fmtModelPrice(m.priceInput, m.priceOutput) && <span className="tabular-nums">{fmtModelPrice(m.priceInput, m.priceOutput)} per 1M tokens</span>}
      {m.tools === false && <span className="text-amber-600 dark:text-amber-400">No tools: the assistant and agents cannot use it</span>}
      {m.structuredOutputs === false && <span className="text-amber-600 dark:text-amber-400">No JSON schema output: answers may not parse</span>}
    </p>
  )
}

/** A model id: typed, or picked from the provider's list (loaded when the picker opens). */
function ModelPicker({ value, placeholder, list, onLoad, onChange }: { value: string | null; placeholder: string; list: ListState | undefined; onLoad: () => void; onChange: (id: string | null) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex min-w-0 gap-1.5">
      <Input value={value ?? ''} onChange={(e) => onChange(e.target.value.trim() || null)} placeholder={placeholder} autoComplete="off" spellCheck={false} className="min-w-0 font-mono text-[13px]" data-testid="instance-ai-model" />
      <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o && (!list || list.status === 'error')) onLoad() }}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="icon" aria-label="Pick from the provider's models" title="Pick from the provider's models" data-testid="instance-ai-model-pick"><ChevronsUpDown /></Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(26rem,calc(100vw-2rem))] p-0">
          {!list || list.status === 'loading'
            ? <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading the models…</div>
            : list.status === 'error'
              ? <ErrorState size="compact" framed={false} className="p-4" error={list.error} description={describeError(list.error).description ?? 'Type the model id instead.'} onRetry={onLoad} />
              : (
                <Command>
                  <CommandInput placeholder={`Search ${list.data.count} models…`} />
                  <p className="border-b px-3 py-1.5 text-[11px] text-muted-foreground">Prices in USD per 1M tokens: input · output</p>
                  <CommandList className="max-h-72">
                    <CommandEmpty>No model matches.</CommandEmpty>
                    <CommandGroup>
                      {list.data.models.slice(0, 500).map((m) => (
                        <CommandItem key={m.id} value={`${m.id} ${m.name ?? ''}`} onSelect={() => { onChange(m.id); setOpen(false) }} data-testid="instance-ai-model-option">
                          <Check className={cn('size-4', m.id === value ? 'opacity-100' : 'opacity-0')} />
                          <span className="min-w-0 flex-1 truncate font-mono text-xs">{m.id}</span>
                          {m.vision === true && <ImageIcon className="size-3.5 text-muted-foreground" aria-label="Accepts images" />}
                          {fmtModelPrice(m.priceInput, m.priceOutput) && <span className="shrink-0 text-right text-[11px] text-muted-foreground tabular-nums" title="USD per 1M tokens: input · output">{fmtModelPrice(m.priceInput, m.priceOutput)}</span>}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              )}
        </PopoverContent>
      </Popover>
    </div>
  )
}

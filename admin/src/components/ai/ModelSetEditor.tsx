// 0.38 (TES-383): a project's model set. "Instance default" follows the chain of Server admin › AI (shown read-only), or a
// custom set: an ordered list of models, each a connection of Server admin › AI and ANY model it serves, picked from the
// connection's catalog (search; name, context, image input and prices where the provider publishes them) or typed by hand.
// The first model answers, the rest are fallbacks: reorder by dragging the handle, by keyboard on the handle (space, then
// the arrow keys) or with the up/down buttons. Each model may override "accepts images" and its price. Test models makes
// one tiny call per model of the draft without saving (POST /v1/projects/:pid/ai/test).
import { EmptyState } from '@/components/app/common'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Check, Image as ImageIcon, KeyRound, Loader2, Pencil, PlugZap, Plus, SlidersHorizontal, Trash2, TriangleAlert } from 'lucide-react'
import { describeError } from '@/lib/api'
import { instanceAiApi, KIND_LABEL, type ListedModel, type LlmTestResult } from '@/lib/ai'
import { fmtModelPrice, MAX_PROJECT_MODELS, projectAiApi, type AiConnection, type InstanceModelKey, type ProjectAiModel } from '@/lib/ai-governance'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DragHandle, SortableList } from '@/screens/schema/sortable'
import { TestResult } from './TestResult'
import { cn } from '@/lib/utils'

const MODEL_RE = /^[\w.:/@+-]{1,200}$/
const kindLabel = (k: string | null | undefined) => (k && KIND_LABEL[k]) ?? k ?? ''
const ctxText = (n: number | null) => (n == null ? null : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M context` : `${Math.round(n / 1000)}k context`)
const priceText = (i: number | null | undefined, o: number | null | undefined) => { const t = fmtModelPrice(i, o); return t ? `${t} per 1M` : null }
const newEntry = (provider: string, model: string, l?: ListedModel): ProjectAiModel => ({ provider, model, vision: null, visionDetected: l?.vision ?? null, priceInput: null, priceOutput: null })
/** Accepts images as the model list says (Anthropic: every model), or as set by hand. */
const visionOf = (m: ProjectAiModel, c: AiConnection | undefined): boolean | null => m.vision ?? (c?.vision === 'all' ? true : c?.vision === 'listed' ? m.visionDetected ?? null : null)

export function ModelSetEditor({ pid, value, onChange, connections, instanceModels, readOnly }: {
  pid: string; value: ProjectAiModel[] | null; onChange: (v: ProjectAiModel[] | null) => void
  connections: AiConnection[]; instanceModels: InstanceModelKey[]; readOnly: boolean
}) {
  const [adding, setAdding] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<LlmTestResult | { error: unknown } | null>(null)
  const set = (v: ProjectAiModel[] | null) => { onChange(v); setResult(null) }
  const test = async () => {
    setTesting(true); setResult(null)
    try { setResult(await projectAiApi.test(pid, value)) } catch (e) { setResult({ error: e }) } finally { setTesting(false) }
  }
  const custom = value !== null
  const move = (i: number, d: -1 | 1) => { const n = [...(value ?? [])]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; set(n) }
  return (
    <div className="space-y-4" data-testid="ai-models-editor" data-mode={custom ? 'custom' : 'default'}>
      {!readOnly && (
        <RadioGroup value={custom ? 'custom' : 'default'} onValueChange={(v) => set(v === 'default' ? null : value ?? [])} className="grid gap-2 sm:grid-cols-2" aria-label="Which models">
          <ModeOption value="default" title="Instance default" testId="ai-models-default">The chain of Server admin › AI › Providers, as it changes.</ModeOption>
          <ModeOption value="custom" title="Custom set" testId="ai-models-custom" disabled={!connections.length}>{connections.length ? 'This project\'s own models, from any connection\'s catalog.' : 'Add a provider in Server admin › AI first.'}</ModeOption>
        </RadioGroup>
      )}
      {!custom ? (
        instanceModels.length ? (
          <ol className="space-y-1.5" aria-label="Instance default models" data-testid="ai-models-instance">
            {instanceModels.map((m, i) => (
              <li key={m.key} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                <span className="w-16 shrink-0 text-xs text-muted-foreground">{i === 0 ? 'Main' : `Fallback ${i}`}</span>
                <span className="min-w-0 font-mono text-xs break-all">{m.model ?? m.key}</span>
                <span className="text-xs text-muted-foreground">{kindLabel(m.provider)} · {m.providerId}</span>
                {m.vision === true && <ImageIcon className="size-3.5 text-muted-foreground" aria-label="Accepts images" />}
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-muted-foreground">Server admin › AI has no models yet.</p>
      ) : (
        <>
          {value.length === 0 ? (
            <EmptyState variant="card" size="compact" data-testid="ai-models-empty" title="No model yet.">Add the main model; the next ones are fallbacks.</EmptyState>
          ) : (
            <SortableList items={value} onReorder={set} disabled={readOnly} idPrefix="ai-model" className="space-y-2">
              {(m, i, handle, dragging) => (
                <ModelRow entry={m} index={i} count={value.length} conn={connections.find((c) => c.id === m.provider)} handle={handle} dragging={dragging} readOnly={readOnly}
                  onChange={(x) => set(value.map((y, j) => (j === i ? x : y)))} onMove={(d) => move(i, d)} onRemove={() => set(value.filter((_, j) => j !== i))} />
              )}
            </SortableList>
          )}
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)} disabled={value.length >= MAX_PROJECT_MODELS} data-testid="ai-models-add"><Plus />{value.length ? 'Add fallback' : 'Add the main model'}</Button>
              <span className="text-xs text-muted-foreground">{value.length} of {MAX_PROJECT_MODELS}. The first answers; the rest are tried in order when a provider fails.</span>
            </div>
          )}
        </>
      )}
      {!readOnly && (
        <div className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">Test makes one tiny call per model (a few tokens each), without saving.</span>
            <Button type="button" variant="outline" size="sm" onClick={test} disabled={testing || (custom && !value.length)} data-testid="ai-models-test">{testing ? <Loader2 className="animate-spin" /> : <PlugZap />}Test models</Button>
          </div>
          {result && <TestResult r={result} testId="ai-models-test-result" />}
        </div>
      )}
      {adding && <CatalogDialog open={adding} onOpenChange={setAdding} connections={connections} taken={value ?? []} onPick={(m) => { set([...(value ?? []), m]); setAdding(false) }} />}
    </div>
  )
}

function ModeOption({ value, title, children, testId, disabled }: { value: string; title: string; children: React.ReactNode; testId: string; disabled?: boolean }) {
  return (
    <label className={cn('flex items-start gap-2.5 rounded-lg border p-3 text-sm has-[[data-state=checked]]:border-foreground/25 has-[[data-state=checked]]:bg-muted/40', disabled ? 'opacity-60' : 'cursor-pointer')}>
      <RadioGroupItem value={value} className="mt-0.5" disabled={disabled} data-testid={testId} />
      <span className="min-w-0"><span className="block font-medium">{title}</span><span className="block text-xs text-muted-foreground">{children}</span></span>
    </label>
  )
}

function ModelRow({ entry: m, index, count, conn, handle, dragging, readOnly, onChange, onMove, onRemove }: {
  entry: ProjectAiModel; index: number; count: number; conn: AiConnection | undefined; handle: Parameters<typeof DragHandle>[0]['handle']; dragging: boolean; readOnly: boolean
  onChange: (m: ProjectAiModel) => void; onMove: (d: -1 | 1) => void; onRemove: () => void
}) {
  const [open, setOpen] = useState(false)
  const vision = visionOf(m, conn)
  const price = priceText(m.priceInput, m.priceOutput)
  return (
    <div className={cn('rounded-lg border bg-card', dragging && 'shadow-lg ring-2 ring-ring/30')} data-testid="ai-model-row" data-model={m.model} data-provider={m.provider}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 py-2">
        <DragHandle handle={handle} disabled={readOnly || count < 2} label={`Reorder ${m.model}`} />
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-xs text-muted-foreground">{index === 0 ? 'Main' : `Fallback ${index}`}</span>
            <span className="min-w-0 font-mono text-xs break-all" data-testid="ai-model-id">{m.model}</span>
            {vision === true && <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="Accepts images" />}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {conn ? <span>{conn.label} · {conn.id}</span> : <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400"><TriangleAlert className="size-3" />Connection {m.provider} is gone: skipped</span>}
            {m.vision !== null && <span>Images: {m.vision ? 'yes' : 'no'} (set by hand)</span>}
            {price && <span>{price}</span>}
          </div>
        </div>
        {!readOnly && (
          <div className="ml-auto flex shrink-0 items-center">
            <Button type="button" variant="ghost" size="icon-sm" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Move ${m.model} up`} title="Move up"><ArrowUp /></Button>
            <Button type="button" variant="ghost" size="icon-sm" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`Move ${m.model} down`} title="Move down"><ArrowDown /></Button>
            <Button type="button" variant={open ? 'secondary' : 'ghost'} size="icon-sm" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`Options of ${m.model}`} title="Images and price" data-testid="ai-model-options"><SlidersHorizontal /></Button>
            <Button type="button" variant="ghost" size="icon-sm" onClick={onRemove} aria-label={`Remove ${m.model}`} title="Remove" data-testid="ai-model-remove"><Trash2 /></Button>
          </div>
        )}
      </div>
      {open && !readOnly && (
        <div className="grid gap-3 border-t px-3 py-3 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`ai-model-${index}-vision`} className="text-xs">Accepts images</Label>
            <Select value={m.vision === null ? 'auto' : m.vision ? 'yes' : 'no'} onValueChange={(v) => onChange({ ...m, vision: v === 'auto' ? null : v === 'yes' })}>
              <SelectTrigger id={`ai-model-${index}-vision`} size="sm" data-testid="ai-model-vision"><SelectValue /></SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="auto">As the provider says{conn?.vision === 'all' ? ' (yes)' : conn?.vision === 'listed' && m.visionDetected != null ? ` (${m.visionDetected ? 'yes' : 'no'})` : ''}</SelectItem>
                <SelectItem value="yes">Yes</SelectItem>
                <SelectItem value="no">No</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <PriceInput id={`ai-model-${index}-pin`} label="Input, USD per M tokens" value={m.priceInput} onChange={(v) => onChange({ ...m, priceInput: v })} placeholder={conn?.reportsCost ? 'Reported' : 'None'} />
          <PriceInput id={`ai-model-${index}-pout`} label="Output, USD per M tokens" value={m.priceOutput} onChange={(v) => onChange({ ...m, priceOutput: v })} placeholder={conn?.reportsCost ? 'Reported' : 'None'} />
          <p className="text-xs text-muted-foreground sm:col-span-3">{conn?.reportsCost ? `${conn.label} reports the cost of each call; a price here is only used when it does not.` : 'Prices make the cost of each call known for usage and budgets. Empty: tokens only.'}</p>
        </div>
      )}
    </div>
  )
}

/** A price as typed; commits a number (or null for empty) when it is valid. */
function PriceInput({ id, label, value, onChange, placeholder }: { id: string; label: string; value: number | null; onChange: (v: number | null) => void; placeholder: string }) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const n = Number(text.trim().replace(',', '.'))
  const bad = text.trim() !== '' && !(Number.isFinite(n) && n >= 0 && n <= 100_000)
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input id={id} inputMode="decimal" value={text} placeholder={placeholder} aria-invalid={bad || undefined} className="h-8 tabular-nums"
        onChange={(e) => { const t = e.target.value; setText(t); const v = Number(t.trim().replace(',', '.')); if (!t.trim()) onChange(null); else if (Number.isFinite(v) && v >= 0 && v <= 100_000) onChange(v) }} />
    </div>
  )
}

/** Pick a model from a connection's catalog, or type its id. */
function CatalogDialog({ open, onOpenChange, connections, taken, onPick }: {
  open: boolean; onOpenChange: (o: boolean) => void; connections: AiConnection[]; taken: ProjectAiModel[]; onPick: (m: ProjectAiModel) => void
}) {
  const [conn, setConn] = useState(connections[0]?.id ?? '')
  const [search, setSearch] = useState('')
  const c = connections.find((x) => x.id === conn)
  const list = useQuery({ queryKey: ['ai-catalog', conn], queryFn: () => instanceAiApi.models({ provider: conn }), enabled: open && !!conn, retry: false, staleTime: 5 * 60_000 })
  const typed = search.trim()
  const isTaken = (id: string) => taken.some((m) => m.provider === conn && m.model === id)
  const canType = MODEL_RE.test(typed) && !isTaken(typed) && !list.data?.models.some((m) => m.id === typed)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-2xl" data-testid="ai-catalog-dialog">
        <DialogHeader className="border-b p-4">
          <DialogTitle>Add a model</DialogTitle>
          <DialogDescription>Any model the connection serves: pick it from its catalog or type its id. The key stays with the connection.</DialogDescription>
        </DialogHeader>
        {connections.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
            <Label htmlFor="ai-catalog-conn" className="text-xs text-muted-foreground">Connection</Label>
            <Select value={conn} onValueChange={(v) => { setConn(v); setSearch('') }}>
              <SelectTrigger id="ai-catalog-conn" size="sm" className="min-w-40" data-testid="ai-catalog-connection"><SelectValue /></SelectTrigger>
              <SelectContent position="popper">{connections.map((x) => <SelectItem key={x.id} value={x.id}>{x.label} · {x.id}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        <Command shouldFilter className="rounded-none">
          <CommandInput value={search} onValueChange={setSearch} placeholder={list.data ? `Search ${list.data.count.toLocaleString('en')} models of ${c?.label ?? conn}, or type a model id` : 'Type a model id'} data-testid="ai-catalog-search" />
          <CommandList className="max-h-[min(24rem,55svh)]">
            {canType && (
              <CommandGroup heading="Type it" forceMount>
                <CommandItem value={`__typed__ ${typed}`} forceMount onSelect={() => onPick(newEntry(conn, typed))} data-testid="ai-catalog-typed">
                  <Pencil className="size-4" /><span className="min-w-0 flex-1 truncate">Use <span className="font-mono text-xs">{typed}</span></span>
                </CommandItem>
              </CommandGroup>
            )}
            {list.isLoading ? <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading the catalog…</div>
              : list.error ? (
                <div className="space-y-1 p-4 text-sm" data-testid="ai-catalog-error">
                  <p className="flex items-center gap-1.5 font-medium text-destructive"><KeyRound className="size-4" />{describeError(list.error).title}</p>
                  <p className="text-muted-foreground">{describeError(list.error).description ?? 'Type the model id instead.'}</p>
                </div>
              ) : (
                <>
                  <CommandEmpty>{typed ? 'No model of the catalog matches.' : 'The catalog is empty: type a model id.'}</CommandEmpty>
                  <CommandGroup heading={list.data ? `${c?.label ?? conn} catalog` : undefined}>
                    {(list.data?.models ?? []).map((m) => {
                      const added = isTaken(m.id)
                      return (
                        <CommandItem key={m.id} value={`${m.id} ${m.name ?? ''}`} disabled={added} onSelect={() => onPick(newEntry(conn, m.id, m))} data-testid="ai-catalog-option" data-id={m.id} className="items-start">
                          <Check className={cn('mt-0.5 size-4', added ? 'opacity-100' : 'opacity-0')} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm">{m.name ?? m.id}</span>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">{m.id}</span>
                          </span>
                          <span className="hidden shrink-0 flex-col items-end gap-0.5 text-[11px] text-muted-foreground sm:flex">
                            {priceText(m.priceInput, m.priceOutput) && <span className="tabular-nums">{priceText(m.priceInput, m.priceOutput)}</span>}
                            <span className="flex items-center gap-1.5">{ctxText(m.contextLength)}{m.vision === true && <Badge variant="outline" className="h-4 gap-0.5 px-1 text-[10px] font-normal"><ImageIcon className="size-2.5" />images</Badge>}</span>
                          </span>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                </>
              )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

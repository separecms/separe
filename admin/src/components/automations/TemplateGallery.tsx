// TES-774: Automations › From a template, a wide dialog of its own (the Studio's pattern for starting from a template,
// like RecipesDialog). The templates are the workflow recipes that make an automation (GET …/automations/templates,
// src/ai/recipes.ts): a grid of cards, then its params
// with this project's options and defaults, a live preview (POST …/templates/:id with dryRun and a test on the newest document:
// the steps, the validation and the test run), and Create draft, which saves it off and opens the builder. The dialog fits
// the window (1280 × 720 too): its header and footer stay, the cards or the form scroll between them.
import { useId, useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, Check, Loader2, Plus, Puzzle, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import { automationsApi, autoKeys, useStepTypes, useTemplates, type AutomationTemplate, type TemplateParam, type TemplateResult } from '@/lib/automations'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { toastError } from '@/lib/toast'
import { RunStatusBadge, StepTimeline } from './RunViews'
import { AUTOMATION_ID } from './graph'

const MODULE_LABEL: Record<string, string> = { ai: 'AI', agents: 'AI agents', forms: 'Forms', automations: 'Automations' }
const LIST_KINDS = new Set<TemplateParam['kind']>(['emails', 'locales'])
const SELECT_KINDS = new Set<TemplateParam['kind']>(['type', 'formType', 'field', 'role', 'locale'])

/** A param's value as the form edits it: lists as comma-separated text. */
const asText = (p: TemplateParam, v: unknown) => (Array.isArray(v) ? v.join(', ') : v === null || v === undefined ? '' : String(v))
const fromText = (p: TemplateParam, t: string): unknown => (LIST_KINDS.has(p.kind) ? t.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : t.trim())

/** The part of the dialog between its header and footer that scrolls. */
const SCROLL = '-mx-6 min-h-0 flex-1 overflow-y-auto px-6'

export function TemplatesDialog({ pid, open, onOpenChange, onCreated }: { pid: string; open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const [picked, setPicked] = useState<AutomationTemplate | null>(null)
  const close = () => { setPicked(null); onOpenChange(false) }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setPicked(null); onOpenChange(o) }}>
      <DialogContent className="flex max-h-[min(88dvh,56rem)] flex-col gap-4 sm:max-w-5xl" data-testid="automation-templates">
        <DialogHeader>
          <DialogTitle>{picked ? picked.title : 'Start from a template'}</DialogTitle>
          <DialogDescription>{picked ? picked.description : 'A ready automation for this project. Fill in its settings and check the preview; it is saved as a draft, turned off, so you can test it first.'}</DialogDescription>
        </DialogHeader>
        {picked
          ? <TemplateForm key={picked.id} pid={pid} t={picked} onBack={() => setPicked(null)} onCreated={(id) => { close(); onCreated(id) }} />
          : <TemplateGallery pid={pid} onPick={setPicked} onCancel={close} />}
      </DialogContent>
    </Dialog>
  )
}

function TemplateGallery({ pid, onPick, onCancel }: { pid: string; onPick: (t: AutomationTemplate) => void; onCancel: () => void }) {
  const q = useTemplates(pid)
  return (
    <>
    <div className={SCROLL} data-testid="template-gallery">
      {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading templates">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-36" />)}</div>
        : q.data.length === 0 ? <EmptyState size="compact" icon={Puzzle} title="No templates" />
        : (
          <ul className="grid gap-3 pb-1 sm:grid-cols-2 lg:grid-cols-3" aria-label="Templates">
            {q.data.map((t) => (
              <li key={t.id} className="flex min-w-0 flex-col rounded-lg border px-3 py-3" data-testid="template" data-template={t.id}>
                <div className="flex items-start gap-2">
                  <h3 className="min-w-0 flex-1 text-sm font-semibold">{t.title}</h3>
                  {t.kind === 'team' && <Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-[11px] font-normal" title="Also adds AI agents, turned off">With agents</Badge>}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{t.description}</p>
                <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">{t.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                  {t.available
                    ? <Button size="sm" variant="outline" onClick={() => onPick(t)} data-testid="template-use">Use template</Button>
                    : <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><TriangleAlert className="size-3.5 shrink-0" aria-hidden />Needs the {(t.missingModules ?? []).map((m) => MODULE_LABEL[m] ?? m).join(' and ')} module</p>}
                  {t.automation?.exists && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3.5" aria-hidden />You have one</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
    </div>
    <DialogFooter><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button></DialogFooter>
    </>
  )
}

function TemplateForm({ pid, t, onBack, onCreated }: { pid: string; t: AutomationTemplate; onBack: () => void; onCreated: (id: string) => void }) {
  const uid = useId()
  const stepTypes = useStepTypes(pid)
  const metas = useMemo(() => new Map((stepTypes.data ?? []).map((m) => [m.type, m])), [stepTypes.data])
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries((t.params ?? []).map((p) => [p.name, p.value])))
  const [title, setTitle] = useState(t.automation?.title ?? t.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const set = (name: string, v: unknown) => setValues((cur) => {
    const next = { ...cur, [name]: v }
    // A new type: its field is picked again from that type's fields.
    for (const p of t.params ?? []) if (p.of === name) delete next[p.name]
    return next
  })
  const debounced = useDebounced(values, 350)
  const preview = useQuery({
    queryKey: [...autoKeys.templates(pid), 'preview', t.id, debounced],
    queryFn: () => automationsApi(pid).fromTemplate(t.id, { params: clean(debounced), dryRun: true, test: {} }),
    placeholderData: keepPreviousData, retry: false, staleTime: 30_000,
  })
  const pErr = preview.error instanceof ApiError ? preview.error : null
  const issues: { param: string; message: string }[] = pErr?.code === 'invalid_template_params' ? pErr.details?.issues ?? [] : []
  // The params with the options for the values chosen (a field follows its type): from the last answer, else the list's.
  const params: TemplateParam[] = (pErr?.details?.params as TemplateParam[] | undefined) ?? preview.data?.params ?? t.params ?? []
  const data: TemplateResult | undefined = pErr ? undefined : preview.data
  const titleOk = !!title.trim()
  const create = async () => {
    setBusy(true); setError(null)
    try {
      const out = await automationsApi(pid).fromTemplate(t.id, { params: clean(values), title: title.trim() })
      const id = out.automation?.id
      toast.success(`${out.automation?.title ?? t.title} created`, { description: out.next.at(-1) })
      if (id && AUTOMATION_ID.test(id)) onCreated(id)
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <form className="flex min-h-0 flex-1 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void create() }} data-testid="template-form" data-template={t.id}>
      <div className={cn(SCROLL, 'space-y-4')}>
      <div className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <fieldset className="space-y-3" aria-label="Template settings">
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-title`}>Title</Label>
            <Input id={`${uid}-title`} value={title} onChange={(e) => setTitle(e.target.value)} autoComplete="off" data-testid="template-title" />
          </div>
          {params.map((p) => {
            const issue = issues.find((i) => i.param === p.name)
            const id = `${uid}-${p.name}`
            const v = p.name in values ? values[p.name] : p.value
            return (
              <div key={p.name} className="space-y-1.5" data-param={p.name}>
                <Label htmlFor={id}>{p.title}</Label>
                {SELECT_KINDS.has(p.kind) && p.options ? (
                  p.options.length ? (
                    <Select value={typeof v === 'string' ? v : ''} onValueChange={(x) => set(p.name, x)}>
                      <SelectTrigger id={id} className="w-full" aria-invalid={!!issue || undefined}><SelectValue placeholder="Pick one" /></SelectTrigger>
                      <SelectContent>{p.options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                    </Select>
                  ) : <p id={id} className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">Nothing to pick in this project yet.</p>
                ) : (
                  <Input id={id} value={asText(p, v)} onChange={(e) => set(p.name, fromText(p, e.target.value))} autoComplete="off" spellCheck={false}
                    className={cn((p.kind === 'secret' || p.kind === 'duration') && 'font-mono')} aria-invalid={!!issue || undefined} aria-describedby={`${id}-help`} />
                )}
                <p id={`${id}-help`} className={cn('text-xs', issue ? 'text-destructive' : 'text-muted-foreground')}>{issue?.message ?? p.description}</p>
              </div>
            )
          })}
        </fieldset>
        <section className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-3" aria-label="Preview" aria-busy={preview.isFetching || undefined} data-testid="template-preview">
          <div className="flex items-center gap-2">
            <h4 className="flex-1 text-sm font-medium">Preview</h4>
            {preview.isFetching && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Updating the preview" />}
            {data?.test && <RunStatusBadge status={data.test.status} />}
          </div>
          {pErr && pErr.code !== 'invalid_template_params' ? <ActionError error={pErr} />
            : issues.length ? <p className="text-xs text-muted-foreground">Fix the settings on the left to see the preview.</p>
            : !data ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-8" /><Skeleton className="h-8" /><Skeleton className="h-8" /></div>
            : (
              <>
                {data.validation && !data.validation.valid && (
                  <ul className="space-y-1 text-xs" aria-label="Problems" data-testid="template-problems">
                    {data.validation.issues.filter((i) => i.level === 'error').map((i, n) => <li key={n} className="text-destructive">{i.message}</li>)}
                  </ul>
                )}
                {data.validation && data.validation.issues.some((i) => i.level === 'warning') && (
                  <ul className={cn('space-y-1 text-xs', TONE_TEXT.warn)} aria-label="Warnings">
                    {data.validation.issues.filter((i) => i.level === 'warning').map((i, n) => <li key={n}>{i.message}</li>)}
                  </ul>
                )}
                {data.test
                  ? <div><StepTimeline run={data.test} metas={metas} titles={new Map((data.definition?.steps ?? []).map((s) => [s.id, s.title ?? '']))} /></div>
                  : <ol className="list-decimal space-y-0.5 pl-5 text-sm">{(data.definition?.steps ?? []).map((s) => <li key={s.id}>{s.title || s.id} <span className="text-xs text-muted-foreground">{s.type}</span></li>)}</ol>}
                <p className="text-xs text-muted-foreground">{data.test?.trigger.documentId ? <>A test run on <span className="font-mono">{data.test.trigger.documentId}</span>, the newest document of the type</> : 'A test run'}: nothing was saved or sent.</p>
              </>
            )}
        </section>
      </div>
      {error && <ActionError error={error} data-testid="template-error" />}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack}><ArrowLeft />All templates</Button>
        <Button type="submit" disabled={busy || !titleOk || !!issues.length} data-testid="template-create">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Create draft</Button>
      </DialogFooter>
    </form>
  )
}

/** Params to send: empty values left out, so the server picks the project's default. */
function clean(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))
}

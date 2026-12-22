// TES-774: Automations › From a template: the Studio's template gallery (components/app/TemplateGallery.tsx) with the
// workflow recipes that make an automation (GET …/automations/templates, src/ai/recipes.ts): cards, then the picked
// one's settings with this project's options and defaults, a live preview (POST …/templates/:id with dryRun and a test on
// the newest document: the steps, the validation and the test run), and Create draft, which saves it off and opens the
// builder.
import { useId, useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Check, Loader2, Plus, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import { automationsApi, autoKeys, useStepTypes, useTemplates, type AutomationTemplate, type TemplateParam, type TemplateResult } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError } from '@/components/app/common'
import { TemplateDetail, TemplateFact, TemplateGallery, TemplateParams, cleanParams } from '@/components/app/TemplateGallery'
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { toastError } from '@/lib/toast'
import { RunStatusBadge, StepTimeline } from './RunViews'
import { AUTOMATION_ID } from './graph'

const MODULE_LABEL: Record<string, string> = { ai: 'AI', agents: 'AI agents', forms: 'Forms', automations: 'Automations' }

export function AutomationTemplates({ pid, open, onOpenChange, onCreated }: { pid: string; open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const q = useTemplates(pid)
  const [picked, setPicked] = useState<AutomationTemplate | null>(null)
  const change = (o: boolean) => { if (!o) setPicked(null); onOpenChange(o) }
  return (
    <TemplateGallery open={open} onOpenChange={change} testId="automation-templates" title="Start from a template" query={q}
      description="A ready automation for this project. Fill in its settings and check the preview; it is saved as a draft, turned off, so you can test it first."
      groups={q.data && [{ cards: q.data.map((t) => ({
        id: t.id, title: t.title, description: t.description, steps: t.steps,
        facts: t.kind === 'team' || t.automation?.exists ? <>
          {t.kind === 'team' && <TemplateFact variant="secondary" title="Also adds AI agents, turned off">With agents</TemplateFact>}
          {t.automation?.exists && <span className="flex items-center gap-1"><Check className="size-3.5" aria-hidden />You have one</span>}
        </> : undefined,
        actions: t.available
          ? <Button size="sm" variant="outline" onClick={() => setPicked(t)} data-testid="template-use">Use template</Button>
          : <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><TriangleAlert className="size-3.5 shrink-0" aria-hidden />Needs the {(t.missingModules ?? []).map((m) => MODULE_LABEL[m] ?? m).join(' and ')} module</p>,
      })) }]}
      detail={picked && { title: picked.title, description: picked.description, content: <TemplateForm key={picked.id} pid={pid} t={picked} onBack={() => setPicked(null)} onCreated={(id) => { change(false); onCreated(id) }} /> }} />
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
    queryFn: () => automationsApi(pid).fromTemplate(t.id, { params: cleanParams(debounced), dryRun: true, test: {} }),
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
      const out = await automationsApi(pid).fromTemplate(t.id, { params: cleanParams(values), title: title.trim() })
      const id = out.automation?.id
      toast.success(`${out.automation?.title ?? t.title} created`, { description: out.next.at(-1) })
      if (id && AUTOMATION_ID.test(id)) onCreated(id)
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <TemplateDetail id={t.id} testId="template-form" onBack={onBack} onSubmit={() => void create()}
      actions={<Button type="submit" disabled={busy || !titleOk || !!issues.length} data-testid="template-create">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Create draft</Button>}>
      <div className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <fieldset className="space-y-3" aria-label="Template settings">
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-title`}>Title</Label>
            <Input id={`${uid}-title`} value={title} onChange={(e) => setTitle(e.target.value)} autoComplete="off" data-testid="template-title" />
          </div>
          <TemplateParams uid={uid} params={params} values={values} issues={issues} onChange={set} />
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
    </TemplateDetail>
  )
}

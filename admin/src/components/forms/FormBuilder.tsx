// WS-C (0.12): "Create a form" / "Edit form": a field editor for the form your website already has (name, fields with
// validation, who gets notified, which websites may post). A new form starts from four common fields (TES-517 C6: no
// template picker), or from "read my form's HTML". Afterwards: the endpoint, embed code, a write-only token and a test
// submission.
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, ChevronDown, CircleCheck, FileCode2, KeyRound, Loader2, Plus, Send, Trash2, TriangleAlert } from 'lucide-react'
import { useProject } from '@/lib/project'
import { api, ApiError } from '@/lib/api'
import { qk } from '@/lib/queries'
import {
  FIELD_TYPES, formsKey, refTypes, submissionsKey,
  type AddFormsResult, type FieldSpecType, type FormDetail, type FormEndpoint, type FormFieldSpec, type FormUpdateResult, type TestSubmissionResult,
} from '@/lib/forms'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CodeBlock, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { LeadStorageNote } from './LeadStorageNote'
import { SnippetTabs } from './SnippetTabs'
import { ReferenceSettings } from './ReferenceSettings'
import { cn } from '@/lib/utils'

type Row = FormFieldSpec & { key: string; nameTouched?: boolean }
type Issue = { path: string; message: string }

let seq = 0
const keyed = (f: FormFieldSpec, touched = true): Row => ({ ...f, key: `f${++seq}`, nameTouched: touched })
const camel = (s: string) => {
  const w = s.normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-zA-Z0-9]+/).filter(Boolean)
  const n = w.map((x, i) => (i === 0 ? x.toLowerCase() : x[0].toUpperCase() + x.slice(1).toLowerCase())).join('').replace(/^[0-9]+/, '').slice(0, 64)
  return n
}
const list = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)
const RETENTION = [{ v: '90', l: '3 months' }, { v: '180', l: '6 months' }, { v: '365', l: '1 year' }, { v: '730', l: '2 years' }, { v: 'keep', l: 'Keep until deleted' }]
const BLANK: FormFieldSpec[] = [
  { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
  { name: 'email', type: 'email', title: 'Email', required: true },
  { name: 'message', type: 'text', title: 'Message', required: true, max: 5000 },
  { name: 'consent', type: 'boolean', title: 'I agree that my details are stored to answer my request.', consent: true, required: true },
]

/** Create a form (no `type`) or edit the fields and settings of an existing one. */
export function FormBuilderSheet({ open, onOpenChange, type, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; type?: string; onCreated?: (type: string) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        {open && <Builder key={type ?? 'new'} type={type} onClose={() => onOpenChange(false)} onCreated={onCreated} />}
      </SheetContent>
    </Sheet>
  )
}

function Builder({ type, onClose, onCreated }: { type?: string; onClose: () => void; onCreated?: (type: string) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const editing = !!type
  const detail = useQuery({ queryKey: ['form-detail', p.pid, p.ds, type], enabled: editing, queryFn: () => api<FormDetail>(`${p.papi.inst}/forms/${type}`, { query: { dataset: p.ds } }) })
  const [title, setTitle] = useState('')
  const [typeName, setTypeName] = useState('')
  const [typeTouched, setTypeTouched] = useState(false)
  const [rows, setRows] = useState<Row[]>(() => (editing ? [] : BLANK.map((f) => keyed(f))))
  const [notify, setNotify] = useState('')
  const [origins, setOrigins] = useState('')
  const [retention, setRetention] = useState('365')
  const [issues, setIssues] = useState<Issue[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ endpoint: FormEndpoint; warnings: { code: string; message: string }[]; title: string } | null>(null)
  const loaded = useRef(false)

  useEffect(() => {
    if (!detail.data || loaded.current) return
    loaded.current = true
    const d = detail.data
    setTitle(d.title)
    setRows(d.fields.map((f) => keyed(f)))
    setNotify((d.settings.notify?.emails ?? []).join(', '))
    setOrigins((d.settings.origins ?? []).join('\n'))
    setRetention(d.settings.retentionDays ? String(d.settings.retentionDays) : 'keep')
  }, [detail.data])

  const autoType = camel(title) || 'lead'
  const effectiveType = typeTouched ? typeName : autoType
  const issueAt = (prefix: string) => issues.filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`) || i.path.startsWith(`${prefix}[`))

  const payload = () => ({
    title: title.trim(),
    fields: rows.map(({ key: _k, nameTouched: _n, ...f }) => clean(f)),
    notify: list(notify),
    origins: list(origins),
    retentionDays: retention === 'keep' ? null : Number(retention),
  })

  const fail = (e: unknown) => {
    if (e instanceof ApiError && Array.isArray(e.details) && e.code === 'invalid_form_fields') {
      setIssues(e.details as Issue[])
      setError(e.message)
    } else if (e instanceof ApiError && Array.isArray(e.details)) {
      setError(`${e.message}: ${(e.details as Issue[]).map((d) => d.message).filter(Boolean).slice(0, 5).join('; ')}`)
    } else if (e instanceof ApiError && e.code === 'form_type_exists') {
      setTypeTouched(true); setTypeName(String(e.details?.suggestion ?? ''))
      setError(`${e.message}. We picked “${e.details?.suggestion}” instead: check it under Advanced and create again.`)
    } else if (e instanceof ApiError) setError(e.hint ? `${e.message}. ${e.hint}` : e.message)
    else toastError(e)
  }

  const save = async () => {
    setIssues([]); setError(null)
    if (!title.trim()) { setIssues([{ path: 'title', message: 'Give the form a name' }]); return }
    setBusy(true)
    try {
      if (!editing) {
        const r = await api<AddFormsResult>(`${p.papi.inst}/forms`, { body: { ...payload(), typeName: effectiveType, dataset: p.ds } })
        await Promise.all([qc.invalidateQueries({ queryKey: qk.schema(p.pid) }), qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) })])
        setDone({ endpoint: r.endpoints[0], warnings: r.warnings, title: title.trim() })
        onCreated?.(r.endpoints[0].type)
      } else {
        const body = { ...payload(), dataset: p.ds }
        const dry = await api<FormUpdateResult>(`${p.papi.inst}/forms/${type}`, { method: 'PATCH', body: { ...body, dryRun: true } })
        let force = false
        if (dry.forceRequired) {
          const failing = Object.values(dry.impact).reduce((n, i) => n + i.wouldFail, 0)
          force = await confirmDialog({ title: `${failing} stored submission(s) do not match the new rules`, confirmLabel: 'Save anyway',
            description: 'They stay in the Submissions screen and are marked as invalid until someone fixes them. New submissions must follow the new rules.' })
          if (!force) { setBusy(false); return }
        }
        const r = await api<FormUpdateResult>(`${p.papi.inst}/forms/${type}`, { method: 'PATCH', body: { ...body, force } })
        await Promise.all([qc.invalidateQueries({ queryKey: qk.schema(p.pid) }), qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) }), qc.invalidateQueries({ queryKey: ['form-detail', p.pid, p.ds, type] })])
        setDone({ endpoint: r.endpoint, warnings: r.warnings, title: title.trim() })
        toast.success('Form saved')
      }
    } catch (e) { fail(e) } finally { setBusy(false) }
  }

  if (editing && detail.error) return <ErrorState className="m-6" error={detail.error} onRetry={() => detail.refetch()} />
  if (editing && detail.isLoading) return <div className="space-y-3 p-6"><Skeleton className="h-6 w-1/2" />{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div>
  if (done) return <FormReady endpoint={done.endpoint} warnings={done.warnings} title={done.title} onClose={onClose} />

  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>{editing ? `Edit form · ${title || type}` : 'Create a form'}</SheetTitle>
        <SheetDescription>{editing ? 'Keep these fields in line with the form on your website.' : 'Describe the form your website has: its fields and rules. Separe stores every submission privately and checks it with the same rules.'}</SheetDescription>
      </SheetHeader>
      <div className="min-w-0 space-y-6 px-4 py-5">
        {!editing && (
          <section className="space-y-2" aria-labelledby="fb-start">
            <h3 id="fb-start" className="text-sm font-medium">Start from your website's form</h3>
            <p className="text-xs text-muted-foreground">The fields below are a common start: change, remove or add them until they match your form. Or read them from its HTML. An agent can set the form up for you with <code>create_form</code>.</p>
            <HtmlImport onFields={(fields, notes) => { setRows(fields.map((f) => keyed(f))); setIssues([]); if (notes.length) toast.message('Read your form', { description: notes.join(' ') }) }} />
          </section>
        )}

        <section className="space-y-2">
          <Label htmlFor="fb-title">Form name</Label>
          <Input id="fb-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Contact requests" aria-invalid={issueAt('title').length > 0 || undefined} />
          <p className="text-xs text-muted-foreground">How the Submissions screen lists it.</p>
          <Issues list={issueAt('title')} />
        </section>

        <section className="space-y-3" aria-labelledby="fb-fields">
          <div className="flex items-center justify-between gap-2">
            <h3 id="fb-fields" className="text-sm font-medium">Fields <span className="font-normal text-muted-foreground">({rows.length})</span></h3>
          </div>
          <Issues list={issues.filter((i) => i.path === 'fields')} />
          <ol className="space-y-2">
            {rows.map((r, i) => (
              <FieldRow key={r.key} row={r} index={i} count={rows.length} issues={issueAt(`fields[${i}]`)}
                onChange={(n) => setRows((rs) => rs.map((x) => (x.key === r.key ? n : x)))}
                onMove={(d) => setRows((rs) => { const a = [...rs]; const j = i + d; if (j < 0 || j >= a.length) return rs; [a[i], a[j]] = [a[j], a[i]]; return a })}
                onRemove={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />
            ))}
          </ol>
          <Button type="button" variant="outline" size="sm" onClick={() => setRows((rs) => [...rs, keyed({ name: '', type: 'string', title: '' }, false)])}><Plus />Add a field</Button>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="fb-notify">Email me new submissions</Label>
            <Input id="fb-notify" value={notify} onChange={(e) => setNotify(e.target.value)} placeholder="sales@example.com" inputMode="email" />
            <p className="text-xs text-muted-foreground">One or more addresses, separated by commas. Uses the project's email settings.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="fb-retention">Delete submissions after</Label>
            <Select value={retention} onValueChange={setRetention}>
              <SelectTrigger id="fb-retention" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{RETENTION.map((o) => <SelectItem key={o.v} value={o.v}>{o.l}</SelectItem>)}</SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Old submissions are erased with their history and files.</p>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="fb-origins">Websites that may send this form</Label>
            <Textarea id="fb-origins" value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://www.example.com" rows={2} className="font-mono text-xs" />
            <p className="text-xs text-muted-foreground">One address per line (scheme and host, no path). Empty: the project's allowed origins. Submitting from your server needs none.</p>
          </div>
        </section>

        {!editing && (
          <Collapsible>
            <CollapsibleTrigger className="group flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded">
              <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />Advanced
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 pt-3">
              <Label htmlFor="fb-type">Type name (API)</Label>
              <Input id="fb-type" value={effectiveType} onChange={(e) => { setTypeTouched(true); setTypeName(e.target.value) }} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">Part of the form's address and of queries (<code>*[_type == "{effectiveType}"]</code>).</p>
            </CollapsibleContent>
          </Collapsible>
        )}

        <LeadStorageNote />
        {error && <Alert variant="destructive"><TriangleAlert /><AlertTitle>Could not save the form</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      </div>
      <SheetFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t bg-background">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={save} disabled={busy || rows.length === 0}>{busy && <Loader2 className="animate-spin" />}{editing ? 'Save form' : 'Create form'}</Button>
      </SheetFooter>
    </>
  )
}

/** Drop empty optional keys so the server sees only what was set. */
function clean(f: FormFieldSpec): FormFieldSpec {
  const o: FormFieldSpec = { name: f.name.trim(), type: f.type }
  if (f.title?.trim()) o.title = f.title.trim()
  if (f.required) o.required = true
  if (typeof f.min === 'number' && Number.isFinite(f.min)) o.min = f.min
  if (typeof f.max === 'number' && Number.isFinite(f.max)) o.max = f.max
  if (f.pattern?.trim() && ['string', 'text', 'phone', 'email', 'url'].includes(f.type)) o.pattern = f.pattern.trim()
  if (f.type === 'select') o.options = (f.options ?? []).map((x) => x.trim()).filter(Boolean)
  if (f.type === 'boolean' && f.consent) { o.consent = true; o.required = true }
  if (f.description?.trim()) o.description = f.description.trim()
  // TES-566: a reference keeps its types and, with `multiple`, its count limits (min / max are counts then).
  if (f.type === 'reference') {
    const to = refTypes(f.to)
    o.to = to.length === 1 ? to[0] : to
    delete o.min; delete o.max
    if (f.multiple) {
      o.multiple = true
      if (typeof f.min === 'number' && Number.isFinite(f.min)) o.min = f.min
      if (typeof f.max === 'number' && Number.isFinite(f.max)) o.max = f.max
    }
  }
  return o
}

function Issues({ list }: { list: Issue[] }) {
  if (!list.length) return null
  return <ul className="space-y-0.5" role="alert">{list.map((i, n) => <li key={n} className="text-xs text-destructive">{i.message}</li>)}</ul>
}

function FieldRow({ row, index, count, issues, onChange, onMove, onRemove }: {
  row: Row; index: number; count: number; issues: Issue[]
  onChange: (r: Row) => void; onMove: (d: -1 | 1) => void; onRemove: () => void
}) {
  const [rules, setRules] = useState(() => issues.length > 0 || !!row.pattern)
  useEffect(() => { if (issues.some((i) => !/\.(title|options)$/.test(i.path))) setRules(true) }, [issues.length])
  const id = `fb-${row.key}`
  const set = (patch: Partial<Row>) => onChange({ ...row, ...patch })
  const isText = ['string', 'text', 'phone', 'email', 'url'].includes(row.type)
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v))
  const label = row.title || row.name || `Field ${index + 1}`
  return (
    <li className={cn('rounded-lg border bg-card p-3', issues.length && 'border-destructive/50')} aria-label={label}>
      <div className="flex flex-wrap gap-2">
        <div className="min-w-0 flex-1 basis-48 space-y-1">
          <Label htmlFor={`${id}-title`} className="text-xs text-muted-foreground">{row.type === 'boolean' && row.consent ? 'Consent text' : 'Label'}</Label>
          <Input id={`${id}-title`} value={row.title ?? ''} placeholder={row.type === 'boolean' && row.consent ? 'I agree that my details are stored…' : 'e.g. Company'}
            onChange={(e) => set({ title: e.target.value, ...(row.nameTouched ? {} : { name: camel(e.target.value) }) })} />
        </div>
        <div className="w-full space-y-1 sm:w-44">
          <Label htmlFor={`${id}-type`} className="text-xs text-muted-foreground">Type</Label>
          <Select value={row.type} onValueChange={(v) => set({ type: v as FieldSpecType, ...(v === 'select' && !row.options?.length ? { options: [] } : {}), ...(v !== 'boolean' ? { consent: false } : {}),
            ...(v === 'reference' ? { min: undefined, max: undefined, pattern: undefined } : { to: undefined, multiple: undefined }) })}>
            <SelectTrigger id={`${id}-type`} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{FIELD_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      {row.type === 'select' && (
        <div className="mt-2 space-y-1">
          <Label htmlFor={`${id}-options`} className="text-xs text-muted-foreground">Choices (one per line, as the form sends them)</Label>
          <Textarea id={`${id}-options`} rows={3} value={(row.options ?? []).join('\n')} onChange={(e) => set({ options: e.target.value.split('\n') })} className="font-mono text-xs" />
        </div>
      )}
      {row.type === 'reference' && <ReferenceSettings row={row} id={id} set={set} />}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        {row.type === 'boolean'
          ? <label className="flex items-center gap-2 text-sm"><Switch checked={!!row.consent} onCheckedChange={(v) => set({ consent: v, required: v })} />Must be ticked (consent)</label>
          : <label className="flex items-center gap-2 text-sm"><Switch checked={!!row.required} onCheckedChange={(v) => set({ required: v })} />Required</label>}
        <button type="button" className="flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" aria-expanded={rules} aria-controls={`${id}-rules`} onClick={() => setRules((v) => !v)}>
          <ChevronDown className={cn('size-3.5 transition-transform', rules && 'rotate-180')} />Input name <code className="max-w-32 truncate">{row.name || '…'}</code>{isText || row.type === 'number' ? ' and rules' : ''}
        </button>
        <div className="ml-auto flex items-center gap-0.5">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => onMove(-1)}><ArrowUp /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${label} down`} disabled={index === count - 1} onClick={() => onMove(1)}><ArrowDown /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${label}`} onClick={onRemove}><Trash2 /></Button>
        </div>
      </div>
      {rules && (
        <div id={`${id}-rules`} className="mt-3 grid gap-3 border-t pt-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${id}-name`} className="text-xs text-muted-foreground">Name (the input's <code>name</code> on your website)</Label>
            <Input id={`${id}-name`} value={row.name} onChange={(e) => set({ name: e.target.value, nameTouched: true })} className="font-mono text-xs" />
          </div>
          {(isText || row.type === 'number') && <>
            <div className="space-y-1">
              <Label htmlFor={`${id}-min`} className="text-xs text-muted-foreground">{row.type === 'number' ? 'Lowest value' : 'Min. characters'}</Label>
              <Input id={`${id}-min`} type="number" inputMode="numeric" value={row.min ?? ''} onChange={(e) => set({ min: num(e.target.value) })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-max`} className="text-xs text-muted-foreground">{row.type === 'number' ? 'Highest value' : 'Max. characters'}</Label>
              <Input id={`${id}-max`} type="number" inputMode="numeric" value={row.max ?? ''} onChange={(e) => set({ max: num(e.target.value) })} />
            </div>
          </>}
          {isText && (
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor={`${id}-pattern`} className="text-xs text-muted-foreground">Pattern (like the HTML <code>pattern</code> attribute)</Label>
              <Input id={`${id}-pattern`} value={row.pattern ?? ''} onChange={(e) => set({ pattern: e.target.value })} placeholder="[0-9]{5}" className="font-mono text-xs" />
            </div>
          )}
        </div>
      )}
      <div className="mt-2"><Issues list={issues} /></div>
    </li>
  )
}

/** "Read my form": paste the website form's HTML or JSX; the server derives the fields. */
function HtmlImport({ onFields }: { onFields: (fields: FormFieldSpec[], notes: string[]) => void }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const [html, setHtml] = useState('')
  const [busy, setBusy] = useState(false)
  const read = async () => {
    setBusy(true)
    try {
      const r = await api<{ fields: FormFieldSpec[]; notes: string[] }>(`${p.papi.inst}/forms/from-html`, { body: { html } })
      if (!r.fields.length) { toast.error('No fields found', { description: r.notes.join(' ') }); return }
      onFields(r.fields, r.notes)
      setOpen(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild><Button type="button" size="sm" variant="ghost" className="px-2 text-muted-foreground"><FileCode2 />Read the fields from my form's HTML</Button></CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pt-2">
        <Label htmlFor="fb-html" className="text-xs text-muted-foreground">Paste the <code>&lt;form&gt;</code> markup or JSX from your website</Label>
        <Textarea id="fb-html" rows={6} value={html} onChange={(e) => setHtml(e.target.value)} placeholder={'<form>\n  <input name="email" type="email" required>\n  …\n</form>'} className="font-mono text-xs" />
        <Button type="button" size="sm" onClick={read} disabled={busy || !html.trim()}>{busy && <Loader2 className="animate-spin" />}Read fields</Button>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** After saving: where submissions go, the embed code, a write-only token and a test submission. */
export function FormReady({ endpoint, warnings = [], title, onClose }: { endpoint: FormEndpoint; warnings?: { code: string; message: string }[]; title: string; onClose?: () => void }) {
  const p = useProject()
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle className="flex items-center gap-2"><CircleCheck className="size-5 text-emerald-600" />“{title}” is ready</SheetTitle>
        <SheetDescription>Point your website's form at this address. Submissions arrive in the Submissions screen.</SheetDescription>
      </SheetHeader>
      <div className="min-w-0 space-y-6 px-4 py-5">
        <FormEmbed endpoint={endpoint} />
        {warnings.map((w) => <Alert key={w.code}><TriangleAlert /><AlertTitle>{w.code === 'email_not_configured' ? 'Emails are not sent yet' : w.code === 'no_origins' ? 'No website may post from the browser yet' : 'Note'}</AlertTitle><AlertDescription>{w.message}</AlertDescription></Alert>)}
        <TestSubmission type={endpoint.type} />
        <LeadStorageNote compact />
      </div>
      <SheetFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t bg-background">
        {onClose && <Button variant="ghost" onClick={onClose}>Close</Button>}
        <Button asChild><Link to={p.to('submissions', endpoint.type)} onClick={onClose}>Open Submissions</Link></Button>
      </SheetFooter>
    </>
  )
}

/** Endpoint + snippets (server-side recommended) + an optional write-only token. Used by FormReady and Form settings. */
export function FormEmbed({ endpoint }: { endpoint: FormEndpoint }) {
  return (
    <div className="space-y-4">
      <CodeBlock label="Form address (POST JSON, form data or files)" code={endpoint.url} />
      <SnippetTabs snippets={endpoint.snippets} />
      <WriteOnlyToken type={endpoint.type} />
    </div>
  )
}

function WriteOnlyToken({ type }: { type: string }) {
  const p = useProject()
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!p.can('admin')) return <p className="text-xs text-muted-foreground"><KeyRound className="mr-1 inline size-3.5" />A project admin can create the write-only token for <code>SEPARE_FORMS_TOKEN</code>.</p>
  const create = async () => {
    setBusy(true)
    try {
      const r = await api<{ secret: string }>(`${p.papi.inst}/tokens`, { body: { label: `Website form: ${type}`, permissions: ['content:create'], types: { write: [type] } } })
      setSecret(r.secret)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  if (secret) {
    return (
      <div className="space-y-1.5">
        <CodeBlock label="SEPARE_FORMS_TOKEN (shown once: put it in your server's environment)" code={secret} />
        <p className="text-xs text-muted-foreground">It can only add “{type}” submissions. Revoke it under Settings › API › Tokens.</p>
      </div>
    )
  }
  return <Button type="button" variant="outline" size="sm" onClick={create} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}Create a write-only token</Button>
}

/** Send a sample submission through the real pipeline and show what arrived. */
export function TestSubmission({ type }: { type: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<TestSubmissionResult | null>(null)
  const [err, setErr] = useState<string | null>(null)
  if (!p.can('content:write')) return null
  const send = async () => {
    setBusy(true); setErr(null)
    try {
      const r = await api<TestSubmissionResult>(`${p.papi.base}/forms/${p.ds}/${type}/test`, { body: {} })
      setResult(r)
      await Promise.all([qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) }), qc.invalidateQueries({ queryKey: submissionsKey(p.pid, p.ds, type) })])
    } catch (e) {
      const d = e instanceof ApiError && Array.isArray(e.details) ? (e.details as { field?: string; path?: string; message: string }[]).map((x) => `${x.field ?? x.path}: ${x.message}`).join('; ') : ''
      setErr(`${(e as Error).message}${d ? ` (${d})` : ''}`)
    } finally { setBusy(false) }
  }
  return (
    <section className="space-y-2 rounded-lg border p-3" aria-labelledby={`ts-${type}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`ts-${type}`} className="flex-1 text-sm font-medium">Try it</h3>
        <Button type="button" size="sm" variant="secondary" onClick={send} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Send />}Send a test submission</Button>
      </div>
      <p className="text-xs text-muted-foreground">Sends sample values through the same checks as your website, including the notification email. It is marked as a test in Submissions.</p>
      {result && (
        <p className="text-sm" role="status"><CircleCheck className="mr-1 inline size-4 text-emerald-600" />Received.{result.notified ? ` ${result.notified} notification email(s) sent.` : ''} <Link className="underline underline-offset-4" to={p.to('submissions', type, result.id)}>View it in Submissions</Link></p>
      )}
      {err && <p className="text-sm text-destructive" role="alert">{err}</p>}
    </section>
  )
}

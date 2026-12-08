// TES-522, TES-636: the record layout of a view: a form of the view's fields (its columns, after the title) that creates documents
// of the type. The inputs are the document editor's own (fields/Field.tsx, as the type builder's form preview uses
// them), so every field type, condition and option works as in the editor. The forms module's renderer is for public
// submission forms (form types, captcha, Submissions) and does not create documents of any type, so it is not used here.
// "Create" is the ordinary create action as the person (a draft, through the write pipeline; the values the view's
// filters ask for start the form, and what the person enters wins). Without content:write on the type the form says so.
import { useMemo, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { FormInput, Loader2, Lock, Plus, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { isEmpty, isRequired } from '@/lib/schema'
import type { FieldDef, ValidationIssue } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { FormCtx, type FormContextValue } from '@/fields/context'
import { FieldList } from '@/fields/Field'
import { columnsOf, layoutOf } from './fields'
import type { LayoutViewProps } from './layoutParts'

export function RecordView({ s, hrefFor }: LayoutViewProps) {
  const p = useProject()
  const navigate = useNavigate()
  const t = s.typeDef
  const unit = t.title ?? t.name
  const fields = useMemo<FieldDef[]>(() => {
    const title = layoutOf(t).title
    const ids = s.draft ? columnsOf(s.draft, t).filter((c) => s.recordFields.includes(c)) : []
    const list = ids.map((id) => t.fields.find((f) => f.name === id)).filter((f): f is FieldDef => !!f)
    return title ? [title, ...list.filter((f) => f.name !== title.name)] : list
  }, [t, s.draft, s.recordFields])
  // The values the view's filters ask for ("Kind is Party") start the form, so the person sees and can change them.
  const prefill = () => { const v = s.filterValues(); return Object.fromEntries(fields.filter((f) => v[f.name] !== undefined).map((f) => [f.name, v[f.name]])) }
  const blank = () => ({ _type: t.name, _id: 'new', ...prefill() })
  const [doc, setDoc] = useState<Record<string, any>>(blank)
  const [issues, setIssues] = useState<Map<string, ValidationIssue[]>>(new Map())
  const [busy, setBusy] = useState(false)
  const ctx: FormContextValue = {
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef: t, locale: p.defaultLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap: issues, focus: null, readOnly: busy, doc, to: p.to,
  }

  if (!s.canSave) {
    return <EmptyState icon={Lock} className="my-8" title={`You cannot create ${unit} documents`} data-testid="view-record-denied">Your role can read this type but not add to it. Ask an admin for edit access.</EmptyState>
  }
  if (t.singleton) {
    return <EmptyState icon={FormInput} className="my-8" title="A single document">This type has one document, so a form cannot add more.</EmptyState>
  }
  if (!fields.length) {
    return <EmptyState icon={FormInput} className="my-8" title="No fields to fill in" data-testid="view-record-empty">Choose the fields to fill in, in Properties.</EmptyState>
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    // Required fields first: drafts may be incomplete, but a form that leaves them out is a mistake.
    const missing = new Map<string, ValidationIssue[]>()
    for (const f of fields) if (isRequired(f) && isEmpty(doc[f.name])) missing.set(f.name, [{ path: f.name, keyedPath: f.name, code: 'required', level: 'error', message: 'Required' }])
    setIssues(missing)
    if (missing.size) { document.getElementById(`f-${[...missing.keys()][0].replace(/[^a-zA-Z0-9_-]/g, '_')}`)?.focus(); return } // fields/Field.tsx ids
    const values: Record<string, unknown> = {}
    for (const f of fields) if (!isEmpty(doc[f.name])) values[f.name] = doc[f.name]
    setBusy(true)
    try {
      const id = await s.createPage('', undefined, values)
      const title = fields[0] && typeof doc[fields[0].name] === 'string' ? doc[fields[0].name] : ''
      toast.success(title ? `Created “${title}”` : `Created a ${unit}`, { action: { label: 'Open', onClick: () => navigate(hrefFor(id)) } })
      setDoc(blank())
    } catch { /* createPage shows the error */ } finally { setBusy(false) }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="view-record">
      <form onSubmit={submit} className="mx-auto w-full max-w-2xl space-y-4 p-3 sm:p-6" aria-label={`New ${unit}`} noValidate>
        <div className="rounded-xl border bg-card p-4 sm:p-6">
          <FormCtx.Provider value={ctx}>
            <FieldList fields={fields} value={doc} onChange={(v) => { setDoc(v); if (issues.size) setIssues(new Map()) }} path="" />
          </FormCtx.Provider>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="mr-auto text-xs text-muted-foreground">Creates a draft {unit} with these values.</p>
          <Button type="button" variant="ghost" onClick={() => { setDoc(blank()); setIssues(new Map()) }} disabled={busy}><RotateCcw />Clear</Button>
          <Button type="submit" disabled={busy} data-testid="view-record-submit">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Create</Button>
        </div>
      </form>
    </div>
  )
}

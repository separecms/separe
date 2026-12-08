// TES-482 (N2): the type builder's settings of a rollup or a formula. A rollup picks a relation (a reference field of
// the type, a list of references, or a relation another type shows here with `inverse`), a property of the related
// documents and a calculation (only the ones that fit the property's kind), with an optional `where`. A formula is a
// GROQ-lite expression and what it returns. The draft is checked and previewed by the server as you type
// (POST …/schema/types/:name/computed-preview, debounced): its problems with their hints, the value on the most
// recently edited document (as you may read it) and the compiled GROQ. Nothing is saved until the type is.
import { useId, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, Loader2 } from 'lucide-react'
import { toTypeDef, type Draft, type DraftField, type Json } from '@separecms/type-editor'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CodeBlock } from '@/components/app/common'
import { ComputedValue, FORMULA_RETURNS, ROLLUP_CALCS } from '@/fields/properties/computed'
import { useDebounced } from '@/lib/hooks'
import { useProject } from '@/lib/project'
import { fieldTitle } from '@/lib/schema'
import type { FieldDef, TypeDef } from '@/lib/types'

/** The server's answer (src/schema/computed-preview.ts ComputedPreview). */
interface Preview {
  field: string; type: string; groq: string | null; returns: string | null
  issues: { path: string; code?: string; message: string; hint?: string }[]
  dataset: string; sample: { _id: string; title: string } | null; value: unknown
}

type ValueKind = 'number' | 'boolean' | 'date' | 'string' | 'reference' | 'list' | 'object'
const NONE = '__none'
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const COMPUTED = new Set(['rollup', 'formula', 'inverse', 'message'])
const STRINGS = new Set(['string', 'text', 'url', 'email', 'slug', 'color', 'country', 'time'])

/** What a related field holds, for the calculations (the server's rule: src/schema/computed.ts). */
function kindOf(f: Pick<FieldDef, 'type'>): ValueKind {
  if (f.type === 'date' || f.type === 'datetime') return 'date'
  if (f.type === 'number' || f.type === 'range') return 'number'
  if (f.type === 'boolean') return 'boolean'
  if (f.type === 'reference') return 'reference'
  if (f.type === 'array') return 'list'
  return STRINGS.has(f.type) ? 'string' : 'object'
}

interface Relation { name: string; title: string; types: string[]; via: string }

/** The relations a rollup of `typeName` can read: its own reference fields, and the relations other types show here. */
function relationsOf(fields: DraftField[], typeName: string, schema: TypeDef[]): Relation[] {
  const title = (t: string) => schema.find((x) => x.name === t)?.title ?? t
  const out: Relation[] = []
  for (const f of fields) {
    if (!f.name || f.localized) continue
    const refs = f.type === 'reference' ? [f as Json] : f.type === 'array' && Array.isArray(f.of) && f.of.length && f.of.every((m) => m.type === 'reference') ? f.of as Json[] : null
    if (!refs) continue
    const types = [...new Set(refs.flatMap((r) => (Array.isArray(r.to) ? r.to.filter(isObj).map((t) => String(t.type)) : [])))]
    out.push({ name: String(f.name), title: String(f.title || fieldTitle({ name: String(f.name) })), types, via: f.type === 'array' ? `Documents in this list (${types.map(title).join(', ') || 'none'})` : `The ${types.map(title).join(' or ') || 'document'} it points at` })
  }
  for (const t of schema) {
    if (t.type !== 'document') continue
    for (const f of t.fields ?? []) {
      const inv = (f as { inverse?: { name?: string; title?: string } }).inverse
      if (!inv?.name || out.some((r) => r.name === inv.name)) continue
      const targets = f.type === 'reference' ? f.to ?? [] : f.type === 'array' ? (f.of ?? []).flatMap((m) => (m.type === 'reference' ? m.to ?? [] : [])) : []
      if (!targets.some((x) => x.type === typeName)) continue
      out.push({ name: inv.name, title: inv.title || fieldTitle({ name: inv.name }), types: [t.name], via: `The ${t.title ?? t.name} documents whose ${fieldTitle(f)} points here` })
    }
  }
  return out
}

function Row({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label htmlFor={htmlFor} className="text-sm">{label}</Label>{children}{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>
}

export function ComputedSettings({ draft, field, update, readOnly }: { draft: Draft; field: DraftField; update: (patch: Json, merge?: string) => void; readOnly: boolean }) {
  const p = useProject()
  const id = useId()
  const options = isObj(field.options) ? field.options : {}
  const set = (key: string, value: unknown, merge?: string) => {
    const next: Json = { ...options }
    if (value === undefined || value === '') delete next[key]; else next[key] = value
    update({ options: next }, merge)
  }
  const isRollup = field.type === 'rollup'
  const relations = useMemo(() => relationsOf(draft.def.fields, draft.def.name, p.schema.types), [draft.def.fields, draft.def.name, p.schema.types])
  const relation = relations.find((r) => r.name === options.relation)
  const related = (relation?.types ?? []).map((t) => p.schema.types.find((x) => x.name === t)).filter((t): t is TypeDef => !!t)
  const properties = useMemo(() => {
    const seen = new Map<string, { name: string; title: string; kind: ValueKind }>()
    for (const t of related) for (const f of t.fields ?? []) if (!COMPUTED.has(f.type) && !f.localized && f.hidden !== true && !seen.has(f.name)) seen.set(f.name, { name: f.name, title: fieldTitle(f), kind: kindOf(f) })
    seen.set('_createdAt', { name: '_createdAt', title: 'Created', kind: 'date' })
    seen.set('_updatedAt', { name: '_updatedAt', title: 'Last edited', kind: 'date' })
    return [...seen.values()]
  }, [related])
  const property = properties.find((x) => x.name === options.property)
  const fits = (needs: string) => needs === 'none' || needs === 'any' || (!!property && property.kind === needs)

  // The server's check and preview of the draft, as you type.
  const body = useMemo(() => ({ definition: toTypeDef(draft), field: field.name }), [draft, field.name])
  const debounced = useDebounced(JSON.stringify(body), 400)
  // The preview checks a draft of the schema, so it needs schema:write (people who only read the schema see the settings).
  const named = !!draft.def.name && !!field.name && p.can('schema:write')
  const preview = useQuery({
    queryKey: ['computed-preview', p.pid, p.ds, draft.def.name, debounced], enabled: named, retry: false, staleTime: 10_000,
    queryFn: () => p.papi.send<Preview>(`/schema/types/${encodeURIComponent(draft.def.name)}/computed-preview`, { method: 'POST', body: { ...JSON.parse(debounced), dataset: p.ds } }),
  })
  const pending = debounced !== JSON.stringify(body) || preview.isFetching
  const shownField = { ...(field as unknown as FieldDef), returns: (preview.data?.returns ?? undefined) as FieldDef['returns'] }

  return (
    <section className="space-y-3 border-t px-4 py-4" data-testid="computed-settings" data-kind={field.type}>
      <h3 className="text-sm font-semibold">{isRollup ? 'Rollup' : 'Formula'}</h3>
      <p className="text-xs text-muted-foreground">{isRollup
        ? 'Calculated from the related documents each time it is read. Nothing is stored, and readers only count what they may see.'
        : 'Calculated from this document\'s fields (its rollups and other formulas too) each time it is read. Nothing is stored.'}</p>
      {isRollup ? (
        <>
          <Row label="Relation" htmlFor={`${id}-rel`} hint={relation?.via ?? (relations.length ? 'The documents it reads.' : 'This type has no relation yet: add a reference field, or show a reference of another type here (Show on).')}>
            <Select value={typeof options.relation === 'string' && options.relation ? options.relation : NONE} disabled={readOnly} onValueChange={(v) => update({ options: { ...options, relation: v === NONE ? '' : v, property: undefined } })}>
              <SelectTrigger id={`${id}-rel`} className="w-full" aria-label="Relation" data-testid="rollup-relation"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Pick a relation</SelectItem>
                {relations.map((r) => <SelectItem key={r.name} value={r.name}>{r.title}</SelectItem>)}
                {typeof options.relation === 'string' && options.relation && !relation && <SelectItem value={options.relation}>{options.relation} (not found)</SelectItem>}
              </SelectContent>
            </Select>
          </Row>
          <div className="grid gap-3 @min-[22rem]:grid-cols-2">
            <Row label="Property" htmlFor={`${id}-prop`} hint="The field of the related documents it calculates over. Count all needs none.">
              <Select value={typeof options.property === 'string' && options.property ? options.property : NONE} disabled={readOnly || !relation} onValueChange={(v) => set('property', v === NONE ? undefined : v)}>
                <SelectTrigger id={`${id}-prop`} className="w-full" aria-label="Property" data-testid="rollup-property"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>None</SelectItem>
                  {properties.map((x) => <SelectItem key={x.name} value={x.name}>{x.title}</SelectItem>)}
                  {typeof options.property === 'string' && options.property && !property && <SelectItem value={options.property}>{options.property}</SelectItem>}
                </SelectContent>
              </Select>
            </Row>
            <Row label="Calculate" htmlFor={`${id}-calc`}>
              <Select value={typeof options.calc === 'string' ? options.calc : 'count'} disabled={readOnly} onValueChange={(v) => set('calc', v)}>
                <SelectTrigger id={`${id}-calc`} className="w-full" aria-label="Calculate" data-testid="rollup-calc"><SelectValue /></SelectTrigger>
                <SelectContent>{ROLLUP_CALCS.map((c) => <SelectItem key={c.value} value={c.value} disabled={!fits(c.needs) && c.value !== options.calc}>{c.title}{c.needs !== 'none' && c.needs !== 'any' ? ` (${c.needs === 'date' ? 'dates' : c.needs === 'boolean' ? 'switches' : 'numbers'})` : ''}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
          </div>
          <Row label="Only where" htmlFor={`${id}-where`} hint='Optional: a GROQ-lite condition on the related document, e.g. status != "done". ^ is this document.'>
            <Input id={`${id}-where`} className="font-mono text-xs" spellCheck={false} placeholder='status != "done"' value={typeof options.where === 'string' ? options.where : ''} readOnly={readOnly}
              onChange={(e) => set('where', e.target.value, `where-${field._k}`)} data-testid="rollup-where" />
          </Row>
        </>
      ) : (
        <>
          <Row label="Expression" htmlFor={`${id}-expr`} hint='GROQ-lite over this document: fields by name, == != < > && || !, + - * /, count(), coalesce(), now(), e.g. openTasks > 0 && due < now().'>
            <Textarea id={`${id}-expr`} className="font-mono text-xs" spellCheck={false} rows={3} placeholder='due < now() && status != "done"' value={typeof options.expression === 'string' ? options.expression : ''} readOnly={readOnly}
              onChange={(e) => set('expression', e.target.value, `expr-${field._k}`)} aria-invalid={preview.data?.issues.some((i) => i.path.endsWith('expression')) || undefined} data-testid="formula-expression" />
          </Row>
          <Row label="Returns" htmlFor={`${id}-ret`} hint="What the value is: views filter and sort it that way.">
            <Select value={typeof options.returns === 'string' ? options.returns : NONE} disabled={readOnly} onValueChange={(v) => set('returns', v === NONE ? undefined : v)}>
              <SelectTrigger id={`${id}-ret`} className="w-full" aria-label="Returns" data-testid="formula-returns"><SelectValue /></SelectTrigger>
              <SelectContent>{!options.returns && <SelectItem value={NONE}>Pick one</SelectItem>}{FORMULA_RETURNS.map((r) => <SelectItem key={r.value} value={r.value}>{r.title}</SelectItem>)}</SelectContent>
            </Select>
          </Row>
        </>
      )}

      <div className="space-y-2 rounded-lg border bg-muted/30 p-3" data-testid="computed-preview" aria-live="polite" aria-busy={pending || undefined}>
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">Preview{pending && <Loader2 className="size-3 animate-spin" aria-label="Checking" />}</div>
        {!p.can('schema:write') ? <p className="text-sm text-muted-foreground">The preview is for people who change the schema.</p>
          : !named ? <p className="text-sm text-muted-foreground">Name the type and the field to see a preview.</p>
          : preview.error ? <p role="alert" className="text-sm text-destructive">Could not check it: {preview.error instanceof Error ? preview.error.message : 'the server did not answer'}.</p>
          : !preview.data ? <p className="text-sm text-muted-foreground">Checking…</p>
          : (
            <>
              {preview.data.issues.length > 0 && (
                <ul role="alert" className="space-y-1.5" data-testid="computed-issues">
                  {preview.data.issues.map((i, n) => (
                    <li key={n} className="flex gap-1.5 text-xs text-destructive">
                      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
                      <span className="min-w-0 break-words">{i.message}{i.hint && <span className="mt-0.5 block text-muted-foreground">{i.hint}</span>}</span>
                    </li>
                  ))}
                </ul>
              )}
              {preview.data.groq && (preview.data.sample
                ? <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm"><span className="min-w-0 truncate text-muted-foreground">On <span className="font-medium text-foreground">{preview.data.sample.title}</span>:</span><ComputedValue field={shownField} value={preview.data.value} /></div>
                : <p className="text-sm text-muted-foreground">No document of this type yet: the value shows once there is one.</p>)}
              {preview.data.groq && (
                <details className="group">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60">GROQ</summary>
                  <div className="mt-2 space-y-1.5">
                    <p className="text-xs text-muted-foreground">Websites and agents project it in a query of the type, e.g. {'{ title, "' + field.name + '": … }'}.</p>
                    <CodeBlock code={preview.data.groq} lang="groq" wrap testId="computed-groq" />
                  </div>
                </details>
              )}
            </>
          )}
      </div>
    </section>
  )
}

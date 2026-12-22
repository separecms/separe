// VV: the Query page's visual builder. A form over the project's schema (type, filters, order, limit, fields) whose
// output is GROQ-lite (builder.ts); the playground shows that GROQ in its editor and runs it as usual.
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { ArrowDownWideNarrow, Check, Filter as FilterIcon, ListChecks, Plus, Shapes, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { EmptyState } from '@/components/app/common'
import { DocumentPicker } from '@/components/app/DocumentPicker' // TES-674
import {
  defaultExpand, defaultState, fieldsOf, needsValue, opLabel, opsFor, refFields, sortable, titleField,
  type BuilderContext, type BuilderField, type BuilderState, type Filter, type Op, type Shown,
} from './builder'
import { isoToLocal, localToIso } from '@/fields/primitives'
import { LocaleLabel } from '@/components/i18n/LocalePicker'

const ANY = '*' // Select values cannot be empty

export function QueryBuilder({ state, onChange, ctx }: { state: BuilderState; onChange: (s: BuilderState) => void; ctx: BuilderContext }) {
  const p = useProject()
  const fields = useMemo(() => fieldsOf(state.type, ctx), [state.type, ctx])
  const byPath = useMemo(() => new Map(fields.map((f) => [f.path, f])), [fields])
  const set = (patch: Partial<BuilderState>) => onChange({ ...state, ...patch })
  const typeTitle = (t: string) => p.schema.types.find((x) => x.name === t)?.title || t
  const langMatters = ctx.locales.length > 1 && fields.some((f) => f.localized || f.kind === 'image' || f.kind === 'reference' || f.kind === 'references' || f.kind === 'byline')

  if (!ctx.types.length) return (
    <EmptyState icon={Shapes} variant="card" title="No document types to query" action={p.can('schema:write') ? <Button asChild size="sm" variant="outline"><Link to={p.to('schema')}>Open the schema</Link></Button> : undefined}>
      The builder lists the fields of your document types. Add a type to the schema, or write GROQ by hand.
    </EmptyState>
  )

  const addFilter = () => {
    const f = titleField(fields) ?? fields[0]
    set({ filters: [...state.filters, { field: f.path, op: opsFor(f)[0], value: '' }] })
  }
  const setFilter = (i: number, row: Filter) => set({ filters: state.filters.map((r, j) => (j === i ? row : r)) })
  const sortFields = fields.filter(sortable)

  return (
    <div className="@container space-y-5 rounded-xl border bg-card p-3 sm:p-4" data-testid="query-builder">
      <div className="grid gap-3 @xs:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="qb-type" className="text-xs text-muted-foreground">Type</Label>
          <Select value={state.type || ANY} onValueChange={(v) => onChange(defaultState(v === ANY ? '' : v, ctx, state))}>
            <SelectTrigger id="qb-type" size="sm" className="w-full min-w-0"><SelectValue>{state.type ? typeTitle(state.type) : 'Any type'}</SelectValue></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Any type</SelectItem>
              {ctx.types.map((t) => <SelectItem key={t} value={t}>{typeTitle(t)} <span className="font-mono text-xs text-muted-foreground">{t}</span></SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {langMatters && (
          <div className="min-w-0 space-y-1">
            <Label htmlFor="qb-lang" className="text-xs text-muted-foreground">Language</Label>
            <Select value={state.lang || ctx.defaultLocale} onValueChange={(lang) => set({ lang })}>
              <SelectTrigger id="qb-lang" size="sm" className="w-full min-w-0"><SelectValue>{ctx.locales.find((l) => l.id === (state.lang || ctx.defaultLocale))?.title || state.lang || ctx.defaultLocale}</SelectValue></SelectTrigger>
              <SelectContent>{ctx.locales.map((l) => <SelectItem key={l.id} value={l.id}><LocaleLabel locale={l} /></SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
      </div>

      <Section icon={FilterIcon} title="Filters" hint={state.filters.length > 1 ? 'Documents match every filter.' : undefined}
        action={<Button variant="ghost" size="xs" onClick={addFilter}><Plus />Add filter</Button>}>
        {state.filters.length === 0 ? <p className="text-xs text-muted-foreground">No filters: every {state.type ? typeTitle(state.type) : 'document'} matches.</p> : (
          <ul className="space-y-2" aria-label="Filters">
            {state.filters.map((row, i) => (
              <FilterRow key={i} n={i + 1} row={row} fields={fields} field={byPath.get(row.field)} lang={state.lang || ctx.defaultLocale}
                onChange={(r) => setFilter(i, r)} onRemove={() => set({ filters: state.filters.filter((_, j) => j !== i) })} />
            ))}
          </ul>
        )}
      </Section>

      <Section icon={ArrowDownWideNarrow} title="Order and limit"
        action={sortFields.length > 0 && <Button variant="ghost" size="xs" onClick={() => set({ order: [...state.order, { field: sortFields.find((f) => !state.order.some((o) => o.field === f.path))?.path ?? sortFields[0].path, dir: 'asc' }] })}><Plus />Add sort</Button>}>
        {state.order.length > 0 && (
          <ul className="space-y-2" aria-label="Sort order">
            {state.order.map((o, i) => (
              <li key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,9rem)_auto] items-center gap-2">
                <Select value={byPath.has(o.field) ? o.field : undefined} onValueChange={(field) => set({ order: state.order.map((x, j) => (j === i ? { ...x, field } : x)) })}>
                  <SelectTrigger size="sm" className="w-full min-w-0" aria-label={`Sort ${i + 1} field`}><SelectValue placeholder="Field">{byPath.get(o.field)?.label}</SelectValue></SelectTrigger>
                  <SelectContent>{sortFields.map((f) => <FieldItem key={f.path} f={f} />)}</SelectContent>
                </Select>
                <Select value={o.dir} onValueChange={(dir) => set({ order: state.order.map((x, j) => (j === i ? { ...x, dir: dir as 'asc' | 'desc' } : x)) })}>
                  <SelectTrigger size="sm" className="w-full min-w-0" aria-label={`Sort ${i + 1} direction`}><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="asc">Ascending</SelectItem><SelectItem value="desc">Descending</SelectItem></SelectContent>
                </Select>
                <Button variant="ghost" size="icon-sm" aria-label={`Remove sort ${i + 1}`} onClick={() => set({ order: state.order.filter((_, j) => j !== i) })}><X /></Button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-2 gap-2 @md:max-w-sm">
          <div className="space-y-1">
            <Label htmlFor="qb-limit" className="text-xs text-muted-foreground">Limit</Label>
            <Input id="qb-limit" type="number" inputMode="numeric" min={1} max={10000} placeholder="All" className="h-8" value={state.limit ?? ''}
              onChange={(e) => { const n = parseInt(e.target.value, 10); set({ limit: Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : null }) }} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="qb-offset" className="text-xs text-muted-foreground">Offset</Label>
            <Input id="qb-offset" type="number" inputMode="numeric" min={0} className="h-8" value={state.limit == null ? '' : state.offset} disabled={state.limit == null}
              placeholder={state.limit == null ? '–' : '0'} onChange={(e) => { const n = parseInt(e.target.value, 10); set({ offset: Number.isFinite(n) && n > 0 ? n : 0 }) }} />
          </div>
        </div>
      </Section>

      <Section icon={ListChecks} title="Fields" hint="What each result contains.">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={state.all} onCheckedChange={(v) => set({ all: v === true })} />
          <span>All fields</span><code className="font-mono text-xs text-muted-foreground">...</code>
        </label>
        <ul className="grid gap-x-4 gap-y-1.5 @md:grid-cols-2" aria-label="Fields to return">
          {fields.filter((f) => f.top).map((f) => (
            <PickRow key={f.path} f={f} ctx={ctx} pick={state.pick.find((x) => x.field === f.path)}
              onChange={(next) => set({ pick: next ? [...state.pick.filter((x) => x.field !== f.path), next] : state.pick.filter((x) => x.field !== f.path) })} />
          ))}
        </ul>
      </Section>

      <div className="flex items-start gap-3 border-t pt-3">
        <Switch id="qb-params" checked={state.params} onCheckedChange={(params) => set({ params })} aria-describedby="qb-params-help" />
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor="qb-params" className="text-sm">Use parameters</Label>
          <p id="qb-params-help" className="text-xs text-muted-foreground">Values go into Parameters as <code className="font-mono">$names</code>, the way websites should send them: the query text stays the same, so it caches well.</p>
        </div>
      </div>
    </div>
  )
}

function Section({ icon: Icon, title, hint, action, children }: { icon: typeof Plus; title: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-2.5">
      <div className="flex min-h-7 items-center gap-2">
        <legend className="flex items-center gap-1.5 text-sm font-medium"><Icon className="size-3.5 text-muted-foreground" aria-hidden />{title}</legend>
        {hint && <span className="hidden truncate text-xs text-muted-foreground @sm:inline">{hint}</span>}
        <div className="flex-1" />
        {action}
      </div>
      {children}
    </fieldset>
  )
}

function FieldItem({ f }: { f: BuilderField }) {
  return <SelectItem value={f.path}><span className="truncate">{f.label}</span><span className="font-mono text-[11px] text-muted-foreground">{f.path}</span></SelectItem>
}

/**
 * One filter row: field, operator, value. 0.54: also the filter rows of database views (screens/pages), which pass
 * `opsOf` (the publication status has only is / is not) and their own `testId`.
 */
/** `renderValue` (TES-487, saved views): a value input of its own for some fields and operators; undefined uses the default. */
export function FilterRow({ n, row, fields, field, lang, onChange, onRemove, opsOf = opsFor, testId = 'qb-filter', renderValue }: { n: number; row: Filter; fields: BuilderField[]; field?: BuilderField; lang: string; onChange: (r: Filter) => void; onRemove: () => void; opsOf?: (f: BuilderField) => Op[]; testId?: string
  renderValue?: (field: BuilderField, op: Op, value: string, onChange: (v: string) => void, label: string) => React.ReactNode | undefined }) {
  const ops = field ? opsOf(field) : []
  const op = ops.includes(row.op) ? row.op : undefined
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 rounded-lg border bg-background/60 p-2 @lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.3fr)_auto] @lg:border-0 @lg:bg-transparent @lg:p-0" data-testid={testId}>
      <Select value={field ? row.field : undefined} onValueChange={(path) => { const f = fields.find((x) => x.path === path)!; onChange({ field: path, op: opsOf(f)[0], value: '' }) }}>
        <SelectTrigger size="sm" className="w-full min-w-0" aria-label={`Filter ${n} field`}><SelectValue placeholder="Field">{field?.label}</SelectValue></SelectTrigger>
        <SelectContent>{fields.map((f) => <FieldItem key={f.path} f={f} />)}</SelectContent>
      </Select>
      <Select value={op} onValueChange={(o) => onChange({ ...row, op: o as Op, value: needsValue(o as Op) ? row.value : '' })} disabled={!field}>
        <SelectTrigger size="sm" className="w-full min-w-0" aria-label={`Filter ${n} operator`}><SelectValue placeholder="Operator" /></SelectTrigger>
        <SelectContent>{ops.map((o) => <SelectItem key={o} value={o}>{opLabel(o, field!.kind)}</SelectItem>)}</SelectContent>
      </Select>
      {field && op && needsValue(op) && (
        <div className="col-span-2 min-w-0 @lg:col-span-1">
          {renderValue?.(field, op, row.value, (value) => onChange({ ...row, value }), `Filter ${n} value`) ?? <ValueInput n={n} field={field} op={op} value={row.value} lang={lang} onChange={(value) => onChange({ ...row, value })} />}
        </div>
      )}
      <Button variant="ghost" size="icon-sm" className="col-start-3 row-start-1 @lg:col-start-4" aria-label={`Remove filter ${n}`} onClick={onRemove}><X /></Button>
    </li>
  )
}


/** The value of a condition for its field's kind; standing goals use it too (components/ai/agents/GoalRules.tsx). */
export function ValueInput({ n, field, op, value, lang, onChange }: { n: number; field: BuilderField; op: Op; value: string; lang: string; onChange: (v: string) => void }) {
  const label = `Filter ${n} value`
  if (field.kind === 'reference' || field.kind === 'references' || field.kind === 'byline') return <DocumentPicker types={field.refTypes ?? []} value={value} lang={lang} onChange={onChange} label={label} />
  if (field.list) return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={label}><SelectValue placeholder="Value">{field.list.find((c) => c.value === value)?.title}</SelectValue></SelectTrigger>
      <SelectContent>{field.list.map((c) => <SelectItem key={c.value} value={c.value}>{c.title}{c.title !== c.value && <span className="font-mono text-xs text-muted-foreground">{c.value}</span>}</SelectItem>)}</SelectContent>
    </Select>
  )
  if (field.kind === 'datetime') return <DateTimeInput kind="datetime" className="min-w-0" dateClassName="w-auto flex-1" timeClassName="w-24" inputClassName="h-8" aria-label={label} timeLabel={`${label}, time`} value={isoToLocal(value)} onChange={(v) => onChange(localToIso(v))} />
  if (field.kind === 'date') return <DateTimeInput className="min-w-0" dateClassName="w-full" inputClassName="h-8" aria-label={label} value={value} onChange={onChange} />
  if (field.kind === 'number') return <Input type="number" inputMode="decimal" className="h-8 min-w-0" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
  return <Input className="h-8 min-w-0" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} placeholder={op === 'match' ? 'Words, or a prefix*' : 'Value'} />
}

function PickRow({ f, ctx, pick, onChange }: { f: BuilderField; ctx: BuilderContext; pick?: Shown; onChange: (p: Shown | null) => void }) {
  const id = `qb-pick-${f.path.replace(/[^A-Za-z0-9_-]/g, '-')}`
  const isRef = f.kind === 'reference' || f.kind === 'references' || f.kind === 'byline'
  const sub = useMemo(() => (isRef && pick?.expand ? refFields(f.refTypes ?? [], ctx) : []), [isRef, pick?.expand, f.refTypes, ctx])
  return (
    <li className={cn('min-w-0', pick && (isRef || f.kind === 'image') && '@md:col-span-2')}>
      <div className="flex min-w-0 items-center gap-2">
        <Checkbox id={id} checked={!!pick} onCheckedChange={(v) => onChange(v === true ? { field: f.path } : null)} />
        <Label htmlFor={id} className="min-w-0 gap-1.5 font-normal"><span className="truncate">{f.label}</span><code className="truncate font-mono text-[11px] text-muted-foreground">{f.path}</code></Label>
      </div>
      {pick && isRef && (
        <div className="mt-1.5 ml-6 space-y-1.5">
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={!!pick.expand} onCheckedChange={(v) => onChange(v === true ? { field: f.path, expand: defaultExpand(f.refTypes ?? [], ctx) } : { field: f.path })} />
            Expand the {f.kind === 'reference' ? 'document' : f.kind === 'byline' ? 'people' : 'documents'} <code className="font-mono text-muted-foreground">-&gt;</code>
          </label>
          {pick.expand && (
            <ul className="flex flex-wrap gap-1.5" aria-label={`Fields of ${f.label}`}>
              {sub.map((x) => {
                const on = pick.expand!.includes(x.path)
                return (
                  <li key={x.path}>
                    <button type="button" aria-pressed={on} onClick={() => onChange({ ...pick, expand: on ? pick.expand!.filter((y) => y !== x.path) : [...pick.expand!, x.path] })}
                      className={cn('inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50', on ? 'border-primary/40 bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent')}>
                      {on && <Check className="size-3" />}{x.label}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
      {pick && f.kind === 'image' && (
        <label className="mt-1.5 ml-6 flex items-center gap-2 text-xs">
          <Checkbox checked={pick.image === 'url'} onCheckedChange={(v) => onChange(v === true ? { field: f.path, image: 'url' } : { field: f.path })} />
          URL and alt text <code className="font-mono text-muted-foreground">separe::imageAlt</code>
        </label>
      )}
    </li>
  )
}

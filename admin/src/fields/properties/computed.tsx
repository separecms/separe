// TES-482 (N2): the value of a rollup or a formula, read-only, and what it says about how it is computed. The value
// comes from the server (a view row, or the editor's one query through the reader's own query path): the Studio never
// computes it and never writes it. Used by database cells (PropertyValue), the page editor's property rows and the
// type builder's preview.
import { Check, Minus } from 'lucide-react'
import type { FieldDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Chip } from './compact'
import { DATE_LOCALE } from '@/lib/time'

/** The calculations of a rollup, in plain words (the server's list: src/schema/computed.ts ROLLUP_CALCS). */
export const ROLLUP_CALCS: { value: string; title: string; needs: 'none' | 'any' | 'number' | 'date' | 'boolean' }[] = [
  { value: 'count', title: 'Count all', needs: 'none' },
  { value: 'count_values', title: 'Count values', needs: 'any' },
  { value: 'sum', title: 'Sum', needs: 'number' },
  { value: 'avg', title: 'Average', needs: 'number' },
  { value: 'min', title: 'Smallest', needs: 'number' },
  { value: 'max', title: 'Largest', needs: 'number' },
  { value: 'earliest', title: 'Earliest date', needs: 'date' },
  { value: 'latest', title: 'Latest date', needs: 'date' },
  { value: 'percent_checked', title: 'Percent checked', needs: 'boolean' },
  { value: 'percent_empty', title: 'Percent empty', needs: 'any' },
  { value: 'show_original', title: 'Show the values', needs: 'any' },
]
export const FORMULA_RETURNS: { value: string; title: string }[] = [
  { value: 'boolean', title: 'Yes or no' }, { value: 'number', title: 'A number' }, { value: 'string', title: 'Text' }, { value: 'date', title: 'A date' },
]

/** A field's computed settings: `options`, or the same keys on the field itself (both spellings are accepted). */
const opts = (f: FieldDef): Record<string, unknown> => {
  const own = f as unknown as Record<string, unknown>
  return { ...(f.options ?? {}), ...Object.fromEntries(['relation', 'property', 'calc', 'where', 'expression'].filter((k) => own[k] !== undefined).map((k) => [k, own[k]])) }
}

/** How a computed field gets its value, in one sentence (the property row's and the column's tooltip). */
export function computedExplanation(field: FieldDef, title: (name: string) => string = (n) => n): string {
  const o = opts(field)
  if (field.type === 'formula') return `Formula: ${typeof o.expression === 'string' && o.expression ? o.expression : '(no expression yet)'}`
  const calc = ROLLUP_CALCS.find((c) => c.value === o.calc)
  const rel = typeof o.relation === 'string' && o.relation ? title(o.relation) : '(no relation yet)'
  const prop = typeof o.property === 'string' && o.property ? `${o.property} of ` : ''
  const what = !calc ? `${String(o.calc ?? 'A calculation')} of ${prop}${rel}` : calc.value === 'count' ? `Count of ${rel}` : `${calc.title} of ${prop}${rel}`
  return `Rollup: ${what}${typeof o.where === 'string' && o.where ? `, where ${o.where}` : ''}`
}

const isPercent = (field: FieldDef) => { const c = opts(field).calc; return c === 'percent_checked' || c === 'percent_empty' }

function formatDay(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(DATE_LOCALE, { year: 'numeric', month: 'short', day: 'numeric' })
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v && typeof v === 'object' && typeof (v as { _ref?: unknown })._ref === 'string' ? String((v as { _ref: string })._ref) : JSON.stringify(v))

/** A computed value, read-only: a number, yes or no, a date, text or a list of values; "Empty" for none. */
export function ComputedValue({ field, value, empty = 'Empty', className }: { field: FieldDef; value: unknown; empty?: string; className?: string }) {
  const returns = field.returns ?? (field.type === 'formula' ? opts(field).returns : undefined)
  const shown = (() => {
    if (value === null || value === undefined || value === '' || (typeof value === 'number' && !Number.isFinite(value))) return empty ? <span className="text-muted-foreground/70">{empty}</span> : null
    if (typeof value === 'boolean' || returns === 'boolean') {
      const yes = value === true
      return (
        <span role="img" aria-label={yes ? 'Yes' : 'No'} className={cn('inline-flex size-4 items-center justify-center rounded-[4px] border', yes ? 'border-primary bg-primary text-primary-foreground' : 'border-input text-muted-foreground')}>
          {yes ? <Check className="size-3" strokeWidth={3} /> : <Minus className="size-3" />}
        </span>
      )
    }
    if (typeof value === 'number') return <span className="tabular-nums">{value.toLocaleString(undefined, { maximumFractionDigits: 2 })}{isPercent(field) ? ' %' : ''}</span>
    if (Array.isArray(value)) {
      if (!value.length) return empty ? <span className="text-muted-foreground/70">{empty}</span> : null
      const head = value.slice(0, 12)
      return <>{head.map((x, i) => <Chip key={i}>{returns === 'date' || (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x)) ? formatDay(String(x)) : text(x)}</Chip>)}{value.length > head.length && <span className="text-xs text-muted-foreground">+{value.length - head.length}</span>}</>
    }
    if (typeof value === 'string' && (returns === 'date' || /^\d{4}-\d{2}-\d{2}(T|$)/.test(value))) return <span className="tabular-nums">{formatDay(value)}</span>
    return <span className="min-w-0 truncate">{text(value)}</span>
  })()
  return <span className={cn('flex min-w-0 flex-wrap items-center gap-1', className)} data-testid="computed-value" data-computed-field={String(field.name ?? '')}>{shown}</span>
}

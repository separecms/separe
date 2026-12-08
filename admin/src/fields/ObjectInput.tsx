// Object (group) fields. TES-231: options.layout "block" (default: stacked, fieldsets), "row" (side by side, stacked
// on narrow containers) or "table" (one row under a header of labels), and options.columns (fields per row, 1–4).
import { namedType, resolveFields } from '@/lib/schema'
import { opt } from '@/lib/fieldtypes'
import { useForm, type WidgetProps } from './context'
import { FieldList } from './Field'
import { withInheritedFields } from './inherited'

export function ObjectInput({ field, value, onChange, path, level = 0 }: WidgetProps) {
  const f = useForm()
  // TES-354: a plugin input can pass what each empty child inherits (renderDefault({ field: { ...field, _inheritedFields } })).
  const fields = withInheritedFields(resolveFields(field, f.schema), field._inheritedFields)
  const named = field.fields ? undefined : namedType(f.schema, field.type)
  // L2: fieldsets come from the inline object or the named object type.
  const fieldsets = field.fieldsets ?? named?.fieldsets
  const layout = String(opt(field, 'layout') ?? opt(named, 'layout') ?? 'block')
  const rawCols = Math.round(Number(opt(field, 'columns') ?? opt(named, 'columns')))
  const cols = rawCols > 0 ? Math.min(4, rawCols) : undefined
  if (!fields.length) return <p className="text-xs text-muted-foreground">This object has no fields.</p>
  const set = (v: any) => { const keys = Object.keys(v ?? {}).filter((k) => !k.startsWith('_')); onChange(keys.length ? v : undefined) }
  if (layout === 'table') return <FieldList fields={fields} value={value} path={path} level={level} table onChange={set} />
  const row = layout === 'row'
  return (
    <div className={row ? 'rounded-lg border bg-muted/20 p-3' : 'rounded-lg border bg-muted/20 p-4'} data-object-layout={row ? 'row' : 'block'}>
      <FieldList fields={fields} fieldsets={fieldsets} value={value} path={path} level={level} onChange={set}
        compact={row} columns={cols ?? (row ? Math.min(fields.length, 4) : undefined)} />
    </div>
  )
}

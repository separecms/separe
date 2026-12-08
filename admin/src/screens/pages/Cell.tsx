// 0.54 (P, TES-448): one value of a database row, read-only or edited in place. The values and inputs are the page
// editor's (fields/properties, workstream O): PropertyValue / PropertyInput for schema fields. Edits are ordinary
// `edit` actions on the page's draft, sent 600 ms after the last change and when the editor closes (no new write path).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import type { TypeDef, ViewRow } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Checkbox } from '@/components/ui/checkbox'
import { PropertyInput, propertyKind } from '@/fields/properties'
export { CellValue } from './CellValue'
import { kindOf } from '@/lib/schema'
import { invalidateRows, patchPage, readPage } from './api'
import type { ViewField } from './fields'
import { toastError } from '@/lib/toast'

/** Sends a cell's value: the field itself. */
export function useCellWriter(_typeDef: TypeDef) {
  const p = useProject()
  return async (rowId: string, vf: ViewField, value: unknown) => {
    if (vf.field) return patchPage(p, rowId, { [vf.field.name]: value })
  }
}

/**
 * The editor of one cell (inside the cell's popover). It reads the page (a localized field edits the default language
 * inside the stored map) and writes after each pause and on close.
 */
export function CellEditor({ vf, row, typeDef, onCommitted, onClose }: { vf: ViewField; row: ViewRow; typeDef: TypeDef; onCommitted: (value: unknown) => void; /** A one-pick value (a select, a reference, a person) closes the editor once picked. */ onClose?: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const write = useCellWriter(typeDef)
  const docQ = useQuery({ queryKey: ['docs', p.pid, p.ds, typeDef.name, 'cell-doc', row._id], queryFn: () => readPage(p, row._id), staleTime: 0, gcTime: 0 })
  const [value, setValue] = useState<unknown>(row.values[vf.id])
  const pending = useRef<{ value: unknown } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const wrote = useRef(false)

  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    const next = pending.current
    if (!next) return chain.current
    pending.current = null
    chain.current = chain.current.then(async () => {
      try {
        await write(row._id, vf, next.value)
        wrote.current = true
        onCommitted(next.value)
      } catch (e) { toastError(e) }
    })
    return chain.current
  }
  const onePick = vf.field ? ['select', 'reference'].includes(propertyKind(vf.field, kindOf(vf.field, p.schema))) : false
  const change = (v: unknown) => {
    setValue(v)
    pending.current = { value: v }
    if (timer.current) clearTimeout(timer.current)
    if (onePick && onClose) { flush(); onClose(); return }
    timer.current = setTimeout(flush, 600)
  }
  // Closing the editor sends what is left, then the view reads its rows again.
  useEffect(() => () => { flush().then(() => { if (wrote.current) { invalidateRows(qc, p.pid, p.ds, typeDef.name); qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, typeDef.name] }) } }) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  if (!vf.field) return null
  return <PropertyInput field={vf.field} value={value} onChange={(v) => change(v)} autoFocus doc={docQ.data ?? { _id: row._id, _type: typeDef.name }} />
}

/** A checkbox cell toggles in place (schema booleans). */
export function isToggle(vf: ViewField) {
  return vf.field?.type === 'boolean'
}

export function ToggleCell({ vf, row, typeDef, value, canEdit, onCommitted }: { vf: ViewField; row: ViewRow; typeDef: TypeDef; value: unknown; canEdit: boolean; onCommitted: (v: unknown) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const write = useCellWriter(typeDef)
  const [busy, setBusy] = useState(false)
  const toggle = async () => {
    const next = value !== true
    onCommitted(next)
    setBusy(true)
    try { await write(row._id, vf, next); invalidateRows(qc, p.pid, p.ds, typeDef.name) } catch (e) { onCommitted(value); toastError(e) } finally { setBusy(false) }
  }
  return <Checkbox checked={value === true} disabled={!canEdit || busy} onCheckedChange={toggle} aria-label={`${vf.label} of ${row.title || 'Untitled'}`} tabIndex={-1} data-testid="cell-toggle" />
}

/** The resting look of an editable cell (a quiet hover). */
export function CellFrame({ children, editable, className }: { children: ReactNode; editable: boolean; className?: string }) {
  return <div className={cn('flex h-full min-h-9 min-w-0 items-center gap-1 overflow-hidden px-2 text-sm', editable && 'cursor-pointer', className)}>{children}</div>
}

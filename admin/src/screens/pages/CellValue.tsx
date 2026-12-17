// 0.54 (P, TES-448): one read-only value of a database row (a cell, a card, a list row). Its own module (C14), so
// the desk's list rows load without the cell editors (Cell.tsx).
import { StatusBadge } from '@/components/app/common'
import { PropertyValue, isEmptyValue } from '@/fields/properties'
import type { ViewField } from './fields'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useOptionalProject } from '@/lib/project'
import { HiddenValue } from '@/components/app/Private'

/** A read-only value. `empty` shows for no value (cards leave it out). */
export function CellValue({ vf, value, empty = '' }: { vf: ViewField; value: unknown; empty?: string }) {
  // TES-858: a private field for a reader without content:private-fields: "Hidden", not an empty cell.
  const p = useOptionalProject()
  if (vf.private && p && !p.can('content:private-fields')) return <HiddenValue />
  if (vf.status) return typeof value === 'string' ? <StatusBadge status={value} /> : null
  if (vf.id === '_updatedAt' || vf.id === '_createdAt') return typeof value === 'string' ? <TimeAgo date={value} className="truncate text-muted-foreground" /> : null
  if (vf.field) return <PropertyValue field={vf.field} value={value} empty={empty} className="min-w-0 flex-nowrap overflow-hidden" />
  return isEmptyValue(value) ? null : <span className="truncate">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</span>
}


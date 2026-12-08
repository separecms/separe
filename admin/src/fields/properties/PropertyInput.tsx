// 0.54 (TES-443): the compact editor of one property, for places that show a property without its row (database
// cells, workstream P). It is the field's own input in the property presentation (Field with `variant="property"`,
// `cellOnly`): quiet inputs, pills, chips and pickers, or the summary that opens the normal input in a side sheet.
// Inside a document editor it uses the form; outside one it builds a minimal form context from the project and `doc`.
import { useContext, useMemo, type ReactNode } from 'react'
import { useProject } from '@/lib/project'
import type { FieldDef } from '@/lib/types'
import { FormCtx, issueIndex, type FormContextValue } from '../context'
import { Field } from '../Field'

export interface PropertyInputProps {
  field: FieldDef
  /** The field's value (for a localized field, its locale map; the input edits the form's language). */
  value: unknown
  onChange: (v: unknown) => void
  /** The form path (default: the field name). */
  path?: string
  /** Focus the input (or open its picker or sheet) on mount. */
  autoFocus?: boolean
  /** Outside a document editor: the row's document (slug generation, nested inputs, the reference picker's own id). */
  doc?: Record<string, any>
  /** Outside a document editor: read-only (no write permission). */
  readOnly?: boolean
}

export function PropertyInput({ doc, readOnly, ...props }: PropertyInputProps) {
  const form = useContext(FormCtx)
  const cell = <Field field={props.field} value={props.value} onChange={props.onChange} path={props.path ?? props.field.name} variant="property" cellOnly autoFocus={props.autoFocus} />
  if (form) return cell
  return <StandaloneForm doc={doc} readOnly={!!readOnly}>{cell}</StandaloneForm>
}

/** A minimal form context from the project, for compact inputs used outside a document editor (also database cells of page properties). */
export function StandaloneForm({ doc, readOnly, children }: { doc?: Record<string, any>; readOnly: boolean; children: ReactNode }) {
  const p = useProject()
  const typeDef = p.schema.types.find((t) => t.name === doc?._type) ?? p.schema.types[0]
  const value = useMemo<FormContextValue>(() => ({
    pid: p.pid, ds: p.ds, papi: p.papi, schema: p.schema, typeDef, locale: p.defaultLocale, locales: p.locales, defaultLocale: p.defaultLocale,
    issueMap: issueIndex(), focus: null, readOnly, doc: doc ?? {}, to: p.to,
  }), [p.pid, p.ds, p.schema, typeDef, doc, readOnly])
  return <FormCtx.Provider value={value}>{children}</FormCtx.Provider>
}

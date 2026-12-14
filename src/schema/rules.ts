// TES-750: a field's validation rules as the server reads them, in one place. Studio-safe (types only), so the type
// builder (@separecms/type-editor) marks a field Required by the same rule as the save review (./diff-type.ts) and the
// JSON Schema export (./jsonschema.ts).
import type { FieldDef, MemberDef, Rule } from './types.ts'

/** The plain rules of a field: its `validation` as a list, without expression rules (`expr`) and plugin validators. */
export function plainRules(f: Pick<FieldDef | MemberDef, 'validation'>): Rule[] {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).filter((r): r is Rule => !!r && typeof r === 'object' && !('expr' in r) && !('plugin' in r))
}

/** Required at the error level: a value is needed to publish (a warning-level `required` only warns). */
export const isRequired = (f: Pick<FieldDef | MemberDef, 'validation'>): boolean => plainRules(f).some((r) => r.required === true && (r.level ?? 'error') === 'error')

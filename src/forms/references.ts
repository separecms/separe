// TES-566: reference fields of a form (a viewing request names its listing). A form may point only to document types
// that anonymous visitors can read once published: the submit check resolves ids against the public view of the dataset
// (src/forms/submit.ts), so a reference to a private type or to another form could never be valid and would only let a
// visitor probe ids. One rule for the field list (create_form, update_form, the Studio) and the schema (defineForm,
// hand-written form types, `separe schema deploy`).
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { referenceTargets } from '../../sdk/forms.js'

interface Issue { path: string; message: string }

/** Why a form may not point to `name` (null: it may). `get` reads the schema's types. */
export function referenceTargetProblem(name: string, get: (name: string) => TypeDef | undefined): string | null {
  const t = get(name)
  if (!t || t.type !== 'document' || name.startsWith('separe.')) return `No document type "${name}"`
  if (t.form) return `"${name}" is a form: its submissions are private, so a form cannot point to them`
  if (t.visibility === 'private' && t.perDocumentVisibility !== true) return `"${name}" is a private type: anonymous visitors cannot read it, so a form cannot point to it`
  return null
}

/** Problems of the `to` of the reference fields in a form's field list (create_form, update_form), with paths like `fields[2].to`. */
export function checkReferenceSpecs(specs: unknown, path: string, get: (name: string) => TypeDef | undefined): Issue[] {
  if (!Array.isArray(specs)) return []
  const issues: Issue[] = []
  specs.forEach((s, i) => {
    if (!isObj(s) || s.type !== 'reference') return
    for (const name of referenceTargets(s.to) ?? []) {
      const problem = referenceTargetProblem(name, get)
      if (problem) issues.push({ path: `${path}[${i}].to`, message: problem })
    }
  })
  return issues
}

/** The document types a submitted field points to: a reference, or an array of references. Empty for other fields. */
export function formFieldTargets(f: FieldDef | MemberDef): string[] {
  if (f.type === 'reference') return (f.to ?? []).map((x) => x?.type).filter((x): x is string => typeof x === 'string')
  if (f.type === 'array' && Array.isArray(f.of)) return f.of.flatMap((m) => (isObj(m) && m.type === 'reference' ? (m.to ?? []).map((x) => x?.type) : [])).filter((x): x is string => typeof x === 'string')
  return []
}

/**
 * Schema check (src/forms/meta.ts): the submitted reference fields of a form type point to public document types only.
 * Types the schema does not have are reported by the reference field's own check.
 */
export function checkFormReferences(t: TypeDef, p: string, byName: Map<string, TypeDef>): Issue[] {
  const issues: Issue[] = []
  const allow = Array.isArray(t.form?.fields) ? t.form!.fields : null
  ;(Array.isArray(t.fields) ? t.fields : []).forEach((f, j) => {
    if (!isObj(f) || f.readOnly === true || f.hidden === true || (allow && !allow.includes(f.name))) return
    for (const name of formFieldTargets(f)) {
      if (!byName.has(name)) continue
      const problem = referenceTargetProblem(name, (n) => byName.get(n))
      if (problem) issues.push({ path: `${p}.fields[${j}]`, message: `${problem}. A form's reference fields point to public document types (a listing, a post, an event)` })
    }
  })
  return issues
}

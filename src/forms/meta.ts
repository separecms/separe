// WS-I: meta-validation of `visibility`, `form` and private references (called from src/schema/meta.ts).
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { FORM_SCHEMA_KEYS, FORM_SETTING_KEYS } from './settings.ts'
import { checkFormReferences } from './references.ts' // TES-566

interface MetaIssue { path: string; message: string }

const FORM_KEYS = new Set<string>(FORM_SCHEMA_KEYS)
const SETTINGS = new Set<string>(FORM_SETTING_KEYS)

export function checkPrivacy(types: TypeDef[]): MetaIssue[] {
  const issues: MetaIssue[] = []
  const byName = new Map(types.filter(isObj).map((t) => [t.name, t]))
  const isPrivate = (name: string) => byName.get(name)?.visibility === 'private'
  types.forEach((t, i) => {
    if (!isObj(t)) return
    const p = `types[${i}]`
    if (t.visibility !== undefined && t.visibility !== 'public' && t.visibility !== 'private') {
      issues.push({ path: `${p}.visibility`, message: 'visibility must be "public" or "private"' })
    }
    if (t.visibility === 'private' && t.type !== 'document') issues.push({ path: `${p}.visibility`, message: 'Only document types can be private (object types inherit the visibility of the document that embeds them)' })
    // TES-455: per-document visibility (the type's visibility is the default of its documents).
    const pdv = (t as { perDocumentVisibility?: unknown }).perDocumentVisibility
    if (pdv !== undefined) {
      if (typeof pdv !== 'boolean') issues.push({ path: `${p}.perDocumentVisibility`, message: 'perDocumentVisibility must be true or false' })
      else if (pdv && t.type !== 'document') issues.push({ path: `${p}.perDocumentVisibility`, message: 'Only document types can have per-document visibility (object types follow the document that embeds them)' })
      else if (pdv && t.form !== undefined) issues.push({ path: `${p}.perDocumentVisibility`, message: 'Form types cannot have per-document visibility: submissions are personal data and always private' })
    }
    if (t.form !== undefined) checkForm(t, p, issues, byName)
  })
  // Strong references from public documents to private ones would leak through `->` and block deletes of private data.
  const visited = new Set<string>()
  const walk = (fields: (FieldDef | MemberDef)[] | undefined, path: string, owner: string) => {
    if (!Array.isArray(fields)) return // e.g. a pre-0.17 clone's `of: "<type>"` (TES-343): meta-validation reports it
    for (const [j, f] of fields.entries()) {
      if (!isObj(f)) continue
      const fp = `${path}[${j}]`
      if (f.type === 'reference' && Array.isArray(f.to) && !f.weak && !f.allowPrivateRef) {
        const target = f.to.find((x) => isPrivate(x?.type))
        if (target) issues.push({ path: `${fp}.to`, message: `Public type "${owner}" has a strong reference to private type "${target.type}". Mark the field "weak": true or "allowPrivateRef": true (it dereferences to null for anonymous readers).` })
      }
      if ('allowPrivateRef' in f && f.allowPrivateRef !== undefined && f.type !== 'reference') issues.push({ path: `${fp}.allowPrivateRef`, message: 'allowPrivateRef is only valid on reference fields' })
      walk(f.fields, `${fp}.fields`, owner)
      walk(f.of, `${fp}.of`, owner)
      const obj = byName.get(f.type)
      if (obj?.type === 'object' && !visited.has(`${owner}:${obj.name}`)) {
        visited.add(`${owner}:${obj.name}`)
        walk(obj.fields, `types[${types.indexOf(obj)}].fields`, owner)
      }
    }
  }
  // TES-455: types with per-document visibility have public documents too.
  types.forEach((t, i) => { if (isObj(t) && t.type === 'document' && (t.visibility !== 'private' || t.perDocumentVisibility === true)) walk(t.fields, `types[${i}].fields`, t.name) })
  // Consent fields: booleans only.
  types.forEach((t, i) => (Array.isArray(t?.fields) ? t.fields : []).forEach((f, j) => {
    if (f?.options?.consent !== undefined && f.type !== 'boolean') issues.push({ path: `types[${i}].fields[${j}].options.consent`, message: 'consent is only valid on boolean fields' })
  }))
  return issues
}

function checkForm(t: TypeDef, p: string, issues: MetaIssue[], byName: Map<string, TypeDef>) {
  const f = t.form as unknown
  const fp = `${p}.form`
  if (!isObj(f)) return issues.push({ path: fp, message: 'form must be an object, e.g. { "enabled": true }' })
  for (const k of Object.keys(f)) {
    if (SETTINGS.has(k)) issues.push({ path: `${fp}.${k}`, message: `"${k}" is a form setting, not part of the schema: set it with update_form or PATCH /v1/projects/<project>/forms/<type> (Studio: Submissions → form settings)` })
    else if (!FORM_KEYS.has(k)) issues.push({ path: `${fp}.${k}`, message: `Unknown form option "${k}" (schema keys: ${FORM_SCHEMA_KEYS.join(', ')})` })
  }
  if (typeof f.enabled !== 'boolean') issues.push({ path: `${fp}.enabled`, message: 'form.enabled must be true or false' })
  // TES-826: project admins may add submissions by hand in the Studio.
  if (f.studioCreate !== undefined && typeof f.studioCreate !== 'boolean') issues.push({ path: `${fp}.studioCreate`, message: 'form.studioCreate must be true or false (true: project admins can add a submission by hand in the Studio)' })
  if (t.type !== 'document') issues.push({ path: fp, message: 'Only document types can receive forms' })
  if (t.visibility !== 'private') issues.push({ path: `${p}.visibility`, message: 'Form types must be private: set "visibility": "private" (submissions are personal data)' })
  if (t.singleton) issues.push({ path: `${p}.singleton`, message: 'Form types cannot be singletons' })
  const names = new Map((Array.isArray(t.fields) ? t.fields : []).map((x) => [x.name, x]))
  const checkFieldList = (list: unknown, path: string) => {
    if (list === undefined) return
    if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) return issues.push({ path, message: 'Expected an array of field names' })
    for (const [i, n] of list.entries()) {
      const def = names.get(n)
      if (!def) issues.push({ path: `${path}[${i}]`, message: `Unknown field "${n}"` })
      else if (def.readOnly === true) issues.push({ path: `${path}[${i}]`, message: `Field "${n}" is readOnly and cannot be submitted` })
    }
    // A required field outside the allow-list makes every submission fail validation.
    for (const [n, def] of names) {
      const rules = def.validation == null ? [] : Array.isArray(def.validation) ? def.validation : [def.validation]
      if (rules.some((r: any) => r?.required && (r.level ?? 'error') === 'error') && !list.includes(n)) {
        issues.push({ path, message: `Required field "${n}" is missing from this allow-list, so no submission could ever be valid` })
      }
    }
  }
  checkFieldList(f.fields, `${fp}.fields`)
  if (f.honeypot !== undefined && (typeof f.honeypot !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(f.honeypot) || names.has(f.honeypot))) {
    issues.push({ path: `${fp}.honeypot`, message: 'honeypot must be a field name that is NOT a real field of the type (e.g. "website")' })
  }
  if (f.maxFileMb !== undefined && !(typeof f.maxFileMb === 'number' && f.maxFileMb > 0 && f.maxFileMb <= 100)) issues.push({ path: `${fp}.maxFileMb`, message: 'maxFileMb must be between 0 and 100' })
  if (f.maxFiles !== undefined && !(Number.isInteger(f.maxFiles) && (f.maxFiles as number) >= 0 && (f.maxFiles as number) <= 20)) issues.push({ path: `${fp}.maxFiles`, message: 'maxFiles must be an integer between 0 and 20' })
  if (f.accept !== undefined && (typeof f.accept !== 'string' || /svg/i.test(f.accept))) issues.push({ path: `${fp}.accept`, message: 'accept must be a MIME list like "image/*,application/pdf"; SVG uploads are never accepted from forms (script injection)' })
  issues.push(...checkFormReferences(t, p, byName)) // TES-566: references point to public document types
}

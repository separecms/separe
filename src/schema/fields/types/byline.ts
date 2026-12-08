// TES-569: the byline field type, the people of a document with their roles, in display order:
//   { name: "byline", type: "byline", to: [{ type: "author" }], options?: { roles?: [...] } }
//   value: [{ _key, _type: "bylineCredit", person: { _type: "reference", _ref }, role: "author" | "photos" | "editing" | "contributor" | <own> }]
// Agents send the natural shape: a list of ids (each an author), [{ person: "<id>", role }], or one id or reference.
// Each person once per role; a required byline needs at least one author. src/schema/byline.ts reads it (authorsOf).
import { defineFieldType, json, rulesOf, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkTargets } from '../check.ts'
import { BYLINE_ROLES, CREDIT_TYPE, DEFAULT_ROLE, bylineRoles, checkBylineRoles } from '../../byline.ts'
import type { FieldDef, MemberDef } from '../../types.ts'

const targets = (f: AnyField) => (f.to ?? []).map((t) => t.type)

/** The array definition every byline value is validated and normalized against. */
function creditsDef(f: AnyField): FieldDef {
  const member: MemberDef = { type: 'object', name: CREDIT_TYPE, fields: [
    { name: 'person', type: 'reference', to: f.to ?? [], ...(f.weak ? { weak: true } : {}) },
    { name: 'role', type: 'string', options: { list: bylineRoles(f).map((r) => r.value) } },
  ] }
  return { name: 'byline', type: 'array', of: [member] }
}

/** One loose credit → `{ _type, person, role }` (the `_key` is filled by the write pipeline). */
function credit(v: unknown, f: AnyField): unknown {
  if (typeof v === 'string' && v.trim()) return { _type: CREDIT_TYPE, person: v.trim(), role: DEFAULT_ROLE }
  if (!isObj(v)) return v
  // A bare reference (`{ _ref }` or `{ _type: "reference", _ref }`) is a credit of an author.
  if (v.person === undefined && (typeof v._ref === 'string' || v._type === 'reference')) {
    const { _key, ...ref } = v
    return { ...(typeof _key === 'string' ? { _key } : {}), _type: CREDIT_TYPE, person: ref, role: DEFAULT_ROLE }
  }
  v._type ??= CREDIT_TYPE
  if (typeof v.role === 'string') {
    const r = v.role.trim()
    const hit = bylineRoles(f).find((x) => x.value.toLowerCase() === r.toLowerCase() || x.title.toLowerCase() === r.toLowerCase())
    v.role = hit?.value ?? r
  }
  if (v.role === undefined || v.role === null || v.role === '') v.role = DEFAULT_ROLE
  return v
}

export const bylineType = defineFieldType({
  name: 'byline', title: 'Byline', category: 'relational',
  description: 'Several people with roles, in display order: [{ _type: "bylineCredit", person: reference, role }]. Roles: author (the default), photos, editing, contributor and the field\'s own options.roles; the first author is the lead author. `to` lists the people\'s document types. SEO, GEO, feeds and author archives read it.',
  checkDef(f, ctx) {
    const out = [...checkTargets(f.to, `${ctx.path}.to`, ctx.documentTypes).map((i) => (i.code === 'reference_missing_to' ? { ...i, code: 'byline_missing_to', message: 'A byline needs "to": [{ "type": "<the people\'s document type>" }]' } : i)), ...checkBylineRoles(f as FieldDef, ctx.path)]
    if (ctx.member) out.push({ path: `${ctx.path}.type`, code: 'byline_not_field', message: 'byline is a field, not an array member', hint: 'Use { "name": "byline", "type": "byline", "to": [{ "type": "author" }] } as a field of the type' })
    if (f.localized) out.push({ path: `${ctx.path}.localized`, code: 'byline_field_localized', message: 'A byline cannot have a value per language', hint: 'Remove localized: the same people are credited in every language' })
    return out
  },
  isEmpty: (v) => Array.isArray(v) && !v.some((c) => isObj(c) && isObj(c.person) && typeof c.person._ref === 'string' && c.person._ref),
  validate(value, f, ctx) {
    if (!Array.isArray(value)) return [ctx.mismatch('[{"_type":"bylineCredit","person":{"_type":"reference","_ref":"<id>"},"role":"author"}]', value)]
    ctx.value(creditsDef(f), value)
    const out: FieldIssue[] = []
    const seen = new Set<string>()
    value.forEach((c, i) => {
      if (!isObj(c)) return
      const ref = isObj(c.person) && typeof c.person._ref === 'string' ? c.person._ref.replace(/^drafts\./, '') : ''
      if (!ref) { out.push({ code: 'byline_person_missing', level: 'error', at: `[${i}].person`, message: 'A credit needs a person', hint: `Set "person" to the id of a ${targets(f).join(' or ') || 'document'}, or remove the credit` }); return }
      const role = typeof c.role === 'string' ? c.role : DEFAULT_ROLE
      if (seen.has(`${ref}\u0000${role}`)) out.push({ code: 'byline_duplicate', level: 'error', at: `[${i}]`, received: { person: ref, role }, message: `${ref} is credited as ${role} twice`, hint: 'Each person appears once per role: remove the repeated credit' })
      seen.add(`${ref}\u0000${role}`)
    })
    // A required byline names at least one author (a photos credit alone is not a byline).
    const required = rulesOf(f).some((r) => r.required === true)
    if (required && value.length && !value.some((c) => isObj(c) && (c.role ?? DEFAULT_ROLE) === DEFAULT_ROLE)) {
      out.push({ code: 'byline_no_author', level: 'error', message: 'The byline needs at least one author', hint: 'Give one of the credits the role "author" (the first author is the lead author)' })
    }
    return out.length ? out : undefined
  },
  normalize(v, f, ctx) {
    if (typeof v === 'string') v = v.trim() ? [v] : undefined
    else if (isObj(v)) v = [v]
    if (!Array.isArray(v)) return v
    return ctx.value(creditsDef(f), v.map((c) => credit(c, f)))
  },
  // `min` / `max` rules count the credits (the generic constraints count array items).
  tsType: (f) => `SepareByline<${targets(f).map((t) => json(t)).join(' | ') || 'string'}, ${bylineRoles(f).map((r) => json(r.value)).join(' | ')}>`,
  agentHint: (f) => `[{"person":"<id of a ${targets(f).join(' or ') || 'document'}>","role":"${bylineRoles(f).map((r) => r.value).join('"|"')}"}] in display order (the first author is the lead author); a list of ids means authors; each person once per role`,
  describe: (f) => `byline→${targets(f).join('|')}`,
  translatable: () => false,
  groq: 'byline[]{ role, "person": person->{ name } } lists the credits in order; byline[role == "author"].person->name the authors. An author archive: *[references($id) && $id in byline[role == "author"].person._ref] (references() uses the reverse-reference index).',
  optionsSchema: { type: 'object', properties: {
    roles: { type: 'array', title: 'More roles', description: `Built in: ${BYLINE_ROLES.map((r) => r.value).join(', ')}. Add a value or { title, value }`, items: { type: 'string' } },
  } },
  fieldKeys: { to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] } }, weak: { type: 'boolean' } },
})

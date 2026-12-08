// reference (0.17: references to a taxonomy type accept term ids, slugs or codes) and user.
import { STOP, defineFieldType, json, setting, type AnyField, type FieldIssue, type NormalizeCtx } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkCounts, checkSettings, checkTargets, targetHint } from '../check.ts'

const targets = (f: AnyField) => (f.to ?? []).map((t) => t.type)

/** WS-H: on terms fields, a ref may be given as an id, slug or code; unknown keys are left for validation to report. */
const termRef = (f: AnyField, key: string, ctx: NormalizeCtx) => (f.taxonomy && ctx.resolveTerm ? ctx.resolveTerm(f.taxonomy, key) ?? key : key)

function normalizeReference(v: unknown, f: AnyField, ctx: NormalizeCtx): unknown {
  if (typeof v === 'string') return { _type: 'reference', _ref: termRef(f, v.replace(/^drafts\./, ''), ctx), ...(f.weak ? { _weak: true } : {}) }
  if (isObj(v)) {
    v._type = 'reference'
    // WS-H: {code: "SK"} / {slug: "europe"} on terms fields become refs.
    if (f.taxonomy && typeof v._ref !== 'string' && (typeof v.code === 'string' || typeof v.slug === 'string' || typeof v._id === 'string')) {
      v._ref = termRef(f, String(v._id ?? v.code ?? v.slug), ctx)
      delete v.code; delete v.slug; delete v._id
    } else if (typeof v._ref !== 'string' && typeof v._id === 'string') { v._ref = v._id; delete v._id }
    if (typeof v._ref === 'string') v._ref = termRef(f, v._ref.replace(/^drafts\./, ''), ctx)
    if (f.weak) v._weak = true
  }
  return v
}

const refTs = (f: AnyField) => `Reference<${targets(f).map((t) => json(t)).join(' | ') || 'string'}>`

export const referenceType = defineFieldType({
  name: 'reference', title: 'Reference', category: 'relational',
  description: 'A link to another document { _type: "reference", _ref: "<published id>" }; `to` lists the allowed document types.',
  checkDef(f, ctx) {
    if (!Array.isArray(f.to) || f.to.length === 0) return [{ path: `${ctx.path}.to`, code: 'reference_missing_to', message: 'References need "to": [{ "type": "<document type>" }]', hint: targetHint(ctx.documentTypes) }]
    const out = [...checkTargets(f.to, `${ctx.path}.to`, ctx.documentTypes), ...checkSettings(f, ctx.path, { filter: 'string', filterParams: 'object', leafOnly: 'boolean', allowCreate: 'boolean' })]
    // 0.17: term pickers. leafOnly / allowCreate apply to references to one taxonomy (a document type with `taxonomy`).
    const tax = f.to.length === 1 ? ctx.taxonomies.get(f.to[0]?.type) : undefined
    for (const k of ['leafOnly', 'allowCreate'] as const) {
      if (f.options?.[k] === undefined) continue
      if (!tax) out.push({ path: `${ctx.path}.options.${k}`, message: `${k} applies to a reference to one taxonomy (a document type with "taxonomy")` })
      else if (k === 'leafOnly' && f.options.leafOnly && !tax.taxonomy?.hierarchical) out.push({ path: `${ctx.path}.options.leafOnly`, message: `leafOnly needs a hierarchical taxonomy; "${tax.name}" is flat` })
    }
    return out
  },
  validate: (value, f, ctx) => (ctx.reference(f, value) ? [] : [STOP]),
  // 0.44 (TES-423): `{ _type: "reference" }` without `_ref` (a cleared picker) is an empty value, not a shape error.
  isEmpty: (v) => isObj(v) && (v._ref === undefined || v._ref === ''),
  normalize: normalizeReference,
  tsType: refTs,
  agentHint: (f) => `{"_type":"reference","_ref":"<id of a ${targets(f).join(' or ') || 'document'}>"}; a plain id string is accepted${f.taxonomy ? ' (for a taxonomy: a term id, slug or code)' : ''}`,
  describe: (f) => `${f.taxonomy ? 'term' : 'ref'}→${targets(f).join('|')}${f.leafOnly ? '(leaf)' : ''}`,
  groq: 'Dereference with ->, e.g. author->{name}.',
  optionsSchema: { type: 'object', properties: { filter: { type: 'string', title: 'GROQ-lite filter for the picker' }, filterParams: { type: 'object' },
    leafOnly: { type: 'boolean', title: 'Taxonomy: only terms without children' }, allowCreate: { type: 'boolean', title: 'Taxonomy: editors may create a missing term' } } },
  fieldKeys: { to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] } }, weak: { type: 'boolean' } },
})

const userRef = (v: unknown): unknown => {
  if (typeof v === 'string' && v.trim()) return { _type: 'userRef', id: v.trim() }
  if (isObj(v)) {
    if (typeof v.id !== 'string' && typeof v._ref === 'string') { v.id = v._ref; delete v._ref }
    v._type = 'userRef'
  }
  return v
}

export const userType = defineFieldType({
  name: 'user', title: 'User', category: 'relational',
  description: 'A project member { _type: "userRef", id } (an array with `multiple`). options.roles limits the picker. Values only carry the id; they are never resolved for anonymous readers.',
  checkDef: (f, ctx) => [...checkSettings(f, ctx.path, { roles: 'string[]', multiple: 'boolean' }), ...checkCounts(f, ctx.path)],
  validate(value, f, ctx) {
    const multiple = !!setting(f, 'multiple')
    if (multiple && !Array.isArray(value)) return [ctx.mismatch('array of {"_type":"userRef","id"}', value)]
    const items = multiple ? (value as unknown[]) : [value]
    const roles = setting<string[]>(f, 'roles')
    const out: FieldIssue[] = []
    items.forEach((el, i) => {
      const at = multiple ? `[${i}]` : undefined
      if (!isObj(el) || typeof el.id !== 'string' || !el.id) { out.push({ code: 'type_mismatch', level: 'error', at, stop: !multiple, message: 'Expected {"_type":"userRef","id":"<user id>"}', received: el }); return }
      const m = ctx.member(el.id)
      if (m === undefined) out.push({ code: 'user_missing', level: 'warning', at, received: el.id, message: `User "${el.id}" is not a member of this project`, hint: 'Pick a project member (GET /v1/projects/<id>/members)' })
      else if (m && roles?.length && !roles.includes(m.role)) out.push({ code: 'user_role_not_allowed', level: 'warning', at, received: m.role, message: `User "${el.id}" has role "${m.role}"; allowed: ${roles.join(', ')}` })
    })
    return out
  },
  normalize(v, f) {
    if (setting(f, 'multiple')) return Array.isArray(v) ? v.map(userRef) : typeof v === 'string' || isObj(v) ? [userRef(v)] : v
    return Array.isArray(v) && v.length === 1 ? userRef(v[0]) : userRef(v)
  },
  tsType: (f) => (setting(f, 'multiple') ? 'Array<SepareUserRef & { _key: string }>' : 'SepareUserRef'),
  agentHint: (f) => (setting(f, 'multiple') ? '[{"_type":"userRef","id":"<user id>"}]; plain user id strings are accepted' : '{"_type":"userRef","id":"<user id>"}; a plain user id string is accepted'),
  describe: (f) => `user${setting(f, 'multiple') ? '[]' : ''}`,
  groq: 'Values hold only the user id (no -> dereference); resolve names in your app if needed.',
  optionsSchema: { type: 'object', properties: { roles: { type: 'array', items: { type: 'string' }, title: 'Only members with these roles' } } },
  fieldKeys: { multiple: { type: 'boolean' }, min: { type: 'integer', minimum: 0 }, max: { type: 'integer', minimum: 0 } },
})

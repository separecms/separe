// 2026-11-22: add a block or section type to an array field ("Add to field …"). A plugin's `schemaTypes` (or a
// project's own reusable object type) only appears in the editor once a field lists it in `of`; the schema stays the
// project's decision, so this is an ordinary, reviewable schema change: one member `{ type }` appended to one array
// field of one type, with a dry run. The Studio's plugin page, the HTTP route
// POST /v1/projects/:pid/schema/types/:name/members and the MCP tool add_field_member all use it.
import type { FieldDef, MemberDef, SchemaDefinition, TypeDef } from './types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'

/** An array field of a type that accepts object members, by its dot path through inline object fields. */
export interface ArrayFieldRef {
  /** The type that owns the field (a document type or a reusable object type). */
  type: string
  /** Dot path through inline object fields, e.g. `sections` or `hero.links`. */
  field: string
  title: string
  /** A Portable Text field (it has a `block` member): the new type becomes a block between paragraphs. */
  richText: boolean
  /** The member names (`_type` values) the field accepts now. */
  members: string[]
}

const memberName = (m: MemberDef) => m.name ?? m.type
const humanize = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
const PRIMITIVES = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email'])

/** Every array field (at any depth of inline objects) of the project's own types that holds objects. */
export function arrayFields(def: SchemaDefinition): ArrayFieldRef[] {
  const out: ArrayFieldRef[] = []
  const walk = (owner: TypeDef, fields: FieldDef[] | undefined, prefix: string, titles: string[], depth: number) => {
    if (!Array.isArray(fields) || depth > 4) return
    for (const f of fields) {
      if (!isObj(f) || typeof f.name !== 'string') continue
      const path = prefix ? `${prefix}.${f.name}` : f.name
      const title = [...titles, f.title ?? humanize(f.name)]
      if (f.type === 'array' && Array.isArray(f.of) && f.of.length && !f.of.every((m) => PRIMITIVES.has(m?.type))) {
        out.push({ type: owner.name, field: path, title: title.join(' › '), richText: f.of.some((m) => m?.type === 'block'), members: f.of.map(memberName) })
      }
      if (f.type === 'object') walk(owner, f.fields, path, title, depth + 1)
    }
  }
  for (const t of def.types) if (isObj(t) && !t.plugin && !t.taxonomy) walk(t, t.fields, '', [], 0)
  return out
}

/** The array fields that list a member type now (`page.sections`, `post.body`). */
export function memberUsages(def: SchemaDefinition, member: string): ArrayFieldRef[] {
  return arrayFields(def).filter((a) => a.members.includes(member))
}

/** Locate a field by dot path through inline object fields. */
function fieldAt(fields: FieldDef[], path: string): FieldDef | undefined {
  let list: FieldDef[] | undefined = fields
  let found: FieldDef | undefined
  for (const part of path.split('.')) {
    found = (list ?? []).find((f) => f?.name === part)
    if (!found) return undefined
    list = found.type === 'object' ? found.fields : undefined
  }
  return found
}

export interface AddMemberPlan {
  /** The type with the new member, as it will be stored. */
  definition: TypeDef
  type: string
  field: string
  member: string
  /** The plugin that provides the member type, or null for the project's own type. */
  plugin: string | null
  richText: boolean
  /** The field listed the type already: nothing changes. */
  already: boolean
}

/**
 * Plan adding `{ type: member }` to the array field `field` of `type`. `def` is the merged schema (the project's types
 * and the plugin types of the project). Throws 404/400/409 with a hint naming the candidates.
 */
export function planAddMember(def: SchemaDefinition, input: { type?: unknown; field?: unknown; member?: unknown }): AddMemberPlan {
  const typeName = typeof input.type === 'string' ? input.type : ''
  const fieldPath = typeof input.field === 'string' ? input.field.trim() : ''
  const memberType = typeof input.member === 'string' ? input.member : ''
  const candidates = arrayFields(def)
  const list = (xs: ArrayFieldRef[]) => xs.slice(0, 12).map((a) => `${a.type}.${a.field}`).join(', ') || 'none'
  if (!memberType) throw new SepareError(400, 'bad_request', 'member is required: the name of the block or section type to add', { hint: 'For example { "field": "sections", "member": "pricingTable" }; get_schema lists the object types, plugin types are marked "plugin"' })
  const m = def.types.find((t) => t.name === memberType)
  if (!m || m.type !== 'object') {
    const objects = def.types.filter((t) => t.type === 'object').map((t) => t.name)
    throw new SepareError(404, 'not_found', `There is no object type "${memberType}" to add`, { details: { member: memberType },
      hint: `Only object types can be added as a block or section. Object types here: ${objects.slice(0, 20).join(', ') || 'none'}. A plugin's types exist only while the plugin is on in the project` })
  }
  const t = def.types.find((x) => x.name === typeName)
  if (!t) throw new SepareError(404, 'not_found', `Type "${typeName}" not found`, { details: { type: typeName }, hint: `Array fields that can take "${memberType}": ${list(candidates)}` })
  if (t.plugin) throw new SepareError(409, 'plugin_type', `Type "${typeName}" is provided by the plugin "${t.plugin}" and cannot be edited`, { hint: `Add "${memberType}" to a field of one of the project's own types: ${list(candidates)}` })
  if (!fieldPath) throw new SepareError(400, 'bad_request', 'field is required: the array field to add the type to', { hint: `Array fields of ${typeName}: ${list(candidates.filter((a) => a.type === typeName))}` })
  const f = fieldAt(t.fields ?? [], fieldPath)
  if (!f) throw new SepareError(404, 'not_found', `${typeName} has no field "${fieldPath}"`, { details: { type: typeName, field: fieldPath }, hint: `Array fields of ${typeName}: ${list(candidates.filter((a) => a.type === typeName))}. A nested field is a dot path, e.g. "hero.links"` })
  const ref = candidates.find((a) => a.type === typeName && a.field === fieldPath)
  if (f.type !== 'array' || !ref) {
    throw new SepareError(400, 'field_not_array', `${typeName}.${fieldPath} is ${f.type === 'array' ? 'a list of plain values' : `a ${f.type} field`}, not a list of blocks or sections`, {
      details: { type: typeName, field: fieldPath, fieldType: f.type },
      hint: `Pick an array field that holds objects, e.g. a page builder or a rich-text field: ${list(candidates.filter((a) => a.type === typeName)) === 'none' ? list(candidates) : list(candidates.filter((a) => a.type === typeName))}`,
    })
  }
  // An inline member with that name is another type that shares the `_type` value: not the named type.
  const clash = (f.of ?? []).find((m) => memberName(m) === memberType && m.type !== memberType)
  if (clash) {
    throw new SepareError(409, 'member_name_conflict', `${typeName}.${fieldPath} has an inline member named "${memberType}" (a ${clash.type}), not the type ${memberType}`, {
      details: { type: typeName, field: fieldPath, member: memberType, inlineType: clash.type },
      hint: `Items of both would store _type "${memberType}". Rename the inline member (its "name") first, with rename_field or in code, then add ${memberType}; or keep the inline member and use it instead`,
    })
  }
  if (memberType === typeName) throw new SepareError(400, 'bad_request', `A type cannot list itself ("${memberType}" in ${typeName}.${fieldPath})`, { hint: 'Add it to a field of another type' })
  const plugin = (m as { plugin?: string }).plugin ?? null
  if (ref.members.includes(memberType)) return { definition: t, type: typeName, field: fieldPath, member: memberType, plugin, richText: ref.richText, already: true }
  const definition = structuredClone(stripPlugin(t))
  const target = fieldAt(definition.fields, fieldPath)!
  target.of = [...(target.of ?? []), { type: memberType }]
  return { definition, type: typeName, field: fieldPath, member: memberType, plugin, richText: ref.richText, already: false }
}

const stripPlugin = (t: TypeDef): TypeDef => { const { plugin: _p, ...rest } = t as TypeDef & { plugin?: string }; return rest as TypeDef }

/** The `defineArrayMember` line to add in code, for schemas owned by the repository. */
export function memberCodeHint(plan: Pick<AddMemberPlan, 'type' | 'field' | 'member'>): string {
  return `In the ${plan.type} type of separe.config.ts, add defineArrayMember({ type: '${plan.member}' }) to the "of" list of the field ${plan.field}, then run separe schema diff and separe schema deploy`
}

interface SchemasLike {
  get(projectId: string): { def: SchemaDefinition; version: number }
  owner(projectId: string): 'code' | 'live'
  upsertType(projectId: string, type: TypeDef, opts: { author: string; dryRun?: boolean; ifVersion?: number }): object
}

/**
 * Add the member and save (or only report, `dryRun`). While the repository owns the schema (owner "code") a dry run
 * still answers with the plan and the line to add in code; the write itself answers 409 schema_managed_in_code.
 */
export function addFieldMember(app: { schemas: SchemasLike }, projectId: string, input: { type?: unknown; field?: unknown; member?: unknown }, opts: { author: string; dryRun?: boolean; ifVersion?: number }) {
  const s = app.schemas.get(projectId)
  const plan = planAddMember(s.def, input)
  const owner = app.schemas.owner(projectId)
  const base = { type: plan.type, field: plan.field, member: plan.member, plugin: plan.plugin, richText: plan.richText, already: plan.already, owner, dryRun: !!opts.dryRun }
  // 0.121: no `definition` in the answer (a page type is tens of KB); get_schema { type } shows the type.
  if (plan.already) return { ...base, saved: false, changes: [], version: s.version, note: `${plan.type}.${plan.field} already lists ${plan.member}` }
  if (owner === 'code') {
    const code = memberCodeHint(plan)
    if (opts.dryRun) return { ...base, saved: false, changes: [{ kind: 'member_type_added', path: `${plan.type}.${plan.field}[${plan.member}]`, breaking: false }], version: s.version, code }
    throw new SepareError(409, 'schema_managed_in_code', `The schema of project "${projectId}" is managed in code`, { details: { ...base, code },
      hint: `${code}. A project without a repository can be taken over by an admin first (set_schema_owner "live")` })
  }
  // ifVersion (TES-480): upsertType refuses with 409 schema_type_changed when the type changed since that version.
  const r = app.schemas.upsertType(projectId, plan.definition, { author: opts.author, dryRun: opts.dryRun, ...(opts.ifVersion !== undefined ? { ifVersion: opts.ifVersion } : {}) })
  return { ...r, ...base }
}

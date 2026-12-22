// Classifies the changes of one schema type and its fields as safe or breaking (internal/ARCHITECTURE.md §5.3); the
// schema-wide part (types added and removed, the expansion of built-in fields) is ./diff.ts.
// TES-758: Studio-safe (types, JSON helpers and the page builder's member metadata only), so the type builder counts
// its unsaved changes with the same rules the save review lists them with (@separecms/type-editor changeCount).
import type { FieldDef, MemberDef, TypeDef } from './types.ts'
import { diffMemberMeta } from './pagebuilder.ts'
import { stableStringify } from '../lib/json.ts'
import { isRequired, plainRules } from './rules.ts' // TES-750
import { isPrivateField } from './groups.ts' // TES-858

export interface SchemaChange { kind: string; path: string; breaking: boolean }

const ruleList = plainRules
// WS-A: plugin validator rules ({ plugin: "<name>.<fn>" }).
const pluginRules = (f: FieldDef | MemberDef) => {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).filter((r) => 'plugin' in r) as { plugin: string; level?: string }[]
}
const num = (f: FieldDef | MemberDef, k: 'min' | 'max') => {
  const vals = ruleList(f).filter((r) => (r.level ?? 'error') === 'error' && r[k] !== undefined).map((r) => Number(r[k]))
  return vals.length ? (k === 'min' ? Math.max(...vals) : Math.min(...vals)) : undefined
}
const listValues = (f: FieldDef | MemberDef) =>
  ((f.options?.list as (string | { value: string })[] | undefined) ?? []).map((o) => (typeof o === 'string' ? o : o.value))

export interface DiffTypeOptions {
  /** The types as written, before the expansion (taxonomy and page tree settings are read there). Default: the types compared. */
  as?: { old: TypeDef; next: TypeDef }
  /** The featured image and corrections fields of a type (src/schema/featured.ts, corrections.ts); without them those changes are not told apart. */
  featuredImageField?: (t: TypeDef) => string | null
  correctionsField?: (t: TypeDef) => string | null
}

/** The changes from `old` to `t` (one type with the same name), appended to `changes`. */
export function diffType(old: TypeDef, t: TypeDef, changes: SchemaChange[], o: DiffTypeOptions = {}): SchemaChange[] {
  const name = t.name
  if (old.type !== t.type) changes.push({ kind: 'type_kind_changed', path: name, breaking: true })
  const ok = o.as?.old ?? old, nk = o.as?.next ?? t
  if (!!ok.taxonomy !== !!nk.taxonomy) {
    // A document type becomes (or stops being) a taxonomy: the built-in field changes below carry the real impact.
    changes.push({ kind: nk.taxonomy ? 'taxonomy_enabled' : 'taxonomy_disabled', path: name, breaking: false })
  }
  if (old.taxonomy && t.taxonomy) {
    if (old.taxonomy.hierarchical !== t.taxonomy.hierarchical) changes.push({ kind: t.taxonomy.hierarchical ? 'hierarchy_enabled' : 'hierarchy_disabled', path: name, breaking: false })
    const om = old.taxonomy.maxDepth ?? Infinity, nm = t.taxonomy.maxDepth ?? Infinity
    if (nm < om) changes.push({ kind: 'max_depth_tightened', path: name, breaking: true })
    else if (nm > om) changes.push({ kind: 'max_depth_relaxed', path: name, breaking: false })
  }
  // 0.37 (K1): page trees. The built-in parent/order field changes below carry the stored-data impact.
  if (!!ok.tree !== !!nk.tree) changes.push({ kind: nk.tree ? 'tree_enabled' : 'tree_disabled', path: name, breaking: false })
  if (old.tree && t.tree) {
    const om = old.tree.maxDepth ?? Infinity, nm = t.tree.maxDepth ?? Infinity
    if (nm < om) changes.push({ kind: 'tree_max_depth_tightened', path: name, breaking: true })
    else if (nm > om) changes.push({ kind: 'tree_max_depth_relaxed', path: name, breaking: false })
  }
  // 0.43 (TES-413): the featured image (expanded: { field }). A built-in field added or removed shows as field_added / field_removed below.
  const of = o.featuredImageField?.(old) ?? null, nf = o.featuredImageField?.(t) ?? null
  if (of !== nf) changes.push({ kind: !of ? 'featured_image_enabled' : !nf ? 'featured_image_disabled' : 'featured_image_changed', path: name, breaking: false })
  // TES-567: the corrections log (expanded: { field }). Its built-in field shows as field_added / field_removed below.
  const oc = o.correctionsField?.(old) ?? null, nc = o.correctionsField?.(t) ?? null
  if (oc !== nc) changes.push({ kind: !oc ? 'corrections_enabled' : !nc ? 'corrections_disabled' : 'corrections_changed', path: name, breaking: false })
  // 0.54 (TES-443): the editor option (expanded: defaults resolved). Its built-in fields show as field_added / field_removed below.
  if (stableStringify(old.editor ?? null) !== stableStringify(t.editor ?? null)) changes.push({ kind: !old.editor ? 'editor_enabled' : !t.editor ? 'editor_disabled' : 'editor_changed', path: name, breaking: false })
  if (!old.singleton && t.singleton) changes.push({ kind: 'singleton_enabled', path: name, breaking: true })
  // TES-686: back to a collection. The one document stays and more can be added, so nothing breaks; without this
  // change kind a save or a deploy that only removes `singleton` found no changes and saved nothing.
  if (old.singleton && !t.singleton) changes.push({ kind: 'singleton_disabled', path: name, breaking: false })
  // WS-I: visibility and form settings change exposure, not stored data, so they are never breaking.
  // TES-455: per-document visibility on or off too (documents keep their `_visibility`; off, the type's visibility applies again).
  if ((old.visibility ?? 'public') !== (t.visibility ?? 'public') || (old.perDocumentVisibility === true) !== (t.perDocumentVisibility === true)) changes.push({ kind: 'visibility_changed', path: name, breaking: false })
  // TES-299: key order is not a change (schema pull writes sorted keys).
  if (stableStringify(old.form ?? null) !== stableStringify(t.form ?? null)) changes.push({ kind: 'form_changed', path: name, breaking: false })
  // WS-G (0.15): a renamed form (defineForm title) or a new icon/preview must deploy too.
  // 0.44 (TES-414): type options (dates, schedule, and plugin keys such as og or aiAssist) must deploy too.
  // TES-684: locking or unlocking a type in the schema changes who may write its documents, not stored data.
  const locked = (x: TypeDef) => (x.options as { locked?: unknown } | undefined)?.locked === true
  if (locked(old) !== locked(t)) changes.push({ kind: locked(t) ? 'type_locked' : 'type_unlocked', path: name, breaking: false })
  if (stableStringify(old.options ?? null) !== stableStringify(t.options ?? null)) changes.push({ kind: 'type_options_changed', path: name, breaking: false })
  const meta = (x: TypeDef) => stableStringify([x.title ?? null, x.description ?? null, x.icon ?? null, x.preview ?? null, x.presets ?? null, x.orderings ?? null, x.groups ?? null, x.fieldsets ?? null,
    // TES-720: without these a deploy that only changes one of them found no changes and saved nothing.
    x.ai ?? null, x.translationSync ?? null, x.profile ?? null, x.palette ?? null])
  if (meta(old) !== meta(t)) changes.push({ kind: 'type_metadata_changed', path: name, breaking: false })
  // WS-C: per-site singletons change ids; site scoping / document i18n add required system fields.
  if (old.singleton && t.singleton && old.singleton !== t.singleton) changes.push({ kind: 'singleton_mode_changed', path: name, breaking: true })
  if (!!old.siteScoped !== !!t.siteScoped) changes.push({ kind: t.siteScoped ? 'site_scoped_enabled' : 'site_scoped_disabled', path: name, breaking: !!t.siteScoped })
  if ((old.i18n ?? 'field') !== (t.i18n ?? 'field')) changes.push({ kind: t.i18n === 'document' ? 'document_i18n_enabled' : 'document_i18n_disabled', path: name, breaking: t.i18n === 'document' })
  diffFields(old.fields, t.fields, name, changes)
  // TES-858: a field made private or public (its own visibility, or its group's or fieldset's) changes who reads it.
  if (t.type === 'document' && Array.isArray(old.fields) && Array.isArray(t.fields)) {
    const was = new Map(old.fields.map((f) => [f.name, isPrivateField(old, f)]))
    for (const f of t.fields) if (was.has(f.name) && was.get(f.name) !== isPrivateField(t, f)) changes.push({ kind: isPrivateField(t, f) ? 'field_made_private' : 'field_made_public', path: `${name}.${f.name}`, breaking: false })
  }
  if (stableStringify(old.validation ?? []) !== stableStringify(t.validation ?? [])) {
    changes.push({ kind: 'custom_rules_changed', path: name, breaking: (t.validation ?? []).length > 0 })
  }
  return changes
}

const COMPUTED = new Set(['rollup', 'formula'])

export function diffFields(prev: FieldDef[], next: FieldDef[], path: string, changes: SchemaChange[]) {
  // TES-482: computed inverse fields store nothing; the `inverse` of their reference field is compared instead (diffField).
  const prevMap = new Map(prev.filter((f) => f.type !== 'inverse').map((f) => [f.name, f]))
  const nextMap = new Map(next.filter((f) => f.type !== 'inverse').map((f) => [f.name, f]))
  for (const [name] of prevMap) if (!nextMap.has(name)) changes.push({ kind: 'field_removed', path: `${path}.${name}`, breaking: false })
  for (const [name, f] of nextMap) {
    const p = `${path}.${name}`
    const old = prevMap.get(name)
    if (!old) {
      changes.push({ kind: isRequired(f) ? 'field_required_added' : 'field_added', path: p, breaking: isRequired(f) })
      continue
    }
    diffField(old, f, p, changes)
  }
  // TES-730: the same fields in another order are a change too (the form shows them in that order); without it a
  // reorder alone saved nothing ("No changes").
  const order = (list: FieldDef[], other: Map<string, FieldDef>) => list.filter((f) => f.type !== 'inverse' && other.has(f.name)).map((f) => f.name).join()
  if (order(prev, nextMap) !== order(next, prevMap)) changes.push({ kind: 'fields_reordered', path, breaking: false })
}

function diffField(old: FieldDef | MemberDef, f: FieldDef | MemberDef, p: string, changes: SchemaChange[]) {
  // TES-482 (N2): to or from a rollup or a formula: nothing stored is checked differently (computed fields store nothing).
  if (old.type !== f.type) { changes.push({ kind: 'field_type_changed', path: p, breaking: !COMPUTED.has(old.type) && !COMPUTED.has(f.type) }); return }
  // WS-H: leafOnly lives on the reference (single terms field, or the member of a multiple one).
  if (f.type === 'reference' && f.taxonomy) {
    if (!old.leafOnly && f.leafOnly) changes.push({ kind: 'leaf_only_enabled', path: p, breaking: true })
    if (old.leafOnly && !f.leafOnly) changes.push({ kind: 'leaf_only_disabled', path: p, breaking: false })
  }
  if (!!old.localized !== !!f.localized) changes.push({ kind: 'localized_toggled', path: p, breaking: false })
  // TES-482: a two-way relation shown, hidden or renamed on the target types. Never breaking: nothing is stored there.
  const oi = old.inverse?.name, ni = f.inverse?.name
  if (oi !== ni) changes.push({ kind: !oi ? 'inverse_added' : !ni ? 'inverse_removed' : 'inverse_renamed', path: p, breaking: false })
  if (!isRequired(old) && isRequired(f)) changes.push({ kind: 'field_required_added', path: p, breaking: true })
  if (isRequired(old) && !isRequired(f)) changes.push({ kind: 'field_required_removed', path: p, breaking: false })
  const [omin, nmin, omax, nmax] = [num(old, 'min'), num(f, 'min'), num(old, 'max'), num(f, 'max')]
  if (nmin !== undefined && (omin === undefined || nmin > omin)) changes.push({ kind: 'min_tightened', path: p, breaking: true })
  if (nmax !== undefined && (omax === undefined || nmax < omax)) changes.push({ kind: 'max_tightened', path: p, breaking: true })
  const oldRegex = ruleList(old).map((r) => r.regex).filter(Boolean).join()
  const newRegex = ruleList(f).map((r) => r.regex).filter(Boolean).join()
  if (newRegex && newRegex !== oldRegex) changes.push({ kind: 'regex_changed', path: p, breaking: true })
  if (!ruleList(old).some((r) => r.unique) && ruleList(f).some((r) => r.unique)) changes.push({ kind: 'unique_added', path: p, breaking: true })
  const ol = listValues(old), nl = listValues(f)
  if (nl.length && (ol.length === 0 || ol.some((v) => !nl.includes(v)))) changes.push({ kind: 'list_options_removed', path: p, breaking: true })
  else if (nl.length > ol.length) changes.push({ kind: 'list_options_added', path: p, breaking: false })
  const ot = (old.to ?? []).map((t) => t.type), nt = (f.to ?? []).map((t) => t.type)
  if (ot.some((t) => !nt.includes(t))) changes.push({ kind: 'reference_target_removed', path: p, breaking: true })
  else if (nt.length > ot.length) changes.push({ kind: 'reference_target_added', path: p, breaking: false })
  const op = stableStringify(pluginRules(old)), np = stableStringify(pluginRules(f))
  if (op !== np) changes.push({ kind: 'plugin_rules_changed', path: p, breaking: pluginRules(f).some((r) => (r.level ?? 'error') === 'error') })
  if (old.fields || f.fields) diffFields(old.fields ?? [], f.fields ?? [], p, changes)
  if (old.of || f.of) {
    const om = new Map((old.of ?? []).map((m) => [m.name ?? m.type, m]))
    const nm = new Map((f.of ?? []).map((m) => [m.name ?? m.type, m]))
    for (const [n] of om) if (!nm.has(n)) changes.push({ kind: 'member_type_removed', path: `${p}[${n}]`, breaking: true })
    for (const [n, m] of nm) {
      const o = om.get(n)
      if (!o) changes.push({ kind: 'member_type_added', path: `${p}[${n}]`, breaking: false })
      else {
        diffField(o, m, `${p}[${n}]`, changes)
        changes.push(...diffMemberMeta(o, m, `${p}[${n}]`)) // WS-G: previews / presets
      }
    }
  }
  if (old.title !== f.title || old.description !== f.description) changes.push({ kind: 'metadata_changed', path: p, breaking: false })
  // 0.17 (WS-E): any other setting of the field itself (options, initialValue, hidden, readOnly, group, fieldset, width,
  // conditions …) is a change too, so `separe schema deploy` applies it instead of reporting "No changes".
  if (!changes.some((c) => c.path === p) && stableStringify(ownSettings(old)) !== stableStringify(ownSettings(f))) changes.push({ kind: 'field_settings_changed', path: p, breaking: false })
}

/** A field without its nested fields and members (those are compared one by one). */
const ownSettings = (f: FieldDef | MemberDef) => {
  const { fields: _fields, of: _of, ...rest } = f as FieldDef & { of?: unknown }
  return rest
}


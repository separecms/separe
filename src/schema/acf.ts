// WS-L: convert Advanced Custom Fields (WordPress) field groups to Sanity-style types (0.17: CLI only,
// `separe migration import-acf <export.json> --out schema.ts`, which you then deploy). Pure: no I/O.
// Location rules become types (post_type → document type, options_page → singleton, taxonomy → a document type with
// the taxonomy option, block → object type); every field type maps to a Sanity type (docs/guides/migrating/wordpress.md has the table) and
// anything that has no equivalent is listed in the report instead of being dropped silently.
import type { FieldDef, Fieldset, SchemaDefinition, TypeDef } from './types.ts'
import { negateCondition, type Condition, type ConditionRule } from './fields/shared/conditions.ts'
import { phpDateFormatToPattern } from './fields/shared/dateformat.ts' // TES-232
import { FIELD_NAME } from '../lib/names.ts'
import { humanize } from './builtins.ts' // TES-472: the same function, one copy

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

interface AcfIssue { path: string; setting: string; value?: unknown; note: string }
interface AcfReport {
  groups: number
  fields: number
  types: { name: string; kind: TypeDef['type']; singleton?: boolean; from: string[] }[]
  /** ACF type → Separe type with counts, e.g. { "repeater": { "to": "array of objects", "count": 2 } }. */
  mapped: Record<string, { to: string; count: number }>
  unsupported: AcfIssue[]
  renamed: { path: string; from: string; to: string }[]
}
interface AcfImport { schema: SchemaDefinition; report: AcfReport }

/** ACF field type → Separe field type (the mapping table, also used by the docs and the report). */
export const ACF_TYPE_MAP: Record<string, string> = {
  text: 'string', textarea: 'text', number: 'number', range: 'range', email: 'email', url: 'url', password: 'string',
  image: 'image', file: 'file', wysiwyg: 'array of blocks', oembed: 'embed', gallery: 'gallery',
  select: 'string (list)', checkbox: 'array of strings (list)', radio: 'string (list, radio)', button_group: 'string (list, radio)', true_false: 'boolean',
  link: 'link', post_object: 'reference', page_link: 'link', relationship: 'array of references', taxonomy: 'reference to a taxonomy', user: 'user',
  google_map: 'geopoint', date_picker: 'date', date_time_picker: 'datetime', time_picker: 'time', color_picker: 'color',
  message: 'message', accordion: '(fieldset)', tab: '(group tab)', group: 'object', repeater: 'array of objects', flexible_content: 'array of named objects', clone: 'object type',
}

const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
  pdf: 'application/pdf', zip: 'application/zip', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mp4: 'video/mp4', mp3: 'audio/mpeg', csv: 'text/csv', txt: 'text/plain',
}
const WIDTHS: [number, string][] = [[25, '1/4'], [33, '1/3'], [50, '1/2'], [66, '2/3'], [75, '3/4'], [100, 'full']]
const LOCATION_IGNORED = new Set(['page_template', 'page_type', 'page_parent', 'page', 'post', 'post_template', 'post_status', 'post_format', 'post_category', 'post_taxonomy',
  'current_user', 'current_user_role', 'user_form', 'user_role', 'attachment', 'comment', 'widget', 'nav_menu', 'nav_menu_item'])

const camel = (s: string) => s.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^[^a-zA-Z]+/, '')
const typeName = (s: string) => {
  const words = String(s).split(/[^a-zA-Z0-9]+/).filter(Boolean)
  let n = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1))).join('').replace(/^[^a-z]+/, '').slice(0, 64)
  if (!n) n = 'acfType'
  if (n.startsWith('separe')) n = `acf${n.replace(/^./, (c) => c.toUpperCase())}`.slice(0, 64)
  return n
}
const truthy = (v: unknown) => v === 1 || v === '1' || v === true
const nonEmpty = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)
const asNumber = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [])

function widthOf(w: unknown): string | undefined {
  const n = asNumber(w)
  if (!n) return undefined
  return WIDTHS.reduce((best, cur) => (Math.abs(cur[0] - n) < Math.abs(best[0] - n) ? cur : best))[1]
}

function choicesOf(raw: unknown): { value: string; title?: string }[] {
  if (Array.isArray(raw)) return raw.map((v) => ({ value: String(v) }))
  if (!isRec(raw)) return []
  return Object.entries(raw).map(([value, title]) => (String(title) === value ? { value } : { value, title: String(title) }))
}

function mimes(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  return raw.split(',').map((e) => e.trim().replace(/^\./, '').toLowerCase()).filter(Boolean).map((e) => EXT_MIME[e] ?? (e.includes('/') ? e : `application/${e}`)).join(',')
}

interface KeyInfo { name: string; list: object; topLevel: boolean; acfType: string }

class Importer {
  report: AcfReport = { groups: 0, fields: 0, types: [], mapped: {}, unsupported: [], renamed: [] }
  types = new Map<string, TypeDef & { _from: string[]; _groups?: string[] }>()
  keys = new Map<string, KeyInfo>()
  groupsByKey = new Map<string, Rec>()
  groupTypeName = new Map<string, string>()
  pendingConditions: { field: FieldDef; acf: Rec; list: object; path: string }[] = []
  taxonomies = new Set<string>()

  issue(path: string, setting: string, note: string, value?: unknown) { this.report.unsupported.push({ path, setting, note, ...(value !== undefined ? { value } : {}) }) }
  mapped(from: string, to: string) { const m = (this.report.mapped[from] ??= { to, count: 0 }); m.count++ }

  type(name: string, kind: TypeDef["type"], from: string, extra: Partial<TypeDef> = {}): TypeDef & { _from: string[]; _groups?: string[] } {
    let t = this.types.get(name)
    if (!t) { t = { name, type: kind, fields: [], _from: [], ...extra }; this.types.set(name, t) }
    if (!t._from.includes(from)) t._from.push(from)
    return t
  }

  run(input: unknown): AcfImport {
    const groups = (Array.isArray(input) ? input : isRec(input) && Array.isArray(input.field_groups) ? input.field_groups : isRec(input) && Array.isArray(input.fieldGroups) ? input.fieldGroups : isRec(input) ? [input] : [])
      .filter((g): g is Rec => isRec(g) && Array.isArray(g.fields))
    for (const g of groups) if (typeof g.key === 'string') this.groupsByKey.set(g.key, g)
    for (const g of groups) {
      if (g.active === false || g.active === 0) this.issue(`group "${g.title}"`, 'active', 'Inactive in ACF; imported anyway', g.active)
      this.group(g)
    }
    this.report.groups = groups.length
    this.resolveConditions()
    const types: TypeDef[] = [...this.types.values()].sort((a, b) => order(a) - order(b)).map(({ _from, _groups, ...t }) => {
      this.report.types.push({ name: t.name, kind: t.type, ...(t.singleton ? { singleton: true } : {}), from: _from })
      if (t.groups?.length && !t.groups.some((x) => x.default)) t.groups[0].default = true
      return t
    })
    return { schema: { types }, report: this.report }
  }

  /** Which types a field group's location rules point at. */
  targets(g: Rec): { name: string; kind: TypeDef['type']; singleton?: boolean; taxonomy?: boolean }[] {
    const out: { name: string; kind: TypeDef['type']; singleton?: boolean; taxonomy?: boolean }[] = []
    const rules = (Array.isArray(g.location) ? g.location : []).flat().filter(isRec)
    for (const r of rules) {
      const param = String(r.param), value = String(r.value), op = String(r.operator ?? '==')
      const path = `group "${g.title}"`
      if (op !== '==') { this.issue(path, `location ${param} ${op} ${value}`, 'Only "==" location rules map to types'); continue }
      if (param === 'post_type') out.push({ name: typeName(value), kind: 'document' })
      else if (param === 'options_page') out.push({ name: typeName(value), kind: 'document', singleton: true })
      else if (param === 'taxonomy') { out.push({ name: typeName(value), kind: 'document', taxonomy: true }); this.taxonomies.add(typeName(value)) }
      else if (param === 'block') out.push({ name: typeName(value.replace(/^acf\//, '')), kind: 'object' })
      else this.issue(path, `location ${param} == ${value}`, LOCATION_IGNORED.has(param) ? 'Conditional location (page template, role, status …) has no equivalent; the fields go to the matching post type or a reusable object type' : 'Unknown location rule')
    }
    const seen = new Set<string>()
    return out.filter((t) => (seen.has(t.name) ? false : (seen.add(t.name), true)))
  }

  /** A reusable object type holding a group's fields (for clones and groups without a type location). */
  groupObjectType(g: Rec): string {
    const known = this.groupTypeName.get(String(g.key))
    if (known) return known
    let name = typeName(String(g.title ?? g.key ?? 'fields'))
    if (this.types.has(name) && this.types.get(name)!.type !== 'object') name = `${name}Fields`
    this.groupTypeName.set(String(g.key), name)
    const t = this.type(name, 'object', String(g.title ?? g.key), { title: String(g.title ?? name) })
    if (!t.fields.length) t.fields = this.fields(g.fields as unknown[], `group "${g.title}"`, t, true)
    return name
  }

  group(g: Rec) {
    const targets = this.targets(g)
    const path = `group "${g.title}"`
    if (!targets.length) {
      const name = this.groupObjectType(g)
      this.issue(path, 'location', `No post type, options page, taxonomy or block location; imported as the reusable object type "${name}" (use it as a field type)`)
      return
    }
    for (const target of targets) {
      const t = this.type(target.name, target.kind, String(g.title), {
        title: target.singleton ? String(g.title) : humanize(target.name), ...(target.singleton ? { singleton: true } : {}),
        ...(target.taxonomy ? { taxonomy: { hierarchical: true } } : {}),
      })
      if (typeof g.description === 'string' && g.description && !t.description) t.description = g.description
      const fields = this.fields(g.fields as unknown[], path, t, true)
      // Several groups on one type: each group becomes a collapsible fieldset.
      const groupsOn = (t._groups ??= [])
      groupsOn.push(String(g.title ?? 'Group'))
      const groupCount = groupsOn.length
      if (groupCount > 1) {
        const taken = new Set((t.fieldsets ?? []).map((x) => x.name))
        const fsLabel = (title: string) => uniqueName(camel(title).replace(/^./, (c) => c.toLowerCase()) || 'group', taken)
        if (groupCount === 2) {
          const first: Fieldset = { name: fsLabel(groupsOn[0]), title: groupsOn[0], collapsible: true }
          taken.add(first.name)
          t.fieldsets = [first, ...(t.fieldsets ?? [])]
          for (const f of t.fields) f.fieldset ??= first.name
        }
        const fs: Fieldset = { name: fsLabel(String(g.title ?? 'group')), title: String(g.title ?? 'Group'), collapsible: true }
        t.fieldsets = [...(t.fieldsets ?? []), fs]
        for (const f of fields) f.fieldset ??= fs.name
      }
      const names = new Set(t.fields.map((f) => f.name))
      for (const f of fields) {
        if (names.has(f.name)) {
          const to = uniqueName(f.name, names)
          this.report.renamed.push({ path: `${path} › ${f.name}`, from: f.name, to })
          f.name = to
        }
        names.add(f.name)
        t.fields.push(f)
      }
    }
  }

  /** A field list with tabs (→ type groups) and accordions (→ fieldsets) folded into the fields that follow them. */
  fields(list: unknown[], path: string, owner: TypeDef | FieldDef, topLevel: boolean): FieldDef[] {
    const out: FieldDef[] = []
    const listId = {}
    let tab: string | undefined
    let fieldset: string | undefined
    const names = new Set<string>()
    for (const raw of list) {
      if (!isRec(raw)) continue
      const acfType = String(raw.type)
      const p = `${path} › ${raw.name || raw.label || raw.key}`
      if (acfType === 'tab') {
        this.mapped('tab', '(group tab)')
        if (!topLevel) { this.issue(p, 'tab', 'Tabs inside groups, repeaters or layouts are ignored (Separe tabs are per type)'); continue }
        const t = owner as TypeDef
        const name = uniqueName(camel(String(raw.label || 'tab')).replace(/^./, (c) => c.toLowerCase()) || 'tab', new Set((t.groups ?? []).map((x) => x.name)))
        t.groups = [...(t.groups ?? []), { name, title: String(raw.label || name) }]
        tab = name
        continue
      }
      if (acfType === 'accordion') {
        this.mapped('accordion', '(fieldset)')
        if (truthy(raw.endpoint)) { fieldset = undefined; continue }
        const sets: Fieldset[] = (owner.fieldsets ??= [])
        const name = uniqueName(camel(String(raw.label || 'section')).replace(/^./, (c) => c.toLowerCase()) || 'section', new Set(sets.map((x) => x.name)))
        sets.push({ name, title: String(raw.label || name), collapsible: true, ...(truthy(raw.open) ? {} : { collapsed: true }) })
        fieldset = name
        continue
      }
      const f = this.field(raw, p)
      if (!f) continue
      if (names.has(f.name)) { const to = uniqueName(f.name, names); this.report.renamed.push({ path: p, from: f.name, to }); f.name = to }
      names.add(f.name)
      if (tab) f.group = tab
      if (fieldset) f.fieldset = fieldset
      if (typeof raw.key === 'string') this.keys.set(raw.key, { name: f.name, list: listId, topLevel, acfType })
      if (isRec(raw) && Array.isArray(raw.conditional_logic) && raw.conditional_logic.length) this.pendingConditions.push({ field: f, acf: raw, list: listId, path: p })
      out.push(f)
    }
    return out
  }

  field(a: Rec, path: string): FieldDef | null {
    this.report.fields++
    const acfType = String(a.type)
    let name = String(a.name ?? '')
    if (!FIELD_NAME.test(name)) {
      const base = (name || String(a.label ?? '')).replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'field'
      const to = (/^[a-zA-Z]/.test(base) ? base : `f${base}`).slice(0, 64)
      this.report.renamed.push({ path, from: name, to })
      name = to
    }
    const f: FieldDef = { name, type: 'string' }
    if (typeof a.label === 'string' && a.label) f.title = a.label
    if (typeof a.instructions === 'string' && a.instructions) f.description = a.instructions
    if (truthy(a.required)) f.validation = { required: true }
    const width = isRec(a.wrapper) ? widthOf(a.wrapper.width) : undefined
    if (width && width !== 'full') f.width = width
    if (typeof a.placeholder === 'string' && a.placeholder) f.placeholder = a.placeholder
    const options: Rec = {}
    const rule = (k: 'min' | 'max', v: unknown) => {
      const n = asNumber(v)
      if (n === undefined) return
      const rules = f.validation === undefined ? [] : Array.isArray(f.validation) ? f.validation : [f.validation]
      f.validation = [...rules, { [k]: n }] as FieldDef['validation']
    }
    const prepend = () => { if (nonEmpty(a.prepend)) options.prepend = String(a.prepend); if (nonEmpty(a.append)) options.append = String(a.append) }
    const def = (v: unknown) => { if (nonEmpty(v)) f.initialValue = v }
    const to = (pt: unknown) => {
      const list = strList(pt).map(typeName)
      for (const n of list) {
        if (this.types.has(n)) continue
        this.type(n, 'document', `${acfType} target`, { title: humanize(n) })
        this.issue(path, 'post_type', `No field group targets "${n}"; created it as a document type without fields`, n)
      }
      return list.map((type) => ({ type }))
    }
    const target = ACF_TYPE_MAP[acfType]
    switch (acfType) {
      case 'text': case 'password':
        f.type = 'string'; rule('max', a.maxlength); prepend(); def(a.default_value)
        if (acfType === 'password') this.issue(path, 'type', 'Password fields are stored as plain text strings in Separe; consider removing it')
        break
      case 'textarea':
        f.type = 'text'; rule('max', a.maxlength); def(a.default_value); if (asNumber(a.rows)) options.rows = asNumber(a.rows)
        break
      case 'number':
        f.type = 'number'; rule('min', a.min); rule('max', a.max); prepend(); if (asNumber(a.step)) options.step = asNumber(a.step); def(asNumber(a.default_value))
        break
      case 'range':
        f.type = 'range'; for (const k of ['min', 'max', 'step']) if (asNumber(a[k]) !== undefined) options[k] = asNumber(a[k]); prepend(); def(asNumber(a.default_value))
        break
      case 'email': f.type = 'email'; def(a.default_value); break
      case 'url': f.type = 'url'; def(a.default_value); break
      case 'image': case 'file':
        f.type = acfType; if (mimes(a.mime_types)) options.accept = mimes(a.mime_types)
        if (acfMaxSize(a.max_size)) options.maxSize = acfMaxSize(a.max_size) // TES-233
        for (const k of ['min_width', 'min_height', 'max_width', 'max_height', 'min_size']) if (nonEmpty(a[k])) this.issue(path, k, 'Image dimension and minimum size limits are not enforced; use a custom rule or plugin validator', a[k])
        break
      case 'gallery': // 0.30 (TES-351): the built-in gallery type (images with alt and caption); min / max count the images
        f.type = 'gallery'
        if (mimes(a.mime_types)) options.accept = mimes(a.mime_types)
        if (acfMaxSize(a.max_size)) options.maxSize = acfMaxSize(a.max_size)
        rule('min', a.min); rule('max', a.max)
        break
      case 'wysiwyg': // Sanity: Portable Text, an array of blocks (plus images when ACF allowed media)
        f.type = 'array'
        f.of = [{ type: 'block', ...(a.toolbar === 'basic' ? { options: { styles: ['normal'] } } : {}) }, ...(a.media_upload === 0 || a.media_upload === false ? [] : [{ type: 'image' }])]
        if (a.tabs && a.tabs !== 'all' && a.tabs !== 'visual') this.issue(path, 'tabs', 'The HTML (text) tab has no equivalent; rich text is Portable Text', a.tabs)
        break
      case 'oembed': f.type = 'embed'; break
      case 'select': case 'checkbox': case 'radio': case 'button_group': {
        // Sanity: a string with options.list (radio or dropdown), or an array of strings with options.list (checkboxes).
        const list = choicesOf(a.choices)
        const multiple = acfType === 'checkbox' || (acfType === 'select' && truthy(a.multiple))
        if (multiple) { f.type = 'array'; f.of = [{ type: 'string' }] }
        options.list = list.map((c) => (c.title ? c : c.value))
        if (!multiple && (acfType === 'radio' || acfType === 'button_group')) options.layout = 'radio'
        if (acfType === 'button_group') options.direction = 'horizontal'
        if (truthy(a.allow_custom) || truthy(a.other_choice)) this.issue(path, 'allow_custom', 'Custom values are not accepted: values must be in the list (add them to options.list)')
        const dv = Array.isArray(a.default_value) ? a.default_value.map(String) : nonEmpty(a.default_value) ? (multiple ? String(a.default_value).split(/\r?\n/) : String(a.default_value)) : undefined
        if (nonEmpty(dv)) f.initialValue = dv
        break
      }
      case 'true_false':
        f.type = 'boolean'
        options.layout = truthy(a.ui) ? 'switch' : 'checkbox'
        if (nonEmpty(a.ui_on_text)) options.onLabel = String(a.ui_on_text)
        if (nonEmpty(a.ui_off_text)) options.offLabel = String(a.ui_off_text)
        if (typeof a.message === 'string' && a.message && !f.description) f.description = a.message
        if (a.default_value !== undefined && a.default_value !== '') f.initialValue = truthy(a.default_value)
        if (truthy(a.required)) { f.validation = undefined; this.issue(path, 'required', 'A required true/false only means "must be answered" in Separe; the rule was dropped (booleans are always answered)') }
        break
      case 'link': f.type = 'link'; break
      case 'post_object':
        if (truthy(a.multiple)) { f.type = 'array'; f.of = [{ type: 'reference', to: to(a.post_type) }] }
        else { f.type = 'reference'; f.to = to(a.post_type) }
        if (!strList(a.post_type).length) this.issue(path, 'post_type', 'No post types restricted in ACF; add "to" targets after the import')
        break
      case 'page_link':
        f.type = 'link'; options.kinds = ['internal']; if (strList(a.post_type).length) f.to = to(a.post_type)
        if (truthy(a.multiple)) this.issue(path, 'multiple', 'Multiple page links: use an array of links instead')
        if (truthy(a.allow_archives)) this.issue(path, 'allow_archives', 'Archive URLs have no equivalent; use an external link')
        break
      case 'relationship':
        f.type = 'array'; f.of = [{ type: 'reference', to: to(a.post_type) }]; rule('min', a.min); rule('max', a.max)
        if (!strList(a.post_type).length) this.issue(path, 'post_type', 'No post types restricted in ACF; add "to" targets after the import')
        if (nonEmpty(a.taxonomy)) this.issue(path, 'taxonomy', 'Taxonomy filters of the picker are not imported; set options.filter (GROQ-lite) instead', a.taxonomy)
        break
      case 'taxonomy': {
        // Sanity: a reference (or an array of references) to a document type with the taxonomy option.
        const tax = typeName(String(a.taxonomy || 'category'))
        const ref = { type: 'reference', to: [{ type: tax }], ...(truthy(a.add_term) ? { options: { allowCreate: true } } : {}) }
        if (['checkbox', 'multi_select'].includes(String(a.field_type))) { f.type = 'array'; f.of = [ref] }
        else Object.assign(f, ref)
        if (!this.types.has(tax)) {
          this.type(tax, 'document', `${a.taxonomy} taxonomy`, { title: humanize(tax), taxonomy: { hierarchical: true } })
          this.issue(path, 'taxonomy', `Created the taxonomy "${tax}"; import its terms separately (CSV import in the Studio or POST …/taxonomies/<dataset>/${tax}/import)`)
        }
        if (truthy(a.save_terms) || truthy(a.load_terms)) this.issue(path, 'save_terms', 'WordPress term relationships are not synced; the reference field is the source of truth')
        break
      }
      case 'user':
        f.type = 'user'; if (truthy(a.multiple)) f.multiple = true; if (strList(a.role).length) options.roles = strList(a.role)
        break
      case 'google_map':
        f.type = 'geopoint'; options.search = true
        if (asNumber(a.center_lat) !== undefined && asNumber(a.center_lng) !== undefined) options.defaultCenter = { lat: asNumber(a.center_lat), lng: asNumber(a.center_lng) }
        if (asNumber(a.zoom) !== undefined) options.defaultZoom = asNumber(a.zoom)
        break
      // TES-232: PHP date() formats become display patterns the Studio understands.
      case 'date_picker': f.type = 'date'; if (nonEmpty(a.display_format)) options.displayFormat = phpDateFormatToPattern(String(a.display_format)); break
      case 'date_time_picker': f.type = 'datetime'; if (nonEmpty(a.display_format)) options.displayFormat = phpDateFormatToPattern(String(a.display_format)); break
      case 'time_picker': f.type = 'time'; if (/s/.test(String(a.display_format ?? '')) || /s/.test(String(a.return_format ?? ''))) options.seconds = true; break
      case 'color_picker': f.type = 'color'; if (truthy(a.enable_opacity)) options.alpha = true; def(a.default_value); break
      case 'message':
        f.type = 'message'; f.description = String(a.message || a.label || ' ').replace(/<[^>]+>/g, '').trim() || String(a.label ?? 'Note'); f.validation = undefined
        break
      case 'group':
        f.type = 'object'; f.fields = this.fields((a.sub_fields as unknown[]) ?? [], path, f, false)
        if (['row', 'table', 'block'].includes(String(a.layout))) options.layout = String(a.layout)
        if (!f.fields.length) { this.issue(path, 'sub_fields', 'Empty group skipped'); return null }
        break
      case 'repeater': { // Sanity: an array of one inline object type ("<field>Item")
        const holder: FieldDef = { name: `${name}Item`, type: 'object' }
        const fields = this.fields((a.sub_fields as unknown[]) ?? [], path, holder, false)
        if (!fields.length) { this.issue(path, 'sub_fields', 'Empty repeater skipped'); return null }
        f.type = 'array'; f.of = [{ type: 'object', name: `${name}Item`, fields, ...(holder.fieldsets?.length ? { fieldsets: holder.fieldsets } : {}) }]
        rule('min', a.min); rule('max', a.max)
        if (a.layout === 'table' || a.layout === 'row') this.issue(path, 'layout', 'Rows are edited as cards (an array of objects); the table and row layouts have no equivalent', a.layout)
        if (nonEmpty(a.button_label)) this.issue(path, 'button_label', 'The add button label is not imported', a.button_label)
        if (truthy(a.pagination)) this.issue(path, 'pagination', 'Repeater pagination is a Studio display detail; ignored')
        break
      }
      case 'flexible_content': { // Sanity: an array of named object types (a page builder)
        f.type = 'array'
        const layouts = Array.isArray(a.layouts) ? a.layouts : isRec(a.layouts) ? Object.values(a.layouts) : []
        const seen = new Set<string>()
        const mappedLayouts = layouts.filter(isRec).map((l) => {
          let ln = camel(String(l.name || l.label || 'layout')).replace(/^./, (c) => c.toLowerCase()) || 'layout'
          ln = uniqueName(ln, seen); seen.add(ln)
          const holder: FieldDef = { name: ln, type: 'object' }
          const fields = this.fields((l.sub_fields as unknown[]) ?? [], `${path} › layout "${l.label ?? ln}"`, holder, false)
          if (asNumber(l.min) || asNumber(l.max)) this.issue(`${path} › layout "${l.label ?? ln}"`, 'min/max', 'Per-layout counts are not imported; add a custom rule (validation: [{ expr, message }]) if they matter')
          return { type: 'object', name: ln, title: String(l.label || ln), fields: fields.length ? fields : [{ name: 'note', type: 'string' }],
            ...(holder.fieldsets?.length ? { fieldsets: holder.fieldsets } : {}) }
        })
        f.of = mappedLayouts as FieldDef['of']
        rule('min', a.min); rule('max', a.max)
        if (!mappedLayouts.length) { this.issue(path, 'layouts', 'Flexible content without layouts skipped'); return null }
        break
      }
      case 'clone': {
        const sources = strList(a.clone)
        const groupKey = sources.find((s) => this.groupsByKey.has(s))
        const fieldKeys = sources.filter((s) => !this.groupsByKey.has(s))
        let of: string | undefined
        let subset: string[] | undefined
        if (groupKey) of = this.groupObjectType(this.groupsByKey.get(groupKey)!)
        else if (fieldKeys.length) {
          const owner = [...this.groupsByKey.values()].find((g) => (g.fields as Rec[]).some((x) => isRec(x) && x.key === fieldKeys[0]))
          if (owner) {
            of = this.groupObjectType(owner)
            subset = fieldKeys.map((k) => (owner.fields as Rec[]).find((x) => isRec(x) && x.key === k)?.name).filter((x): x is string => typeof x === 'string')
          }
        }
        if (!of) { this.issue(path, 'clone', 'Clone source not found in this export; field skipped', sources); return null }
        if (groupKey && sources.length > 1) this.issue(path, 'clone', 'Only the first cloned group is imported; add more clone fields for the others', sources)
        // Sanity has no clone: the field is an object of the reusable object type (in code, spread a shared fields array instead).
        f.type = of
        if (a.display !== 'group') this.issue(path, 'display', `A seamless clone is imported as the object field "${name}" of type "${of}"; spread its fields in code to have them inline`)
        if (subset?.length) this.issue(path, 'clone', `Only some fields of "${of}" were cloned (${subset.join(', ')}); the whole object type is used`)
        break
      }
      default:
        f.type = 'json'
        this.issue(path, 'type', `ACF field type "${acfType}" has no equivalent; imported as json`, acfType)
        this.mapped(acfType, 'json')
        if (Object.keys(options).length) f.options = options
        return f
    }
    this.mapped(acfType, target ?? f.type)
    if (Object.keys(options).length) f.options = options
    for (const k of ['readonly', 'disabled']) if (truthy(a[k])) f.readOnly = true
    if (nonEmpty(a.return_format) && !['image', 'file', 'gallery', 'post_object', 'relationship', 'link', 'taxonomy', 'user', 'select', 'checkbox', 'radio', 'button_group', 'true_false', 'date_picker', 'date_time_picker', 'time_picker', 'page_link'].includes(acfType)) {
      this.issue(path, 'return_format', 'Return formats do not apply; query the stored value with GROQ', a.return_format)
    }
    return f
  }

  resolveConditions() {
    const ops: Record<string, ConditionRule['op']> = { '==': '==', '!=': '!=', '>': '>', '<': '<', '==empty': 'empty', '!=empty': 'notEmpty', '==pattern': 'matches', '==contains': 'contains' }
    for (const { field, acf, list, path } of this.pendingConditions) {
      const any: Condition[] = []
      for (const group of acf.conditional_logic as unknown[]) {
        if (!Array.isArray(group)) continue
        const all: Condition[] = []
        for (const r of group) {
          if (!isRec(r)) continue
          const ref = this.keys.get(String(r.field))
          const op = ops[String(r.operator)]
          if (!ref) { this.issue(path, 'conditional_logic', `Condition on unknown field ${String(r.field)} dropped`); continue }
          if (!op) { this.issue(path, 'conditional_logic', `Operator ${String(r.operator)} has no equivalent; rule dropped`); continue }
          const fieldPath = ref.list === list ? ref.name : ref.topLevel ? `/${ref.name}` : ref.name
          if (ref.list !== list && !ref.topLevel) this.issue(path, 'conditional_logic', `Condition on "${ref.name}" from another level; check the path (use ^.name for the parent object)`)
          let value: unknown = r.value
          if (ref.acfType === 'true_false') value = truthy(value)
          else if ((ref.acfType === 'number' || ref.acfType === 'range') && asNumber(value) !== undefined) value = asNumber(value)
          all.push(op === 'empty' || op === 'notEmpty' ? { field: fieldPath, op } : { field: fieldPath, op, value })
        }
        if (all.length === 1) any.push(all[0])
        else if (all.length) any.push({ all })
      }
      if (any.length === 1) field.hidden = negateCondition(any[0]) // ACF says when to show; hidden says when not to
      else if (any.length) field.hidden = negateCondition({ any })
    }
  }
}

const order = (t: TypeDef) => (t.type === 'document' ? (t.taxonomy ? 2 : t.singleton ? 1 : 0) : 3)
function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`
}

/** Converts an ACF JSON export (array of field groups, one group, or { field_groups }) to a schema plus a report. */
export function importAcf(input: unknown): AcfImport {
  return new Importer().run(input)
}

/** TES-233: ACF's max_size is in MB ("2", 2, "1.5"); Separe's options.maxSize is bytes. */
function acfMaxSize(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1048576) : undefined
}

// separe/schema: schema-as-code and plugin helpers (TES-001, TES-070).
// Every helper returns plain JSON in the format the server already speaks (docs/ARCHITECTURE.md §4), so a schema
// written in code is byte-for-byte the schema an agent or the Studio would write. Nothing here runs on the server's
// hot path; the helpers only check shapes early so mistakes surface in the editor or at config load, not at deploy.

// Website forms in code: defineForm is in separe/forms, next to validateForm.

/**
 * Version of the plugin contract implemented by this package. 0.18 (TES-323): version 2 adds the context APIs
 * (ctx.routes, ctx.assets, ctx.llm, ctx.fetch, ctx.audit, ctx.cache, ctx.configure, ctx.can), PluginError, plugin
 * skills and manifests. TES-517: version 2 is the only version; a plugin that says apiVersion 1 is refused.
 */
export const PLUGIN_API_VERSION = 2
/** Plugin API versions this server loads. */
export const SUPPORTED_PLUGIN_API_VERSIONS = Object.freeze([2])

const PLUGIN_NAME = /^[a-z][a-z0-9-]{0,47}$/
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const PLUGIN_KEYS = new Set(['apiVersion', 'name', 'version', 'title', 'description', 'options', 'schemaTypes', 'hooks', 'routes', 'mcpTools', 'validators', 'studio', 'setup', 'fieldTypes', 'includePrivate', 'automationSteps', 'sitemap', 'manifest', 'skills', 'calls', 'icon', 'typeOptions', 'settings', 'about', 'settingsPreview', 'checkOptions', 'jobs', 'dashboardWidgets', 'fileSources', 'parts'])
const HOOKS = new Set(['beforeWrite', 'onPublish', 'onAssetUpload'])

function fail(message) {
  throw new TypeError(`[separe/schema] ${message}`)
}
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A field of a document or object type. Identity function with shape checks. */
export function defineField(field) {
  if (!isObj(field)) fail('defineField expects an object')
  if (typeof field.name !== 'string' || !field.name) fail('defineField: "name" is required')
  if (typeof field.type !== 'string' || !field.type) fail(`defineField(${field.name}): "type" is required`)
  // 0.17 (WS-E): the schema is JSON on the server, so functions would be dropped without a word. Sanity's rule builder
  // (`validation: (rule) => rule.required()`) and computed initial values are spelled as plain values here.
  if (typeof field.validation === 'function') fail(`defineField(${field.name}): "validation" is a rule object or a list of them, not a function: write validation: { required: true } instead of (rule) => rule.required() (docs/reference/schema/fields.md#validation-rules)`)
  if (typeof field.initialValue === 'function') fail(`defineField(${field.name}): "initialValue" must be a plain value, not a function`)
  return field
}

const FIELD_TYPE_NAME = /^[a-z][a-zA-Z0-9]{0,63}$/
const FIELD_CATEGORIES = ['basic', 'choice', 'content', 'relational', 'date', 'location', 'layout', 'advanced']

/**
 * WS-L: a custom field type for a plugin's `fieldTypes` (the server registers it in its field type registry).
 * Identity function with shape checks; see docs/extending/plugins.md.
 */
export function defineFieldType(def) {
  if (!isObj(def)) fail('defineFieldType expects an object')
  if (typeof def.name !== 'string' || !FIELD_TYPE_NAME.test(def.name)) fail(`defineFieldType: name ${JSON.stringify(def.name)} must match ${FIELD_TYPE_NAME}`)
  if (typeof def.title !== 'string' || typeof def.description !== 'string') fail(`defineFieldType(${def.name}): title and description are required`)
  if (!FIELD_CATEGORIES.includes(def.category)) fail(`defineFieldType(${def.name}): category must be one of ${FIELD_CATEGORIES.join(', ')}`)
  for (const fn of ['tsType', 'agentHint']) if (typeof def[fn] !== 'function') fail(`defineFieldType(${def.name}): ${fn}() is required`)
  for (const fn of ['expand', 'checkDef', 'validate', 'normalize', 'describe', 'translatable', 'fromForm', 'isEmpty']) {
    if (def[fn] !== undefined && typeof def[fn] !== 'function') fail(`defineFieldType(${def.name}): ${fn} must be a function`)
  }
  return def
}

/** A member of an array field (`of: [...]`). `name` is optional; for inline objects it becomes the item `_type`. */
export function defineArrayMember(member) {
  if (!isObj(member)) fail('defineArrayMember expects an object')
  if (typeof member.type !== 'string' || !member.type) fail('defineArrayMember: "type" is required')
  return member
}

/** A document, object or taxonomy type. Defaults `fields` to an empty list. */
export function defineType(type) {
  if (!isObj(type)) fail('defineType expects an object')
  if (typeof type.name !== 'string' || !type.name) fail('defineType: "name" is required')
  if (type.type !== 'document' && type.type !== 'object' && type.type !== 'taxonomy') fail(`defineType(${type.name}): "type" must be "document", "object" or "taxonomy"`)
  // 0.37: page trees (the server checks the rest: maxDepth range, built-in field names).
  if (type.tree !== undefined && (type.type !== 'document' || !isObj(type.tree))) fail(`defineType(${type.name}): "tree" needs a document type and an object, e.g. tree: { maxDepth: 4 }`)
  // 0.43 (TES-413): the featured image (the server checks that the named field is a top-level image field).
  const fi = type.featuredImage
  if (fi !== undefined && fi !== true && fi !== false && !(typeof fi === 'string' && fi) && !isObj(fi)) fail(`defineType(${type.name}): "featuredImage" must be true, an image field name or { field?, required?, title? }`)
  if (fi !== undefined && fi !== false && type.type !== 'document') fail(`defineType(${type.name}): "featuredImage" needs a document type`)
  // 0.54 (TES-443): Notion-style pages (the server checks the field names and the rest).
  if (type.editor !== undefined && (type.type !== 'document' || !isObj(type.editor))) fail(`defineType(${type.name}): "editor" needs a document type and an object, e.g. editor: { mode: 'document', icon: true, cover: true }`)
  if (isObj(type.editor) && type.editor.mode !== undefined && !['form', 'article', 'document'].includes(type.editor.mode)) fail(`defineType(${type.name}): editor.mode must be 'form', 'article' or 'document'`)
  if (isObj(type.editor) && type.editor.panels !== undefined && !Array.isArray(type.editor.panels)) fail(`defineType(${type.name}): editor.panels must be a list of panels, e.g. [{ name: 'organize', fields: ['tags'] }]`)
  return { ...type, fields: type.fields ?? [] }
}

/** A whole schema: `{ types }`. Accepts `{ types: [...] }` or a bare array of types. */
export function defineSchema(schema) {
  const types = Array.isArray(schema) ? schema : schema?.types
  if (!Array.isArray(types)) fail('defineSchema expects { types: [...] } or an array of types')
  const seen = new Set()
  for (const t of types) {
    if (!isObj(t) || typeof t.name !== 'string') fail('defineSchema: every type needs a name')
    if (seen.has(t.name)) fail(`defineSchema: duplicate type "${t.name}"`)
    seen.add(t.name)
  }
  return { types: types.map((t) => ({ ...t, fields: t.fields ?? [] })) }
}

/** Site / deployment config (`separe.config.ts`). */
export function defineConfig(config) {
  if (!isObj(config)) fail('defineConfig expects an object')
  const out = { ...config }
  if (out.schema !== undefined) out.schema = defineSchema(out.schema)
  if (out.plugins !== undefined && !Array.isArray(out.plugins)) fail('defineConfig: "plugins" must be an array')
  return out
}

const STEP_NAME = /^[a-z][a-z0-9-]{0,47}$/
function checkStep(step, where) {
  if (!isObj(step)) fail(`${where}: an automation step must be an object`)
  const n = step.name
  if (typeof n !== 'string' || !STEP_NAME.test(n)) fail(`${where}: step name ${JSON.stringify(n)} must match ${STEP_NAME}`)
  if (typeof step.title !== 'string' || !step.title) fail(`${where}: step ${n} needs a title`)
  if (typeof step.description !== 'string' || step.description.length < 10) fail(`${where}: step ${n} needs a description (agents read it)`)
  if (step.summary !== undefined && (typeof step.summary !== 'string' || !step.summary.trim() || step.summary.length > 200)) fail(`${where}: step ${n}: summary must be one sentence for people, at most 200 characters`)
  if (!['none', 'content', 'external'].includes(step.sideEffect)) fail(`${where}: step ${n}: sideEffect must be "none", "content" or "external"`)
  if (!['run', 'simulate', 'skip'].includes(step.dryRun)) fail(`${where}: step ${n}: dryRun must be "run", "simulate" or "skip"`)
  if (step.sideEffect !== 'none' && step.dryRun === 'run') fail(`${where}: step ${n}: a step with side effects cannot use dryRun "run"`)
  if (!isObj(step.withSchema) || step.withSchema.type !== 'object') fail(`${where}: step ${n}: withSchema must be a JSON Schema of type object`)
  if (!isObj(step.outputSchema)) fail(`${where}: step ${n}: outputSchema must be a JSON Schema`)
  if (typeof step.run !== 'function') fail(`${where}: step ${n}: run(ctx, input) is required`)
}

/**
 * WS-K (0.10): an automation step type for `definePlugin({ automationSteps: [...] })`. Identity function with shape
 * checks; the server registers it as "plugin:<plugin>/<name>" (docs/reference/plugin-api/routes-and-tools.md#automation-steps).
 */
export function defineStep(step) {
  checkStep(step, 'defineStep')
  return step
}

/**
 * 0.18 (TES-323): an error with an HTTP status, a stable snake_case code and a next step. Thrown from a plugin route,
 * tool, hook or provider, it reaches the caller like a core error (`{ error: { code, message, hint, details } }` over
 * HTTP, `isError: true` over MCP) and does not count as a plugin failure in Settings › Modules & plugins health. Codes start
 * with the plugin name (`seo_no_site_url`), or are one of the generic core codes (bad_request, not_found, forbidden, …).
 */
export class PluginError extends Error {
  constructor(status, code, message, opts = {}) {
    super(message)
    this.name = 'PluginError'
    this.status = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500
    this.code = typeof code === 'string' && /^[a-z][a-z0-9_]*$/.test(code) ? code : 'plugin_error'
    if (opts.hint !== undefined) this.hint = String(opts.hint)
    if (opts.details !== undefined) this.details = opts.details
    if (opts.retry === false) this.retry = false // TES-534: a ctx.jobs handler's failure that retrying cannot fix
    if (typeof opts.defer === 'number' && opts.defer > 0) this.defer = opts.defer // TES-549: a ctx.jobs handler waits this long (ms), no attempt counted
  }
}
Object.defineProperty(PluginError.prototype, Symbol.for('separe.pluginError'), { value: true })

/**
 * A server plugin. Validates the definition eagerly (name, semver version, apiVersion, known keys and hook names)
 * and returns a frozen copy tagged with `apiVersion`.
 */
export function definePlugin(plugin) {
  if (!isObj(plugin)) fail('definePlugin expects an object')
  const name = plugin.name
  if (typeof name !== 'string' || !PLUGIN_NAME.test(name)) fail(`definePlugin: name ${JSON.stringify(name)} must match ${PLUGIN_NAME} (lowercase, digits, "-")`)
  if (typeof plugin.version !== 'string' || !SEMVER.test(plugin.version)) fail(`definePlugin(${name}): version must be semver, e.g. "1.0.0"`)
  const apiVersion = plugin.apiVersion ?? PLUGIN_API_VERSION
  if (!SUPPORTED_PLUGIN_API_VERSIONS.includes(apiVersion)) fail(`definePlugin(${name}): apiVersion ${apiVersion} is not supported (this Separe loads plugin API ${SUPPORTED_PLUGIN_API_VERSIONS.join(' and ')}; leave apiVersion out)`)
  for (const k of Object.keys(plugin)) if (!PLUGIN_KEYS.has(k)) fail(`definePlugin(${name}): unknown key "${k}"`)
  if (plugin.hooks !== undefined) {
    if (!isObj(plugin.hooks)) fail(`definePlugin(${name}): hooks must be an object`)
    for (const [k, fn] of Object.entries(plugin.hooks)) {
      if (!HOOKS.has(k)) fail(`definePlugin(${name}): unknown hook "${k}" (use ${[...HOOKS].join(', ')})`)
      if (typeof fn !== 'function') fail(`definePlugin(${name}): hook ${k} must be a function`)
    }
  }
  // 0.31: a lucide icon name, a relative .svg path or new URL('./icon.svg', import.meta.url)
  if (plugin.icon !== undefined && typeof plugin.icon !== 'string' && !(plugin.icon instanceof URL)) fail(`definePlugin(${name}): icon must be a lucide icon name or an .svg file (new URL('./icon.svg', import.meta.url))`)
  // 2026-11-17: settings screens (checked in full when the server loads the plugin)
  // TES-892: parts with their own switch (checked in full when the server loads the plugin)
  if (plugin.parts !== undefined && !isObj(plugin.parts)) fail(`definePlugin(${name}): parts must be an object { <part>: { routes, mcpTools, schemaTypes, validators, dashboardWidgets } }`)
  if (plugin.settings !== undefined && !Array.isArray(plugin.settings)) fail(`definePlugin(${name}): settings must be a list of pages [{ id, title, scope, fields | sections | component }]`)
  if (plugin.includePrivate !== undefined && typeof plugin.includePrivate !== 'boolean') fail(`definePlugin(${name}): includePrivate must be true or false`)
  if (plugin.about !== undefined && !isObj(plugin.about)) fail(`definePlugin(${name}): about must be an object { summary, results, instance, project, guide }`)
  for (const k of ['routes', 'mcpTools', 'setup', 'sitemap', 'settingsPreview', 'checkOptions']) {
    if (plugin[k] !== undefined && typeof plugin[k] !== 'function') fail(`definePlugin(${name}): ${k} must be a function`)
  }
  if (plugin.validators !== undefined) {
    if (!isObj(plugin.validators)) fail(`definePlugin(${name}): validators must be an object of functions`)
    for (const [k, fn] of Object.entries(plugin.validators)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)) fail(`definePlugin(${name}): validator name "${k}" must be an identifier`)
      if (typeof fn !== 'function') fail(`definePlugin(${name}): validator ${k} must be a function`)
    }
  }
  // 0.44 (TES-414): checks of the plugin's own key in a document type's `options` (schema meta-validation).
  if (plugin.typeOptions !== undefined) {
    if (!isObj(plugin.typeOptions)) fail(`definePlugin(${name}): typeOptions must be an object of check functions, e.g. { og: (value, info) => [] }`)
    for (const [k, fn] of Object.entries(plugin.typeOptions)) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(k)) fail(`definePlugin(${name}): typeOptions key "${k}" must be an identifier`)
      if (typeof fn !== 'function') fail(`definePlugin(${name}): typeOptions.${k} must be a function`)
    }
  }
  if (plugin.options !== undefined && !Array.isArray(plugin.options)) fail(`definePlugin(${name}): options must be an array of fields (defineField)`)
  if (plugin.schemaTypes !== undefined && !Array.isArray(plugin.schemaTypes)) fail(`definePlugin(${name}): schemaTypes must be an array of types (defineType)`)
  if (plugin.fieldTypes !== undefined && !Array.isArray(plugin.fieldTypes)) fail(`definePlugin(${name}): fieldTypes must be an array (defineFieldType)`)
  if (plugin.automationSteps !== undefined) { // WS-K (0.10): automation step types "plugin:<name>/<step>"
    if (!Array.isArray(plugin.automationSteps)) fail(`definePlugin(${name}): automationSteps must be an array of defineStep(...) definitions`)
    for (const st of plugin.automationSteps) checkStep(st, `definePlugin(${name})`)
  }
  // TES-518: dashboard widgets (checked in full when the server loads the plugin)
  if (plugin.dashboardWidgets !== undefined && !Array.isArray(plugin.dashboardWidgets)) fail(`definePlugin(${name}): dashboardWidgets must be a list of widgets [{ name, scope, title, description, category, width?, settings?, visible?, data? }]`)
  // TES-587: file sources for Media › Other files (checked in full when the server loads the plugin)
  if (plugin.fileSources !== undefined) {
    if (!Array.isArray(plugin.fileSources)) fail(`definePlugin(${name}): fileSources must be a list [{ name, label, list(ctx), read(ctx, id), delete?(ctx, ids) }]`)
    for (const s of plugin.fileSources) {
      if (!isObj(s) || typeof s.name !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(s.name)) fail(`definePlugin(${name}): each file source needs a name (lowercase letters, digits, dashes)`)
      if (typeof s.label !== 'string' || !s.label.trim()) fail(`definePlugin(${name}): file source ${s.name} needs a label`)
      for (const k of ['list', 'read']) if (typeof s[k] !== 'function') fail(`definePlugin(${name}): file source ${s.name} needs ${k}(ctx${k === 'read' ? ', id' : ''})`)
      if (s.delete !== undefined && typeof s.delete !== 'function') fail(`definePlugin(${name}): file source ${s.name}: delete must be a function (ctx, ids)`)
    }
  }
  if (plugin.jobs !== undefined && !isObj(plugin.jobs)) fail(`definePlugin(${name}): jobs must be an object { <name>: { run(event) { … } } } (TES-534)`)
  if (plugin.studio !== undefined && (!isObj(plugin.studio) || !plugin.studio.entry)) fail(`definePlugin(${name}): studio needs { entry: new URL('./studio.js', import.meta.url) }`)
  if (plugin.manifest !== undefined && !isObj(plugin.manifest) && typeof plugin.manifest !== 'string' && !(plugin.manifest instanceof URL)) fail(`definePlugin(${name}): manifest must be the manifest object or new URL('./manifest.json', import.meta.url)`)
  if (plugin.skills !== undefined && typeof plugin.skills !== 'string' && !(plugin.skills instanceof URL)) fail(`definePlugin(${name}): skills must be a folder: new URL('./skills/', import.meta.url)`)
  if (plugin.calls !== undefined && (!Array.isArray(plugin.calls) || plugin.calls.some((x) => typeof x !== 'string' || !PLUGIN_NAME.test(x) || x === name))) fail(`definePlugin(${name}): calls must be a list of other plugins' names, e.g. ['geo']`)
  return Object.freeze({ ...plugin, apiVersion, [Symbol.for('separe.plugin')]: true })
}

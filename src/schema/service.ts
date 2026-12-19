// Project schemas: versioned in the database.
import { assertWritable } from '../content/archive.ts' // WS-G (TES-209)
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import { HookList } from '../lib/hooks.ts' // TES-878
import type { SchemaDefinition, TypeDef } from './types.ts'
import { SchemaIndex } from './builtins.ts'
import { checkSchema, normalizeSchema, type TypeOptionCheck } from './meta.ts'
import { diffSchemas, type SchemaChange } from './diff.ts'
import { SepareError } from '../lib/errors.ts'
import { fieldTypeNames } from './fields/index.ts' // WS-L
import { stableStringify } from '../lib/json.ts'
import { assertSchemaWrite, firstCodeDeploy, schemaOwner, type SchemaOwner, type SchemaWriteVia } from './owner.ts' // 0.17
import { checkStructure, errorsOf } from '../structure/validate.ts' // TES-343
import type { Structure } from '../structure/types.ts'
import type { IntegrityImpact } from '../content/integrity.ts' // TES-514

/** WS-H: does a document type have a field (at any depth) that picks terms from `taxonomy`? */
const pointsAt = (t: TypeDef, taxonomy: string) => JSON.stringify(t.fields).includes(`"taxonomy":${JSON.stringify(taxonomy)}`)

export interface SchemaSaveResult {
  version: number
  saved: boolean
  changes: SchemaChange[]
  breaking: boolean
  impact: Record<string, { documents: number; wouldFail: number; sample: string[] }>
  /**
   * TES-149: true when the change is breaking AND existing documents would fail validation; only then is `force`
   * needed. A breaking change that makes no document fail saves without `force` and returns a warning instead.
   */
  forceRequired: boolean
  /** TES-149: non-blocking notes, e.g. `breaking_change_saved` when a breaking change was saved without `force`. */
  warnings: SchemaSaveWarning[]
  /** 0.17: the schema owner after this call ("code" or "live"). */
  owner: SchemaOwner
  /** TES-468: a deploy from code to a new project nothing was modeled in yet: it takes the schema over without `takeover`. */
  firstDeploy?: boolean
  /**
   * TES-514: stored documents of the affected types that hold data this schema does not describe (values without a
   * field, wrong types, items of removed member types, options that are gone …), per kind; `added` is what this change
   * adds to what the current schema already reports. Nothing is removed by a save: docs/guides/data-integrity.md.
   */
  dataIntegrity?: IntegrityImpact
}

/**
 * `fields_removed_with_data` (0.17): a removed field still has values in stored documents (kept, but no longer in the schema).
 * `structure_references_unknown_type` (TES-343): the stored Structure points at document types this schema does not have.
 */
interface SchemaSaveWarning {
  code: 'breaking_change_saved' | 'breaking_change_forced' | 'fields_removed_with_data' | 'structure_references_unknown_type' | 'type_locks_off' | 'schema_managed_in_code'
  message: string; paths: string[]; hint?: string
  /** fields_removed_with_data (TES-480): documents that hold a value, per removed path (all datasets). */
  counts?: Record<string, number>
}

interface SchemaSaveOptions {
  author: string
  dryRun?: boolean
  force?: boolean
  /** 0.17: who writes (default "live": refused while the code owns the schema). */
  via?: SchemaWriteVia
  /** 0.17: a deploy from code may replace a live-owned schema (and makes the code the owner again). */
  takeover?: boolean
  /**
   * TES-480, upsertType: the schema version the caller read the type at. When the type was changed since (by another
   * person or agent), the write is refused with 409 schema_type_changed instead of replacing their change.
   */
  ifVersion?: number
}

export class SchemaService {
  admin: AdminStore
  #cache = new Map<string, SchemaIndex>()
  /** Computes impact of a candidate schema (set by the content service). */
  impactOf?: (projectId: string, next: SchemaIndex, types: Set<string>) => SchemaSaveResult['impact']
  /** TES-684: the type_locks module for a project (set by App): a schema that locks types while it is off gets a warning. */
  typeLocksOn?: (projectId: string) => boolean
  /** TES-514: data the candidate schema no longer describes, per kind (set by the content service). */
  integrityOf?: (projectId: string, next: SchemaIndex, types: Set<string>) => IntegrityImpact
  /** 0.17: number of stored documents per removed field path ("post.subtitle") that still hold a value (set by the content service). */
  removedFieldData?: (projectId: string, paths: string[]) => Record<string, number>
  /** TES-878: the hooks of schema saves, each list in the order added. */
  readonly hooks = {
    /**
     * Before a save that changes types (dry runs too): a throw refuses it. TES-556: a schema that would take a restricted
     * document out of what may be restricted (src/sharing/service.ts).
     */
    guards: new HookList<(projectId: string, next: SchemaIndex) => void>(),
    /** After a real save (never a dry run or a save without changes): re-validation, the automations' schema triggers. */
    changed: new HookList<(projectId: string) => void>(),
    /** After the `changed` hooks, with the save's result: the activity log records schema.saved. */
    saved: new HookList<(projectId: string, result: SchemaSaveResult, opts: { author: string; force?: boolean }) => void>(),
  }
  // WS-A plugins: types contributed by enabled plugins are merged into reads and stripped on save.
  /** Plugin types for a project (each marked with `plugin: <name>`). */
  pluginTypes?: (projectId: string) => TypeDef[]
  /** Cache key of the plugin types for a project; changes whenever they change. */
  pluginGeneration?: (projectId: string) => string
  /** Installed plugin validators ("<plugin>.<fn>") for meta-validation of plugin rules. */
  pluginValidators?: () => Set<string>
  /** 0.44 (TES-414): plugin checks of their key in a type's `options` (definePlugin typeOptions). */
  pluginTypeOptions?: () => Map<string, TypeOptionCheck>
  /** TES-763: document types of optional modules that are on in the project (src/knowledge/model.ts), merged into reads, never stored. */
  moduleTypes?: (projectId: string) => TypeDef[]
  /** Cache key of the module types of a project; changes whenever they change. */
  moduleGeneration?: (projectId: string) => string
  #cacheGen = new Map<string, string>()
  #formKey = new Map<string, string>()

  constructor(admin: AdminStore) {
    this.admin = admin
  }

  get(projectId: string): SchemaIndex {
    const hit = this.#cache.get(projectId)
    const gen = `${this.pluginGeneration?.(projectId) ?? ''}|${this.moduleGeneration?.(projectId) ?? ''}`
    // WS-H: taxonomy term titles are localized when the project has several locales, so that is part of the key.
    const settings = this.admin.project(projectId)?.settings
    const multiLocale = (settings?.i18n.languages?.length ?? 1) > 1
    // 0.17: operational form settings (settings.forms) are merged into the form types on read.
    const formSettings = settings?.forms ?? {}
    // TES-191: compare the version first; parse the stored definition only when it changed.
    const formKey = stableStringify(formSettings)
    if (hit && hit.version === this.admin.latestSchemaVersion(projectId) && this.#cacheGen.get(projectId) === gen && hit.multiLocale === multiLocale && this.#formKey.get(projectId) === formKey) return hit
    const cur = this.admin.schema(projectId)
    const idx = new SchemaIndex(this.#withPluginTypes(projectId, cur.definition), cur.version, { multiLocale, formSettings, moduleTypes: this.moduleTypes?.(projectId) })
    this.#cache.set(projectId, idx)
    this.#cacheGen.set(projectId, gen)
    this.#formKey.set(projectId, formKey)
    return idx
  }

  /** WS-A: user types + plugin types (a user type of the same name wins; the runtime reports the conflict). */
  #withPluginTypes(projectId: string, def: SchemaDefinition): SchemaDefinition {
    const extra = this.pluginTypes?.(projectId) ?? []
    if (!extra.length) return def
    const names = new Set(def.types.map((t) => t.name))
    return { types: [...def.types, ...extra.filter((t) => !names.has(t.name))] }
  }

  /** WS-A: names of plugin types currently merged into a project's schema → plugin name. */
  pluginTypeNames(projectId: string): Map<string, string> {
    return new Map(this.get(projectId).def.types.filter((t) => t.plugin).map((t) => [t.name, t.plugin!]))
  }

  /**
   * 2026-12-02: the index a valid `def` would have once saved (plugin types merged as in save), without saving it. A
   * schema deploy's dry run counts the default Structure of the schema it deploys, not of the stored one.
   */
  preview(projectId: string, def: SchemaDefinition): SchemaIndex {
    const current = this.get(projectId)
    const owned = this.pluginTypeNames(projectId)
    const merged = this.#withPluginTypes(projectId, { ...def, types: def.types.filter((t) => !(t && (t.plugin || t.module || owned.has(t.name)))) })
    return new SchemaIndex(normalizeSchema(merged), current.version + 1, { multiLocale: current.multiLocale, formSettings: current.formSettings, moduleTypes: current.moduleTypes })
  }

  save(projectId: string, def: SchemaDefinition, opts: SchemaSaveOptions): SchemaSaveResult {
    assertWritable(this.admin, projectId) // WS-G (TES-209): archived projects keep their schema
    // 0.17: one owner per project. A live write is refused while the code owns the schema; a deploy from code over a
    // live-owned schema needs `takeover` to save. TES-747: a dry run of either writes nothing, so it shows the change,
    // and a live one over a code-owned schema says that the write would be refused (an agent previews a definition).
    const via = opts.via ?? 'live'
    if (!opts.dryRun) assertSchemaWrite(this.admin, projectId, via, { takeover: opts.takeover })
    const codeOwnedPreview = opts.dryRun && via === 'live' && schemaOwner(this.admin, projectId) === 'code'
    // WS-A: plugin types are never stored; strip them (marked or by name) and merge the current ones back for checks.
    let stored = def
    // TES-763: module types are never stored either (a client that sends back the resolved schema sends them too).
    if (def && Array.isArray(def.types) && def.types.some((t) => t?.module)) def = stored = { ...def, types: def.types.filter((t) => !t?.module) }
    if (def && Array.isArray(def.types) && (this.pluginTypes || def.types.some((t) => t?.plugin))) {
      const owned = this.pluginTypeNames(projectId)
      stored = { ...def, types: def.types.filter((t) => !(t && (t.plugin || owned.has(t.name)))) }
      def = this.#withPluginTypes(projectId, stored)
    }
    const issues = checkSchema(def, { pluginValidators: this.pluginValidators?.(), typeOptions: this.pluginTypeOptions?.() })
    if (issues.length) {
      throw new SepareError(422, 'invalid_schema', `Schema has ${issues.length} problem(s)`, { details: issues,
        hint: `Fix the listed paths; field types: ${fieldTypeNames().join(', ')} (GET /v1/field-types describes each)` })
    }
    def = normalizeSchema(def)
    const current = this.get(projectId)
    const changes = diffSchemas(current.def, def)
    const breaking = changes.some((c) => c.breaking)
    const next = new SchemaIndex(def, current.version + 1, { multiLocale: current.multiLocale, formSettings: current.formSettings, moduleTypes: current.moduleTypes })
    const affected = new Set(changes.map((c) => c.path.split('.')[0].split('[')[0]))
    // Object type changes can affect any document type that embeds them.
    if ([...affected].some((t) => next.get(t)?.type === 'object' || current.get(t)?.type === 'object')) for (const t of next.documentTypes()) affected.add(t.name)
    // WS-H: a changed taxonomy (e.g. maxDepth) can invalidate the documents whose terms fields point at it.
    for (const t of [...affected]) if (next.get(t)?.taxonomy) for (const d of next.documentTypes()) if (pointsAt(d, t)) affected.add(d.name)
    const impact = this.impactOf?.(projectId, next, affected) ?? {}
    const failing = Object.values(impact).reduce((n, i) => n + i.wouldFail, 0)
    // TES-149: `force` is required only when existing documents would fail; the API and the CLI share this rule.
    const forceRequired = breaking && failing > 0
    const breakingPaths = changes.filter((c) => c.breaking).map((c) => c.path)
    const warnings: SchemaSaveWarning[] = !breaking ? [] : forceRequired
      ? [{ code: 'breaking_change_forced', message: `Breaking change saved with force: ${failing} existing document(s) fail validation until they are fixed`, paths: breakingPaths }]
      : [{ code: 'breaking_change_saved', message: 'Breaking change saved without force: no existing document fails validation, but clients that read the changed fields may need an update', paths: breakingPaths }]
    // 0.17: removing a field is not breaking (documents keep their values), but it must never be silent: report the data left behind.
    const removed = changes.filter((c) => c.kind === 'field_removed').map((c) => c.path)
    const orphaned = removed.length ? this.removedFieldData?.(projectId, removed) ?? {} : {}
    const notes: SchemaSaveWarning[] = Object.keys(orphaned).length ? [{
      code: 'fields_removed_with_data', paths: Object.keys(orphaned), counts: orphaned,
      message: `Removed field(s) still hold values in stored documents: ${Object.entries(orphaned).map(([p, n]) => `${p} (${n})`).join(', ')}. The values are kept but no longer part of the schema.`,
      hint: 'Keep the field in the schema, or migrate the values first (rename_field, a mutation script); the values stay readable in GROQ until removed',
    }] : []
    // TES-343: Structure items that point at a document type this schema does not have are skipped in Content; say so.
    const stale = this.#staleStructure(projectId, next)
    if (stale.length) notes.push({
      code: 'structure_references_unknown_type', paths: stale.map((i) => i.path),
      message: `The Structure points at document types this schema does not have: ${stale.map((i) => `${i.path} (${i.type})`).join(', ')}. Content skips these items.`,
      hint: 'Update `structure` in separe.config.ts and redeploy (separe schema deploy), or reset to the default Structure (DELETE /v1/projects/<id>/structure, MCP update_structure { reset: true, repair: true }); docs/guides/structure.md#problems-and-stale-items',
    })
    // TES-684: options.locked stays valid while the type_locks module is off (a schema in code deploys the same
    // everywhere), but it has no effect then: say so.
    const lockedTypes = next.documentTypes().filter((t) => (t.options as { locked?: unknown } | undefined)?.locked === true).map((t) => t.name)
    if (lockedTypes.length && this.typeLocksOn && !this.typeLocksOn(projectId)) notes.push({
      code: 'type_locks_off', paths: lockedTypes,
      message: `options.locked has no effect while the Type locks module is off for this project: ${lockedTypes.join(', ')} ${lockedTypes.length === 1 ? 'is' : 'are'} not locked.`,
      hint: 'Turn the module on: PATCH /v1/projects/<project>/modules { "modules": { "type_locks": null } } (MCP update_settings { section: "modules" }); an instance admin turns it on for the server in Server admin › Modules & plugins',
    })
    if (codeOwnedPreview) notes.unshift({
      code: 'schema_managed_in_code', paths: [...affected],
      message: `A preview only: the schema of project "${projectId}" is managed in code, so this write would answer 409 schema_managed_in_code`,
      hint: 'Put the definition into the site\'s separe.config.ts (none at hand: `separe schema pull --out schema.ts` writes the deployed types as code) and run `separe schema deploy`, or ask an admin to hand the schema to "live" (set_schema_owner)',
    })
    const owner = schemaOwner(this.admin, projectId)
    // TES-514: what the stored documents of the affected types hold that this schema does not describe.
    const dataIntegrity = changes.length ? this.integrityOf?.(projectId, next, affected) : undefined
    const result: SchemaSaveResult = { version: current.version, saved: false, changes, breaking, impact, forceRequired, warnings: notes, owner, ...(dataIntegrity ? { dataIntegrity } : {}),
      ...(via === 'code' && firstCodeDeploy(this.admin, projectId) ? { firstDeploy: true } : {}) }
    const takeover = via === 'code' && owner === 'live'
    if (changes.length) this.hooks.guards.run(projectId, next)
    if (opts.dryRun) return result
    if (changes.length === 0) { if (takeover) result.owner = this.#setOwner(projectId, 'code'); return result }
    if (forceRequired && !opts.force) {
      throw new SepareError(409, 'schema_breaking_change', `Breaking change affects ${failing} document(s); resend with force: true to apply`, {
        details: result,
        hint: 'Fix or migrate the documents listed in details.impact, or resend with force: true (they stay readable and are reported as invalid until fixed)',
      })
    }
    result.warnings = [...warnings, ...notes]
    stored = normalizeSchema(stored)
    result.version = this.admin.saveSchema(projectId, stored, changes, opts.author)
    result.saved = true
    if (takeover) result.owner = this.#setOwner(projectId, 'code')
    this.hooks.changed.run(projectId)
    this.hooks.saved.run(projectId, result, opts)
    return result
  }

  /** TES-343: items of the stored custom Structure whose document type is missing from `schema`. */
  #staleStructure(projectId: string, schema: SchemaIndex): { path: string; type: string }[] {
    const structure = (this.admin.project(projectId)?.settings as { structure?: Structure | null } | undefined)?.structure
    if (!structure) return []
    return errorsOf(checkStructure(structure, schema)).filter((i) => i.code === 'unknown_type').map((i) => ({ path: i.path, type: String(i.type) }))
  }

  /** TES-343: Structure items pointing at unknown document types (the Studio's owner banner and `schema deploy` report them). */
  staleStructure(projectId: string): { path: string; type: string }[] { return this.#staleStructure(projectId, this.get(projectId)) }

  #setOwner(projectId: string, owner: SchemaOwner): SchemaOwner {
    this.admin.updateProject(projectId, { settings: { schemaOwner: owner } })
    return owner
  }

  owner(projectId: string): SchemaOwner { return schemaOwner(this.admin, projectId) }

  /**
   * 0.17: change the schema owner (admins only; the route checks). Dry run: what changes hands. Moving to "live" lets
   * the Studio, HTTP and MCP edit the schema; moving back to "code" makes the next `separe schema deploy` the source.
   */
  setOwner(projectId: string, owner: SchemaOwner, opts: { dryRun?: boolean } = {}) {
    assertWritable(this.admin, projectId)
    const from = schemaOwner(this.admin, projectId)
    const s = this.get(projectId)
    const types = s.def.types.filter((t) => !t.plugin).map((t) => t.name)
    // TES-747: a dry run says what would happen, a save what holds now, and a call that changes nothing says so.
    const prefix = from === owner ? `Nothing changes: the owner is already "${owner}". ` : opts.dryRun ? 'Dry run, nothing saved. After the change: ' : ''
    const effect = owner === 'live'
      ? 'the Studio, the HTTP API and MCP tools may change the schema and the Structure. A later `separe schema deploy` needs --takeover and replaces the live schema; run `separe schema pull` first to keep live changes.'
      : 'live schema writes answer 409 schema_managed_in_code; the next `separe schema deploy` defines the schema.'
    const note = prefix ? prefix + effect : effect[0].toUpperCase() + effect.slice(1)
    if (!opts.dryRun && from !== owner) this.#setOwner(projectId, owner)
    return { from, owner, changed: from !== owner, dryRun: !!opts.dryRun, saved: !opts.dryRun && from !== owner, types, version: s.version, note }
  }

  upsertType(projectId: string, type: TypeDef, opts: SchemaSaveOptions) {
    return this.upsertTypes(projectId, [type], opts)
  }

  /**
   * TES-876: create or replace several types in one save. They are checked together with the rest of the schema, so
   * references among them resolve in any order (a post that points at an author created in the same call), and the
   * call saves all of them or none (one invalid type rejects the whole call). Types not listed are kept.
   */
  upsertTypes(projectId: string, list: TypeDef[], opts: SchemaSaveOptions) {
    if (!Array.isArray(list) || !list.length || list.some((t) => !t || typeof t !== 'object' || Array.isArray(t))) {
      throw new SepareError(400, 'bad_request', 'Send one or more type definitions as objects', { hint: 'types: [{ "name": "author", "type": "document", "fields": [...] }, { "name": "post", ... }] (get_schema { format: "guide" })' })
    }
    const seen = new Set<string>()
    for (const t of list) {
      if (typeof t.name === 'string' && seen.has(t.name)) throw new SepareError(400, 'bad_request', `Type "${t.name}" is listed twice`, { hint: 'Send each type once; merge its fields into one definition' })
      seen.add(t.name)
      this.#assertNotPluginType(projectId, t.name)
      if (opts.ifVersion !== undefined) this.#assertTypeUnchanged(projectId, t.name, opts.ifVersion)
    }
    const byName = new Map(list.map((t) => [t.name, t]))
    const cur = this.get(projectId).def
    const types = [...cur.types.map((t) => byName.get(t.name) ?? t), ...list.filter((t) => !cur.types.some((c) => c.name === t.name))]
    return this.save(projectId, { types }, opts)
  }

  deleteType(projectId: string, name: string, opts: SchemaSaveOptions) {
    this.#assertNotPluginType(projectId, name)
    const cur = this.get(projectId).def
    if (!cur.types.some((t) => t.name === name)) throw new SepareError(404, 'not_found', `Type "${name}" not found`)
    return this.save(projectId, { types: cur.types.filter((t) => t.name !== name) }, opts)
  }

  /**
   * TES-480: optimistic concurrency per type. The schema version alone is too coarse (a save of another type moves it),
   * so the type as stored at `ifVersion` is compared with the type as stored now.
   */
  #assertTypeUnchanged(projectId: string, name: string, ifVersion: number) {
    const current = this.admin.latestSchemaVersion(projectId)
    if (!Number.isInteger(ifVersion) || ifVersion < 0) throw new SepareError(400, 'bad_request', 'ifVersion must be a schema version (a whole number)', { hint: 'GET /v1/projects/:pid/schema returns the version; MCP get_schema too' })
    if (ifVersion === current) return
    const typeIn = (def: SchemaDefinition | undefined) => def?.types?.find((t) => t?.name === name) ?? null
    const then = ifVersion > current ? undefined : ifVersion === 0 ? { types: [] } : this.admin.schemaVersion(projectId, ifVersion)
    const now = typeIn(this.admin.schema(projectId).definition)
    if (then && stableStringify(typeIn(then)) === stableStringify(now)) return
    const since = this.admin.schemaVersions(projectId).filter((v) => v.version > ifVersion).reverse()
    const by = since.find((v) => Array.isArray(v.changes) && (v.changes as SchemaChange[]).some((c) => c?.path === name || c?.path?.startsWith(`${name}.`))) ?? since[since.length - 1]
    throw new SepareError(409, 'schema_type_changed', `Type "${name}" was changed after schema version ${ifVersion} (now version ${current}${by ? `, by ${by.author}` : ''})`, {
      details: { type: name, ifVersion, version: current, ...(by ? { changedIn: by.version, changedBy: by.author, changedAt: by.createdAt } : {}) },
      hint: `Read the type again (GET /v1/projects/:pid/schema, MCP get_schema), apply your change to it and send it with ifVersion ${current}; leaving ifVersion out replaces the type as it is now`,
    })
  }

  #assertNotPluginType(projectId: string, name: string) {
    const owner = this.pluginTypeNames(projectId).get(name)
    if (owner) throw new SepareError(409, 'plugin_type', `Type "${name}" is provided by the plugin "${owner}" and cannot be edited`, { hint: 'Disable the plugin, or define your own type with a different name' })
  }
}

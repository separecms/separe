// Desk structure storage: the current tree lives in project settings (`settings.structure`, null = generated default),
// every save is recorded in structure_versions.
import { hiddenSig } from '../content/views.ts'
import { withoutTemplates } from '../content/visibility.ts' // TES-482 (N1): templates are in no desk list
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Project, ProjectSettings } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { assertSchemaWrite, type SchemaWriteVia } from '../schema/owner.ts' // 0.17
import { nowIso } from '../lib/ids.ts'
import { stableStringify } from '../lib/json.ts'
import { checkStructure, errorsOf, normalizeStructure } from './validate.ts'
import { defaultStructure } from './defaults.ts'
import { pinnedTypes } from './pins.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121
import { StructureResolver, type SiteInfo } from './resolve.ts'
import { structureCoverage, type StructureCoverage } from './coverage.ts'
import type { Actor } from '../activity/log.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { can, type Access } from '../auth/permissions.ts'
import type { ResolveResult, Structure, StructureIssue } from './types.ts'
import { moduleEnabled } from '../modules.ts' // 0.54: form types join the desk while the forms module is off

type Settings = ProjectSettings & { structure?: Structure | null; structureVersion?: number; sites?: SiteInfo[] }

export interface StructureState {
  /** "custom" when the project defines a structure, "default" when it is generated from the schema. */
  source: 'custom' | 'default'
  version: number
  structure: Structure
  /** The stored tree (null for the default). */
  custom: Structure | null
  updatedAt: string | null
  updatedBy: string | null
  /** Who wrote the current version, for people: a member's name or email, a token's label, or "separe.structure.json". */
  updatedByLabel: string | null
  /** How the current version was written: "code" (schema deploy), "live", "system" (repair) or "file"; null when not recorded. */
  updatedVia: StructureWriteVia | null
}
/** How a Structure version was written (recorded since 0.33; older versions have none). */
export type StructureWriteVia = 'code' | 'live' | 'system'
export interface StructureSaveResult {
  saved: boolean
  dryRun: boolean
  version: number
  source: 'custom' | 'default'
  structure: Structure
  warnings: StructureIssue[]
  /** TES-343 (reset): the stored Structure's problems that the reset removes. */
  problems?: StructureIssue[]
}

interface StructureWriteOptions {
  author: string
  dryRun?: boolean
  ifVersion?: number
  /** 0.17: "live" (default; refused while the code owns the schema), "code" (schema deploy) or "system". */
  via?: SchemaWriteVia
  takeover?: boolean
  /** Who saves, for the activity log (structure.updated, structure.reset); deploys from code and the seed record nothing. */
  actor?: Actor
  /** 2026-12-02: the schema the default Structure is generated from (a deploy's dry run: the schema it deploys). */
  schema?: SchemaIndex
}

const services = new WeakMap<App, StructureService>()
/** The structure service of an app (created on first use; no wiring in the composition root needed). */
export function structureService(app: App): StructureService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new StructureService(app)))
  return s
}

class StructureService {
  app: App
  constructor(app: App) { this.app = app }

  #settings(project: Project): Settings { return project.settings as Settings }
  /** `access`: the reader; a token without admin gets no email as `updatedByLabel` (TES-450, as in the activity log). */
  state(projectId: string, access?: Access): StructureState {
    const project = this.app.project(projectId)
    const s = this.#settings(project)
    const custom = s.structure ? normalizeStructure(s.structure) : null
    const last = this.app.admin.db.prepare('SELECT author, created_at, via FROM structure_versions WHERE project_id = ? ORDER BY version DESC LIMIT 1').get(projectId) as { author: string; created_at: string; via: string | null } | undefined
    return {
      source: custom ? 'custom' : 'default',
      version: s.structureVersion ?? 0,
      structure: custom ?? defaultStructure(this.app.schemas.get(projectId), project, { formsOff: !moduleEnabled(this.app, 'forms', projectId) }),
      custom,
      updatedAt: last?.created_at ?? null,
      updatedBy: last?.author ?? null,
      updatedByLabel: last ? this.#authorLabel(projectId, last.author, !!access && access.principal.kind === 'token' && !can(access, 'admin')) : null,
      updatedVia: (last?.via as StructureWriteVia | null | undefined) ?? null,
    }
  }

  /** A person-readable author: member name or email, or token label. */
  #authorLabel(projectId: string, author: string, noEmail = false): string | null {
    if (author === 'code') return 'separe.config.ts'
    const a = authorLabels(this.app, projectId, { email: !noEmail })(author) // 0.121: the one author resolver
    return a.kind === 'token' ? `Token "${a.name}"` : a.name
  }

  /** Which document types a Structure (default: the one in use) reaches, and which ones editors cannot open from Content. */
  coverage(projectId: string, structure?: Structure): StructureCoverage {
    return structureCoverage(structure ?? this.state(projectId).structure, this.app.schemas.get(projectId))
  }

  /** Validate without saving. */
  check(projectId: string, input: unknown): StructureIssue[] {
    const project = this.app.project(projectId)
    return checkStructure(input, this.app.schemas.get(projectId), { sites: siteIds(project) })
  }

  save(projectId: string, input: unknown, opts: StructureWriteOptions): StructureSaveResult {
    this.#guard(projectId, opts)
    const issues = this.check(projectId, input)
    const errors = errorsOf(issues)
    if (errors.length) {
      throw new SepareError(422, 'invalid_structure', `Structure has ${errors.length} problem(s)`, {
        details: issues, hint: 'Fix the listed paths. Item kinds: group, type, list, document, dynamic, divider, link, tool, documentTypes (see docs/guides/structure.md)',
      })
    }
    const structure = normalizeStructure(input)!
    return this.#commit(projectId, structure, issues, opts)
  }

  /**
   * Back to the structure generated from the schema. TES-343: `repair` lets an admin reset a code-owned Structure that
   * points at missing document types (Content skips those items); the next `separe schema deploy` sets it from code again.
   */
  reset(projectId: string, opts: StructureWriteOptions & { repair?: boolean }): StructureSaveResult {
    const problems = this.problems(projectId)
    if (opts.repair && (opts.via ?? 'live') === 'live' && this.app.schemas.owner(projectId) === 'code') {
      if (!problems.length) {
        throw new SepareError(409, 'schema_managed_in_code', 'The Structure is managed in code and has no problems to repair', { details: { owner: 'code' },
          hint: 'Change `structure` in separe.config.ts and run `separe schema deploy`; repair is only for a deployed Structure that points at missing document types' })
      }
      return { ...this.#commit(projectId, null, problems, { ...opts, via: 'system' }), problems }
    }
    this.#guard(projectId, opts)
    return { ...this.#commit(projectId, null, problems, opts), problems }
  }

  /** TES-343: problems of the stored custom Structure against the current schema (errors only; empty for the default). */
  problems(projectId: string): StructureIssue[] {
    const project = this.app.project(projectId)
    const custom = this.#settings(project).structure
    return custom ? errorsOf(checkStructure(normalizeStructure(custom), this.app.schemas.get(projectId), { sites: siteIds(project) })) : []
  }

  /** 0.17: the Structure has the schema's owner: deployed from code (`separe schema deploy`), or edited live after a takeover. */
  #guard(projectId: string, opts: StructureWriteOptions) {
    const via = opts.via ?? 'live'
    if (via === 'live' || !opts.dryRun) assertSchemaWrite(this.app.admin, projectId, via, { takeover: opts.takeover, what: 'The Structure' })
  }

  #commit(projectId: string, structure: Structure | null, warnings: StructureIssue[], opts: StructureWriteOptions): StructureSaveResult {
    const cur = this.state(projectId)
    if (opts.ifVersion !== undefined && opts.ifVersion !== null && Number(opts.ifVersion) !== cur.version) {
      throw new SepareError(409, 'structure_conflict', `The structure changed since you loaded it (now version ${cur.version})`, { details: { version: cur.version }, hint: 'Reload, re-apply your change and save again' })
    }
    const unchanged = stableStringify(cur.custom) === stableStringify(structure)
    const project = this.app.project(projectId)
    const result: StructureSaveResult = {
      saved: false, dryRun: !!opts.dryRun, version: cur.version, source: structure ? 'custom' : 'default',
      structure: structure ?? defaultStructure(opts.schema ?? this.app.schemas.get(projectId), project, { formsOff: !moduleEnabled(this.app, 'forms', projectId) }), warnings,
    }
    if (opts.dryRun || unchanged) return result
    result.version = this.#write(projectId, structure, opts.author, opts.via ?? 'live')
    result.saved = true
    if (opts.actor) this.app.activity.record({ action: structure ? 'structure.updated' : 'structure.reset', projectId, actor: opts.actor, target: { type: 'structure', id: String(result.version) }, details: { version: result.version, source: result.source } })
    return result
  }

  #write(projectId: string, structure: Structure | null, author: string, via: StructureWriteVia): number {
    const project = this.app.project(projectId)
    const version = (this.#settings(project).structureVersion ?? 0) + 1
    const db = this.app.admin.db
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO structure_versions (project_id, version, structure, author, created_at, via) VALUES (?, ?, ?, ?, ?, ?)')
        .run(projectId, version, structure ? JSON.stringify(structure) : null, author, nowIso(), via)
      this.app.admin.updateProject(projectId, { settings: { structure, structureVersion: version } as Partial<ProjectSettings> })
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    return version
  }

  versions(projectId: string): { version: number; author: string; createdAt: string; source: 'custom' | 'default'; via: StructureWriteVia | null }[] {
    return (this.app.admin.db.prepare('SELECT version, author, created_at, via, structure IS NULL AS isDefault FROM structure_versions WHERE project_id = ? ORDER BY version DESC LIMIT 100').all(projectId) as any[])
      .map((r) => ({ version: r.version, author: r.author, createdAt: r.created_at, source: r.isDefault ? 'default' : 'custom', via: r.via ?? null }))
  }
  version(projectId: string, version: number): Structure | null | undefined {
    const r = this.app.admin.db.prepare('SELECT structure FROM structure_versions WHERE project_id = ? AND version = ?').get(projectId, version) as { structure: string | null } | undefined
    if (!r) return undefined
    return r.structure ? JSON.parse(r.structure) : null
  }

  /** Resolve a desk path for a principal (callers check permissions first). */
  /** `inspect`: rows carry their JSON `source` path and the result adds `coverage` (Settings › Structure, agents). */
  resolve(ctx: Ctx, path: string[], opts: { site?: string; structure?: Structure; inspect?: boolean } = {}): ResolveResult {
    const st = this.state(ctx.project.id)
    const schema = this.app.schemas.get(ctx.project.id)
    let structure = opts.structure ?? st.structure
    let warnings: StructureIssue[] | undefined
    if (!opts.structure && st.custom) {
      // A stored structure may have gone stale (a type was deleted); unusable items are skipped and reported.
      const all = checkStructure(st.custom, schema, { sites: siteIds(ctx.project) })
      const errors = errorsOf(all)
      // TES-343: every skipped item carries a code (unknown_type, or invalid_item) so the Studio can count them for admins.
      if (errors.length) warnings = errors.map((e) => ({ ...e, code: e.code ?? 'invalid_item', level: 'warning' as const }))
      // Inspect mode also lists the validator's advisory warnings (unknown fields in filters, unknown sites, …).
      if (opts.inspect) { const advisory = all.filter((i) => i.level === 'warning'); if (advisory.length) warnings = [...(warnings ?? []), ...advisory] }
    }
    const sites = Array.isArray(this.#settings(ctx.project).sites) ? this.#settings(ctx.project).sites! : []
    const hidden = this.app.content.hiddenIn(ctx) // TES-556
    const resolver = new StructureResolver({
      schema, structure, source: opts.structure ? 'custom' : st.source, version: st.version,
      view: withoutTemplates(this.app.content.view(ctx.ds, 'drafts'), this.app.content.templateTypes(ctx.ds)), datasetId: ctx.ds.id, generation: this.app.store.generation(ctx.ds),
      access: ctx.access, dataset: ctx.ds.name, sites, site: opts.site || undefined, defaultLocale: ctx.project.settings.i18n.defaultLanguage, inspect: !!opts.inspect,
      pinned: pinnedTypes(ctx.project.settings), // TES-883
      ...(hidden.size ? { hidden: { ids: hidden, sig: hiddenSig(hidden) } } : {}),
    })
    const r = resolver.resolve(path)
    if (opts.inspect) r.coverage = structureCoverage(structure, schema)
    if (warnings) r.warnings = [...warnings, ...(r.warnings ?? [])]
    return r
  }
}

function siteIds(project: Project): string[] | undefined {
  const sites = (project.settings as Settings).sites
  return Array.isArray(sites) ? sites.map((s) => s?.id).filter((x): x is string => typeof x === 'string') : undefined
}

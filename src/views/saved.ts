// TES-517 (B8): the one service for saved views. A saved view is a named definition of what a screen shows, stored in
// saved_views (src/views/store.ts) under one of three kinds:
//   documents   table, board, list, gallery, calendar, timeline, map, chart and form views of a document type in a
//               dataset   (src/views/service.ts, 0.54 TES-448; src/views/layouts.ts, TES-522)
//   activity    saved filters of an activity log: project, organization or instance   (src/views/filters.ts, TES-485)
//   analytics   saved filters of analytics: project or instance
//   pin         TES-779: a person's pins of the calm Studio's sidebar in a project   (src/views/pins.ts)
// Each kind keeps its own rules for who may read and save and what a definition holds; this file finds the place a
// request names (`scope`, `dataset`) and hands over. Routes: src/server/routes/saved-views.ts; MCP: list_views,
// upsert_view and delete_view with `kind` (src/mcp/tools/views.ts).
import { assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (security review)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { ViewService } from './service.ts'
import { SavedFilters } from './filters.ts'
import { Pins } from './pins.ts'
import { SAVED_VIEW_KINDS, type SavedViewKind } from './store.ts'
import type { ViewInput } from './service.ts'

/** Who asks, with the access checks of the surface they came through (HTTP helpers). */
export interface ViewCaller {
  principal: Principal
  /** The caller's access to a project (404 when the project does not exist). */
  access(projectId: string): Access
  /** Throws 401 or 403 unless the access holds the permission. */
  need(a: Access, perm: string, dataset?: string): void
  /** Throws unless the caller is the instance admin. */
  instanceAdmin(): void
}
/** Where a view lives: `scope` project:<id>, organization:<id> or instance; documents views also name a dataset. */
export interface ViewPlace { scope?: string; dataset?: string }

const KIND_HINT = `kind is one of ${SAVED_VIEW_KINDS.join(', ')}`
export function viewKind(v: unknown): SavedViewKind {
  if (!(SAVED_VIEW_KINDS as readonly unknown[]).includes(v)) throw badRequest(`Unknown view kind "${String(v ?? '').slice(0, 40)}"`, { kind: String(v ?? '').slice(0, 40) }, KIND_HINT)
  return v as SavedViewKind
}

export class SavedViews {
  app: App
  documents: ViewService
  filters: SavedFilters
  pins: Pins
  constructor(app: App) {
    this.app = app
    this.documents = new ViewService(app)
    this.filters = new SavedFilters(app)
    this.pins = new Pins(app)
  }

  /** The dataset a documents view belongs to, with the caller's access. */
  #ctx(caller: ViewCaller, kind: 'documents', at: ViewPlace): Ctx {
    const m = /^project:([A-Za-z0-9_-]{1,64})$/.exec(at.scope ?? '')
    if (!m) throw badRequest(`${kind} views belong to a dataset of a project: scope must be project:<id>`, { scope: String(at.scope ?? '').slice(0, 80) }, 'Pass scope=project:<id> and, for another dataset than the default one, dataset=<name>')
    const access = caller.access(m[1])
    const project = this.app.project(access.projectId)
    const ds = this.app.dataset(project, at.dataset || undefined)
    caller.need(access, 'content:read', ds.name)
    return { project, ds, access }
  }

  /**
   * The views of a place the caller may see. `type` narrows documents views to one document type; TES-522 (0.77): the
   * answer then carries the type's database header too (`header`).
   */
  list(caller: ViewCaller, kind: SavedViewKind, at: ViewPlace & { type?: string } = {}): { views: unknown[] } {
    if (kind === 'documents') return this.documents.list(this.#ctx(caller, kind, at), at.type || undefined)
    if (kind === 'pin') return this.pins.list(caller, at.scope || undefined)
    return this.filters.list(caller, kind, at.scope || undefined)
  }

  get(caller: ViewCaller, kind: SavedViewKind, id: string, at: ViewPlace = {}): { view: unknown } {
    if (kind === 'documents') return { view: this.documents.get(this.#ctx(caller, kind, at), id) }
    if (kind === 'pin') return this.pins.get(caller, id, at.scope || undefined)
    return this.filters.get(caller, kind, id, at.scope || undefined)
  }

  /**
   * Create or replace a view; `dryRun` checks it and returns what would be stored. Documents views are saved under an
   * id; an activity or analytics filter without an id is saved under its name.
   */
  save(caller: ViewCaller, kind: SavedViewKind, id: string | undefined, input: unknown, at: ViewPlace & { dryRun?: boolean } = {}): { view: unknown; created: boolean } {
    const dryRun = !!at.dryRun
    if (kind === 'activity' || kind === 'analytics') return this.filters.save(caller, kind, id, input, { scope: at.scope || undefined, dryRun })
    if (kind === 'pin') return this.pins.save(caller, id, input, { scope: at.scope || undefined, dryRun })
    if (id === undefined) throw new SepareError(400, 'bad_request', `A ${kind} view is saved under an id`, { hint: `PUT /v1/views/${kind}/<id>, or POST with "id" in the body (1–64 letters, digits, _ or -)` })
    const ctx = this.#ctx(caller, kind, at)
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SepareError(400, 'bad_request', 'Body must be a view object', { hint: 'Body: { "type", "name", "kind": "table" | "board" | "list" | "gallery" | "calendar" | "timeline" | "map" | "chart" | "form", "columns"?, "sort"?, "filter"?, "groupBy"?, "cover"?, "cardSize"?, "date"?, "endDate"?, "geo"?, "chart"?, "template"?, "position"?, "personal"?, "dryRun"? }' })
    const r = this.documents.put(ctx, id, input as ViewInput, { dryRun })
    if (!dryRun) this.app.activity.record({ action: 'view.saved', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'view', id, label: r.view.name } })
    return r
  }

  delete(caller: ViewCaller, kind: SavedViewKind, id: string, at: ViewPlace & { dryRun?: boolean } = {}): unknown {
    assertNotAiDestroy('delete a saved view', { id }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    const dryRun = !!at.dryRun
    if (kind === 'activity' || kind === 'analytics') return this.filters.delete(caller, kind, id, { scope: at.scope || undefined, dryRun })
    if (kind === 'pin') return this.pins.delete(caller, id, { scope: at.scope || undefined, dryRun })
    const ctx = this.#ctx(caller, kind, at)
    const r = this.documents.delete(ctx, id, { dryRun })
    if (!dryRun) this.app.activity.record({ action: 'view.deleted', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'view', id, label: r.view.name } })
    return r
  }
}

// TES-779: pins of the calm Studio, kind `pin` of saved_views (src/views/store.ts; migration 052_pins.sql). A person
// pins up to PIN_LIMIT documents, views, Structure places or tools per project; the calm sidebar lists them under
// "Pinned". Pins are private to whoever made them (a person, or a token for an agent): another caller gets 404, an
// anonymous one 401. Routes: /v1/views/pin (src/server/routes/saved-views.ts); MCP: list_views, upsert_view and
// delete_view with kind "pin" (src/mcp/tools/views.ts).
//
// A row: scope project:<id>, owner the principal key, name the target key, config { target, label?, dataset? },
// position the order in the sidebar. The target keys:
//   doc:<type>/<id>        a document (in `dataset`, default: the project's default dataset)
//   view:<type>/<view id>  a view of a document type (a saved one or default.<type>.<layout>)
//   place:<path>           a place of the Content structure (the segments after content/ in a Studio URL)
//   tool:<id>              a tool of the sidebar (dashboard, media, releases, …) or a plugin's tool (<plugin>/<tool>)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/evaluate.ts'
import { SepareError, badRequest, unauthorized } from '../lib/errors.ts'
import { principalKey } from '../auth/permissions.ts'
import { isObj } from '../lib/json.ts'
import { newId } from '../lib/ids.ts'
import { baseOf, draftOf } from '../lib/names.ts'
import { documentTitle } from '../schema/title.ts'
import { SavedViewStore, type StoredView } from './store.ts'
import type { ViewCaller } from './saved.ts'

/** At most this many pins per person and project (the calm sidebar's room). */
export const PIN_LIMIT = 7
export const PIN_KINDS = ['doc', 'view', 'place', 'tool'] as const
export type PinKind = (typeof PIN_KINDS)[number]

interface PinConfig { target: string; label?: string; dataset?: string }
export interface Pin {
  id: string
  target: string
  kind: PinKind
  /** What the sidebar shows: the label given when pinning, else the document's title or the target. */
  label: string
  dataset?: string
  position: number
  /** false: the target is gone or no longer readable (the Studio lists it in More as unavailable). */
  available: boolean
  createdAt: string
  updatedAt: string
}

const TARGET_HINT = 'A target is doc:<type>/<id>, view:<type>/<view id>, place:<structure path> or tool:<tool id> (a plugin tool: tool:<plugin>/<tool>)'
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/
const DOC_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/
const VIEW = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const SEG = /^[^/\s?#]{1,128}$/
const TOOL = /^[a-z0-9][a-z0-9_-]{0,63}(\/[a-z0-9][a-z0-9_-]{0,63})?$/

const invalid = (message: string, target: unknown) =>
  new SepareError(422, 'pin_target_invalid', message, { details: { target: String(target ?? '').slice(0, 120) }, hint: TARGET_HINT })

/** The kind and parts of a target key, or a 422 pin_target_invalid. */
export function parsePinTarget(v: unknown): { kind: PinKind; target: string; type?: string; id?: string; path?: string[] } {
  if (typeof v !== 'string' || !v.trim()) throw invalid('target is required', v)
  const target = v.trim()
  if (target.length > 600) throw invalid('target is too long', target)
  const i = target.indexOf(':')
  const kind = target.slice(0, i) as PinKind
  const rest = target.slice(i + 1)
  if (i < 0 || !(PIN_KINDS as readonly string[]).includes(kind)) throw invalid(`Unknown pin target "${target.slice(0, 60)}"`, target)
  if (kind === 'doc' || kind === 'view') {
    const [type, id, ...more] = rest.split('/')
    const idOk = kind === 'doc' ? DOC_ID.test(baseOf(id ?? '')) : VIEW.test(id ?? '')
    if (more.length || !NAME.test(type ?? '') || !idOk) throw invalid(`A ${kind} target is ${kind}:<type>/<${kind === 'doc' ? 'id' : 'view id'}>`, target)
    return { kind, target: `${kind}:${type}/${kind === 'doc' ? baseOf(id) : id}`, type, id: kind === 'doc' ? baseOf(id) : id }
  }
  if (kind === 'place') {
    const path = rest.split('/')
    if (!path.length || path.length > 12 || !path.every((s) => SEG.test(s))) throw invalid('A place target is place:<structure path>, e.g. place:blog/posts', target)
    return { kind, target, path }
  }
  if (!TOOL.test(rest)) throw invalid('A tool target is tool:<tool id>, e.g. tool:media, or tool:<plugin>/<tool>', target)
  return { kind, target }
}

type Row = StoredView<PinConfig>
const PROJECT_SCOPE = /^project:([A-Za-z0-9_-]{1,64})$/

export class Pins {
  app: App
  constructor(app: App) { this.app = app }
  get #store() { return new SavedViewStore(this.app.admin.db) }

  #owner(caller: ViewCaller): string {
    const key = principalKey(caller.principal)
    if (!key) throw unauthorized('Sign in or use a token to pin')
    return key
  }

  /** The project of a scope, with the caller's read access to it (a dataset named in `dataset`, else the default). */
  #ctx(caller: ViewCaller, scope: string | undefined, dataset?: string): Ctx {
    const m = PROJECT_SCOPE.exec(scope ?? '')
    if (!m) throw badRequest('Pins belong to a project: scope must be project:<id>', { scope: String(scope ?? '').slice(0, 80) }, 'Pass scope=project:<id>')
    const access = caller.access(m[1])
    const project = this.app.project(access.projectId)
    const ds = this.app.dataset(project, dataset || undefined)
    caller.need(access, 'content:read', ds.name)
    return { project, ds, access }
  }

  /** The readable version of a document (the draft first), or null. */
  #doc(ctx: Ctx, id: string): Doc | null {
    const raw = this.app.store.load(ctx.ds)
    const readable = (d: Doc | undefined) => (d && this.app.content.canRead(ctx, d) ? d : null)
    return readable(raw.get(draftOf(id))) ?? readable(raw.get(baseOf(id)))
  }

  /** Does the target still exist for this caller, and what is its label? */
  #resolve(caller: ViewCaller, scope: string, r: Row): { available: boolean; label: string } {
    const given = r.config.label?.trim()
    let t: ReturnType<typeof parsePinTarget>
    try { t = parsePinTarget(r.config.target ?? r.name) } catch { return { available: false, label: given || r.name } }
    if (t.kind !== 'doc' && t.kind !== 'view') return { available: true, label: given || t.target.slice(t.target.indexOf(':') + 1) }
    let ctx: Ctx
    try { ctx = this.#ctx(caller, scope, r.config.dataset) } catch { return { available: false, label: given || t.target } }
    if (!this.app.content.canReadType(ctx, t.type!)) return { available: false, label: given || t.target }
    if (t.kind === 'view') return { available: true, label: given || t.id! }
    const doc = this.#doc(ctx, t.id!)
    if (!doc || String(doc._type) !== t.type) return { available: false, label: given || t.id! }
    return { available: true, label: given || documentTitle(this.app.schemas.get(ctx.project.id).get(t.type!), doc, ctx.project.settings.i18n.defaultLanguage, { max: 120 }) || t.id! }
  }

  #out(caller: ViewCaller, scope: string, r: Row, resolved = this.#resolve(caller, scope, r)): Pin {
    const kind = (r.config.target ?? r.name).split(':')[0] as PinKind
    return { id: r.id, target: r.config.target ?? r.name, kind, label: resolved.label, ...(r.config.dataset ? { dataset: r.config.dataset } : {}), position: r.position, available: resolved.available, createdAt: r.createdAt, updatedAt: r.updatedAt }
  }

  /** One of the caller's pins by id or target (404 otherwise, also for someone else's pin). */
  #mine(owner: string, scope: string, idOrTarget: string): Row {
    const r = this.#store.find<PinConfig>('pin', scope, owner, idOrTarget)
    if (!r || r.owner !== owner) throw new SepareError(404, 'view_not_found', `Pin ${idOrTarget.slice(0, 80)} not found`, { hint: 'GET /v1/views/pin?scope=project:<id> (MCP list_views kind "pin") lists yours' })
    return r
  }

  #rows(owner: string, scope: string): Row[] {
    return this.#store.list<PinConfig>('pin', scope, owner).filter((r) => r.owner === owner).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
  }

  /** The caller's pins of a project, in sidebar order. */
  list(caller: ViewCaller, scope?: string): { views: Pin[]; limit: number } {
    const owner = this.#owner(caller)
    this.#ctx(caller, scope)
    return { views: this.#rows(owner, scope!).map((r) => this.#out(caller, scope!, r)), limit: PIN_LIMIT }
  }

  get(caller: ViewCaller, id: string, scope?: string): { view: Pin } {
    const owner = this.#owner(caller)
    this.#ctx(caller, scope)
    return { view: this.#out(caller, scope!, this.#mine(owner, scope!, id)) }
  }

  /**
   * Pin a target, or change a pin (`id`: its id or target): its label and position. Pinning a target that is pinned
   * already returns that pin (created: false). The 8th pin is a 409 pin_limit.
   */
  save(caller: ViewCaller, id: string | undefined, input: unknown, opts: { scope?: string; dryRun?: boolean } = {}): { view: Pin; created: boolean; dryRun?: true } {
    const owner = this.#owner(caller)
    if (!isObj(input)) throw badRequest('Body must be an object: { "target", "label"?, "position"?, "dataset"? }', undefined, TARGET_HINT)
    const scope = opts.scope
    const base = this.#ctx(caller, scope, typeof input.dataset === 'string' ? input.dataset : undefined)
    const byId = id === undefined ? null : this.#mine(owner, scope!, id)
    const t = parsePinTarget(input.target ?? byId?.config.target)
    if (byId && t.target !== byId.config.target) throw badRequest('A pin keeps its target; unpin it and pin the new one', { target: t.target }, 'DELETE /v1/views/pin/<id>, then POST /v1/views/pin { target }')
    let label: string | undefined
    if (input.label !== undefined && input.label !== null) {
      if (typeof input.label !== 'string' || input.label.length > 120 || /[\r\n]/.test(input.label)) throw badRequest('label must be one line of at most 120 characters')
      label = input.label.trim() || undefined
    } else label = byId?.config.label
    if (input.position !== undefined && (!Number.isInteger(input.position) || (input.position as number) < 0 || (input.position as number) > 1000)) throw badRequest('position must be a whole number from 0')
    // The target must be there for the caller now: a readable document of that type, or a type it may read.
    if (t.kind === 'doc' || t.kind === 'view') {
      if (!this.app.schemas.get(base.project.id).get(t.type!) || !this.app.content.canReadType(base, t.type!)) throw invalid(`No document type "${t.type}" you can read`, t.target)
      if (t.kind === 'doc') { const d = this.#doc(base, t.id!); if (!d || String(d._type) !== t.type) throw invalid(`No ${t.type} document "${t.id}" you can read in ${base.ds.name}`, t.target) }
    }
    const store = this.#store
    const rows = this.#rows(owner, scope!)
    const existing = byId ?? rows.find((r) => (r.config.target ?? r.name) === t.target) ?? null
    if (!existing && rows.length >= PIN_LIMIT) throw new SepareError(409, 'pin_limit', `At most ${PIN_LIMIT} pins per person and project`, { details: { limit: PIN_LIMIT }, hint: 'Unpin one first: delete_view { kind: "pin", id } (DELETE /v1/views/pin/<id>)' })
    const last = rows.length ? Math.max(...rows.map((r) => r.position)) + 1 : 0
    const config: PinConfig = { target: t.target, ...(label ? { label } : {}), ...(t.kind === 'doc' ? { dataset: existing?.config.dataset ?? base.ds.name } : {}) }
    const row = { kind: 'pin' as const, scope: scope!, id: existing?.id ?? newId('pin'), owner, name: t.target, config, position: existing?.position ?? last }
    if (opts.dryRun) {
      const now = new Date().toISOString()
      const draft: Row = { ...row, type: null, layout: null, createdBy: null, updatedBy: null, createdAt: existing?.createdAt ?? now, updatedAt: now }
      return { view: this.#out(caller, scope!, draft), created: !existing, dryRun: true }
    }
    if (existing && !byId && input.label === undefined && input.position === undefined) return { view: this.#out(caller, scope!, existing), created: false }
    // A new position renumbers the list (0, 1, 2, …) with the pin at that place, so the order has no ties.
    if (typeof input.position === 'number') {
      const order = rows.filter((r) => r.id !== row.id)
      const at = Math.min(input.position as number, order.length)
      order.forEach((r, i) => { const want = i < at ? i : i + 1; if (r.position !== want) store.put({ ...r, position: want }, null) })
      row.position = at
    }
    return { view: this.#out(caller, scope!, store.put(row, null)), created: !existing }
  }

  /** Unpin by id or target (only the caller's own pins). */
  delete(caller: ViewCaller, id: string, opts: { scope?: string; dryRun?: boolean } = {}): { deleted: boolean; view: Pin; dryRun?: true } {
    const owner = this.#owner(caller)
    this.#ctx(caller, opts.scope)
    const r = this.#mine(owner, opts.scope!, id)
    const view = this.#out(caller, opts.scope!, r)
    if (opts.dryRun) return { deleted: false, view, dryRun: true }
    this.#store.delete('pin', r.scope, r.id)
    return { deleted: true, view }
  }
}

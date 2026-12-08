// TES-522 (0.77): the database header of a document type: the cover image and the description shown above the views of
// the type's database (the full-width database in the Studio). As in Notion it belongs to the database, so every view of
// the type shows the same header; it used to be a key of each view (`header`), which is gone.
// Stored next to the type's saved views: one row of saved_views per dataset and type, kind `database`, id the type name
// (src/views/store.ts). It goes with the dataset like its views. Nothing in the schema changes.
// Reading needs read access to the type (a private or out-of-scope type is 404, as for its views); changing it needs
// content:write on the type, as a shared view does. An explicit empty description ("") is kept: the database shows no
// description instead of the type's schema description.
// Routes: GET and PATCH /v1/projects/:pid/datasets/:dataset/types/:type/header (src/server/routes/views.ts); the views list
// of a type carries it too (`header`). MCP: call_api, list_views.
import type { Ctx } from '../content/service.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { datasetScope } from './store.ts'
import { HEADER_LIMITS, IMAGE_ASSET, type ViewHeader } from './layouts.ts'
import type { ViewService } from './service.ts'

export const HEADER_KIND = 'database' as const
const HINT = 'Body: { "cover"?: "<image asset id>" | null, "description"?: "<text>" | null }. null removes a part; "" as the description shows none (not the type\'s)'
const invalid = (path: string, message: string, hint = HINT) => new SepareError(422, 'view_invalid', message, { details: { path }, hint })

/** The header of a type as the API returns it. */
export interface DatabaseHeader { type: string; header: ViewHeader; updatedAt: string | null; updatedBy: string | null }

/** A header without empty parts: a cover only when there is one, a description when it is a string ("" included). */
export function cleanHeader(h: unknown): ViewHeader {
  if (!isObj(h)) return {}
  return { ...(typeof h.cover === 'string' && h.cover ? { cover: h.cover } : {}), ...(typeof h.description === 'string' ? { description: h.description } : {}) }
}

/**
 * The parts a request changes, checked: `cover` an image asset id (null or "" removes it), `description` plain text of
 * at most 2,000 characters, trimmed ("" kept; null removes it). Unknown keys are refused.
 */
export function headerPatch(input: unknown): { cover?: string | null; description?: string | null } {
  if (!isObj(input)) throw invalid('', 'The header is an object { cover?, description? }')
  const out: { cover?: string | null; description?: string | null } = {}
  for (const k of Object.keys(input)) {
    if (k === 'dryRun') continue
    if (k !== 'cover' && k !== 'description') throw invalid(k, `Unknown header key "${k.slice(0, 40)}"`)
  }
  if ('cover' in input) {
    const c = input.cover
    if (c === null || c === '') out.cover = null
    else if (typeof c !== 'string' || !IMAGE_ASSET.test(c)) throw invalid('cover', 'cover must be an image asset id', 'Upload the image first (upload_asset, or POST …/assets/images) and pass its id, e.g. "image-<hash>-1600x900-jpg"; null removes the cover')
    else out.cover = c
  }
  if ('description' in input) {
    const d = input.description
    if (d === null) out.description = null
    else if (typeof d !== 'string' || d.length > HEADER_LIMITS.description) throw invalid('description', `description must be text of at most ${HEADER_LIMITS.description} characters`, 'One or two sentences on what the database holds; "" shows no description, null shows the type\'s')
    else out.description = d.trim()
  }
  return out
}

export class DatabaseHeaders {
  views: ViewService
  constructor(views: ViewService) { this.views = views }

  /** The stored header of a type the caller may read (the type is checked by the caller). */
  read(ctx: Ctx, type: string): DatabaseHeader {
    const row = this.views.store.get<ViewHeader>(HEADER_KIND, datasetScope(ctx.ds.id), type)
    return { type, header: cleanHeader(row?.config), updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null }
  }

  /** The header of a type; 404 when the caller cannot read the type. */
  get(ctx: Ctx, type: unknown): DatabaseHeader {
    const t = this.views.type(ctx, type)
    return this.read(ctx, t.name)
  }

  /**
   * Change the header of a type: the parts the request names (null removes one), the others kept. Needs content:write
   * on the type. A header left empty is deleted. `dryRun` checks and returns the result without saving.
   */
  set(ctx: Ctx, type: unknown, input: unknown, opts: { dryRun?: boolean } = {}): DatabaseHeader & { changed: boolean; dryRun?: true } {
    const t = this.views.type(ctx, type)
    this.views.assertWritable(ctx, t.name)
    const patch = headerPatch(input)
    const cur = this.read(ctx, t.name)
    const next: ViewHeader = { ...cur.header }
    if (patch.cover === null) delete next.cover
    else if (patch.cover !== undefined) next.cover = patch.cover
    if (patch.description === null) delete next.description
    else if (patch.description !== undefined) next.description = patch.description
    const header = cleanHeader(next)
    const changed = JSON.stringify(header) !== JSON.stringify(cur.header)
    if (opts.dryRun) return { ...cur, header, changed, dryRun: true }
    if (!changed) return { ...cur, changed }
    const scope = datasetScope(ctx.ds.id)
    if (!Object.keys(header).length) {
      this.views.store.delete(HEADER_KIND, scope, t.name)
      return { type: t.name, header, updatedAt: null, updatedBy: null, changed }
    }
    const row = this.views.store.put<ViewHeader>({ kind: HEADER_KIND, scope, id: t.name, datasetId: ctx.ds.id, owner: null, type: t.name, name: t.name, config: header }, ctx.access.author)
    return { type: t.name, header: cleanHeader(row.config), updatedAt: row.updatedAt, updatedBy: row.updatedBy, changed }
  }
}

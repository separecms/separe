// TES-517 (B8): persistence of every saved view (000_baseline.sql, table saved_views): database views of a document
// type (0.54, TES-448) and the saved filters of the activity log and analytics (TES-485).
// The rules of each kind (who may read and save, what a definition holds) are in src/views/saved.ts.
// TES-522 (0.77): the same table keeps the database header of a document type (kind `database`, one row per dataset
// and type: src/views/header.ts). It is not a saved view, so the /v1/views/:kind routes do not take that kind.
import type { DatabaseSync } from 'node:sqlite'
import { nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'

// TES-779: `pin`, a person's pins of the calm Studio's sidebar (src/views/pins.ts).
export const SAVED_VIEW_KINDS = ['documents', 'activity', 'analytics', 'pin'] as const
export type SavedViewKind = (typeof SAVED_VIEW_KINDS)[number]
/** What a row of saved_views holds: a saved view, or (TES-522) the database header of a type (`database`). */
export type StoredKind = SavedViewKind | 'database' | 'templates'

type Row = Record<string, any>

/** A stored view row. `config` is the kind's JSON definition. */
export interface StoredView<C = unknown> {
  kind: StoredKind
  /** dataset:<dataset id> (documents); project:<id>, organization:<id> or instance (activity, analytics). */
  scope: string
  id: string
  /** The principal key of a personal view's owner; null for shared views. */
  owner: string | null
  /** documents: the document type. */
  type: string | null
  /** documents: table or board. */
  layout: string | null
  name: string
  config: C
  position: number
  createdBy: string | null
  createdAt: string
  updatedBy: string | null
  updatedAt: string
}

/** The scope of the views of a dataset. */
export const datasetScope = (datasetId: string) => `dataset:${datasetId}`

const toView = (r: Row): StoredView => {
  let config: unknown = {}
  try { config = JSON.parse(r.config) } catch { /* an unreadable row shows as an empty definition */ }
  return {
    kind: r.kind, scope: r.scope, id: r.id, owner: r.owner ?? null, type: r.type ?? null, layout: r.layout ?? null, name: r.name, config, position: Number(r.position),
    createdBy: r.created_by ?? null, createdAt: r.created_at, updatedBy: r.updated_by ?? null, updatedAt: r.updated_at,
  }
}
const ORDER = 'ORDER BY type, owner IS NOT NULL, position, LOWER(name), id'

export class SavedViewStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  /**
   * The views of a scope a caller sees: the shared ones, then the personal views of `owner` (a principal key; null
   * lists shared views only). `type` narrows to one document type.
   */
  list<C = unknown>(kind: StoredKind, scope: string, owner: string | null, type?: string): StoredView<C>[] {
    const rows = type
      ? stmt(this.db, `SELECT * FROM saved_views WHERE kind = ? AND scope = ? AND type = ? AND (owner IS NULL OR owner = ?) ${ORDER}`).all(kind, scope, type, owner)
      : stmt(this.db, `SELECT * FROM saved_views WHERE kind = ? AND scope = ? AND (owner IS NULL OR owner = ?) ${ORDER}`).all(kind, scope, owner)
    return (rows as Row[]).map(toView) as StoredView<C>[]
  }

  /** Every view of a kind that belongs to `owner`, in any scope (the saved filters of a person). */
  owned<C = unknown>(kind: StoredKind, owner: string): StoredView<C>[] {
    return (stmt(this.db, 'SELECT * FROM saved_views WHERE kind = ? AND owner = ? ORDER BY LOWER(name), id').all(kind, owner) as Row[]).map(toView) as StoredView<C>[]
  }

  get<C = unknown>(kind: StoredKind, scope: string, id: string): StoredView<C> | null {
    const r = stmt(this.db, 'SELECT * FROM saved_views WHERE kind = ? AND scope = ? AND id = ?').get(kind, scope, id) as Row | undefined
    return r ? toView(r) as StoredView<C> : null
  }

  /** A personal view of `owner` by its id or, failing that, its name. */
  find<C = unknown>(kind: StoredKind, scope: string, owner: string, idOrName: string): StoredView<C> | null {
    const r = stmt(this.db, 'SELECT * FROM saved_views WHERE kind = ? AND scope = ? AND owner = ? AND (id = ? OR name = ?) ORDER BY (id = ?) DESC LIMIT 1').get(kind, scope, owner, idOrName, idOrName, idOrName) as Row | undefined
    return r ? toView(r) as StoredView<C> : null
  }

  /** How many shared views (owner null) or personal views of `owner` a scope has; `type` counts one document type. */
  count(kind: StoredKind, scope: string, owner: string | null, type?: string): number {
    const who = owner === null ? 'owner IS NULL' : 'owner = ?'
    const args = [kind, scope, ...(owner === null ? [] : [owner]), ...(type ? [type] : [])]
    const r = stmt(this.db, `SELECT COUNT(*) AS n FROM saved_views WHERE kind = ? AND scope = ? AND ${who}${type ? ' AND type = ?' : ''}`).get(...args) as Row
    return Number(r.n)
  }

  /** The position after the last view of a type (shared and personal views share the tab order). */
  nextPosition(kind: StoredKind, scope: string, type: string): number {
    const r = stmt(this.db, 'SELECT MAX(position) AS p FROM saved_views WHERE kind = ? AND scope = ? AND type = ?').get(kind, scope, type) as Row | undefined
    return r?.p === null || r?.p === undefined ? 0 : Number(r.p) + 1
  }

  /** Create or replace a view; returns the stored row. `datasetId` ties a dataset's views to it (they go with the dataset). */
  put<C = unknown>(v: { kind: StoredKind; scope: string; id: string; datasetId?: string | null; owner: string | null; type?: string | null; layout?: string | null; name: string; config: C; position?: number }, author: string | null): StoredView<C> {
    const now = nowIso()
    stmt(this.db, `INSERT INTO saved_views (kind, scope, id, dataset_id, owner, type, layout, name, config, position, created_by, created_at, updated_by, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (kind, scope, id) DO UPDATE SET owner = excluded.owner, type = excluded.type, layout = excluded.layout, name = excluded.name, config = excluded.config,
        position = excluded.position, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(v.kind, v.scope, v.id, v.datasetId ?? null, v.owner, v.type ?? null, v.layout ?? null, v.name, JSON.stringify(v.config), v.position ?? 0, author, now, author, now)
    return this.get<C>(v.kind, v.scope, v.id)!
  }

  delete(kind: StoredKind, scope: string, id: string): boolean {
    const r = stmt(this.db, 'DELETE FROM saved_views WHERE kind = ? AND scope = ? AND id = ?').run(kind, scope, id) as { changes?: number | bigint }
    return Number(r.changes ?? 0) > 0
  }
}

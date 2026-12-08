// The document mirror and writes by other processes (2026-12-02). A server answers content reads from an in-memory
// mirror of each dataset (./sqlite/content-store.ts). Another process that commits to the same database (the server
// CLI in local mode: `backup restore`, `dataset import`, `migration run`, `separe-server api` without --url; a second
// server on the same Postgres database during a deploy) changes the documents behind it. This feed tells the store
// which datasets another process changed, so it drops their mirrors (reloaded on the next read) and moves their
// generations (query caches, views, ETags and live queries follow).
//
// Every content commit inserts one row into `transactions` (ContentStore.commit; a dataset copy adds one too), so that
// table is the change log the feed reads:
//
// - SQLite: `PRAGMA data_version` changes only when another connection commits (this connection's own commits never
//   change it). It is read once per event-loop turn, like the read cache's (./read-cache.ts). When it moved, the rows
//   of `transactions` after the last one seen name the datasets; this connection's own rows are told apart by their
//   rowids (`committed`). Nothing else runs on the normal path.
// - Postgres: migration 032_mirror_foreign_writes.sql sends NOTIFY separe_documents for every row of `transactions`
//   (and for every move of a dataset's public content version). The connection's worker thread LISTENs, ignores the
//   notifications its own connection caused (by backend pid) and counts the others in shared memory; the main thread
//   compares the counter (no round trip) and asks the worker for the dataset ids only when it moved.
//
// A reconnect, or a change log the feed cannot follow (rows of a deleted dataset that SQLite then reuses), counts as a
// change of every dataset.
import type { DatabaseSync, StatementSync } from 'node:sqlite'

/** Datasets whose documents another process changed. `all`: the feed cannot tell which, so every dataset counts. */
export interface ForeignChanges { all: boolean; datasets: Set<string> }

export interface DocumentChangeFeed {
  /** What other processes committed since the last call; null when nothing. Cheap when nothing changed. */
  poll(): ForeignChanges | null
  /** SQLite: this connection committed the `transactions` row `rowid` (transaction `id`), so it is not another process's. */
  committed(rowid: number, id: string): void
}

/** Postgres (PgDatabase.documentChanges): the dataset ids its worker heard about since the last call. */
interface PgChanges { documentChanges(): { all: boolean; datasets: string[] } | null }

export function documentChangeFeed(db: DatabaseSync): DocumentChangeFeed {
  const pg = db as unknown as Partial<PgChanges>
  if (typeof pg.documentChanges === 'function') {
    return {
      poll: () => { const c = pg.documentChanges!(); return c && { all: c.all, datasets: new Set(c.datasets) } },
      committed: () => {},
    }
  }
  return sqliteFeed(db)
}

function sqliteFeed(db: DatabaseSync): DocumentChangeFeed {
  const dv: StatementSync = db.prepare('PRAGMA data_version')
  const version = () => Number((dv.get() as { data_version: number }).data_version)
  const rowAt = db.prepare('SELECT id FROM transactions WHERE rowid = ?')
  const after = db.prepare('SELECT rowid AS r, id, dataset_id FROM transactions WHERE rowid > ? ORDER BY rowid')
  const newest = db.prepare('SELECT rowid AS r, id FROM transactions ORDER BY rowid DESC LIMIT 1')
  let lastDv = version()
  /** The newest row seen (every row up to it is accounted for) and its transaction id, to notice a reused rowid. */
  let lastRow = 0, lastId = ''
  /** This connection's rows committed after lastRow while another connection had committed too (skipped by the next scan). */
  const own = new Set<number>()
  const toNewest = () => {
    const r = newest.get() as { r: number; id: string } | undefined
    lastRow = r ? Number(r.r) : 0
    lastId = r?.id ?? ''
    own.clear()
  }
  toNewest()
  return {
    poll() {
      const d = version()
      if (d === lastDv) return null
      lastDv = d
      // A deleted dataset takes its transaction rows along; SQLite may then give a new row the rowid of the newest one
      // seen. The feed cannot follow then, and every dataset counts as changed.
      if (lastRow && (rowAt.get(lastRow) as { id: string } | undefined)?.id !== lastId) { toNewest(); return { all: true, datasets: new Set() } }
      const datasets = new Set<string>()
      for (const r of after.iterate(lastRow) as Iterable<{ r: number; id: string; dataset_id: string }>) {
        const row = Number(r.r)
        if (!own.has(row)) datasets.add(r.dataset_id)
        lastRow = row
        lastId = r.id
      }
      own.clear() // every committed row is at most lastRow now
      return datasets.size ? { all: false, datasets } : null
    },
    committed(rowid, id) {
      // No other connection committed since the last scan: every row after lastRow is this connection's.
      if (version() === lastDv) { lastRow = rowid; lastId = id; own.clear() }
      else own.add(rowid)
    },
  }
}

// TES-878: the content store's hook lists. Modules attach to the store here (`app.store.hooks`) instead of wrapping its
// methods, so what runs around a commit, and in which order, is in one place.
//
// A commit, in order:
//   1. The guards, in the order added. A throw refuses the commit before anything else has run (the write gate:
//      src/content/gate.ts).
//   2. The before-commit hooks, in the order added. They read the dataset as it is (nothing is written yet) and write
//      nothing; one may return a function for step 4.
//   3. The store writes. Inside its transaction, after the write's own `inTransaction` (the content service's
//      in-transaction listeners, src/content/commit.ts):
//   4. the functions the before-commit hooks returned, in their order. A throw rolls the write back. A store that ran
//      no transaction runs them right after the commit.
//
// After a load, a history purge and a dropped dataset: their hooks, in the order added. A hook that must never fail the
// store's operation catches its own errors.
import type { Doc } from '../query/index.ts'
import type { Dataset, PreparedWrite } from './types.ts'
import { HookList } from '../lib/hooks.ts'

export class StoreHooks {
  /** Refuse a commit by throwing (step 1). */
  readonly guards = new HookList<(ds: Dataset, w: PreparedWrite) => void>()
  /** Read the dataset before a commit and, optionally, return what runs inside its transaction (steps 2 and 4). */
  readonly beforeCommit = new HookList<(ds: Dataset, w: PreparedWrite) => void | (() => void)>()
  /** After every read of a dataset's documents (`load`), with the map it returns. */
  readonly afterLoad = new HookList<(ds: Dataset, raw: Map<string, Doc>) => void>()
  /** After stored revisions of these ids were erased (`purgeHistory`). */
  readonly afterPurge = new HookList<(ds: Dataset, ids: string[]) => void>()
  /** After a dataset's stored content was dropped (`dropDataset`). */
  readonly afterDrop = new HookList<(ds: Dataset) => void>()

  /** The store's commit (`write`) with its hooks around it, in the order described at the top of this file. */
  commit(ds: Dataset, w: PreparedWrite, write: () => void): void {
    this.guards.run(ds, w)
    const inside = this.beforeCommit.map(ds, w).filter((f): f is () => void => typeof f === 'function')
    if (!inside.length) return write()
    let ran = false
    const own = w.inTransaction
    w.inTransaction = () => { own?.(); ran = true; for (const f of inside) f() }
    try { write() } finally { w.inTransaction = own }
    if (!ran) for (const f of inside) f()
  }
}

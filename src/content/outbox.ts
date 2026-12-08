// TES-147: transactional webhook outbox. Deliveries are enqueued inside the commit transaction,
// so a committed write always has its deliveries and a failed write never leaves any behind. The store applies
// the write to its in-memory snapshot before running the outbox (and restores it if the transaction fails), so
// the outbox reads the post-commit state.
import type { Doc } from '../query/index.ts'
import type { ContentStore, Dataset, PreparedWrite } from '../store/types.ts'

type CommitOp = 'published' | 'unpublished' | 'deleted'
/** `before` (TES-021): the published version before the write (null when it did not exist), for delta::* webhook filters. */
export interface CommitEvent { op: CommitOp; doc: Doc; transactionId: string; before?: Doc | null }

/** Commit `w`; `outbox` runs inside the store transaction when the store supports it, else right after. */
export function commitWithOutbox(store: ContentStore, ds: Dataset, w: PreparedWrite, outbox?: (inTransaction: boolean) => void): void {
  let ran = false
  if (outbox) w.inTransaction = () => { ran = true; outbox(true) }
  try {
    store.commit(ds, w)
  } finally {
    delete w.inTransaction
  }
  if (outbox && !ran) outbox(false)
}

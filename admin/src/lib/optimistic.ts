// TES-787: optimistic writes for small, safe changes (a status, an assignee, a rename, a move). The change shows in the
// TanStack Query cache (and the screen's own state) at once; the write runs through the usual route, so the server
// checks it as always; a refusal puts everything back and the toast says what failed and why (the error's hint). With
// `undo`, the done toast offers Undo (lib/undo.ts). The rules are in instant-core.ts (tested).
import { toast } from 'sonner'
import type { QueryClient } from '@tanstack/react-query'
import { errorReason } from './toast'
import { runOptimistic, type OptimisticPlan } from './instant-core'
import { undoable, type UndoOptions } from './undo'

export interface OptimisticOptions<T> extends OptimisticPlan<T> {
  /** What failed, as the error toast's title: "Could not change the status". */
  failed: string
  /** The toast once the write is done (none without it, unless `undo` is given). */
  done?: string | ((value: T) => string)
  description?: string
  /** The inverse (it gets the write's answer, e.g. the value before): the done toast offers Undo and ⌘Z runs it. */
  undo?: (value: T) => ReturnType<UndoOptions['undo']>
  /** The toast after Undo ran. */
  undone?: string
  /**
   * Rethrow a refusal instead of showing it (the cache is rolled back either way). An inverse run by Undo sets it, so
   * the Undo toast reports the failure once.
   */
  rethrow?: boolean
}

/** Runs an optimistic write; resolves to the write's value, or undefined after a refusal (already rolled back and shown). */
export async function optimistic<T>(qc: QueryClient | null, o: OptimisticOptions<T>): Promise<T | undefined> {
  const r = await runOptimistic(qc, o)
  if (!r.ok) {
    if (o.rethrow) throw r.error
    toast.error(o.failed, { description: errorReason(r.error) })
    return undefined
  }
  const done = typeof o.done === 'function' ? o.done(r.value) : o.done
  const inverse = o.undo
  if (inverse) undoable(done ?? 'Done', { undo: () => inverse(r.value), undone: o.undone, description: o.description })
  else if (done) toast.success(done, { description: o.description })
  return r.value
}

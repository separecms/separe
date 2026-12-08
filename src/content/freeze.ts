// TES-536: dataset freeze. A frozen dataset is read-only for everyone: every write is refused with 409 dataset_frozen
// and a hint. The checks sit where every write passes: the content write pipeline (dry runs too, so agents learn it
// before they try), the store commit (the backstop for imports, form intake, uploads, plugin jobs and every other
// path), asset uploads before the file is stored, and archive imports before anything is written.
//
// Freezes come from two places:
//  - an admin (PATCH /v1/projects/:pid/datasets/:name { frozen: true }, MCP update_dataset, the Studio): it stays
//    until an admin unfreezes the dataset;
//  - an operation that replaces a dataset's content (promote into it, a restore, a copy from another server, a field
//    rename or a migration run on the server): `withFreeze` freezes the datasets it writes, lets only its own writes
//    through (the bypass travels with the operation's async call chain) and unfreezes them when it ends. Its freeze
//    carries an expiry that it renews while it runs, so a crashed process cannot leave a dataset frozen for good: the
//    freeze ends by itself a few minutes later, and an admin can unfreeze it at once.
import { AsyncLocalStorage } from 'node:async_hooks'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import type { Dataset, DatasetFreeze } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'

/** Who a freeze names: the user (name or email), the token (its label), or the server. */
export function freezeBy(a: Access | null | undefined): DatasetFreeze['by'] {
  const p = a?.principal
  if (!p || (p.kind === 'anonymous')) return { kind: 'system', id: 'system', label: 'System' }
  if (p.kind === 'user' || p.kind === 'personal') return { kind: 'user', id: p.user.id, label: p.user.name || p.user.email }
  if (p.kind === 'token' || p.kind === 'organization' || p.kind === 'instance') return { kind: 'token', id: p.token.id, label: (p.token as { label?: string }).label || p.token.id }
  return { kind: 'system', id: 'system', label: 'System' }
}

/** How long an operation's freeze lasts without being renewed, and how often a running operation renews it. */
export const OPERATION_FREEZE_MS = 10 * 60_000
export const OPERATION_RENEW_MS = 60_000

interface FreezeStore {
  dataset(projectId: string, name: string): Dataset | undefined
  setDatasetFrozen(id: string, frozen: DatasetFreeze | null, ifOperation?: string): boolean
  /** Compare-and-set: freeze only while the stored freeze is still `expected` (none, or the expired one read). */
  freezeIfFree(id: string, frozen: DatasetFreeze, expected: DatasetFreeze | null): boolean
}

/** The freeze in effect: a manual one, or an operation's that has not expired. */
export function activeFreeze(ds: Pick<Dataset, 'frozen'> | undefined | null, nowMs = Date.now()): DatasetFreeze | null {
  const f = ds?.frozen
  if (!f) return null
  if (f.operation && Date.parse(f.operation.expiresAt) <= nowMs) return null
  return f
}

/** A freeze as readers who are not admins see it: who froze it is left out. */
export const publicFreeze = (f: DatasetFreeze | null): Omit<DatasetFreeze, 'by'> | null => {
  if (!f) return null
  const { by: _by, ...rest } = f
  return rest
}

// The error goes to whoever was refused, also anonymous website callers (a form submission): it names no person, no
// note and no operation. Who froze it, why and which operation runs is in GET …/datasets/:name, for readers.
export function datasetFrozen(projectId: string, dataset: string, f: DatasetFreeze): SepareError {
  const unfreeze = `an admin unfreezes it: PATCH /v1/projects/${projectId}/datasets/${dataset} { "frozen": false }, the MCP tool update_dataset { dataset: "${dataset}", frozen: false }, or Unfreeze on the dataset's page in the Studio (Settings › Data › Datasets)`
  const why = `GET /v1/projects/${projectId}/datasets/${dataset} (MCP get_dataset) says who froze it and why`
  return new SepareError(409, 'dataset_frozen', `Dataset "${dataset}" is read-only since ${f.at}, ${f.operation ? `while a ${f.reason} runs` : 'frozen by an admin'}`, {
    details: { dataset, frozen: { at: f.at, reason: f.reason, ...(f.operation ? { until: f.operation.expiresAt } : {}) } },
    hint: f.operation
      ? `Try again when the ${f.reason} has finished (the freeze ends by itself by ${f.operation.expiresAt} if it stopped), or ${unfreeze}. ${why}`
      : `Reads keep working. To write, ${unfreeze}. ${why}`,
  })
}

/** 409 freeze_lost: an operation's freeze was taken over or lifted while it ran; it stops writing. */
const freezeLost = (dataset: string) => new SepareError(409, 'freeze_lost', `The operation lost its freeze of dataset "${dataset}" and stopped writing`, {
  details: { dataset }, hint: 'An admin changed or lifted the freeze while the operation ran, or its renewal failed. Check the dataset, then run the operation again',
})

// The datasets ("<projectId>/<name>") the current async call chain may write although they are frozen: an
// operation's own, while its own freeze (by operation id) is the one in effect.
interface Held { opId: string; lost: boolean }
const bypass = new AsyncLocalStorage<ReadonlyMap<string, Held>>()
const keyOf = (projectId: string, name: string) => `${projectId}/${name}`

/**
 * Throws 409 dataset_frozen when the dataset is frozen and this call chain is not the operation whose freeze is in
 * effect, and 409 freeze_lost when this call chain's operation lost its freeze.
 */
export function assertDatasetWritable(store: Pick<FreezeStore, 'dataset'>, projectId: string, dataset: string): void {
  const held = bypass.getStore()?.get(keyOf(projectId, dataset))
  if (held?.lost) throw freezeLost(dataset)
  const f = activeFreeze(store.dataset(projectId, dataset))
  if (!f) return
  if (held && f.operation?.id === held.opId) return
  throw datasetFrozen(projectId, dataset, f)
}

/** Freeze or unfreeze a dataset by hand (admins). Returns the dataset as it is now. */
export function setFrozen(store: FreezeStore, projectId: string, dataset: string, frozen: { by: DatasetFreeze['by']; note?: string } | null): Dataset {
  const ds = store.dataset(projectId, dataset)
  if (!ds) throw new SepareError(404, 'not_found', `Dataset "${dataset}" not found`)
  const value: DatasetFreeze | null = frozen ? { at: nowIso(), by: frozen.by, reason: 'manual', ...(frozen.note ? { note: frozen.note } : {}) } : null
  store.setDatasetFrozen(ds.id, value)
  return store.dataset(projectId, dataset)!
}

/**
 * Run an operation that rewrites datasets with those datasets frozen: other writers get 409 dataset_frozen, the
 * operation's own writes (in this async call chain) pass while its freeze is the one in effect. A dataset frozen
 * already (by an admin or another running operation) refuses the operation; the freeze is set with a compare-and-set,
 * so one set by another process between the check and the set is never overwritten. The freeze is renewed while the
 * operation runs; a renewal that fails (the freeze was taken over or lifted) stops the operation's writes
 * (409 freeze_lost). Datasets that do not exist yet are not frozen (nobody else writes to them).
 */
export async function withFreeze<T>(store: FreezeStore, projectId: string, datasets: string[], o: { reason: Exclude<DatasetFreeze['reason'], 'manual'>; label: string; by?: DatasetFreeze['by']; /** tests */ renewMs?: number }, fn: () => Promise<T> | T): Promise<T> {
  const names = [...new Set(datasets)]
  const outer = bypass.getStore()
  const id = newId('frz')
  const at = nowIso()
  const by = o.by ?? { kind: 'system', id: 'system', label: 'System' }
  const freeze = (): DatasetFreeze => ({ at, by, reason: o.reason, operation: { id, label: o.label, expiresAt: new Date(Date.now() + OPERATION_FREEZE_MS).toISOString() } })
  const mine = new Map<string, Held>(outer ?? [])
  const held: { ds: Dataset; entry: Held }[] = []
  try {
    for (const n of names) {
      if (outer?.has(keyOf(projectId, n))) continue // an enclosing operation holds it already
      const ds = store.dataset(projectId, n)
      if (!ds) continue
      const current = ds.frozen ?? null
      if (activeFreeze(ds)) throw datasetFrozen(projectId, n, current!)
      if (!store.freezeIfFree(ds.id, freeze(), current)) {
        const now = store.dataset(projectId, n)
        throw datasetFrozen(projectId, n, activeFreeze(now) ?? now?.frozen ?? freeze())
      }
      const entry: Held = { opId: id, lost: false }
      mine.set(keyOf(projectId, n), entry)
      held.push({ ds, entry })
    }
    const timer = held.length ? setInterval(() => {
      for (const h of held) {
        if (h.entry.lost) continue
        try { if (!store.setDatasetFrozen(h.ds.id, freeze(), id)) h.entry.lost = true } catch { /* the database closed; the freeze expires */ }
      }
    }, o.renewMs ?? OPERATION_RENEW_MS) : undefined
    timer?.unref()
    try {
      return await bypass.run(mine, fn)
    } finally {
      if (timer) clearInterval(timer)
    }
  } finally {
    // Only our own freeze is lifted: one an admin set or replaced meanwhile stays.
    for (const h of held) { try { store.setDatasetFrozen(h.ds.id, null, id) } catch { /* the freeze expires */ } }
  }
}

// ------------------------------------------------------------------------------------------------- held by a client
//
// TES-531: an operation's freeze that a client holds across requests (separe-server migration run --url). The client
// starts it (POST …/datasets/:name/operation-freeze), sends its writes with the header `X-Separe-Freeze: <operation
// id>`, renews it while it runs (PUT …/operation-freeze/:id) and ends it (DELETE …/operation-freeze/:id), also when it
// fails or is interrupted. Only the principal that started it may write through it, renew it or end it. A client that
// dies without ending it leaves a freeze that expires by itself (OPERATION_FREEZE_MS after the last renewal).

const sameBy = (a: DatasetFreeze['by'], b: DatasetFreeze['by']) => a.kind === b.kind && a.id === b.id

const foundDataset = (store: Pick<FreezeStore, 'dataset'>, projectId: string, dataset: string): Dataset => {
  const ds = store.dataset(projectId, dataset)
  if (!ds) throw new SepareError(404, 'not_found', `Dataset "${dataset}" not found`)
  return ds
}

/** Start a client-held operation freeze; 409 dataset_frozen when another freeze is in effect. */
export function startHeldFreeze(store: FreezeStore, projectId: string, dataset: string, o: { reason: Exclude<DatasetFreeze['reason'], 'manual'>; label: string; by: DatasetFreeze['by'] }): DatasetFreeze {
  const ds = foundDataset(store, projectId, dataset)
  const current = ds.frozen ?? null
  const active = activeFreeze(ds)
  if (active) throw datasetFrozen(projectId, dataset, active)
  const value: DatasetFreeze = { at: nowIso(), by: o.by, reason: o.reason, operation: { id: newId('frz'), label: o.label, expiresAt: new Date(Date.now() + OPERATION_FREEZE_MS).toISOString() } }
  if (!store.freezeIfFree(ds.id, value, current)) {
    const now = store.dataset(projectId, dataset)
    throw datasetFrozen(projectId, dataset, activeFreeze(now) ?? now?.frozen ?? value)
  }
  return value
}

/** The client-held freeze `opId` of `by`, still in effect; 409 freeze_lost otherwise (expired, lifted, replaced, another principal's). */
function heldFreeze(store: Pick<FreezeStore, 'dataset'>, projectId: string, dataset: string, opId: string, by: DatasetFreeze['by']): { ds: Dataset; f: DatasetFreeze } {
  const ds = foundDataset(store, projectId, dataset)
  const f = activeFreeze(ds)
  if (!f?.operation || f.operation.id !== opId || !sameBy(f.by, by)) throw freezeLost(dataset)
  return { ds, f }
}

/** Renew a client-held freeze for another OPERATION_FREEZE_MS. */
export function renewHeldFreeze(store: FreezeStore, projectId: string, dataset: string, opId: string, by: DatasetFreeze['by']): DatasetFreeze {
  const { ds, f } = heldFreeze(store, projectId, dataset, opId, by)
  const next: DatasetFreeze = { ...f, operation: { ...f.operation!, expiresAt: new Date(Date.now() + OPERATION_FREEZE_MS).toISOString() } }
  if (!store.setDatasetFrozen(ds.id, next, opId)) throw freezeLost(dataset)
  return next
}

/** End a client-held freeze. False when it is not in effect any more (expired, or lifted by an admin): nothing to do. */
export function endHeldFreeze(store: FreezeStore, projectId: string, dataset: string, opId: string, by: DatasetFreeze['by']): boolean {
  const ds = foundDataset(store, projectId, dataset)
  const f = ds.frozen
  if (!f?.operation || f.operation.id !== opId) return false
  if (!sameBy(f.by, by)) throw new SepareError(403, 'forbidden', `Only the ${f.by.kind} that started this freeze ends it`, { hint: `An admin unfreezes the dataset: PATCH /v1/projects/${projectId}/datasets/${dataset} { "frozen": false }` })
  return store.setDatasetFrozen(ds.id, null, opId)
}

/** Run `fn` as the writes of the client-held freeze `opId` (the header X-Separe-Freeze); 409 freeze_lost when it is not in effect. */
export function withHeldFreeze<T>(store: Pick<FreezeStore, 'dataset'>, projectId: string, dataset: string, opId: string, by: DatasetFreeze['by'], fn: () => T): T {
  heldFreeze(store, projectId, dataset, opId, by)
  const mine = new Map<string, Held>(bypass.getStore() ?? [])
  mine.set(keyOf(projectId, dataset), { opId, lost: false })
  return bypass.run(mine, fn)
}

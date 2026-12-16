// Autosave: debounce 800 ms, one `edit` action per flush with set/unset of the changed top-level fields.
//
// TES-434 (real-time collaboration, internal/realtime-design.md#the-sync-model): the hook keeps the server's copy of the
// document (the snapshot) and, per unsaved field, the snapshot value the edit started from (its base). A draft save
// sends `ifMatch: { <field>: hash(base) }` instead of the whole document's revision, so edits of other fields never
// conflict. A field someone else changed meanwhile comes back as 409 field_conflict with its current value: it is merged
// (merge3: base, mine, theirs) and sent again. `rebase` does the same when a remote change arrives, so fields without
// local edits take the new value at once and fields being edited keep the person's typing on top of it. A save that
// cannot reach the server keeps its fields (Offline) and retries; nothing is dropped.
// Release versions (and notes) keep their revision check (`save` with ifRevisionID); a mismatch there is merged the
// same way when `refetch` is given.
// A long Portable Text field (a draft save) is sent as block patches: only the blocks that changed, each guarded by its
// own ifMatch (lib/realtime/block-patches.ts); a conflict on a block is merged at the field level like any other.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, describeError } from '@/lib/api'
import { isEmpty } from '@/lib/schema'
import type { ProjectApi } from '@/lib/api'
import type { Doc } from '@/lib/types'
import { toast } from 'sonner'
import { onSessionEnding } from '@/lib/session' // TES-429
import { unsavedEdits } from '@/lib/unsaved'
import { sameValue } from '@/lib/realtime/hash'
import { merge3, type TextMode } from '@/lib/realtime/merge'
import { draftSavePatches, type EditPatch } from '@/lib/realtime/block-patches'
import { topField } from '@/lib/realtime/presence-core'

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'offline'

/** TES-434: a field both this person and someone else changed the same way: this person's value was kept. */
export interface MergeConflict { field: string; paths: string[]; theirs: unknown }
/** TES-434: the outcome of a merge: the new local values of fields (undefined: cleared) and the conflicts. */
export interface Merged { values: Map<string, unknown>; conflicts: MergeConflict[]; changed: string[] }

/** Rounds of field_conflict → merge → save before the edits are kept and the person is told. */
const MAX_ROUNDS = 5
/** Offline retries: 2, 5, 10, then every 30 seconds (and at once when the browser is online again). */
const RETRY_MS = [2_000, 5_000, 10_000, 30_000]
/** How long a save waits for an input that still holds edits (the Portable Text editor hands them over within a second). */
const EDITING_WAIT_MS = 1_500

type Snapshot = Record<string, unknown> | null
/** The fields every version has, set by the server (never merged); `_visibility`, `_lang` and the like are fields. */
const SYSTEM = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId'])
const isSystem = (k: string) => SYSTEM.has(k)
const offlineError = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504)

export function useAutosave(opts: {
  papi: ProjectApi; ds: string; id: string
  onSaved: (serverDraft?: Doc) => void
  onConflict: () => Promise<void>
  /** TES-010: save somewhere else than the draft (a release version). Returns the new revision. */
  save?: (patch: { set?: Record<string, unknown>; unset?: string[]; ifRevisionID?: string }) => Promise<{ rev: string; document?: Doc }>
  /** TES-369: while the editor reloads the document, a save waits for it (and its revision) before it is sent. */
  ready?: () => Promise<void> | undefined
  /** TES-429: where edits are kept on this device when the session ends before they are saved (lib/unsaved.ts). */
  stashKey?: string
  /** TES-434: how a field's strings merge (text fields: 'all'; default 'spans'). */
  textMode?: (field: string) => TextMode
  /** TES-434: with `save`: the stored version now, to merge a revision_mismatch instead of reloading. */
  refetch?: () => Promise<Doc | null>
  /** TES-434: fields whose local value a conflict merge changed (the editor shows them) and the conflicts. */
  onMerged?: (m: Merged) => void
}) {
  const pending = useRef(new Map<string, unknown>())
  /** TES-434: per pending field, the snapshot value its edit started from. */
  const base = useRef(new Map<string, unknown>())
  /** TES-434: the server's copy (draft, else published, or the version) as of the last load, save or remote change. */
  const snapshot = useRef<Snapshot>(null)
  /** TES-434: the fields of the save on its way. */
  const inflightFields = useRef(new Set<string>())
  /** TES-434: bumped by every save the server accepted (a fetch started before one is stale). */
  const gen = useRef(0)
  const inflight = useRef<Promise<void> | null>(null)
  /**
   * Inputs that hold edits they have not handed over yet (the Portable Text editor batches its changes for up to a
   * second): the document is not saved while one does, so the indicator says so, a save waits for it and closing the
   * tab warns.
   */
  const editing = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retries = useRef(0)
  const rev = useRef<string | null>(null)
  const hasDraft = useRef(false)
  const [state, setState] = useState<SaveState>('idle')
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const hasSaved = useRef(false)
  const optsRef = useRef(opts)
  optsRef.current = opts
  const modeOf = (f: string): TextMode => optsRef.current.textMode?.(f) ?? 'spans'

  /** Merge `theirs` (the stored values of fields) into the pending edits; returns what changed locally. */
  const mergeInto = (theirs: Map<string, unknown>, sentBase: Map<string, unknown>, sent: Map<string, unknown>): Merged => {
    const values = new Map<string, unknown>()
    const conflicts: MergeConflict[] = []
    for (const [field, t] of theirs) {
      const mine = pending.current.has(field) ? pending.current.get(field) : sent.get(field)
      const b = sentBase.has(field) ? sentBase.get(field) : base.current.get(field)
      const r = merge3(b, mine, t, modeOf(field), field)
      pending.current.set(field, r.value)
      base.current.set(field, t)
      if (!sameValue(r.value, mine)) values.set(field, r.value)
      if (r.conflicts.length) conflicts.push({ field, paths: r.conflicts, theirs: t })
      if (snapshot.current) snapshot.current = { ...snapshot.current, [field]: t }
    }
    return { values, conflicts, changed: [...theirs.keys()] }
  }

  const flush = useCallback(async (round = 0): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current)
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null }
    // An input still holds edits: they arrive within about a second (never wait longer; the next save takes them).
    for (let waited = 0; editing.current.size && waited < EDITING_WAIT_MS; waited += 50) await new Promise((r) => setTimeout(r, 50))
    while (inflight.current) await inflight.current
    await optsRef.current.ready?.()
    while (inflight.current) await inflight.current
    if (!pending.current.size) return true
    const entries = [...pending.current]
    const sent = new Map(entries)
    const sentBase = new Map(entries.map(([k]) => [k, base.current.get(k)]))
    pending.current.clear()
    for (const [k] of entries) base.current.delete(k)
    const custom = optsRef.current.save
    // TES-434: a draft edit guards each field it changes; a version (or a note) its revision, once one exists.
    // A long Portable Text field goes as block patches (each block guarded); new blocks need an action each.
    let patch: Record<string, unknown>
    let inserts: EditPatch[] = []
    if (!custom) {
      const d = draftSavePatches(entries, (k) => sentBase.get(k), isEmpty)
      patch = d.patch as Record<string, unknown>
      inserts = d.inserts
    } else {
      const set: Record<string, unknown> = {}
      const unset: string[] = []
      for (const [k, v] of entries) (isEmpty(v) ? unset.push(k) : (set[k] = v))
      patch = {}
      if (Object.keys(set).length) patch.set = set
      if (unset.length) patch.unset = unset
      if (rev.current && hasDraft.current) patch.ifRevisionID = rev.current
    }
    inflightFields.current = new Set(sent.keys())
    setState('saving')
    let ok = true
    let again = false
    const { papi, ds, id } = optsRef.current
    /** Put the sent fields back (nothing was written), unless the person typed in them meanwhile. */
    const restore = () => { for (const [k, v] of entries) if (!pending.current.has(k)) { pending.current.set(k, v); base.current.set(k, sentBase.get(k)) } }
    const run = (async () => {
      try {
        let saved: Doc | undefined
        if (custom) {
          const r = await custom(patch)
          rev.current = r.rev
          saved = r.document
        } else {
          // One request, one transaction: the field patches, then each run of new blocks.
          const edits = [...(patch.set || patch.unset || !inserts.length ? [patch] : []), ...inserts]
          const r = await papi.actions(ds, edits.map((p) => ({ actionType: 'sanity.action.document.edit', publishedId: id, patch: p })), { returnDocuments: true })
          rev.current = r.transactionId
          saved = r.documents?.find((d) => d._id === 'drafts.' + id)
        }
        gen.current++
        retries.current = 0
        if (saved) {
          // TES-434: the saved document may hold other people's changes made since the last copy: show them (and merge
          // them into fields typed in meanwhile), as a remote change would.
          const m = absorb(saved as Record<string, unknown>, sent)
          if (m.values.size || m.conflicts.length) optsRef.current.onMerged?.(m)
        } else if (snapshot.current) { const n = { ...snapshot.current }; for (const [k, v] of entries) { if (isEmpty(v)) delete n[k]; else n[k] = v } snapshot.current = n }
        // Fields typed in again meanwhile continue from what was just saved.
        for (const k of pending.current.keys()) if (sent.has(k)) base.current.set(k, snapshot.current?.[k])
        hasDraft.current = true
        setSavedAt(Date.now())
        hasSaved.current = true
        setState(pending.current.size || editing.current.size ? 'dirty' : 'saved')
        optsRef.current.onSaved(saved)
      } catch (e) {
        ok = false
        if (e instanceof ApiError && e.code === 'field_conflict' && Array.isArray(e.details?.conflicts)) {
          // TES-434: someone changed these fields since they were read: merge and send again.
          const theirs = new Map<string, unknown>()
          const list = e.details.conflicts as { path: string; value?: unknown; valueOmitted?: boolean }[]
          // A large value is left out of the answer (valueOmitted), and a block patch's conflict names a block, not the
          // field: read the stored version for those fields.
          const whole = (c: { path: string; valueOmitted?: boolean }) => c.path === topField(c.path) && !c.valueOmitted
          let stored: Record<string, unknown> | null = null
          if (list.some((c) => !whole(c) && sent.has(topField(c.path)))) {
            const info = await papi.info(ds, id).catch(() => null)
            stored = (info?.draft ?? info?.published ?? null) as Record<string, unknown> | null
          }
          for (const c of list) {
            const f = topField(c.path)
            if (!sent.has(f) || theirs.has(f)) continue
            // The stored version could not be read: no merge with a guess; the next round reads it again.
            if (!whole(c) && !stored) continue
            theirs.set(f, whole(c) ? (c.value === null ? undefined : c.value) : stored![f])
          }
          restore()
          const m = mergeInto(theirs, sentBase, sent)
          optsRef.current.onMerged?.(m)
          again = round + 1 < MAX_ROUNDS
          setState('dirty')
          if (!again) toast.error('Could not save: this document keeps changing', { description: 'Your edits are kept. They are saved with the next change, or reload the document.' })
        } else if (e instanceof ApiError && e.code === 'revision_mismatch' && optsRef.current.refetch) {
          // TES-434: a version (or a note) changed meanwhile: merge the pending fields into the stored one.
          restore()
          const fresh = await optsRef.current.refetch().catch(() => null)
          if (fresh) {
            rev.current = (fresh._rev as string | undefined) ?? rev.current
            const theirs = new Map<string, unknown>()
            for (const k of sent.keys()) theirs.set(k, (fresh as Record<string, unknown>)[k])
            snapshot.current = fresh as Record<string, unknown>
            optsRef.current.onMerged?.(mergeInto(theirs, sentBase, sent))
            again = round + 1 < MAX_ROUNDS
          }
          setState(again ? 'dirty' : 'error')
        } else if (e instanceof ApiError && e.code === 'revision_mismatch') {
          pending.current.clear()
          base.current.clear()
          toast.warning('This document changed elsewhere', { description: 'The latest version was loaded. Re-apply your last change if it is missing.' })
          await optsRef.current.onConflict()
          setState('saved')
        } else if (offlineError(e)) {
          // TES-434: no connection (or the server restarts): keep everything and try again.
          restore()
          setState('offline')
          const wait = RETRY_MS[Math.min(retries.current, RETRY_MS.length - 1)]
          retries.current++
          if (retryTimer.current) clearTimeout(retryTimer.current)
          retryTimer.current = setTimeout(() => { retryTimer.current = null; void flushRef.current() }, wait)
        } else {
          restore()
          setState('error')
          // TES-429: a 401 means the session ended; the sign-out keeps these edits on this device and explains it.
          if (!(e instanceof ApiError && e.status === 401)) {
            const d = describeError(e)
            toast.error(`Could not save: ${d.title}`, { description: d.description })
          }
        }
      }
    })()
    inflight.current = run
    await run
    inflight.current = null
    inflightFields.current = new Set()
    if (again) return flush(round + 1)
    if (ok && pending.current.size) return flush()
    return ok
  }, [])
  const flushRef = useRef(() => flush())
  flushRef.current = () => flush()

  /** An input says it holds edits it will hand over shortly (`on`), or that it has handed them over or dropped them. */
  const setEditing = useCallback((key: string, on: boolean) => {
    if (on) {
      if (editing.current.has(key)) return
      editing.current.add(key)
      setState((s) => (s === 'idle' || s === 'saved' ? 'dirty' : s))
    } else if (editing.current.delete(key) && !editing.current.size && !pending.current.size && !inflight.current) {
      // Nothing came of it (typed and removed again): back to what the indicator said before.
      setState((s) => (s === 'dirty' ? (hasSaved.current ? 'saved' : 'idle') : s))
    }
  }, [])

  const queue = useCallback((name: string, value: unknown) => {
    if (!pending.current.has(name) && !inflightFields.current.has(name)) {
      // TES-434: a value that is what the server has (an input echoing a remote change) needs no save.
      // (Drafts only: a custom save, such as a note's, may hold a partial snapshot.)
      if (!optsRef.current.save && snapshot.current && sameValue(value, snapshot.current[name])) return
      base.current.set(name, snapshot.current?.[name])
    } else if (!pending.current.has(name)) base.current.set(name, snapshot.current?.[name])
    pending.current.set(name, value)
    setState((s) => (s === 'offline' ? s : 'dirty'))
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush() }, 800)
  }, [flush])

  const reset = useCallback((doc: { _rev?: string } | null, draftExists: boolean) => {
    rev.current = doc?._rev ?? null
    hasDraft.current = draftExists
    snapshot.current = (doc as Snapshot) ?? null
  }, [])

  /**
   * TES-434: take a newer copy of the document as the snapshot. Fields without local edits take its values; fields with
   * local edits merge them on top; `skip` are fields this tab just saved (their new value is its own). Returns the new
   * local values of changed fields (the editor shows them), the conflicts and the fields the server changed.
   */
  function absorb(next: Snapshot, skip: Map<string, unknown> | null): Merged {
    const prev = snapshot.current
    snapshot.current = next
    const values = new Map<string, unknown>()
    const conflicts: MergeConflict[] = []
    const changed: string[] = []
    for (const k of new Set([...Object.keys(prev ?? {}), ...Object.keys(next ?? {})])) {
      if (isSystem(k) || skip?.has(k)) continue
      const theirs = next?.[k]
      if (sameValue(prev?.[k], theirs)) continue
      changed.push(k)
      if (pending.current.has(k)) {
        const mine = pending.current.get(k)
        const r = merge3(base.current.get(k), mine, theirs, modeOf(k), k)
        pending.current.set(k, r.value)
        base.current.set(k, theirs)
        if (!sameValue(r.value, mine)) values.set(k, r.value)
        if (r.conflicts.length) conflicts.push({ field: k, paths: r.conflicts, theirs })
      } else values.set(k, theirs)
    }
    return { values, conflicts, changed }
  }

  /** TES-434: a newer copy of the document arrived (someone else changed it). Call it only while no save is on its way. */
  const rebase = useCallback((fresh: Doc | null, draftExists: boolean): Merged => {
    rev.current = (fresh?._rev as string | undefined) ?? null
    hasDraft.current = draftExists
    return absorb((fresh as Snapshot) ?? null, null)
  }, [])

  const cancel = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current)
    if (retryTimer.current) clearTimeout(retryTimer.current)
    pending.current.clear()
    base.current.clear()
    editing.current.clear()
    while (inflight.current) await inflight.current
    setState('idle')
  }, [])

  // TES-434: back online: save what waited at once.
  useEffect(() => {
    const online = () => { if (pending.current.size) { retries.current = 0; void flush() } }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [flush])

  // TES-429: the session is ending. Still signed in (a manual sign-out): save now. Ended: keep the edits on this device;
  // the editor offers them again after the next sign-in.
  useEffect(() => onSessionEnding(async ({ alive }) => {
    if (timer.current) clearTimeout(timer.current)
    if (alive) { await flush(); return 0 }
    while (inflight.current) await inflight.current
    const key = optsRef.current.stashKey
    if (!pending.current.size || !key) return 0
    unsavedEdits.put(key, Object.fromEntries([...pending.current].map(([k, v]) => [k, v === undefined ? null : v])))
    pending.current.clear()
    base.current.clear()
    setState('idle')
    return 1
  }), [flush])

  // Flush on unmount; warn before closing the tab with unsaved changes.
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => { if (pending.current.size || inflight.current || editing.current.size) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', before)
    return () => {
      window.removeEventListener('beforeunload', before)
      if (timer.current) clearTimeout(timer.current)
      if (retryTimer.current) clearTimeout(retryTimer.current)
      if (pending.current.size) flush()
    }
  }, [flush])

  return {
    state, savedAt, flush: () => flush(), queue, reset, cancel, rebase, setEditing,
    hasPending: () => pending.current.size > 0 || !!inflight.current || editing.current.size > 0,
    /** TES-434: is this field waiting to be saved (or on its way)? */
    isPending: (field: string) => pending.current.has(field) || inflightFields.current.has(field),
    /** TES-008 */ saving: () => !!inflight.current,
    /** TES-434: changes with every accepted save (a document fetched before a save finished is stale). */
    generation: () => gen.current,
  }
}

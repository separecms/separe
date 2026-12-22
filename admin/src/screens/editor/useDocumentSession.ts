// TES-916: the open document as the editor holds it: the form's copy, autosave, changes made elsewhere merged into it,
// same-field conflicts and edits kept on this device. Editor.tsx draws it. In a release (`versionMode`) the copy is the
// release's version, and the draft stays untouched.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { isOwnTransaction } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { onLiveChange, onLiveEvent, type LiveChange } from '@/lib/live' // TES-008
import { useProject } from '@/lib/project'
import { qk, type useDocInfo } from '@/lib/queries'
import { invalidateReleases, releasesApi } from '@/lib/releases' // TES-010
import type { TextMode } from '@/lib/realtime/merge'
import { markLive } from '@/lib/realtime/pt-patches'
import { clone, kindOf } from '@/lib/schema'
import type { DocInfo, TypeDef } from '@/lib/types'
import { unsavedEdits, unsavedKey, type UnsavedEdits } from '@/lib/unsaved' // TES-429
import type { FieldChange } from '@/components/realtime/Presence'
import { useAutosave, type Merged, type MergeConflict } from './useAutosave'

export interface RemoteChange { who: string; kind: string; at: string; kept: boolean; /** TES-434: the changed fields' labels */ fields?: string[] }

/** TES-434: the fields every version has (taken from the server as they are; never merged). */
const SYSTEM_FIELDS = ['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId']

interface SessionInput {
  typeDef: TypeDef
  id: string
  infoQ: ReturnType<typeof useDocInfo>
  /** The release's version of the document (versionMode). */
  versionQ: { data?: unknown; refetch: () => Promise<{ data?: unknown }> }
  /** What the form shows: the document's info, or the version's. */
  info: DocInfo | undefined
  versionMode: boolean
  versionLocked: boolean
  persp: string | null
  setPersp: (release: string | null) => void
  fieldLabel: (name: string) => string
  invalidateLists: () => void
  /** A field is edited here (before its value is set). */
  onEdit: (name: string) => void
}

export function useDocumentSession({ typeDef, id, infoQ, versionQ, info, versionMode, versionLocked, persp, setPersp, fieldLabel, invalidateLists, onEdit }: SessionInput) {
  const p = useProject()
  const qc = useQueryClient()
  const { me } = useAuth()
  const [doc, setDoc] = useState<Record<string, any> | null>(null)
  const replaceNext = useRef(true)
  // TES-369: a new copy of the document is requested (a remote change, a conflict, a perspective switch) before it
  // arrives. Fields edited in between keep their local value when it lands, and for a reload the autosave waits for
  // the new revision, so typing during a slow reload is neither reverted on screen nor refused as a conflict.
  const replacing = useRef<{ fields: Set<string>; saved: boolean; ready: Promise<void>; done: () => void } | null>(null)
  const requestReplace = useCallback((gate = false) => {
    replaceNext.current = true
    if (replacing.current) return
    let resolve = () => {}
    const ready = gate ? new Promise<void>((r) => { resolve = r }) : Promise.resolve()
    const t = gate ? setTimeout(() => resolve(), 10_000) : undefined // a fallback: saves never wait longer
    replacing.current = { fields: new Set(), saved: false, ready, done: () => { clearTimeout(t); resolve() } }
  }, [])
  const settleReplace = useCallback(() => { replaceNext.current = false; const r = replacing.current; replacing.current = null; r?.done() }, [])
  const infoData = useRef(infoQ.data)
  infoData.current = infoQ.data
  const reload = useCallback(async () => {
    const before = infoData.current
    requestReplace(true)
    const r = await infoQ.refetch()
    if (r.data === before) settleReplace() // the same document (or a failed fetch): nothing to replace
  }, [infoQ.refetch, requestReplace, settleReplace])

  const optsVersion = useRef(false)
  optsVersion.current = versionMode
  // TES-008: changes to this document from elsewhere (another tab, user or agent).
  const [remote, setRemote] = useState<RemoteChange | null>(null)
  // TES-434: fields someone else just changed (shown at the field for a few seconds), and a same-field conflict.
  const [changedBy, setChangedBy] = useState<Map<string, FieldChange>>(() => new Map())
  const [conflict, setConflict] = useState<{ who: string; items: MergeConflict[] } | null>(null)
  const lastWho = useRef('Someone else')
  /** TES-434: how a field's strings merge: text fields as text, structures by key (span text inside), the rest atomic. */
  const textMode = useCallback((name: string): TextMode => {
    const f = typeDef.fields.find((x) => x.name === name)
    if (!f) return 'none'
    const k = kindOf(f, p.schema)
    if ((k === 'string' || k === 'text') && !(f.options as { list?: unknown } | undefined)?.list) return 'all'
    return k === 'array' || k === 'object' ? 'spans' : 'none'
  }, [typeDef, p.schema])
  /** TES-434: values a merge or a remote change put into fields: shown at once (inputs that can, apply them live). */
  const applyMerged = useCallback((m: Merged, fresh?: Record<string, any> | null) => {
    setDoc((d) => {
      if (!d) return d
      const n = { ...d }
      if (fresh) for (const k of SYSTEM_FIELDS) { if (fresh[k] === undefined) delete n[k]; else n[k] = fresh[k] }
      for (const [k, v] of m.values) { if (v === undefined) delete n[k]; else { n[k] = v; markLive(v) } }
      return n
    })
  }, [])
  const showConflicts = useCallback((items: MergeConflict[], who: string) => {
    if (items.length) setConflict((c) => ({ who, items: [...(c?.items ?? []).filter((x) => !items.some((y) => y.field === x.field)), ...items] }))
  }, [])

  const autosave = useAutosave({
    papi: p.papi, ds: p.ds, id,
    onSaved: (server) => {
      if (replacing.current) replacing.current.saved = true
      // Adopt values the server filled in on write (e.g. an empty slug from options.source).
      if (server) setDoc((d) => {
        if (!d) return d
        let n = d
        for (const [k, v] of Object.entries(server)) if (!k.startsWith('_') && d[k] === undefined) { if (n === d) n = { ...d }; n[k] = v }
        return n
      })
      qc.invalidateQueries({ queryKey: qk.info(p.pid, p.ds, id) })
      invalidateLists()
      if (optsVersion.current) invalidateReleases(qc, p.pid, p.ds) // TES-010: version validation, release detail
    },
    onConflict: async () => { setRemote(null); if (optsVersion.current) { const before = versionQ.data; requestReplace(true); if ((await versionQ.refetch()).data === before) settleReplace() } else await reload() },
    save: versionMode && !versionLocked ? async ({ ifRevisionID, ...ops }) => {
      const r = await releasesApi(p.pid, p.ds).putVersion(persp!, id, { patch: ops, ifRevisionID })
      return { rev: r.rev, document: r.document ?? undefined }
    } : undefined,
    ready: () => replacing.current?.ready,
    textMode, // TES-434
    onMerged: (m) => { applyMerged(m); showConflicts(m.conflicts, lastWho.current) },
    refetch: versionMode && !versionLocked ? async () => (await releasesApi(p.pid, p.ds).version(persp!, id)).document ?? null : undefined,
    stashKey: me ? unsavedKey({ userId: me.user.id, pid: p.pid, ds: p.ds, id, release: versionMode ? persp : null }) : undefined, // TES-429
  })
  // TES-429: edits kept on this device when the session ended before they were saved: offer them again.
  const stashKey = me ? unsavedKey({ userId: me.user.id, pid: p.pid, ds: p.ds, id, release: versionMode ? persp : null }) : null
  const [kept, setKept] = useState<{ key: string; edits: UnsavedEdits } | null>(null)
  useEffect(() => {
    const edits = stashKey ? unsavedEdits.get(stashKey) : null
    setKept(edits && stashKey ? { key: stashKey, edits } : null)
  }, [stashKey])
  /** Switch perspective: save pending edits where they belong first. */
  const switchPerspective = async (release: string | null) => { await autosave.flush(); requestReplace(); setPersp(release) }
  useEffect(() => { requestReplace() }, [versionMode, persp, requestReplace])

  const onRemote = useRef<(e: LiveChange, restart?: boolean) => void>(() => {})
  const fetchSeq = useRef(0)
  onRemote.current = (e, restart = false) => {
    // TES-010: the form shows a release version. Changes to the draft or the published document never touch it (or its
    // unsaved edits); refresh the document info and the release data (outdated marks, validation) quietly.
    if (optsVersion.current) { qc.invalidateQueries({ queryKey: qk.info(p.pid, p.ds, id) }); invalidateReleases(qc, p.pid, p.ds); return }
    // A save of this tab is in flight: its response names its transaction, which may be this very event.
    if (autosave.saving()) { setTimeout(() => onRemote.current(e, restart), 150); return }
    if (!restart && isOwnTransaction(e.transactionId)) return
    const who = !e.author ? 'Someone' : e.author.id === me?.user.id ? 'You (another tab)' : e.author.name
    if (e.author) lastWho.current = who
    // TES-434: fetch the document and rebase on it: fields without local edits take the new values at once, fields
    // with local edits merge them on top (useAutosave.rebase). A copy fetched before one of our saves finished is old:
    // fetch again.
    const gen = autosave.generation()
    const seq = ++fetchSeq.current
    const kept = autosave.hasPending()
    if (!restart) setRemote({ who, kind: e.author?.kind ?? 'system', at: e.at, kept, fields: [] })
    p.papi.info(p.ds, id).then((fresh) => {
      if (seq !== fetchSeq.current) return // a newer change is being fetched
      if (autosave.saving() || autosave.generation() !== gen) { onRemote.current(e, restart); return }
      if (optsVersion.current) return
      qc.setQueryData(qk.info(p.pid, p.ds, id), fresh)
      const m = autosave.rebase(fresh.draft ?? fresh.published, !!fresh.draft)
      applyMerged(m, (fresh.draft ?? fresh.published) as Record<string, any> | null)
      // The fields the event names (the server's diff; a save of ours may already have brought them) and the ones the copy changed.
      const named = [...(e.fields?.[`drafts.${id}`] ?? []), ...(e.fields?.[id] ?? [])].filter((f) => !f.startsWith('_') && typeDef.fields.some((x) => x.name === f))
      const changed = [...new Set([...named, ...m.changed.filter((f) => !f.startsWith('_'))])]
      if (!restart) setRemote({ who, kind: e.author?.kind ?? 'system', at: e.at, kept: kept || autosave.hasPending(), fields: changed.map((f) => fieldLabel(f)) })
      if (changed.length && !restart) {
        const at = Date.now()
        setChangedBy((cur) => { const n = new Map(cur); for (const f of changed) n.set(f, { who, kind: e.author?.kind ?? 'system', at }); return n })
      }
      showConflicts(m.conflicts, who)
      invalidateLists()
    }).catch(() => {})
  }
  useEffect(() => onLiveChange((e) => {
    if (e.scope === 'dataset' || e.documentIds.some((d) => d === id || d === 'drafts.' + id)) onRemote.current(e)
  }), [id])
  // TES-434: events were missed (the stream restarted, or this tab was offline too long): catch up quietly.
  useEffect(() => onLiveEvent((e) => {
    if (e.type === 'restart') onRemote.current({ type: 'change', id: '', tags: [], documentIds: [id], perspective: 'drafts', at: new Date().toISOString() }, true)
  }), [id])
  useEffect(() => { setRemote(null); setConflict(null); setChangedBy(new Map()) }, [id])
  // TES-434: "changed by" marks fade after ten seconds.
  useEffect(() => {
    if (!changedBy.size) return
    const t = setTimeout(() => setChangedBy((cur) => { const n = new Map([...cur].filter(([, c]) => Date.now() - c.at < 10_000)); return n.size === cur.size ? cur : n }), 10_500)
    return () => clearTimeout(t)
  }, [changedBy])
  useEffect(() => {
    if (!remote || remote.kept) return
    const t = setTimeout(() => setRemote(null), 15_000)
    return () => clearTimeout(t)
  }, [remote])

  useEffect(() => {
    if (!info || !replaceNext.current) return
    const r = replacing.current
    const cur = info.draft ?? info.published
    setDoc((d) => {
      const n = clone(cur) as Record<string, any> | null
      if (!r?.fields.size || !d) return n
      if (!n) return d
      for (const k of r.fields) { if (k in d) n[k] = d[k]; else delete n[k] } // TES-369: keep what was typed meanwhile
      return n
    })
    // A save that finished meanwhile already moved the revision on; this copy may predate it.
    if (!r?.saved) autosave.reset(cur, !!info.draft)
    settleReplace()
  }, [info])

  const onField = (name: string, v: unknown) => {
    onEdit(name)
    setDoc((d) => { const n = { ...d }; if (v === undefined) delete n[name]; else n[name] = v; return n })
    replacing.current?.fields.add(name)
    autosave.queue(name, v)
  }
  const restoreKept = () => {
    if (!kept) return
    for (const [k, v] of Object.entries(kept.edits.fields)) onField(k, v === null ? undefined : v)
    unsavedEdits.clear(kept.key)
    setKept(null)
    toast.success('Unsaved changes restored', { description: 'They are being saved now.' })
  }
  const discardKept = () => { if (kept) unsavedEdits.clear(kept.key); setKept(null) }

  return {
    doc, autosave, onField, reload, requestReplace, switchPerspective,
    remote, dismissRemote: () => setRemote(null),
    changedBy, conflict, dismissConflict: () => setConflict(null),
    kept, restoreKept, discardKept,
  }
}

// Type builder (TES-480): edit the fields of a type visually. The draft is the stored type JSON (model:
// @separecms/type-editor); every change is an undo step; saving is the type dry run, the review dialog, then
// PUT /schema/types/:name (what MCP upsert_type does). Renames and removals of saved fields are guided (dialogs.tsx).
// On a schema managed in code, a plugin's type or without schema:write the builder is read-only and says why.
// TES-480 follow-ups: fields move between lists by drag or keyboard (FieldRows), the type's options are in the settings
// panel (TypeOptions), a saved type that someone else changed under an open draft is noticed (the schema is read again
// while the draft is open, and the save carries ifVersion): the person reloads their version or merges, and a new type
// or taxonomy that a custom Content structure does not open can be added to it (StructureNotice).
// Layout: one header (back, Schema › type, name, what it is, a Read-only badge that says why, the
// tabs Fields / Settings / Preview / Code and the actions) instead of the Schema header, a type header and a banner.
// Fields is a dense list that uses the width (FieldRows); the settings of a field open in a panel on the right only
// when one is selected (a sheet on narrow screens; Escape closes it). The type's own settings are the Settings tab.
// Changes are staged as before: a bar at the bottom says how many and holds Review and save.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, ChevronRight, CircleAlert, Code2, DatabaseZap, Eye, GitMerge, ListTree, Loader2, Lock, Redo2, RotateCcw, Save, Settings2, Sparkles, Undo2, Unlock, UsersRound } from 'lucide-react'
import { toast } from 'sonner'
import {
  acceptProposed, addField, addSection, allFields, applyRename, asDraftField, contextOf, discardProposed, draftIssues, duplicateField, fieldsOf, findField, historyOf, historyPush, historyRedo,
  historyUndo, markSaved, mergeTypes, moveFieldTo, newField, openDraft, openDraftOver, paletteFor, proposedCount, removeField, removeSection, renamePath, replaceField, toTypeDef, uniqueName, updateField,
  updateSection, updateType, type Draft, type History, type Json, type PaletteItem,
} from '@separecms/type-editor'
import { typeToCode } from '@separecms/schema-builder'
import { useProject } from '@/lib/project'
import { useHotkey, useMediaQuery } from '@/lib/hooks'
import { qk } from '@/lib/queries'
import { ApiError, api } from '@/lib/api'
import type { SchemaSaveResult, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { confirmDialog } from '@/components/app/confirm'
import { CodeBlock, modKey } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { withCode } from '@/components/app/code-text' // TES-686: issue hints name keys and tools in backticks
import { ReviewDialog, needsForce } from '../dialogs'
import { useOwnerChange } from '../owner'
import { schemaTypeIcon } from '../icons'
import { StructureNotice } from '../structure-reach'
import { DataCheck, useTypeIntegrityCount } from '../DataCheck' // TES-514
import { FieldRows, type FieldPlace, type RowActions } from './FieldRows'
import { FieldSettings, type FieldTypeInfo } from './FieldSettings'
import { TypeSettings } from './TypeSettings'
import { Palette } from './Palette'
import { FormPreview } from './FormPreview'
import { AiDialog, RemoveDialog, RenameDialog, type TypeProposal } from './dialogs'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x))
const MERGE_MS = 1500
const OVERLAY = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-radix-popper-content-wrapper]'
type View = 'build' | 'settings' | 'preview' | 'code' | 'data'

/**
 * How many things differ between the saved type and the draft: each field that was added, removed or changed, a new
 * order of the fields, and each setting of the type itself. The staged-changes bar shows it.
 */
function changeCount(saved: Json | null, now: Json): number {
  if (!saved) return 0
  const fields = (t: Json) => (Array.isArray(t.fields) ? (t.fields as Json[]) : [])
  let n = 0
  for (const k of new Set([...Object.keys(saved), ...Object.keys(now)])) if (k !== 'fields' && stable(saved[k]) !== stable(now[k])) n++
  const was = new Map(fields(saved).map((f) => [String(f.name), f])), is = new Map(fields(now).map((f) => [String(f.name), f]))
  for (const [name, f] of is) { const old = was.get(name); if (!old || stable(old) !== stable(f)) n++ }
  for (const name of was.keys()) if (!is.has(name)) n++
  const kept = (m: Map<string, Json>, other: Map<string, Json>) => [...m.keys()].filter((k) => other.has(k)).join('\n')
  if (kept(was, is) !== kept(is, was)) n++
  return n
}

export interface BuilderProps {
  /** The saved type (undefined: a new type that is not saved yet). */
  type?: TypeDef
  /** A new type's starting draft, or a proposal to review. */
  initial?: Draft
  /** What the AI said about the starting draft. */
  initialProposal?: { notes: string; skipped: string[] }
  onClose: () => void
  onSaved: (name: string) => void
  /** TES-514: open on the Data check tab (a link from the Schema screen or the save review). */
  initialView?: 'data'
}

export function TypeBuilder({ type, initial, initialProposal, onClose, onSaved, initialView }: BuilderProps) {
  const p = useProject()
  const qc = useQueryClient()
  const wide = useMediaQuery('(min-width: 1024px)')
  const owner = useOwnerChange()
  const live = p.schemaOwner === 'live'
  const readOnly = !live || !p.can('schema:write') || !!type?.plugin
  const [history, setHistory] = useState<History<Draft>>(() => historyOf(initial ?? openDraft(type as unknown as Json)))
  const draft = history.present
  const lastMerge = useRef<{ key: string; at: number } | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [panel, setPanel] = useState(false) // phones and tablets: the field settings sheet
  // A new type without a name starts with its settings (title, name); everything else with its fields.
  const [view, setView] = useState<View>(() => (initialView && type?.type === 'document' ? initialView : initial?.isNew && !initial.def.name ? 'settings' : 'build'))
  const [palette, setPalette] = useState<{ owner: string | null; label?: string; place?: Partial<FieldPlace> } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [renaming, setRenaming] = useState<{ name: string; title: string; path: string; taken: string[] } | null>(null)
  // The saved type the draft was opened from, and the schema version it was read at (sent as ifVersion).
  const [base, setBase] = useState<{ type: Json | null; version: number }>(() => ({ type: (type as unknown as Json) ?? null, version: p.schemaVersion }))
  // The saved type changed under a draft with changes: theirs, until the person reloads or merges.
  const [conflict, setConflict] = useState<{ theirs: Json; version: number } | null>(null)
  const [merged, setMerged] = useState<string[] | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [ai, setAi] = useState(false)
  const [proposal, setProposal] = useState<{ notes: string; skipped: string[] } | null>(initialProposal ?? null)
  const [review, setReview] = useState<SchemaSaveResult | null>(null)
  const [busy, setBusy] = useState<'review' | 'save' | null>(null)
  const [serverIssues, setServerIssues] = useState<{ path: string; message: string; hint?: string }[]>([])
  const [showIssues, setShowIssues] = useState(false)

  const isForm = draft.def.form != null && typeof draft.def.form === 'object'
  // TES-687: a form's fields are named as its palette names them (a reference is a "Linked document").
  const ctx = useMemo(() => ({ ...contextOf(p.schema.types as unknown as Json[], draft.def.name), form: isForm }), [p.schema, draft.def.name, isForm])
  const items = useMemo(() => paletteFor(ctx, { form: isForm }), [ctx, isForm])
  // The server's field type registry: titles and the options form of every field type, plugin types included.
  const registry = useQuery({ queryKey: ['field-types'], staleTime: 300_000, retry: false, queryFn: () => api<{ fieldTypes: FieldTypeInfo[] }>('/v1/field-types') })
  const fieldTypes = useMemo(() => new Map((registry.data?.fieldTypes ?? []).map((t) => [t.name, t])), [registry.data])
  const savedJson = useMemo(() => (type ? stable(type) : null), [type])
  const dirty = draft.isNew || stable(toTypeDef(draft)) !== savedJson
  const changes = useMemo(() => (dirty && !draft.isNew ? Math.max(1, changeCount((type as unknown as Json) ?? null, toTypeDef(draft))) : 0), [dirty, draft, type])
  const issues = useMemo(() => draftIssues(draft, ctx, { existingTypes: p.schema.types.map((t) => t.name) }), [draft, ctx, p.schema])
  const byField = useMemo(() => { const m = new Map<string, string[]>(); for (const i of issues) if (i.key) m.set(i.key, [...(m.get(i.key) ?? []), i.message]); return m }, [issues])
  const typeProblems = issues.filter((i) => !i.key).map((i) => i.message)
  const found = selected ? findField(draft, selected) : null
  const proposed = proposedCount(draft)
  const Icon = schemaTypeIcon(draft.def as never)
  // TES-514: stored documents of the saved type that hold data the schema does not describe (this dataset).
  const hasData = !!type && type.type === 'document' && p.can('content:read')
  const stray = useTypeIntegrityCount(hasData ? type.name : undefined)
  const what = draft.def.type === 'object' ? 'Reusable field group' : draft.def.taxonomy ? 'Taxonomy' : 'Document type'

  useEffect(() => { if (selected && !findField(draft, selected)) setSelected(null) }, [draft, selected])
  // The saved type changed. Our own save or rename, or a draft without changes: follow it. A draft with changes that
  // someone else's save overtook: keep the draft and say so (reload theirs, or merge).
  const prevSaved = useRef(savedJson)
  const justSaved = useRef(false)
  const ownChange = useRef(false)
  useEffect(() => {
    if (prevSaved.current === savedJson) return
    const clean = justSaved.current || stable(toTypeDef(draft)) === prevSaved.current
    const ours = justSaved.current || ownChange.current
    prevSaved.current = savedJson; justSaved.current = false; ownChange.current = false
    if (!type) return
    if (clean) setHistory(historyOf(openDraft(type as unknown as Json)))
    if (clean || ours || stable(toTypeDef(draft)) === savedJson) { setBase({ type: type as unknown as Json, version: p.schemaVersion }); setConflict(null); return }
    setConflict({ theirs: type as unknown as Json, version: p.schemaVersion })
  }, [savedJson]) // eslint-disable-line react-hooks/exhaustive-deps
  // While a draft has changes, read the schema again now and then (and when the window gets the focus back).
  useEffect(() => {
    if (!dirty || readOnly || draft.isNew) return
    const check = () => { if (document.visibilityState === 'visible') void qc.invalidateQueries({ queryKey: qk.schema(p.pid) }) }
    const timer = window.setInterval(check, 20_000)
    window.addEventListener('focus', check)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', check) }
  }, [dirty, readOnly, draft.isNew, p.pid, qc])
  const reloadTheirs = () => {
    if (!conflict) return
    setHistory(historyOf(openDraft(conflict.theirs))); setBase({ type: conflict.theirs, version: conflict.version }); setConflict(null); setMerged(null); setServerIssues([])
    toast('Reloaded', { description: 'The builder shows the type as it is saved now. Your changes were dropped.' })
  }
  const mergeMine = () => {
    if (!conflict || !base.type) return
    const r = mergeTypes(base.type, toTypeDef(draft), conflict.theirs)
    setHistory(historyOf(openDraftOver(r.type, conflict.theirs))); setBase({ type: conflict.theirs, version: conflict.version }); setConflict(null); setMerged(r.conflicts); setServerIssues([])
    toast.success('Merged', { description: r.conflicts.length ? `Your changes are on top of theirs. ${r.conflicts.length === 1 ? '1 place was' : `${r.conflicts.length} places were`} changed on both sides: yours were kept. Check them before saving.` : 'Your changes are on top of theirs. Review and save when ready.' })
  }
  // TES-674: an in-app link asks before it drops the changes; closing the tab asks in the browser.
  useUnsavedChangesGuard(dirty && !readOnly, 'Your changes to this type are not saved yet. Leave without saving?')

  /** One change: a new undo step, or (typing in the same input) the same step. */
  const apply = (next: Draft, merge?: string) => {
    if (readOnly) return
    const now = Date.now()
    const same = !!merge && lastMerge.current?.key === merge && now - lastMerge.current.at < MERGE_MS
    lastMerge.current = merge ? { key: merge, at: now } : null
    setHistory((h) => historyPush(h, next, same))
    setServerIssues([])
  }
  const undo = () => { lastMerge.current = null; setHistory(historyUndo) }
  const redo = () => { lastMerge.current = null; setHistory(historyRedo) }
  const onKey = (e: React.KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
    const el = e.target as HTMLElement
    if (el.closest('input, textarea, [contenteditable=true]')) return
    e.preventDefault()
    if (e.shiftKey) redo(); else undo()
  }

  const select = (key: string | null) => { setSelected(key); setPanel(true); setView('build') }
  /** Close the field panel and give the focus back to the field's row. */
  const closePanel = () => {
    const key = selected
    setSelected(null); setPanel(false)
    if (key) requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-key="${key}"] [data-row-main]`)?.focus())
  }
  // Escape closes the field panel, unless a dialog, a menu or a select is open (it closes that).
  useHotkey('escape', (e) => {
    if (e.defaultPrevented || (e.target instanceof Element && e.target.closest(OVERLAY)) || document.querySelector('[role=dialog][data-state=open], [role=alertdialog][data-state=open]')) return
    closePanel()
  }, wide && !!selected && view === 'build')
  const actions: RowActions = {
    select,
    add: (o, label, place) => setPalette({ owner: o, label, place }),
    duplicate: (key) => apply(duplicateField(draft, key)),
    moveTo: (key, o, index, place) => {
      const moved = moveFieldTo(draft, key, o, index)
      apply(markSaved(place && o === null ? updateField(moved, key, { group: place.group, fieldset: place.fieldset }) : moved, base.type ?? undefined))
    },
    remove: (key) => {
      const f = findField(draft, key)
      if (!f) return
      if (f.node._saved && type) setRemoving(key); else apply(removeField(draft, key))
    },
  }
  const pick = (item: PaletteItem) => {
    const list = fieldsOf(draft, palette?.owner ?? null)
    if (!list) return
    const f = newField(item, list, ctx)
    const group = palette?.owner == null ? palette?.place?.group : undefined
    apply(addField(draft, palette?.owner ?? null, group ? { ...f, group } : f))
    setSelected(f._k)
    if (wide) setPanel(true)
  }

  // The saved type without the field being removed (for the server's count of documents that hold a value).
  const removingFound = removing ? findField(draft, removing) : null
  const removeCandidate = useMemo(() => {
    if (!removingFound || !type) return null
    if (removingFound.path.length !== removingFound.depth + 1) return null // inside a list item: the server cannot count there
    const base = openDraft(type as unknown as Json)
    const match = allFields(base).find((x) => x.path.join('.') === removingFound.path.join('.'))
    return match ? toTypeDef(removeField(base, match.node._k)) : null
  }, [removingFound, type])

  const startReview = async () => {
    if (issues.length) { setShowIssues(true); toast.error(issues.length === 1 ? 'Fix 1 problem first' : `Fix ${issues.length} problems first`, { description: issues[0].message }); const k = issues.find((i) => i.key)?.key; if (k) { setSelected(k); setView('build') } else setView('settings'); return }
    if (conflict) { toast.error('This type changed while you were editing', { description: 'Merge your changes or reload the saved type first.' }); return }
    setBusy('review'); setServerIssues([])
    try {
      const dry = await p.papi.send<SchemaSaveResult>(`/schema/types/${draft.def.name}`, { method: 'PUT', query: { dryRun: true, ifVersion: base.version }, body: toTypeDef(draft) })
      if (!dry.changes.length) toast('No changes to save')
      else setReview(dry)
    } catch (e) { handleError(e) } finally { setBusy(null) }
  }
  const handleError = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'invalid_schema' && Array.isArray(e.details)) { setServerIssues(e.details); setShowIssues(true); return }
    if (e instanceof ApiError && e.code === 'schema_breaking_change' && e.details?.changes) { setReview(e.details); return }
    // Someone saved this type after the draft was opened: read the schema again; the notice offers reload or merge.
    if (e instanceof ApiError && e.code === 'schema_type_changed') { setReview(null); void qc.invalidateQueries({ queryKey: qk.schema(p.pid) }); toast.error('This type changed while you were editing', { description: 'Nothing was saved. Merge your changes or reload the saved type.' }); return }
    toastError(e)
  }
  const save = async () => {
    setBusy('save')
    const def = toTypeDef(draft)
    try {
      const r = await p.papi.send<SchemaSaveResult>(`/schema/types/${draft.def.name}`, { method: 'PUT', query: { force: needsForce(review) ? true : undefined, ifVersion: base.version }, body: def })
      setReview(null); setProposal(null); setShowIssues(false); setMerged(null)
      setBase({ type: def, version: r.version })
      await qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      for (const k of ['docs', 'issues', 'overview', 'schema-code', 'integrity']) qc.invalidateQueries({ queryKey: [k, p.pid] })
      justSaved.current = true
      setHistory(historyOf(openDraft(def)))
      toast.success(`${String(def.title ?? def.name)} saved · schema version ${r.version}`, r.warnings?.length ? { description: r.warnings.map((w) => w.message).join(' ') } : undefined)
      onSaved(draft.def.name)
    } catch (e) { setReview(null); handleError(e) } finally { setBusy(null) }
  }
  /** Back to the saved type. One undo step, so Undo brings the changes back. */
  const discard = () => {
    if (!type || draft.isNew) return
    if (conflict) { reloadTheirs(); return }
    apply(openDraft(type as unknown as Json))
    toast('Changes discarded', { description: 'The builder shows the saved type again. Undo brings your changes back.' })
  }
  const close = async () => {
    if (dirty && !readOnly && !(await confirmDialog({ title: 'Leave without saving?', description: 'Your changes to this type are not saved yet.', confirmLabel: 'Leave', destructive: true }))) return
    onClose()
  }

  const onProposal = (r: TypeProposal) => {
    const fields = (Array.isArray(r.definition.fields) ? (r.definition.fields as Json[]) : []).filter((f) => r.added.includes(String(f.name)))
    let next = draft
    for (const f of fields) {
      const node = asDraftField(f)
      node.name = uniqueName(next.def.fields, String(f.name))
      node._ai = true
      next = addField(next, null, node)
    }
    apply(next)
    setProposal({ notes: r.notes, skipped: r.skipped })
    toast.success(`${fields.length} ${fields.length === 1 ? 'field' : 'fields'} proposed`, { description: 'Review them in the list. Nothing is saved yet.' })
  }

  // The publishing dates and the authors (TES-688) add their field from the palette, as a person would.
  const addOptionField = (id: 'datetime' | 'byline', name: string, title: string) => {
    const kind = items.find((i) => i.id === id)
    if (!kind) return
    const f = newField(kind, draft.def.fields, ctx, title)
    apply(addField(draft, null, { ...f, name: uniqueName(draft.def.fields, name) }))
  }
  const fieldPanel = (onClose?: () => void) => found && (
    <FieldSettings key={found.node._k} draft={draft} found={found} ctx={ctx} problems={byField.get(found.node._k) ?? []} readOnly={readOnly} fieldTypes={fieldTypes} onClose={onClose}
      canLocalize={p.locales.length > 1 && draft.def.i18n !== 'document'} canRename={p.can('admin')}
      update={(patch, merge) => apply(updateField(draft, found.node._k, patch), merge)} replace={(json) => apply(replaceField(draft, found.node._k, json))}
      rename={() => { const path = renamePath(draft, found.node._k); if (path) setRenaming({ name: String(found.node._saved), title: String(found.node.title || found.node.name), path, taken: found.list.map((x) => String(x.name)) }) }} />
  )
  const title = String(draft.def.title || draft.def.name || `New ${what.toLowerCase()}`)
  const count = draft.def.fields.length
  const why = type?.plugin ? `From the plugin ${type.plugin}` : !live ? 'Managed in code' : 'No permission'

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col" data-testid="type-builder" data-readonly={readOnly || undefined} data-view={view} onKeyDown={onKey}>
      <Tabs value={view} onValueChange={(v) => setView(v as View)} className="contents">
        <header className="flex flex-wrap items-center gap-x-4 border-b bg-background px-4 sm:px-6" data-testid="builder-header">
          <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 py-2.5">
            <Button variant="ghost" size="icon-sm" className="-ml-1.5 shrink-0" aria-label="Back to the type" onClick={() => void close()}><ArrowLeft /></Button>
            <nav aria-label="Breadcrumb" className="hidden shrink-0 items-center gap-1.5 text-sm text-muted-foreground md:flex">
              <button type="button" className="rounded outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50" onClick={() => void close()}>Schema</button>
              <ChevronRight className="size-3.5" aria-hidden />
            </nav>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-accent/60 text-accent-foreground"><Icon className="size-4" aria-hidden /></span>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <h1 className="truncate text-sm font-semibold" data-testid="builder-title">{title}</h1>
              {draft.def.name && <code className="hidden truncate font-mono text-xs text-muted-foreground sm:inline">{draft.def.name}</code>}
              <span className="hidden truncate text-xs text-muted-foreground lg:inline" data-testid="builder-what">{what} · {count} {count === 1 ? 'field' : 'fields'}</span>
            </div>
            {draft.isNew && <Badge variant="outline" className="shrink-0">Not saved yet</Badge>}
            {readOnly && (
              <Popover>
                <PopoverTrigger asChild>
                  <button type="button" data-testid="builder-readonly-badge" aria-label={`Read-only: ${why.toLowerCase()}. Why, and how to change this type`}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border bg-secondary px-2 text-xs font-medium text-secondary-foreground outline-none hover:bg-secondary/70 focus-visible:ring-3 focus-visible:ring-ring/50">
                    <Lock className="size-3" aria-hidden />Read-only<span className="hidden font-normal text-muted-foreground sm:inline">· {why}</span><ChevronDown className="size-3 text-muted-foreground" aria-hidden />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] gap-2" data-testid="builder-readonly">
                  {type?.plugin ? <><p className="font-medium">This type comes from the plugin {type.plugin}.</p><p className="text-muted-foreground">You can look at its fields and its form, but only the plugin changes it.</p></>
                    : !live ? (
                      <>
                        <p className="font-medium">This schema is managed in code, so the builder is read-only.</p>
                        <p className="text-muted-foreground"><>Change the type in your site's <code>separe.config.ts</code> and run <code>separe schema deploy</code>.</>
                          {owner.allowed ? ' A project without a repository can be edited here instead.' : ' An admin can switch a project without a repository to editing in the Studio.'}</p>
                        {owner.allowed && <Button variant="outline" size="sm" className="self-start" disabled={owner.busy} onClick={() => void owner.change('live')}>{owner.busy ? <Loader2 className="animate-spin" /> : <Unlock />}Edit in the Studio</Button>}
                      </>
                    ) : <><p className="font-medium">You can look, but not change.</p><p className="text-muted-foreground">Changing the schema needs the <code>schema:write</code> permission. Ask a project admin.</p></>}
                </PopoverContent>
              </Popover>
            )}
          </div>
          <TabsList className="order-last -mb-px w-full self-end border-b-0 xl:order-none xl:w-auto" aria-label="Parts of the type">
            <TabsTrigger value="build"><ListTree />Fields</TabsTrigger>
            <TabsTrigger value="settings"><Settings2 />Settings</TabsTrigger>
            <TabsTrigger value="preview"><Eye />Preview</TabsTrigger>
            {!type?.plugin && <TabsTrigger value="code"><Code2 />Code</TabsTrigger>}
            {hasData && <TabsTrigger value="data" data-testid="builder-tab-data" aria-label={stray ? `Data check: ${stray} stored document versions hold data the schema does not describe` : 'Data check'}><DatabaseZap />Data check{!!stray && <span className="rounded-full bg-amber-500/15 px-1.5 text-[11px] font-semibold text-amber-700 tabular-nums dark:text-amber-400" data-testid="builder-data-count">{stray}</span>}</TabsTrigger>}
          </TabsList>
          {!readOnly && (
            <div className="flex items-center gap-1.5 py-2">
              <div className="flex">
                <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Undo" disabled={!history.past.length} onClick={undo} data-testid="builder-undo"><Undo2 /></Button></TooltipTrigger><TooltipContent>Undo ({modKey}Z)</TooltipContent></Tooltip>
                <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Redo" disabled={!history.future.length} onClick={redo} data-testid="builder-redo"><Redo2 /></Button></TooltipTrigger><TooltipContent>Redo ({modKey}⇧Z)</TooltipContent></Tooltip>
              </div>
              {!draft.isNew && p.moduleOn('ai') && <Button variant="outline" size="sm" onClick={() => setAi(true)} data-testid="builder-ai" aria-label="Suggest fields" className="max-sm:px-2"><Sparkles /><span className="max-sm:hidden">Suggest fields</span></Button>}
            </div>
          )}
        </header>
      </Tabs>

      {conflict && !readOnly && (
        <div role="alert" data-testid="builder-conflict" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm sm:px-6">
          <UsersRound className="size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
          <p className="min-w-0 flex-1 basis-64"><span className="font-medium">This type was changed while you were editing.</span>{' '}
            <span className="text-muted-foreground">Someone else, or an agent, saved it (schema version {conflict.version}). Saving now would replace their change. Merge keeps both: your changes go on top of theirs.</span></p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void (async () => { if (await confirmDialog({ title: 'Reload the saved type?', description: 'Your changes in the builder are dropped and the type is shown as it is saved now.', confirmLabel: 'Reload', destructive: true })) reloadTheirs() })()}><RotateCcw />Reload</Button>
            <Button size="sm" onClick={mergeMine} data-testid="builder-merge"><GitMerge />Merge my changes</Button>
          </div>
        </div>
      )}

      {merged && merged.length > 0 && !conflict && !readOnly && (
        <div role="status" data-testid="builder-merged" className="border-b border-amber-500/40 bg-amber-500/5 px-4 py-2.5 text-sm sm:px-6">
          <p><span className="font-medium">Merged. {merged.length === 1 ? '1 place was' : `${merged.length} places were`} changed on both sides; yours were kept:</span> <span className="text-muted-foreground">{merged.join(', ')}.</span>{' '}
            <Button variant="link" size="xs" className="h-auto p-0" onClick={() => setMerged(null)}>Hide</Button></p>
        </div>
      )}

      {!readOnly && !draft.isNew && type && draft.def.type === 'document' && !isForm && <StructureNotice type={type as never} />}

      {proposed > 0 && !readOnly && (
        <div role="status" data-testid="builder-proposal" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-primary/30 bg-primary/5 px-4 py-2.5 text-sm sm:px-6">
          <Sparkles className="size-4 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1 basis-64">
            <p><span className="font-medium">AI proposed {proposed} {proposed === 1 ? 'field' : 'fields'}.</span> <span className="text-muted-foreground">They are marked in the list. Change or remove any of them; they are saved with the type unless you discard them.</span></p>
            {proposal?.notes && <p className="mt-0.5 text-xs text-muted-foreground">{proposal.notes}</p>}
            {!!proposal?.skipped.length && <details className="mt-0.5 text-xs text-muted-foreground"><summary className="cursor-pointer">{proposal.skipped.length} left out</summary><ul className="mt-1 list-disc pl-5">{proposal.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul></details>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => { apply(discardProposed(draft)); setProposal(null) }}>Discard</Button>
            <Button size="sm" onClick={() => { apply(acceptProposed(draft)); setProposal(null) }}>Accept</Button>
          </div>
        </div>
      )}

      {showIssues && (issues.length > 0 || serverIssues.length > 0) && (
        <div role="alert" data-testid="builder-issues" className="border-b border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm sm:px-6">
          <p className="flex items-center gap-2 font-medium text-destructive"><CircleAlert className="size-4" aria-hidden />{serverIssues.length ? 'The server found a problem in the definition' : issues.length === 1 ? '1 problem to fix before saving' : `${issues.length} problems to fix before saving`}</p>
          <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto text-xs">
            {issues.map((i, n) => <li key={`c${n}`}>{i.key ? <button type="button" className="text-left underline decoration-destructive/40 underline-offset-2 hover:decoration-destructive" onClick={() => select(i.key)}>{i.message}</button> : i.message}</li>)}
            {serverIssues.map((i, n) => <li key={`s${n}`}><code className="font-mono">{i.path}</code>: {i.message}{i.hint && <span className="block text-muted-foreground" data-testid="builder-issue-hint">{withCode(i.hint)}</span>}</li>)}
          </ul>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" data-testid="builder-body">
          {view === 'build' ? <div className="mx-auto w-full max-w-5xl p-4 sm:p-6"><FieldRows draft={draft} ctx={ctx} issues={showIssues ? byField : new Map()} selected={selected} readOnly={readOnly} actions={actions} /></div>
            : view === 'settings' ? (
              <TypeSettings draft={draft} ctx={ctx} multiLocale={p.locales.length > 1} addOptionField={addOptionField} readOnly={readOnly} saved={(type as unknown as Json) ?? null} problems={showIssues ? typeProblems : []} update={(patch, merge) => apply(updateType(draft, patch), merge)}
                addSection={(kind, title) => apply(addSection(draft, kind, title))} updateSection={(kind, name, patch) => apply(updateSection(draft, kind, name, patch), `sec-${kind}-${name}`)}
                removeSection={(kind, name) => apply(removeSection(draft, kind, name))} />
            ) : view === 'preview' ? <div className="mx-auto w-full max-w-4xl p-4 sm:p-6"><FormPreview draft={draft} /></div>
            : view === 'data' && hasData ? <DataCheck type={type} staged={dirty && !readOnly} />
            : <TypeCode draft={draft} staged={dirty && !readOnly && !draft.isNew} />}
        </div>
        {wide && view === 'build' && found && (
          <aside aria-label="Field settings" className="flex w-96 shrink-0 flex-col border-l bg-background" data-testid="field-panel">
            {fieldPanel(closePanel)}
          </aside>
        )}
      </div>

      {dirty && !readOnly && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-background px-4 py-2.5 shadow-[0_-4px_12px_-8px_rgb(0_0_0/0.25)] sm:px-6" data-testid="builder-changes">
          <p role="status" className="min-w-0 flex-1 basis-40 text-sm">
            <span className="font-medium" data-testid="builder-dirty">{draft.isNew ? 'Not saved yet' : `${changes} unsaved ${changes === 1 ? 'change' : 'changes'}`}</span>
            <span className="hidden text-muted-foreground sm:inline"> · Nothing is saved until you review and save.</span>
          </p>
          {!draft.isNew && <Button variant="ghost" size="sm" onClick={discard} data-testid="builder-discard"><RotateCcw />Discard</Button>}
          <Button size="sm" disabled={!!busy} onClick={() => void startReview()} data-testid="builder-save">{busy === 'review' ? <Loader2 className="animate-spin" /> : <Save />}Review and save</Button>
        </div>
      )}

      {!wide && (
        <Sheet open={panel && view === 'build' && !!found} onOpenChange={(o) => { if (!o) closePanel() }}>
          <SheetContent side="right" className="flex flex-col gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md" data-testid="field-panel">
            <SheetHeader className="border-b"><SheetTitle>Field settings</SheetTitle><SheetDescription className="sr-only">{readOnly ? 'What this field is' : 'Changes apply to the draft at once'}</SheetDescription></SheetHeader>
            {fieldPanel()}
          </SheetContent>
        </Sheet>
      )}

      <Palette open={!!palette} onOpenChange={(o) => !o && setPalette(null)} items={items} onPick={pick} into={palette?.label} />
      <RenameDialog type={draft.def.name} group={draft.def.type === 'object'} field={renaming} taken={renaming?.taken ?? []} onOpenChange={(o) => !o && setRenaming(null)}
        onRenamed={(from, to) => {
          ownChange.current = true // the saved type changes with the rename: it is ours, not someone else's
          setHistory((h) => ({ past: h.past.map((d) => applyRename(d, from, to)), present: applyRename(h.present, from, to), future: h.future.map((d) => applyRename(d, from, to)) }))
          setBase((b) => (b.type ? { ...b, type: toTypeDef(applyRename(openDraft(b.type), from, to)) } : b))
        }} />
      <RemoveDialog type={draft.def.name} field={removingFound ? { title: String(removingFound.node.title || removingFound.node.name), path: removingFound.path.join('.') } : null} candidate={removeCandidate}
        onOpenChange={(o) => !o && setRemoving(null)} onConfirm={() => { if (removing) apply(removeField(draft, removing)) }} />
      <AiDialog open={ai} onOpenChange={setAi} type={{ name: draft.def.name, title: String(draft.def.title ?? draft.def.name) }} onProposal={onProposal} />
      <ReviewDialog result={review} onOpenChange={(o) => !o && setReview(null)} onConfirm={() => void save()} saving={busy === 'save'} />
    </div>
  )
}

/** The Code tab: the draft as `defineType` code (what `separe schema pull` would write for it). */
function TypeCode({ draft, staged }: { draft: Draft; staged: boolean }) {
  const code = useMemo(() => { try { return typeToCode(toTypeDef(draft) as never).code } catch (e) { return `// ${(e as Error).message}` } }, [draft])
  return (
    <div className="mx-auto w-full max-w-5xl space-y-3 p-4 sm:p-6" data-testid="builder-code">
      <p className="text-sm text-muted-foreground">This type as code, for <code>schema</code> in your site's <code>separe.config.ts</code>.{staged && ' It includes your unsaved changes.'}</p>
      <CodeBlock code={code} lang="ts" lineNumbers wrap={false} label="As code (separe.config.ts)" className="[&_pre]:max-h-none" testId="type-code" />
    </div>
  )
}

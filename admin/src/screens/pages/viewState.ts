// C14 (TES-517): the state of a type's saved views, shared by the full-width database (Database.tsx) and the desk's
// document list (screens/desk/DocumentList.tsx): the views (GET …/views?type=; the default views while the type has
// none), the open view (`?view=` in the URL), its unsaved definition and the actions on views. Saving a default view,
// or adding a shared view while only the defaults exist, stores the defaults too, so no tab disappears.
// TES-487: personal views (only their owner sees them; content:read is enough) come after the shared ones.
// TES-794: the open view's unsaved filters and sort live in the URL (`filter`, `sort`; the view definition's names,
// lib/content-screens.ts), so a reload or a copied link shows the same view; the rest of an unsaved change (layout,
// columns) stays in memory. A fixed view (a linked view in a page) leaves the URL alone.
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { DocumentView, TypeDef } from '@/lib/types'
import { confirmDialog } from '@/components/app/confirm'
import { invalidatePageTree } from '@/components/tree/api'
import { textTitleFieldOf } from '@/lib/preview'
import { invalidateDesk } from '@/components/structure/api'
import { newDocAttributes } from '@/components/sites/DeskExtras'
import { createDocument } from '@/screens/desk/actions'
import { toastError } from '@/lib/toast'
import { downloadCsv } from '@/components/csv/store' // TES-489
import { defOf, invalidateRows, linkedViewKey, newViewId, sameDef, savedIdOf, useDatabaseHeader, useViews, viewsApi, viewsKey, type ViewDef } from './api'
import { columnsOf, fieldsForLayouts, viewFields } from './fields'
import { LAYOUTS, newPageValues, type ViewFilter, type ViewLayout } from './model'
import { useListState } from '@/screens/desk/listMemory' // TES-883
import { parseFilter, parseSort, writeContentList } from '@/lib/content-screens'

export interface ViewStateOptions {
  /**
   * The starting point of a default view's definition: a structure pane's own order (`sort`) replaces the default
   * views' "last edited first", so opening the pane does not count as a change.
   */
  base?: Partial<ViewDef>
  /** False: no views (a desk list of several types); nothing is loaded. */
  enabled?: boolean
  /** Values every new document starts with (a structure pane's initial values). */
  initialValues?: Record<string, unknown>
  /**
   * TES-522 (0.77): one view, read by id (a linked view in a page): it is the open view whatever the URL says, the
   * type's view list is not loaded, and with `readOnly` nothing is saved or created from it (no inline edits).
   */
  fixedView?: DocumentView
  readOnly?: boolean
}

export type ViewState = ReturnType<typeof useViewState>

export function useViewState(typeDef: TypeDef, opts: ViewStateOptions = {}) {
  const p = useProject()
  const qc = useQueryClient()
  const type = typeDef.name
  const listed = opts.enabled !== false && !opts.fixedView
  const viewsQ = useViews(p, type, listed)
  // TES-522 (0.77): the database header belongs to the type (the same answer as the views).
  const headerQ = useDatabaseHeader(p, type, listed)
  const header = headerQ.data ?? {}
  /** The stored header has arrived (until then the database shows no description, not the type's for a moment). */
  const headerReady = headerQ.data !== undefined || !!headerQ.error
  const views = opts.fixedView ? [opts.fixedView] : viewsQ.data ?? []
  const [params, setParams] = useSearchParams()
  const wanted = params.get('view')
  const view = opts.fixedView ?? views.find((v) => v.id === wanted) ?? views[0]
  const url = !opts.fixedView
  /** TES-794: the URL's filters and sort belong to the open view; another view starts from its own. */
  const dropUrl = (n: URLSearchParams) => (url ? writeContentList(n, { filter: null, sort: null }) : n)
  const select = (id: string) => setParams((cur) => { const n = dropUrl(new URLSearchParams(cur)); n.set('view', id); return n }, { replace: true })
  /** The saved definition the view starts from (a default view takes the pane's base). */
  const baseOf = (v: DocumentView): ViewDef => (v.default && opts.base ? { ...defOf(v), ...opts.base } : defOf(v))
  const [drafts, setDrafts] = useListState<Record<string, ViewDef>>('drafts', {})
  const urlFilter = url ? parseFilter(params.get('filter')) : null
  const urlSort = url ? parseSort(params.get('sort')) : null
  const fromUrl: Partial<ViewDef> = { ...(urlFilter ? { filter: urlFilter as ViewFilter[] } : {}), ...(urlSort ? { sort: urlSort } : {}) }
  const changedHere = !!view && (!!drafts[view.id] || !!urlFilter || !!urlSort)
  const draft = view ? (changedHere ? { ...(drafts[view.id] ?? baseOf(view)), ...fromUrl } : baseOf(view)) : undefined
  const dirty = !!view && changedHere && !sameDef(draft!, baseOf(view))
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
  /** The URL's `filter` for these filter rows of the open view: none when they are the view's own. */
  const filterParam = (next: ViewFilter[] | undefined): ViewFilter[] | null => (view && same(next, baseOf(view).filter) ? null : next ?? [])
  const change = (next: Partial<ViewDef>) => {
    if (!view) return
    if (url && ('filter' in next || 'sort' in next)) {
      const base = baseOf(view)
      // No sort reads "last edited first": written as that, so it still differs from a view with its own sort.
      const sort = next.sort && !next.sort.length ? [{ field: '_updatedAt', dir: 'desc' as const }] : next.sort
      setParams((cur) => writeContentList(cur, {
        ...('filter' in next ? { filter: filterParam(next.filter) } : {}),
        ...('sort' in next ? { sort: same(next.sort, base.sort) ? null : sort ?? null } : {}),
      }), { replace: true })
      const { filter: _f, sort: _s, ...rest } = next
      if (!Object.keys(rest).length) return
      next = rest
    }
    setDrafts((d) => ({ ...d, [view.id]: { ...(d[view.id] ?? baseOf(view)), ...next } }))
  }
  const reset = () => {
    if (!view) return
    setDrafts((d) => { const n = { ...d }; delete n[view.id]; return n })
    if (url && (urlFilter || urlSort)) setParams((cur) => dropUrl(new URLSearchParams(cur)), { replace: true })
  }
  const canSave = !opts.readOnly && p.can('content:write') && p.canWriteType(type)
  const canKeep = (v?: DocumentView) => (v?.personal ? true : canSave)
  const ctx = useMemo(() => ({ schema: p.schema, locales: p.locales, defaultLocale: p.defaultLocale, types: p.schema.types.filter((t) => t.type === 'document' && p.canReadType(t.name)).map((t) => t.name) }), [p.schema, p.locales, p.defaultLocale]) // eslint-disable-line react-hooks/exhaustive-deps
  const fields = useMemo(() => viewFields(typeDef, p.schema, ctx), [typeDef, p.schema, ctx])
  const groupable = fields.filter((f) => f.groupable)
  const images = fields.filter((f) => f.field?.type === 'image')
  // TES-522: the fields the later layouts use (src/views/service.ts dateFields, geoFields, chartFields, formFields).
  const layoutFields = useMemo(() => fieldsForLayouts(typeDef, fields), [typeDef, fields])
  const { dates, calendarDates, geos, numbers, chartable, recordFields } = layoutFields
  /** Why a layout cannot be picked for this type (no entry: it can). */
  const unavailable = useMemo<Partial<Record<ViewLayout, string>>>(() => ({
    ...(groupable.length ? {} : { board: 'No field to group by' }),
    // TES-825: a calendar of only the created and updated dates is not offered either (an agent can still make one).
    ...(dates.length ? {} : { timeline: 'No date field', calendar: 'No date field' }),
    ...(geos.length ? {} : { map: 'No location field' }),
    ...(canSave ? {} : { record: 'You cannot create these' }),
  }), [groupable.length, dates.length, geos.length, canSave])
  const [busy, setBusy] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<DocumentView | null>(null)
  const vapi = viewsApi(p)
  // TES-522: linked views in pages read a view by id: a saved, renamed or deleted view refreshes them too.
  const refreshViews = () => Promise.all([qc.invalidateQueries({ queryKey: viewsKey(p.pid, p.ds, type) }), qc.invalidateQueries({ queryKey: linkedViewKey(p.pid, p.ds) })])
  const uniqueName = (base: string) => { let n = base, i = 2; while (views.some((v) => v.name.toLowerCase() === n.toLowerCase())) n = `${base} ${i++}`; return n }

  /** Store the default views (as they are, or with `override` for one of them) so they stay when a view is saved. */
  const materialize = async (override?: { id: string; def: ViewDef }) => {
    for (const v of views.filter((x) => x.default)) await vapi.put(savedIdOf(v), { type, ...(override?.id === v.id ? override.def : defOf(v)), position: v.position })
  }
  const save = async () => {
    if (!view || !draft) return
    setBusy('save')
    try {
      // reset() before select(): both write the URL in one go, and the later write wins (it drops the URL's filters too).
      if (view.default) { await materialize({ id: view.id, def: draft }); reset(); select(savedIdOf(view)) }
      else { await vapi.put(view.id, { type, ...defOf(draft), personal: !!view.personal, position: view.position }); reset() }
      await refreshViews()
      toast.success(`View “${draft.name}” saved`)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  /** TES-487: the current filters, sort and columns as a new personal view; the shared view stays as it was. */
  const saveForMe = async () => {
    if (!view || !draft) return
    setBusy('mine')
    try {
      const name = uniqueName(view.personal ? draft.name : `My ${draft.name}`)
      const id = newViewId(name)
      await vapi.put(id, { type, ...defOf(draft), name, personal: true })
      reset()
      await refreshViews()
      select(id)
      toast.success(`Saved “${name}” for you`, { description: 'Only you see this view.' })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const exportCsv = async () => {
    if (!view || !draft) return
    setBusy('export')
    try { await downloadCsv(p, { type, viewId: view.id, name: draft.name, view: dirty ? { ...defOf(draft), type } : undefined, lang: p.defaultLocale }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  /**
   * TES-522: what a view of a layout starts with (or keeps, switching layouts): a calendar's date (the first date
   * field, else Created), a timeline's start and end (an end-like second date field), a map's first location field,
   * a chart grouped by the first select field (else a reference or list, else the status).
   */
  const layoutDefaults = (kind: ViewLayout, cur?: Partial<ViewDef>): Partial<ViewDef> => {
    const has = (list: { id: string }[], id?: string | null) => !!id && list.some((f) => f.id === id)
    switch (kind) {
      case 'calendar': return { date: has(calendarDates, cur?.date) ? cur!.date : dates[0]?.id ?? '_createdAt' }
      case 'timeline': {
        const date = has(dates, cur?.date) ? cur!.date! : dates[0]?.id ?? null
        const others = dates.filter((f) => f.id !== date)
        const endDate = has(others, cur?.endDate) ? cur!.endDate! : others.find((f) => /end|until|due|finish|to$/i.test(f.id))?.id ?? null
        return { date, endDate }
      }
      case 'map': return { geo: has(geos, cur?.geo) ? cur!.geo : geos[0]?.id ?? null }
      case 'chart': {
        if (cur?.chart && has(chartable, cur.chart.by)) return { chart: cur.chart }
        const by = groupable.find((f) => chartable.some((c) => c.id === f.id)) ?? chartable.find((f) => ['reference', 'references', 'strings'].includes(f.builder.kind) && !f.status) ?? chartable.find((f) => f.status) ?? chartable[0]
        return { chart: by ? { by: by.id } : null }
      }
      default: return {}
    }
  }
  /** The columns a new view of a layout shows: a list, gallery, calendar or map a few properties, a record view the fields it fills in. */
  const layoutColumns = (kind: ViewLayout, all: string[], extra: Partial<ViewDef>) => {
    const plain = all.filter((c) => !images.some((f) => f.id === c) && c !== extra.date && c !== extra.endDate && c !== extra.geo)
    if (kind === 'list' || kind === 'gallery' || kind === 'calendar' || kind === 'map' || kind === 'timeline') return plain.slice(0, kind === 'timeline' ? 2 : 3)
    if (kind === 'record') return all.filter((c) => recordFields.includes(c)).slice(0, 8)
    if (kind === 'chart') return []
    return all
  }
  /** A new view of a layout: a board groups by the first groupable field, a list shows three properties. */
  const addView = async (kind: ViewLayout, personal = false) => {
    setBusy('add')
    try {
      if (!personal && views.every((v) => v.default || v.personal)) await materialize()
      const label = LAYOUTS.find((l) => l.id === kind)?.label ?? 'View'
      const name = uniqueName(personal ? `My ${label.toLowerCase()}` : label)
      const id = newViewId(name)
      const groupBy = kind === 'board' ? groupable[0]?.id ?? null : null
      const all = columnsOf({ columns: [], kind, groupBy }, typeDef).filter((c) => c !== groupBy)
      const extra = layoutDefaults(kind)
      const columns = layoutColumns(kind, all, extra)
      await vapi.put(id, { type, name, kind, columns, sort: [], filter: [], groupBy, personal, ...extra })
      await refreshViews()
      select(id)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const renameView = async (v: DocumentView, name: string) => {
    setRenaming(null)
    if (!name.trim() || name.trim() === v.name) return
    if (v.id === view?.id && drafts[v.id]) { change({ name: name.trim() }); return }
    try {
      if (v.default) { await materialize({ id: v.id, def: { ...defOf(v), name: name.trim() } }); select(savedIdOf(v)) }
      else await vapi.put(v.id, { type, ...defOf(v), name: name.trim(), personal: !!v.personal, position: v.position })
      await refreshViews()
    } catch (e) { toastError(e) }
  }
  const duplicateView = async (v: DocumentView) => {
    try {
      const personal = !!v.personal || !canSave // a copy of a personal view, or by someone who cannot save shared ones, is personal
      if (!personal && views.every((x) => x.default || x.personal)) await materialize()
      const name = uniqueName(`${v.name} copy`)
      const id = newViewId(name)
      await vapi.put(id, { type, ...defOf(v.id === view?.id && draft ? draft : v), name, personal })
      await refreshViews()
      select(id)
    } catch (e) { toastError(e) }
  }
  const deleteView = async (v: DocumentView) => {
    if (!(await confirmDialog({ title: `Delete the view “${v.name}”?`, description: v.personal ? 'Your personal view is removed. The documents stay as they are.' : 'The view is removed for everyone. The documents stay as they are.', confirmLabel: 'Delete view', destructive: true }))) return
    try {
      await vapi.remove(v.id)
      setDrafts((d) => { const n = { ...d }; delete n[v.id]; return n })
      await refreshViews()
      if (v.id === view?.id) setParams((cur) => { const n = dropUrl(new URLSearchParams(cur)); n.delete('view'); return n }, { replace: true })
    } catch (e) { toastError(e) }
  }
  /** Switch the open view's layout (unsaved until Save view): a board needs a field to group by. */
  const setLayout = (kind: ViewLayout) => {
    if (!draft || draft.kind === kind) return
    const groupBy = kind === 'board' ? draft.groupBy ?? groupable[0]?.id ?? null : draft.groupBy
    const extra = layoutDefaults(kind, draft)
    // A record view fills in only fields it can; the others keep their columns.
    const columns = kind === 'record' ? columnsOf(draft, typeDef).filter((c) => recordFields.includes(c)) : kind === 'board' && groupBy ? draft.columns.filter((c) => c !== groupBy) : draft.columns
    change({ kind, groupBy, columns, ...extra })
  }
  /**
   * TES-522 (0.77): the database header (cover, description) of the type, the same in every view, saved at once. Only
   * the parts given change (null removes one); the views and their unsaved changes are not touched.
   */
  const canEditHeader = canSave
  const saveHeader = async (patch: { cover?: string | null; description?: string | null }) => {
    setBusy('header')
    try {
      await vapi.setHeader(type, patch)
      await refreshViews()
    } catch (e) { toastError(e); throw e } finally { setBusy(null) }
  }

  /**
   * A new document (the ordinary create action) that shows in the open view: the values its filters ask for with "is",
   * the board column it was added to, the title, and (tree types) a place at the end of the top level. Returns its id.
   */
  /** TES-522: the values the open view's filters give a new document ("is" filters), e.g. to prefill a record view. */
  const filterValues = (): Record<string, unknown> => newPageValues(draft?.filter ?? [], fields.map((f) => ({ id: f.id, kind: f.builder.kind, field: f.field })), textTitleFieldOf(typeDef)?.name).set
  const createPage = async (title: string, group?: { value: unknown }, more?: Record<string, unknown>): Promise<string> => {
    const tf = textTitleFieldOf(typeDef)
    const attrs: Record<string, unknown> = { ...opts.initialValues, ...newDocAttributes(p, typeDef), ...more }
    if (tf && title.trim()) attrs[tf.name] = tf.localized ? { [p.defaultLocale]: title.trim() } : title.trim()
    if (typeDef.tree && typeDef.tree.orderable !== false) {
      const last = await p.papi.query<number | null>(p.ds, '*[_type == $type && !defined(parent)] | order(order desc)[0].order', { type }, 'drafts', 'studio.pages.order')
      attrs.order = (typeof last === 'number' ? last : 0) + 10
    }
    const start = newPageValues(draft?.filter ?? [], fields.map((f) => ({ id: f.id, kind: f.builder.kind, field: f.field })), tf?.name,
      group && draft?.groupBy ? { field: draft.groupBy, value: group.value } : undefined)
    // TES-522 (review): the values the caller gives (a form's fields, a calendar day) win over the filters' defaults.
    Object.assign(attrs, start.set, more)
    try {
      const id = await createDocument(p, type, attrs)
      await Promise.all([invalidateRows(qc, p.pid, p.ds, type), invalidatePageTree(qc, p.pid, p.ds, type), qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, type] })])
      invalidateDesk(qc, p.pid, p.ds)
      return id
    } catch (e) { toastError(e); throw e }
  }

  // TES-863: the last view that is not a chart, per type in this tab: a chart's click opens the list in it.
  const lastKey = `separe.views.last.${p.pid}.${p.ds}.${type}`
  useEffect(() => { if (url && view && view.kind !== 'chart') { try { sessionStorage.setItem(lastKey, view.id) } catch { /* storage off */ } } }, [url, view?.id, view?.kind, lastKey]) // eslint-disable-line react-hooks/exhaustive-deps
  /** The view a chart's group opens in: the last one that is not a chart, else a table, else a list, else any other. */
  const listView = (): DocumentView | undefined => {
    let last: string | null = null
    try { last = sessionStorage.getItem(lastKey) } catch { /* storage off */ }
    const lists = views.filter((v) => v.kind !== 'chart')
    return lists.find((v) => v.id === last) ?? lists.find((v) => v.kind === 'table') ?? lists.find((v) => v.kind === 'list') ?? lists[0]
  }

  return {
    createPage, listView,
    typeDef, type, viewsQ, views, view, draft, dirty, drafts, select, change, filterParam, reset, canSave, canKeep, fields, groupable, images,
    busy, renaming, setRenaming, save, saveForMe, exportCsv, addView, renameView, duplicateView, deleteView, setLayout,
    dates, calendarDates, geos, numbers, chartable, recordFields, unavailable, header, headerReady, canEditHeader, saveHeader, filterValues, // TES-522
  }
}

// TES-725: Edit dashboard, for project admins (TES-817 K3: and organization administrators). It edits a copy of the
// stored definition (or of the default, to start from) and saves it in one PUT …/definition; Cancel drops the copy,
// Reset to default deletes the definition. The server checks the definition on save (unknown widgets, widths,
// settings, saved views); its error names the widget, which is marked here.
// The editor shows the dashboard as it will look: each widget draws live in its own card, with a slim chrome in the
// card's title row (./editor/WidgetTile.tsx: the drag handle, the width, title and settings, Move and Remove).
//   Sections (./editor/SectionEditor.tsx): an inline, labelled title; Move; Remove; Add widget at the end of the grid.
//   Tabs (./editor/TabBar.tsx, TES-817 K2): each a dashboard of its own, for everyone or some roles ("Shown to").
//   Add widget (./editor/WidgetPicker.tsx): the catalogue, searchable, by category, with who sees each widget.
//   Drag and drop: one context over every section of the open tab, so a widget moves within a section and between
//   sections; while one is dragged by the pointer every tile is its compact card, and the dragged one is outlined
//   where it lands. The keyboard drags too (Space, the arrow keys, Space), and each tile's menu has Move up, Move down and
//   Move to section.
//   Undo and Redo (⌘Z, ⇧⌘Z) step through every change of this session; Remove says so in a toast with Undo.
//   The bar (./editor/Toolbar.tsx) says when there are unsaved changes; leaving asks first; ⌘S saves.
// TES-817: Templates opens the gallery (./TemplateGallery.tsx); applying one saves it and closes the editor. K3: an
// organization administrator saves the dashboard as a template of the organization (More › Save as template).
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DndContext, DragOverlay, KeyboardSensor, MeasuringStrategy, PointerSensor, closestCenter, pointerWithin, rectIntersection, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core'
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { GripVertical, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { historyOf, historyPush, historyRedo, historyUndo, type History } from '@separecms/type-editor'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { savedViewsApi } from '@/lib/saved-views'
import { useProjectRoles } from '@/lib/queries'
import { useShortcut } from '@/lib/hooks'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import type { DocumentView } from '@/lib/types'
import { dashboardApi, dashboardKey, ownTabKey, tabsOf, targetKey, type CatalogWidget, type DashboardLayout, type DashboardTarget, type DashboardWidget, type DefinitionItem, type DefinitionSection, type DefinitionTab } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { ActionError, ErrorState } from '@/components/app/common'
import { missingSettings, type JsonSchema } from './WidgetSettingsForm'
import { TemplateGallery } from './TemplateGallery'
import { WidgetIcon } from './WidgetCard'
import { widgetIcon } from './registry'
import { widgetNode } from './render'
import type { DashboardContexts } from './types'
import { LIMITS, PROJECT_ROLE_LABEL, ORG_ROLE_LABEL, clean, defaultsOf, findWidget, keysOf, moveToSection, nextKey, sectionName, stepWidget, summary, tabName, widgetTitle } from './editor/model'
import { EditorToolbar } from './editor/Toolbar'
import { TabBar, TabDialog } from './editor/TabBar'
import { SectionEditor } from './editor/SectionEditor'
import { WidgetTile } from './editor/WidgetTile'
import { WidgetPicker } from './editor/WidgetPicker'
import { SaveTemplateDialog, SettingsDialog } from './editor/dialogs'

/** What the editor edits: the dashboard and the context its widgets draw with (the live previews). */
export type EditorTarget = { target: DashboardTarget & { scope: 'project' }; ctx: DashboardContexts['project'] } | { target: DashboardTarget & { scope: 'organization' }; ctx: DashboardContexts['organization'] }

export default function DashboardEditor({ onDone, tab, toolbarTop = 'top-3', ...on }: EditorTarget & { onDone: () => void; /** The tab shown when editing started. */ tab?: string; /** The bar's sticky offset. */ toolbarTop?: string }) {
  const { target } = on
  const defQ = useQuery({ queryKey: ['dashboard-definition', target.scope, target.id], queryFn: () => dashboardApi.definition(target), staleTime: 0, gcTime: 0 })
  const catQ = useQuery({ queryKey: ['dashboard-catalog', ...targetKey(target)], queryFn: () => dashboardApi.catalog(target), staleTime: 60_000 })
  if (defQ.error || catQ.error) return <ErrorState error={defQ.error ?? catQ.error} onRetry={() => { void defQ.refetch(); void catQ.refetch() }} />
  if (!defQ.data || !catQ.data) {
    return <div className="space-y-4" aria-busy="true" aria-label="Loading the dashboard editor"><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-10 rounded-lg" /><Skeleton className="h-64 rounded-xl" /></div>
  }
  return <Editor on={on} initial={defQ.data.definition} custom={defQ.data.dashboard.custom} saveable={!!defQ.data.saveable} catalog={catQ.data.widgets} onDone={onDone} startTab={tab} toolbarTop={toolbarTop} />
}

const MEASURE_ALWAYS = { droppable: { strategy: MeasuringStrategy.Always } }
/** The pointer's section or tile; the keyboard (no pointer) moves the tile onto its neighbour, so the one it overlaps
 *  most; the gaps between tiles go by the nearest centre. */
const collision: CollisionDetection = (args) => {
  const hit = args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args)
  return hit.length ? hit : closestCenter(args)
}
/** Typing in one field is one undo step. */
const MERGE_MS = 1200

function Editor({ on, initial, custom, saveable, catalog, onDone, startTab, toolbarTop }: { on: EditorTarget; initial: DashboardLayout; custom: boolean; saveable: boolean; catalog: CatalogWidget[]; onDone: () => void; startTab?: string; toolbarTop: string }) {
  const { target } = on
  const org = target.scope === 'organization'
  const qc = useQueryClient()
  const roleNames = useRoleNames(target)
  const initialTabs = useMemo(() => tabsOf(initial).map((t) => ({ ...t, sections: t.sections.length ? t.sections : [{ key: 's1', widgets: [] }] })), [initial])
  const [history, setHistory] = useState<History<DefinitionTab[]>>(() => historyOf(structuredClone(initialTabs)))
  const tabs = history.present
  const [active, setActive] = useState(() => (initialTabs.some((t) => t.key === startTab) ? startTab! : initialTabs[0].key))
  const ti = Math.max(0, tabs.findIndex((t) => t.key === active))
  const sections = tabs[ti].sections
  const [tabDialog, setTabDialog] = useState<{ key: string; fresh?: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const [picker, setPicker] = useState<{ section: string } | null>(null)
  const [editing, setEditing] = useState<{ key: string; fresh?: boolean } | null>(null)
  const [confirm, setConfirm] = useState<'cancel' | 'reset' | null>(null)
  const [gallery, setGallery] = useState(false)
  const [saveAs, setSaveAs] = useState(false)
  const [problem, setProblem] = useState<{ key: string | null; error: ApiError } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [compact, setCompact] = useState(false)
  const dragFrom = useRef<DefinitionTab[] | null>(null)
  const lastMerge = useRef<{ key: string; at: number } | null>(null)
  const byId = useMemo(() => new Map(catalog.map((w) => [w.id, w])), [catalog])
  const viewsQ = useQuery({
    queryKey: ['docs', target.id, target.dataset, 'dashboard-views'],
    queryFn: () => savedViewsApi<DocumentView>('documents', { scope: `project:${target.id}`, dataset: target.dataset }).list(),
    staleTime: 30_000, enabled: !org,
  })
  const viewName = (id: string) => viewsQ.data?.find((v) => v.id === id)?.name ?? id
  const dirty = JSON.stringify(clean(tabs)) !== JSON.stringify(clean(initialTabs))
  const total = sections.reduce((n, s) => n + s.widgets.length, 0)
  const placed = new Set(sections.flatMap((s) => s.widgets.map((w) => w.widget)))
  useUnsavedChangesGuard(dirty && !saving, 'Your changes to the dashboard are not saved yet. Leave without saving?')

  // ---------------------------------------------------------------- changes (each one an undo step)
  /** A change to every tab; `merge` names a field being typed in, so its keystrokes are one step. */
  const updateTabs = (fn: (draft: DefinitionTab[]) => DefinitionTab[], merge?: string) => {
    const now = Date.now()
    const same = !!merge && lastMerge.current?.key === merge && now - lastMerge.current.at < MERGE_MS
    lastMerge.current = merge ? { key: merge, at: now } : null
    setHistory((h) => historyPush(h, fn(structuredClone(h.present)), same))
    setProblem(null)
  }
  /** A change to the sections of the open tab. */
  const update = (fn: (draft: DefinitionSection[]) => DefinitionSection[], merge?: string) => updateTabs((d) => {
    const i = Math.max(0, d.findIndex((t) => t.key === active)); d[i].sections = fn(d[i].sections); return d
  }, merge)
  const undo = () => { lastMerge.current = null; setHistory(historyUndo) }
  const redo = () => { lastMerge.current = null; setHistory(historyRedo) }
  /** Give the focus back to a tile (its drag handle) after a move or a dialog. */
  const focusTile = (key: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-edit-key="${key}"] [data-tile-focus]`)?.focus())

  const addTab = () => {
    const used = keysOf(tabs)
    const key = nextKey('t', used)
    const section = nextKey('s', used)
    // The plain dashboard (tab "main", maybe with a section "main") becomes Overview with a key of its own.
    const first = tabs.length === 1 && !tabs[0].title?.trim() ? ownTabKey(tabs[0], [key, section]) : null
    updateTabs((d) => [...d.map((t, i) => (i === 0 && first ? { ...t, key: first, title: 'Overview' } : t)), { key, title: `Tab ${d.length + 1}`, sections: [{ key: section, widgets: [] }] }])
    setActive(key)
    setTabDialog({ key, fresh: true })
  }
  const addSection = () => {
    const key = nextKey('s', keysOf(tabs))
    update((d) => [...d, { key, title: '', widgets: [] }])
    requestAnimationFrame(() => { const el = document.getElementById(`section-title-${key}`); el?.focus(); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }) })
  }
  const add = (w: CatalogWidget, sectionKey: string) => {
    const key = nextKey('w', keysOf(tabs))
    update((d) => { d.find((s) => s.key === sectionKey)?.widgets.push({ key, widget: w.id, width: w.width }); return d })
    setPicker(null)
    // A widget that needs settings (a saved view, a text) opens them at once.
    if ((w.settingsSchema as JsonSchema | null)?.required?.length) setEditing({ key, fresh: true })
    else requestAnimationFrame(() => { document.querySelector(`[data-edit-key="${key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); focusTile(key) })
  }
  const remove = (key: string) => {
    const at = findWidget(sections, key)
    if (!at) return
    const item = sections[at.si].widgets[at.wi]
    const def = byId.get(item.widget)
    update((d) => { d[at.si].widgets.splice(at.wi, 1); return d })
    toast(`Removed ${item.title?.trim() || (def ? widgetTitle(def) : item.widget)}`, { description: 'It goes away for everyone when you save.', action: { label: 'Undo', onClick: undo } })
  }
  const setWidget = (key: string, next: Partial<DefinitionItem>) => update((d) => {
    const at = findWidget(d, key)
    if (at) Object.assign(d[at.si].widgets[at.wi], next)
    return d
  })

  // ---------------------------------------------------------------- save, reset
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: dashboardKey(target.scope, target.id) }), qc.invalidateQueries({ queryKey: ['dashboard-widget-data', target.scope, target.id] })])
  const save = async () => {
    if (saving || (!dirty && custom)) return
    setSaving(true)
    try {
      await dashboardApi.save(target, clean(tabs))
      await refresh()
      toast.success('Dashboard saved', { description: 'Everyone sees the new layout now.' })
      onDone()
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) {
        const path = String(e.details?.path ?? '')
        const t = /^tabs\[(\d+)\]/.exec(path)
        const tab = t ? tabs[Number(t[1])] : tabs.length === 1 ? tabs[0] : undefined
        if (tab) setActive(tab.key)
        const m = /(?:^|\.)sections\[(\d+)\](?:\.widgets\[(\d+)\])?/.exec(path)
        const list = tab?.sections ?? []
        const key = m ? (m[2] !== undefined ? list[Number(m[1])]?.widgets[Number(m[2])]?.key : list[Number(m[1])]?.key) ?? null : t ? tab?.key ?? null : null
        setProblem({ key, error: e })
        if (key) requestAnimationFrame(() => document.querySelector(`[data-edit-key="${key}"], [data-edit-section="${key}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
      } else toastError(e)
    } finally { setSaving(false) }
  }
  const reset = async () => {
    setSaving(true)
    try {
      await dashboardApi.reset(target)
      await refresh()
      toast.success('The dashboard is back to the default')
      onDone()
    } catch (e) { toastError(e) } finally { setSaving(false); setConfirm(null) }
  }
  useShortcut('form.save', (e) => { e.preventDefault(); void save() }, dirty && !saving)
  /** ⌘Z / ⇧⌘Z outside text fields (they keep their own undo). */
  const onKey = (e: React.KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable=true], [role=dialog]')) return
    e.preventDefault()
    if (e.shiftKey) redo(); else undo()
  }

  // ---------------------------------------------------------------- drag and drop
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const sectionOf = (id: string, list: DefinitionSection[]) => (id.startsWith('section:') ? id.slice(8) : list[findWidget(list, id)?.si ?? -1]?.key)
  /** The open tab's sections, changed in place while dragging (no undo step until the drop). */
  const live = (fn: (d: DefinitionSection[]) => DefinitionSection[]) => setHistory((h) => {
    const d = structuredClone(h.present)
    const i = Math.max(0, d.findIndex((t) => t.key === active))
    d[i].sections = fn(d[i].sections)
    return { ...h, present: d }
  })
  // A compact tile has a new handle: the focus moves to it.
  const onDragStart = (e: DragStartEvent) => {
    dragFrom.current = tabs
    // A pointer drag shrinks every tile to its title; a keyboard drag keeps the layout, so the arrow keys move between the tiles as they look.
    setCompact(!(e.activatorEvent instanceof KeyboardEvent))
    setDragging(String(e.active.id))
    focusTile(String(e.active.id))
  }
  const onDragOver = ({ active: a, over }: DragOverEvent) => {
    if (!over) return
    const id = String(a.id), overId = String(over.id)
    const from = sectionOf(id, sections), to = sectionOf(overId, sections)
    if (!from || !to || from === to) return
    // Into another section: where the pointer is, or at its end.
    live((d) => moveToSection(d, id, to, overId.startsWith('section:') ? undefined : findWidget(d, overId)?.wi))
  }
  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    const before = dragFrom.current
    dragFrom.current = null
    setDragging(null)
    const id = String(a.id)
    if (over && !String(over.id).startsWith('section:') && over.id !== a.id) {
      live((d) => {
        const at = findWidget(d, id), there = findWidget(d, String(over.id))
        if (at && there && at.si === there.si) d[at.si].widgets = arrayMove(d[at.si].widgets, at.wi, there.wi)
        return d
      })
    }
    // The whole drag is one undo step.
    setHistory((h) => (before && JSON.stringify(before) !== JSON.stringify(h.present) ? { past: [...h.past, before], present: h.present, future: [] } : h))
    setProblem(null)
    focusTile(id)
  }
  const onDragCancel = () => {
    const before = dragFrom.current
    dragFrom.current = null
    setDragging(null)
    if (before) setHistory((h) => ({ ...h, present: before }))
  }
  // A tab switch or an undo that removes the dragged widget ends the drag's outline.
  useEffect(() => { if (dragging && !findWidget(sections, dragging)) setDragging(null) }, [dragging, sections])

  /** A placed widget as the live preview draws it: the catalogue's facts, its heading and the settings being edited. */
  const preview = (item: DefinitionItem, section: string) => {
    const def = byId.get(item.widget)
    if (!def) return null
    const w: DashboardWidget = { ...def, key: item.key, section, itemTitle: item.title?.trim() || null, settings: { ...defaultsOf(def.settingsSchema as JsonSchema | null), ...item.settings } }
    return on.target.scope === 'project' ? widgetNode('project', target.id, on.ctx as DashboardContexts['project'], w, true) : widgetNode('organization', target.id, on.ctx as DashboardContexts['organization'], w, true)
  }
  const named = sections.map((s, i) => ({ key: s.key, name: sectionName(s, i) }))
  const editItem = editing && sections.flatMap((s) => s.widgets).find((w) => w.key === editing.key)
  const dragged = dragging ? sections.flatMap((s) => s.widgets).find((w) => w.key === dragging) : undefined
  const galleryTab = tabs.length > 1 ? { key: tabs[ti].key, title: tabName(tabs[ti], ti) } : undefined

  return (
    <div className="space-y-6" data-testid="dashboard-editor" onKeyDown={onKey}>
      <EditorToolbar dirty={dirty} saving={saving} canSave={!saving && (dirty || !custom)} canUndo={history.past.length > 0} canRedo={history.future.length > 0}
        canAdd={total < LIMITS.widgets} saveable={saveable} custom={custom} top={toolbarTop}
        onUndo={undo} onRedo={redo} onAdd={() => setPicker({ section: sections[sections.length - 1].key })} onTemplates={() => setGallery(true)}
        onSaveTemplate={() => setSaveAs(true)} onReset={() => setConfirm('reset')} onCancel={() => (dirty ? setConfirm('cancel') : onDone())} onSave={() => void save()} />

      {problem && <ActionError error={problem.error} data-testid="dashboard-editor-problem" />}

      <TabBar roles={roleNames} org={org} tabs={tabs} active={tabs[ti].key} problem={problem?.key ?? null} onActive={setActive} onAdd={addTab} canAdd={tabs.length < LIMITS.tabs}
        onEdit={(key) => setTabDialog({ key })}
        onMove={(by) => updateTabs((d) => arrayMove(d, ti, ti + by))}
        onRemove={() => { const next = tabs[ti === 0 ? 1 : ti - 1]?.key; updateTabs((d) => d.filter((_, i) => i !== ti)); if (next) setActive(next) }} />

      <DndContext sensors={sensors} collisionDetection={collision} measuring={MEASURE_ALWAYS} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={onDragCancel}>
        <div className="space-y-8">
          {sections.map((s, si) => (
            <SectionEditor key={s.key} section={s} index={si} count={sections.length} problem={problem?.key === s.key}
              canAdd={total < LIMITS.widgets && s.widgets.length < LIMITS.sectionWidgets}
              onTitle={(title) => update((d) => { d[si].title = title; return d }, `title:${s.key}`)}
              onMove={(by) => update((d) => arrayMove(d, si, si + by))}
              onRemove={() => update((d) => d.filter((_, i) => i !== si))}
              onAdd={() => setPicker({ section: s.key })}>
              {s.widgets.map((w, i) => {
                const def = byId.get(w.widget)
                const missing = !!def && Object.keys(missingSettings(def.settingsSchema as JsonSchema | null, w.settings ?? {})).length > 0
                return (
                  <WidgetTile key={w.key} item={w} def={def} section={s.key} sections={named.filter((x) => x.key !== s.key)} compact={!!dragging && compact}
                    preview={(dragging && compact) || missing ? null : preview(w, s.key)} about={summary(w, viewName)} missing={missing} error={problem?.key === w.key}
                    canUp={!(si === 0 && i === 0)} canDown={!(si === sections.length - 1 && i === s.widgets.length - 1)}
                    onWidth={(width) => setWidget(w.key, { width })}
                    onSettings={() => setEditing({ key: w.key })}
                    onRemove={() => remove(w.key)}
                    onMove={(by) => { update((d) => stepWidget(d, w.key, by)); focusTile(w.key) }}
                    onMoveTo={(to) => { update((d) => moveToSection(d, w.key, to)); focusTile(w.key) }} />
                )
              })}
            </SectionEditor>
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged && (
            <div className="flex w-72 items-center gap-2.5 rounded-xl border bg-card px-4 py-3 shadow-lg ring-2 ring-primary/40">
              <GripVertical className="size-4 text-muted-foreground" aria-hidden />
              <WidgetIcon icon={widgetIcon(dragged.widget)} />
              <span className="min-w-0 truncate text-sm font-semibold">{dragged.title?.trim() || (byId.get(dragged.widget) ? widgetTitle(byId.get(dragged.widget)!) : dragged.widget)}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>

      <Button variant="outline" className="h-11 w-full border-dashed text-muted-foreground hover:text-foreground" disabled={sections.length >= LIMITS.sections} data-testid="dashboard-editor-add-section" onClick={addSection}>
        <Plus />Add section
      </Button>

      <TemplateGallery target={target} open={gallery} onOpenChange={setGallery} dirty={dirty} onApplied={onDone} tab={galleryTab} />
      {tabDialog && (() => {
        const i = tabs.findIndex((t) => t.key === tabDialog.key)
        if (i < 0) return null
        return (
          <TabDialog roles={roleNames} org={org} tab={tabs[i]} index={i} several={tabs.length > 1} fresh={!!tabDialog.fresh}
            onClose={(next) => {
              if (next) updateTabs((d) => { Object.assign(d[i], next); if (!next.roles?.length) delete d[i].roles; return d })
              setTabDialog(null)
            }} />
        )
      })()}
      {saveAs && <SaveTemplateDialog target={target} tab={galleryTab} onClose={() => setSaveAs(false)} />}
      <WidgetPicker open={!!picker} onOpenChange={(v) => !v && setPicker(null)} catalog={catalog} placed={placed} org={org}
        sections={named} section={picker?.section ?? null} onSection={(section) => setPicker({ section })} onPick={(w) => picker && add(w, picker.section)} />
      {editItem && editing && (
        <SettingsDialog item={editItem} def={byId.get(editItem.widget)} byId={byId} views={viewsQ.data} fresh={!!editing.fresh}
          onClose={(next) => {
            const key = editing.key
            if (next) {
              // A new widget's settings belong to the step that added it.
              if (editing.fresh) setHistory((h) => { const d = structuredClone(h.present); const s = d[ti].sections; const at = findWidget(s, key); if (at) Object.assign(s[at.si].widgets[at.wi], next); return { ...h, present: d } })
              else setWidget(key, next)
            } else if (editing.fresh) setHistory((h) => (h.past.length ? { ...h, past: h.past.slice(0, -1), present: h.past[h.past.length - 1] } : h)) // a new widget whose settings were cancelled is not added
            setEditing(null)
            if (next || !editing.fresh) focusTile(key)
          }} />
      )}

      <AlertDialog open={!!confirm} onOpenChange={(v) => !v && setConfirm(null)}>
        <AlertDialogContent data-testid="dashboard-editor-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'reset' ? 'Reset the dashboard to the default?' : 'Discard your changes?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'reset'
                ? `The sections, widgets and settings set here go away for everyone, and the ${org ? 'organization' : 'project'} shows the built-in dashboard again.`
                : 'The dashboard stays as it was saved.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{confirm === 'reset' ? 'Cancel' : 'Keep editing'}</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { if (confirm === 'reset') { e.preventDefault(); void reset() } else onDone() }} data-testid="dashboard-editor-confirm-ok">
              {confirm === 'reset' ? 'Reset to default' : 'Discard changes'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** The roles a tab can name, with their labels: the built-in ones, then the project's and its organization's. */
function useRoleNames(target: DashboardTarget): Map<string, string> {
  const q = useProjectRoles(target.scope === 'project' ? target.id : undefined)
  return useMemo(() => target.scope === 'organization' ? new Map(Object.entries(ORG_ROLE_LABEL)) : new Map([
    ...Object.entries(PROJECT_ROLE_LABEL),
    ...[...(q.data?.roles ?? []), ...(q.data?.organizationRoles ?? [])].map((r) => [r.id, r.name] as [string, string]),
  ]), [q.data, target.scope])
}

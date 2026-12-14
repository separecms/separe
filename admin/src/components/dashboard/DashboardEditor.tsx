// TES-725: Edit dashboard, for project admins. It edits a copy of the stored definition (or of the default, to start
// from) and saves it in one PUT /v1/dashboards/project/<id>/definition; Cancel drops the copy, Reset to default deletes
// the definition. On the copy an admin:
//   adds widgets from the catalogue (GET …/catalog: the widgets they could place, by category, plugin widgets too),
//   moves them by drag (the handle; arrow keys after Space on it) or with Move up / Move down (also on phones),
//   sets a width of the 12-column grid, a heading and the settings (a form from the widget's JSON schema),
//   (TES-825: a tile is its drag handle and one ⋯ menu: settings, Move up / Move down, width, Remove; View and Query
//   are one "Saved view" entry whose Show as picks between them),
//   removes them, and adds, titles, moves and removes sections.
// TES-817: Start from a template opens the gallery (./TemplateGallery.tsx); applying one saves it and closes the editor.
// TES-817 (K2): several dashboards as tabs: the tab bar adds, renames, moves and removes tabs and sets who sees each
// (everyone, or the roles it names: built-in roles and the project's custom roles); the sections below are the open
// tab's. One tab without a name or roles is saved as a dashboard without tabs.
// The server checks the definition on save (unknown widgets, widths, settings, saved views); its error names the widget,
// which is marked here. The tiles are placeholders: the widgets themselves load once the dashboard is saved.
import { useMemo, useState } from 'react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useProjectRoles } from '@/lib/queries'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, GripVertical, LayoutTemplate, Loader2, MoreHorizontal, Pencil, Plus, RotateCcw, Search, Settings2, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { savedViewsApi } from '@/lib/saved-views'
import type { DocumentView } from '@/lib/types'
import { cn } from '@/lib/utils'
import {
  WIDTHS, dashboardApi, dashboardKey, tabsOf,
  type CatalogWidget, type DashboardLayout, type DefinitionItem, type DefinitionSection, type DefinitionTab, type WidgetCategory,
} from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionError, ErrorState } from '@/components/app/common'
import { GRID_CLASS, widthClass } from './Sections'
import { WidgetSettingsForm, missingSettings, type JsonSchema } from './WidgetSettingsForm'
import { TemplateGallery } from './TemplateGallery'

const CATEGORY: Record<WidgetCategory, string> = { editorial: 'Content', marketing: 'Marketing', technical: 'Technical' }
const CATEGORY_ORDER: WidgetCategory[] = ['editorial', 'marketing', 'technical']
const LIMITS = { tabs: 8, sections: 12, widgets: 48, sectionWidgets: 24 } // the server's (src/dashboards/definition.ts)

/**
 * TES-825: the View widget (a saved view in its own layout) and the Query widget (the same view as a number, a list, a
 * table or a chart) are one "Saved view" entry here: its "Show as" has "Its own layout" first, which stores the View
 * widget; any other choice stores the Query widget. The stored definition and the agent paths keep both ids.
 */
const SAVED_VIEW = new Set(['view', 'query'])
const LAYOUT = 'layout'
const widgetTitle = (def: CatalogWidget) => (SAVED_VIEW.has(def.id) ? 'Saved view' : def.title)
/** The settings schema the dialog draws: for a saved view, the Query widget's with "Its own layout" added to Show as. */
function dialogSchema(def: CatalogWidget | undefined, byId: Map<string, CatalogWidget>): JsonSchema | null {
  const query = byId.get('query')?.settingsSchema as JsonSchema | undefined
  if (!def || !SAVED_VIEW.has(def.id) || !query?.properties?.display) return (def?.settingsSchema ?? null) as JsonSchema | null
  const display = query.properties.display
  return { ...query, properties: { ...query.properties, display: { ...display, enum: [LAYOUT, ...(display.enum ?? [])], default: LAYOUT,
    description: 'Its own layout: the view as it is set up (table, board, calendar, map…); a number, a list, a table of its columns or a chart grouped by a field' } } }
}
/** The settings as the dialog shows them, and what they store: the widget id follows Show as. */
const toDialog = (item: DefinitionItem) => (item.widget === 'view' ? { ...item.settings, display: LAYOUT }
  : item.widget === 'query' && item.settings?.view ? { display: 'number', ...item.settings } : { ...item.settings }) // the Query widget's own default
function fromDialog(item: DefinitionItem, settings: Record<string, unknown>): Pick<DefinitionItem, 'widget' | 'settings'> {
  if (!SAVED_VIEW.has(item.widget)) return { widget: item.widget, settings }
  const display = settings.display ?? LAYOUT
  if (display === LAYOUT) return { widget: 'view', settings: { view: settings.view } }
  return { widget: 'query', settings }
}

/** The next free key of a kind (`t2`, `s3`, `w12`), as the server assigns them. */
function nextKey(prefix: 't' | 's' | 'w', used: Set<string>): string {
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  used.add(`${prefix}${n}`)
  return `${prefix}${n}`
}
/** Keys are unique across the whole definition: every tab's, section's and widget's. */
const keysOf = (tabs: DefinitionTab[]) => new Set(tabs.flatMap((t) => [t.key, ...t.sections.flatMap((s) => [s.key, ...s.widgets.map((w) => w.key)])]))

const cleanSections = (sections: DefinitionSection[]): DefinitionSection[] => sections.map((s) => ({
  key: s.key, ...(s.title?.trim() ? { title: s.title.trim() } : {}),
  widgets: s.widgets.map((w) => ({ key: w.key, widget: w.widget, width: w.width, ...(w.title?.trim() ? { title: w.title.trim() } : {}), ...(w.settings && Object.keys(w.settings).length ? { settings: w.settings } : {}) })),
}))
/** The definition as the server takes it: empty titles and settings left out; one plain tab as `{ sections }`. */
function clean(tabs: DefinitionTab[]): DashboardLayout {
  if (tabs.length === 1 && !tabs[0].title?.trim() && !tabs[0].roles?.length) return { sections: cleanSections(tabs[0].sections) }
  return { tabs: tabs.map((t) => ({ key: t.key, ...(t.title?.trim() ? { title: t.title.trim() } : {}), ...(t.roles?.length ? { roles: t.roles } : {}), sections: cleanSections(t.sections) })) }
}
const tabName = (t: DefinitionTab, i: number) => t.title?.trim() || (i === 0 ? 'Dashboard' : `Tab ${i + 1}`)

export default function DashboardEditor({ onDone, tab }: { onDone: () => void; /** The tab shown when editing started. */ tab?: string }) {
  const p = useProject()
  const defQ = useQuery({ queryKey: ['dashboard-definition', p.pid], queryFn: () => dashboardApi.definition(p.pid), staleTime: 0, gcTime: 0 })
  const catQ = useQuery({ queryKey: ['dashboard-catalog', p.pid, p.ds], queryFn: () => dashboardApi.catalog(p.pid, p.ds), staleTime: 60_000 })
  if (defQ.error || catQ.error) return <ErrorState error={defQ.error ?? catQ.error} onRetry={() => { void defQ.refetch(); void catQ.refetch() }} />
  if (!defQ.data || !catQ.data) {
    return <div className="space-y-4" aria-busy="true" aria-label="Loading the dashboard editor"><Skeleton className="h-12 rounded-xl" /><Skeleton className="h-56 rounded-xl" /></div>
  }
  return <Editor initial={defQ.data.definition} custom={defQ.data.dashboard.custom} catalog={catQ.data.widgets} onDone={onDone} startTab={tab} />
}

function Editor({ initial, custom, catalog, onDone, startTab }: { initial: DashboardLayout; custom: boolean; catalog: CatalogWidget[]; onDone: () => void; startTab?: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const initialTabs = useMemo(() => tabsOf(initial).map((t) => ({ ...t, sections: t.sections.length ? t.sections : [{ key: 's1', widgets: [] }] })), [initial])
  const [tabs, setTabs] = useState<DefinitionTab[]>(() => structuredClone(initialTabs))
  const [active, setActive] = useState(() => (initialTabs.some((t) => t.key === startTab) ? startTab! : initialTabs[0].key))
  const [tabDialog, setTabDialog] = useState<{ key: string; fresh?: boolean } | null>(null)
  const ti = Math.max(0, tabs.findIndex((t) => t.key === active))
  const sections = tabs[ti].sections
  const [saving, setSaving] = useState(false)
  const [adding, setAdding] = useState<string | null>(null) // the section a widget is added to
  const [editing, setEditing] = useState<{ section: string; key: string; fresh?: boolean } | null>(null)
  const [confirm, setConfirm] = useState<'cancel' | 'reset' | null>(null)
  const [gallery, setGallery] = useState(false) // TES-817: Start from a template
  const [problem, setProblem] = useState<{ key: string | null; error: ApiError } | null>(null)
  const byId = useMemo(() => new Map(catalog.map((w) => [w.id, w])), [catalog])
  const viewsQ = useQuery({
    queryKey: ['docs', p.pid, p.ds, 'dashboard-views'],
    queryFn: () => savedViewsApi<DocumentView>('documents', { scope: `project:${p.pid}`, dataset: p.ds }).list(),
    staleTime: 30_000,
  })
  const dirty = JSON.stringify(clean(tabs)) !== JSON.stringify(clean(initialTabs))
  const total = sections.reduce((n, s) => n + s.widgets.length, 0)
  const placed = new Set(sections.flatMap((s) => s.widgets.map((w) => w.widget)))

  const updateTabs = (fn: (draft: DefinitionTab[]) => DefinitionTab[]) => { setTabs((t) => fn(structuredClone(t))); setProblem(null) }
  /** A change to the sections of the open tab. */
  const update = (fn: (draft: DefinitionSection[]) => DefinitionSection[]) => updateTabs((d) => { const i = Math.max(0, d.findIndex((t) => t.key === active)); d[i].sections = fn(d[i].sections); return d })
  const addTab = () => {
    const used = keysOf(tabs)
    const key = nextKey('t', used)
    const section = nextKey('s', used)
    updateTabs((d) => [...d.map((t, i) => (i === 0 && d.length === 1 && !t.title?.trim() ? { ...t, title: 'Overview' } : t)), { key, title: `Tab ${d.length + 1}`, sections: [{ key: section, widgets: [] }] }])
    setActive(key)
    setTabDialog({ key, fresh: true })
  }
  const moveWidget = (key: string, by: -1 | 1) => update((d) => {
    const flat = d.flatMap((s, si) => s.widgets.map((w, wi) => ({ si, wi, w })))
    const at = flat.findIndex((x) => x.w.key === key)
    const to = at + by
    if (at < 0) return d
    const here = flat[at]
    if (to < 0 || to >= flat.length) {
      // Past the first or last widget of a section: into the section before or after.
      const si = here.si + by
      if (si < 0 || si >= d.length) return d
      d[here.si].widgets.splice(here.wi, 1)
      if (by < 0) d[si].widgets.push(here.w); else d[si].widgets.unshift(here.w)
      return d
    }
    const there = flat[to]
    if (there.si === here.si) d[here.si].widgets = arrayMove(d[here.si].widgets, here.wi, there.wi)
    else { d[here.si].widgets.splice(here.wi, 1); if (by < 0) d[there.si].widgets.push(here.w); else d[there.si].widgets.unshift(here.w) }
    return d
  })
  const announce = (key: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-edit-key="${key}"] [data-tile-focus]`)?.focus())

  const add = (w: CatalogWidget, sectionKey: string) => {
    const key = nextKey('w', keysOf(tabs))
    update((d) => { d.find((s) => s.key === sectionKey)?.widgets.push({ key, widget: w.id, width: w.width }); return d })
    setAdding(null)
    // A widget that needs settings (a saved view, a text) opens them at once.
    if ((w.settingsSchema as JsonSchema | null)?.required?.length) setEditing({ section: sectionKey, key, fresh: true })
    else announce(key)
  }
  const save = async () => {
    setSaving(true)
    try {
      await dashboardApi.save(p.pid, clean(tabs), p.ds)
      await Promise.all([qc.invalidateQueries({ queryKey: dashboardKey('project', p.pid) }), qc.invalidateQueries({ queryKey: ['dashboard-widget-data', 'project', p.pid] })])
      toast.success('Dashboard saved')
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
        if (key) requestAnimationFrame(() => document.querySelector(`[data-edit-key="${key}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
      } else toastError(e)
    } finally { setSaving(false) }
  }
  const reset = async () => {
    setSaving(true)
    try {
      await dashboardApi.reset(p.pid)
      await Promise.all([qc.invalidateQueries({ queryKey: dashboardKey('project', p.pid) }), qc.invalidateQueries({ queryKey: ['dashboard-widget-data', 'project', p.pid] })])
      toast.success('The dashboard is back to the default')
      onDone()
    } catch (e) { toastError(e) } finally { setSaving(false); setConfirm(null) }
  }

  const editItem = editing && sections.find((s) => s.key === editing.section)?.widgets.find((w) => w.key === editing.key)
  return (
    <div className="space-y-6" data-testid="dashboard-editor">
      <div className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6" role="toolbar" aria-label="Edit dashboard">
        <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
          <p className="text-sm font-medium">Editing the dashboard</p>
          <p className="text-xs text-muted-foreground">{tabs.length > 1 ? 'Each person sees the tabs for everyone and for their role, with the widgets their role allows.' : 'Everyone in the project sees it; each person sees the widgets their role allows.'}</p>
        </div>
        <Button variant="outline" className="ml-auto sm:ml-0" onClick={() => setGallery(true)} disabled={saving} data-testid="dashboard-editor-templates"><LayoutTemplate />Start from a template</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More" data-testid="dashboard-editor-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!custom} onSelect={() => setConfirm('reset')} data-testid="dashboard-editor-reset"><RotateCcw />Reset to default</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" onClick={() => (dirty ? setConfirm('cancel') : onDone())} disabled={saving} data-testid="dashboard-editor-cancel">Cancel</Button>
        <Button onClick={save} disabled={saving || !dirty && custom} data-testid="dashboard-editor-save">{saving && <Loader2 className="animate-spin" />}Save</Button>
      </div>

      {problem && (
        <ActionError error={problem.error} data-testid="dashboard-editor-problem" />
      )}

      <TabBar tabs={tabs} active={tabs[ti].key} problem={problem?.key ?? null} onActive={setActive} onAdd={addTab} canAdd={tabs.length < LIMITS.tabs}
        onEdit={(key) => setTabDialog({ key })}
        onMove={(by) => updateTabs((d) => arrayMove(d, ti, ti + by))}
        onRemove={() => { const next = tabs[ti === 0 ? 1 : ti - 1]?.key; updateTabs((d) => d.filter((_, i) => i !== ti)); if (next) setActive(next) }} />

      {sections.map((s, si) => (
        <SectionEditor key={s.key} section={s} index={si} count={sections.length} byId={byId} views={viewsQ.data} problem={problem?.key ?? null}
          onTitle={(title) => update((d) => { d[si].title = title; return d })}
          onMove={(by) => update((d) => arrayMove(d, si, si + by))}
          onRemove={() => update((d) => d.filter((_, i) => i !== si))}
          onReorder={(widgets) => update((d) => { d[si].widgets = widgets; return d })}
          onWidth={(key, width) => update((d) => { const w = d[si].widgets.find((x) => x.key === key); if (w) w.width = width; return d })}
          onRemoveWidget={(key) => update((d) => { d[si].widgets = d[si].widgets.filter((x) => x.key !== key); return d })}
          onMoveWidget={(key, by) => { moveWidget(key, by); announce(key) }}
          onSettings={(key) => setEditing({ section: s.key, key })}
          onAdd={() => setAdding(s.key)}
          canAdd={total < LIMITS.widgets && s.widgets.length < LIMITS.sectionWidgets}
          first={si === 0} last={si === sections.length - 1} />
      ))}

      <Button variant="outline" className="w-full border-dashed" disabled={sections.length >= LIMITS.sections} data-testid="dashboard-editor-add-section"
        onClick={() => { const key = nextKey('s', keysOf(tabs)); update((d) => [...d, { key, title: '', widgets: [] }]); requestAnimationFrame(() => document.getElementById(`section-title-${key}`)?.focus()) }}>
        <Plus />Add section
      </Button>

      <TemplateGallery open={gallery} onOpenChange={setGallery} dirty={dirty} onApplied={onDone} tab={tabs.length > 1 ? { key: tabs[ti].key, title: tabName(tabs[ti], ti) } : undefined} />
      {tabDialog && (() => {
        const i = tabs.findIndex((t) => t.key === tabDialog.key)
        if (i < 0) return null
        return (
          <TabDialog tab={tabs[i]} index={i} several={tabs.length > 1} fresh={!!tabDialog.fresh}
            onClose={(next) => {
              if (next) updateTabs((d) => { Object.assign(d[i], next); if (!next.roles?.length) delete d[i].roles; return d })
              setTabDialog(null)
            }} />
        )
      })()}
      <CatalogDialog open={!!adding} onOpenChange={(v) => !v && setAdding(null)} catalog={catalog} placed={placed} onPick={(w) => adding && add(w, adding)} />
      {editItem && editing && (
        <SettingsDialog item={editItem} def={byId.get(editItem.widget)} byId={byId} views={viewsQ.data} fresh={!!editing.fresh}
          onClose={(next) => {
            if (next) update((d) => { const w = d.find((x) => x.key === editing.section)?.widgets.find((x) => x.key === editing.key); if (w) Object.assign(w, next); return d })
            else if (editing.fresh) update((d) => { const sec = d.find((x) => x.key === editing.section); if (sec) sec.widgets = sec.widgets.filter((x) => x.key !== editing.key); return d }) // a new widget whose settings were cancelled
            const key = editing.key
            setEditing(null)
            if (next || !editing.fresh) announce(key)
          }} />
      )}

      <AlertDialog open={!!confirm} onOpenChange={(v) => !v && setConfirm(null)}>
        <AlertDialogContent data-testid="dashboard-editor-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'reset' ? 'Reset the dashboard to the default?' : 'Discard your changes?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'reset'
                ? 'The sections, widgets and settings set here go away for everyone, and the project shows the built-in dashboard again.'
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

/** TES-817 (K2): the tabs of the dashboard being edited, the open one's actions and Add tab. */
function TabBar({ tabs, active, problem, canAdd, onActive, onAdd, onEdit, onMove, onRemove }: {
  tabs: DefinitionTab[]; active: string; problem: string | null; canAdd: boolean
  onActive: (key: string) => void; onAdd: () => void; onEdit: (key: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void
}) {
  const roles = useRoleNames()
  const i = tabs.findIndex((t) => t.key === active)
  const tab = tabs[i]
  const who = tab.roles?.length ? tab.roles.map((r) => roles.get(r) ?? r).join(', ') : 'Everyone'
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="dashboard-editor-tabs">
      <Tabs value={active} onValueChange={onActive} className="min-w-0">
        <TabsList aria-label="Dashboards" className="max-w-full overflow-x-auto">
          {tabs.map((t, n) => (
            <TabsTrigger key={t.key} value={t.key} data-testid={`dashboard-editor-tab-${t.key}`} className={cn(problem === t.key && 'text-destructive')}>
              {tabName(t, n)}{t.roles?.length ? <Users className="size-3.5 opacity-60" aria-label="For some roles" /> : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions of the ${tabName(tab, i)} tab`} data-testid="dashboard-editor-tab-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => onEdit(tab.key)} data-testid="dashboard-editor-tab-edit"><Pencil />Name and who sees it…</DropdownMenuItem>
          <DropdownMenuItem disabled={i === 0} onSelect={() => onMove(-1)}><ArrowLeft />Move left</DropdownMenuItem>
          <DropdownMenuItem disabled={i === tabs.length - 1} onSelect={() => onMove(1)}><ArrowRight />Move right</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={tabs.length <= 1} onSelect={onRemove} data-testid="dashboard-editor-tab-remove"><Trash2 />Remove tab</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button variant="ghost" size="sm" onClick={onAdd} disabled={!canAdd} data-testid="dashboard-editor-add-tab"><Plus />Add tab</Button>
      <p className="ml-auto text-xs text-muted-foreground" data-testid="dashboard-editor-tab-who">Shown to: <span className="text-foreground">{who}</span></p>
    </div>
  )
}

const BUILTIN_LABEL: Record<string, string> = { owner: 'Owners', admin: 'Admins', developer: 'Developers', editor: 'Editors', contributor: 'Contributors', viewer: 'Viewers' }
/** Owners and admins see every tab, so the dialog does not offer them (one named over HTTP stays listed). */
const SEES_ALL = new Set(['owner', 'admin'])
/** The roles a tab can name, with their labels: the built-in ones, then the project's and its organization's. */
function useRoleNames(): Map<string, string> {
  const p = useProject()
  const q = useProjectRoles(p.pid)
  return useMemo(() => new Map([
    ...Object.entries(BUILTIN_LABEL),
    ...[...(q.data?.roles ?? []), ...(q.data?.organizationRoles ?? [])].map((r) => [r.id, r.name] as [string, string]),
  ]), [q.data])
}

/** TES-817 (K2): a tab's name and who sees it: everyone, or the roles picked (admins always see every tab). */
function TabDialog({ tab, index, several, fresh, onClose }: { tab: DefinitionTab; index: number; several: boolean; fresh: boolean; onClose: (next: Pick<DefinitionTab, 'title' | 'roles'> | null) => void }) {
  const roles = useRoleNames()
  const [title, setTitle] = useState(tab.title ?? '')
  const [some, setSome] = useState(!!tab.roles?.length)
  const [picked, setPicked] = useState<string[]>(tab.roles ?? [])
  const [tried, setTried] = useState(false)
  const missingTitle = several && !title.trim()
  const missingRoles = some && !picked.length
  const apply = (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (missingTitle || missingRoles) return
    onClose({ title: title.trim() || undefined, roles: some ? picked : undefined })
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose(null)}>
      <DialogContent className="sm:max-w-md" data-testid="dashboard-tab-dialog">
        <form onSubmit={apply} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>{fresh ? 'New tab' : `The ${tabName(tab, index)} tab`}</DialogTitle>
            <DialogDescription>A tab is a dashboard of its own. Admins see every tab; others see the tabs for everyone and for their role.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="tab-title">Name</Label>
            <Input id="tab-title" value={title} maxLength={80} autoFocus onFocus={(e) => fresh && e.currentTarget.select()} onChange={(e) => setTitle(e.target.value)} aria-invalid={tried && missingTitle} data-testid="dashboard-tab-title" />
            {tried && missingTitle && <p className="text-xs text-destructive">Each tab of several needs a name.</p>}
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Who sees it</legend>
            <RadioGroup value={some ? 'some' : 'everyone'} onValueChange={(v) => setSome(v === 'some')} className="gap-2">
              <Label className="flex items-center gap-2 font-normal"><RadioGroupItem value="everyone" data-testid="dashboard-tab-everyone" />Everyone in the project</Label>
              <Label className="flex items-center gap-2 font-normal"><RadioGroupItem value="some" data-testid="dashboard-tab-some" />Only some roles</Label>
            </RadioGroup>
            {some && (
              <ul className="grid grid-cols-2 gap-2 rounded-lg border p-3" aria-label="Roles">
                {[...roles].filter(([id]) => !SEES_ALL.has(id) || picked.includes(id)).map(([id, label]) => (
                  <li key={id}>
                    <Label className="flex items-center gap-2 font-normal">
                      <Checkbox checked={picked.includes(id)} onCheckedChange={(v) => setPicked((x) => (v ? [...x, id] : x.filter((r) => r !== id)))} data-testid={`dashboard-tab-role-${id}`} />
                      <span className="truncate">{label}</span>
                    </Label>
                  </li>
                ))}
              </ul>
            )}
            {tried && missingRoles && <p className="text-xs text-destructive">Pick at least one role, or show the tab to everyone.</p>}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onClose(null)}>Cancel</Button>
            <Button type="submit" data-testid="dashboard-tab-apply">Apply</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function SectionEditor({ section, index, count, byId, views, problem, first, last, canAdd, onTitle, onMove, onRemove, onReorder, onWidth, onRemoveWidget, onMoveWidget, onSettings, onAdd }: {
  section: DefinitionSection; index: number; count: number; byId: Map<string, CatalogWidget>; views: DocumentView[] | undefined; problem: string | null
  first: boolean; last: boolean; canAdd: boolean
  onTitle: (t: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void; onReorder: (w: DefinitionItem[]) => void
  onWidth: (key: string, width: number) => void; onRemoveWidget: (key: string) => void; onMoveWidget: (key: string, by: -1 | 1) => void
  onSettings: (key: string) => void; onAdd: () => void
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const ids = section.widgets.map((w) => w.key)
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    const from = ids.indexOf(String(e.active.id)), to = ids.indexOf(String(e.over.id))
    if (from >= 0 && to >= 0) onReorder(arrayMove(section.widgets, from, to))
  }
  const name = section.title?.trim() || `Section ${index + 1}`
  return (
    <section className={cn('space-y-3 rounded-xl border border-dashed p-3 sm:p-4', problem === section.key && 'border-destructive')} data-edit-section={section.key} aria-label={name}>
      <div className="flex items-center gap-2">
        <Label htmlFor={`section-title-${section.key}`} className="sr-only">Title of {name}</Label>
        <Input id={`section-title-${section.key}`} value={section.title ?? ''} maxLength={80} placeholder={`Section title (optional)`} onChange={(e) => onTitle(e.target.value)}
          className="h-9 min-w-0 flex-1 font-semibold" data-testid="dashboard-editor-section-title" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`Actions of ${name}`} data-testid="dashboard-editor-section-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={first} onSelect={() => onMove(-1)}><ArrowUp />Move section up</DropdownMenuItem>
            <DropdownMenuItem disabled={last} onSelect={() => onMove(1)}><ArrowDown />Move section down</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={count <= 1} onSelect={onRemove} data-testid="dashboard-editor-section-remove"><Trash2 />Remove section{section.widgets.length ? ' and its widgets' : ''}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {section.widgets.length ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={ids} strategy={rectSortingStrategy}>
            <ul className={GRID_CLASS}aria-label={`Widgets of ${name}`}>
              {section.widgets.map((w, i) => (
                <Tile key={w.key} item={w} def={byId.get(w.widget)} views={views} error={problem === w.key}
                  canUp={!(first && i === 0)} canDown={!(last && i === section.widgets.length - 1)}
                  onWidth={(n) => onWidth(w.key, n)} onRemove={() => onRemoveWidget(w.key)} onMove={(by) => onMoveWidget(w.key, by)} onSettings={() => onSettings(w.key)} />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      ) : <p className="rounded-lg bg-muted/40 px-3 py-6 text-center text-sm text-muted-foreground">No widgets in this section yet.</p>}
      <Button variant="ghost" size="sm" onClick={onAdd} disabled={!canAdd} data-testid="dashboard-editor-add"><Plus />Add widget</Button>
    </section>
  )
}

/** What a placed widget shows, in a few words (its view, its display, its links). */
function summary(item: DefinitionItem, views: DocumentView[] | undefined): string | null {
  const s = item.settings ?? {}
  const parts: string[] = []
  if (typeof s.view === 'string') parts.push(views?.find((v) => v.id === s.view)?.name ?? s.view)
  if (typeof s.display === 'string') parts.push(`as ${s.display === 'number' ? 'a number' : `a ${s.display}`}`)
  else if (item.widget === 'view') parts.push('in its own layout')
  if (Array.isArray(s.links)) parts.push(`${s.links.length} link${s.links.length === 1 ? '' : 's'}`)
  if (typeof s.text === 'string') parts.push(s.text.replace(/[#*_>`[\]()-]/g, '').trim().slice(0, 60))
  if (s.by === 'me') parts.push('edited by you')
  if (Array.isArray(s.types) && s.types.length) parts.push(`${s.types.length} type${s.types.length === 1 ? '' : 's'}`)
  return parts.join(' ') || null
}

function Tile({ item, def, views, error, canUp, canDown, onWidth, onRemove, onMove, onSettings }: {
  item: DefinitionItem; def: CatalogWidget | undefined; views: DocumentView[] | undefined; error: boolean; canUp: boolean; canDown: boolean
  onWidth: (n: number) => void; onRemove: () => void; onMove: (by: -1 | 1) => void; onSettings: () => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.key })
  const title = item.title?.trim() || (def ? widgetTitle(def) : item.widget)
  const about = summary(item, views)
  const missing = def ? Object.keys(missingSettings(def.settingsSchema as JsonSchema | null, item.settings ?? {})).length > 0 : false
  // TES-825: the drag handle and one menu (settings, move, width, remove); the tile itself stays quiet.
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} data-edit-key={item.key} data-widget={item.widget} data-width={item.width}
      className={cn('min-w-0 list-none', widthClass(item.width), isDragging && 'relative z-20')}>
      <div className={cn('flex h-full min-h-24 flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs', isDragging && 'shadow-lg ring-2 ring-primary/40', (error || !def || missing) && 'border-destructive/60')}>
        <div className="flex items-start gap-1">
          <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${title}`} data-tile-focus
            className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing">
            <GripVertical className="size-4" aria-hidden />
          </button>
          <div className="min-w-0 flex-1 pt-1">
            <p className="truncate text-sm font-medium" title={title} data-testid="dashboard-editor-tile-title">{title}</p>
            <p className="truncate text-xs text-muted-foreground">
              {!def ? 'This widget is not available any more. Remove it.' : `${item.title?.trim() ? `${widgetTitle(def)} · ` : ''}${WIDTHS.find((w) => w.width === item.width)?.label ?? `${item.width} columns`}`}
            </p>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions of ${title}`} data-testid="dashboard-editor-tile-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {def && <DropdownMenuItem onSelect={onSettings} data-testid="dashboard-editor-settings"><Settings2 />Heading and settings…</DropdownMenuItem>}
              <DropdownMenuItem disabled={!canUp} onSelect={() => onMove(-1)} data-testid="dashboard-editor-up"><ArrowUp />Move up</DropdownMenuItem>
              <DropdownMenuItem disabled={!canDown} onSelect={() => onMove(1)} data-testid="dashboard-editor-down"><ArrowDown />Move down</DropdownMenuItem>
              {def && <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Width</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={String(item.width)} onValueChange={(v) => onWidth(Number(v))}>
                  {WIDTHS.map((w) => (
                    <DropdownMenuRadioItem key={w.width} value={String(w.width)} data-testid={`dashboard-editor-width-${w.width}`}>{w.label}</DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onRemove} data-testid="dashboard-editor-remove"><Trash2 />Remove</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {about && <p className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{about}</p>}
        {missing && <p className="text-xs text-destructive">Needs its settings.</p>}
      </div>
    </li>
  )
}

function CatalogDialog({ open, onOpenChange, catalog, placed, onPick }: { open: boolean; onOpenChange: (v: boolean) => void; catalog: CatalogWidget[]; placed: Set<string>; onPick: (w: CatalogWidget) => void }) {
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const merged = catalog.some((w) => w.id === 'query')
  const shown = catalog.filter((w) => !(merged && w.id === 'view')).filter((w) => !needle || `${widgetTitle(w)} ${w.title} ${w.description} ${w.plugin ?? ''}`.toLowerCase().includes(needle))
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) setQ(''); onOpenChange(v) }}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-4 sm:max-w-2xl" data-testid="dashboard-catalog">
        <DialogHeader>
          <DialogTitle>Add a widget</DialogTitle>
          <DialogDescription>Widgets of this project and its plugins. Each person sees the ones their role allows.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search widgets" aria-label="Search widgets" className="pl-8" autoFocus />
        </div>
        <div className="-mx-6 min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-1">
          {!shown.length && <p className="py-6 text-center text-sm text-muted-foreground">No widget matches “{q}”.</p>}
          {CATEGORY_ORDER.map((c) => {
            const list = shown.filter((w) => w.category === c)
            if (!list.length) return null
            return (
              <section key={c} aria-labelledby={`catalog-${c}`} className="space-y-2">
                <h3 id={`catalog-${c}`} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{CATEGORY[c]}</h3>
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {list.map((w) => {
                    const taken = !w.repeatable && placed.has(w.id)
                    return (
                      <li key={w.id}>
                        <button type="button" disabled={taken} onClick={() => { setQ(''); onPick(w) }} data-testid={`dashboard-catalog-${w.id}`}
                          className="flex h-full w-full flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent">
                          <span className="flex w-full items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-sm font-medium">{widgetTitle(w)}</span>
                            {w.plugin && <Badge variant="secondary" className="shrink-0">Plugin</Badge>}
                            {taken && <Badge variant="outline" className="shrink-0">Placed</Badge>}
                          </span>
                          <span className="line-clamp-2 text-xs text-muted-foreground" title={w.description}>{merged && w.id === 'query' ? 'A shared saved view in its own layout, or its documents as a number, a list, a table or a chart.' : w.description}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function SettingsDialog({ item, def, byId, views, fresh, onClose }: {
  item: DefinitionItem; def: CatalogWidget | undefined; byId: Map<string, CatalogWidget>; views: DocumentView[] | undefined; fresh: boolean
  onClose: (next: Partial<DefinitionItem> | null) => void
}) {
  const [title, setTitle] = useState(item.title ?? '')
  const [settings, setSettings] = useState<Record<string, unknown>>(() => toDialog(item))
  const [tried, setTried] = useState(false)
  const schema = dialogSchema(def, byId)
  const errors = tried ? missingSettings(schema, settings) : {}
  const apply = (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (Object.keys(missingSettings(schema, settings)).length) return
    const next = fromDialog(item, settings)
    // A new saved view takes the width of the widget it became (a view's layout: the whole row).
    onClose({ title: title.trim() || undefined, widget: next.widget, ...(fresh && next.widget !== item.widget ? { width: byId.get(next.widget)?.width ?? item.width } : {}), settings: next.settings && Object.keys(next.settings).length ? next.settings : undefined })
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose(null)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="dashboard-widget-settings">
        <form onSubmit={apply} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>{def ? widgetTitle(def) : item.widget}</DialogTitle>
            <DialogDescription>{def && SAVED_VIEW.has(def.id) ? 'A shared saved view of this dataset, read with each viewer\'s permissions.' : def?.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="widget-heading">Heading</Label>
            <Input id="widget-heading" value={title} maxLength={80} placeholder={def?.title} onChange={(e) => setTitle(e.target.value)} data-testid="dashboard-widget-heading" />
            <p className="text-xs text-muted-foreground">Leave empty to use {def && SAVED_VIEW.has(def.id) ? 'the view\'s name' : `“${def?.title ?? item.widget}”`}.</p>
          </div>
          {schema && <WidgetSettingsForm schema={schema} value={settings} onChange={setSettings} views={views} errors={errors} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onClose(null)}>{fresh ? 'Do not add' : 'Cancel'}</Button>
            <Button type="submit" data-testid="dashboard-widget-settings-apply">{fresh ? 'Add widget' : 'Apply'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

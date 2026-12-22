// TES-817 (K2, K3): an arranged dashboard on its page: the person's tabs (?tab= in the address), the widgets, the editor
// in place of them while an admin arranges it (DashboardEditor, loaded on first use) and Start from a template (the
// gallery). The project dashboard (screens/Dashboard.tsx) and the organization home (screens/organizations/OrgHome.tsx)
// use it; each puts the Edit dashboard button (useArrangedDashboard().editButton) in its own header.
import { lazy, Suspense, useState } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { LayoutTemplate, Pencil } from 'lucide-react'
import { useDashboard } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DashboardBody, GridSkeleton } from './Dashboard'
import { DashboardTemplates } from './DashboardTemplates'
import type { EditorTarget } from './DashboardEditor'
import { pageColumn } from '@/components/app/layout'

const DashboardEditor = lazy(() => import('./DashboardEditor'))

/** The column of a dashboard page: the screen's width up to a wide limit, so a large monitor still reads as one page. */
export const DASHBOARD_PAGE = `${pageColumn()} py-6 sm:py-8` // TES-880: a dashboard is a wide page, with the gutters of every page

/** The state of an arranged dashboard: its data, the tab, editing and the gallery, and the Edit dashboard button. */
export function useArrangedDashboard(on: EditorTarget) {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') || undefined
  const q = useDashboard(on.target.scope, on.target.id, true, tab)
  const [editing, setEditing] = useState(false)
  const [gallery, setGallery] = useState(false)
  const editable = !!q.data?.dashboard.editable
  const editButton = editable && !editing
    ? <Button variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="dashboard-edit"><Pencil />Edit dashboard</Button>
    : null
  const showTab = (v: string) => setParams((prev) => {
    const n = new URLSearchParams(prev)
    if (v === q.data?.tabs[0]?.key) n.delete('tab'); else n.set('tab', v)
    return n
  }, { replace: true })
  return { on, q, tab, editing, setEditing, gallery, setGallery, editable, editButton, showTab }
}

export type ArrangedDashboardState = ReturnType<typeof useArrangedDashboard>

/** The tabs and widgets of an arranged dashboard, or its editor; the gallery for those who may arrange it. */
export function ArrangedDashboard({ a, label, testId, galleryToo = false, toolbarTop }: {
  a: ArrangedDashboardState; label: string; testId: string
  /** The gallery for a person who cannot edit here (a project admin of a dashboard managed in code: Copy as code). */
  galleryToo?: boolean
  /** The editor bar's sticky offset (below a sticky top bar of the page). */
  toolbarTop?: string
}) {
  const { on, q, tab, editing, setEditing, gallery, setGallery, editable, editButton } = a
  const empty = editable && (
    <div className="flex flex-wrap justify-center gap-2">
      <Button size="sm" onClick={() => setGallery(true)} data-testid="dashboard-empty-templates"><LayoutTemplate />Start from a template</Button>
      {editButton}
    </div>
  )
  const body = (shownLabel: string) => on.target.scope === 'project'
    ? <DashboardBody scope="project" id={on.target.id} tab={tab} ctx={on.ctx as Extract<EditorTarget, { target: { scope: 'project' } }>['ctx']} label={shownLabel} testId={testId} emptyAction={empty} />
    : <DashboardBody scope="organization" id={on.target.id} tab={tab} ctx={on.ctx as Extract<EditorTarget, { target: { scope: 'organization' } }>['ctx']} label={shownLabel} testId={testId} emptyAction={empty} />
  const current = q.data?.tabs.find((t) => t.key === q.data!.tab)
  return (
    <>
      {editing
        ? <Suspense fallback={<GridSkeleton />}><DashboardEditor {...on} tab={q.data?.tab} toolbarTop={toolbarTop} onDone={() => setEditing(false)} /></Suspense>
        : (q.data?.tabs.length ?? 0) > 1 ? (
          <Tabs value={q.data!.tab} onValueChange={a.showTab}>
            <TabsList aria-label="Dashboards" className="w-full justify-start border-b" data-testid="dashboard-tabs">
              {q.data!.tabs.map((t) => <TabsTrigger key={t.key} value={t.key} data-testid={`dashboard-tab-${t.key}`}>{t.title ?? 'Dashboard'}</TabsTrigger>)}
            </TabsList>
            <TabsContent value={q.data!.tab} className="mt-6">{body(`${current?.title ?? 'Dashboard'} widgets`)}</TabsContent>
          </Tabs>
        )
        : body(label)}
      {(editable || galleryToo) && (
        <DashboardTemplates target={on.target} open={gallery} onOpenChange={setGallery}
          tab={q.data && q.data.tabs.length > 1 ? { key: q.data.tab, title: current?.title ?? 'Dashboard' } : undefined} />
      )}
    </>
  )
}

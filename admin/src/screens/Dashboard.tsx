// The project dashboard (/p/<pid>/<dataset>/dashboard). TES-518, TES-640: the widgets the server lists for this person
// (GET /v1/dashboards/project/<pid>), drawn by components/dashboard (built-in components in registry.tsx, plugin
// widgets from their Studio modules). TES-725: a project admin arranges it (Edit dashboard: sections, widgets, widths,
// settings; components/dashboard/DashboardEditor.tsx, loaded on first use); everyone else sees no edit control.
// TES-725 (0.135): a dashboard deployed from code (defineDashboard in separe.config.ts) is read-only here: a notice says
// where to change it, and an admin can hand it to live editing (Edit in the Studio; a dry run's note first).
// TES-779 (the calm look): that notice is a quiet chip in the header, its text and the button in a popover.
import { lazy, Suspense, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Loader2, Lock, Pencil, Unlock } from 'lucide-react'
import { useProject } from '@/lib/project'
import { dashboardApi, dashboardKey, useDashboard } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/app/confirm'
import { withCode } from '@/components/app/code-text'
import { toastError } from '@/lib/toast'
import { PageHeader } from '@/components/app/common'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useCalm } from '@/components/app/theme'
import { DashboardBody, GridSkeleton } from '@/components/dashboard/Dashboard'
import { GettingStartedRestore } from '@/components/onboarding/GettingStarted'

const DashboardEditor = lazy(() => import('@/components/dashboard/DashboardEditor'))

export function Dashboard() {
  const p = useProject()
  const q = useDashboard('project', p.pid)
  const [editing, setEditing] = useState(false)
  const calm = useCalm()
  const managed = q.data?.dashboard.owner === 'code' && (p.can('admin') || p.can('schema:write'))
  const editable = !!q.data?.dashboard.editable
  const edit = editable && !editing && (
    <Button variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="dashboard-edit"><Pencil />Edit dashboard</Button>
  )
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <PageHeader title={p.project.name} description={<>{p.datasets.length > 1 ? <>Dataset <span className="font-medium text-foreground">{p.ds}</span> · </> : null}{p.locales.map((l) => l.title || l.id.toUpperCase()).join(', ')}</>}
          actions={<>{managed && calm && <ManagedInCode chip />}{!editing && <GettingStartedRestore />}{edit}</>} />
        {managed && !calm && <ManagedInCode />}
        {editing
          ? <Suspense fallback={<GridSkeleton />}><DashboardEditor onDone={() => setEditing(false)} /></Suspense>
          : <DashboardBody scope="project" id={p.pid} ctx={{ project: p }} label="Dashboard widgets" testId="dashboard-grid" emptyAction={edit} />}
      </div>
    </div>
  )
}

/** TES-725 (0.135): a dashboard deployed from code: where to change it, and for project admins the way to live editing. */
function ManagedInCode({ chip = false }: { /** TES-779: the calm look's header chip */ chip?: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const takeOver = async () => {
    setBusy(true)
    try {
      const dry = await dashboardApi.setOwner(p.pid, 'live', true)
      const ok = await confirmDialog({
        title: 'Arrange the dashboard in the Studio?', confirmLabel: 'Edit in the Studio',
        description: withCode(`${dry.note} Do this when the site's repository no longer defines the dashboard.`),
      })
      if (!ok) return
      await dashboardApi.setOwner(p.pid, 'live')
      toast.success('The dashboard is arranged in the Studio now')
      await qc.invalidateQueries({ queryKey: dashboardKey('project', p.pid) })
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const how = <>Change <code>dashboard</code> in your site's <code>separe.config.ts</code> and run <code>separe schema deploy</code> (preview with <code>separe schema diff</code>).</>
  const live = p.can('admin') && (
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void takeOver()} data-testid="dashboard-owner-live">
      {busy ? <Loader2 className="animate-spin" /> : <Unlock />}Edit in the Studio
    </Button>
  )
  if (chip) return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 gap-1.5 rounded-full bg-[var(--surface-2)] px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground" data-testid="dashboard-owner-chip">
          <Lock className="size-3" aria-hidden />Managed in code
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3 text-sm" data-testid="dashboard-owner">
        <p className="text-muted-foreground"><span className="font-medium text-foreground">This dashboard is managed in code.</span> {how}</p>
        {live}
      </PopoverContent>
    </Popover>
  )
  return (
    <div role="note" data-testid="dashboard-owner" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
      <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 basis-64 text-muted-foreground">
        <span className="font-medium text-foreground">Managed in code</span>{' · '}{how}
      </p>
      {live}
    </div>
  )
}

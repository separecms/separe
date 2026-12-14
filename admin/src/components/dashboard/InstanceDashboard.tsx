// TES-518, TES-640: the superadmin's instance dashboard (GET /v1/dashboards/instance/server): the server checklist,
// health, backups, disk and updates (screens/instance/dashboard-widgets.tsx). TES-823: it lives on Server admin › Health
// only; the homes (the organization home, All organizations) show one "Server needs attention (n)" link to it instead.
import { Link } from 'react-router'
import { TriangleAlert } from 'lucide-react'
import { DashboardBody } from './Dashboard'
import { useDashboard, useWidgetData } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { TONE_TEXT } from '@/lib/tone'

/**
 * The instance dashboard under a heading; nothing while it has no widget to show. `exclude`: widgets the page already
 * shows (Health has every check, so not the instance-health summary).
 */
export function InstanceDashboard({ exclude, title = 'This server' }: { exclude?: readonly string[]; title?: string } = {}) {
  const q = useDashboard('instance', null)
  if (q.data && !q.data.widgets.some((w) => !exclude?.includes(w.id))) return null
  return (
    <section aria-labelledby="instance-dashboard-title" className="space-y-3" data-testid="instance-dashboard">
      <h2 id="instance-dashboard-title" className="text-base font-semibold tracking-tight">{title}</h2>
      <DashboardBody scope="instance" id={null} ctx={{}} label="Instance dashboard" testId="instance-dashboard-grid" exclude={exclude} />
    </section>
  )
}

interface HealthData { problems: unknown[] }
interface ChecklistData { done: number; total: number; complete: boolean; dismissed: boolean }

/**
 * TES-823: "Server needs attention (n)" for the superadmin, linking to Server admin › Health: the quick checks that warn
 * or fail, and the steps of the server checklist still open. Nothing while all is well (or while it loads).
 */
export function ServerAttentionLink({ enabled = true }: { enabled?: boolean }) {
  const health = useWidgetData<HealthData | null>('instance', null, 'instance-health', { staleTime: 60_000, enabled })
  const setup = useWidgetData<ChecklistData | null>('instance', null, 'server-setup', { staleTime: 60_000, enabled })
  const problems = health.data?.problems.length ?? 0
  const s = setup.data
  const steps = s && !s.complete && !s.dismissed ? s.total - s.done : 0
  const n = problems + steps
  if (!enabled || n === 0) return null
  const what = [problems ? `${problems} check${problems === 1 ? '' : 's'} to look at` : '', steps ? `${steps} setup step${steps === 1 ? '' : 's'} left` : ''].filter(Boolean).join(', ')
  return (
    <Button variant="outline" asChild>
      <Link to="/instance/health" title={what} data-testid="server-attention"><TriangleAlert className={TONE_TEXT.warn} />Server needs attention ({n})</Link>
    </Button>
  )
}

// TES-518, TES-640: the superadmin's instance dashboard (GET /v1/dashboards/instance/server): the server checklist,
// health, backups and updates (screens/instance/dashboard-widgets.tsx). It sits where the superadmin lands: All
// organizations while the server has several organizations, the organization home while it has one (TES-624: there is
// no All organizations then).
import { DashboardBody } from './Dashboard'
import { useDashboard } from '@/lib/dashboards'

/**
 * The instance dashboard under a "This server" heading; nothing while it has no widget to show. `exclude`: widgets the
 * page already shows (the organization home has its own server checklist, server-setup).
 */
export function InstanceDashboard({ exclude }: { exclude?: readonly string[] } = {}) {
  const q = useDashboard('instance', null)
  if (q.data && !q.data.widgets.some((w) => !exclude?.includes(w.id))) return null
  return (
    <section aria-labelledby="instance-dashboard-title" className="space-y-3" data-testid="instance-dashboard">
      <h2 id="instance-dashboard-title" className="text-base font-semibold tracking-tight">This server</h2>
      <DashboardBody scope="instance" id={null} ctx={{}} label="Instance dashboard" testId="instance-dashboard-grid" exclude={exclude} />
    </section>
  )
}

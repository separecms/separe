// 0.34 (TES-365): the activity monitor. Who did what, where and how: content, media, schema, members, tokens,
// settings, plugins, automations and data, by people, agents (MCP), tokens, automations and plugins. One view for a
// project (Developer tools › Activity, /p/<pid>/<ds>/activity), an organization (its settings' Activity section) and
// the instance (Server admin › Activity). It replaces Settings › Members › Audit log and the Agent activity feed.
// 2026-11-16: …/activity/<event-id> is one event's page (./EventPage); any segment that is not a tab is an event id.
import { useMemo, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Archive, Gauge, History } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useProject } from '@/lib/project'
import { activityApi } from '@/lib/activity'
import { setDisplayTz } from '@/lib/analytics-filters'
import { orgApi, orgKeys } from '@/lib/organizations'
import { isActivityTab } from '@/lib/detail-pages'
import { PageTabs, SETTINGS_TAB, type PageTab } from '@/components/app/PageTabs' // TES-824
import { Page, PageHeader } from '@/components/app/common'
import { useOrg } from '@/screens/organizations/context'
import { ArchivePanel } from './ArchivePanel'
import { EventsView } from './EventsView'
import { EventPage } from './EventPage'
import { ActivitySettingsPanel } from './SettingsPanel'
import { LoggingLimitsPanel } from './LimitsPanel'
import { ActivitySourceProvider, activityBase, crossProjectLinks, requestWindow, useActivityFilters, useActivitySource, useProjectActivitySource, type ActivitySource } from './source'
import { useProjects } from '@/lib/queries'

type Tab = 'events' | 'archive' | 'settings' | 'limits'

/** Header, tabs (Events, Archive, and Settings for those who may see them) and the active tab. */
function ActivityView({ tab: tabParam, description, headerless, tabless }: { tab?: string; description: ReactNode; headerless?: boolean; /** TES-881: one tab only, part of another page */ tabless?: boolean }) {
  const src = useActivitySource()
  const loc = useLocation()
  const navigate = useNavigate()
  const { f } = useActivityFilters()
  setDisplayTz(f.tz) // before the views render: every time below is in the chosen zone
  const tabs: PageTab<Tab>[] = [
    { id: 'events', label: 'Events', icon: History },
    { id: 'archive', label: 'Archive', icon: Archive },
    // TES-485: what projects and organizations may log at most (instance admins).
    ...(src.scope === 'instance' ? [{ id: 'limits' as const, label: 'Limits', icon: Gauge }] : []),
    ...(src.settingsTab ? [SETTINGS_TAB] : []), // TES-824: Settings is the last tab of a module page
  ]
  const tab: Tab = tabs.some((t) => t.id === tabParam) ? (tabParam as Tab) : 'events'
  if (tabParam && tabParam !== tab) return <Navigate replace to={{ pathname: src.path(), search: loc.search }} />
  /** Another tab, keeping the filters (Archive's "Search this month" keeps them too). */
  const go = (t: Tab) => {
    const qs = new URLSearchParams(loc.search)
    for (const k of ['page', 'live']) qs.delete(k)
    navigate({ pathname: src.path(t === 'events' ? undefined : t), search: qs.toString() ? `?${qs}` : '' })
  }
  return (
    <div className="space-y-5" data-testid="activity-page" data-scope={src.scope}>
      {!headerless && (
        <PageHeader title="Activity" description={description} />
      )}
      {!tabless && <PageTabs label="Activity views" testIdPrefix="activity-tab-" tabs={tabs} value={tab} onChange={go} />}
      <div key={tab}>
        {tab === 'events' ? <EventsView />
          : tab === 'archive' ? <ArchivePanel />
          : tab === 'limits' ? <LoggingLimitsPanel />
          : <ActivitySettingsPanel api={src.api} scopeKey={src.key} canEdit={src.canManage && !src.settingsLocked} scopeName={src.scope === 'instance' ? 'server' : src.scope} backupsPath={src.backupsPath} retentionPath={src.retentionPath} clientDetailsPath={src.clientDetailsPath} />}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ project
/** Developer tools › Activity (/p/<pid>/<ds>/activity/<tab>). Needs activity:read (admins have it): the route's RequireTool says so (TES-870). */
export function ProjectActivityPage() {
  const p = useProject()
  const { tab } = useParams()
  const source = useProjectActivitySource({
    pid: p.pid, ds: p.ds, datasets: p.datasets.map((d) => d.name), to: p.to as (...s: string[]) => string,
    canManage: p.can('admin'), analytics: p.moduleOn('analytics') && p.can('analytics:read'), suspended: p.suspended,
  })
  if (tab && !isActivityTab(tab)) return <Page width="narrow"><ActivitySourceProvider value={source}><EventPage key={tab} id={tab} /></ActivitySourceProvider></Page>
  return (
    <Page>
      <ActivitySourceProvider value={source}>
        <ActivityView tab={tab} description="Who did what in this project, when, and how: content, media, schema, members, tokens and settings, by people in the Studio, agents over MCP, API tokens, the CLI, automations and plugins." />
      </ActivitySourceProvider>
    </Page>
  )
}

// ------------------------------------------------------------------------------------------------ instance
/** Server admin › Activity (/instance/activity/<tab>): every project, organization and the instance itself. */
export function InstanceActivityPanel() {
  const { me } = useAuth()
  const { sub } = useParams()
  const projects = useProjects(!!me?.user.isInstanceAdmin)
  const names = useMemo(() => new Map((projects.data ?? []).map((x) => [x.id, x.name])), [projects.data])
  const source = useMemo<ActivitySource>(() => {
    const cross = crossProjectLinks()
    return {
      key: 'instance', scope: 'instance', api: activityApi(activityBase('instance')), datasets: [], projectName: (id) => names.get(id) ?? null,
      ...cross,
      requestPath: (e) => (e.requestId ? `/instance/analytics/requests?${new URLSearchParams({ requestId: e.requestId, ...requestWindow(e), studio: 'show' })}` : null),
      path: (tab) => `/instance/activity${tab ? `/${tab}` : ''}`,
      personPath: (id) => `/instance/users/${encodeURIComponent(id)}`,
      settingsTab: true, canManage: true, clientDetailsPath: '/instance/client-details',
    }
  }, [names])
  if (sub && !isActivityTab(sub)) return <ActivitySourceProvider value={source}><EventPage key={sub} id={sub} /></ActivitySourceProvider>
  return (
    <ActivitySourceProvider value={source}>
      <PageHeader title="Activity" description="Everything that happened on this server: every project and organization, sign-ins, users, modules, plugins and the firewall. Narrow to one project with the Project filter." />
      <div className="mt-4"><ActivityView tab={sub} headerless description={null} /></div>
    </ActivitySourceProvider>
  )
}

// ------------------------------------------------------------------------------------------------ organization
/** The organization's Activity section (/organizations/<oid>/settings/activity/<tab>, or Server admin › Organization), for administrators. */
export function OrgActivity() {
  const org = useOrg()
  const sub = org.sub // TES-881
  const projects = useQuery({ queryKey: orgKeys.projects(org.oid), queryFn: () => orgApi.projects(org.oid) })
  const names = useMemo(() => new Map((projects.data ?? []).map((x) => [x.id, x.name])), [projects.data])
  const source = useMemo<ActivitySource>(() => ({
    key: `org:${org.oid}`, scope: 'organization', api: activityApi(activityBase('organization', org.oid)), datasets: [], projectName: (id) => names.get(id) ?? null,
    ...crossProjectLinks(),
    requestPath: () => null,
    path: (tab) => org.settingsPath('activity', tab), // TES-624: Organization settings or Server admin › Organization
    settingsTab: true, canManage: org.canManage, clientDetailsPath: org.settingsPath('client-details'), // TES-823
  }), [names, org.oid, org.canManage, org.settingsPath])
  if (sub && !isActivityTab(sub)) return <ActivitySourceProvider value={source}><EventPage key={sub} id={sub} /></ActivitySourceProvider>
  return (
    <ActivitySourceProvider value={source}>
      {org.part
        // TES-881: the organization's activity settings, part of Server admin › Activity › Settings (single-organization mode).
        ? <><PageHeader title="Activity settings" description="What this organization's activity log keeps, and for how long." /><ActivityView tab="settings" tabless headerless description={null} /></>
        : <><PageHeader bordered title="Activity" description="What happened in this organization and its projects: members, tokens, modules, projects, and the projects' own activity." />
          <ActivityView tab={sub} headerless description={null} /></>}
    </ActivitySourceProvider>
  )
}

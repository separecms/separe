import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Archive, ArchiveRestore, Ban, Loader2, Check, ChevronsUpDown, Database, FolderKanban, Menu, Settings } from 'lucide-react'
import { projectApi } from '@/lib/api'
import { ProjectCtx, useProject, type ProjectCtxValue } from '@/lib/project'
import { qk } from '@/lib/queries'
import { useAuth } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { Button } from '@/components/ui/button'
import { CountPill } from '@/components/app/CountPill'
import { Notice } from '@/components/app/Notice'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ProjectNavTools, type NavToolEntry } from '@/components/app/ProjectNavTools' // TES-779, TES-822
import { sidebarCollapsedStore, toggleSidebar } from '@/lib/sidebar'
import { CommandPalette } from '@/components/app/CommandPalette'
import { TopbarSearch } from '@/components/app/TopbarSearch' // TES-881
import { GoToShortcuts } from '@/components/app/GoToShortcuts' // TES-786
import { PeekHost } from '@/components/app/PeekHost' // TES-788
import { AssistantButton, AssistantHost } from '@/components/assistant/AssistantHost' // 0.37 (TES-373)
import { ItemsHost } from '@/components/items/ItemsHost' // TT: Export / Import of documents and media
import { CsvHost } from '@/components/csv/CsvHost' // TES-489: Import CSV
import { DelegateHost } from '@/components/ai/agents/DelegateHost' // TES-772
import { WelcomeHost } from '@/components/onboarding/WelcomeHost' // TES-778: the welcome and the tour
import { BrandMark } from '@/components/app/Brand'
import { EntityMark, useBrandFavicon } from '@/components/branding/BrandImages' // TES-830
import { HomeLogo } from '@/components/app/HomeLogo'
import { UserMenu } from '@/components/app/UserMenu'
import { ServerSheetGroup, SheetGroup } from '@/components/app/ServerNav' // 2026-11-22
import { InboxButton } from '@/components/inbox/InboxButton' // TES-879: the bell opens the Inbox; the only Needs you badge
import { useHelpHref } from '@/lib/help-href'
import { ConnectionBar, FullPageLoading, ProjectLoadError, RouteBoundary } from '@/components/app/StateScreen' // TES-808, TES-809
import { cn } from '@/lib/utils'
import { PluginsProvider } from '@/components/plugins/PluginsProvider' // WS-A
import { useProjectTools, useToolCounts } from '@/components/plugins/useProjectTools'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { siteStore } from '@/lib/sites'
import { SiteSwitcher } from '@/components/sites/SiteSwitcher'
import { useLiveUpdates } from '@/lib/live' // TES-008
import { useLinksLive } from '@/lib/links' // TES-482
import { needsCspReload, needsDocumentLoad, reloadForCsp } from '@/lib/csp' // TES-287, TES-311
import { useInboxStream } from '@/lib/inbox' // TES-843
import { DASHBOARD, isProjectSection, toolInUse, toolOpen, type ProjectTool } from '@/lib/tools'
import { SETTINGS } from '@/lib/nav'
import { locate } from '@/lib/nav-tree'
import { PageTrail, type Crumb } from '@/components/app/layout' // TES-880
import { SkipLink } from '@/components/app/SkipLink'
import { PanelToggle } from '@/components/app/PanelToggle'
import { OrgSwitcher } from '@/components/app/OrgSwitcher' // 0.18 (WS-O2)
import { SUSPENDED_TEXT, lastOrgStore, orgApi, orgKeys, projectOrgId, showOrgSwitcher, useOrganizations } from '@/lib/organizations' // 0.18 (WS-O2)
import { PrivateIcon } from '@/components/app/Private'
import { toastError } from '@/lib/toast'
import { lockedNow, typeLocksApi, typeLocksKey, type TypeLockView } from '@/lib/type-locks' // TES-684
import { TwoFactorNotice } from '@/components/identity/TwoFactorPolicy' // TES-835

/** 0.17: the project the person last worked in; the Studio opens it after sign-in (lib/landing in App.tsx). */
export const LAST_PROJECT_KEY = 'lastProject'

export function ProjectLayout() {
  const { pid = '', ds: dsParam } = useParams()
  const papi = useMemo(() => projectApi(pid), [pid])
  const { me } = useAuth()
  const projectQ = useQuery({ queryKey: qk.project(pid), queryFn: () => papi.project() })
  const schemaQ = useQuery({ queryKey: qk.schema(pid), queryFn: () => papi.schema() })
  const info = projectQ.data
  useBrandFavicon(info?.brand?.effective) // TES-830: the tab shows the project's mark while it is open
  const datasets = info?.datasets ?? []
  // A dataset-scoped role may not see the project's default dataset: fall back to the first one it can use.
  const defaultDs = datasets.some((d) => d.name === info?.project.settings.defaultDataset) ? info?.project.settings.defaultDataset : datasets[0]?.name
  const lastDs = storage.get<string | null>('ds.' + pid, null)
  useEffect(() => { if (dsParam && datasets.some((d) => d.name === dsParam)) storage.set('ds.' + pid, dsParam) }, [dsParam, datasets.length])
  useEffect(() => { if (info) storage.set(LAST_PROJECT_KEY, pid) }, [!!info, pid])
  // 0.18: the project's organization becomes the current one; a suspended organization makes the project read-only.
  const orgsQ = useOrganizations()
  const orgId = projectOrgId(info?.project) ?? info?.organization?.id
  const orgRow = orgsQ.orgs.find((o) => o.id === orgId)
  const orgRef = info?.project.organization ?? info?.organization ?? (orgRow ? { id: orgRow.id, name: orgRow.name, slug: orgRow.slug } : undefined)
  const suspended = !!(orgRow?.suspended || orgRef?.suspended || orgRef?.suspendedAt)
  useEffect(() => { if (orgId) lastOrgStore.set(me?.user.id, orgId) }, [orgId, me?.user.id])
  // TES-684: the project's type locks (core since TES-888). Refreshed every minute and when a temporary unlock ends.
  const locksQ = useQuery({ queryKey: typeLocksKey(pid), queryFn: () => typeLocksApi(pid).list(), enabled: !!info && (info.permissions.includes('content:read') || info.permissions.includes('admin')), refetchInterval: 60_000, staleTime: 30_000 })
  const lockList = locksQ.data?.types
  const qcLocks = useQueryClient()
  useEffect(() => {
    const next = (lockList ?? []).map((l) => (l.unlockedUntil ? Date.parse(l.unlockedUntil) : NaN)).filter((t) => t > Date.now()).sort((a, b) => a - b)[0]
    if (!next) return
    const t = setTimeout(() => qcLocks.invalidateQueries({ queryKey: typeLocksKey(pid) }), Math.min(next - Date.now() + 500, 2 ** 31 - 1))
    return () => clearTimeout(t)
  }, [lockList, pid])
  const loc = useLocation()
  const [siteState, setSiteState] = useState(() => siteStore.get(pid)) // WS-C site switcher
  const sites = info?.project.settings.sites ?? []
  const site = siteState && sites.some((s) => s.id === siteState) ? siteState : null
  const setSite = (s: string | null) => { setSiteState(s); siteStore.set(pid, s) }

  const ctx = useMemo<ProjectCtxValue | null>(() => {
    if (!info || !schemaQ.data || !dsParam) return null
    // 0.18: in a suspended organization only the read permissions remain, so every write action is disabled.
    const perms = new Set(suspended ? readOnlyPermissions(info.permissions) : info.permissions)
    const s = info.project.settings
    const locks = new Map<string, TypeLockView>((lockList ?? []).map((l) => [l.type, l]))
    const schema = schemaQ.data.resolved ?? schemaQ.data.schema
    // TES-865: form submissions are visitors' personal data: their types need content:private-fields (viewers lack it).
    const readsSubmissions = perms.has('content:private-fields') || perms.has('admin')
    const forms = new Set(readsSubmissions ? [] : schema.types.filter((t) => t.type === 'document' && t.visibility === 'private' && t.perDocumentVisibility !== true && !!t.form).map((t) => t.name))
    // TES-684: a locked type is read-only for everyone, so every screen that writes treats it as not writable.
    const canWriteType = (t: string) => { const s = info.scope?.types; return !suspended && !forms.has(t) && !lockedNow(locks.get(t)) && (!s?.write || s.write.includes(t)) && (!s?.read || s.read.includes(t) || s.read.includes('*')) }
    return {
      pid, ds: dsParam, papi, project: info.project, role: info.role, perms, can: (p) => perms.has(p) || perms.has('admin'),
      organization: orgRef, suspended, canTakeAway: (p) => info.permissions.includes(p) || info.permissions.includes('admin'), brand: info.brand,
      datasets, dataset: datasets.find((d) => d.name === dsParam), schema, storedSchema: schemaQ.data.schema, schemaOwner: schemaQ.data.owner ?? s.schemaOwner ?? 'code', schemaVersion: schemaQ.data.version, translateModes: schemaQ.data.translateModes ?? {},
      schemaNotices: { structureProblems: schemaQ.data.structureProblems ?? [] },
      locales: s.i18n.languages.map((l) => ({ id: l.id, title: l.title })), defaultLocale: s.i18n.defaultLanguage,
      customRole: info.customRole,
      // C15: the type scope (the server applies private content; "*" reads every other type).
      canReadType: (t) => { const r = info.scope?.types.read; return !forms.has(t) && (!r || r.includes(t) || r.includes('*')) },
      canWriteType, // TES-583: canCreateType, startValues
      canCreateType: (t) => canWriteType(t) && (!info.scope?.create || t in info.scope.create),
      canWriteField: (n) => (info.scope?.writeScopes ?? []).every((s) => !s.fields || s.fields.includes(n)),
      fieldsOnly: !!info.scope?.writeScopes?.some((s) => s.fields),
      limited: !!info.scope?.writeScopes?.length,
      canWriteLocale: (l) => (info.scope?.writeScopes ?? []).every((s) => !s.locales || s.locales.includes(l)),
      startValues: (t) => info.scope?.create?.[t] ?? {},
      typeLock: (t) => locks.get(t) ?? null,
      typeLocked: (t) => lockedNow(locks.get(t)),
      sites, site, setSite,
      moduleOn: (name) => !!info.modules?.find((m) => m.name === name)?.enabled,
      mediaLimits: info.mediaLimits, // QQ
      api: info.api, // TES-417
      moduleSource: (name) => info.modules?.find((m) => m.name === name)?.source,
      to: (...segs) => `/p/${pid}/${dsParam}` + segs.filter(Boolean).map((x) => '/' + encodeURIComponent(x!)).join(''),
    }
  }, [info, schemaQ.data, dsParam, pid, site, suspended, orgRef?.id, orgRef?.name, lockList])

  // TES-008: changes by other users, tabs and agents refresh lists and the open document.
  const canRead = !!info && (info.permissions.includes('content:read') || info.permissions.includes('admin'))
  useLiveUpdates(pid, dsParam && datasets.some((d) => d.name === dsParam) ? dsParam : undefined, canRead)
  useLinksLive(pid, dsParam && datasets.some((d) => d.name === dsParam) ? dsParam : undefined, canRead) // TES-482: mention chips, backlinks and inverse relations

  // TES-287: this page's CSP carries another project's preview origins (or none): load it again for this project.
  const cspReload = !!info && needsCspReload(pid, info.project.settings)
  useEffect(() => { if (cspReload) reloadForCsp(pid) }, [cspReload, pid])

  // TES-808: the project could not open (the server is down or failed, no such project for this person, offline): one
  // calm full-page state that retries by itself while the server is away. Offline, TanStack Query pauses the requests.
  const loadError = projectQ.error ?? schemaQ.error
  const offline = !info && (projectQ.fetchStatus === 'paused' || schemaQ.fetchStatus === 'paused')
  if (loadError || offline) return <ProjectLoadError pid={pid} error={loadError} paused={offline} onRetry={() => Promise.all([projectQ.error || !info ? projectQ.refetch() : null, schemaQ.error || !schemaQ.data ? schemaQ.refetch() : null])} />
  if (!info || !schemaQ.data || cspReload) return <FullPageLoading inline={false} />
  if (!dsParam) return <Navigate to={`/p/${pid}/${datasets.some((d) => d.name === lastDs) ? lastDs : defaultDs}`} replace />
  // A link without the dataset (/p/<project>/submissions/…, as in form notification emails) opens that screen in the default dataset.
  if (!datasets.some((d) => d.name === dsParam)) return <Navigate to={`/p/${pid}/${defaultDs}${isProjectSection(dsParam) ? loc.pathname.slice(`/p/${pid}`.length) + loc.search : ''}`} replace />
  return (
    <ProjectCtx.Provider value={ctx}>
      <PluginsProvider>
        <div className="relative flex h-svh flex-col overflow-hidden">
          <SkipLink />
          <Topbar />
          <ConnectionBar />{/* TES-809: offline or the server away */}
          {suspended && <SuspendedBanner />}
          {info.project.archivedAt && <ArchivedBanner />}
          <div className="flex min-h-0 flex-1">
            <Sidebar />
            <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-clip outline-none"><ProjectTrail><RouteBoundary shell><Outlet /></RouteBoundary></ProjectTrail></main>
          </div>
        </div>
        <CommandPalette />
        <GoToShortcuts />{/* TES-786: G then a letter */}
        <PeekHost />{/* TES-788: Space peeks at a document; TES-787: preload on intent */}
        <ItemsHost />
        <CsvHost />
        <AssistantHost />{/* 0.37 (TES-373): the AI assistant panel */}
        <DelegateHost />{/* TES-772: Delegate to an agent… from a Tasks row */}
        <WelcomeHost />{/* TES-778: a person's first minutes: the welcome and the tour (data-tour anchors) */}
      </PluginsProvider>
    </ProjectCtx.Provider>
  )
}

/**
 * TES-880: the breadcrumb of a project page (layout.tsx PageTrail): the project (its Dashboard), then Settings and the
 * settings section whose tabs the page is one of. The Dashboard has none: its <h1> is the project.
 */
function ProjectTrail({ children }: { children: ReactNode }) {
  const p = useProject()
  const [, , , , section, sub] = useLocation().pathname.split('/')
  const name = p.brand?.name ?? p.project.name
  const trail = useMemo<Crumb[]>(() => {
    if (!section || section === DASHBOARD.id) return []
    const out: Crumb[] = [{ label: name, to: p.to('dashboard'), testId: 'crumb-project' }]
    if (section !== 'settings') return out
    out.push({ label: 'Settings', to: p.to('settings'), testId: 'crumb-settings' })
    const s = locate(SETTINGS, sub ? [sub] : [])?.node
    if (s?.pages && s.pages.length > 1) out.push({ label: s.label, to: p.to('settings', s.id), testId: 'crumb-settings-section' })
    return out
  }, [section, sub, name, p.pid, p.ds])
  return <PageTrail.Provider value={trail}>{children}</PageTrail.Provider>
}

/** 0.18: the permissions that only read, kept while the organization is suspended ('admin' implies them). */
const READ_PERMISSIONS = ['content:read', 'content:private-fields', 'analytics:read', 'activity:read', 'email:read', 'automations:read'] // TES-858: private fields stay readable
function readOnlyPermissions(perms: string[]) {
  return perms.includes('admin') ? READ_PERMISSIONS : perms.filter((x) => READ_PERMISSIONS.includes(x))
}

/** 0.18: a suspended organization's projects are read-only (writes get 423 organization_suspended). */
function SuspendedBanner() {
  const p = useProject()
  const qc = useQueryClient()
  const { me } = useAuth()
  const [busy, setBusy] = useState(false)
  const lift = async () => {
    if (!p.organization) return
    setBusy(true)
    try {
      await orgApi.patch(p.organization.id, { suspended: false })
      toast.success(`“${p.organization.name}” is active again`)
      await Promise.all([qc.invalidateQueries({ queryKey: orgKeys.list }), qc.invalidateQueries({ queryKey: qk.project(p.pid) })])
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Notice bar="top" icon={Ban} data-testid="suspended-banner"
      actions={me?.user.isInstanceAdmin && p.organization && <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={lift}>{busy ? <Loader2 className="animate-spin" /> : null}Lift suspension</Button>}>
      <span className="font-medium">{SUSPENDED_TEXT.title}{p.organization ? ` (${p.organization.name})` : ''}.</span> <span className="text-muted-foreground">{SUSPENDED_TEXT.description}</span>
    </Notice>
  )
}

/** WS-G (TES-209): archived projects are read-only; admins can unarchive from here. */
function ArchivedBanner() {
  const p = useProject()
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const [busy, setBusy] = useState(false)
  const unarchive = async () => {
    setBusy(true)
    try {
      await p.papi.send('/archive', { method: 'POST', body: { archived: false } })
      toast.success(`“${p.project.name}” is active again`)
      await Promise.all([qc.invalidateQueries({ queryKey: qk.project(p.pid) }), qc.invalidateQueries({ queryKey: ['projects'] }), refresh()])
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Notice bar="top" icon={Archive} data-testid="archived-banner"
      actions={p.can('admin') && <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={unarchive}>{busy ? <Loader2 className="animate-spin" /> : <ArchiveRestore />}Unarchive</Button>}>
      <span className="font-medium">This project is archived.</span> <span className="text-muted-foreground">It is read-only; queries and the delivery API keep working.</span>
    </Notice>
  )
}

/**
 * The project's navigation (TES-779, TES-822: one sidebar in every look): Dashboard, the tools of the person's role,
 * their pins and More (components/app/ProjectNavTools.tsx), then Settings. The tools keep the order of their sections
 * (lib/tools.ts, lib/nav-sections.ts), which More groups them by. Icons only when collapsed. Help is on the right of the top bar's
 * account menu, `?` and ⌘K.
 */
function ProjectNav({ collapsed = false, onNavigate, onToggle }: { collapsed?: boolean; onNavigate?: () => void; /** The desktop sidebar's collapse button (not in the sheet) */ onToggle?: () => void }) {
  const p = useProject()
  const { pid, to } = p
  const loc = useLocation()
  const segments = loc.pathname.split('/').slice(4) // /p/:pid/:ds/<segments>
  // Every signed-in member may be an assignee: TES-843: the live Inbox stream keeps the Inbox, the bell and All tasks
  // current; while it is down the count polls (60 s and on focus).
  useInboxStream(pid)
  const counts = useToolCounts()
  const entry = (t: ProjectTool): NavToolEntry => {
    const href = to(...t.path)
    // A plugin's entry is keyed by its address: two plugins may name a tool alike.
    return { key: t.plugin ? href : t.id, id: t.id, href, label: t.label, icon: t.icon, active: toolOpen(t, segments), badge: counts.get(t.id) ?? 0, badgeWord: t.badge?.word, section: t.section, hint: t.hint }
  }
  const tools = useProjectTools().flatMap((g) => g.items.filter((t) => toolInUse(p, t)).map(entry))

  /** One row; `extra` sits in the row after the link (a pin's ⋯ menu). */
  const item = (e: NavToolEntry, extra?: ReactNode) => {
    const cls = cn('relative flex h-8 items-center gap-2.5 rounded-md text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
      collapsed ? 'w-8 justify-center' : 'w-full px-2.5', e.active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')
    const { icon: Icon, badge, label, key } = e
    // TES-779: a count is a pill; a count a person does not act on (every tool but the Inbox) is a quiet number in the Calm
    // style and has no dot when collapsed (CSS: data-quiet-count, data-calm-hide).
    const body = <><Icon className="size-4 shrink-0" /><span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{label}</span>
      {badge > 0 && (collapsed
        ? <span className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-background" aria-hidden data-calm-hide={e.quiet ? '' : undefined} />
        : <CountPill count={badge} max={99} tone="primary" className="ml-auto" aria-hidden data-testid={`nav-badge-${key}`} data-quiet-count={e.quiet ? '' : undefined} />)}
      {badge > 0 && <span className="sr-only">, {badge} {e.badgeWord}</span>}</>
    const link = <Link to={e.href} className={cls} aria-current={e.active ? 'page' : undefined} onClick={onNavigate} data-nav={key} data-tour={`nav-${key}`}>{body}</Link>
    if (!collapsed) return <li key={key} className={extra ? 'group/pin relative' : undefined}>{link}{extra}</li>
    return <li key={key}><Tooltip><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right">{label}{badge > 0 ? ` (${badge})` : ''}</TooltipContent></Tooltip></li>
  }
  return (
    <nav aria-label="Project" className="flex min-h-0 flex-1 flex-col">
      {/* The tools scroll; Settings stays in view below them. */}
      <ProjectNavTools collapsed={collapsed} dashboard={entry(DASHBOARD)} tools={tools} renderItem={item} onNavigate={onNavigate} />
      <div className={cn('border-t py-2', collapsed ? 'flex flex-col items-center gap-0.5 px-2' : 'flex items-center gap-1 px-2.5')}>
        <div className={collapsed ? undefined : 'min-w-0 flex-1'}>
          <ul className={cn('flex flex-col gap-0.5', collapsed && 'items-center')}>
            {item({ key: 'settings', id: 'settings', href: to('settings'), label: 'Settings', icon: Settings, active: segments[0] === 'settings', badge: 0 })}
          </ul>
        </div>
        {/* As a Content pane's in its header. */}
        {onToggle && <PanelToggle open={!collapsed} label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} tooltipSide="right" onClick={onToggle} data-testid="sidebar-toggle" />}
      </div>
    </nav>
  )
}

/**
 * Desktop sidebar (lg and up); collapses to icons and remembers it (lib/sidebar.ts, shared with ⌘K). Phones and tablets
 * use the sheet in the top bar. TES-779: a handle on the sidebar's edge collapses and expands it; the button beside
 * Settings does the same, visibly (as a Content pane's collapse button).
 */
function Sidebar() {
  const collapsed = sidebarCollapsedStore.use()
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar'
  return (
    <aside className={cn('relative hidden shrink-0 flex-col border-r bg-muted/20 transition-[width] duration-150 lg:flex', collapsed ? 'w-12' : 'w-56')} data-collapsed={collapsed || undefined} data-app-sidebar="">
      <SidebarBrand collapsed={collapsed} />
      <ProjectNav collapsed={collapsed} onToggle={toggleSidebar} />
      <Tooltip><TooltipTrigger asChild>
        {/* For the pointer only: the button beside Settings is the one for the keyboard and screen readers. */}
        <button type="button" onClick={toggleSidebar} aria-hidden tabIndex={-1} data-testid="sidebar-edge"
          className="group/edge absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-pointer items-center justify-center outline-none">
          <span className="h-10 w-1 rounded-full bg-transparent transition-colors group-hover/edge:bg-[var(--line-2,var(--border))] group-focus-visible/edge:bg-ring" />
        </button>
      </TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>
    </aside>
  )
}

/**
 * TES-830: the sidebar's header when the project has a brand: its mark (its organization's without one of its own) and
 * its display name (else the project name). It opens the dashboard. Without a brand the sidebar starts with the tools.
 */
function SidebarBrand({ collapsed }: { collapsed: boolean }) {
  const p = useProject()
  const mark = p.brand?.effective.mark
  if (!mark && !p.brand?.name) return null
  const name = p.brand?.name ?? p.project.name
  return (
    <Link to={p.to('dashboard')} className={cn('flex h-12 shrink-0 items-center gap-2 border-b outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset', collapsed ? 'justify-center px-2' : 'px-3')}
      aria-label={`${name}: dashboard`} title={collapsed ? name : undefined} data-testid="sidebar-brand">
      <EntityMark brand={p.brand?.effective} name={name} className="size-7 rounded-md" />
      {!collapsed && <span className="min-w-0 flex-1 truncate text-sm font-semibold" data-testid="sidebar-brand-name">{name}</span>}
    </Link>
  )
}

function Topbar() {
  const { pid, ds, project, datasets, dataset, sites, organization, brand } = useProject()
  const { me } = useAuth()
  const navigate = useNavigate()
  const loc = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const help = useHelpHref()
  const orgs = useOrganizations()
  const orgSwitcherShown = orgs.supported && showOrgSwitcher(orgs.orgs)
  const switchDs = (name: string) => navigate(loc.pathname.replace(new RegExp(`^/p/${pid}/${ds}`), `/p/${pid}/${name}`).replace(/(\/content\/[^/]+)\/.+$/, '$1'))
  const datasetMenu = datasets.length > 1 && ( // 0.17: no switcher (and no visibility badge) for a project with one dataset
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="gap-1.5 px-2 font-medium" aria-label={`Dataset ${ds}${dataset ? ` (${dataset.visibility})` : ''}`} data-testid="dataset-switcher" data-visibility={dataset?.visibility}><Database className="hidden size-3.5 opacity-60 sm:block" />{dataset?.visibility === 'private' && <PrivateIcon inline kind="dataset" />}<span className="max-w-20 truncate sm:max-w-28">{ds}</span>
            <ChevronsUpDown className="size-3.5 opacity-50" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Datasets</DropdownMenuLabel>
          {datasets.map((d) => (
            <DropdownMenuItem key={d.id} onSelect={() => switchDs(d.name)}>
              <span className="flex-1">{d.name}</span>{d.visibility === 'private' ? <><PrivateIcon inline kind="dataset" /><span className="text-[11px] text-muted-foreground">private</span></> : <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">{d.visibility}</Badge>}{d.name === ds && <Check />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => navigate(`/p/${pid}/${ds}/settings/data`)}>Manage datasets</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
  )
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b bg-background px-2 sm:px-3" data-app-topbar="">
      <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open navigation" onClick={() => setMenuOpen(true)}><Menu /></Button>
      <HomeLogo className="mr-1 hidden items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent sm:flex" />
      {/* 0.18: organization / project / dataset, like Sanity's breadcrumb. Below 1024 px the organization moves into the navigation sheet. */}
      <span className="hidden min-w-0 items-center lg:flex"><OrgSwitcher currentId={organization?.id} />{/* TES-335: shrinks (and truncates) only when the bar runs out of room */}{orgSwitcherShown && <span className="text-muted-foreground/40" aria-hidden>/</span>}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="max-w-32 min-w-0 shrink gap-1.5 px-2 font-medium sm:max-w-56 xl:max-w-80" title={project.name} data-tour="project-switcher" data-testid="project-switcher">
            {/* TES-830: the project's mark (its organization's without one of its own), as in the menu below */}
            <EntityMark brand={brand?.effective} name={project.name} className="size-4 rounded-[4px]" fallback={null} />
            <span className="min-w-0 truncate">{project.name}</span><ChevronsUpDown className="size-3.5 shrink-0 opacity-50" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-w-[min(28rem,calc(100vw-1rem))] min-w-64">{/* TES-921: as wide as the longest name needs */}
          <DropdownMenuLabel className="truncate text-xs text-muted-foreground" data-testid="project-menu-label">{organization ? `Projects in ${organization.name}` : 'Projects'}</DropdownMenuLabel>
          {(me?.projects ?? []).filter((p) => (!p.archivedAt || p.id === pid) && (!organization || !projectOrgId(p) || projectOrgId(p) === organization.id)).map((p) => ( /* WS-G (TES-209): archived projects stay off the switcher; 0.18: projects of this organization */
            <DropdownMenuItem key={p.id} onSelect={() => (needsDocumentLoad(p.id, p.settings) ? window.location.assign(`/admin/p/${p.id}`) : navigate(`/p/${p.id}`))} data-testid={`project-switcher-${p.id}`}>
              <EntityMark brand={p.brand} name={p.name} className="size-4 rounded-[4px]" fallback={<FolderKanban className="size-4 shrink-0" />} />{/* TES-830 */}
              <span className="min-w-0 flex-1 truncate" title={p.name}>{p.name}</span><span className="max-w-40 shrink-0 truncate font-mono text-xs text-muted-foreground">{p.id}</span>{p.id === pid && <Check />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => navigate('/projects')}>All projects</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Dataset and site switchers: in the bar from sm up, in the navigation sheet on phones. */}
      <div className="hidden min-w-0 items-center sm:flex">
        {datasetMenu && <><span className="text-muted-foreground/40">/</span>{datasetMenu}</>}
        <SiteSwitcher />
      </div>
      <div className="flex-1" />
      <TopbarSearch />{/* TES-881: the same at every level */}
      <AssistantButton />{/* 2026-11-24: the assistant one click away on every project screen */}
      <InboxButton />{/* TES-879: the Inbox, with the Needs you count (TES-521: it was the notifications popover) */}
      {/* TES-779, TES-822: the theme, Help and Server admin are in the account menu (Help also with ? and in ⌘K). */}
      <TwoFactorNotice />{/* TES-835: a policy asks for two-factor authentication (the days left, the prompt) */}
      <span className="shrink-0"><UserMenu compact /></span>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="flex w-72 flex-col gap-0 p-0">
          <SheetHeader className="border-b"><SheetTitle className="flex items-center gap-2"><EntityMark brand={brand?.effective} name={project.name} fallback={<BrandMark />} />{brand?.name ?? project.name}</SheetTitle></SheetHeader>
          {orgSwitcherShown && <SheetGroup label="This organization" className="border-b lg:hidden"><OrgSwitcher currentId={organization?.id} full onNavigate={() => setMenuOpen(false)} /></SheetGroup>}
          {(datasetMenu || sites.length > 0) && <div className="flex flex-wrap items-center gap-1 border-b p-3 sm:hidden">{datasetMenu}<SiteSwitcher /></div>}
          <ProjectNav onNavigate={() => setMenuOpen(false)} />
          <ServerSheetGroup helpTo={help.href} helpActive={help.active} onNavigate={() => setMenuOpen(false)} className="border-t" />
        </SheetContent>
      </Sheet>
    </header>
  )
}

import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Archive, ArchiveRestore, Ban, Loader2, Check, ChevronRight, ChevronsUpDown, Database, Menu, Search, Settings, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { projectApi } from '@/lib/api'
import { ProjectCtx, useProject, type ProjectCtxValue } from '@/lib/project'
import { qk } from '@/lib/queries'
import { useAuth } from '@/lib/auth'
import { storage } from '@/lib/hooks'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ThemeToggle, useCalm } from '@/components/app/theme'
import { CalmNav } from '@/components/app/CalmNav' // TES-779
import { sidebarCollapsedStore, toggleSidebar } from '@/lib/sidebar'
import { CommandPalette, paletteStore } from '@/components/app/CommandPalette'
import { GoToShortcuts } from '@/components/app/GoToShortcuts' // TES-786
import { PeekHost } from '@/components/app/PeekHost' // TES-788
import { ShortcutKeys, ariaKeys } from '@/components/app/ShortcutKeys'
import { AssistantButton, AssistantHost } from '@/components/assistant/AssistantHost' // 0.37 (TES-373)
import { ItemsHost } from '@/components/items/ItemsHost' // TT: Export / Import of documents and media
import { CsvHost } from '@/components/csv/CsvHost' // TES-489: Import CSV
import { WelcomeHost } from '@/components/onboarding/WelcomeHost' // TES-778: the welcome and the tour
import { BrandMark } from '@/components/app/Brand'
import { HomeLogo } from '@/components/app/HomeLogo'
import { UserMenu } from '@/components/app/UserMenu'
import { HelpButton, ServerAdminButton, ServerSheetGroup, SheetGroup } from '@/components/app/ServerNav' // 2026-11-22
import { CommentNotifications } from '@/components/comments/CommentNotifications' // TES-521
import { TOOL_HELP, docSlug } from '@/lib/docs'
import { ConnectionBar, FullPageLoading, ProjectLoadError, RouteBoundary } from '@/components/app/StateScreen' // TES-808, TES-809
import { cn } from '@/lib/utils'
import { PluginsProvider } from '@/components/plugins/PluginsProvider' // WS-A
import { toolPath } from '@/components/plugins/Slots' // WS-A
import { pluginIcon, usePluginTools } from '@/components/plugins/PluginsProvider' // WS-A
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { siteStore } from '@/lib/sites'
import { SiteSwitcher } from '@/components/sites/SiteSwitcher'
import { useLiveUpdates } from '@/lib/live' // TES-008
import { useLinksLive } from '@/lib/links' // TES-482
import { needsCspReload, needsDocumentLoad, reloadForCsp } from '@/lib/csp' // TES-287, TES-311
import { useOpenTaskCount } from '@/lib/tasks' // 0.17 (WS-C): the Tasks badge
import { useNewLeadCount } from '@/lib/forms' // WS-C 0.12: the Submissions badge
import { useUnreadDiscussions } from '@/lib/discussions' // TES-585: the Discussions badge
import { DASHBOARD_NAV, PROJECT_NAV, PROJECT_SECTIONS, navShown } from '@/lib/nav' // shared with the ⌘K palette
import { groupNav, sectionsOpen, toolTabs, topTools, type NavSectionId } from '@/lib/nav-sections' // 2026-11-16: the sidebar's sections; TES-517: tools with tabs
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SkipLink } from '@/components/app/SkipLink'
import { OrgSwitcher } from '@/components/app/OrgSwitcher' // 0.18 (WS-O2)
import { SUSPENDED_TEXT, lastOrgStore, orgApi, orgKeys, projectOrgId, showOrgSwitcher, useOrganizations } from '@/lib/organizations' // 0.18 (WS-O2)
import { PrivateIcon } from '@/components/app/Private'
import { toastError } from '@/lib/toast'
import { lockedNow, typeLocksApi, typeLocksKey, type TypeLockView } from '@/lib/type-locks' // TES-684

/** Sidebar tools come from lib/nav.ts, grouped in sections (lib/nav-sections.ts) with the plugins' tools. */
/** Which sections are open ({ developer: true, … }); a section without an entry uses its default. */
const SECTIONS_KEY = 'nav.sections'
/** 0.17: the project the person last worked in; the Studio opens it after sign-in (lib/landing in App.tsx). */
export const LAST_PROJECT_KEY = 'lastProject'

export function ProjectLayout() {
  const { pid = '', ds: dsParam } = useParams()
  const papi = useMemo(() => projectApi(pid), [pid])
  const { me } = useAuth()
  const projectQ = useQuery({ queryKey: qk.project(pid), queryFn: () => papi.project() })
  const schemaQ = useQuery({ queryKey: qk.schema(pid), queryFn: () => papi.schema() })
  const info = projectQ.data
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
  // TES-684: the project's type locks (the type_locks module). Refreshed every minute and when a temporary unlock ends.
  const locksOn = !!info?.modules?.find((m) => m.name === 'type_locks')?.enabled
  const locksQ = useQuery({ queryKey: typeLocksKey(pid), queryFn: () => typeLocksApi(pid).list(), enabled: locksOn, refetchInterval: 60_000, staleTime: 30_000 })
  const lockList = locksOn ? locksQ.data?.types : undefined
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
    return {
      pid, ds: dsParam, papi, project: info.project, role: info.role, perms, can: (p) => perms.has(p) || perms.has('admin'),
      organization: orgRef, suspended,
      datasets, dataset: datasets.find((d) => d.name === dsParam), schema: schemaQ.data.resolved ?? schemaQ.data.schema, storedSchema: schemaQ.data.schema, schemaOwner: schemaQ.data.owner ?? s.schemaOwner ?? 'code', schemaVersion: schemaQ.data.version, translateModes: schemaQ.data.translateModes ?? {},
      schemaNotices: { structureProblems: schemaQ.data.structureProblems ?? [] },
      locales: s.i18n.languages.map((l) => ({ id: l.id, title: l.title })), defaultLocale: s.i18n.defaultLanguage,
      customRole: info.customRole,
      // C15: the type scope (the server applies private content; "*" reads every other type).
      canReadType: (t) => { const r = info.scope?.types.read; return !r || r.includes(t) || r.includes('*') },
      // TES-684: a locked type is read-only for everyone, so every screen that writes treats it as not writable.
      canWriteType: (t) => { const s = info.scope?.types; return !suspended && !lockedNow(locks.get(t)) && (!s?.write || s.write.includes(t)) && (!s?.read || s.read.includes(t) || s.read.includes('*')) },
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
  if (!datasets.some((d) => d.name === dsParam)) return <Navigate to={`/p/${pid}/${defaultDs}${PROJECT_SECTIONS.has(dsParam) ? loc.pathname.slice(`/p/${pid}`.length) + loc.search : ''}`} replace />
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
            <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-clip outline-none"><RouteBoundary shell><Outlet /></RouteBoundary></main>
          </div>
        </div>
        <CommandPalette />
        <GoToShortcuts />{/* TES-786: G then a letter */}
        <PeekHost />{/* TES-788: Space peeks at a document; TES-787: preload on intent */}
        <ItemsHost />
        <CsvHost />
        <AssistantHost />{/* 0.37 (TES-373): the AI assistant panel */}
        <WelcomeHost />{/* TES-778: a person's first minutes: the welcome and the tour (data-tour anchors) */}
      </PluginsProvider>
    </ProjectCtx.Provider>
  )
}

/** 0.18: the permissions that only read, kept while the organization is suspended ('admin' implies them). */
const READ_PERMISSIONS = ['content:read', 'analytics:read', 'activity:read', 'email:read', 'automations:read']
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
    <div role="status" data-testid="suspended-banner" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm">
      <Ban className="size-4 shrink-0 text-warning" aria-hidden />
      <span className="min-w-0 flex-1"><span className="font-medium">{SUSPENDED_TEXT.title}{p.organization ? ` (${p.organization.name})` : ''}.</span> <span className="text-muted-foreground">{SUSPENDED_TEXT.description}</span></span>
      {me?.user.isInstanceAdmin && p.organization && <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={lift}>{busy ? <Loader2 className="animate-spin" /> : null}Lift suspension</Button>}
    </div>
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
    <div role="status" data-testid="archived-banner" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm">
      <Archive className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <span className="min-w-0 flex-1"><span className="font-medium">This project is archived.</span> <span className="text-muted-foreground">It is read-only; queries and the delivery API keep working.</span></span>
      {p.can('admin') && <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={unarchive}>{busy ? <Loader2 className="animate-spin" /> : <ArchiveRestore />}Unarchive</Button>}
    </div>
  )
}

/** Section of the current URL: /p/:pid/:ds/<section>/… */
function useSection() {
  return useLocation().pathname.split('/')[4] ?? ''
}

/** Help about the open tool (the project's Help, at the page for the section you are on). */
function useHelpHref() {
  const { pid, ds } = useProject()
  const section = useSection()
  return { href: `/p/${pid}/${ds}/help${section === 'help' ? '' : '/' + docSlug(TOOL_HELP[section] ?? 'README.md')}`.replace(/\/$/, ''), active: section === 'help' }
}

/** How many things wait for this person in Tasks (WS-C's one queue: agent drafts, tool calls, automation approvals). */
function useWaiting() {
  const { pid } = useProject()
  // Every signed-in member may be an assignee, so everyone polls the open count (60 s and on focus).
  return useOpenTaskCount(pid).data ?? 0
}

/** One sidebar entry: a built-in tool or a plugin's tool. */
interface NavEntry { key: string; href: string; label: string; icon: ComponentType<{ className?: string }>; active: boolean; badge: number }
type CoreEntry = NavEntry & { section: NavSectionId }
type PluginEntry = NavEntry & { plugin: string; name: string; section?: unknown }

/**
 * The project's navigation (2026-11-16): Dashboard, then the sections (Content, Work, Insights, Developer),
 * then Settings (2026-11-22: Help is on the right of the top bar, as on every level). Each section collapses and is remembered; the section of the page you are on opens by itself;
 * a section with nothing to show is left out. Icons only (collapsed): the sections are separated by a rule.
 */
function ProjectNav({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const p = useProject()
  const { pid, ds, can, to, papi } = p
  const leadCount = useNewLeadCount(papi, pid, ds, can('content:read')) // WS-C (0.12): new form submissions
  const pluginTools = usePluginTools()
  const loc = useLocation()
  const section = useSection()
  const waiting = useWaiting()
  const state = { waiting }
  const base = `/p/${pid}/${ds}`
  const unreadDiscussions = useUnreadDiscussions() // TES-585
  const calm = useCalm() // TES-779
  const badges: Record<string, number> = { tasks: waiting, submissions: leadCount, discussions: unreadDiscussions }
  const core: CoreEntry[] = PROJECT_NAV.filter((t) => navShown(p, state, t))
    .map((t) => ({ key: t.id, href: `${base}/${t.id}`, label: t.label, icon: t.icon, active: section === t.id, badge: badges[t.id] ?? 0, section: t.section }))
  // TES-517 (C1): a tool that is a tab of another tool has no entry; its parent's entry is active on every tab.
  const plugins: PluginEntry[] = topTools(pluginTools).map((t) => {
    const href = to(...toolPath(t.plugin, t.name))
    const active = toolTabs(t, pluginTools).some((x) => loc.pathname.startsWith(to(...toolPath(x.plugin, x.name))))
    return { key: href, href, label: t.title, icon: pluginIcon(t.icon), active, badge: 0, plugin: t.plugin, name: t.name, section: t.section }
  })
  const groups = groupNav<CoreEntry, PluginEntry>(core, plugins)
  const activeSection = groups.find((g) => g.items.some((x) => x.active))?.section.id
  const [open, setOpen] = useState(() => sectionsOpen(storage.get<unknown>(SECTIONS_KEY, null)))
  const toggle = (id: NavSectionId, o: boolean) => setOpen((cur) => { const next = { ...cur, [id]: o }; storage.set(SECTIONS_KEY, next); return next })
  // The section of the page you are on opens by itself (you can still collapse it while there).
  useEffect(() => { if (activeSection && !open[activeSection]) toggle(activeSection, true) }, [activeSection])

  /** One row; `extra` sits in the row after the link (a calm pin's ⋯ menu). */
  const item = (e: NavEntry & { quiet?: boolean }, extra?: ReactNode) => {
    const cls = cn('relative flex h-8 items-center gap-2.5 rounded-md text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
      collapsed ? 'w-8 justify-center' : 'w-full px-2.5', e.active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')
    const { icon: Icon, badge, label, key } = e
    const count = badge > 99 ? '99+' : String(badge)
    // TES-779 (calm): only counts a person acts on are pills (Tasks); the others are quiet numbers, and no dot when collapsed.
    const body = <><Icon className="size-4 shrink-0" /><span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{label}</span>
      {badge > 0 && (collapsed
        ? !e.quiet && <span className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-background" aria-hidden />
        : e.quiet ? <span className="ml-auto text-xs text-muted-foreground tabular-nums" aria-hidden data-testid={`nav-badge-${key}`} data-quiet="">{count}</span>
        : <span className="ml-auto rounded-full bg-primary px-1.5 text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums" aria-hidden data-testid={`nav-badge-${key}`}>{count}</span>)}
      {badge > 0 && <span className="sr-only">, {badge} {key === 'submissions' ? 'new' : key === 'discussions' ? 'unread' : 'waiting'}</span>}</>
    const link = <Link to={e.href} className={cls} aria-current={e.active ? 'page' : undefined} onClick={onNavigate} data-nav={key} data-tour={`nav-${key}`}>{body}</Link>
    if (!collapsed) return <li key={key} className={extra ? 'group/pin relative' : undefined}>{link}{extra}</li>
    return <li key={key}><Tooltip><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right">{label}{badge > 0 ? ` (${badge})` : ''}</TooltipContent></Tooltip></li>
  }
  const list = (entries: NavEntry[], label?: string) => <ul className={cn('flex flex-col gap-0.5', collapsed && 'items-center')} aria-label={label}>{entries.map((e) => item(e))}</ul>
  const dashboard: NavEntry = { key: DASHBOARD_NAV.id, href: `${base}/${DASHBOARD_NAV.id}`, label: DASHBOARD_NAV.label, icon: DASHBOARD_NAV.icon, active: section === DASHBOARD_NAV.id, badge: 0 }
  // TES-779: the calm look: the role's tools, the pins and More (components/app/CalmNav.tsx), in the sidebar's order.
  const hints = useMemo(() => new Map(PROJECT_NAV.map((t) => [t.id, t.hint])), [])
  const calmTools = calm ? groups.flatMap((g) => g.items.map((x) => ({ ...x, section: g.section.id, hint: hints.get(x.key) }))) : []
  return (
    <nav aria-label="Project" className="flex min-h-0 flex-1 flex-col">
      {/* The tools scroll; Settings stays in view below them. */}
      {calm ? <CalmNav collapsed={collapsed} dashboard={dashboard} tools={calmTools} renderItem={item} onNavigate={onNavigate} /> : <div className={cn('flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto py-2', collapsed ? 'items-center px-2' : 'px-2.5')} data-testid="nav-tools">
      {list([dashboard])}
      {groups.map(({ section: s, items }) => {
        if (collapsed) return <div key={s.id} role="group" aria-label={s.label} data-nav-section={s.id} className="mt-2 border-t pt-2">{list(items)}</div>
        const isOpen = open[s.id]
        const waitingHere = items.reduce((n, x) => n + x.badge, 0)
        return (
          <Collapsible key={s.id} open={isOpen} onOpenChange={(o) => toggle(s.id, o)} className="mt-2.5" data-nav-section={s.id}>
            <CollapsibleTrigger data-testid={`nav-section-${s.id}`} aria-label={`${s.label} section`}
              className="group flex h-6 w-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
              <span className="min-w-0 flex-1 truncate text-left">{s.label}</span>
              {!isOpen && waitingHere > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] leading-4 font-semibold tracking-normal text-primary-foreground tabular-nums normal-case" aria-hidden>{waitingHere > 99 ? '99+' : waitingHere}</span>}
              <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 transition-[transform,opacity] group-data-[state=open]:rotate-90', isOpen && 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')} />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-0.5">{list(items, s.label)}</CollapsibleContent>
          </Collapsible>
        )
      })}
      </div>}
      <div className={cn('border-t py-2', collapsed ? 'flex justify-center px-2' : 'px-2.5')}>
        {list([
          { key: 'settings', href: `${base}/settings`, label: 'Settings', icon: Settings, active: section === 'settings', badge: 0 },
        ])}
      </div>
    </nav>
  )
}

/**
 * Desktop sidebar (lg and up); collapses to icons and remembers it (lib/sidebar.ts, shared with ⌘K). Phones and tablets
 * use the sheet in the top bar. TES-779 (calm): a handle on the sidebar's edge collapses it instead of the Collapse row.
 */
function Sidebar() {
  const collapsed = sidebarCollapsedStore.use()
  const calm = useCalm()
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar'
  return (
    <aside className={cn('relative hidden shrink-0 flex-col border-r bg-muted/20 transition-[width] duration-150 lg:flex', collapsed ? 'w-12' : calm ? 'w-56' : 'w-52')} data-collapsed={collapsed || undefined} data-app-sidebar="">
      <ProjectNav collapsed={collapsed} />
      {calm ? (
        <Tooltip><TooltipTrigger asChild>
          <button type="button" onClick={toggleSidebar} aria-label={label} aria-expanded={!collapsed} data-testid="sidebar-edge"
            className="group/edge absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-pointer items-center justify-center outline-none">
            <span className="h-10 w-1 rounded-full bg-transparent transition-colors group-hover/edge:bg-[var(--line-2)] group-focus-visible/edge:bg-ring" />
          </button>
        </TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>
      ) : <div className={cn('border-t p-2', collapsed ? 'flex justify-center' : 'px-2.5')}>
        <Button variant="ghost" size="sm" onClick={toggleSidebar} aria-label={label} title={label}
          className={cn('h-8 text-muted-foreground', collapsed ? 'w-8 px-0' : 'w-full justify-start gap-2.5 px-2.5 font-normal')}>
          {collapsed ? <PanelLeftOpen className="size-4" /> : <><PanelLeftClose className="size-4" />Collapse</>}
        </Button>
      </div>}
    </aside>
  )
}

function Topbar() {
  const { pid, ds, project, datasets, dataset, sites, organization } = useProject()
  const { me } = useAuth()
  const navigate = useNavigate()
  const loc = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const help = useHelpHref()
  const calm = useCalm() // TES-779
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
          <Button variant="ghost" size="sm" className="max-w-32 gap-1 px-2 font-medium sm:max-w-44" data-tour="project-switcher"><span className="truncate">{project.name}</span><ChevronsUpDown className="size-3.5 opacity-50" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel className="truncate text-xs text-muted-foreground" data-testid="project-menu-label">{organization ? `Projects in ${organization.name}` : 'Projects'}</DropdownMenuLabel>
          {(me?.projects ?? []).filter((p) => (!p.archivedAt || p.id === pid) && (!organization || !projectOrgId(p) || projectOrgId(p) === organization.id)).map((p) => ( /* WS-G (TES-209): archived projects stay off the switcher; 0.18: projects of this organization */
            <DropdownMenuItem key={p.id} onSelect={() => (needsDocumentLoad(p.id, p.settings) ? window.location.assign(`/admin/p/${p.id}`) : navigate(`/p/${p.id}`))}>
              <span className="flex-1 truncate">{p.name}</span><span className="font-mono text-xs text-muted-foreground">{p.id}</span>{p.id === pid && <Check />}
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
      <Button variant="outline" size="sm" className={cn('hidden w-64 shrink-0 justify-start gap-2 text-muted-foreground', calm ? 'min-[1440px]:inline-flex' : 'xl:inline-flex')} /* from xl: between 1024 and 1280 px the switchers need the room; TES-779 (calm): from 1440 px */ aria-keyshortcuts={ariaKeys('palette')} onClick={() => paletteStore.set(true)} data-tour="search">
        <Search className="size-3.5" /><span className="flex-1 text-left font-normal">Search or jump to…</span><ShortcutKeys id="palette" />
      </Button>
      {calm ? (
        <Tooltip><TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="min-[1440px]:hidden" aria-label="Search or jump to…" aria-keyshortcuts={ariaKeys('palette')} onClick={() => paletteStore.set(true)} data-testid="topbar-search" data-tour="search"><Search /></Button>
        </TooltipTrigger><TooltipContent>Search or jump to… <ShortcutKeys id="palette" /></TooltipContent></Tooltip>
      ) : <Button variant="ghost" size="icon-sm" className="xl:hidden" aria-label="Search or jump to…" aria-keyshortcuts={ariaKeys('palette')} onClick={() => paletteStore.set(true)} data-tour="search"><Search /></Button>}
      <AssistantButton />{/* 2026-11-24: the assistant one click away on every project screen */}
      <CommentNotifications />{/* TES-521: mentions and replies (the comments module) */}
      {/* TES-779 (calm): the theme, Help and Server admin are in the account menu (Help also with ? and in ⌘K). */}
      {!calm && <span className="hidden sm:inline-flex"><ThemeToggle /></span>}
      {/* 2026-11-22: the same right-hand group as on the organization pages: Help, then Server admin (superadmin). */}
      {!calm && <HelpButton to={help.href} active={help.active} className="hidden lg:inline-flex" />}
      {!calm && <span className="hidden items-center lg:flex"><ServerAdminButton /></span>}
      <span className="shrink-0"><UserMenu compact /></span>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="flex w-72 flex-col gap-0 p-0">
          <SheetHeader className="border-b"><SheetTitle className="flex items-center gap-2"><BrandMark />{project.name}</SheetTitle></SheetHeader>
          {orgSwitcherShown && <SheetGroup label="This organization" className="border-b lg:hidden"><OrgSwitcher currentId={organization?.id} full onNavigate={() => setMenuOpen(false)} /></SheetGroup>}
          {(datasetMenu || sites.length > 0) && <div className="flex flex-wrap items-center gap-1 border-b p-3 sm:hidden">{datasetMenu}<SiteSwitcher /></div>}
          <ProjectNav onNavigate={() => setMenuOpen(false)} />
          <ServerSheetGroup helpTo={help.href} helpActive={help.active} onNavigate={() => setMenuOpen(false)} className="border-t" />
        </SheetContent>
      </Sheet>
    </header>
  )
}

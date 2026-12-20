import { SeeAsFrame } from '@/components/app/SeeAs' // TES-493
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams, UNSAFE_NavigationContext as NavigationContext } from 'react-router'
import { tasksRedirect } from '@/lib/inbox' // TES-879
import { guardNavigator } from '@/lib/unsaved-guard'
import { lazy, Suspense, useContext, useMemo, type ReactNode } from 'react'
import { FullPageLoading, NotFoundScreen, RouteBoundary } from '@/components/app/StateScreen' // TES-808
import { Toaster } from '@/components/ui/sonner'
import { UndoShortcut } from '@/lib/undo'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider } from '@/components/app/theme'
import { ConfirmHost } from '@/components/app/confirm'
import { MaintenanceOverlay } from '@/components/app/MaintenanceOverlay'
import { UpdateNotice } from '@/components/app/UpdateNotice' // TES-775
import { AuthProvider, useAuth } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { ProjectLayout } from '@/screens/ProjectLayout'
import { useProject } from '@/lib/project'
import { RequireModule } from '@/components/app/ModuleOff'
import { RequireTool } from '@/components/app/RoleOff' // TES-472
import { InstanceShell } from '@/screens/identity/Shell'
import { TwoFactorRequiredScreen } from '@/components/identity/TwoFactorPolicy' // TES-835
import { projectApi } from '@/lib/api'
import { qk } from '@/lib/queries'
import { storage } from '@/lib/hooks'
import { needsDocumentLoad } from '@/lib/csp'
import { preloadProjectScreen } from '@/lib/preload'
import { named } from '@/lib/lazy'

// Route-level code splitting (TES-015). The main chunk holds only the shell: providers, routing, the project layout
// and the ⌘K hotkey. Every screen is a lazy chunk, and heavy libraries sit in vendor chunks (admin/vite.config.ts).
// Adding a screen: export it from its module, add
//   const MyPage = lazy(() => import('@/screens/area/MyPage').then((m) => ({ default: m.MyPage })))
// below and wrap the route element in page(): <Route path=":ds/area" element={page(<MyPage />)} />.
// Inside a screen, lazy-load editor-only or chart code the same way (see Desk.tsx and fields/registry.tsx), with a
// skeleton as the Suspense fallback. Never import a lazy screen's module statically from the shell.
const Login = named(() => import('@/screens/Auth'), 'Login')
const MagicLinkPage = named(() => import('@/screens/Auth'), 'MagicLinkPage') // TES-537: the page a sign-in link opens
const StepUpLinkPage = named(() => import('@/screens/identity/StepUpLinkPage'), 'StepUpLinkPage') // TES-537: the page a confirmation link opens
const Setup = named(() => import('@/screens/setup/SetupWizard'), 'SetupWizard') // WS-O: first-run wizard
const AcceptInvite = named(() => import('@/screens/Auth'), 'AcceptInvite')
const ForgotPassword = named(() => import('@/screens/Auth'), 'ForgotPassword')
const ResetPassword = named(() => import('@/screens/Auth'), 'ResetPassword')
const ConfirmEmail = named(() => import('@/screens/Auth'), 'ConfirmEmail')
const ProjectsPage = named(() => import('@/screens/Projects'), 'ProjectsPage')
const OrgHomePage = named(() => import('@/screens/organizations/OrgHome'), 'OrgHomePage') // TES-416
const AllOrganizationsPage = named(() => import('@/screens/organizations/AllOrganizations'), 'AllOrganizationsPage') // TES-416
const NewProjectPage = named(() => import('@/screens/setup/NewProject'), 'NewProjectPage') // 0.14: new project (a name)
const Dashboard = named(() => import('@/screens/Dashboard'), 'Dashboard')
const Desk = lazy(() => import('@/screens/desk/Desk').then((m) => ({ default: m.Desk })))
const MediaPage = lazy(() => import('@/screens/media/MediaPage').then((m) => ({ default: m.MediaPage })))
const AssetPage = lazy(() => import('@/screens/media/AssetPage').then((m) => ({ default: m.AssetPage }))) // WS-P
const SchemaPage = lazy(() => import('@/screens/schema/SchemaPage').then((m) => ({ default: m.SchemaPage })))
const SettingsPage = lazy(() => import('@/screens/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const AccountPage = lazy(() => import('@/screens/identity/AccountPage').then((m) => ({ default: m.AccountPage })))
const PluginToolPage = lazy(() => import('@/screens/plugins/PluginToolPage').then((m) => ({ default: m.PluginToolPage }))) // WS-A
const ProjectActivityPage = named(() => import('@/screens/activity/ActivityPage'), 'ProjectActivityPage') // 0.34 (TES-365): replaces the Agent activity feed and Settings › Audit log
const ProjectEmailLogPage = named(() => import('@/screens/email/EmailPage'), 'ProjectEmailLogPage') // TES-517: Insights › Email log
const SubmissionsPage = lazy(() => import('@/screens/submissions/SubmissionsPage').then((m) => ({ default: m.SubmissionsPage }))) // WS-I
const OAuthConsent = lazy(() => import('@/screens/oauth/Consent').then((m) => ({ default: m.OAuthConsent }))) // WS-D
const QueryPlaygroundPage = lazy(() => import('@/screens/query/QueryPlayground').then((m) => ({ default: m.QueryPlayground }))) // WS-A
const ReleasesPage = lazy(() => import('@/screens/releases/ReleasesPage').then((m) => ({ default: m.ReleasesPage }))) // TES-010
const DiscussionsPage = lazy(() => import('@/screens/discussions/DiscussionsPage').then((m) => ({ default: m.DiscussionsPage }))) // TES-585
const DiscussionPage = lazy(() => import('@/screens/discussions/DiscussionPage').then((m) => ({ default: m.DiscussionPage }))) // TES-585
const CalendarPage = lazy(() => import('@/screens/calendar/CalendarPage').then((m) => ({ default: m.CalendarPage }))) // TES-501
const NotesPage = lazy(() => import('@/screens/notes/NotesPage').then((m) => ({ default: m.NotesPage }))) // TES-586
const KnowledgePage = lazy(() => import('@/screens/knowledge/KnowledgePage').then((m) => ({ default: m.KnowledgePage }))) // TES-763
const NotePage = lazy(() => import('@/screens/notes/NotePage').then((m) => ({ default: m.NotePage }))) // TES-586
const PresentationPage = lazy(() => import('@/screens/presentation/PresentationPage').then((m) => ({ default: m.PresentationPage }))) // TES-009
const AutomationsPage = lazy(() => import('@/screens/automations/AutomationsPage').then((m) => ({ default: m.AutomationsPage }))) // TES-281
const InboxPage = lazy(() => import('@/screens/inbox/InboxPage').then((m) => ({ default: m.InboxPage }))) // TES-771: the one Inbox
const TrashPage = lazy(() => import('@/screens/trash/TrashPage').then((m) => ({ default: m.TrashPage }))) // 0.40 (TES-387)
const TrashDetailPage = lazy(() => import('@/screens/trash/TrashDetailPage').then((m) => ({ default: m.TrashDetailPage }))) // one deleted item on its own page
const TranslationsTool = named(() => import('@/screens/i18n/TranslationsTool'), 'TranslationsTool') // 0.17: one tool; TES-641: Status, Jobs, Review, Glossary, Dictionary
const ProjectAnalyticsPage = named(() => import('@/screens/analytics/AnalyticsPage'), 'ProjectAnalyticsPage') // 0.32: was Settings › Traffic
const AdminPage = named(() => import('@/screens/instance/AdminPage'), 'AdminPage') // 0.17: users, health, analytics, firewall, email
const OrgSettingsPage = named(() => import('@/screens/organizations/OrgSettingsPage'), 'OrgSettingsPage') // 0.18 (WS-O2)
const HelpPage = lazy(() => import('@/screens/help/HelpPage').then((m) => ({ default: m.HelpPage })))
const page = (el: ReactNode) => <Suspense fallback={<FullPageLoading />}>{el}</Suspense>

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: (n, e) => !(e instanceof ApiError && e.status > 0 && e.status < 500) && n < 2 },
    mutations: { retry: false },
  },
})

// TES-311: on a project URL, fetch the project, its schema and the screen's code while the session check runs, instead
// of one after the other. A signed-out visitor gets 401s here and the login redirect as before.
{
  const m = /^\/admin\/p\/([^/]+)/.exec(window.location.pathname)
  if (m) {
    const pid = decodeURIComponent(m[1])
    const papi = projectApi(pid)
    queryClient.prefetchQuery({ queryKey: qk.project(pid), queryFn: () => papi.project(), retry: false })
    queryClient.prefetchQuery({ queryKey: qk.schema(pid), queryFn: () => papi.schema(), retry: false })
    preloadProjectScreen(window.location.pathname)
  }
}

/**
 * 0.17: where the Studio opens (/admin/). The project the person last worked in, or the only one; the project list
 * otherwise. The list itself is /projects.
 */
function Landing() {
  const { me } = useAuth()
  if (me?.setupWizard) return <Navigate to="/setup" replace /> // TES-396: an unfinished first-run wizard resumes
  const projects = (me?.projects ?? []).filter((p) => !p.archivedAt)
  const last = storage.get<string | null>('lastProject', null)
  const target = projects.find((p) => p.id === last) ?? (projects.length === 1 ? projects[0] : undefined)
  if (!target) return <Navigate to="/projects" replace />
  if (needsDocumentLoad(target.id, target.settings)) { window.location.replace(`/admin/p/${target.id}`); return <FullPageLoading /> }
  return <Navigate to={`/p/${target.id}`} replace />
}

/** TES-879: an address of the Tasks screen (links in old emails, bookmarks) opens the Inbox's All tasks. */
function TasksRedirect() {
  const { pid = '', ds = '', taskId } = useParams()
  const { search } = useLocation()
  return <Navigate to={`/p/${encodeURIComponent(pid)}/${encodeURIComponent(ds)}/${tasksRedirect(search, taskId)}`} replace />
}

/** A project always opens on its Dashboard; Content is one click away in the sidebar. */
function ProjectHome() {
  const p = useProject()
  return <Navigate to={p.to('dashboard')} replace />
}


/**
 * TES-540: a signed-out visitor goes to the sign-in page, or to the setup wizard on a server without users, decided
 * once both answers (GET /v1/auth/me and /v1/auth/status) are in. Before, the redirect to /login could come after
 * AuthProvider's redirect to /setup: while the lazy Setup screen loaded (a transition), the old screen re-rendered on
 * the session answer and its <Navigate> sent the visitor to /login. The state is memoized: <Navigate> navigates again
 * whenever its `state` changes identity, on every re-render of a screen that is still on its way out.
 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading, status, statusLoading } = useAuth()
  const loc = useLocation()
  const from = loc.pathname + loc.search
  const state = useMemo(() => ({ from }), [from])
  if (loading || (!me && statusLoading)) return <FullPageLoading />
  if (!me) return status?.needsSetup ? <Navigate to="/setup" replace /> : <Navigate to="/login" replace state={state} />
  // TES-835: past the deadline of a required two-factor authentication, the setup is the only screen (the confirmation
  // link page stays: a person without a password confirms the setup with it).
  if (me.twoFactorPolicy?.state === 'overdue' && !me.seeAs && loc.pathname !== '/step-up') return <TwoFactorRequiredScreen requirement={me.twoFactorPolicy} />
  return <>{children}</>
}

export function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={300}>
          <BrowserRouter basename="/admin">
            <GuardedNavigation>
            <AuthProvider>
              <SeeAsFrame>{/* TES-493: the bar of "See as another user" above every screen */}
              <RouteBoundary>{/* TES-808: a crash in a screen shows a calm state, not a blank Studio */}
              <Routes>
                <Route path="/login" element={page(<Login />)} />
                <Route path="/sign-in/link" element={page(<MagicLinkPage />)} />
                <Route path="/step-up" element={<RequireAuth>{page(<StepUpLinkPage />)}</RequireAuth>} />
                <Route path="/setup" element={page(<Setup />)} />
                <Route path="/accept" element={page(<AcceptInvite />)} />
                <Route path="/forgot" element={page(<ForgotPassword />)} />
                <Route path="/reset" element={page(<ResetPassword />)} />
                <Route path="/confirm-email" element={page(<ConfirmEmail />)} />
                <Route path="/account" element={<RequireAuth>{page(<AccountPage />)}</RequireAuth>} />
                <Route path="/account/:section" element={<RequireAuth>{page(<AccountPage />)}</RequireAuth>} />
                {/* 0.17: one Server admin area for the instance. 0.37 (TES-376): its sections and sub-pages come from
                    screens/instance/nav.ts and are served by /instance/:section/*; only the sections whose panels read
                    a named URL parameter keep a route of their own. */}
                <Route path="/instance" element={<RequireAuth>{page(<AdminPage />)}</RequireAuth>} />
                <Route path="/instance/:section/*" element={<RequireAuth>{page(<AdminPage />)}</RequireAuth>} />
                <Route path="/instance/users/:uid?" element={<RequireAuth>{page(<AdminPage tab="users" />)}</RequireAuth>} />
                <Route path="/instance/analytics/:sub?" element={<RequireAuth>{page(<AdminPage tab="analytics" />)}</RequireAuth>} />
                <Route path="/instance/analytics/:sub/:item" element={<RequireAuth>{page(<AdminPage tab="analytics" />)}</RequireAuth>} />{/* TES-357/358: a request or a query detail page */}
                <Route path="/instance/plugins/:name?" element={<RequireAuth>{page(<AdminPage tab="plugins" />)}</RequireAuth>} />{/* 0.18 (TES-323): plugin catalog and instance switches */}
                <Route path="/instance/activity/:sub?" element={<RequireAuth>{page(<AdminPage tab="activity" />)}</RequireAuth>} />{/* 0.34 (TES-365) */}
                {/* TES-624: the one organization's sections while the server has one (single-organization mode) */}
                <Route path="/instance/organization/:section?" element={<RequireAuth>{page(<AdminPage tab="organization" />)}</RequireAuth>} />
                <Route path="/instance/organization/:section/:sub" element={<RequireAuth>{page(<AdminPage tab="organization" />)}</RequireAuth>} />
                {/* 0.18 (WS-O2): organization settings */}
                {/* TES-416: All organizations and each organization's home (/projects opens the current one's) */}
                <Route path="/organizations" element={<RequireAuth>{page(<AllOrganizationsPage />)}</RequireAuth>} />
                <Route path="/organizations/:oid" element={<RequireAuth>{page(<OrgHomePage />)}</RequireAuth>} />
                <Route path="/organizations/:oid/settings/:section?" element={<RequireAuth>{page(<OrgSettingsPage />)}</RequireAuth>} />
                <Route path="/organizations/:oid/settings/:section/:sub" element={<RequireAuth>{page(<OrgSettingsPage />)}</RequireAuth>} />{/* 0.34: Activity › Archive, Settings */}
                <Route path="/" element={<RequireAuth><Landing /></RequireAuth>} />
                <Route path="/projects" element={<RequireAuth>{page(<ProjectsPage />)}</RequireAuth>} />
                <Route path="/new" element={<RequireAuth>{page(<NewProjectPage />)}</RequireAuth>} />{/* 0.12 WS-B */}
                <Route path="/help/*" element={<RequireAuth><InstanceShell bare>{page(<HelpPage />)}</InstanceShell></RequireAuth>} />
                <Route path="/oauth/consent" element={<RequireAuth>{page(<OAuthConsent />)}</RequireAuth>} />
                <Route path="/p/:pid" element={<RequireAuth><ProjectLayout /></RequireAuth>}>
                  <Route path=":ds" element={<ProjectHome />} />
                  <Route path=":ds/dashboard" element={page(<Dashboard />)} />
                  <Route path=":ds/content/*" element={page(<Desk />)} />
                  <Route path=":ds/media" element={page(<MediaPage />)} />
                  <Route path=":ds/releases/:id?" element={page(<RequireTool id="releases"><ReleasesPage /></RequireTool>)} />{/* TES-010 */}
                  <Route path=":ds/calendar" element={page(<RequireModule module="calendar"><RequireTool id="calendar"><CalendarPage /></RequireTool></RequireModule>)} />{/* TES-501: optional module */}
                  <Route path=":ds/notes" element={page(<RequireModule module="notes"><RequireTool id="notes"><NotesPage /></RequireTool></RequireModule>)} />{/* TES-586: optional module */}
                  <Route path=":ds/notes/:noteId" element={page(<RequireModule module="notes"><RequireTool id="notes"><NotePage /></RequireTool></RequireModule>)} />
                  <Route path=":ds/knowledge" element={page(<RequireModule module="knowledge"><RequireTool id="knowledge"><KnowledgePage /></RequireTool></RequireModule>)} />{/* TES-763: optional module */}
                  <Route path=":ds/discussions" element={page(<RequireModule module="discussions"><RequireTool id="discussions"><DiscussionsPage /></RequireTool></RequireModule>)} />{/* TES-585: optional module */}
                  <Route path=":ds/discussions/:id" element={page(<RequireModule module="discussions"><RequireTool id="discussions"><DiscussionPage /></RequireTool></RequireModule>)} />
                  <Route path=":ds/presentation" element={page(<RequireTool id="presentation"><PresentationPage /></RequireTool>)} />{/* TES-009 */}
                  <Route path=":ds/media/:assetId" element={page(<AssetPage />)} />
                  <Route path=":ds/schema/:type?" element={page(<RequireTool id="schema"><SchemaPage /></RequireTool>)} />
                  <Route path=":ds/settings/:section?/:sub?" element={page(<SettingsPage />)} />
                  <Route path=":ds/settings/:section/:sub/:item" element={page(<SettingsPage />)} />{/* settings/data/datasets/<name> */}
                  <Route path=":ds/analytics/:tab?/:item?" element={page(<RequireModule module="analytics"><RequireTool id="analytics"><ProjectAnalyticsPage /></RequireTool></RequireModule>)} />{/* 0.32 (TES-362): a request id or a query fingerprint */}
                  <Route path=":ds/plugins/:plugin/:tool" element={page(<PluginToolPage />)} />
                  <Route path=":ds/translations/:tab?/:type?" element={page(<RequireTool id="translations"><TranslationsTool /></RequireTool>)} />{/* TES-641: status, jobs, review, glossary, dictionary */}
                  <Route path=":ds/activity/:tab?" element={page(<RequireTool id="activity" note="You can still see a document's activity in its History."><ProjectActivityPage /></RequireTool>)} />{/* 0.34 (TES-365) */}
                  <Route path=":ds/email/:tab?/:item?" element={page(<RequireTool id="email"><ProjectEmailLogPage /></RequireTool>)} />{/* TES-517: the email log and suppressions (were Settings › Email) */}
                  <Route path=":ds/automations/:id?/:tab?" element={page(<RequireModule module="automations"><RequireTool id="automations"><AutomationsPage /></RequireTool></RequireModule>)} />{/* TES-281 */}
                  <Route path=":ds/automations/:id/runs/:runId" element={page(<RequireModule module="automations"><RequireTool id="automations"><AutomationsPage /></RequireTool></RequireModule>)} />{/* 2026-11-16: a run's page */}
                  <Route path=":ds/tasks/:taskId?" element={<TasksRedirect />} />{/* TES-879: Tasks is the Inbox's All tasks tab */}
                  <Route path=":ds/inbox" element={page(<RequireTool id="inbox"><InboxPage /></RequireTool>)} />
                  <Route path=":ds/inbox/tasks/:taskId" element={page(<RequireTool id="inbox"><InboxPage /></RequireTool>)} />{/* an automation task, highlighted in All tasks */}
                  <Route path=":ds/trash" element={page(<RequireTool id="trash"><TrashPage /></RequireTool>)} />{/* 0.40 (TES-387): deleted documents and media */}
                  <Route path=":ds/trash/:id" element={page(<RequireTool id="trash"><TrashDetailPage /></RequireTool>)} />{/* 0.17 (WS-C): agent drafts, tool calls, automation approvals */}
                  <Route path=":ds/query" element={page(<RequireTool id="query"><QueryPlaygroundPage /></RequireTool>)} />
                  <Route path=":ds/submissions/:type?/:id?" element={page(<RequireModule module="forms"><RequireTool id="submissions"><SubmissionsPage /></RequireTool></RequireModule>)} />{/* 0.54: the forms module */}
                  <Route path=":ds/help/*" element={page(<HelpPage inProject />)} />
                  <Route path=":ds/*" element={<NotFoundScreen />} />{/* TES-808: no screen at this address */}
                </Route>
                <Route path="*" element={<RequireAuth><NotFoundScreen /></RequireAuth>} />
              </Routes>
              </RouteBoundary>
              </SeeAsFrame>
              <ConfirmHost />
              <UndoShortcut />{/* TES-787: ⌘Z runs the Undo toast's inverse */}
              <MaintenanceOverlay />{/* TES-441: a server restore runs */}
              <UpdateNotice />{/* TES-775: the updater updates the server */}
            </AuthProvider>
            </GuardedNavigation>
          </BrowserRouter>
          {/* 0.31: 112 px clears the editor footer when it wraps to two rows (a toast covered the publish date and Schedule controls) */}
          <Toaster position="bottom-right" offset={{ bottom: 112, right: 16 }} mobileOffset={{ bottom: 112 }} closeButton />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}

/** The unsaved-changes guard in front of every navigation from code (lib/unsaved-guard.ts). */
function GuardedNavigation({ children }: { children: ReactNode }) {
  const ctx = useContext(NavigationContext)
  const value = useMemo(() => ({ ...ctx, navigator: guardNavigator(ctx.navigator as never) }), [ctx])
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
}

// Project settings: one page per section; a grouped vertical nav from md up, a section picker on phones.
// 0.17: related pages are tabs of one section (settings/<section>/<tab>). TES-517 (A3): twelve sections and nothing
// else in the navigation: no entry per plugin, no Maps (in Media), no Activity (a tab of the Activity page), and Email
// is delivery only (the log is Insights › Email log).
import { Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { named } from '@/lib/lazy'
import { Skeleton } from '@/components/ui/skeleton'
import { SETTINGS, visibleSettings } from '@/lib/nav'
import { grouped, resolve, type NavNode } from '@/lib/nav-tree'
import { ModuleOff } from '@/components/app/ModuleOff'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import type { ModuleName } from '@/lib/types'
import { PageTabsSlot, pageColumn } from '@/components/app/layout'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { HubSearch } from '@/components/app/HubSearch' // TES-779
import { useOutsidePlaces, useSettingsPlaces } from '@/lib/settings-index'
import { useHashTarget } from '@/lib/hash-target'
import * as pluginSettings from '@/lib/plugin-settings' // 2026-11-17 (a hook, not a screen: no lazy import)

// Each section is its own chunk, loaded when it is opened (Settings used to download all of them with the first one).
const GeneralSettings = named(() => import('./General'), 'GeneralSettings')
const DatasetsSettings = named(() => import('./Datasets'), 'DatasetsSettings')
const DataRetentionSettings = named(() => import('./DataRetention'), 'DataRetentionSettings') // TES-517 (B14)
const ProjectApprovals = named(() => import('@/screens/approvals/ApprovalsEditor'), 'ProjectApprovals') // TES-771, TES-890
const DatasetDetail = named(() => import('./DatasetDetail'), 'DatasetDetail')
const MembersSettings = named(() => import('./Members'), 'MembersSettings')
const InvitationsSettings = named(() => import('./Members'), 'InvitationsSettings')
const TwoFactorSettings = named(() => import('./Members'), 'TwoFactorSettings') // TES-881
const TokensSettings = named(() => import('./Tokens'), 'TokensSettings')
const CorsSettings = named(() => import('./Cors'), 'CorsSettings')
const WebhooksSettings = named(() => import('./Webhooks'), 'WebhooksSettings')
const ConnectionsSettings = named(() => import('./Connections'), 'ConnectionsSettings') // TES-628: Settings › API › Connections
const McpServersSettings = named(() => import('./mcp-servers/McpServers'), 'McpServersSettings') // TES-1012: Settings › API › MCP servers
const RolesSettings = named(() => import('../identity/RolesSettings'), 'RolesSettings') // WS-B
const PluginsSettings = named(() => import('@/screens/plugins/PluginsSettings'), 'PluginsSettings') // WS-A
const LanguagesUrlsSettings = named(() => import('@/screens/i18n/LanguagesUrls'), 'LanguagesUrlsSettings') // WS-K: supersedes the WS-C Languages tab
const RedirectsSettings = named(() => import('@/screens/i18n/RedirectsSettings'), 'RedirectsSettings') // WS-K 0.5 (TES-248)
const BackupsSettings = named(() => import('@/screens/dataops/BackupsSettings'), 'BackupsSettings') // WS-E
const SnapshotPage = named(() => import('@/screens/dataops/SnapshotPage'), 'SnapshotPage') // TES-736: one snapshot
const TransferSettings = named(() => import('@/screens/dataops/TransferSettings'), 'TransferSettings') // WS-E
const DeploySettings = named(() => import('@/screens/dataops/DeploySettings'), 'DeploySettings') // WS-E
const StructureSettings = named(() => import('@/screens/structure/StructureSettings'), 'StructureSettings')
const EmailSettingsSection = named(() => import('@/screens/email/EmailPage'), 'EmailSettingsSection') // 0.17: was the sidebar's Email tool
const WebsitesSettings = named(() => import('./Websites'), 'WebsitesSettings') // 0.17: one place to connect a website
const MediaSettingsPage = named(() => import('./MediaSettings'), 'MediaSettingsPage') // QQ
const EmbedsMapsSettings = named(() => import('./MediaSettings'), 'EmbedsMapsSettings') // TES-961
const FeedsSettings = named(() => import('./Feeds'), 'FeedsSettings') // 0.99 (TES-557)
const AiSettings = named(() => import('./AiSettings'), 'AiSettings') // 0.37 (TES-374)
const ChatAppSettings = named(() => import('./ChatApp'), 'ChatAppSettings') // TES-833
const AiPersonas = named(() => import('./AiPersonas'), 'AiPersonas') // TES-777
const FirewallSettings = named(() => import('@/screens/firewall/FirewallSettings'), 'FirewallSettings') // 0.32: its own section (was Settings › Traffic › Firewall)
const ProfilesSettings = named(() => import('./Profiles'), 'ProfilesSettings') // TES-483: Settings › Members › Profiles
const MemberPage = named(() => import('./MemberPage'), 'MemberPage') // 2026-12-04: one member, with the profile
const ClientDetailsProjectSettings = named(() => import('./ClientDetails'), 'ClientDetailsProjectSettings') // TES-700
const PreviewLinksSettings = named(() => import('./PreviewLinks'), 'PreviewLinksSettings') // TES-561
const NotificationsProjectSettings = named(() => import('./Notifications'), 'NotificationsProjectSettings') // the notifications module
const ProjectPluginSettings = named(() => import('@/screens/plugins/ProjectPluginSettings'), 'ProjectPluginSettings') // 2026-11-17: Settings › Modules & plugins

const loading = <div className="space-y-3" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-64" /></div>

// Labels, icons, groups, pages and who has them live in lib/nav.ts; this maps them to screens (test/studio-navigation.test.ts
// fails on a page without one).
const SCREENS: Record<string, (sub?: string, item?: string) => React.ReactElement> = {
  general: () => <GeneralSettings />,
  websites: () => <WebsitesSettings />,
  'languages/languages': () => <LanguagesUrlsSettings />, // WS-K
  'languages/redirects': () => <RedirectsSettings />, // WS-K 0.5 (TES-248)
  structure: () => <StructureSettings />, // WS-A owns the screen
  'media/media': () => <MediaSettingsPage />, // QQ
  'media/embeds': () => <EmbedsMapsSettings />, // TES-961
  'feeds/website': () => <FeedsSettings page="website" />, // the feeds module
  'feeds/custom': () => <FeedsSettings page="custom" />,
  'ai/settings': () => <AiSettings tab="settings" />, // 0.37 (TES-374)
  'ai/personas': () => <AiPersonas />, // TES-777: the assistant's personas
  'ai/instructions': (_sub, item) => <AiSettings tab="instructions" item={item} />, // TES-551 (W-G2); TES-626: …/instructions/prompt is the prompt preview
  'ai/agents': (_sub, item) => <AiSettings tab="agents" item={item} />, // TES-551 (M2): settings/ai/agents/<slug> is one custom agent (new: create one), with its evals
  'ai/usage': () => <AiSettings tab="usage" />, // what AI cost and did: tiles, charts, breakdowns
  'ai/calls': (_sub, item) => <AiSettings tab="calls" item={item} />, // calls, conversations and runs; …/calls/<id> is one of them
  'members/members': (_sub, item) => (item ? <MemberPage key={item} uid={item} from="members" /> : <MembersSettings />), // settings/members/members/<user id>
  'members/invitations': () => <InvitationsSettings />, // TES-825
  'members/roles': () => <RolesSettings />, // WS-C owns the screen
  'members/two-factor': () => <TwoFactorSettings />, // TES-835; TES-881: its own tab, as in Organization settings
  'members/approvals': () => <ProjectApprovals />, // TES-771: who must approve what in All tasks
  'members/profiles': (_sub, item) => (item ? <MemberPage key={item} uid={item} from="profiles" /> : <ProfilesSettings />), // TES-483: settings/members/profiles/<user id>
  'api/tokens': () => <TokensSettings />, // WS-C owns the screen
  'api/connections': () => <ConnectionsSettings />, // TES-628
  'api/mcp-servers': (_sub, item) => <McpServersSettings item={item} />, // TES-1012: settings/api/mcp-servers/<id> is one server (new: make one)
  'api/cors': () => <CorsSettings />,
  'api/webhooks': () => <WebhooksSettings />,
  email: () => <EmailSettingsSection />, // TES-517: delivery only; the log and suppressions are Insights › Email log
  plugins: (sub) => <PluginsSettings name={sub} />, // 0.21 (WS-W): settings/plugins/<name> opens one plugin
  'data/datasets': (_sub, item) => (item ? <DatasetDetail key={item} name={item} /> : <DatasetsSettings />), // settings/data/datasets/<name>: one dataset
  'data/backups': (_sub, item) => (item ? <SnapshotPage key={item} id={item} /> : <BackupsSettings />), // TES-736: settings/data/backups/<snapshot id>?target=<target id>
  'data/transfer': () => <TransferSettings />,
  'data/promote': () => <DeploySettings />,
  retention: () => <DataRetentionSettings />, // TES-517 (B14)
  'client-details': () => <ClientDetailsProjectSettings />, // TES-700: client details
  // The notifications module: settings/notifications/digests/<id> opens a digest.
  'notifications/rules': () => <NotificationsProjectSettings page="rules" />,
  'notifications/channels': () => <NotificationsProjectSettings page="channels" />,
  'notifications/digests': (_sub, item) => <NotificationsProjectSettings page="digests" digestId={item} />,
  'notifications/chat': () => <ChatAppSettings />, // TES-833: the project's chat app
  'notifications/log': () => <NotificationsProjectSettings page="log" />,
  'preview-links/links': () => <PreviewLinksSettings tab="links" />, // TES-561: preview links
  'preview-links/settings': () => <PreviewLinksSettings tab="settings" />,
  firewall: () => <FirewallSettings />,
}

export function SettingsPage() {
  const p = useProject()
  const { section, sub, item } = useParams()
  const navigate = useNavigate()
  // The settings of the plugins that are on in this project (settings/plugin-settings/<plugin>), opened with Configure
  // in Modules & plugins. TES-517 (A3): they have no entries in this navigation; Modules & plugins is the current section.
  const pluginList = pluginSettings.useProjectPluginSettings(p.pid)
  const sections = visibleSettings(p)
  // TES-885: a search over the pages, the settings inside them and the plugins' settings, as ⌘K has them, and what people
  // look for here that is somewhere else. A match inside a page opens it at the setting (#<id>).
  const places = useSettingsPlaces(), outside = useOutsidePlaces()
  useHashTarget()
  // TES-880: the section's tabs go under the <h1> of the tab's page (PageTabsSlot); until that header is there (a
  // page still loading, a page without one) they sit at the top of the column.
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null)
  const [tabsTop, setTabsTop] = useState<HTMLElement | null>(null)
  const pluginPage = section === 'plugin-settings'
  // Not a section of its own: Modules & plugins without a plugin's name.
  if (pluginPage && !sub) return <Navigate to={p.to('settings', 'plugins')} replace />
  const at = pluginPage ? null : resolve(SETTINGS, [section, sub, item].filter((x) => x !== undefined), p)
  // A section or tab of an optional module opened by its URL while the module is off: say so instead of redirecting.
  if (at?.kind === 'off') return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-12"><ModuleOff module={at.module as ModuleName} /></div></div>
  // TES-825: a section this person has no use for is not in their list; its address opens their first section.
  if (at?.kind === 'to') return <Navigate to={p.to('settings', ...at.to)} replace />
  const current = at?.kind === 'page' ? at.node : undefined
  const tab = at?.kind === 'page' ? at.page : undefined
  const currentId = pluginPage ? 'plugins' : current?.id
  // TES-822: the sections grouped by task.
  const groups = grouped(SETTINGS, sections)
  const navClass = (on: boolean) => cn('inline-flex h-8 shrink-0 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
    on ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')
  const link = (t: NavNode<any>) => (
    <Link key={t.id} to={p.to('settings', t.id)} aria-current={t.id === currentId ? (pluginPage ? 'true' : 'page') : undefined} title={t.hint} className={navClass(t.id === currentId)} data-testid={`settings-nav-${t.id}`}>
      <t.icon className="size-4" />{t.label}
    </Link>
  )
  // Item pages: a dataset (settings/data/datasets/<name>), an email, an AI call or a conversation (2026-11-16, detail
  // pages that replaced sheets: they hide the tab strip and link back to their list).
  const detail = !!item && tab?.items === true
  // settings/plugin-settings/<plugin>[/<page>]: one plugin's settings in this project.
  const screen = at?.kind === 'unknown' ? <SectionNotFound back={{ to: p.to('settings'), label: 'Go to Settings' }} />
    : !current ? <ProjectPluginSettings key={sub} name={sub!} page={item} list={pluginList} />
    : SCREENS[tab ? `${current.id}/${tab.id}` : current.id](sub, item)
  const pickerValue = currentId ?? ''
  const tabs = current?.pages && current.pages.length > 1 && !detail ? (
    <div className="-mx-4 overflow-x-auto overflow-y-hidden px-4 [scrollbar-width:none] sm:mx-0 sm:px-0" data-testid="settings-tabs">
      <Tabs value={tab!.id} onValueChange={(v) => navigate(p.to('settings', current.id, v === current.pages![0].id ? undefined : v))}>
        <TabsList aria-label={`${current.label} pages`}>
          {current.pages.map((t) => <TabsTrigger key={t.id} value={t.id} data-testid={`settings-tab-${t.id}`}>{t.label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
    </div>
  ) : null
  return (
    <div className="flex h-full flex-col md:flex-row">
      <nav aria-label="Settings sections" className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r p-3 md:flex" data-settings-nav="">
        <HubSearch places={places} outside={outside} hub={SETTINGS.label} placeholder="Find a setting" label="Find a setting" noun="setting" testId="settings-search" className="mb-3">
          {groups.map((g) => (
            <div key={g.label} className="mb-3 flex flex-col gap-0.5 last:mb-0">
              <h2 className="px-3 pt-1 pb-1 text-xs font-medium text-muted-foreground">{g.label}</h2>
              {g.items.map(link)}
            </div>
          ))}
        </HubSearch>
      </nav>
      {/* Phones: one picker with every section by group. */}
      <div className="shrink-0 border-b px-4 py-2.5 md:hidden">
        <Select value={pickerValue} onValueChange={(v) => navigate(p.to('settings', v))}>
          <SelectTrigger className="w-full" aria-label="Settings section" data-testid="settings-section-picker">
            <span className="flex min-w-0 items-center gap-2 *:data-[slot=select-value]:flex *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2"><span className="text-muted-foreground">Settings</span><span className="text-muted-foreground/60" aria-hidden>/</span><SelectValue /></span>
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-[70svh]">
            {groups.map((g) => (
              <SelectGroup key={g.label}>
                <SelectLabel>{g.label}</SelectLabel>
                {g.items.map((t) => <SelectItem key={t.id} value={t.id}><t.icon />{t.label}</SelectItem>)}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]" /* a short page and a long one keep the same width */>
        <div className={cn('space-y-6 py-6 sm:py-8', pageColumn('narrow'))} data-page-width="narrow">
          <div ref={setTabsTop} className="empty:hidden" />
          <PageTabsSlot.Provider value={tabs ? setTabsSlot : null}>
            <div key={`${current?.id ?? `plugin-settings/${sub}`}/${tab?.id ?? ''}/${detail ? item : ''}`}><Suspense fallback={loading}>{screen}</Suspense></div>
          </PageTabsSlot.Provider>
          {tabs && (tabsSlot ?? tabsTop) && createPortal(tabs, (tabsSlot ?? tabsTop)!)}
        </div>
      </div>
    </div>
  )
}

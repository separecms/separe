// Project settings: one page per section; a grouped vertical nav from md up, a section picker on phones.
// 0.17: related pages are tabs of one section (settings/<section>/<tab>). TES-517 (A3): twelve sections and nothing
// else in the navigation: no entry per plugin, no Maps (in Media), no Activity (a tab of the Activity page), and Email
// is delivery only (the log is Insights › Email log).
import { Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { modKey } from '@/components/app/common'
import { searchSettings, type SettingsHit } from '@/lib/nav-rules' // TES-779
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router'
import { aiActivityRedirect } from '@/lib/detail-pages'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { named } from '@/lib/lazy'
import { Skeleton } from '@/components/ui/skeleton'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, visibleSettings, type SettingsSection } from '@/lib/nav'
import { ModuleOff } from '@/components/app/ModuleOff'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import type { ProjectCtxValue } from '@/lib/project'
import type { ModuleName } from '@/lib/types'
import { PageTabsSlot, READING_WIDTH } from '@/components/app/layout'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SearchField } from '@/components/app/SearchField'
import * as pluginSettings from '@/lib/plugin-settings' // 2026-11-17 (a hook, not a screen: no lazy import)

// Each section is its own chunk, loaded when it is opened (Settings used to download all of them with the first one).
const GeneralSettings = named(() => import('./General'), 'GeneralSettings')
const DatasetsSettings = named(() => import('./Datasets'), 'DatasetsSettings')
const DataRetentionSettings = named(() => import('./DataRetention'), 'DataRetentionSettings') // TES-517 (B14)
const ApprovalRulesSettings = named(() => import('./ApprovalRules'), 'ApprovalRulesSettings') // TES-771
const DatasetDetail = named(() => import('./DatasetDetail'), 'DatasetDetail')
const MembersSettings = named(() => import('./Members'), 'MembersSettings')
const InvitationsSettings = named(() => import('./Members'), 'InvitationsSettings')
const TwoFactorSettings = named(() => import('./Members'), 'TwoFactorSettings') // TES-881
const TokensSettings = named(() => import('./Tokens'), 'TokensSettings')
const CorsSettings = named(() => import('./Cors'), 'CorsSettings')
const WebhooksSettings = named(() => import('./Webhooks'), 'WebhooksSettings')
const ConnectionsSettings = named(() => import('./Connections'), 'ConnectionsSettings') // TES-628: Settings › API › Connections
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
const FeedsSettings = named(() => import('./Feeds'), 'FeedsSettings') // 0.99 (TES-557)
const AiSettings = named(() => import('./AiSettings'), 'AiSettings') // 0.37 (TES-374)
const ChatChannelsSettings = named(() => import('./ChatChannels'), 'ChatChannelsSettings') // TES-833
const AiPersonas = named(() => import('./AiPersonas'), 'AiPersonas') // TES-777
const FirewallSettings = named(() => import('@/screens/firewall/FirewallSettings'), 'FirewallSettings') // 0.32: its own section (was Settings › Traffic › Firewall)
const ProfilesSettings = named(() => import('./Profiles'), 'ProfilesSettings') // TES-483: Settings › Members › Profiles
const MemberPage = named(() => import('./MemberPage'), 'MemberPage') // 2026-12-04: one member, with the profile
const ClientDetailsProjectSettings = named(() => import('./ClientDetails'), 'ClientDetailsProjectSettings') // TES-700
const PreviewLinksSettings = named(() => import('./PreviewLinks'), 'PreviewLinksSettings') // TES-561
const NotificationsProjectSettings = named(() => import('./Notifications'), 'NotificationsProjectSettings') // the notifications module
const DigestsProjectSettings = named(() => import('./Digests'), 'DigestsProjectSettings') // TES-819: the digests module
const ProjectPluginSettings = named(() => import('@/screens/plugins/ProjectPluginSettings'), 'ProjectPluginSettings') // 2026-11-17: Settings › Modules & plugins

const loading = <div className="space-y-3" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-64" /></div>

// Labels, icons, groups, tabs and visibility live in lib/nav.ts (shared with the ⌘K palette); this maps them to screens.
const SCREENS: Record<string, (sub?: string, item?: string) => React.ReactElement> = {
  general: () => <GeneralSettings />,
  websites: () => <WebsitesSettings />,
  'languages/languages': () => <LanguagesUrlsSettings />, // WS-K
  'languages/redirects': () => <RedirectsSettings />, // WS-K 0.5 (TES-248)
  structure: () => <StructureSettings />, // WS-A owns the screen
  media: () => <MediaSettingsPage />, // QQ
  feeds: () => <FeedsSettings />, // 0.99 (TES-557): the feeds module
  'ai/settings': () => <AiSettings tab="settings" />, // 0.37 (TES-374)
  'ai/personas': () => <AiPersonas />, // TES-777: the assistant's personas
  'ai/instructions': (_sub, item) => <AiSettings tab="instructions" item={item} />, // TES-551 (W-G2); TES-626: …/instructions/prompt is the effective prompt
  'ai/agents': (_sub, item) => <AiSettings tab="agents" item={item} />, // TES-551 (M2): settings/ai/agents/<slug> is one custom agent (new: create one), with its evals
  'ai/usage': () => <AiSettings tab="usage" />, // what AI cost and did: tiles, charts, breakdowns
  'ai/calls': (_sub, item) => <AiSettings tab="calls" item={item} />, // calls, conversations and runs; …/calls/<id> is one of them
  'ai/chat': () => <ChatChannelsSettings />, // TES-833: chat app connections (the chat module)
  'members/members': (_sub, item) => (item ? <MemberPage key={item} uid={item} from="members" /> : <MembersSettings />), // settings/members/members/<user id>
  'members/invitations': () => <InvitationsSettings />, // TES-825
  'members/roles': () => <RolesSettings />, // WS-C owns the screen
  'members/two-factor': () => <TwoFactorSettings />, // TES-835; TES-881: its own tab, as in Organization settings
  'members/approvals': () => <ApprovalRulesSettings />, // TES-771: who must approve what in Tasks
  'members/profiles': (_sub, item) => (item ? <MemberPage key={item} uid={item} from="profiles" /> : <ProfilesSettings />), // TES-483: settings/members/profiles/<user id>
  'api/tokens': () => <TokensSettings />, // WS-C owns the screen
  'api/connections': () => <ConnectionsSettings />, // TES-628
  'api/cors': () => <CorsSettings />,
  'api/webhooks': () => <WebhooksSettings />,
  email: () => <EmailSettingsSection />, // TES-517: delivery only; the log and suppressions are Insights › Email log
  plugins: (sub) => <PluginsSettings name={sub} />, // 0.21 (WS-W): settings/plugins/<name> opens one plugin
  'data/datasets': (_sub, item) => (item ? <DatasetDetail key={item} name={item} /> : <DatasetsSettings />), // settings/data/datasets/<name>: one dataset
  'data/backups': (_sub, item) => (item ? <SnapshotPage key={item} id={item} /> : <BackupsSettings />), // TES-736: settings/data/backups/<snapshot id>?target=<target id>
  'data/transfer': () => <TransferSettings />,
  'data/promote': () => <DeploySettings />,
  retention: () => <DataRetentionSettings />, // TES-517 (B14)
  'client-details': () => <ClientDetailsProjectSettings />, // TES-700: the client details module
  notifications: () => <NotificationsProjectSettings />, // the notifications module
  digests: () => <DigestsProjectSettings />, // TES-819: the digests module; settings/digests/<id> opens one
  'preview-links/links': () => <PreviewLinksSettings tab="links" />, // TES-561: the preview links module
  'preview-links/settings': () => <PreviewLinksSettings tab="settings" />,
  firewall: () => <FirewallSettings />,
}

/** Tabs whose third segment is an item page; the detail pages among them hide the tab strip. */
const ITEM_TABS = new Set(['data/datasets', 'data/backups', 'ai/instructions', 'ai/calls', 'ai/agents', 'members/members', 'members/profiles'])
const DETAIL_TABS = new Set(['data/datasets', 'data/backups', 'ai/instructions', 'ai/calls', 'ai/agents', 'members/members', 'members/profiles'])

export function SettingsPage() {
  const p = useProject()
  const { section, sub, item } = useParams()
  const { search } = useLocation()
  const navigate = useNavigate()
  // The settings of the plugins that are on in this project (settings/plugin-settings/<plugin>), opened with Configure
  // in Modules & plugins. TES-517 (A3): they have no entries in this navigation; Modules & plugins is the current section.
  const pluginList = pluginSettings.useProjectPluginSettings(p.pid)
  const sections = visibleSettings(p)
  const [settingsQuery, setSettingsQuery] = useState('')
  // TES-880: the section's tabs go under the <h1> of the tab's page (PageTabsSlot); until that header is there (a
  // page still loading, a page without one) they sit at the top of the column.
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null)
  const [tabsTop, setTabsTop] = useState<HTMLElement | null>(null)
  const pluginPage = section === 'plugin-settings'
  const current = pluginPage ? undefined : sections.find((t) => t.id === section)
  const currentId = pluginPage ? 'plugins' : current?.id
  // A section or tab of an optional module opened by its URL while the module is off: say so instead of redirecting.
  const offModule = moduleOffAt(p, section, sub)
  if (offModule) return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-12"><ModuleOff module={offModule} /></div></div>
  // TES-809: a section that does not exist says so in the settings layout; one this person may not open goes to General.
  const unknown = !!section && !pluginPage && !SETTINGS_SECTIONS.some((t) => t.id === section)
  // TES-825: a section this person has no use for is not in their list; its address opens their first section.
  if (!current && !(pluginPage && sub) && !unknown) return <Navigate to={p.to('settings', pluginPage && sections.some((t) => t.id === 'plugins') ? 'plugins' : sections[0]?.id ?? 'members')} replace />
  // The former Settings › AI › Activity: its report is Usage, its lists and their pages are Calls (lib/detail-pages).
  // Without the Usage tab (no analytics:read) the report's address opens Calls.
  if (current?.id === 'ai' && sub === 'activity') {
    const to = aiActivityRedirect(p.to('settings', 'ai'), item ?? '', search)
    return <Navigate to={current.tabs?.some((t) => t.id === 'usage') ? to : to.replace('/ai/usage', '/ai/calls')} replace />
  }
  const tab = current?.tabs?.find((t) => t.id === sub) ?? current?.tabs?.[0]
  if (current?.tabs && sub && tab?.id !== sub) return <Navigate to={p.to('settings', current.id)} replace />
  // TES-779, TES-822: the sections grouped by task, with a search over sections, their hints and tabs.
  const groups = SETTINGS_GROUPS.map((g) => ({ label: g as string, items: sections.filter((t) => t.group === g) })).filter((g) => g.items.length)
  const navClass = (on: boolean) => cn('inline-flex h-8 shrink-0 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
    on ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')
  const link = (t: SettingsSection) => (
    <Link key={t.id} to={p.to('settings', t.id)} aria-current={t.id === currentId ? (pluginPage ? 'true' : 'page') : undefined} title={t.hint} className={navClass(t.id === currentId)} data-testid={`settings-nav-${t.id}`}>
      <t.icon className="size-4" />{t.label}
    </Link>
  )
  // Item pages: a dataset (settings/data/datasets/<name>), an email, an AI call or a conversation (2026-11-16, detail
  // pages that replaced sheets: they hide the tab strip and link back to their list). Elsewhere an extra segment goes to the tab.
  const tabKey = current ? `${current.id}/${tab?.id ?? ''}` : ''
  if (current && item && !ITEM_TABS.has(tabKey)) return <Navigate to={p.to('settings', current.id, sub)} replace />
  const detail = !!item && DETAIL_TABS.has(tabKey)
  // settings/plugin-settings/<plugin>[/<page>]: one plugin's settings in this project.
  const screen = unknown ? <SectionNotFound back={{ to: p.to('settings'), label: 'Go to Settings' }} />
    : !current ? <ProjectPluginSettings key={sub} name={sub!} page={item} list={pluginList} />
    : SCREENS[tab ? `${current.id}/${tab.id}` : current.id](sub, item)
  const pickerValue = currentId ?? ''
  const tabs = current?.tabs && current.tabs.length > 1 && !detail ? (
    <div className="-mx-4 overflow-x-auto overflow-y-hidden px-4 [scrollbar-width:none] sm:mx-0 sm:px-0" data-testid="settings-tabs">
      <Tabs value={tab!.id} onValueChange={(v) => navigate(p.to('settings', current.id, v === current.tabs![0].id ? undefined : v))}>
        <TabsList aria-label={`${current.label} pages`}>
          {current.tabs.map((t) => <TabsTrigger key={t.id} value={t.id} data-testid={`settings-tab-${t.id}`}>{t.label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
    </div>
  ) : null
  return (
    <div className="flex h-full flex-col md:flex-row">
      <nav aria-label="Settings sections" className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r p-3 md:flex" data-settings-nav="">
        <SettingsSearch sections={sections} query={settingsQuery} setQuery={setSettingsQuery} navClass={navClass} />
        {!settingsQuery.trim() && groups.map((g) => (
          <div key={g.label} className="mb-3 flex flex-col gap-0.5 last:mb-0">
            <h2 className="px-3 pt-1 pb-1 text-xs font-medium text-muted-foreground">{g.label}</h2>
            {g.items.map(link)}
          </div>
        ))}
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
        <div className={cn('mx-auto space-y-6 px-4 py-6 sm:px-6 sm:py-8', READING_WIDTH)} data-page-width="narrow">
          <div ref={setTabsTop} className="empty:hidden" />
          <PageTabsSlot.Provider value={tabs ? setTabsSlot : null}>
            <div key={`${current?.id ?? `plugin-settings/${sub}`}/${tab?.id ?? ''}/${item ?? ''}`}><Suspense fallback={loading}>{screen}</Suspense></div>
          </PageTabsSlot.Provider>
          {tabs && (tabsSlot ?? tabsTop) && createPortal(tabs, (tabsSlot ?? tabsTop)!)}
        </div>
      </div>
    </div>
  )
}

/**
 * TES-779: find a settings page by its words: the sections' labels and hints and their tabs ("webhooks"
 * finds API › Webhooks). The matches replace the groups while there is a query; Enter opens the first, Escape clears.
 */
function SettingsSearch({ sections, query, setQuery, navClass }: { sections: SettingsSection[]; query: string; setQuery: (q: string) => void; navClass: (on: boolean) => string }) {
  const p = useProject()
  const navigate = useNavigate()
  const hits = searchSettings(sections, query)
  const to = (h: SettingsHit) => p.to('settings', h.id, h.tab && h.tab.id !== sections.find((s) => s.id === h.id)?.tabs?.[0]?.id ? h.tab.id : undefined)
  return (
    <div className="mb-3 flex flex-col gap-0.5" role="search">
      <SearchField type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a setting" aria-label="Find a setting" inputClassName="h-8 text-sm" data-testid="settings-search"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) { navigate(to(hits[0])); setQuery('') }
            if (e.key === 'Escape' && query) { e.preventDefault(); setQuery('') }
          }} className="mb-1" />
      {query.trim() && (hits.length
        ? <ul aria-label="Matching settings" className="flex flex-col gap-0.5" data-testid="settings-search-results">
            {hits.map((h) => (
              <li key={`${h.id}/${h.tab?.id ?? ''}`}>
                <Link to={to(h)} onClick={() => setQuery('')} className={cn(navClass(false), 'w-full')}>
                  {h.tab ? <span className="min-w-0 truncate"><span className="text-muted-foreground">{h.label} › </span>{h.tab.label}</span> : <span className="min-w-0 truncate">{h.label}</span>}
                </Link>
              </li>
            ))}
          </ul>
        : <p className="px-3 py-2 text-sm text-muted-foreground">No setting matches “{query.trim()}”. Try {modKey}K for content and tools.</p>)}
    </div>
  )
}

/** The module that hides settings/<section>/<sub>, when it is off (a section's or a tab's own module). */
function moduleOffAt(p: ProjectCtxValue, section?: string, sub?: string): ModuleName | null {
  const sec = SETTINGS_SECTIONS.find((s) => s.id === section)
  if (sec?.module && !p.moduleOn(sec.module)) return sec.module
  const tab = sec?.tabs?.find((t) => t.id === sub)
  return tab?.module && !p.moduleOn(tab.module) ? tab.module : null
}

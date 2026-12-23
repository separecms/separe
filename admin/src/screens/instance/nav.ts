// Server admin as one tree (lib/nav-tree.ts): the sidebar and its search (AdminNav.tsx), the navigation sheet on phones, the
// page itself (AdminPage.tsx), ⌘K and the assistant's location read it (TES-376, TES-882). Groups → places
// (/instance/<place>) → their pages (/instance/<place>/<page>).
//
// Adding a place: an entry here and its panel in PANELS of AdminPage.tsx. Adding a page to one: an entry in `pages`; the
// route /instance/:section/* serves it already, and the place's panel reads the segment with useAdminSub(). With `menu`
// the sidebar lists the pages, without it the panel draws them as tabs. Panels that use the rest of the path for their own
// pages (users/<id>, plugins/<name>, analytics/<tab>) declare none.
//
// TES-624 (single-organization mode): while the server has one organization, its own sections (General, Projects, Usage,
// Members, Roles, Two-factor) are a group of their own, Organization, at /instance/organization/<section>
// (AdminOrganization.tsx). They come from ORGANIZATION (lib/organizations.ts) and go away when a second organization
// exists. TES-881: a section the server has too (`server` there) is part of that page.
import { useMemo } from 'react'
import { useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, BellRing, Blocks, Bot, Hand, BrickWallShield, Building2, ChartNoAxesCombined, CircleArrowUp, Database, DatabaseBackup, Fingerprint, Globe, HeartPulse, History, KeyRound, LogIn, Mail, MailSearch, MapPinCheck, UsersRound, Trash2 } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useInstanceModules } from '@/lib/modules'
import { ORGANIZATION, orgAccess, orgApi, orgEnv, orgKeys, orgModuleOn, useOrganizations, useSingleOrganization, type OrgSectionId } from '@/lib/organizations'
import { destinations, visible, type NavEnv, type NavNode, type NavTree } from '@/lib/nav-tree'

export type AdminSection = 'allowed-addresses' | 'users' | 'organizations' | 'deleted-projects' | 'activity' | 'health' | 'database' | 'analytics' | 'messages' | 'site' | 'updates' | 'modules' | 'plugins' | 'firewall' | 'traffic' | 'sign-in' | 'tokens' | 'approvals' | 'client-details' | 'email' | 'ai' | 'backups' | 'notifications'

/** What decides whether a page shows: the server's modules, and whether it has organizations. Everyone here is an instance admin. */
export interface ServerEnv extends NavEnv { organizations: boolean }
export const serverEnv = (e: { organizations: boolean; moduleOn: (m: string) => boolean }): ServerEnv => ({ ...e, can: () => true })

/** TES-624: an organization section in Server admin. */
export type AdminOrgItemId = `organization-${OrgSectionId}`
export interface ServerNode extends NavNode<ServerEnv> { id: AdminSection | AdminOrgItemId }

export const SERVER_ADMIN: NavTree<ServerEnv, ServerNode> = {
  label: 'Server admin',
  groups: [
    { id: 'people', label: 'People' },
    { id: 'organization', label: 'Organization' }, // TES-624: with one organization only (organizationNodes)
    { id: 'monitoring', label: 'Monitoring' },
    { id: 'platform', label: 'Platform' },
    { id: 'security', label: 'Security' },
    { id: 'services', label: 'Services' },
  ],
  nodes: [
    { id: 'users', label: 'Users', icon: UsersRound, group: 'people', hint: 'Everyone with an account on this server', keywords: 'people accounts invite', wide: true },
    { id: 'organizations', label: 'Organizations', icon: Building2, group: 'people', hint: 'Organizations, their quotas and suspension', keywords: 'org team company', when: (e) => e.organizations, wide: true }, // 0.18 (WS-O2)
    { id: 'activity', label: 'Activity', icon: History, group: 'monitoring', hint: 'Everything that happened on this server', keywords: 'audit log events', wide: true }, // 0.34 (TES-365)
    { id: 'health', label: 'Health', icon: HeartPulse, group: 'monitoring', hint: 'Configuration, storage, email, disk and backup checks', keywords: 'status diagnostics doctor', wide: true }, // the instance dashboard: the screen's width
    // 2026-11-16: database statistics. TES-460: maintenance. TES-642: sizes by table on the overview, no table browser.
    // TES-825: the stored files (TES-587, Storage before) are its third page.
    { id: 'database', label: 'Database & storage', icon: Database, group: 'monitoring', hint: 'Engine, files, sizes by area and by table, maintenance, and the stored files of every project', keywords: 'sqlite postgres tables size storage rows indexes vacuum optimize files disk s3 bucket quota usage attachments uploads orphans', menu: true, pages: [
      { id: 'overview', label: 'Overview', hint: 'Engine and version, sizes by area and by table, files, health facts and quick links', keywords: 'size engine version files wal migrations integrity tables rows indexes' },
      // TES-460 (0.79)
      { id: 'maintenance', label: 'Maintenance', hint: 'Optimize, integrity check, vacuum and rebuild indexes, one action at a time', keywords: 'vacuum optimize analyze integrity check reindex amcheck' },
      { id: 'files', label: 'Stored files', hint: 'Stored files by project and source: the media library, comment attachments, form uploads, private files', keywords: 'storage files disk s3 bucket quota usage attachments uploads orphans media' },
    ] },
    { id: 'analytics', label: 'Analytics', icon: ChartNoAxesCombined, group: 'monitoring', hint: 'API traffic of every project on this server', keywords: 'traffic requests usage', module: 'analytics', wide: true },
    { id: 'messages', label: 'Message log', icon: MailSearch, group: 'monitoring', hint: 'Every email and channel message of the server, its organizations and projects: what failed, where and why', keywords: 'email emails mail notifications sent failed bounced delivery deliveries slack webhook sms log account', wide: true }, // TES-941
    // TES-396. TES-825: Search engines (TES-765) and Address search (TES-655) are parts of the page.
    { id: 'site', label: 'Site address', icon: Globe, group: 'platform', hint: 'The address of this server: its domain and certificate, what search engines may index, the address search of map fields and the token of social embeds', keywords: 'domain url https certificate dns ip seo robots noindex geocode geocoder nominatim meta instagram facebook', parts: [
      { id: 'search-engines', label: 'Search engines', hint: 'The administration is never indexed; choose whether images and share cards may appear in search', keywords: 'seo search crawlers index noindex robots robots.txt crawl x-robots-tag privacy' },
      { id: 'address-search', label: 'Address search', hint: 'The geocoder map fields use to find coordinates for an address', keywords: 'map geocode geocoder nominatim openstreetmap address location geopoint' },
      { id: 'social-embeds', label: 'Social embeds', hint: 'The Meta app token for Instagram and Facebook posts in every project without its own', keywords: 'embed meta instagram facebook token oembed' }, // TES-971
    ] },
    { id: 'updates', label: 'Updates', icon: CircleArrowUp, group: 'platform', hint: 'New Separe releases and how to upgrade', keywords: 'upgrade version release' }, // TES-355
    // TES-517 (A4): one page for modules and plugins; a plugin's page (plugins/<name>) and its settings
    // (plugin-settings/<name>) belong to it.
    { id: 'modules', label: 'Modules & plugins', icon: Blocks, group: 'platform', hint: 'Turn parts of Separe on or off (AI, forms, automations, analytics…), and install, switch and configure plugins', keywords: 'features ai forms submissions automations analytics firewall translation extensions install plugin settings configure', wide: true, also: ['plugins', 'plugin-settings'] },
    { id: 'deleted-projects', label: 'Deleted projects', icon: Trash2, group: 'platform', hint: 'Projects that were deleted: restore one or delete it for good, and how long they are kept', keywords: 'trash bin recycle restore undelete recover website project space', wide: true }, // TES-925
    // TES-767: the security log. TES-825: one page with two tabs: Traffic (the firewall module) and Sign-ins (core), so the
    // item shows while the firewall is off too (Sign-ins only).
    { id: 'traffic', label: 'Live traffic', icon: Activity, group: 'security', hint: 'Firewall decisions, probes, refused requests and bans as they happen, and every sign-in attempt; block a client', keywords: 'live requests firewall block ban ip address probes bots attack scanner security log sign-ins login attempts failed password brute force unknown account lockout two-factor audit', wide: true, pages: [
      { id: 'requests', label: 'Traffic', hint: 'Firewall decisions, probes of secret paths, refused requests and bans as they happen', keywords: 'requests firewall block ban probes bots' },
      { id: 'sign-ins', label: 'Sign-ins', hint: 'Every sign-in attempt: who, from where, with what, and how it ended', keywords: 'login attempts failed password brute force unknown account lockout two-factor' },
    ] },
    { id: 'firewall', label: 'Firewall', icon: BrickWallShield, group: 'security', hint: 'Rules for every request this server receives', keywords: 'block rate limit crawlers bots', module: 'firewall' },
    // TES-537. TES-825: Sessions (TES-429) is part of the page.
    { id: 'sign-in', label: 'Sign-in methods', icon: LogIn, group: 'security', hint: 'How people sign in (email and password, magic link) and how long they stay signed in', keywords: 'login password magic link passwordless email link authentication providers sessions timeout logout sign out remember me idle inactivity', parts: [
      { id: 'sessions', label: 'Sessions', hint: 'How long people stay signed in: idle timeout, Remember me, maximum', keywords: 'timeout logout sign out remember me idle inactivity step-up confirm' },
    ] },
    { id: 'allowed-addresses', label: 'Allowed addresses', icon: MapPinCheck, group: 'security', hint: 'Let people use this server only from chosen IP addresses, such as your office or VPN', keywords: 'ip address allowlist whitelist restrict limit access office vpn network range cidr lock out' }, // TES-993
    // TES-475. TES-881: "API" at every level (a project's Settings › API, an organization's API).
    { id: 'tokens', label: 'API', icon: KeyRound, group: 'security', hint: 'Instance tokens: service credentials that read every project or the server\'s operations', keywords: 'instance token tokens tsi service credential api key monitoring read ops' },
    { id: 'approvals', label: 'Approvals', icon: Hand, group: 'security', hint: 'Rules for the whole server: who must approve what, how many people, and which calls of agents wait', keywords: 'approve approval rules agent request held call wait policy two approvers four eyes' }, // TES-890
    { id: 'client-details', label: 'Client details', icon: Fingerprint, group: 'security', hint: 'Browser, system, device, country and a shortened or hashed IP of submissions, activity, sessions and token use', keywords: 'privacy gdpr ip address country geoip device browser user agent screen retention' }, // TES-700; TES-888: the areas (forms, security) are its switches
    { id: 'notifications', label: 'Notifications', icon: BellRing, group: 'services', hint: 'Send chosen activity of the whole server to a team chat, email addresses or phones, as it happens or as a scheduled digest', keywords: 'alerts google chat slack teams discord webhook sms', module: 'notifications', pages: [
      { id: 'rules', label: 'Rules', hint: 'Which activity goes to which channel', keywords: 'alerts activity template quiet hours' },
      { id: 'channels', label: 'Channels', hint: 'Where rules and digests send: a team chat, any URL, email addresses or phones', keywords: 'google chat slack teams discord webhook email sms twilio vonage' },
      { id: 'digests', label: 'Digests', hint: 'Scheduled emails about this server for its instance admins: health, backups, disk, updates', keywords: 'digest weekly report summary email schedule pause health backups disk updates', items: 'sheet' }, // TES-819
      { id: 'log', label: 'Delivery log', hint: 'Every message to a channel, with its attempts and the answer', keywords: 'deliveries failed retry' },
    ] },
    { id: 'email', label: 'Email', icon: Mail, group: 'services', hint: 'How the server sends email, and whether organizations may use their own transport', keywords: 'smtp transport mail organizations' },
    { id: 'ai', label: 'AI', icon: Bot, group: 'services', hint: 'The language models this server uses and who may use them', keywords: 'llm model provider assistant', module: 'ai', menu: true, pages: [ // 0.21 (WS-W); 0.37 (TES-374): sub-pages
      { id: 'providers', label: 'Connections', hint: 'Providers, keys, the main model and its fallbacks', keywords: 'llm key anthropic openai openrouter fallback' },
      { id: 'projects', label: 'Projects', hint: 'Which projects may use the server\'s models, its own models, budget per day, week or month, and log retention', keywords: 'budget enable models governance' },
      { id: 'instructions', label: 'Instructions', hint: 'Instructions every project on this server follows: tone, legal lines, binding policy', keywords: 'instructions policy lock rules prompt house rules guidance' }, // TES-551 (W-G2)
      { id: 'personas', label: 'Personas', hint: 'How the assistant answers: Separe, Short, Detailed, Technical and your own', keywords: 'persona voice style tone short detailed technical answer as' }, // TES-777
      { id: 'agents', label: 'Agents', hint: 'Pause every custom agent on the server at once', keywords: 'kill switch pause resume stop custom agents runs emergency' }, // TES-823
      // The usage (numbers and charts) and the calls (the AI log and the assistant's conversations), each a page.
      { id: 'usage', label: 'Usage', hint: 'Cost, calls, tokens and latency over time, by model, feature, person or agent, and project', keywords: 'usage cost spend tokens charts budget latency cache trends activity', wide: true },
      { id: 'calls', label: 'Calls', hint: 'Every AI call with its prompt and response, and the assistant conversations of every project', keywords: 'log calls audit prompt response conversations assistant chat transcript errors slow expensive activity', wide: true },
    ] },
    // TES-430: server backups and the hub for every project's backups.
    { id: 'backups', label: 'Backups', icon: DatabaseBackup, group: 'services', hint: 'Backups of the whole server and of every project', keywords: 'backup restore archive snapshot disaster recovery', menu: true, pages: [
      { id: 'server', label: 'Server', hint: 'Back up now, the archives, verify, download and how to restore', keywords: 'archive download verify restore' },
      { id: 'projects', label: 'Projects', hint: 'Every project\'s backups at a glance; turn them off per project', keywords: 'snapshots schedules organizations', wide: true },
      { id: 'history', label: 'History', hint: 'Every backup on the server, with errors', keywords: 'timeline log failures', wide: true },
      { id: 'space', label: 'Space', hint: 'Sizes per target and project, the backup disk and the next prune', keywords: 'usage disk size storage', wide: true },
      { id: 'settings', label: 'Settings', hint: 'Schedule, retention, media, compression, encryption and targets', keywords: 'schedule retention encryption passphrase s3 rclone targets compression' },
    ] },
  ],
}

/**
 * TES-624: the Organization group, while the server has one organization (the superadmin sees every section). TES-871: a
 * section of a module (Notifications) only while the module is on for the organization. TES-881: only the
 * organization's own sections; one the server has too (API, Email, AI…) is part of that page.
 */
export const organizationNodes = (name: string, moduleOn: (m: string) => boolean): ServerNode[] => visible(ORGANIZATION, orgEnv(orgAccess(null, true), moduleOn)).filter((s) => !s.server).map((s) => ({
  id: `organization-${s.id}` as AdminOrgItemId, path: ['organization', s.id], group: 'organization', within: 'Organization',
  label: s.adminLabel ?? s.label, icon: s.icon, hint: `${s.hint} (${name})`, keywords: `organization ${name} ${s.id}`,
}))
/** Server admin with the organization's sections in it. */
export const withOrganization = (nodes: ServerNode[]): typeof SERVER_ADMIN => ({ ...SERVER_ADMIN, nodes: SERVER_ADMIN.groups.flatMap((g) => [...SERVER_ADMIN.nodes, ...nodes].filter((n) => n.group === g.id)) })

/** /instance/<item>[/<sub>] */
export const adminHref = (item: string, sub?: string) => `/instance/${item}${sub ? `/${sub}` : ''}`

/**
 * Server admin for this person: nothing unless they are an instance admin. `tree` has the one organization's sections
 * in it, `nodes` are the pages this server shows. `modulesLoading`, `orgsLoading`: while the modules or the organizations are still
 * unknown (a page opened by its URL waits for them instead of redirecting).
 */
export function useAdminNav(enabled = true) {
  const { me } = useAuth()
  const admin = enabled && !!me?.user.isInstanceAdmin
  const modules = useInstanceModules(admin)
  const orgs = useOrganizations()
  const single = useSingleOrganization() // TES-624
  const list = modules.data?.modules
  const one = admin && single.single ? single.org : undefined
  // TES-871: what the organization switched off for itself (the same answer its page reads, AdminOrganization.tsx).
  const orgQ = useQuery({ queryKey: orgKeys.detail(one?.id ?? ''), queryFn: () => orgApi.get(one!.id), enabled: !!one })
  const orgSettings = orgQ.data?.organization.settings
  const { tree, env, nodes } = useMemo(() => {
    const moduleOn = (m: string) => !!list?.find((x) => x.name === m)?.enabled
    const env = serverEnv({ organizations: orgs.supported, moduleOn })
    const tree = one ? withOrganization(organizationNodes(one.name, orgModuleOn(orgSettings, moduleOn))) : SERVER_ADMIN
    return { tree, env, nodes: admin ? visible(tree, env) : [] }
  }, [admin, orgs.supported, list, one?.id, one?.name, orgSettings])
  return { admin, tree, env, nodes, modulesReady: !!modules.data, modulesLoading: modules.isLoading, orgsLoading: orgs.isLoading, organization: one }
}

/** One place to go, for the ⌘K palette and the sidebar's search; `keywords` are the place's own (without the hub's name). */
export const adminDestinations = (nodes: ServerNode[]) => destinations(SERVER_ADMIN, nodes).map((d) => ({
  key: d.key, page: !!d.page, label: d.label, trail: d.trail, icon: d.node.icon, hint: d.hint, to: `/instance/${d.path.join('/')}${d.hash ? `#${d.hash}` : ''}`,
  keywords: d.page ? `${d.node.id} ${d.node.label} ${d.page.id} ${d.page.keywords ?? ''}` : `${d.node.id} ${d.node.keywords ?? ''}`,
}))

/** The segments of the current Server admin address (/instance/<section>/<sub>/…). */
export function useAdminSegments(): string[] {
  const [, root, ...rest] = useLocation().pathname.split('/')
  return root === 'instance' ? rest.filter(Boolean) : []
}

/** The sub-page segment of the current address, for an item's panel (undefined: the item's default page). */
export const useAdminSub = (): string | undefined => useAdminSegments()[1]

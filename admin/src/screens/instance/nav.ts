// 0.37 (TES-376): one registry for the Server admin area. The sidebar (AdminNav.tsx), the navigation sheet on phones, the page
// itself (AdminPage.tsx) and both ⌘K palettes read it, so a destination added here is reachable by mouse, keyboard and
// search at once. Groups → items (/instance/<item>) → optional sub-items (/instance/<item>/<sub>).
//
// Adding a sub-item is one entry: `subs: [{ id: 'providers', label: 'Providers', hint: '…' }]` on the item. The route
// /instance/:section/* already serves it; the item's panel reads the segment with useAdminSub() and renders that page.
// The first sub-item is the item's default page (/instance/<item> shows it). Panels that use the rest of the path for
// their own pages (users/<id>, plugins/<name>, analytics/<tab>) declare no sub-items.
//
// TES-624 (single-organization mode): while the server has one organization, its own sections (General, Projects, Usage,
// Members, Roles, Two-factor) are a group of their own, Organization, at /instance/organization/<section>
// (AdminOrganization.tsx). They come from ORG_SECTIONS (lib/organizations.ts), not from this registry, and go away when a
// second organization exists. TES-881: a section the server has too (ORG_SECTIONS `server`) is part of that page.
import { useMemo } from 'react'
import { useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, BellRing, Blocks, Bot, Hand, BrickWallShield, Building2, ChartNoAxesCombined, CircleArrowUp, Database, DatabaseBackup, Fingerprint, Globe, HeartPulse, History, KeyRound, LogIn, Mail, Newspaper, UsersRound, type LucideIcon, Trash2 } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useInstanceModules } from '@/lib/modules'
import { adminOrgPath, orgAccess, orgApi, orgKeys, orgModuleOn, useOrganizations, useSingleOrganization, visibleOrgSections, type OrgSectionId } from '@/lib/organizations'
import type { ModuleName } from '@/lib/types'

export type AdminSection = 'users' | 'organizations' | 'deleted-projects' | 'activity' | 'health' | 'database' | 'analytics' | 'site' | 'updates' | 'modules' | 'plugins' | 'firewall' | 'traffic' | 'sign-in' | 'tokens' | 'approvals' | 'client-details' | 'email' | 'ai' | 'backups' | 'notifications' | 'digests'

/**
 * TES-825: pages that became part of another one. Their old addresses (/instance/<old>[/…]) redirect to the new place;
 * a `#section` scrolls to the part of the page (AdminSections.tsx).
 */
export const ADMIN_MOVED: Record<string, string> = {
  storage: '/instance/database/files',
  sessions: '/instance/sign-in#sessions',
  'search-engines': '/instance/site#search-engines',
  geocode: '/instance/site#address-search',
  'sign-ins': '/instance/traffic/sign-ins',
}

/** A nested page of an item: /instance/<item>/<id>. */
export interface AdminNavSub {
  id: string
  label: string
  /** One line for the palette. */
  hint?: string
  /** Extra words the palette matches. */
  keywords?: string
  /** Optional module the page belongs to: hidden while it is off. */
  module?: ModuleName
  /** A wider page than its item's (charts, call tables). */
  wide?: boolean
}

/** TES-624: an organization section in Server admin. */
export type AdminOrgItemId = `organization-${OrgSectionId}`

export interface AdminNavItem {
  id: AdminSection | AdminOrgItemId
  label: string
  icon: LucideIcon
  /** One line for the palette and tooltips. */
  hint: string
  keywords?: string
  /** Needs a server with organizations. */
  organizations?: boolean
  /** Optional module: hidden while it is off; opened by its URL, the page says the module is off. */
  module?: ModuleName
  /** TES-880 (layout.tsx): a page of many things (a list, a table, a log, charts) and its items' pages take the full
   * width (PAGE_WIDTH); a page of forms stays READING_WIDTH, from the same left edge. */
  wide?: boolean
  /** Other first segments of /instance/<segment> that belong to this item (it is the current one there). */
  also?: string[]
  subs?: AdminNavSub[]
  /** TES-825: parts of the page the palette finds on their own (/instance/<item>#<id>); not in the sidebar. */
  sections?: AdminNavSub[]
  /** TES-825: tabs of the page (/instance/<item>/<id>); the palette finds them, the page draws them, the sidebar does not. */
  tabs?: AdminNavSub[]
  /** TES-624: an organization section: its page (instead of /instance/<id>) and its section id. */
  to?: string
  orgSection?: OrgSectionId
}

export interface AdminNavGroup { id: string; label: string; items: AdminNavItem[] }

export const ADMIN_NAV: AdminNavGroup[] = [
  { id: 'people', label: 'People', items: [
    { id: 'users', label: 'Users', icon: UsersRound, hint: 'Everyone with an account on this server', keywords: 'people accounts invite', wide: true },
    { id: 'organizations', label: 'Organizations', icon: Building2, hint: 'Organizations, their quotas and suspension', keywords: 'org team company', organizations: true, wide: true }, // 0.18 (WS-O2)
  ] },
  { id: 'monitoring', label: 'Monitoring', items: [
    { id: 'activity', label: 'Activity', icon: History, hint: 'Everything that happened on this server', keywords: 'audit log events', wide: true }, // 0.34 (TES-365)
    { id: 'health', label: 'Health', icon: HeartPulse, hint: 'Configuration, storage, email, disk and backup checks', keywords: 'status diagnostics doctor', wide: true }, // the instance dashboard: the screen's width
    // 2026-11-16: database statistics. TES-460: maintenance. TES-642: sizes by table on the overview, no table browser.
    // TES-825: the stored files (TES-587, Storage before) are its third page.
    { id: 'database', label: 'Database & storage', icon: Database, hint: 'Engine, files, sizes by area and by table, maintenance, and the stored files of every project', keywords: 'sqlite postgres tables size storage rows indexes vacuum optimize files disk s3 bucket quota usage attachments uploads orphans', subs: [
      { id: 'overview', label: 'Overview', hint: 'Engine and version, sizes by area and by table, files, health facts and quick links', keywords: 'size engine version files wal migrations integrity tables rows indexes' },
      // TES-460 (0.79)
      { id: 'maintenance', label: 'Maintenance', hint: 'Optimize, integrity check, vacuum and rebuild indexes, one action at a time', keywords: 'vacuum optimize analyze integrity check reindex amcheck' },
      { id: 'files', label: 'Stored files', hint: 'Stored files by project and source: the media library, comment attachments, form uploads, private files', keywords: 'storage files disk s3 bucket quota usage attachments uploads orphans media' },
    ] },
    { id: 'analytics', label: 'Analytics', icon: ChartNoAxesCombined, hint: 'API traffic of every project on this server', keywords: 'traffic requests usage', module: 'analytics', wide: true },
  ] },
  { id: 'platform', label: 'Platform', items: [
    // TES-396. TES-825: Search engines (TES-765) and Address search (TES-655) are parts of the page.
    { id: 'site', label: 'Site address', icon: Globe, hint: 'The address of this server: its domain and certificate, what search engines may index, and the address search of map fields', keywords: 'domain url https certificate dns ip seo robots noindex geocode geocoder nominatim', sections: [
      { id: 'search-engines', label: 'Search engines', hint: 'The administration is never indexed; choose whether images and share cards may appear in search', keywords: 'seo search crawlers index noindex robots robots.txt crawl x-robots-tag privacy' },
      { id: 'address-search', label: 'Address search', hint: 'The geocoder map fields use to find coordinates for an address', keywords: 'map geocode geocoder nominatim openstreetmap address location geopoint' },
    ] },
    { id: 'updates', label: 'Updates', icon: CircleArrowUp, hint: 'New Separe releases and how to upgrade', keywords: 'upgrade version release' }, // TES-355
    // TES-517 (A4): one page for modules and plugins; a plugin's page (plugins/<name>) and its settings
    // (plugin-settings/<name>) belong to it.
    { id: 'modules', label: 'Modules & plugins', icon: Blocks, hint: 'Turn parts of Separe on or off (AI, forms, automations, analytics…), and install, switch and configure plugins', keywords: 'features ai forms submissions automations analytics firewall translation extensions install plugin settings configure', wide: true, also: ['plugins', 'plugin-settings'] },
    { id: 'deleted-projects', label: 'Deleted projects', icon: Trash2, hint: 'Projects that were deleted: restore one or delete it for good, and how long they are kept', keywords: 'trash bin recycle restore undelete recover website project space', wide: true }, // TES-925
  ] },
  { id: 'security', label: 'Security', items: [
    // TES-767: the security log. TES-825: one page with two tabs: Traffic (the firewall module) and Sign-ins (core), so the
    // item shows while the firewall is off too (Sign-ins only).
    { id: 'traffic', label: 'Live traffic', icon: Activity, hint: 'Firewall decisions, probes, refused requests and bans as they happen, and every sign-in attempt; block a client', keywords: 'live requests firewall block ban ip address probes bots attack scanner security log sign-ins login attempts failed password brute force unknown account lockout two-factor audit', wide: true, tabs: [
      { id: 'requests', label: 'Traffic', hint: 'Firewall decisions, probes of secret paths, refused requests and bans as they happen', keywords: 'requests firewall block ban probes bots', module: 'firewall' },
      { id: 'sign-ins', label: 'Sign-ins', hint: 'Every sign-in attempt: who, from where, with what, and how it ended', keywords: 'login attempts failed password brute force unknown account lockout two-factor' },
    ] },
    { id: 'firewall', label: 'Firewall', icon: BrickWallShield, hint: 'Rules for every request this server receives', keywords: 'block rate limit crawlers bots', module: 'firewall' },
    // TES-537. TES-825: Sessions (TES-429) is part of the page.
    { id: 'sign-in', label: 'Sign-in methods', icon: LogIn, hint: 'How people sign in (email and password, magic link) and how long they stay signed in', keywords: 'login password magic link passwordless email link authentication providers sessions timeout logout sign out remember me idle inactivity', sections: [
      { id: 'sessions', label: 'Sessions', hint: 'How long people stay signed in: idle timeout, Remember me, maximum', keywords: 'timeout logout sign out remember me idle inactivity step-up confirm' },
    ] },
    // TES-475. TES-881: "API" at every level (a project's Settings › API, an organization's API).
    { id: 'tokens', label: 'API', icon: KeyRound, hint: 'Instance tokens: service credentials that read every project or the server\'s operations', keywords: 'instance token tokens tsi service credential api key monitoring read ops' },
    { id: 'approvals', label: 'Approvals', icon: Hand, hint: 'Agent calls on the whole server that wait for an instance admin', keywords: 'approve agent request held call ask before admin changes mcp policy', wide: true }, // TES-694
    { id: 'client-details', label: 'Client details', icon: Fingerprint, hint: 'Browser, system, device, country and a shortened or hashed IP of submissions, activity, sessions and token use', keywords: 'privacy gdpr ip address country geoip device browser user agent screen retention' }, // TES-700; TES-888: the areas (forms, security) are its switches
  ] },
  { id: 'services', label: 'Services', items: [
    { id: 'notifications', label: 'Notifications', icon: BellRing, hint: 'Send chosen activity of the whole server to a team chat, email addresses or phones', keywords: 'google chat slack teams discord webhook sms twilio vonage alerts channels rules', module: 'notifications' },
    { id: 'digests', label: 'Digests', icon: Newspaper, hint: 'Scheduled emails about this server for its instance admins: health, backups, disk, updates', keywords: 'digest weekly report summary email schedule pause health backups disk updates', module: 'digests' }, // TES-819
    { id: 'email', label: 'Email', icon: Mail, hint: 'How the server sends email, and whether organizations may use their own transport', keywords: 'smtp transport mail organizations' },
    { id: 'ai', label: 'AI', icon: Bot, hint: 'The language models this server uses and who may use them', keywords: 'llm model provider assistant', module: 'ai', subs: [ // 0.21 (WS-W); 0.37 (TES-374): sub-pages
      { id: 'providers', label: 'Providers', hint: 'Connections, keys, the main model and its fallbacks', keywords: 'llm key anthropic openai openrouter fallback' },
      { id: 'projects', label: 'Projects', hint: 'Which projects may use the server\'s models, its own models, budget per day, week or month, and log retention', keywords: 'budget enable models governance' },
      { id: 'instructions', label: 'Instructions', hint: 'Instructions every project on this server follows: tone, legal lines, binding policy', keywords: 'instructions policy lock rules prompt house rules guidance' }, // TES-551 (W-G2)
      { id: 'personas', label: 'Personas', hint: 'How the assistant answers: Separe, Short, Detailed, Technical and your own', keywords: 'persona voice style tone short detailed technical answer as' }, // TES-777
      { id: 'agents', label: 'Agents', hint: 'Pause every custom agent on the server at once', keywords: 'kill switch pause resume stop custom agents runs emergency' }, // TES-823
      // The usage (numbers and charts) and the calls (the AI log and the assistant's conversations), each a page; the
      // former Activity page's addresses redirect to them (InstanceAi.tsx).
      { id: 'usage', label: 'Usage', hint: 'Cost, calls, tokens and latency over time, by model, feature, person or agent, and project', keywords: 'usage cost spend tokens charts budget latency cache trends activity', wide: true },
      { id: 'calls', label: 'Calls', hint: 'Every AI call with its prompt and response, and the assistant conversations of every project', keywords: 'log calls audit prompt response conversations assistant chat transcript errors slow expensive activity', wide: true },
    ] },
    // TES-430: server backups and the hub for every project's backups.
    { id: 'backups', label: 'Backups', icon: DatabaseBackup, hint: 'Backups of the whole server and of every project', keywords: 'backup restore archive snapshot disaster recovery', subs: [
      { id: 'server', label: 'Server', hint: 'Back up now, the archives, verify, download and how to restore', keywords: 'archive download verify restore' },
      { id: 'projects', label: 'Projects', hint: 'Every project\'s backups at a glance; turn them off per project', keywords: 'snapshots schedules organizations', wide: true },
      { id: 'history', label: 'History', hint: 'Every backup on the server, with errors', keywords: 'timeline log failures', wide: true },
      { id: 'space', label: 'Space', hint: 'Sizes per target and project, the backup disk and the next prune', keywords: 'usage disk size storage', wide: true },
      { id: 'settings', label: 'Settings', hint: 'Schedule, retention, media, compression, encryption and targets', keywords: 'schedule retention encryption passphrase s3 rclone targets compression' },
    ] },
  ] },
]

/** Every item, in sidebar order. */
export const ADMIN_ITEMS: AdminNavItem[] = ADMIN_NAV.flatMap((g) => g.items)
/** Is /instance/<segment> this item's page (its own id, or a segment it also owns)? */
export const adminItemOwns = (i: AdminNavItem, segment: string | undefined) => !!segment && !i.orgSection && (i.id === segment || !!i.also?.includes(segment))
/** TES-624: is /instance/organization/<section> this organization item's page? */
export const adminOrgItemOpen = (i: AdminNavItem, section: string | undefined, sub: string | undefined) => !!i.orgSection && section === 'organization' && sub === i.orgSection

/**
 * TES-624: the Organization group of Server admin, while the server has one organization (the superadmin sees every
 * section). TES-871: a section of a module (Notifications, Digests) only while the module is on for the organization.
 */
export function organizationGroup(name: string, moduleOn: (m: string) => boolean): AdminNavGroup {
  // TES-881: only the organization's own sections; one the server has too (API, Email, AI…) is part of that page.
  return { id: 'organization', label: 'Organization', items: visibleOrgSections(orgAccess(null, true), moduleOn).filter((s) => !s.server).map((s) => ({
    id: `organization-${s.id}` as AdminOrgItemId, label: s.adminLabel ?? s.label, icon: s.icon, hint: `${s.hint} (${name})`, keywords: `organization ${name} ${s.id}`, to: adminOrgPath(s.id), orgSection: s.id,
    ...(s.module ? { module: s.module } : {}), // TES-823: the notifications and digests sections while their modules are on
  })) }
}
export const findAdminItem = (id: string | undefined) => ADMIN_ITEMS.find((i) => adminItemOwns(i, id))

/** /instance/<item>[/<sub>] */
export const adminHref = (item: string, sub?: string) => `/instance/${item}${sub ? `/${sub}` : ''}`

/** What decides whether an item shows: organizations and modules. */
export interface AdminNavEnv { organizations: boolean; moduleOn: (m: ModuleName) => boolean }

export const adminItemShown = (env: AdminNavEnv, i: AdminNavItem) =>
  !(i.organizations && !env.organizations) && (!i.module || env.moduleOn(i.module))

/** The groups and items this server shows (empty groups dropped), each item with the sub-items it shows. */
export function visibleAdminNav(env: AdminNavEnv): AdminNavGroup[] {
  return ADMIN_NAV
    .map((g) => ({ ...g, items: g.items.filter((i) => adminItemShown(env, i)).map((i) => (i.subs ? { ...i, subs: i.subs.filter((s) => !s.module || env.moduleOn(s.module)) } : i)) }))
    .filter((g) => g.items.length > 0)
}

/**
 * The Admin navigation for this person: nothing unless they are an instance admin. `loading` while the modules or the
 * organizations are still unknown (a module page opened by its URL waits for them instead of redirecting).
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
  const groups = useMemo(() => {
    if (!admin) return []
    const instanceOn = (m: string) => !!list?.find((x) => x.name === m)?.enabled
    const base = visibleAdminNav({ organizations: orgs.supported, moduleOn: instanceOn })
    if (!one) return base
    // TES-624: the organization's sections right after People.
    const at = base.findIndex((g) => g.id === 'people') + 1
    return [...base.slice(0, at), organizationGroup(one.name, orgModuleOn(orgSettings, instanceOn)), ...base.slice(at)]
  }, [admin, orgs.supported, list, one?.id, one?.name, orgSettings])
  const items = useMemo(() => groups.flatMap((g) => g.items), [groups])
  return { admin, groups, items, modulesReady: !!modules.data, modulesLoading: modules.isLoading, orgsLoading: orgs.isLoading, organization: one }
}

/** One place to go, for the ⌘K palettes: every item and every sub-item (Server admin › AI › Providers). */
export interface AdminDestination { key: string; label: string; trail: string; icon: LucideIcon; hint?: string; keywords: string; to: string }

export const adminDestinations = (items: AdminNavItem[]): AdminDestination[] => items.flatMap((i) => [
  { key: i.id, label: i.label, trail: i.orgSection ? 'Server admin › Organization' : 'Server admin', icon: i.icon, hint: i.hint, keywords: `admin instance server ${i.id} ${i.keywords ?? ''}`, to: i.to ?? adminHref(i.id) },
  ...[...(i.subs ?? []), ...(i.tabs ?? [])].map((s) => ({ key: `${i.id}/${s.id}`, label: s.label, trail: `Server admin › ${i.label}`, icon: i.icon, hint: s.hint,
    keywords: `admin instance ${i.id} ${i.label} ${s.id} ${s.keywords ?? ''}`, to: adminHref(i.id, s.id) })),
  ...(i.sections ?? []).map((s) => ({ key: `${i.id}#${s.id}`, label: s.label, trail: `Server admin › ${i.label}`, icon: i.icon, hint: s.hint,
    keywords: `admin instance ${i.id} ${i.label} ${s.id} ${s.keywords ?? ''}`, to: `${adminHref(i.id)}#${s.id}` })),
])

/** The Admin section and sub-page of the current URL (/instance/<section>/<sub>/…). */
export function useAdminLocation(): { section: string | undefined; sub: string | undefined } {
  const [, root, section, sub] = useLocation().pathname.split('/')
  return root === 'instance' ? { section: section || undefined, sub: sub || undefined } : { section: undefined, sub: undefined }
}

/** The sub-page segment of the current Admin URL, for an item's panel (undefined: the item's default page). */
export const useAdminSub = () => useAdminLocation().sub

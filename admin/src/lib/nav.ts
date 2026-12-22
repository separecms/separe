// The settings sections of a project, read by the settings page, its search, ⌘K and the assistant's location.
import { BrickWallShield, Database, Image, KeyRound, Languages, Mail, MonitorSmartphone, PanelsTopLeft, Puzzle, Rss, Settings2, Sparkles, Timer, Users, type LucideIcon, Fingerprint, Link2, BellRing, Newspaper } from 'lucide-react'
import type { ProjectCtxValue } from './project'
import type { ModuleName } from './types'

/** TES-822: the settings sections grouped by task, one grouping for every look (the settings page and its search). */
export type SettingsGroup = 'Project' | 'Content and AI' | 'People and access' | 'Data and safety' | 'Delivery and extensions'
/**
 * TES-825: `use` is the permission a person needs to do something on the page. People without it (and without admin)
 * would only read it, so it is not in their settings at all; `perm` is the permission to open it at all.
 */
export interface SettingsTab { id: string; label: string; perm?: string; use?: string; module?: ModuleName; when?: (p: ProjectCtxValue) => boolean }
export interface SettingsSection {
  id: string; label: string; icon: LucideIcon; group: SettingsGroup; hint: string
  perm?: string
  /** TES-825: see SettingsTab.use */ use?: string
  module?: ModuleName
  /** shown only when true */ when?: (p: ProjectCtxValue) => boolean
  /** Sub-pages of the section, the first one is the default (settings/<section>/<tab>). */
  tabs?: SettingsTab[]
}

/**
 * Project settings: sections in five groups, by task. Related pages are tabs of one section (API = tokens, connections, CORS
 * origins and webhooks, like Sanity's manage → API), so the list stays short.
 */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'general', label: 'General', icon: Settings2, group: 'Project', use: 'schema:write', hint: 'Name, project ID, default dataset, archive and delete' },
  { id: 'websites', label: 'Websites', icon: MonitorSmartphone, group: 'Project', use: 'schema:write', hint: 'Connect a website: its address, draft previews and sites' },
  { id: 'languages', label: 'Languages & URLs', icon: Languages, group: 'Project', hint: 'Languages, fallbacks, URL structure and redirects',
    tabs: [{ id: 'languages', label: 'Languages & URLs', use: 'schema:write' }, { id: 'redirects', label: 'Redirects', use: 'content:publish' }] },
  { id: 'structure', label: 'Structure', icon: PanelsTopLeft, group: 'Project', use: 'schema:write', hint: 'The navigation editors see in Content' },
  { id: 'media', label: 'Media', icon: Image, group: 'Content and AI', use: 'admin', hint: 'Image optimization, photo metadata, upload limits, alt text and the map style of map fields' }, // QQ; TES-517: Maps folded in
  // 0.99 (TES-557): RSS, Atom and JSON feeds of the website (the feeds module).
  { id: 'feeds', label: 'Feeds', icon: Rss, group: 'Content and AI', module: 'feeds', use: 'admin', hint: 'RSS, Atom and JSON feeds: which types have one, full text, term and author feeds, WebSub and the feed URLs' },
  // 0.37 (TES-374): AI governance of the project. Instructions opens the effective prompt (project admins); Agents has
  // the built-in assistant and actions and the custom agents (the agents module), each custom agent with its eval cases
  // and eval runs; Usage has the numbers and charts (admin or analytics:read); Calls lists the calls (admin or
  // activity:read), the conversations (admin) and the runs (own runs, all for admins). settings/ai/activity redirects.
  { id: 'ai', label: 'AI', icon: Sparkles, group: 'Content and AI', module: 'ai', hint: 'Who may use AI, instructions, the assistant\'s personas, the assistant, the actions and custom agents with their evals, knowledge sources, the usage, the calls, conversations and runs, and chat channels',
    tabs: [{ id: 'settings', label: 'Settings', use: 'admin' }, { id: 'instructions', label: 'Instructions' }, { id: 'personas', label: 'Personas', use: 'admin' }, { id: 'agents', label: 'Agents' }, { id: 'usage', label: 'Usage', when: (p) => p.can('analytics:read') }, { id: 'calls', label: 'Calls' }, { id: 'chat', label: 'Chat channels', use: 'admin', module: 'chat' }] }, // TES-833: chat app connections (the chat module)
  { id: 'members', label: 'Members', icon: Users, group: 'People and access', hint: 'People with access and their roles',
    // TES-483: profiles of the members (the profiles module); every member sees the tab and edits their own.
    tabs: [{ id: 'members', label: 'Members' }, { id: 'invitations', label: 'Invitations', perm: 'admin' }, { id: 'roles', label: 'Roles' }, { id: 'two-factor', label: 'Two-factor', perm: 'admin' }, { id: 'approvals', label: 'Approval rules' }, { id: 'profiles', label: 'Profiles', module: 'profiles' }] }, // TES-825: Invitations is a tab of its own, not a tab inside Members. TES-881: Two-factor next to Roles, as in Organization settings
  // TES-561: preview links: every link of the project, and for admins who can share and the expiry settings.
  { id: 'preview-links', label: 'Preview links', icon: Link2, group: 'People and access', perm: 'preview:share', hint: 'Links that show a draft or a release to someone without an account: who has one, when it ends, revoke',
    tabs: [{ id: 'links', label: 'Links' }, { id: 'settings', label: 'Settings', perm: 'admin' }] },
  // TES-628: Connections connects external MCP clients; "Agents" is only Separe's own AI agents (Settings › AI › Agents).
  { id: 'api', label: 'API', icon: KeyRound, group: 'People and access', hint: 'Tokens, connections of MCP clients, CORS origins and webhooks',
    tabs: [{ id: 'tokens', label: 'Tokens', use: 'admin' }, { id: 'connections', label: 'Connections' }, { id: 'cors', label: 'CORS origins', use: 'admin' }, { id: 'webhooks', label: 'Webhooks', use: 'admin' }] },
  // TES-517 (A3): delivery only. The log and the suppression list are Insights › Email log (lib/tools.ts).
  { id: 'email', label: 'Email', icon: Mail, group: 'Delivery and extensions', perm: 'email:read', hint: 'How this project sends email: provider, sender, branding and the domain check' },
  // TES-517 (A4): the project's module switches (they were at the bottom of General) and its plugins on one page, as in
  // Admin and the organization; a plugin's settings open with Configure on its card (settings/plugin-settings/<name>).
  // The notifications module: rules that send chosen activity of the project to a team chat, email addresses or phones.
  { id: 'notifications', label: 'Notifications', icon: BellRing, group: 'Delivery and extensions', perm: 'admin', module: 'notifications', hint: 'Send chosen activity to Google Chat, Slack, Teams, Discord, a webhook, email addresses or SMS' },
  // TES-819: the digests module: scheduled emails with what happened, for chosen people or subscribers.
  { id: 'digests', label: 'Digests', icon: Newspaper, group: 'Delivery and extensions', perm: 'admin', module: 'digests', hint: 'Scheduled emails with what happened: recent edits, tasks, submissions, activity, project health' },
  { id: 'plugins', label: 'Modules & plugins', icon: Puzzle, group: 'Delivery and extensions', use: 'admin', hint: 'Turn modules and plugins on or off for this project, and configure plugins' },
  { id: 'data', label: 'Data', icon: Database, group: 'Data and safety', hint: 'Datasets, backups, export and import',
    tabs: [{ id: 'datasets', label: 'Datasets', use: 'admin' }, { id: 'backups', label: 'Backups', use: 'admin' }, { id: 'transfer', label: 'Export / Import' }, { id: 'promote', label: 'Promote', use: 'admin' }] },
  // TES-517 (B14): every log's retention on one page (activity, analytics, email, AI, revision history and the Trash,
  // webhook deliveries, automation runs, form submissions); the values stay in their own settings.
  { id: 'retention', label: 'Data retention', icon: Timer, group: 'Data and safety', perm: 'admin', hint: 'How long each log, the revision history and the Trash are kept' },
  // TES-700: client details (browser, system, device, country, a shortened or hashed IP), within the server's limits.
  { id: 'client-details', label: 'Client details', icon: Fingerprint, group: 'Data and safety', perm: 'admin', hint: 'What is recorded about the client of submissions, activity and token use: browser, system, device, country, a shortened or hashed IP' },
  // Readers of analytics see it too (read only): the routes take firewall:write or analytics:read (canReadFirewall).
  { id: 'firewall', label: 'Firewall', icon: BrickWallShield, group: 'Data and safety', module: 'firewall', hint: 'Block AI crawlers and scrapers, rate limit anonymous traffic, ban abusive addresses',
    when: (p) => p.can('firewall:write') || p.can('analytics:read') },
]
export const SETTINGS_GROUPS: SettingsGroup[] = ['Project', 'Content and AI', 'People and access', 'Data and safety', 'Delivery and extensions']

// A suspended organization's project is read-only (`can` grants only reads): its administrators still see every
// section, read only, rather than losing their settings.
const usable = (p: ProjectCtxValue, use: string | undefined) => !use || p.can(use) || p.can('admin') || (p.suspended && (p.role === 'admin' || p.role === 'owner'))
const tabAllowed = (p: ProjectCtxValue, t: SettingsTab) => (!t.perm || p.can(t.perm)) && usable(p, t.use) && (!t.module || p.moduleOn(t.module)) && (!t.when || t.when(p))

/** The settings sections this person sees in this project, each with the tabs they see. */
export const visibleSettings = (p: ProjectCtxValue): SettingsSection[] => SETTINGS_SECTIONS
  .filter((t) => (!t.perm || p.can(t.perm)) && usable(p, t.use) && (!t.module || p.moduleOn(t.module)) && (!t.when || t.when(p)))
  .map((t) => (t.tabs ? { ...t, tabs: t.tabs.filter((x) => tabAllowed(p, x)) } : t))
  .filter((t) => !t.tabs || t.tabs.length > 0)

// One source for the project's navigation and the settings sections. The sidebar, the settings page and the ⌘K
// palette all read these lists, so a screen added here is reachable by mouse, keyboard and search at once.
// 0.17 (simplify the Sanity way): a tool appears in the sidebar only when it is used. Content, Media, Releases and Trash
// are always there (for people who may open them); Submissions, Presentation, Translations and Tasks appear when the
// project has forms the person may read, a preview or several languages. A tool of an optional
// module (src/modules.ts) appears only while the module is on. Everything the person may open stays in ⌘K.
// 2026-11-16 (owner): the tools sit in sections (lib/nav-sections.ts): Content, Work, Insights, Developer.
import { BarChart3, Bell, BookMarked, BrickWallShield, CalendarDays, Database, FileStack, History, Image, Inbox, KeyRound, Languages, Layers, Layers2, LayoutDashboard,
  ListChecks, Mail, MailSearch, MessagesSquare, MonitorPlay, NotebookPen, MonitorSmartphone, PanelsTopLeft, Puzzle, Rss, Settings2, Sparkles, SquareTerminal, Timer, Trash2, Users, Workflow, type LucideIcon, Fingerprint, Link2, BellRing, Newspaper } from 'lucide-react'
import type { ProjectCtxValue } from './project'
import type { ModuleName } from './types'
import { formTypes } from './forms'
import type { NavSectionId } from './nav-sections'

/** What the sidebar knows besides the project: how many things need this person (the Inbox's Needs you count). */
export interface NavState { waiting: number }

export interface NavItem {
  /** Path segment under /p/:pid/:ds */
  id: string
  label: string
  icon: LucideIcon
  /** Needed permission; undefined = every member. */
  perm?: string
  /** Optional module the tool belongs to: hidden everywhere while it is off. */
  module?: ModuleName
  /** Shown in the sidebar only when true (the palette lists the tool whenever the person may open it). */
  when?: (p: ProjectCtxValue, s: NavState) => boolean
  /** One line for the palette and tooltips. */
  hint: string
  /** The sidebar section (lib/nav-sections.ts). */
  section: NavSectionId
}

/** Does the project have a preview route (the project's or a site's)? Presentation needs one. */
export const hasPreview = (p: Pick<ProjectCtxValue, 'project'>) => !!(p.project.settings.preview?.url || p.project.settings.sites?.some((s) => s.previewUrl))

/** The project's tools, in sidebar order, each in its section (Dashboard sits above them, Help and Settings below). */
export const PROJECT_NAV: NavItem[] = [
  { id: 'content', label: 'Content', icon: FileStack, section: 'content', hint: 'Write and publish documents' },
  { id: 'media', label: 'Media', icon: Image, section: 'content', hint: 'Images, files and video' },
  { id: 'releases', label: 'Releases', icon: Layers2, section: 'content', perm: 'content:read', hint: 'Publish several changes together' },
  // TES-501: the publishing calendar (the calendar module) sits with Releases: both are about when content goes live.
  { id: 'calendar', label: 'Calendar', icon: CalendarDays, section: 'content', perm: 'content:read', module: 'calendar', hint: 'What is scheduled, planned and published, day by day' },
  { id: 'presentation', label: 'Presentation', icon: MonitorPlay, section: 'content', perm: 'content:read', when: (p) => hasPreview(p), hint: 'Edit on a live preview of the website' },
  { id: 'translations', label: 'Translations', icon: Languages, section: 'content', when: (p) => p.locales.length > 1, hint: 'Translation status, jobs and the website\'s UI strings' },
  // 0.40 (TES-387): like Sanity's trash plugin.
  { id: 'trash', label: 'Trash', icon: Trash2, section: 'content', perm: 'content:read', hint: 'Deleted documents, media files, comments, notes and discussions: restore them or delete them permanently' },
  { id: 'submissions', label: 'Submissions', icon: Inbox, section: 'work', perm: 'content:read', module: 'forms', when: (p) => formTypes(p.schema).some((t) => p.canReadType(t.name)), hint: 'Submissions from your website\'s forms, private to your team' },
  // TES-586: project notes (the notes module): the team's notes next to the content, personal or shared.
  { id: 'notes', label: 'Notes', icon: NotebookPen, section: 'work', perm: 'content:read', module: 'notes', hint: 'Team notes in notebooks: personal or shared, linked to documents, with subscribers, reminders and a discussion' },
  // TES-763: knowledge bases (the knowledge module): the outline of each base, entries whose sources changed, the bases.
  { id: 'knowledge', label: 'Knowledge', icon: BookMarked, section: 'work', perm: 'content:read', module: 'knowledge', hint: 'Knowledge bases: one entry per topic, the outline agents read first, entries whose sources changed' },
  // TES-771: the person's one Inbox (Needs you, Updates, My work), the starting point: in every role's sidebar with the
  // Needs you count; the bell in the top bar opens it too. Tasks is the project's full list (More, ⌘K, the Inbox's header).
  { id: 'inbox', label: 'Inbox', icon: Bell, section: 'work', hint: 'What needs your decision, your notifications and your work in flight' },
  { id: 'tasks', label: 'Tasks', icon: ListChecks, section: 'work', hint: 'Every task of the project: AI proposals, agent drafts, requests, automation approvals and failed schedules' },
  // TES-585: the project's discussions (the discussions module), a forum for the team; the badge is the unread count.
  { id: 'discussions', label: 'Discussions', icon: MessagesSquare, section: 'work', perm: 'discussions:read', module: 'discussions', hint: 'Talk with your team: announcements, questions and ideas, with replies, mentions and files' },
  { id: 'automations', label: 'Automations', icon: Workflow, section: 'work', perm: 'automations:read', module: 'automations', hint: 'Run steps when content changes' },
  // 0.32 (TES-362): the project's analytics as its own page (it was Settings › Traffic).
  { id: 'analytics', label: 'Analytics', icon: BarChart3, section: 'insights', perm: 'analytics:read', module: 'analytics', hint: 'API calls: requests by endpoint, source or caller, queries, errors and monthly usage' },
  // 0.34 (TES-365): who did what, where and how (people, agents, tokens, automations). It replaces the Agent activity
  // feed and Settings › Members › Audit log.
  { id: 'activity', label: 'Activity', icon: History, section: 'insights', perm: 'activity:read', hint: 'Who did what and when: content, media, schema, members, tokens and settings, by people, agents and automations' },
  // TES-517 (A3): the email log and the suppression list (they were tabs of Settings › Email). A report, so it sits
  // with Analytics and Activity; its own entry and not a tab of Activity because it has its own permission (email:read).
  { id: 'email', label: 'Email log', icon: MailSearch, section: 'insights', perm: 'email:read', hint: 'Every email this project sent and what happened to it, and the addresses it no longer writes to' },
  { id: 'schema', label: 'Schema', icon: Layers, section: 'developer', perm: 'schema:write', hint: 'Document types and their fields' },
  { id: 'query', label: 'Query', icon: SquareTerminal, section: 'developer', perm: 'content:read', hint: 'Run GROQ queries against a dataset (like Sanity\'s Vision)' },
]

/** Top of the sidebar, above the sections (Help and Settings sit at the bottom, rendered by the sidebar itself). */
export const DASHBOARD_NAV: NavItem = { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, section: 'content', hint: 'Getting started, Submissions at a glance and recent edits' }

/** May this person open the tool at all (permission and module)? */
export const navAllowed = (p: ProjectCtxValue, t: { perm?: string; module?: ModuleName }) => (!t.perm || p.can(t.perm)) && (!t.module || p.moduleOn(t.module))
/** Is the tool in the sidebar right now? */
export const navShown = (p: ProjectCtxValue, s: NavState, t: NavItem) => navAllowed(p, t) && (!t.when || t.when(p, s))
/** Every tool this person may open, for the palette. */
export const allTools = (p: ProjectCtxValue) => [DASHBOARD_NAV, ...PROJECT_NAV].filter((t) => navAllowed(p, t))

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
  // TES-561: preview links (the preview_links module): every link of the project, and for admins the expiry settings.
  { id: 'preview-links', label: 'Preview links', icon: Link2, group: 'People and access', perm: 'preview:share', module: 'preview_links', hint: 'Links that show a draft or a release to someone without an account: who has one, when it ends, revoke',
    tabs: [{ id: 'links', label: 'Links' }, { id: 'settings', label: 'Settings', perm: 'admin' }] },
  // TES-628: Connections connects external MCP clients; "Agents" is only Separe's own AI agents (Settings › AI › Agents).
  { id: 'api', label: 'API', icon: KeyRound, group: 'People and access', hint: 'Tokens, connections of MCP clients, CORS origins and webhooks',
    tabs: [{ id: 'tokens', label: 'Tokens', use: 'admin' }, { id: 'connections', label: 'Connections' }, { id: 'cors', label: 'CORS origins', use: 'admin' }, { id: 'webhooks', label: 'Webhooks', use: 'admin' }] },
  // TES-517 (A3): delivery only. The log and the suppression list are Insights › Email log (PROJECT_NAV).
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
  // TES-700: the client details module (browser, system, device, country, a shortened or hashed IP), within the server's limits.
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

/**
 * Path segments of the first-level project sections (the `:ds` slot of a URL that left out the dataset): every tool of
 * the sidebar, plus Settings, Help and plugin tools. TES-870: read from PROJECT_NAV, so a new tool cannot be left out.
 */
export const PROJECT_SECTIONS: ReadonlySet<string> = new Set([DASHBOARD_NAV.id, ...PROJECT_NAV.map((t) => t.id), 'settings', 'help', 'plugins'])

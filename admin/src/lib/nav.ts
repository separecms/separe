// The settings of a project: one tree (lib/nav-tree.ts) read by the settings page and its search, the breadcrumb, ⌘K and
// the assistant's location. Adding a section or a page: an entry here, and its screen in SCREENS of
// screens/settings/SettingsPage.tsx.
import { BrickWallShield, Database, Image, KeyRound, Languages, Mail, MonitorSmartphone, PanelsTopLeft, Puzzle, Rss, Settings2, Sparkles, Timer, Users, Fingerprint, Link2, BellRing } from 'lucide-react'
import type { ProjectCtxValue } from './project'
import { visible, type NavNode, type NavTree } from './nav-tree'

/**
 * Sections in five groups, by task (TES-822). Related pages are tabs of one section (API = tokens, connections, CORS
 * origins and webhooks, like Sanity's manage → API), so the list stays short. TES-825: `use` keeps a page out of the
 * settings of people who could only read it; `perm` is the permission to open it at all.
 */
export const SETTINGS: NavTree<ProjectCtxValue> = {
  label: 'Settings',
  groups: ['Project', 'Content and AI', 'People and access', 'Data and safety', 'Delivery and extensions'].map((g) => ({ id: g, label: g })),
  strict: true,
  nodes: [
    { id: 'general', label: 'General', icon: Settings2, group: 'Project', use: 'schema:write', hint: 'Name, project ID, time zone, default dataset, brand, archive and delete' },
    { id: 'websites', label: 'Websites', icon: MonitorSmartphone, group: 'Project', use: 'schema:write', hint: 'Connect a website: its address, draft previews and sites' },
    { id: 'languages', label: 'Languages & URLs', icon: Languages, group: 'Project', hint: 'Languages, fallbacks, URL structure, trailing slash, which types the sitemap lists and redirects',
      pages: [{ id: 'languages', label: 'Languages & URLs', use: 'schema:write' }, { id: 'redirects', label: 'Redirects', use: 'content:publish' }] },
    { id: 'structure', label: 'Structure', icon: PanelsTopLeft, group: 'Project', use: 'schema:write', hint: 'The navigation editors see in Content' },
    { id: 'media', label: 'Media', icon: Image, group: 'Content and AI', use: 'admin', hint: 'Image optimization and presets, photo metadata, upload limits, alt text, social embeds and the map style of map fields', // QQ; TES-961: two tabs
      pages: [{ id: 'media', label: 'Media' }, { id: 'embeds', label: 'Embeds and maps', hint: 'Social embeds, the Meta app token, the map style and its attribution' }] },
    // TES-891: everything the feeds module publishes, in one place: the website's feeds, and the custom ones.
    { id: 'feeds', label: 'Feeds', icon: Rss, group: 'Content and AI', module: 'feeds', use: 'admin', hint: 'RSS, Atom and JSON feeds of the website, custom XML, JSON and CSV feeds, where they are served and WebSub',
      pages: [{ id: 'website', label: 'Website feeds' }, { id: 'custom', label: 'Custom feeds' }] },
    // 0.37 (TES-374): AI governance of the project. Instructions opens the prompt preview (project admins); Agents has
    // the built-in assistant and actions and the custom agents (the agents module), each custom agent with its eval cases
    // and eval runs; Usage has the numbers and charts (admin or analytics:read); Calls lists the calls (admin or
    // activity:read), the conversations (admin) and the runs (own runs, all for admins).
    { id: 'ai', label: 'AI', icon: Sparkles, group: 'Content and AI', module: 'ai', hint: 'Who may use AI, instructions, the assistant\'s personas, the assistant, the actions and custom agents with their evals, knowledge sources, the usage, and the calls, conversations and runs',
      pages: [{ id: 'settings', label: 'Settings', use: 'admin' }, { id: 'instructions', label: 'Instructions', items: true }, { id: 'personas', label: 'Personas', use: 'admin' }, { id: 'agents', label: 'Agents', items: true }, { id: 'usage', label: 'Usage', when: (p) => p.can('analytics:read') }, { id: 'calls', label: 'Calls', items: true }] },
    { id: 'members', label: 'Members', icon: Users, group: 'People and access', hint: 'People with access and their roles',
      // TES-483: profiles of the members (the profiles module); every member sees the tab and edits their own.
      pages: [{ id: 'members', label: 'Members', items: true }, { id: 'invitations', label: 'Invitations', perm: 'admin' }, { id: 'roles', label: 'Roles' }, { id: 'two-factor', label: 'Two-factor', perm: 'admin' }, { id: 'approvals', label: 'Approvals' }, { id: 'profiles', label: 'Profiles', module: 'profiles', items: true }] }, // TES-825: Invitations is a tab of its own, not a tab inside Members. TES-881: Two-factor next to Roles, as in Organization settings
    // TES-561: preview links: every link of the project, and for admins who can share and the expiry settings.
    { id: 'preview-links', label: 'Preview links', icon: Link2, group: 'People and access', use: 'preview:share', hint: 'Links that show a draft or a release to someone without an account: who has one, when it ends, revoke',
      pages: [{ id: 'links', label: 'Links' }, { id: 'settings', label: 'Settings', perm: 'admin' }] },
    // TES-628: Connections connects external MCP clients; "Agents" is only Separe's own AI agents (Settings › AI › Agents).
    { id: 'api', label: 'API', icon: KeyRound, group: 'People and access', hint: 'Tokens, connections of MCP clients, the public API description (schema and llms.txt), CORS origins and webhooks',
      pages: [{ id: 'tokens', label: 'Tokens', use: 'admin' }, { id: 'connections', label: 'Connections', hint: 'MCP clients and the public API description (schema.json and llms.txt)' }, { id: 'cors', label: 'CORS origins', use: 'admin' }, { id: 'webhooks', label: 'Webhooks', use: 'admin' }] },
    // TES-517 (A3): delivery only. The log and the suppression list are Insights › Email log (lib/tools.ts).
    { id: 'email', label: 'Email', icon: Mail, group: 'Delivery and extensions', perm: 'email:read', hint: 'How this project sends email: provider, sender, brand and look of emails, domain check and DKIM selector, sandbox, debug mode and the hourly limit' },
    // TES-517 (A4): the project's module switches (they were at the bottom of General) and its plugins on one page, as in
    // Admin and the organization; a plugin's settings open with Configure on its card (settings/plugin-settings/<name>).
    // The notifications module: what leaves for a team chat, a webhook, email addresses or phones, and the scheduled digests.
    { id: 'notifications', label: 'Notifications', icon: BellRing, group: 'Delivery and extensions', perm: 'admin', module: 'notifications', hint: 'Send activity to Google Chat, Slack, Teams, Discord, a webhook, email addresses or SMS, as it happens or as a scheduled digest',
      pages: [{ id: 'rules', label: 'Rules' }, { id: 'channels', label: 'Channels' }, { id: 'digests', label: 'Digests', items: 'sheet' }, { id: 'chat', label: 'Chat app', module: 'ai' }, { id: 'log', label: 'Delivery log' }] },
    { id: 'plugins', label: 'Modules & plugins', icon: Puzzle, group: 'Delivery and extensions', use: 'admin', hint: 'Turn modules and plugins on or off for this project, and configure plugins' },
    { id: 'data', label: 'Data', icon: Database, group: 'Data and safety', hint: 'Datasets, backups, export and import',
      pages: [{ id: 'datasets', label: 'Datasets', use: 'admin', items: true }, { id: 'backups', label: 'Backups', use: 'admin', items: true }, { id: 'transfer', label: 'Export / Import' }, { id: 'promote', label: 'Promote', use: 'admin' }] },
    // TES-517 (B14): every log's retention on one page (activity, analytics, email, AI, revision history and the Trash,
    // webhook deliveries, automation runs, form submissions); the values stay in their own settings.
    { id: 'retention', label: 'Data retention', icon: Timer, group: 'Data and safety', perm: 'admin', hint: 'How long each log, the revision history and the Trash are kept' },
    // TES-700: client details (browser, system, device, country, a shortened or hashed IP), within the server's limits.
    { id: 'client-details', label: 'Client details', icon: Fingerprint, group: 'Data and safety', perm: 'admin', hint: 'What is recorded about the client of submissions, activity and token use: browser, system, device, country, a shortened or hashed IP' },
    // Readers of analytics see it too (read only): the routes take firewall:write or analytics:read (canReadFirewall).
    { id: 'firewall', label: 'Firewall', icon: BrickWallShield, group: 'Data and safety', module: 'firewall', hint: 'Block AI crawlers and scrapers, rate limit anonymous traffic, ban abusive addresses',
      when: (p) => p.can('firewall:write') || p.can('analytics:read') },
  ] satisfies NavNode<ProjectCtxValue>[],
}

/** The settings sections this person has in this project, each with the pages they have. */
export const visibleSettings = (p: ProjectCtxValue) => visible(SETTINGS, p)

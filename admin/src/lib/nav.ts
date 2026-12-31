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
 *
 * `keywords` are the words people look for that are on no label or hint ("2fa", "sitemap"); `parts` are the settings
 * inside a page that a search opens on their own: `id` is the id of an element of that page (a section, a heading or a
 * control; test/studio-navigation.test.ts fails when no screen has it). Words of a page go on the page, not on its
 * place: a person who does not have the page must not find it.
 */
export const SETTINGS: NavTree<ProjectCtxValue> = {
  label: 'Settings',
  groups: ['Project', 'Content and AI', 'People and access', 'Data and safety', 'Delivery and extensions'].map((g) => ({ id: g, label: g })),
  strict: true,
  nodes: [
    { id: 'general', label: 'General', icon: Settings2, group: 'Project', use: 'schema:write', hint: 'Name, project ID, time zone, default dataset, brand, archive and delete', keywords: 'rename title transfer move organization',
      parts: [{ id: 's-zone', label: 'Time zone', keywords: 'timezone clock hours' }, { id: 'default-dataset', label: 'Default dataset' }, { id: 'brand-project', label: 'Brand', hint: 'The project\'s name, logo, icon and colour in the Studio and in emails', keywords: 'logo color branding' },
        { id: 'archive-title', label: 'Archive project', perm: 'admin', keywords: 'unarchive retire read-only' }, { id: 'delete-title', label: 'Delete project', perm: 'admin', keywords: 'remove danger zone' }] },
    { id: 'websites', label: 'Websites', icon: MonitorSmartphone, group: 'Project', use: 'schema:write', hint: 'Connect a website: its address, draft previews and sites', keywords: 'domain url frontend next.js multisite presentation visual editing',
      parts: [{ id: 'draft-preview', label: 'Draft preview', hint: 'The website\'s draft-mode route that Preview and Presentation open', keywords: 'preview url draft mode' }, { id: 'preview-secret', label: 'Preview secret', keywords: 'draft mode token' }, { id: 'preview-origins', label: 'Other preview addresses', keywords: 'staging origins' }] },
    { id: 'languages', label: 'Languages & URLs', icon: Languages, group: 'Project', hint: 'Languages, fallbacks, URL structure, trailing slash, which types the sitemap lists and redirects',
      keywords: 'locales i18n translations multilingual',
      pages: [{ id: 'languages', label: 'Languages & URLs', use: 'schema:write', parts: [
        { id: 'sec-fallbacks', label: 'Fallbacks', hint: 'What shows when content is missing in a language' }, { id: 'sec-url-structure', label: 'URL structure', hint: 'Language prefixes or domains, and the trailing slash', keywords: 'routing prefix domains slash' },
        { id: 'sec-permalinks', label: 'Permalinks', hint: 'The path of each document type, the front page, and which types the sitemap lists', keywords: 'slug path url pattern homepage sitemap.xml' }, { id: 'sec-app-routes', label: 'App routes', hint: 'Translated paths of pages your website implements itself', keywords: 'pathnames' }] },
        { id: 'redirects', label: 'Redirects', use: 'content:publish', hint: 'Send an old address to a new one', keywords: '301 302 308 moved broken links' }] },
    { id: 'structure', label: 'Structure', icon: PanelsTopLeft, group: 'Project', use: 'schema:write', hint: 'The navigation editors see in Content', keywords: 'desk sidebar menu folders lists' },
    { id: 'media', label: 'Media', icon: Image, group: 'Content and AI', use: 'admin', hint: 'Image optimization and presets, photo metadata, upload limits, alt text, social embeds and the map style of map fields', // QQ; TES-961: two tabs
      pages: [{ id: 'media', label: 'Media', parts: [
        { id: 'media-optimization', label: 'Image optimization', keywords: 'compress resize webp avif quality size' }, { id: 'm-new-files', label: 'New files are', hint: 'Whether an upload starts public or private', keywords: 'visibility private public default' },
        { id: 'm-metadata', label: 'Photo metadata', keywords: 'exif gps location iptc privacy' }, { id: 'm-alt', label: 'Alt text', keywords: 'accessibility required description' }, { id: 'm-ai-tags', label: 'AI tags for new images', module: 'ai', keywords: 'automatic tagging' },
        { id: 'media-presets', label: 'Image presets', hint: 'Named sizes that image URLs ask for', keywords: 'crop thumbnail card' }, { id: 'm-pdf', label: 'Show PDFs in the browser', keywords: 'inline download' }] },
        { id: 'embeds', label: 'Embeds and maps', hint: 'Social embeds, the Meta app token, the map style and its attribution', parts: [
          { id: 'media-social', label: 'Social embeds', hint: 'The Meta app token for Instagram and Facebook posts', keywords: 'oembed' }, { id: 'media-maps', label: 'Maps', hint: 'The map style of map fields', keywords: 'openstreetmap geopoint location tiles' }] }] },
    // TES-891: everything the feeds module publishes, in one place: the website's feeds, and the custom ones.
    { id: 'feeds', label: 'Feeds', icon: Rss, group: 'Content and AI', module: 'feeds', use: 'admin', hint: 'RSS, Atom and JSON feeds of the website, custom XML, JSON and CSV feeds, where they are served and WebSub',
      pages: [{ id: 'website', label: 'Website feeds', keywords: 'rss atom subscribe', parts: [{ id: 'feed-websub-title', label: 'WebSub', hint: 'Tell a hub about every publish', keywords: 'pubsubhubbub hub' }] }, { id: 'custom', label: 'Custom feeds', keywords: 'xml csv json product merchant export' }] },
    // 0.37 (TES-374): AI governance of the project. Instructions opens the prompt preview (project admins); Agents has
    // the built-in assistant and actions and the custom agents (the agents module), each custom agent with its eval cases
    // and eval runs; Usage has the numbers and charts (admin or analytics:read); Calls lists the calls (admin or
    // activity:read), the conversations (admin) and the runs (own runs, all for admins).
    { id: 'ai', label: 'AI', icon: Sparkles, group: 'Content and AI', module: 'ai', hint: 'Who may use AI, instructions, the assistant\'s personas, the assistant, the actions and custom agents with their evals, knowledge sources, the usage, and the calls, conversations and runs',
      keywords: 'llm artificial intelligence',
      pages: [{ id: 'settings', label: 'Settings', use: 'admin', keywords: 'who may use ai access roles', parts: [
        { id: 'ai-models', label: 'Models', keywords: 'llm openai anthropic provider fallback' }, { id: 'ai-budget', label: 'Budget and usage', keywords: 'cost limit spend money' }, { id: 'ai-knowledge-card', label: 'Knowledge sources', hint: 'What the assistant may read', keywords: 'documents rag context' }] },
        { id: 'instructions', label: 'Instructions', items: true, hint: 'How every AI writes and works in this project', keywords: 'prompt tone of voice style guide rules' }, { id: 'personas', label: 'Personas', use: 'admin', hint: 'How the assistant answers', keywords: 'voice tone' },
        { id: 'agents', label: 'Agents', items: true, hint: 'Separe\'s own agents: the assistant, the AI actions and custom agents', keywords: 'bot custom agent evals background' }, { id: 'usage', label: 'Usage', when: (p) => p.can('analytics:read'), keywords: 'cost tokens spend' }, { id: 'calls', label: 'Calls', items: true, keywords: 'log conversations runs prompts' }] },
    { id: 'members', label: 'Members', icon: Users, group: 'People and access', hint: 'People with access and their roles', keywords: 'team users people',
      // TES-483: profiles of the members (the profiles module); every member sees the tab and edits their own.
      pages: [{ id: 'members', label: 'Members', items: true, parts: [{ id: 'member-emails', label: 'Member emails', perm: 'admin', hint: 'Who sees the email addresses of the members', keywords: 'address privacy hide show' }] },
        { id: 'invitations', label: 'Invitations', perm: 'admin', hint: 'People who have not joined yet', keywords: 'invite add person user' }, { id: 'roles', label: 'Roles', hint: 'What each role may do', keywords: 'permissions rights access custom role' },
        { id: 'two-factor', label: 'Two-factor', perm: 'admin', hint: 'Who must sign in with an authenticator app', keywords: '2fa mfa totp two-step verification authentication otp security login' }, { id: 'approvals', label: 'Approvals', hint: 'Who must approve what', keywords: 'review four eyes sign-off' },
        { id: 'profiles', label: 'Profiles', module: 'profiles', items: true, hint: 'What the members share about themselves', keywords: 'bio avatar photo author team page' }] }, // TES-825: Invitations is a tab of its own, not a tab inside Members. TES-881: Two-factor next to Roles, as in Organization settings
    // TES-561: preview links: every link of the project, and for admins who can share and the expiry settings.
    { id: 'preview-links', label: 'Preview links', icon: Link2, group: 'People and access', use: 'preview:share', hint: 'Links that show a draft or a release to someone without an account: who has one, when it ends, revoke',
      keywords: 'share draft review client',
      pages: [{ id: 'links', label: 'Links' }, { id: 'settings', label: 'Settings', perm: 'admin', hint: 'Who can share, and how long a link is valid', keywords: 'preview links expiry', parts: [{ id: 'pl-default', label: 'Default expiry', keywords: 'expiration days' }] }] },
    // TES-628: Connections connects external MCP clients; "Agents" is only Separe's own AI agents (Settings › AI › Agents).
    // TES-885: it stays here because it works without the ai module; both pages link to each other, and "agent" finds both.
    { id: 'api', label: 'API', icon: KeyRound, group: 'People and access', hint: 'Tokens, connections of MCP clients, MCP servers, the public API description (schema and llms.txt), CORS origins and webhooks',
      pages: [{ id: 'tokens', label: 'Tokens', use: 'admin', hint: 'Access of websites, scripts, robots and forms', keywords: 'api key secret bearer credentials' },
        { id: 'connections', label: 'Connections', hint: 'MCP clients and the public API description (schema.json and llms.txt)', parts: [
          { id: 'connect-agent', label: 'Connect an agent', hint: 'Claude Code, Cursor or any MCP client', keywords: 'ai agents mcp server chatgpt codex oauth' }, { id: 'api-public-description', label: 'Public API description', hint: 'Who can read the schema and the guide for agents', keywords: 'schema.json llms.txt openapi' }] },
        // TES-1012: also for people without the admin role who may manage them (a role with mcp:manage).
        { id: 'mcp-servers', label: 'MCP servers', module: 'mcp_servers', perm: 'mcp:manage', items: true, hint: 'Give an AI a part of the content: chosen document types, read only or drafts, with tokens of its own', keywords: 'mcp server ai agent chat assistant token website partner limited' },
        { id: 'cors', label: 'CORS origins', use: 'admin', hint: 'Which websites may call the API from a browser', keywords: 'cross-origin domain' }, { id: 'webhooks', label: 'Webhooks', use: 'admin', hint: 'HTTP requests when content changes', keywords: 'hook http post rebuild revalidate deploy event' }] },
    // TES-517 (A3): delivery only. The log and the suppression list are Insights › Email log (lib/tools.ts).
    { id: 'email', label: 'Email', icon: Mail, group: 'Delivery and extensions', perm: 'email:read', hint: 'How this project sends email: provider, sender, brand and look of emails, domain check and DKIM selector, sandbox, debug mode and the hourly limit', keywords: 'smtp mail',
      parts: [{ id: 'email-delivery', label: 'Delivery', hint: 'The email provider, its credentials and the sender', keywords: 'smtp resend postmark ses mailgun sendgrid brevo from reply-to' }, { id: 'email-branding', label: 'Look of emails', keywords: 'template brand colour logo footer' }, { id: 'email-domain', label: 'Domain check', hint: 'SPF, DKIM and DMARC records', keywords: 'dns spam' }, { id: 'email-sandbox', label: 'Sandbox', hint: 'Send every email to test addresses', keywords: 'staging test' }] },
    // TES-517 (A4): the project's module switches (they were at the bottom of General) and its plugins on one page, as in
    // Admin and the organization; a plugin's settings open with Configure on its card (settings/plugin-settings/<name>).
    // The notifications module: what leaves for a team chat, a webhook, email addresses or phones, and the scheduled digests.
    { id: 'notifications', label: 'Notifications', icon: BellRing, group: 'Delivery and extensions', perm: 'admin', module: 'notifications', hint: 'Send activity to Google Chat, Slack, Teams, Discord, a webhook, email addresses or SMS, as it happens or as a scheduled digest',
      keywords: 'alerts',
      pages: [{ id: 'rules', label: 'Rules', hint: 'Which activity goes to which channel', keywords: 'alerts events quiet hours' }, { id: 'channels', label: 'Channels', hint: 'Where notifications go: a team chat, any URL, email addresses or phones', keywords: 'slack teams discord google chat webhook sms' },
        { id: 'digests', label: 'Digests', items: 'sheet', hint: 'Scheduled summaries by email or chat', keywords: 'weekly daily report summary' }, { id: 'chat', label: 'Chat app', module: 'ai', hint: 'Ask the assistant from a team chat', keywords: 'slack teams google chat bot' }, { id: 'log', label: 'Delivery log', keywords: 'failed sent messages' }] },
    { id: 'plugins', label: 'Modules & plugins', icon: Puzzle, group: 'Delivery and extensions', use: 'admin', hint: 'Turn modules and plugins on or off for this project, and configure plugins', keywords: 'extensions features enable disable install addons' },
    { id: 'data', label: 'Data', icon: Database, group: 'Data and safety', hint: 'Datasets, backups, export and import',
      pages: [{ id: 'datasets', label: 'Datasets', use: 'admin', items: true, hint: 'Separate sets of content, public or private', keywords: 'environment staging production copy' }, { id: 'backups', label: 'Backups', use: 'admin', items: true, hint: 'Snapshots, targets and schedules', keywords: 'snapshot restore s3 recovery' },
        { id: 'transfer', label: 'Export / Import', keywords: 'download upload archive ndjson sanity migrate' }, { id: 'promote', label: 'Promote', use: 'admin', hint: 'Copy content to another dataset or another server', keywords: 'staging production deploy migrate' }] },
    // TES-517 (B14): every log's retention on one page (activity, analytics, email, AI, revision history and the Trash,
    // webhook deliveries, automation runs, form submissions); the values stay in their own settings.
    { id: 'retention', label: 'Data retention', icon: Timer, group: 'Data and safety', perm: 'admin', hint: 'How long each log, the revision history and the Trash are kept', keywords: 'delete old data gdpr privacy days',
      parts: [{ id: 'revision-history', label: 'Revision history', hint: 'How many revisions of a document always stay', keywords: 'versions' }] },
    // TES-700: client details (browser, system, device, country, a shortened or hashed IP), within the server's limits.
    { id: 'client-details', label: 'Client details', icon: Fingerprint, group: 'Data and safety', perm: 'admin', hint: 'What is recorded about the client of submissions, activity and token use: browser, system, device, country, a shortened or hashed IP', keywords: 'privacy gdpr user agent geoip' },
    // Readers of analytics see it too (read only): the routes take firewall:write or analytics:read (canReadFirewall).
    { id: 'firewall', label: 'Firewall', icon: BrickWallShield, group: 'Data and safety', module: 'firewall', hint: 'Block AI crawlers and scrapers, rate limit anonymous traffic, ban abusive addresses', keywords: 'bots waf ddos robots ip',
      when: (p) => p.can('firewall:write') || p.can('analytics:read') },
  ] satisfies NavNode<ProjectCtxValue>[],
}

/** The settings sections this person has in this project, each with the pages they have. */
export const visibleSettings = (p: ProjectCtxValue) => visible(SETTINGS, p)

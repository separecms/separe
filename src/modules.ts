// 0.17 contract between workstreams (owner: WS-C; used by WS-B for MCP tool sets and WS-D for the Studio navigation).
// Modules are parts of Separe's core: always installed (unlike plugins, which are extensions with their own versions and
// settings in Server admin › Modules & plugins), only switched on or off. While a module is off it has no Studio navigation entry, no
// settings section and no MCP tools. Its HTTP routes answer `404 module_disabled` with a hint saying how to turn it on,
// and its background jobs do not run.
//
// Most modules are off by default (owner decision 2026-11-10); `ai`, `forms`, `discussions` and `type_locks` are on by
// default (DEFAULT_ON). TES-684: type locks are on because nothing is locked until an admin locks a type or the schema
// says `options.locked`, and a module that is off would leave a schema's lock unenforced.
//
// The switch has three levels, each bounded by the one above (one resolver for modules and plugins: src/lib/switches.ts):
//   1. The instance: Server admin › Modules & plugins (`PATCH /v1/instance/modules`, MCP `update_settings` scope "instance", section
//      "modules") stores `{ "<module>": true | false }`. Default: DEFAULT_ON.
//   2. The organization: `settings.modules` = { "<module>": false } (`PATCH /v1/organizations/:oid/modules`) turns a module
//      off for its projects.
//   3. The project: `settings.modules` = { "<module>": false } (`PATCH /v1/projects/:pid/modules`) turns a module off for one project.
//      Neither an organization nor a project can turn on a module the level above does not enable.
//
// TES-537: instance-only modules (INSTANCE_ONLY) have the first level alone. `magic_link` is a way to sign in, and
// signing in happens before Separe knows the person's organizations or projects, so neither can decide about it: their
// switch maps refuse it, and their module lists leave it out (modulesView marks it `instanceOnly`). Its one write path is the
// Magic link switch of Server admin › Sign-in methods (`manage`), guarded against locking everyone out (src/auth/sign-in-methods.ts);
// the instance module switches refuse it (TES-687).
import type { App } from './server/context.ts'
import { SepareError } from './lib/errors.ts'
import { checkSwitchChanges, instanceSwitches, organizationOfProject, organizationSwitches, readSwitchMap, resolveSwitch, setInstanceSwitches, setOrganizationSwitches, type SwitchMap, type SwitchState } from './lib/switches.ts'

export const MODULES = ['ai', 'agents', 'forms', 'automations', 'notifications', 'digests', 'firewall', 'translation', 'analytics', 'profiles', 'calendar', 'comments', 'discussions', 'notes', 'feeds', 'type_locks', 'magic_link', 'reach_probe', 'client_details', 'preview_links', 'knowledge', 'chat'] as const
export type ModuleName = (typeof MODULES)[number]

/** `source` is the level that decided: the default, the instance, the organization or the project. */
export interface ModuleState extends SwitchState { name: ModuleName; /** 0.121: on by its own switches, but off because this required module is off */ missing?: ModuleName }

/** What each module adds, and what stays available while it is off (the Studio's Modules page and the MCP tools list it). */
export interface ModuleInfo {
  title: string
  /** modules-ui (TES-629): one line for lists (the Studio's rows); `description` has the full text. */
  summary: string
  description: string
  whenOff: string
  /** modules-ui: one or two short sentences on what stops while it is off (the Studio's confirmation before turning it off; tell the person before you turn it off). `whenOff` has the full text. */
  offSummary: string
  /** modules-ui: the group the Studio lists it under (MODULE_CATEGORIES). */
  category: ModuleCategory
  /** modules-ui: modules it needs to do anything (it can be switched on alone, but stays idle without them). Information only: no switch changes another. */
  requires?: ModuleName[]
  /** modules-ui: its guide, a docs path without `.md` (the Studio's Learn more opens /help/<docs>). */
  docs: string
  /** TES-537: the page that owns the switch (instead of a switch on the Modules page) */ manage?: { label: string; path: string }
}

/**
 * modules-ui: the groups of the Modules list, in the order the Studio shows them. A small, stable set: a new module
 * joins one of them; a new group needs a reason. Plugins have their own categories (the manifest's `category`).
 */
export const MODULE_CATEGORIES = [
  { id: 'ai', title: 'AI', description: 'Language models, the assistant and custom agents' },
  { id: 'content', title: 'Content and workflow', description: 'Planning, translating and automating content work' },
  { id: 'collaboration', title: 'Collaboration', description: 'Talking about content and the project with the team' },
  { id: 'website', title: 'Website and forms', description: 'What a website reads or sends besides content' },
  { id: 'insights', title: 'Insights', description: 'Traffic, performance and usage' },
  { id: 'security', title: 'Security and operations', description: 'Protecting the server and how people sign in' },
] as const
export type ModuleCategory = (typeof MODULE_CATEGORIES)[number]['id']

export const MODULE_INFO: Record<ModuleName, ModuleInfo> = {
  ai: { title: 'AI', summary: 'Language models, the assistant, AI actions and AI tools for agents', offSummary: 'AI screens, settings, AI actions and AI tools are hidden, and nothing calls a language model. Its settings and logs are kept, and turning it on again brings everything back.', category: 'ai', docs: 'guides/ai', description: 'Language models for the server and each project (Server admin › AI, Settings › AI), the AI assistant, instructions (the guidance every AI call follows), the ✨ AI actions and saved actions in the editor, AI steps in automations, translating with AI, the AI usage, log and conversations, and the AI tools for agents. Plugins that need a language model are off with it.',
    whenOff: 'Content, media, translating by hand or with a translation provider, and agents that connect over MCP keep working. No AI screen, setting, menu or tool shows, AI routes answer 404 module_disabled and nothing calls a language model.' },
  // TES-551 (M2): custom agents, background runs, held calls in Tasks, revert, the kill switches and the ai.agent
  // automation step. Instructions, the compiler, the assistant and AI actions stay in the `ai` module.
  agents: { title: 'AI agents', summary: 'Custom AI agents that run in the background, with budgets and approvals', offSummary: 'Custom agents stop running, and their screens, routes and tools are hidden. Their runs and settings are kept, and turning it on again brings everything back.', category: 'ai', requires: ['ai'], docs: 'guides/ai-agents', description: 'Custom AI agents that work in the background: each has its own instructions, tools, role, autonomy, budget and limits. Runs start from the Studio, over MCP or the API, or from an automation (the ai.agent step, also on a schedule); calls that need a person wait in Tasks, and a run can be undone. Kill switches pause every agent of the server, an organization or a project. Needs the AI module.',
    whenOff: 'The Studio assistant, AI actions, saved actions, instructions and agents that connect over MCP keep working; they are part of the AI module. Custom agents and their runs are kept but hidden and do not run; their routes and tools answer 404 module_disabled, and the ai.agent step is not offered.' },
  forms: { title: 'Forms and submissions', summary: 'Website forms, the Submissions screen and submission notifications', offSummary: 'The website\'s forms stop accepting submissions, and the Submissions screen and form settings are hidden. Stored submissions are kept, and turning it on again brings everything back.', category: 'website', docs: 'guides/forms', description: 'Website forms: the public intake endpoint, Submissions with statuses and export, form settings, submission notifications, the form tools for agents and the form triggers of automations.',
    whenOff: 'Form types stay in the schema and their submissions stay readable in Content for members. The intake answers 404 module_disabled, so the website\'s forms stop accepting submissions; the Submissions screen and form settings are hidden. Retention keeps deleting submissions past their retention period.' },
  automations: { title: 'Automations', summary: 'Visual flows with triggers, steps, approvals and runs', offSummary: 'Automations stop running, and their screens and tools are hidden. The flows and their runs are kept, and turning it on again brings everything back.', category: 'content', docs: 'guides/automations', description: 'Visual automation flows: triggers, steps, approvals, runs and alerts.',
    whenOff: 'Webhooks, scheduled publishing and releases keep working. Automations are kept but do not run, and their screens and tools are hidden. Waiting runs continue when it is on again; schedules and date-relative triggers that come due meanwhile are skipped.' },
  // Admin-defined rules that send chosen activity to channels outside Separe (src/notifications/). Not a person's own
  // notifications (Account › Notifications, core): those never depend on this module.
  notifications: { title: 'Notifications', summary: 'Send chosen activity to chats, webhooks, email addresses and SMS', offSummary: 'No activity is sent to channels, and the Notifications pages, routes and tools are hidden. Channels, rules and the delivery log are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/notification-channels',
    description: 'Rules that send chosen activity of the server, an organization or a project to channels outside Separe: a chat (Google Chat, Slack, Microsoft Teams, Discord) or any URL as signed JSON over a webhook, email addresses through the email pipeline, and text messages through Twilio, Vonage or an HTTP gateway (with a daily cap). A rule names the activity (actions with wildcards, document types, datasets, who acted), its channels, a message template, a burst window, a limit per hour and quiet hours, and sends only what its level\'s administrators read in their activity log; private types stay out unless the rule opts in. Deliveries retry with backoff and are logged; a channel that keeps failing pauses itself. The notification tools for agents preview a rule on recent activity before it is saved.',
    whenOff: 'A person\'s own notifications (the bell, Account › Notifications and their emails) keep working: they are not part of this module. No activity is sent to channels, the Notifications pages and tools are hidden, and the routes answer 404 module_disabled. Channels, rules and the delivery log are kept; deliveries that wait go out when it is on again.' },
  // TES-819: digests an administrator defines (src/digest/). A person's own daily digest (Account › Notifications) is core
  // and never depends on this module.
  digests: { title: 'Digests', summary: 'Scheduled email digests of a project, organization or server for chosen people', offSummary: 'No defined digest is sent and its pages and tools are hidden; definitions and history are kept. A person\'s own daily digest keeps working.', category: 'collaboration', docs: 'guides/digests',
    description: 'Digests an administrator defines for a project or an organization, and instance admins for the server: a name, sections (the dashboard widgets that can tell what happened in a period: tasks, recent edits, submissions, activity, project health, API traffic, AI runs, agent goals, AI spend, automation runs, comments waiting for you, email delivery, saved views, plugin sections, a note; for the server its health, backups, disk and updates), the recipients (people and roles the administrator names, or members who subscribe) and a schedule (daily, weekly, monthly or a cron expression, at most four runs a day, quiet weekdays, at the hour in each recipient\'s own time zone). At each run every recipient gets a digest rendered with their own access: a section they may not see is left out, and nobody gets an empty digest. Every recipient can unsubscribe with one click, and an administrator cannot subscribe them again. Every digest of a place can be paused at once. Preview, a test to yourself, a dry run of a send and the history of every run are in the Studio, the digest tools for agents and separe digest.',
    whenOff: 'A person\'s own daily digest (Account › Notifications) keeps working: it is not part of this module. No defined digest is sent, the Digests pages and tools are hidden, and the routes answer 404 module_disabled. Definitions, subscriptions and the history are kept; runs that came due meanwhile are skipped.' },
  firewall: { title: 'Firewall', summary: 'Request rules, bot lists, rate limits and bans', offSummary: 'Requests are served without the firewall\'s rules, lists and bans. The rules are kept, and turning it on again brings everything back.', category: 'security', docs: 'self-hosting/firewall', description: 'Request rules, bot and AI-crawler lists, rate limits and bans for the API and the website.',
    whenOff: 'Requests are served without these rules; sign-in protection and per-token rate limits keep working.' },
  translation: { title: 'Translation workflow', summary: 'Translation jobs, review and a glossary', offSummary: 'Translation jobs, review and the glossary are hidden. Their data is kept, and turning it on again brings everything back.', category: 'content', docs: 'guides/localization', description: 'Translation jobs (with the server\'s AI or an agent), review and the glossary.',
    whenOff: 'Localized fields, translating by hand, with AI or with an agent, and the UI dictionary keep working.' },
  analytics: { title: 'Analytics', summary: 'Request log, traffic and performance charts, alerts', offSummary: 'Requests are no longer logged or charted. The data logged so far is kept, and turning it on again brings everything back.', category: 'insights', docs: 'self-hosting/analytics', description: 'Request log, traffic and performance rollups, query and agent analytics, alerts.',
    whenOff: 'The API serves as before; requests are not logged or charted. Organization quotas still count requests.' },
  profiles: { title: 'User profiles', summary: 'Profiles for Studio users, public author pages for websites', offSummary: 'Profile screens and tools are hidden, and no profile is readable from a website. Stored profiles are kept, and turning it on again brings everything back.', category: 'website', docs: 'guides/profiles', description: 'A profile for every Studio user (display name, avatar, bio, title, links, pronouns, locale and time zone) with a visibility per field, custom profile fields from the project schema, public profiles and author archives for websites (the profiles API, -> on user fields in GROQ), and the profile tools for agents.',
    whenOff: 'Accounts, members and `user` fields keep working: a user reference holds the user id and does not resolve in GROQ. Stored profiles are kept; the profile screens, routes and tools are hidden, and no profile is readable from a website.' },
  calendar: { title: 'Publishing calendar', summary: 'A calendar of scheduled, planned and published content', offSummary: 'The Calendar screen and its tools are hidden, and calendar feeds stop answering. Schedules keep running, and turning it on again brings everything back.', category: 'content', docs: 'guides/calendar', description: 'A calendar of content by day: scheduled publishes and unpublishes, releases, drafts with a planned date and published content, in month, week and list views with filters, coloured by status; drag to reschedule, plan a draft on a day, the days with nothing planned, the calendar tools for agents and a private iCal feed per person.',
    whenOff: 'Scheduled publishing, releases and the planned date fields keep working, and schedules run as before. The Calendar screen, its routes and tools are hidden, and calendar feeds answer 404 until it is on again (feeds are kept).' },
  comments: { title: 'Comments', summary: 'Comment threads on documents, with mentions and notifications', offSummary: 'The comments panel, comment counts, notifications and emails are hidden or stop. Stored comments are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/comments', description: 'Private comment threads on documents of every type except forms (options.comments: false in the schema turns them off for a type), in the editor\'s side panel, on the whole document, a field or a block: replies, @mentions of people who can read the document, resolve and reopen, the Trash, in-app notifications and emails of comments, comment counts in the document list, and the comment tools for agents. Mentions of people in the text of a page notify without it (the bell then lists only them). Comments are never part of the content, GROQ or the public API.',
    whenOff: 'Content and the types\' comments option stay as they are. The comments panel, the counts, comment notifications and the comment tools are hidden, the comment routes answer 404 module_disabled (the route of a person\'s notifications stays) and no comment email is sent. People mentioned in page text are still notified: the bell stays and lists only those. Stored comments are kept, and their Trash still empties on the retention schedule; a person can still turn comment emails off in Account › Notifications.', },
  // TES-585: a forum per project. It reuses the comments engine (posts are comments anchored to the project) but does
  // not need the comments module: the two switches are independent.
  discussions: { title: 'Discussions', summary: 'A forum for each project\'s team', offSummary: 'The Discussions screen, its notifications and emails are hidden or stop. Stored discussions are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/discussions', description: 'A forum for each project\'s team: discussions with a title and a first post, replies, optional categories, pinned and locked threads, an answer marked on a question, follow and unread state, search and "Waiting for me". Posts use the comment editor: formatting, @mentions of people with access, files, reactions, edits and the Trash. Followers get notifications and emails of new replies (Account › Notifications). Discussions are private to the project\'s members, never part of the content, GROQ or the public API, and travel in snapshots and server backups. It does not need the Comments module.',
    whenOff: 'Content and comments on documents keep working. The Discussions screen, its counts and notifications, the discussion routes (404 module_disabled) and the discussion tools are hidden, and no discussion email is sent. Stored discussions, posts and files are kept, and the Trash still empties on the retention schedule.', },
  // TES-586: project notes. Independent of the comments module: a note's discussion uses the comments engine either way.
  notes: { title: 'Notes', summary: 'Private team notes in notebooks, linked to documents', offSummary: 'The Notes screen and note reminders are hidden or stop. Stored notes are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/notes', description: 'Project notes for the team: notebooks, notes written in the page editor (images, mentions of people and documents, history with versions to compare), each personal to its author or shared with the project, pinned to the top, linked to documents, with followers who hear about changes and comments, reminders, and a discussion below each note with replies, reactions and files. The Notes screen, the note tools for agents and the notes API. Notes are private: never on a website, in a public query, llms.txt, a sitemap, a webhook or the search index.',
    whenOff: 'Stored notes, notebooks, their discussions, subscribers and reminders are kept but hidden: the Notes screen and the note tools disappear, the notes routes answer 404 module_disabled and no reminder or note email is sent. Snapshots and server backups keep them. The comments module is not needed for a note\'s discussion, and turning notes off does not change comments on documents.', },
  // 0.99 (TES-557): RSS, Atom and JSON Feed for the website: site-wide, per type, per term and per author, with WebSub.
  feeds: { title: 'Feeds', summary: 'RSS, Atom and JSON Feed of the website\'s content, with WebSub', offSummary: 'The feeds stop answering, and Settings › Feeds is hidden. The feed settings are kept, and turning it on again brings everything back.', category: 'website', docs: 'guides/feeds',
    description: 'RSS 2.0, Atom 1.0 and JSON Feed 1.1 feeds of published content: one for the whole site, one per document type under its archive path, and optionally one per taxonomy term and per author, per site and language. Types opt in (Settings › Feeds or options.feed in the schema); items carry the summary, or the full text as HTML where a feed turns it on. A WebSub hub hears about every publish. The feeds are cached, with ETag and Last-Modified, and the website serves them (an SDK helper or a rewrite) or Separe does.',
    whenOff: 'Content, URLs, the sitemap and options.feed in the schema stay as they are. The feed routes answer 404 module_disabled, Settings › Feeds and the feeds settings section are hidden, and no WebSub ping is sent. The feed settings are kept.' },
  // TES-684: locking a document type (src/content/type-lock.ts). On by default (see the top of this file).
  type_locks: { title: 'Type locks', summary: 'Lock a document type so its documents are read-only for everyone', offSummary: 'No document type is locked any more: every write to their documents is allowed again. The locks are kept, and turning it on again restores them.', category: 'content', docs: 'guides/content-modeling',
    description: 'Lock a document type whose documents are finished (published policies, a past event\'s archive): every write to its documents is refused for everyone, admins, tokens, agents, automations, releases, schedules and imports included (409 document_type_locked), while reads, delivery, comments and discussions keep working. The schema locks a type with options.locked: true; a project admin locks or unlocks it in the Studio (Schema › the type, or the notice on its documents), over the API (PUT /v1/projects/<project>/type-locks/<type>) or MCP (set_type_locked), also for a while ("unlocked until 15:00"). Turning the module off unlocks every locked type in effect.',
    whenOff: 'Every type is writable: no write is refused because of a lock, the Studio shows no padlock, notice or lock control, the type lock routes answer 404 module_disabled and the lock tools are hidden. options.locked stays valid in the schema (a deploy warns that it has no effect), and the Studio\'s locks are kept: turning the module on again restores them.' },
  // TES-700: more about the client of form submissions, activity entries, sessions and token use.
  // Off by default; a setting per area (forms, security), the IP mode (hashed or truncated, never the full address) and
  // a retention, at every level of the switch (src/client-details/settings.ts).
  client_details: { title: 'Client details', summary: 'Browser, device, country and a short IP of submissions, activity and token use', offSummary: 'Nothing more about the client is recorded. Details recorded so far stay until their retention ends, and turning it on again shows them.', category: 'security', docs: 'guides/client-details',
    description: 'Records more about the client of an event: the browser, operating system and device type (from the user agent), the country (from a trusted proxy\'s geo header or the local GeoIP database, SEPARE_GEOIP_DB), the IP address truncated (the last IPv4 octet and the last 80 IPv6 bits dropped) or as a keyed hash, never in full, and the screen size a website sends with a form. Two areas, each with its own switch: forms (each submission, shown in Submissions) and security (device and country of every activity entry made in a request, the country of each session, and the client of the last use of project tokens, personal tokens and OAuth connections). The instance sets the most identifying IP mode and the longest retention; organizations and projects choose within them. Agents read browser, system, device and country, never the address.',
    whenOff: 'Submissions keep the keyed hash of the sender\'s IP and the user agent as before, and sign-ins keep their device and the proxy\'s country in the activity log. Nothing else about the client is recorded and its settings show only the IP address choice, which the activity log, the analytics request log, sessions and token use follow either way; details recorded earlier are still shown and deleted when their retention ends.' },
  // TES-561: preview links: a document's draft or a release, shared with someone who has no account. The link opens a
  // read-only page on this server (GET /preview/<token>), so it has a public endpoint: off by default.
  preview_links: { title: 'Preview links', summary: 'Share a draft or a release with someone who has no account, as a read-only page', offSummary: 'Every preview link stops opening, and sharing, the links screen and the link tools are hidden. Links are kept: the valid ones open again when it is on.', category: 'content', docs: 'guides/preview-links',
    description: 'A member with the preview:share permission shares the draft of a document, or a content release, with a person who has no account (a client, a reviewer): a link with an expiry that opens a read-only page on this server, without the Studio and without a website. The page shows the document as it reads (rich text, images, fields with their labels, a language switch) or the documents of the release as they will be once it is published. Links are managed per document, per release and for the whole project (Settings › Preview links): label, expiry, revoke, opens. The project sets the default and the longest expiry and whether releases can be shared. Agents use the preview link tools.',
    whenOff: 'Drafts, releases and draft previews on the website (Presentation, draft mode) keep working. Every preview link answers like an unknown link, the Share preview action, Settings › Preview links and the link tools are hidden, and the preview link routes answer 404 module_disabled. Stored links are kept and still expire; the ones that are still valid open again when the module is on.' },
  // TES-763 (M2): compiled knowledge: knowledge bases of hand-written (later built) entries that agents read through an
  // outline first. No embeddings: exact answers by keyword search and GROQ. Passages and file text (M1) are core.
  knowledge: { title: 'Knowledge bases', summary: 'Compiled knowledge: one clean entry per topic, with an outline agents read first', offSummary: 'The Knowledge screen, the knowledge tools and the outline in the assistant\'s prompt are hidden. Entries and settings are kept, and turning it on again brings everything back.', category: 'ai', docs: 'guides/knowledge',
    description: 'Knowledge bases for agents and people: a base (a name, a purpose, its sources as GROQ filters over datasets, a target dataset) holds entries, one clean document per topic, in a tree with a path, a summary, a core or peripheral tag, the body, critical facts and citations of the source passages they state. ' +
      'Agents read the outline (every entry\'s path, title and summary) first, then open the entries they need, and search them by words; the assistant and custom agents get the outline in their prompt. An entry says when a source it cites changed after it was written. Entries are ordinary documents of the built-in type knowledgeEntry: the editor, history, review and permissions work as for any document.',
    whenOff: 'Passages, file text and search keep working. The knowledgeEntry type leaves the schema (its documents are kept, unreadable until the module is on again), the Knowledge screen and settings, the knowledge routes (404 module_disabled) and tools are hidden, and no outline goes into a prompt. The knowledge base settings are kept.' },
  // TES-833: team chats (Google Chat first): people talk to the assistant and decide Needs you items from a chat app.
  // It receives requests from the internet (the platform's events) and spends AI on them: off by default.
  chat: { title: 'Chat channels', summary: 'Talk to the assistant and decide approvals from Google Chat', offSummary: 'The chat app stops answering and sends nothing, and Settings › AI › Chat channels is hidden. Connections and linked accounts are kept, and turning it on again brings everything back.', category: 'ai', requires: ['ai'], docs: 'guides/chat-channels',
    description: 'Connect a project to a chat app (Google Chat first). A person links their chat account once with a one-time code from Account › Chat accounts; after that, they ask the AI assistant in a direct message (or, when the connection allows it, in a shared space) and it answers with their own access, streamed into the thread. Items that wait for them in Needs you arrive as cards they approve or reject (with a reason) in the direct message. People who have not linked an account get instructions and nothing else. The platform\'s requests are verified, rate limited and deduplicated; the app\'s key is stored encrypted. Notification rules can also send to a chat space through a connection. Needs the AI module.',
    whenOff: 'The assistant in the Studio and over MCP keeps working. The chat app\'s events answer 404 module_disabled, nothing is sent to chat, Settings › AI › Chat channels and the chat tools are hidden. Connections and linked accounts are kept; a person can still see and remove their linked accounts in Account › Chat accounts.' },
  magic_link: { title: 'Magic link', summary: 'Sign in with a link sent by email', offSummary: 'Sign-in links stop working, and links sent earlier expire at once. People sign in with their password.', category: 'security', docs: 'guides/sign-in-methods', description: 'Sign in with a link sent by email instead of a password: single use, valid for 15 minutes and only in the browser that asked for it, with two-factor authentication when the account has it. Invitations can be accepted without choosing a password. Needs an email transport that delivers (Server admin › Email). For the whole server only: sign-in happens before any organization or project applies.',
    whenOff: 'People sign in with their password. Links sent earlier stop working. It cannot be turned off while password sign-in is off (that would lock everyone out): turn password sign-in on first in Server admin › Sign-in methods.',
    manage: { label: 'Sign-in methods', path: '/instance/sign-in' } },
  reach_probe: { title: 'Reachability probe', summary: 'Let other Separe servers check their address from outside through this one', offSummary: 'Other Separe servers can no longer use this server to check their address from outside. This server\'s own check keeps working.', category: 'security', docs: 'self-hosting/site-address', description: 'This server answers POST /v1/reach-probe for other Separe servers: their Check from outside (Server admin › Site address) asks it to fetch http://<their host>/.well-known/separe-check/<token> over IPv4 and IPv6, and gets back only the status, whether the token matched and the time. Public addresses only, port 80 and one redirect to the same path over HTTPS, 5 seconds with the DNS lookup, 10 checks per client network and 20 connections per address in 10 minutes, nothing logged or stored. Turn it on only on a server that should be someone\'s probe; Separe\'s own Check from outside does not need it.',
    whenOff: 'POST /v1/reach-probe answers 404 module_disabled. This server\'s own Check from outside keeps working with its probe URL (Server admin › Site address).',
    manage: { label: 'Site address', path: '/instance/site' } }, // TES-629: its switch is on Server admin › Site address (Check from outside)
}

/** TES-537: modules decided by the instance alone (no organization or project level). */
export const INSTANCE_ONLY: readonly ModuleName[] = ['magic_link', 'reach_probe'] // TES-399: the probe serves the internet, not a project
export const isInstanceOnly = (name: string) => (INSTANCE_ONLY as readonly string[]).includes(name)
/** The modules an organization or a project can decide about. */
export const SCOPED_MODULES: readonly ModuleName[] = MODULES.filter((m) => !isInstanceOnly(m))

/** Modules that are on until an admin turns them off. */
const defaultOn: ModuleName[] = ['ai', 'forms', 'discussions', 'type_locks'] // TES-634: Discussions on by default; TES-684: type locks
export const DEFAULT_ON: readonly ModuleName[] = defaultOn
/** Tests: change which modules are on by default (test/all-modules.ts). A stored setting still wins. */
export function setModuleDefaults(on: readonly ModuleName[]) { defaultOn.splice(0, defaultOn.length, ...on) }

function state(app: App, name: ModuleName, projectId?: string, organizationId?: string | null, /** TES-531: the project's switches as a change would leave them */ projectModules?: unknown): ModuleState {
  const own = ownState(app, name, projectId, organizationId, projectModules)
  // 0.121: `requires` is enforced: a module whose required module is off where it is asked about is off too
  // (agents without ai). `missing` names the module to turn on.
  if (own.enabled) for (const r of MODULE_INFO[name].requires ?? []) {
    if (!state(app, r, projectId, organizationId, projectModules).enabled) return { ...own, enabled: false, missing: r }
  }
  return own
}
function ownState(app: App, name: ModuleName, projectId?: string, organizationId?: string | null, projectModules?: unknown): ModuleState {
  if (isInstanceOnly(name)) return { name, ...resolveSwitch(name, { instance: instanceSwitches(app, 'modules') }, { instance: DEFAULT_ON.includes(name) }) }
  const oid = organizationId ?? (projectId ? organizationOfProject(app, projectId) : null)
  return { name, ...resolveSwitch(name, {
    instance: instanceSwitches(app, 'modules'),
    organization: organizationSwitches(app, oid, 'modules'),
    ...(projectId ? { project: readSwitchMap(projectModules !== undefined ? projectModules : app.admin.project(projectId)?.settings.modules) } : {}),
  }, { instance: DEFAULT_ON.includes(name) }) }
}

/** Whether a module is on, for the instance, an organization (`organizationId`) or one project (`projectId`, through its organization). */
export function moduleEnabled(app: App, name: ModuleName, projectId?: string, organizationId?: string | null): boolean {
  return state(app, name, projectId, organizationId).enabled
}

/**
 * TES-608: a resolver for many projects whose stored switches are at hand (`settings.modules` of the project and of
 * its organization, e.g. read in one query): reads the instance switches once, then needs no look-up per project.
 */
export function moduleResolver(app: App, name: ModuleName): (stored: { project: unknown; organization: unknown }) => boolean {
  const instance = instanceSwitches(app, 'modules')
  if (isInstanceOnly(name)) { const on = resolveSwitch(name, { instance }, { instance: DEFAULT_ON.includes(name) }).enabled; return () => on }
  return (stored) => resolveSwitch(name, { instance, organization: readSwitchMap(stored.organization), project: readSwitchMap(stored.project) }, { instance: DEFAULT_ON.includes(name) }).enabled
}

/** TES-531: whether a module would be on in a project with these project switches (a settings change not saved yet). */
export function moduleEnabledWith(app: App, name: ModuleName, projectId: string, projectModules: unknown): boolean {
  return state(app, name, projectId, undefined, projectModules).enabled
}

/** Every module and its state. The project view (`GET /v1/projects/:pid`) returns it as `modules`; the organization view with `organizationId`. */
export function moduleStates(app: App, projectId?: string, organizationId?: string | null): ModuleState[] {
  return MODULES.map((name) => state(app, name, projectId, organizationId))
}

/**
 * The body of a module switch write: `{ "<module>": true | false | null }` (400 bad_request for an unknown module). An
 * organization or a project (`level`) cannot name an instance-only module (400 instance_only_module).
 */
export function checkModuleChanges(v: unknown, level: 'instance' | 'organization' | 'project' = 'instance'): Partial<Record<ModuleName, boolean | null>> {
  if (level !== 'instance' && v && typeof v === 'object' && !Array.isArray(v)) {
    const only = Object.keys(v).filter(isInstanceOnly)
    if (only.length) throw new SepareError(400, 'instance_only_module', `${only.map((m) => MODULE_INFO[m as ModuleName].title).join(', ')} is decided for the whole server only`, {
      details: { modules: only, allowed: [...SCOPED_MODULES] },
      hint: `${only.includes('magic_link') ? 'Sign-in happens before an organization or project applies. An instance admin switches it in Server admin › Sign-in methods (MCP update_settings { scope: "instance", section: "signin" })' : 'An instance admin switches it in Server admin › Site address, Check from outside (MCP update_settings { scope: "instance", section: "modules" })'}. An ${level} decides about: ${SCOPED_MODULES.join(', ')}` })
  }
  return checkSwitchChanges(v, MODULES, 'modules') as Partial<Record<ModuleName, boolean | null>>
}

/** Change the instance's modules: `{ "<module>": true | false }`, null back to the default. `replace` stores exactly this map. */
export function setInstanceModules(app: App, changes: Partial<Record<ModuleName, boolean | null>>, o: { replace?: boolean } = {}): SwitchMap | null {
  return setInstanceSwitches(app, 'modules', changes as Record<string, boolean | null>, o)
}

/** A complete switch map: the named modules on, every other one off (the demo seed, tests; store it with `replace`). */
export const onlyModules = (on: readonly string[]): Record<ModuleName, boolean> => Object.fromEntries(MODULES.map((m) => [m, on.includes(m)])) as Record<ModuleName, boolean>

/** Change the modules an organization turns off for its projects: `{ "<module>": false }`; true or null inherits again. */
export function setOrganizationModules(app: App, organizationId: string, changes: Partial<Record<ModuleName, boolean | null>>, o: { replace?: boolean } = {}): SwitchMap | null {
  return setOrganizationSwitches(app, organizationId, 'modules', changes as Record<string, boolean | null>, o)
}

/**
 * TES-677: change a project's modules (`PATCH /v1/projects/:pid/modules`): `{ "<module>": true | false }`, null takes the
 * default again. Returns the stored map.
 */
export function setProjectModules(app: App, projectId: string, changes: Partial<Record<ModuleName, boolean | null>>): SwitchMap | null {
  const next: SwitchMap = { ...(readSwitchMap(app.project(projectId).settings.modules) ?? {}) }
  for (const [k, v] of Object.entries(changes)) { if (v === null) delete next[k]; else next[k] = v as boolean }
  const stored = Object.keys(next).length ? Object.fromEntries(Object.entries(next).sort(([x], [y]) => x.localeCompare(y))) : null
  app.admin.updateProject(projectId, { settings: { modules: stored } as never })
  return stored
}

/** Validate `settings.modules` of a project settings patch (an import or a restore): { "<module>": boolean }. */
export function checkModuleSettings(v: unknown): Partial<Record<ModuleName, boolean>> | undefined {
  if (v === undefined || v === null) return undefined
  const changes = checkModuleChanges(v, 'project')
  return Object.fromEntries(Object.entries(changes).filter(([, x]) => x !== null)) as Partial<Record<ModuleName, boolean>>
}

/** The `404 module_disabled` error for a module that is off (instance-wide or for this project). */
export function moduleDisabled(name: ModuleName, projectId?: string): SepareError {
  if (isInstanceOnly(name)) {
    return new SepareError(404, 'module_disabled', `${MODULE_INFO[name].title} is off on this server`, { details: { module: name },
      hint: name === 'magic_link' ? 'Sign in with your email and password. An instance admin turns sign-in links on in Server admin › Sign-in methods (MCP update_settings { scope: "instance", section: "signin", value: { "magic_link": true } })' : `An instance admin turns it on in Server admin › ${MODULE_INFO[name].manage?.label ?? 'Modules & plugins'} (MCP update_settings { scope: "instance", section: "modules", value: { "${name}": true } })` })
  }
  const inst = projectId ? 'for this instance or project' : 'for this instance'
  return new SepareError(404, 'module_disabled', `The ${MODULE_INFO[name].title} module is off ${inst}`, {
    details: { module: name, ...(projectId ? { projectId } : {}) },
    hint: `An instance admin turns it on in Server admin › Modules & plugins (MCP update_settings { scope: "instance", section: "modules", value: { "${name}": true } }); an organization administrator can turn it off for the organization (PATCH /v1/organizations/<id>/modules) and a project admin per project (PATCH /v1/projects/<project>/modules { "modules": { "${name}": false } })`,
  })
}

/**
 * 0.121: `404 module_disabled` for a module that is off where it is asked about; when its own switches leave it on but a
 * module it requires is off (agents without ai), the answer names that module and how to turn it on.
 */
export function moduleOff(app: App, name: ModuleName, projectId?: string): SepareError {
  const missing = state(app, name, projectId).missing
  if (!missing) return moduleDisabled(name, projectId)
  const e = moduleDisabled(missing, projectId)
  return new SepareError(404, 'module_disabled', `The ${MODULE_INFO[name].title} module needs the ${MODULE_INFO[missing].title} module, which is off ${projectId ? 'for this instance or project' : 'for this instance'}`, {
    details: { module: name, requires: missing, ...(projectId ? { projectId } : {}) }, hint: `Turn the ${MODULE_INFO[missing].title} module on: ${e.hint}` })
}

/** Throws `404 module_disabled` unless the module is on. */
export function requireModule(app: App, name: ModuleName, projectId?: string) {
  if (!moduleEnabled(app, name, projectId)) throw moduleOff(app, name, projectId)
}

/** The module a request path belongs to (route gate in src/server/http.ts). `projectId` is set for project routes. */
// Project rules capture the project id as group 1; instance rules have no capture group.
// TES-586: a rule's third item names modules that also open the routes (comment routes serve a note's discussion while
// the notes module is on, without the comments module; src/comments/service.ts then serves only notes).
const ROUTE_RULES: [RegExp, ModuleName, ModuleName[]?][] = [
  [/^\/v1\/projects\/([^/]+)\/(?:automations|automation-runs|automation-secrets|automation-alerts)(?:\/|$)/, 'automations'],
  [/^\/p\/([^/]+)\/[^/]+\/automations\//, 'automations'],
  // The notifications module: the channels, rules and delivery log of a project and of the server. An organization's
  // (/v1/organizations/:oid/notification-*) are checked by their routes at the organization's level.
  [/^\/v1\/projects\/([^/]+)\/notification-(?:channels|rules|deliveries)(?:\/|$)/, 'notifications'],
  [/^\/v1\/instance\/notification-(?:channels|rules|deliveries)(?:\/|$)/, 'notifications'],
  // TES-819: the digests of a project and the sources they can use. An organization's (/v1/organizations/:oid/digests…)
  // are checked by their routes at the organization's level; a person's own list (/v1/auth/digests) too.
  [/^\/v1\/projects\/([^/]+)\/digest(?:s|-sources)(?:\/|$)/, 'digests'],
  // TES-833: chat channels: a project's connections and the platform's events (the events route verifies its own requests).
  // A person's chat accounts (/v1/auth/chat-links) stay core, so anyone can always unlink.
  [/^\/v1\/projects\/([^/]+)\/chat-connections(?:\/|$)/, 'chat'],
  [/^\/p\/([^/]+)\/[^/]+\/chat\//, 'chat'],
  [/^\/v1\/auth\/chat-link-codes(?:\/|$)/, 'chat'],
  [/^\/v1\/projects\/([^/]+)\/analytics(?:\/|$)/, 'analytics'],
  [/^\/v1\/instance\/analytics(?:\/|$)/, 'analytics'],
  [/^\/v1\/projects\/([^/]+)\/firewall(?:\/|$)/, 'firewall'],
  [/^\/v1\/instance\/firewall(?:\/|$)/, 'firewall'],
  [/^\/v1\/projects\/([^/]+)\/translation(?:\/|$)/, 'translation'],
  // 0.54: AI. Server admin › AI with its usage, log and conversations; a project's AI settings, usage and log; the assistant;
  // the ✨ agent actions. `…/agent/status` stays core: it tells the Studio why AI is unavailable (reason module_disabled).
  [/^\/v1\/projects\/([^/]+)\/ai(?:\/|$)/, 'ai'],
  [/^\/p\/([^/]+)\/[^/]+\/ai\/assistant(?:\/|$)/, 'ai'],
  [/^\/p\/([^/]+)\/[^/]+\/agent\/action(?:\/|$)/, 'ai'],
  [/^\/v1\/instance\/ai(?:\/|$)/, 'ai'],
  [/^\/v1\/organizations\/[^/]+\/ai(?:\/|$)/, 'ai'], // TES-551: organization instructions
  // 0.54: Forms and submissions: the public intake, Submissions API (submissions, status, export), form specs and settings.
  // Private asset URLs (`…/assets/private-url/…`, `/files/private/…`) stay core: private datasets use them too.
  [/^\/p\/([^/]+)\/[^/]+\/forms(?:\/|$)/, 'forms'],
  [/^\/v1\/projects\/([^/]+)\/forms(?:\/|$)/, 'forms'],
  // TES-483: user profiles: the account part, the project part (Studio) and the website's read routes.
  [/^\/v1\/projects\/([^/]+)\/profiles(?:\/|$)/, 'profiles'],
  [/^\/p\/([^/]+)\/[^/]+\/profiles(?:\/|$)/, 'profiles'],
  [/^\/v1\/profiles(?:\/|$)/, 'profiles'],
  // TES-501: the publishing calendar: the calendar of a dataset, its saved views, the feeds of a project and the
  // feed URL itself. `/v1/calendar/feeds` (a person's own feeds: list and revoke) stays core, so a feed can always be revoked.
  [/^\/p\/([^/]+)\/[^/]+\/calendar(?:-feed)?(?:\/|$)/, 'calendar'],
  [/^\/v1\/projects\/([^/]+)\/calendar(?:\/|$)/, 'calendar'],
  // TES-521: comments: the threads of a dataset. Comment emails are switched in Account › Notifications
  // (/v1/auth/notifications, core), so anyone can always turn them off. TES-482 (N3): a person's
  // notifications (/v1/projects/:pid/comments/notifications) are core: page mentions notify while the module is off, and
  // the list then holds only them (CommentService.notifications).
  [/^\/p\/([^/]+)\/[^/]+\/comments(?:\/|$)/, 'comments', ['notes']],
  [/^\/v1\/projects\/([^/]+)\/comments(?!\/notifications(?:\/|$))(?:\/|$)/, 'comments'],
  // TES-586: notes: the notes of a dataset (data plane).
  [/^\/p\/([^/]+)\/[^/]+\/notes(?:\/|$)/, 'notes'],
  // TES-585: project discussions (project-level routes; a person's notifications stay core, see comments above).
  [/^\/v1\/projects\/([^/]+)\/discussions(?:\/|$)/, 'discussions'],
  // 0.99 (TES-557): feeds: the feeds of a dataset (public) and the project's feed settings.
  [/^\/p\/([^/]+)\/[^/]+\/feeds(?:\/|$)/, 'feeds'],
  [/^\/v1\/projects\/([^/]+)\/feeds(?:\/|$)/, 'feeds'],
  // TES-684: the type locks of a project (reading and changing them).
  [/^\/v1\/projects\/([^/]+)\/type-locks(?:\/|$)/, 'type_locks'],
  // TES-537: requesting and using a sign-in link (instance-only). Server admin › Sign-in methods (/v1/instance/sign-in-methods) stays core.
  [/^\/v1\/auth\/magic-link(?:\/|$)/, 'magic_link'],
  // TES-399: the reachability probe this server offers to others (instance-only, off by default).
  [/^\/v1\/reach-probe(?:\/|$)/, 'reach_probe'],
  // TES-700: the client details settings (…/client-details) are core: TES-838, their `ip` is the IP policy of every log
  // and works while the module is off; src/server/routes/client-details.ts refuses the module's other keys then.
  // TES-561: preview links: creating and managing them, and the project's settings. The public page (/preview/<token>)
  // names no project in its path: src/preview-links/service.ts answers like an unknown link while the module is off.
  [/^\/v1\/projects\/([^/]+)\/preview-links(?:\/|$)/, 'preview_links'],
  // TES-763 (M2): knowledge bases (settings, outline, entries, search). Passages and file text (/p/…/passages, …/file-text) are core.
  [/^\/v1\/projects\/([^/]+)\/knowledge(?:\/|$)/, 'knowledge'],
]

const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

export function moduleForPath(path: string): { module: ModuleName; projectId?: string; also?: ModuleName[] } | null {
  for (const [re, module, also] of ROUTE_RULES) {
    const m = re.exec(path)
    if (m) return { module, ...(m[1] ? { projectId: safeDecode(m[1]) } : {}), ...(also ? { also } : {}) }
  }
  return null
}

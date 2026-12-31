// 0.17 contract between workstreams (owner: WS-C; used by WS-B for MCP tool sets and WS-D for the Studio navigation).
// Modules are parts of Separe's core: always installed (unlike plugins, which are extensions with their own versions and
// settings in Server admin › Modules & plugins), only switched on or off. While a module is off it has no Studio navigation entry, no
// settings section and no MCP tools. Its HTTP routes answer `404 module_disabled` with a hint saying how to turn it on,
// and its background jobs do not run.
//
// Most modules are off by default (owner decision 2026-11-10); DEFAULT_ON lists the ones that are on.
//
// TES-891: a module may have parts, named `<module>.<part>` (workspace.comments). A part is a switch like a module's, with the
// same three levels and the same stored map, and it is on only where its module is on too (ModuleInfo.partOf).
//
// The switch has three levels, each bounded by the one above (one resolver for modules and plugins: src/lib/switches.ts):
//   1. The instance: Server admin › Modules & plugins (`PATCH /v1/instance/modules`, MCP `update_settings` scope "instance", section
//      "modules") stores `{ "<module>": true | false }`. Default: DEFAULT_ON.
//   2. The organization: `settings.modules` = { "<module>": false } (`PATCH /v1/organizations/:oid/modules`) turns a module
//      off for its projects.
//   3. The project: `settings.modules` = { "<module>": false } (`PATCH /v1/projects/:pid/modules`) turns a module off for one project.
//      Neither an organization nor a project can turn on a module the level above does not enable.
//
// TES-888: a module is a large optional area with its own costs or risks (AGENTS.md hard rule 10). Type locks, the
// calendar and preview links are core; the magic link, the reachability probe and client details are switched where
// they are configured. NOT_MODULES names them, so a switch write that still does gets an answer that says where.
// TES-763: the knowledge module is removed; its name is in NOT_MODULES too.
import type { App } from './server/context.ts'
import { SepareError } from './lib/errors.ts'
import { isObj } from './lib/json.ts'
import { mergeSwitches, type SwitchMerge } from './lib/switch-merge.ts'
import { MODULES, type ModuleName } from './module-names.ts'
import { checkSwitchChanges, instanceSwitches, organizationOfProject, organizationSwitches, readSwitchMap, resolveSwitch, setInstanceSwitches, setOrganizationSwitches, type SwitchMap, type SwitchState } from './lib/switches.ts'

export { MODULES, type ModuleName }

/** `source` is the level that decided: the default, the instance, the organization or the project. */
export interface ModuleState extends SwitchState { name: ModuleName; /** 0.121: on by its own switches, but off because this required module (or the module it is a part of) is off */ missing?: ModuleName; /** The module it is a part of */ partOf?: ModuleName }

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
  /** The module this is a part of: off wherever that module is off. */
  partOf?: ModuleName
  /** modules-ui: its guide, a docs path without `.md` (the Studio's Learn more opens /help/<docs>). */
  docs: string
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
  // TES-1000: a second surface of the assistant (src/ai/assistant/craft.ts); the engine, its budget and voice are the ai module's.
  craft: { title: 'Craft', summary: 'Build the content model, content and settings in a conversation with AI', offSummary: 'The Craft screen is hidden and its conversations are not listed. They are kept, and turning it on again brings everything back.', category: 'ai', requires: ['ai'], docs: 'guides/craft',
    description: 'Craft, a full screen for building with AI, in a project and outside projects. You say what you want to have; Craft looks at what is there, asks what it cannot know, makes a plan you see step by step, and proposes content types, content and settings that you apply. It is the assistant with more room: the same access, budget, AI log, Ask and Do it, and the same changes that always wait for a person. The assistant\'s conversations open in Craft. Its built-in agent (Settings › AI › Agents) has its own switch. Needs the AI module.',
    whenOff: 'The assistant\'s panel, AI actions and agents that connect over MCP keep working, and so does speaking to the assistant: they are part of the AI module. The Craft screen and its agent are hidden, its conversations are kept but not listed, and requests for Craft answer 404 module_disabled. What was built with it is ordinary content, schema and settings and stays.' },
  // TES-551 (M2): custom agents, background runs, held calls in Tasks, revert, the kill switches and the ai.agent
  // automation step. Instructions, the compiler, the assistant and AI actions stay in the `ai` module.
  agents: { title: 'AI agents', summary: 'Custom AI agents that run in the background, with budgets and approvals', offSummary: 'Custom agents stop running, and their screens, routes and tools are hidden. Their runs and settings are kept, and turning it on again brings everything back.', category: 'ai', requires: ['ai'], docs: 'guides/ai-agents', description: 'Custom AI agents that work in the background: each has its own instructions, tools, role, autonomy, budget and limits. Runs start from the Studio, over MCP or the API, or from an automation (the ai.agent step, also on a schedule); calls that need a person wait in the Inbox, and a run can be undone. Kill switches pause every agent of the server, an organization or a project. Needs the AI module.',
    whenOff: 'The Studio assistant, AI actions, saved actions, instructions and agents that connect over MCP keep working; they are part of the AI module. Custom agents and their runs are kept but hidden and do not run; their routes and tools answer 404 module_disabled, and the ai.agent step is not offered.' },
  forms: { title: 'Forms and submissions', summary: 'Website forms, the Submissions screen and submission notifications', offSummary: 'The website\'s forms stop accepting submissions, and the Submissions screen and form settings are hidden. Stored submissions are kept, and turning it on again brings everything back.', category: 'website', docs: 'guides/forms', description: 'Website forms: the public intake endpoint, Submissions with statuses and export, form settings, submission notifications, the form tools for agents and the form triggers of automations.',
    whenOff: 'Form types stay in the schema and their submissions stay readable in Content for members. The intake answers 404 module_disabled, so the website\'s forms stop accepting submissions; the Submissions screen and form settings are hidden. Retention keeps deleting submissions past their retention period.' },
  automations: { title: 'Automations', summary: 'Visual flows with triggers, steps, approvals and runs', offSummary: 'Automations stop running, and their screens and tools are hidden. The flows and their runs are kept, and turning it on again brings everything back.', category: 'content', docs: 'guides/automations', description: 'Visual automation flows: triggers, steps, approvals, runs and alerts.',
    whenOff: 'Webhooks, scheduled publishing and releases keep working. Automations are kept but do not run, and their screens and tools are hidden. Waiting runs continue when it is on again; schedules and date-relative triggers that come due meanwhile are skipped.' },
  // What leaves Separe for a team (src/notifications/, src/digest/, src/chat/), through the channel kinds of
  // src/channels/. Not a person's own notifications (Account › Notifications, core): those never depend on this module.
  notifications: { title: 'Notifications', summary: 'Rules, digests and a chat app that send to chats, webhooks, email and SMS', offSummary: 'No rule or digest sends anything, the chat app stops, and their pages are hidden. Everything set up is kept, and turning it on again brings it back.', category: 'collaboration', docs: 'guides/notification-channels',
    description: 'What the server, an organization or a project sends to its team. Channels: Slack, Microsoft Teams, Discord, Google Chat, any URL as signed JSON, email addresses, and text messages (with a daily cap). Rules send chosen activity to channels as it happens, with a template, a burst window, a limit per hour and quiet hours; private types stay out unless the rule opts in. Digests gather a period (tasks, recent edits, submissions, activity, health, traffic, AI spend; for the server its health, backups and updates) and go out on a schedule to people, each with their own access, and to channels. The chat app connects a project to Google Chat, Slack or Microsoft Teams: people who linked their account ask the assistant there and decide what waits for them in Needs you (it needs the AI module). One delivery path retries and logs every message to a channel, and a channel that keeps failing pauses itself. Rules, digests and the chat app can each be paused for a place.',
    whenOff: 'A person\'s own notifications (the Inbox, Account › Notifications, their emails and daily digest), content webhooks and form emails keep working: they are not part of this module. No rule or digest sends anything, digests that came due meanwhile are skipped, the chat app\'s events are refused, the Notifications pages and tools are hidden, and the routes answer 404 module_disabled. Everything set up is kept; messages that wait go out when it is on again. A person can still see and remove their linked chat accounts.' },
  firewall: { title: 'Firewall', summary: 'Request rules, bot lists, rate limits and bans', offSummary: 'Requests are served without the firewall\'s rules, lists and bans. The rules are kept, and turning it on again brings everything back.', category: 'security', docs: 'self-hosting/firewall', description: 'Request rules, bot and AI-crawler lists, rate limits and bans for the API and the website.',
    whenOff: 'Requests are served without these rules; sign-in protection and per-token rate limits keep working.' },
  translation: { title: 'Translation workflow', summary: 'Translation jobs, review and a glossary', offSummary: 'Translation jobs, review and the glossary are hidden. Their data is kept, and turning it on again brings everything back.', category: 'content', docs: 'guides/localization', description: 'Translation jobs (with the server\'s AI or an agent), review and the glossary.',
    whenOff: 'Localized fields, translating by hand, with AI or with an agent, and the UI dictionary keep working.' },
  analytics: { title: 'Analytics', summary: 'Request log, traffic and performance charts, alerts', offSummary: 'Requests are no longer logged or charted. The data logged so far is kept, and turning it on again brings everything back.', category: 'insights', docs: 'self-hosting/analytics', description: 'Request log, traffic and performance rollups, query and agent analytics, alerts.',
    whenOff: 'The API serves as before; requests are not logged or charted. Organization quotas still count requests.' },
  profiles: { title: 'User profiles', summary: 'Profiles for Studio users, public author pages for websites', offSummary: 'Profile screens and tools are hidden, and no profile is readable from a website. Stored profiles are kept, and turning it on again brings everything back.', category: 'website', docs: 'guides/profiles', description: 'A profile for every Studio user (display name, avatar, bio, title, links, pronouns, locale and time zone) with a visibility per field, custom profile fields from the project schema, public profiles and author archives for websites (the profiles API, -> on user fields in GROQ), and the profile tools for agents.',
    whenOff: 'Accounts, members and `user` fields keep working: a user reference holds the user id and does not resolve in GROQ. Stored profiles are kept; the profile screens, routes and tools are hidden, and no profile is readable from a website.' },
  // TES-891: what a team writes to each other next to the content, as one module with a switch per part.
  workspace: { title: 'Workspace', summary: 'Comments, discussions and notes for the team', offSummary: 'Comments, discussions and notes are hidden and send nothing. Everything written is kept, and turning it on again brings back the parts that were on.', category: 'collaboration', docs: 'guides/workspace',
    description: 'What a team writes to each other next to the content, in three parts with a switch each: comments on documents, discussions (a forum for the project) and notes (personal and shared pages in notebooks). The parts share one editor for messages, mentions, files, reactions, the Inbox and the email limits, and none of them needs another one. All of it is private to the team: never part of the content, GROQ, a website or the public API.',
    whenOff: 'Content keeps working, and people mentioned in page text are still notified. The three parts are off whatever their own switches say; the switches and everything written are kept, the Trash still empties on the retention schedule, and turning the module on again brings back the parts that were on.' },
  'workspace.comments': { partOf: 'workspace', title: 'Comments', summary: 'Comment threads on documents, with mentions and notifications', offSummary: 'The comments panel, comment counts, notifications and emails are hidden or stop. Stored comments are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/comments', description: 'Private comment threads on documents of every type except forms (options.comments: false in the schema turns them off for a type), in the editor\'s side panel, on the whole document, a field or a block: replies, @mentions of people who can read the document, resolve and reopen, the Trash, in-app notifications and emails of comments, comment counts in the document list, and the comment tools for agents. Mentions of people in the text of a page notify without it (the bell then lists only them). Comments are never part of the content, GROQ or the public API.',
    whenOff: 'Content and the types\' comments option stay as they are. The comments panel, the counts, comment notifications and the comment tools are hidden, the comment routes answer 404 module_disabled (the route of a person\'s notifications stays) and no comment email is sent. People mentioned in page text are still notified: the bell stays and lists only those. Stored comments are kept, and their Trash still empties on the retention schedule; a person can still turn comment emails off in Account › Notifications.', },
  // TES-585: a forum per project. It reuses the comments engine (posts are comments anchored to the project) but does
  // not need comments on documents: the two switches are independent.
  'workspace.discussions': { partOf: 'workspace', title: 'Discussions', summary: 'A forum for each project\'s team', offSummary: 'The Discussions screen, its notifications and emails are hidden or stop. Stored discussions are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/discussions', description: 'A forum for each project\'s team: discussions with a title and a first post, replies, optional categories, pinned and locked threads, an answer marked on a question, follow and unread state, search and "Waiting for me". Posts use the comment editor: formatting, @mentions of people with access, files, reactions, edits and the Trash. Followers get notifications and emails of new replies (Account › Notifications). Discussions are private to the project\'s members, never part of the content, GROQ or the public API, and travel in snapshots and server backups. It does not need Comments.',
    whenOff: 'Content and comments on documents keep working. The Discussions screen, its counts and notifications, the discussion routes (404 module_disabled) and the discussion tools are hidden, and no discussion email is sent. Stored discussions, posts and files are kept, and the Trash still empties on the retention schedule.', },
  // TES-586: project notes. Independent of the comments switch: a note's discussion uses the comments engine either way.
  'workspace.notes': { partOf: 'workspace', title: 'Notes', summary: 'Private team notes in notebooks, linked to documents', offSummary: 'The Notes screen and note reminders are hidden or stop. Stored notes are kept, and turning it on again brings everything back.', category: 'collaboration', docs: 'guides/notes', description: 'Project notes for the team: notebooks, notes written in the page editor (images, mentions of people and documents, history with versions to compare), each personal to its author or shared with the project, pinned to the top, linked to documents, with followers who hear about changes and comments, reminders, and a discussion below each note with replies, reactions and files. The Notes screen, the note tools for agents and the notes API. Notes are private: never on a website, in a public query, llms.txt, a sitemap, a webhook or the search index.',
    whenOff: 'Stored notes, notebooks, their discussions, subscribers and reminders are kept but hidden: the Notes screen and the note tools disappear, the notes routes answer 404 module_disabled and no reminder or note email is sent. Snapshots and server backups keep them. Comments are not needed for a note\'s discussion, and turning notes off does not change comments on documents.', },
  // 0.99 (TES-557): RSS, Atom and JSON Feed for the website: site-wide, per type, per term and per author, with WebSub.
  feeds: { title: 'Feeds', summary: 'RSS, Atom and JSON Feed of the website\'s content, with WebSub', offSummary: 'The feeds stop answering, and Settings › Feeds is hidden. The feed settings are kept, and turning it on again brings everything back.', category: 'website', docs: 'guides/feeds',
    description: 'RSS 2.0, Atom 1.0 and JSON Feed 1.1 feeds of published content: one for the whole site, one per document type under its archive path, and optionally one per taxonomy term and per author, per site and language. Types opt in (Settings › Feeds or options.feed in the schema); items carry the summary, or the full text as HTML where a feed turns it on. A WebSub hub hears about every publish. The feeds are cached, with ETag and Last-Modified, and the website serves them (an SDK helper or a rewrite) or Separe does.',
    whenOff: 'Content, URLs, the sitemap and options.feed in the schema stay as they are. The feed routes answer 404 module_disabled, Settings › Feeds and the feeds settings section are hidden, and no WebSub ping is sent. The feed settings are kept.' },
  // TES-1012: custom MCP servers (src/mcp-servers/).
  mcp_servers: { title: 'MCP servers', summary: 'Smaller MCP servers with chosen content, tools and tokens', offSummary: 'The addresses of the MCP servers stop answering, and Settings › API › MCP servers is hidden. The servers and their tokens are kept, and turning it on again brings everything back.', category: 'ai', docs: 'guides/mcp-servers',
    description: 'MCP servers of your own next to the one of the project: each has an address, the document types and documents it shows, whether it only reads or also writes, its tools and its tokens. For a chat on a website, a support assistant or a partner\'s AI that must see a part of the content and nothing else.',
    whenOff: 'The project\'s own MCP server (/mcp), its tokens and connected apps keep working. The addresses of the custom servers answer 404, their screens, routes and tools are hidden, and the servers with their tokens are kept.' },
  // TES-756: a read-only GraphQL API over the query API's read path (src/graphql/).
  graphql: { title: 'GraphQL API', summary: 'A read-only GraphQL API for each dataset, next to GROQ', offSummary: 'The GraphQL address stops answering, and the GraphQL mode of the query screen is hidden. GROQ queries keep working.', category: 'website', docs: 'guides/graphql',
    description: 'A read-only GraphQL address for each dataset, for websites and tools that speak GraphQL. The GraphQL schema is made from the content model: a type per document and object type, lists with filters and order, references, images and languages. Each caller sees only the types and fields it may read. It uses the tokens, perspectives, limits and cache of the query API. GROQ can ask for more and stays the first choice for agents.',
    whenOff: 'GROQ queries, the SDK and the content model work as before. The GraphQL routes answer 404 module_disabled, the Studio\'s query screen has no GraphQL mode, and the GraphQL library is not loaded.' },
}

/**
 * TES-888: names that were modules, and where each is decided now. A switch write that names one is refused (400
 * not_a_module) with this place in the hint; nothing else reads them.
 */
export const NOT_MODULES: Record<string, string> = {
  type_locks: 'Type locks are always available: a project admin locks a type in Schema › the type (PUT /v1/projects/<project>/type-locks/<type>; MCP set_type_locked)',
  calendar: 'The publishing calendar is always available (Calendar, next to Releases; MCP list_calendar)',
  preview_links: 'Preview links are always available; who may share them is a project setting: Settings › Preview links › Who can share (PATCH /v1/projects/<project>/preview-links/settings { "share": "nobody" | "editors" | "admins" }; MCP update_settings { section: "previewLinks" })',
  magic_link: 'The magic link is a sign-in method: Server admin › Sign-in methods (PATCH /v1/instance/sign-in-methods { "methods": { "magic_link": true | false } }; MCP update_settings { scope: "instance", section: "signin" }; separe-server instance on|off magic_link)',
  reach_probe: 'Answering other servers\' Check from outside is switched in Server admin › Site address (PUT /v1/instance/site-address/serve-probe { "enabled": true | false })',
  client_details: 'Client details are switched by their areas: Server admin › Client details, then the organization\'s and the project\'s Client details settings (PATCH /v1/<instance | organizations/<id> | projects/<project>>/client-details { "forms": true | false, "security": true | false }; MCP update_settings { section: "clientDetails" })',
  // TES-763: the knowledge module is removed (owner, 2026-12-20); passages and file text stay in the core
  knowledge: 'A knowledge base is ordinary content, a document type with the tree option: search it with search_documents { passages: true }, read and cite passages with get_passages, and filter with query',
  // TES-889: parts of the notifications module
  digests: 'Digests are part of the notifications module: switch notifications, or pause the digests of a place with PUT …/notification-pauses { "part": "digests", "paused": true } (Studio: Notifications › Digests)',
  chat: 'The chat app is part of the notifications module: switch notifications, or pause it with PUT …/notification-pauses { "part": "chat", "paused": true } (Studio: Settings › Notifications › Chat app)',
  // TES-891: parts of the workspace module, with a switch each
  comments: 'Comments are a part of the workspace module: switch workspace.comments',
  discussions: 'Discussions are a part of the workspace module: switch workspace.discussions',
  notes: 'Notes are a part of the workspace module: switch workspace.notes',
}

/**
 * TES-888: the project settings of a file made before the former modules left (a snapshot, an archive): their project
 * switches become the settings that own them now, as migration 101_modules_trim did for stored settings (preview_links
 * off: nobody shares; client_details off: both areas off), and the names leave `modules`. Merged modules follow
 * MERGED_MODULES: off where every part was off (a file cannot pause a part, so one that was off is reported nowhere); parts that keep a
 * switch keep what the file says.
 */
export function withoutFormerModules(s: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(s.modules) || !Object.keys(s.modules).some((k) => Object.hasOwn(NOT_MODULES, k))) return s
  let merged = readSwitchMap(s.modules)
  for (const m of MERGED_MODULES) if (Object.keys(m.parts).some((p) => p !== m.into && Object.hasOwn(s.modules as object, p))) merged = mergeSwitches(m, merged, Object.keys(m.parts)).stored
  const modules = Object.fromEntries(Object.entries(merged ?? {}).filter(([k]) => !Object.hasOwn(NOT_MODULES, k)))
  const out: Record<string, unknown> = { ...s, modules: Object.keys(modules).length ? modules : null }
  if (s.modules.preview_links === false) out.previewLinks = { ...(isObj(s.previewLinks) ? s.previewLinks : {}), share: 'nobody' }
  if (s.modules.client_details === false) out.clientDetails = { ...(isObj(s.clientDetails) ? s.clientDetails : {}), forms: false, security: false }
  return out
}

/** Modules that became one (src/lib/switch-merge.ts), each merged for stored switches by a migration. */
export const MERGED_MODULES: readonly SwitchMerge[] = [
  { into: 'notifications', defaultOn: false, parts: { notifications: false, digests: false, chat: false } }, // 113_one_notifications_module.sql
  { into: 'workspace', defaultOn: true, parts: { comments: false, discussions: true, notes: false }, keepSwitches: true }, // 120_one_workspace_module.sql
]

/** Modules that are on until an admin turns them off. */
const defaultOn: ModuleName[] = ['ai', 'forms', 'workspace', 'workspace.discussions'] // TES-634: Discussions on by default
export const DEFAULT_ON: readonly ModuleName[] = defaultOn
/** Tests: change which modules are on by default (test/all-modules.ts). A stored setting still wins. */
export function setModuleDefaults(on: readonly ModuleName[]) { defaultOn.splice(0, defaultOn.length, ...on) }

function state(app: App, name: ModuleName, projectId?: string, organizationId?: string | null, /** TES-531: the project's switches as a change would leave them */ projectModules?: unknown): ModuleState {
  const own = ownState(app, name, projectId, organizationId, projectModules)
  // 0.121: `requires` is enforced: a module whose required module is off where it is asked about is off too
  // (agents without ai). `missing` names the module to turn on. A part is off with its module, at the level that turned it off.
  const partOf = MODULE_INFO[name].partOf
  if (partOf) {
    const module = state(app, partOf, projectId, organizationId, projectModules)
    if (!module.enabled) return { ...own, enabled: false, source: module.source, missing: partOf, partOf }
    return { ...own, partOf }
  }
  if (own.enabled) for (const r of MODULE_INFO[name].requires ?? []) {
    if (!state(app, r, projectId, organizationId, projectModules).enabled) return { ...own, enabled: false, missing: r }
  }
  return own
}
function ownState(app: App, name: ModuleName, projectId?: string, organizationId?: string | null, projectModules?: unknown): ModuleState {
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
 * its organization, e.g. read in one query): reads the instance switches once, then needs no look-up per project. It asks
 * about the module's own switch, not about modules it requires or is a part of.
 */
export function moduleResolver(app: App, name: ModuleName): (stored: { project: unknown; organization: unknown }) => boolean {
  const instance = instanceSwitches(app, 'modules')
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
 * The body of a module switch write: `{ "<module>": true | false | null }` (400 bad_request for an unknown module; 400
 * not_a_module, with where it is decided now, for a name of NOT_MODULES).
 */
export function checkModuleChanges(v: unknown): Partial<Record<ModuleName, boolean | null>> {
  const moved = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).filter((k) => Object.hasOwn(NOT_MODULES, k)) : []
  if (moved.length) {
    throw new SepareError(400, 'not_a_module', `${moved.join(', ')} ${moved.length === 1 ? 'is not a module' : 'are not modules'}: nothing was changed`, {
      details: { names: moved, modules: [...MODULES] }, hint: `${moved.map((k) => NOT_MODULES[k]).join('. ')}. Modules: ${MODULES.join(', ')}` })
  }
  return checkSwitchChanges(v, MODULES, 'modules') as Partial<Record<ModuleName, boolean | null>>
}

/** Change the instance's modules: `{ "<module>": true | false }`, null back to the default. `replace` stores exactly this map. */
export function setInstanceModules(app: App, changes: Partial<Record<ModuleName, boolean | null>>, o: { replace?: boolean } = {}): SwitchMap | null {
  return setInstanceSwitches(app, 'modules', changes as Record<string, boolean | null>, o)
}

/** A complete switch map: the named modules on (a named part turns its module on too), every other one off (the demo seed, tests; store it with `replace`). */
export const onlyModules = (on: readonly string[]): Record<ModuleName, boolean> =>
  Object.fromEntries(MODULES.map((m) => [m, on.includes(m) || on.some((x) => x.startsWith(`${m}.`))])) as Record<ModuleName, boolean>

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
  const changes = checkModuleChanges(v)
  return Object.fromEntries(Object.entries(changes).filter(([, x]) => x !== null)) as Partial<Record<ModuleName, boolean>>
}

/** The `404 module_disabled` error for a module that is off (instance-wide or for this project). */
export function moduleDisabled(name: ModuleName, projectId?: string): SepareError {
  const inst = projectId ? 'for this instance or project' : 'for this instance'
  const partOf = MODULE_INFO[name].partOf
  return new SepareError(404, 'module_disabled', partOf ? `${MODULE_INFO[name].title}, a part of the ${MODULE_INFO[partOf].title} module, is off ${inst}` : `The ${MODULE_INFO[name].title} module is off ${inst}`, {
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
  const what = MODULE_INFO[name].partOf === missing ? `${MODULE_INFO[name].title} is a part of the` : `The ${MODULE_INFO[name].title} module needs the`
  return new SepareError(404, 'module_disabled', `${what} ${MODULE_INFO[missing].title} module, which is off ${projectId ? 'for this instance or project' : 'for this instance'}`, {
    details: { module: name, requires: missing, ...(projectId ? { projectId } : {}) }, hint: `Turn the ${MODULE_INFO[missing].title} module on: ${e.hint}` })
}

/** Throws `404 module_disabled` unless the module is on. */
export function requireModule(app: App, name: ModuleName, projectId?: string) {
  if (!moduleEnabled(app, name, projectId)) throw moduleOff(app, name, projectId)
}

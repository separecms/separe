// TES-882: the project's tools, each defined once: its place in the sidebar and ⌘K, who may open it, its routes and
// screens, its help page and its count. The sidebar, ⌘K, the routes and their guards (components/app/ToolScreen.tsx),
// Help, the assistant's location and the preload all read this list. A plugin's tools become the same objects
// (pluginTool below), so every list has one kind of entry.
//
// Adding a tool: one defineTool() in TOOLS, at its place in the sidebar's order. Its screen is a lazy chunk: name it with
// screen(() => import('@/screens/area/MyPage'), 'MyPage'), never import it statically. A tool of an optional module sets
// `module`; `perm` guards the entry and the routes alike. `inUse` keeps a tool out of the sidebar until the project has
// something for it (⌘K always lists what the person may open).
import type { ComponentType } from 'react'
import { BarChart3, Bell, CalendarDays, FileStack, Hammer, History, Image, Inbox, Languages, Layers, Layers2, LayoutDashboard, MailSearch, MessagesSquare, MonitorPlay,
  NotebookPen, SquareTerminal, Trash2, Waypoints, Workflow } from 'lucide-react'
import { named } from './lazy'
import type { ProjectCtxValue } from './project'
import type { ModuleName } from './types'
import { formTypes, useNewLeadCount } from './forms'
import { useUnreadDiscussions } from './discussions'
import { navSectionOf, parentTool, toolKey, toolTabs, type NavSectionId, type ToolRef } from './nav-sections'
import { refusal, type NavRule } from './nav-tree'

type Icon = ComponentType<{ className?: string }>
/** A lazy screen: the component for the route, and the import alone to start loading it early. */
export interface ToolScreenRef { name: string; load: () => Promise<unknown>; Screen: ComponentType<any> }
/** `screen(() => import('@/screens/area/MyPage'), 'MyPage')` */
export const screen = <K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K): ToolScreenRef => ({ name, load, Screen: named(load, name) })

/** Whose sidebar has a tool without pinning it: an admin's, a developer's (schema:write) or everyone else's. */
export type ToolRole = 'admin' | 'developer' | 'editor'

export interface ToolDefinition extends NavRule<ProjectCtxValue> {
  /** The first path segment under /p/:pid/:ds, or "<plugin>/<tool>". */
  id: string
  label: string
  icon: Icon
  /** The sidebar section (lib/nav-sections.ts). */
  section: NavSectionId
  /** One line for ⌘K, More and tooltips. */
  hint?: string
  module?: ModuleName
  /** The docs page that Help opens on the tool. */
  help: string
  /** In the sidebar only while true. */
  inUse?: (p: ProjectCtxValue) => boolean
  /** The roles whose sidebar has it (everyone else finds it under More). */
  sidebar?: ToolRole[]
  /** The count beside its name: the word after it, and the hook that reads it (called on every render of the sidebar). */
  badge?: { word: string; useCount: (p: ProjectCtxValue) => number }
  /** More words ⌘K finds it by. */
  keywords?: string
  /** Not among ⌘K's places before a search. */
  searchOnly?: boolean
  /** What a person without the permission reads after "Ask … for a role with …" (where else to look). */
  refusedNote?: string
  /** Path patterns under /p/:pid/:ds and their screens (none for a plugin's tool: plugins/:plugin/:tool serves them). */
  routes?: { path: string; screen: ToolScreenRef }[]
  /** Load the first route's screen while the project is still being fetched. */
  preload?: boolean
}

export interface ProjectTool extends ToolDefinition {
  /** Where it opens, as path segments under /p/:pid/:ds. */
  path: string[]
  /** A plugin's tool. */
  plugin?: string
  name?: string
  /** The tools that are tabs of its page (a plugin's tool with children), itself left out. */
  tabs: ProjectTool[]
}

export const defineTool = (def: ToolDefinition, plugin?: { plugin: string; name: string; tabs: ProjectTool[] }): ProjectTool =>
  ({ ...def, path: plugin ? ['plugins', plugin.plugin, plugin.name] : [def.id], tabs: [], ...plugin })

/** Does the project have a preview route (the project's or a site's)? Presentation needs one. */
export const hasPreview = (p: Pick<ProjectCtxValue, 'project'>) => !!(p.project.settings.preview?.url || p.project.settings.sites?.some((s) => s.previewUrl))

const automations = screen(() => import('@/screens/automations/AutomationsPage'), 'AutomationsPage')
const inbox = screen(() => import('@/screens/inbox/InboxPage'), 'InboxPage')

/** The top of the sidebar, above the sections (Settings sits at the bottom). */
export const DASHBOARD = defineTool({
  id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, section: 'content', hint: 'Getting started, Submissions at a glance and recent edits', help: 'manual/find-your-way.md',
  routes: [{ path: 'dashboard', screen: screen(() => import('@/screens/Dashboard'), 'Dashboard') }], preload: true,
})

/** The built-in tools: Dashboard, then the others in sidebar order. */
export const TOOLS: ProjectTool[] = [
  DASHBOARD,
  defineTool({
    id: 'content', label: 'Content', icon: FileStack, section: 'content', hint: 'Write and publish documents', keywords: 'structure desk', help: 'manual/lists-and-filters.md',
    sidebar: ['admin', 'developer', 'editor'],
    routes: [{ path: 'content/*', screen: screen(() => import('@/screens/desk/Desk'), 'Desk') }], preload: true,
  }),
  defineTool({
    id: 'media', label: 'Media', icon: Image, section: 'content', hint: 'Images, files and video', keywords: 'media library', help: 'manual/upload-files.md',
    sidebar: ['admin', 'developer', 'editor'],
    routes: [{ path: 'media', screen: screen(() => import('@/screens/media/MediaPage'), 'MediaPage') }, { path: 'media/:assetId', screen: screen(() => import('@/screens/media/AssetPage'), 'AssetPage') }], preload: true,
  }),
  defineTool({
    id: 'releases', label: 'Releases', icon: Layers2, section: 'content', hint: 'Publish several changes together', help: 'manual/releases.md',
    perm: 'content:read', sidebar: ['admin'],
    routes: [{ path: 'releases/:id?', screen: screen(() => import('@/screens/releases/ReleasesPage'), 'ReleasesPage') }],
  }),
  // TES-501: the publishing calendar sits with Releases: both are about when content goes live.
  defineTool({
    id: 'calendar', label: 'Calendar', icon: CalendarDays, section: 'content', hint: 'What is scheduled, planned and published, day by day', help: 'manual/schedule.md',
    perm: 'content:read',
    routes: [{ path: 'calendar', screen: screen(() => import('@/screens/calendar/CalendarPage'), 'CalendarPage') }],
  }),
  // TES-911: how the documents hang together, and what does not.
  defineTool({
    id: 'relations', label: 'Relations', icon: Waypoints, section: 'content', hint: 'A map of how documents point at each other, and what nothing points at', keywords: 'graph map network links references backlinks orphans', help: 'guides/relation-map.md',
    perm: 'content:read',
    routes: [{ path: 'relations', screen: screen(() => import('@/screens/relations/RelationsPage'), 'RelationsPage') }],
  }),
  defineTool({
    id: 'presentation', label: 'Presentation', icon: MonitorPlay, section: 'content', hint: 'Edit on a live preview of the website', help: 'guides/visual-editing.md',
    perm: 'content:read', inUse: hasPreview,
    routes: [{ path: 'presentation', screen: screen(() => import('@/screens/presentation/PresentationPage'), 'PresentationPage') }],
  }),
  defineTool({
    id: 'translations', label: 'Translations', icon: Languages, section: 'content', hint: 'Translation status, jobs and the website\'s UI strings', help: 'manual/translate.md',
    inUse: (p) => p.locales.length > 1,
    routes: [{ path: 'translations/:tab?/:type?', screen: screen(() => import('@/screens/i18n/TranslationsTool'), 'TranslationsTool') }],
  }),
  defineTool({
    id: 'trash', label: 'Trash', icon: Trash2, section: 'content', hint: 'Deleted documents, media files, comments, notes and discussions: restore them or delete them permanently', help: 'manual/trash.md',
    perm: 'content:read',
    routes: [{ path: 'trash', screen: screen(() => import('@/screens/trash/TrashPage'), 'TrashPage') }, { path: 'trash/:id', screen: screen(() => import('@/screens/trash/TrashDetailPage'), 'TrashDetailPage') }],
  }),
  // TES-1000: the full screen for longer work with the AI.
  defineTool({
    id: 'craft', label: 'Craft', icon: Hammer, section: 'work', hint: 'Build and change the project in a conversation with the AI: content model, content and settings', keywords: 'ai chat assistant build voice', help: 'manual/craft.md',
    perm: 'content:read', module: 'craft', sidebar: ['admin', 'developer', 'editor'],
    routes: [{ path: 'craft/:conversationId?', screen: screen(() => import('@/screens/craft/CraftScreen'), 'CraftPage') }],
  }),
  defineTool({
    id: 'submissions', label: 'Submissions', icon: Inbox, section: 'work', hint: 'Submissions from your website\'s forms, private to your team', help: 'manual/form-submissions.md',
    perm: 'content:read', module: 'forms', inUse: (p) => formTypes(p.schema).some((t) => p.canReadType(t.name)),
    badge: { word: 'new', useCount: (p) => useNewLeadCount(p.papi, p.pid, p.ds, p.can('content:read')) },
    routes: [{ path: 'submissions/:type?/:id?', screen: screen(() => import('@/screens/submissions/SubmissionsPage'), 'SubmissionsPage') }],
  }),
  // TES-586: the team's notes next to the content, personal or shared.
  defineTool({
    id: 'notes', label: 'Notes', icon: NotebookPen, section: 'work', hint: 'Your notes, the shared notes and the pages you work with, in one list', help: 'guides/notes.md',
    perm: 'content:read', module: 'workspace.notes',
    routes: [{ path: 'notes', screen: screen(() => import('@/screens/notes/NotesPage'), 'NotesPage') }, { path: 'notes/:noteId', screen: screen(() => import('@/screens/notes/NotePage'), 'NotePage') }],
  }),
  // TES-771: the person's one Inbox (Needs you, Updates, My work, All tasks), in every role's sidebar. Its count is on the
  // bell in the top bar only (TES-879).
  defineTool({
    id: 'inbox', label: 'Inbox', icon: Bell, section: 'work', hint: 'What needs your decision, your notifications, your work in flight and every task of the project', help: 'manual/inbox.md',
    sidebar: ['admin', 'developer', 'editor'],
    routes: [{ path: 'inbox', screen: inbox }, { path: 'inbox/tasks/:taskId', screen: inbox }], // an automation task, highlighted in All tasks
  }),
  // TES-585: a forum for the team.
  defineTool({
    id: 'discussions', label: 'Discussions', icon: MessagesSquare, section: 'work', hint: 'Talk with your team: announcements, questions and ideas, with replies, mentions and files', help: 'guides/discussions.md',
    perm: 'discussions:read', module: 'workspace.discussions', badge: { word: 'unread', useCount: () => useUnreadDiscussions() },
    routes: [{ path: 'discussions', screen: screen(() => import('@/screens/discussions/DiscussionsPage'), 'DiscussionsPage') }, { path: 'discussions/:id', screen: screen(() => import('@/screens/discussions/DiscussionPage'), 'DiscussionPage') }],
  }),
  defineTool({
    id: 'automations', label: 'Automations', icon: Workflow, section: 'work', hint: 'Run steps when content changes', help: 'manual/automations.md',
    perm: 'automations:read', module: 'automations', searchOnly: true,
    routes: [{ path: 'automations/:id?/:tab?', screen: automations }, { path: 'automations/:id/runs/:runId', screen: automations }],
  }),
  defineTool({
    id: 'analytics', label: 'Analytics', icon: BarChart3, section: 'insights', hint: 'API calls: requests by endpoint, source or caller, queries, errors and monthly usage', help: 'self-hosting/analytics.md',
    perm: 'analytics:read', module: 'analytics',
    routes: [{ path: 'analytics/:tab?/:item?', screen: screen(() => import('@/screens/analytics/AnalyticsPage'), 'ProjectAnalyticsPage') }], // item: a request id or a query fingerprint
  }),
  // TES-365: who did what, where and how (people, agents, tokens, automations).
  defineTool({
    id: 'activity', label: 'Activity', icon: History, section: 'insights', hint: 'Who did what and when: content, media, schema, members, tokens and settings, by people, agents and automations', help: 'guides/activity.md',
    perm: 'activity:read', refusedNote: 'You can still see a document\'s activity in its History.', sidebar: ['admin'],
    routes: [{ path: 'activity/:tab?', screen: screen(() => import('@/screens/activity/ActivityPage'), 'ProjectActivityPage') }],
  }),
  // TES-517: the email log and the suppression list; its own entry and not a tab of Activity, as it has its own permission.
  defineTool({
    id: 'email', label: 'Email log', icon: MailSearch, section: 'insights', hint: 'Every email this project sent and what happened to it, and the addresses it no longer writes to', help: 'self-hosting/email.md',
    perm: 'email:read',
    routes: [{ path: 'email/:tab?/:item?', screen: screen(() => import('@/screens/email/EmailPage'), 'ProjectEmailLogPage') }],
  }),
  defineTool({
    id: 'schema', label: 'Schema', icon: Layers, section: 'developer', hint: 'Document types and their fields', help: 'guides/content-modeling.md',
    perm: 'schema:write', sidebar: ['developer'],
    routes: [{ path: 'schema/:type?', screen: screen(() => import('@/screens/schema/SchemaPage'), 'SchemaPage') }],
  }),
  defineTool({
    id: 'query', label: 'Query', icon: SquareTerminal, section: 'developer', hint: 'Run queries against a dataset (like Sanity\'s Vision)', keywords: 'vision groq graphql', help: 'guides/querying.md',
    perm: 'content:read', sidebar: ['developer'],
    routes: [{ path: 'query', screen: screen(() => import('@/screens/query/QueryPlayground'), 'QueryPlayground') }],
  }),
]

/** The project's first-level sections that are no tool, with the page Help opens on them. */
const PLACES: Record<string, string> = { settings: 'guides/studio/settings.md', plugins: 'extending/plugins.md', help: 'README.md' }

/** Screens inside a section with a manual page of their own: the address after the section, the first match wins (TES-862). */
const SCREEN_HELP: Record<string, [RegExp, string][]> = {
  content: [[/[?&]history=/, 'manual/history.md'], [/[?&]comments=/, 'manual/comments.md'], [/^[^/?]+\/[^/?]/, 'manual/create-and-edit.md']],
  media: [[/^[^/?]/, 'manual/edit-an-image.md']],
  submissions: [[/^[^/?]+\/settings/, 'manual/make-a-form.md']],
  settings: [[/^members\/approvals/, 'manual/review.md'], [/^members\/roles/, 'manual/custom-roles.md'], [/^members/, 'manual/invite-people.md'], [/^notifications/, 'manual/notifications.md'], [/^api\/mcp-servers/, 'manual/mcp-servers.md']],
}

/** The built-in tool of a path segment under /p/:pid/:ds. */
export const toolOf = (segment: string | undefined) => TOOLS.find((t) => t.id === segment)
/** Is this a first-level section of a project (a link that left out the dataset has it in the dataset's place)? */
export const isProjectSection = (segment: string) => !!toolOf(segment) || Object.hasOwn(PLACES, segment)
/** The docs page Help opens on a section, or on a screen inside it (`rest`: the address after the section, with its query). */
export const sectionHelp = (segment: string, rest = '') =>
  (Object.hasOwn(SCREEN_HELP, segment) ? SCREEN_HELP[segment].find(([at]) => at.test(rest))?.[1] : undefined)
  ?? toolOf(segment)?.help ?? (isProjectSection(segment) ? PLACES[segment] : 'README.md')

/** Every built-in tool this person may open. */
export const allowedTools = (p: ProjectCtxValue) => TOOLS.filter((t) => !refusal(t, p))
/** Is a tool the person may open in the sidebar (or its More) now? */
export const toolInUse = (p: ProjectCtxValue, t: ProjectTool) => !t.inUse || t.inUse(p)

/** The tools a person's sidebar has without pinning them (TES-779), by permission: there is no setting for it. */
export function sidebarTools(who: { perms: ReadonlySet<string>; can: (perm: string) => boolean }): string[] {
  const role: ToolRole = who.perms.has('admin') ? 'admin' : who.can('schema:write') ? 'developer' : 'editor'
  return TOOLS.filter((t) => t.sidebar?.includes(role)).map((t) => t.id)
}

/** What a plugin's Studio module says about a tool (`Tool` of sdk/studio.d.ts), with its plugin. */
export interface PluginToolRef extends ToolRef { title: string; section?: unknown; icon?: unknown }
/** A plugin's tool as a tool of the project; `all` are the tools of every plugin that is on (its tabs are among them). */
export const pluginTool = (t: PluginToolRef, all: PluginToolRef[], icon: (v: unknown) => Icon): ProjectTool => defineTool(
  { id: toolKey(t), label: t.title, icon: icon(t.icon), section: navSectionOf(t.section), help: PLACES.plugins, keywords: `${t.plugin} ${t.name} plugin` },
  { plugin: t.plugin, name: t.name, tabs: parentTool(t, all) ? [] : toolTabs(t, all).slice(1).map((x) => pluginTool(x, all, icon)) },
)

/** Is the tool (or one of its tabs) open at this path (its segments under /p/:pid/:ds)? */
export const toolOpen = (t: ProjectTool, segments: string[]): boolean => t.path.every((s, i) => segments[i] === s) || t.tabs.some((x) => toolOpen(x, segments))

/**
 * TES-311: start loading the code of the tool a /admin/p/:pid/:ds/<tool> address opens while the project and its schema
 * are still being fetched (Content for the project's root).
 */
export function preloadTool(pathname: string) {
  const m = /^(?:\/admin)?\/p\/[^/]+(?:\/[^/]+)?(?:\/([^/]+))?/.exec(pathname)
  const t = m && toolOf(m[1] ?? 'content')
  if (t?.preload) t.routes![0].screen.load().catch(() => { /* the route loads it again and shows the error */ })
}

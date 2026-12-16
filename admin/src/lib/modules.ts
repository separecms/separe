// 0.17: modules in the Studio (server: src/modules.ts): parts of the core, switched on or off (plugins are Server admin › Modules & plugins). The project view's `modules` drives the project's
// navigation (useProject().moduleOn); GET /v1/instance/modules drives the instance's (Admin tabs).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useAuth } from './auth'
import { BarChart3, Blocks, BookMarked, Bot, BrickWallShield, CalendarDays, Fingerprint, Inbox, Languages, Link2, LockKeyhole, Mail, MessageSquare, MessagesSquare, NotebookPen, Radar, Rss, Sparkles, UserRound, Workflow, type LucideIcon, BellRing, Newspaper } from 'lucide-react'
import type { ModuleName, ModuleState } from './types'

export const MODULE_TITLES: Record<ModuleName, string> = {
  ai: 'AI', agents: 'AI agents', forms: 'Forms and submissions', automations: 'Automations', notifications: 'Notifications', digests: 'Digests', firewall: 'Firewall', translation: 'Translation workflow', analytics: 'Analytics', profiles: 'User profiles', calendar: 'Publishing calendar', comments: 'Comments', discussions: 'Discussions', notes: 'Notes', feeds: 'Feeds', type_locks: 'Type locks', magic_link: 'Magic link', reach_probe: 'Reachability probe', client_details: 'Client details', preview_links: 'Preview links', knowledge: 'Knowledge bases', chat: 'Chat channels',
}

/** modules-ui: an icon per module for the Modules lists; a module the Studio does not know gets the generic one. */
const MODULE_ICONS: Record<string, LucideIcon> = {
  ai: Sparkles, agents: Bot, forms: Inbox, automations: Workflow, notifications: BellRing, digests: Newspaper, firewall: BrickWallShield, translation: Languages, analytics: BarChart3, profiles: UserRound,
  calendar: CalendarDays, comments: MessageSquare, discussions: MessagesSquare, notes: NotebookPen, feeds: Rss, type_locks: LockKeyhole, magic_link: Mail, reach_probe: Radar, client_details: Fingerprint, preview_links: Link2, knowledge: BookMarked, chat: MessagesSquare,
}
export const moduleIcon = (name: string): LucideIcon => MODULE_ICONS[name] ?? Blocks

/** modules-ui: a group of the Modules lists (GET /v1/instance/modules `categories`, in display order). */
export interface ModuleCategory { id: string; title: string; description: string }

export interface ModuleRow extends ModuleState { title: string; description: string;
  /** modules-ui (TES-629): one line for lists */ summary?: string
  /** modules-ui: what stops while it is off, in one or two sentences (the confirmation before turning it off) */ offSummary?: string
  /** modules-ui: its group (a ModuleCategory id) */ category?: string
  /** modules-ui: modules it needs to do anything (agents: ai) */ requires?: string[]
  /** modules-ui: its guide, a docs path without .md (/help/<docs>) */ docs?: string
  /** 0.54: what keeps working while it is off */ whenOff: string; /** ai, forms, discussions and type_locks: on until an admin turns them off */ defaultOn: boolean
  /** TES-537: decided for the whole server only (no organization or project switch) */ instanceOnly?: boolean
  /** TES-537: the Server admin page that owns its switch (the Modules page links there instead of showing a switch) */ manage?: { label: string; path: string } }
/** `stored`: what the server saved, { "<module>": true | false }; a module left out follows its default. */
export interface ModulesView { modules: ModuleRow[]; stored: Record<string, boolean>; /** modules-ui */ categories?: ModuleCategory[] }
export const instanceModulesKey = ['instance-modules'] as const

/** The instance's modules (any signed-in person may read them). */
export function useInstanceModules(enabled = true) {
  const { me } = useAuth()
  return useQuery({ queryKey: instanceModulesKey, queryFn: () => api<ModulesView>('/v1/instance/modules'), enabled: !!me && enabled, staleTime: 60_000 })
}

/** Is the module on for the instance? Undefined while loading. */
export function useInstanceModuleOn(name: ModuleName): boolean | undefined {
  const q = useInstanceModules()
  return q.data ? !!q.data.modules.find((m) => m.name === name)?.enabled : undefined
}

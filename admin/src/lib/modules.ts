// 0.17: modules in the Studio (server: src/modules.ts): parts of the core, switched on or off (plugins are Server admin › Modules & plugins). The project view's `modules` drives the project's
// navigation (useProject().moduleOn); GET /v1/instance/modules drives the instance's (Admin tabs).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useAuth } from './auth'
import { BarChart3, Blocks, Bot, BrickWallShield, Hammer, Inbox, Languages, MessageSquare, MessagesSquare, NotebookPen, Rss, Sparkles, UserRound, UsersRound, Waypoints, Workflow, type LucideIcon, BellRing, Plug } from 'lucide-react'
import type { ModuleName, ModuleState } from './types'

/** modules-ui: an icon per module for the Modules lists (titles and texts come from the server); a module the Studio does not know gets the generic one. */
const MODULE_ICONS: Record<ModuleName, LucideIcon> = {
  ai: Sparkles, craft: Hammer, agents: Bot, forms: Inbox, automations: Workflow, notifications: BellRing, firewall: BrickWallShield, translation: Languages, analytics: BarChart3, profiles: UserRound,
  workspace: UsersRound, 'workspace.comments': MessageSquare, 'workspace.discussions': MessagesSquare, 'workspace.notes': NotebookPen, feeds: Rss, graphql: Waypoints, mcp_servers: Plug,
}
export const moduleIcon = (name: string): LucideIcon => (MODULE_ICONS as Record<string, LucideIcon>)[name] ?? Blocks

/** modules-ui: a group of the Modules lists (GET /v1/instance/modules `categories`, in display order). */
export interface ModuleCategory { id: string; title: string; description: string }

export interface ModuleRow extends ModuleState { title: string; description: string;
  /** modules-ui (TES-629): one line for lists */ summary?: string
  /** modules-ui: what stops while it is off, in one or two sentences (the confirmation before turning it off) */ offSummary?: string
  /** modules-ui: its group (a ModuleCategory id) */ category?: string
  /** modules-ui: modules it needs to do anything (agents: ai) */ requires?: string[]
  /** modules-ui: its guide, a docs path without .md (/help/<docs>) */ docs?: string
  /** 0.54: what keeps working while it is off */ whenOff: string; /** On until an admin turns it off */ defaultOn: boolean }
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

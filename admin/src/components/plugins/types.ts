// What the Studio itself knows about a plugin. The contract with a plugin's Studio module (its actions, panels, tools,
// slots and their props) is sdk/studio.d.ts, imported as `@separecms/studio` (admin/tsconfig.app.json).
import type { StudioPluginDefinition } from '@separecms/studio'
import type { FieldDef } from '@/lib/types'
import type { PluginAuthor, PluginNetwork } from '@/lib/plugins'

/** What GET /v1/projects/:pid/plugins returns per plugin (subset used by the Studio). */
export interface ServerPlugin {
  name: string
  version: string
  apiVersion: number
  title: string
  description: string
  enabled: boolean
  enabledByDefault: boolean
  configured: boolean
  /** 0.18 (TES-323): the instance switch; a project cannot turn on a plugin the instance has off (servers before 0.18: absent). */
  instanceEnabled?: boolean
  /** 0.54: off because a module it needs is off ("llm": "required" plugins need the AI module). */
  offByModule?: 'ai' | null
  /** TES-892: its parts with their own switch (`<plugin>.<part>`). */
  parts?: { name: string; title: string; description: string; enabled: boolean; instanceEnabled: boolean }[]
  icon?: string | null
  /** 0.31: a custom SVG icon as a data URL (PluginIconBox paints it as a mask). */
  iconUrl?: string | null
  category?: string | null
  author?: PluginAuthor | string | null
  docs?: string | null
  /** Manifest permissions: a list or a `{ read: 'content:read' }` map (see permissionList). */
  permissions?: string[] | Record<string, string> | null
  network?: PluginNetwork | null
  /** Admins only. */
  warnings?: string[]
  options: Record<string, unknown>
  secrets: Record<string, { set: boolean }>
  optionsSchema: FieldDef[]
  /** 0.21 (WS-W): options this project sets itself, and options only the instance sets. */
  overrides?: string[]
  instanceOnlyOptions?: string[]
  provides: { hooks: string[]; /** TES-244: hooks receive private documents (servers before 0.5: absent) */ includePrivate?: boolean; routes: boolean; mcpTools: boolean; validators: string[]; schemaTypes: string[]; studio: boolean; translationProviders?: string[] /* WS-T */; automationSteps?: string[]; fieldTypes?: string[]; skills?: string[] /* 0.18 */ }
  studio: { entry: string } | null
  routesBase: string | null
  /** 2026-11-17: its settings screens (project pages appear in Settings › Modules & plugins while it is on). */
  settings?: { id: string; title: string; description: string | null; scope: 'instance' | 'project'; icon: string | null; component: boolean; part?: string | string[] | null }[]
  health?: { calls: number; failures: number; errors: { at: string; where: string; projectId?: string; message: string; count?: number }[] }
}

export interface LoadedStudioPlugin { name: string; title: string; def: StudioPluginDefinition }

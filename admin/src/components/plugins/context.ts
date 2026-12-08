// Shared plugin state for the Studio (kept separate from the provider to avoid import cycles with ./sdk).
import { createContext, useContext } from 'react'
import type { LoadedStudioPlugin, ServerPlugin } from './types'
import type { PluginLoadError } from '@/lib/plugins'

export const pluginsKey = (pid: string) => ['plugins', pid] as const

export interface PluginsCtx {
  /** Server-side description of every installed plugin (enabled or not). */
  server: ServerPlugin[]
  /** 0.18: plugins that failed to load on the server (project admins only; empty otherwise). */
  loadErrors: PluginLoadError[]
  /** Studio modules that loaded successfully. */
  loaded: LoadedStudioPlugin[]
  /** Studio modules that failed to load, by plugin name. */
  errors: Record<string, string>
  loading: boolean
  /** State of the GET /plugins request. */
  status: 'pending' | 'error' | 'success'
  error: unknown
}
export const PluginsContext = createContext<PluginsCtx>({ server: [], loadErrors: [], loaded: [], errors: {}, loading: false, status: 'success', error: null })
export const usePluginsContext = () => useContext(PluginsContext)

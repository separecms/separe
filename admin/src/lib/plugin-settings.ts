// 2026-11-17: plugin settings screens (server: src/plugins/settings-api.ts). A plugin's settings live on their own pages,
// apart from its detail page: instance pages in Server admin › Modules & plugins (/instance/plugin-settings/<plugin>/<page>),
// project pages in each project's Settings › Modules & plugins (settings/plugin-settings/<plugin>/<page>). Pages exist
// only while the plugin is on.
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api, ApiError, getCsrf, studioHeaders } from './api'
import { useAuth } from './auth'
import type { FieldDef } from './types'

export type SettingsScope = 'instance' | 'project'
/** A page's live preview (the plugin's settingsPreview draws it). */
export interface SettingsPreviewSpec { title?: string; description?: string; aspect?: string }
export interface SettingsPageSummary { id: string; title: string; description: string | null; icon: string | null; component: string | null; preview?: SettingsPreviewSpec | null; empty?: { fields: string[]; title: string; description?: string } | null; /** TES-517: edited in this tool of the plugin ("share-images", "ai#llms") */ tool?: string | null; /** TES-892: the part of the plugin it belongs to, or the parts that share it */ part?: string | string[] | null; /** The settings on the page, for a search */ fields?: { name: string; title: string }[] }
/** 2026-11-17 (owner): what a settings screen says first (the manifest's `about`). */
export interface PluginAbout { summary?: string; results?: string[]; instance?: string; project?: string; guide?: string }
export interface SettingsPluginInfo { description?: string | null; about?: PluginAbout | null; docs?: string | null }
export interface SettingsPlugin extends SettingsPluginInfo { name: string; title: string; version: string; icon: string | null; iconUrl: string | null; pages: SettingsPageSummary[] }
export interface SettingsSection { title?: string; description?: string; fields: string[] }
export interface SettingsSecret { set: boolean; hint?: string | null; updatedAt?: string | null; source: 'instance' | 'config' | 'project' | null }

/** GET …/plugins/:name/settings/:page */
export interface SettingsPageView {
  plugin: SettingsPluginInfo & { name: string; title: string; version: string; icon: string | null; iconUrl: string | null; active: boolean }
  scope: SettingsScope
  page: SettingsPageSummary & { sections: SettingsSection[] }
  pages: SettingsPageSummary[]
  schema: FieldDef[]
  values: Record<string, unknown>
  /** What a field shows after Reset: the default (instance) or the server's value (project). */
  inherited: Record<string, unknown>
  inheritedFrom: Record<string, 'default' | 'config'>
  /** Keys this level sets (Reset removes them). */
  overridden: string[]
  secrets: Record<string, SettingsSecret>
  /** Keys set elsewhere (separe.config) with the reason. */
  locked: Record<string, { source: 'config'; reason: string }>
  instanceOnly: string[]
  readOnly: boolean
  problems: string[]
  updatedAt: string | null
  updatedBy: string | null
}

export const instanceSettingsKey = ['plugin-settings', 'instance'] as const
export const projectSettingsKey = (pid: string) => ['plugin-settings', 'project', pid] as const
export const settingsPageKey = (scope: SettingsScope, name: string, page: string, pid?: string) => ['plugin-settings', scope, pid ?? '', name, page] as const

const enc = encodeURIComponent
export const settingsPageUrl = (scope: SettingsScope, name: string, page: string, pid?: string) =>
  scope === 'instance' ? `/v1/instance/plugins/${enc(name)}/settings/${enc(page)}` : `/v1/projects/${enc(pid ?? '')}/plugins/${enc(name)}/settings/${enc(page)}`

/** Server admin › Modules & plugins: the plugins on for the server with instance pages (instance admins only). */
export function useInstancePluginSettings(enabled = true) {
  const { me } = useAuth()
  const on = enabled && !!me?.user.isInstanceAdmin
  return useQuery({ queryKey: instanceSettingsKey, enabled: on, staleTime: 30_000, queryFn: () => api<{ plugins: SettingsPlugin[] }>('/v1/instance/plugin-settings') })
}

/** Settings › Modules & plugins: the plugins on in the project with project pages. */
export function useProjectPluginSettings(pid: string | undefined) {
  return useQuery({ queryKey: projectSettingsKey(pid ?? ''), enabled: !!pid, staleTime: 30_000, queryFn: () => api<{ plugins: SettingsPlugin[] }>(`/v1/projects/${enc(pid!)}/plugin-settings`) })
}

/** One settings page. */
export function useSettingsPage(scope: SettingsScope, name: string, page: string | undefined, pid?: string) {
  return useQuery({
    queryKey: settingsPageKey(scope, name, page ?? '', pid), enabled: !!page && (scope === 'instance' || !!pid), staleTime: 0, retry: false,
    queryFn: () => api<SettingsPageView>(settingsPageUrl(scope, name, page!, pid)),
  })
}

export function saveSettingsPage(scope: SettingsScope, name: string, page: string, values: Record<string, unknown>, pid?: string) {
  return api<SettingsPageView & { saved: boolean }>(settingsPageUrl(scope, name, page, pid), { method: 'PUT', body: { values } })
}

/**
 * The live preview of a page with the form's unsaved values: an image (Blob). Errors are ApiErrors like any request.
 * `signal` cancels an outdated request.
 */
export async function fetchSettingsPreview(scope: SettingsScope, name: string, page: string, values: Record<string, unknown>, pid: string | undefined, signal?: AbortSignal): Promise<Blob> {
  const path = `${settingsPageUrl(scope, name, page, pid)}/preview`
  const res = await fetch(path, {
    method: 'POST', signal, credentials: 'same-origin', body: JSON.stringify({ values }),
    headers: { ...studioHeaders(path), 'content-type': 'application/json', ...(getCsrf() ? { 'x-csrf-token': getCsrf() } : {}) },
  })
  if (!res.ok) {
    let env: { code?: string; message?: string; hint?: string } = {}
    try { env = (await res.json())?.error ?? {} } catch { /* not JSON */ }
    throw new ApiError(res.status, env)
  }
  return res.blob()
}

/** Where a plugin's guide is: a Help page (`about.guide`, with an optional heading anchor), else its `docs` URL. */
export function guideLink(info: SettingsPluginInfo, scope: SettingsScope, to: ((...segments: string[]) => string) | undefined, anchor?: string): { href: string; external: boolean } | null {
  const guide = info.about?.guide
  if (guide) {
    const base = scope === 'project' && to ? to('help', ...guide.split('/')) : `/help/${guide}`
    return { href: anchor ? `${base}#${anchor}` : base, external: false }
  }
  if (info.docs) return { href: anchor ? `${info.docs}#${anchor}` : info.docs, external: true }
  return null
}

/** After a plugin is turned on or off, installed or uninstalled: the settings navigation changes. */
export const invalidatePluginSettings = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ['plugin-settings'] })

/** Studio paths (without the /admin basename). */
export const instanceSettingsPath = (name: string, page?: string) => `/instance/plugin-settings/${enc(name)}${page ? `/${enc(page)}` : ''}`

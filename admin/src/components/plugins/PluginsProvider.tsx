// Loads the Studio modules of plugins enabled in the current project and exposes their extension points.
// Modules are plain browser ES modules served at /admin/plugins/<name>/…; React and the Studio API reach them
// through the import map in index.html (see ./sdk.ts), so plugins never bundle their own React.
import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Puzzle } from 'lucide-react'
import { api } from '@/lib/api'
import { isPluginModulePath } from '@/lib/urls'
import { useOptionalProject } from '@/lib/project'
import { icons } from './icons'
import { PluginsContext as Ctx, usePluginsContext, type PluginsCtx } from './context'
import type { PluginLoadError } from '@/lib/plugins'
import type { ArrayItemPreview, AssetAiAction, AssetPanel, AssetSource, AssistAction, DocumentAction, DocumentBadge, DocumentPanel, DocumentView, FieldComponentProps, MediaAction, MediaAssetKind, PortableTextBlock, StudioPluginDefinition, Tool, TypesFilter } from '@separecms/studio'
import type { LoadedStudioPlugin, ServerPlugin } from './types'

export { pluginsKey, usePluginsContext } from './context'


const moduleCache = new Map<string, Promise<StudioPluginDefinition>>()

/**
 * TES-518: a plugin's Studio module outside the project's PluginsProvider (the widgets of the organization and instance
 * dashboards): the same cache, checks and Studio globals.
 */
export async function loadStudioModule(name: string, version: string, entry: string): Promise<StudioPluginDefinition> {
  const { installStudioGlobals } = await import('./sdk')
  installStudioGlobals()
  return importPlugin({ name, version, studio: { entry } } as ServerPlugin)
}

async function importPlugin(p: ServerPlugin): Promise<StudioPluginDefinition> {
  // Plugin code comes from this server's plugin routes only (lib/urls.ts).
  if (!isPluginModulePath(p.studio!.entry)) throw new Error(`the Studio module address "${p.studio!.entry}" is not a plugin route of this server`)
  const url = `${p.studio!.entry}?v=${encodeURIComponent(p.version)}`
  let promise = moduleCache.get(url)
  if (!promise) {
    promise = import(/* @vite-ignore */ url).then(async (mod) => {
      let def = mod.default ?? mod.plugin
      if (typeof def === 'function') def = await def()
      if (!def || typeof def !== 'object') throw new Error('the module must export default defineStudioPlugin({ … })')
      if (def.name !== p.name) throw new Error(`the module declares name "${def.name}", expected "${p.name}"`)
      if (def.apiVersion !== undefined && def.apiVersion !== 1) throw new Error(`unsupported Studio apiVersion ${def.apiVersion}`)
      for (const href of (def as StudioPluginDefinition).stylesheets ?? []) {
        const abs = new URL(href, new URL(url, location.href)).href
        if (document.querySelector(`link[data-plugin-style="${CSS.escape(abs)}"]`)) continue
        const link = document.createElement('link')
        link.rel = 'stylesheet'; link.href = abs; link.dataset.pluginStyle = abs
        document.head.appendChild(link)
      }
      return def as StudioPluginDefinition
    })
    moduleCache.set(url, promise)
    promise.catch(() => moduleCache.delete(url))
  }
  return promise
}

/** TES-892: the module without what belongs to a part (`part: '<name>'` on an entry) that is off in the project. */
function onlyPartsOn(def: StudioPluginDefinition, parts: ServerPlugin['parts']): StudioPluginDefinition {
  const off = new Set((parts ?? []).filter((x) => !x.enabled).map((x) => x.name))
  if (!off.size) return def
  return Object.fromEntries(Object.entries(def).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x: { part?: string } | string) => typeof x === 'string' || !x?.part || !off.has(x.part)) : v])) as unknown as StudioPluginDefinition
}

export function PluginsProvider({ children }: { children: ReactNode }) {
  const p = useOptionalProject()
  const pid = p?.pid ?? ''
  const q = useQuery({ queryKey: ['plugins', pid], enabled: !!pid, staleTime: 60_000, queryFn: () => api<{ plugins: ServerPlugin[]; loadErrors?: PluginLoadError[] }>(`/v1/projects/${pid}/plugins`) })
  const server = useMemo(() => q.data?.plugins ?? [], [q.data])
  const loadErrors = useMemo(() => q.data?.loadErrors ?? [], [q.data])
  const wanted = server.filter((s) => s.enabled && s.studio)
  const key = wanted.map((s) => [`${s.name}@${s.version}`, ...(s.parts ?? []).filter((x) => x.enabled).map((x) => x.name)].join('.')).join(',')
  const [state, setState] = useState<{ key: string; loaded: LoadedStudioPlugin[]; errors: Record<string, string> }>({ key: '', loaded: [], errors: {} })

  useEffect(() => {
    if (!wanted.length) { setState({ key, loaded: [], errors: {} }); return }
    let cancelled = false
    // The Studio API (UI kit, hooks) is only loaded when a project actually has Studio plugins.
    import('./sdk').then(({ installStudioGlobals }) => { installStudioGlobals(); return Promise.allSettled(wanted.map(importPlugin)) }).then((results) => {
      if (cancelled) return
      const loaded: LoadedStudioPlugin[] = []
      const errors: Record<string, string> = {}
      results.forEach((r, i) => {
        const s = wanted[i]
        if (r.status === 'fulfilled') loaded.push({ name: s.name, title: s.title, def: onlyPartsOn(r.value, s.parts) })
        else { errors[s.name] = (r.reason as Error)?.message ?? String(r.reason); console.error(`[plugin:${s.name}] Studio module failed to load:`, r.reason) }
      })
      setState({ key, loaded, errors })
    })
    return () => { cancelled = true }
  }, [key])

  const value = useMemo<PluginsCtx>(() => ({
    server, loadErrors, loaded: state.key === key ? state.loaded : [], errors: state.errors, loading: q.isLoading || state.key !== key, status: q.status, error: q.error,
  }), [server, loadErrors, state, key, q.isLoading, q.status, q.error])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

// ------------------------------------------------------------------------------------------------ extension lookups

export type PluginComponent<P> = { plugin: string; component: ComponentType<P> }

/** A plugin input for a field: `options.component` wins over a by-type registration. */
export function usePluginField(field: { type: string; options?: Record<string, unknown> }, kind: string): PluginComponent<FieldComponentProps> | null {
  const { loaded } = usePluginsContext()
  if (!loaded.length) return null
  const wanted = typeof field.options?.component === 'string' ? field.options.component : null
  if (wanted) for (const l of loaded) { const c = l.def.fieldComponents?.[wanted]; if (c) return { plugin: l.name, component: c } }
  for (const l of loaded) { const c = l.def.fieldTypes?.[field.type] ?? l.def.fieldTypes?.[kind]; if (c) return { plugin: l.name, component: c } }
  return null
}

/**
 * Whether an entry's `types` covers a document type: a list of type names (empty or absent: every type), or (0.54) a
 * function of the expanded type, the plugin's effective options and the project, so a plugin can follow its own
 * settings (the SEO plugin's "Applies to"). A function that throws hides the entry.
 */
function useForType() {
  const { server } = usePluginsContext()
  const p = useOptionalProject()
  return useCallback((plugin: string, types: TypesFilter | undefined, type: string) => {
    if (typeof types !== 'function') return !types?.length || types.includes(type)
    const typeDef = p?.schema.types.find((t) => t.name === type)
    if (!typeDef || !p) return false
    try { return !!types(typeDef, { options: server.find((s) => s.name === plugin)?.options ?? {}, project: p.project }) } catch (e) {
      console.error(`[plugin:${plugin}] types() failed for ${type}:`, e)
      return false
    }
  }, [server, p?.schema, p?.project]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function usePluginDocumentActions(type: string): (DocumentAction & { plugin: string })[] {
  const { loaded } = usePluginsContext()
  const forType = useForType()
  return loaded.flatMap((l) => (l.def.documentActions ?? []).filter((a) => forType(l.name, a.types, type)).map((a) => ({ ...a, plugin: l.name })))
}

export function usePluginDocumentPanels(type: string): (DocumentPanel & { plugin: string })[] {
  const { loaded } = usePluginsContext()
  const forType = useForType()
  return loaded.flatMap((l) => (l.def.documentPanels ?? []).filter((x) => forType(l.name, x.types, type)).map((x) => ({ ...x, plugin: l.name })))
}

/** 0.20 (TES-328): ✨ assist actions of the loaded plugins for a document type. */
export function usePluginAssistActions(type: string): (AssistAction & { plugin: string; pluginTitle: string })[] {
  const { loaded } = usePluginsContext()
  const forType = useForType()
  return loaded.flatMap((l) => (l.def.assistActions ?? []).filter((a) => a && typeof a.useItems === 'function' && forType(l.name, a.types, type)).map((a) => ({ ...a, plugin: l.name, pluginTitle: l.title })))
}

/** 0.28: the plugin registration for a Portable Text block type (first enabled plugin wins), or null. */
export function usePluginPortableTextBlock(type: string): (PortableTextBlock & { plugin: string }) | null {
  const { loaded } = usePluginsContext()
  for (const l of loaded) {
    const b = (Array.isArray(l.def.portableTextBlocks) ? l.def.portableTextBlocks : []).find((x) => x && x.type === type)
    if (b) return { ...b, plugin: l.name }
  }
  return null
}

/** 2026-11-22: the plugin preview for an array item type outside rich text (first enabled plugin wins), or null. */
export function usePluginArrayItemPreview(type: string | undefined): (ArrayItemPreview & { plugin: string }) | null {
  const { loaded } = usePluginsContext()
  if (!type) return null
  for (const l of loaded) {
    const b = (Array.isArray(l.def.arrayItemPreviews) ? l.def.arrayItemPreviews : []).find((x) => x && x.type === type)
    if (b) return { ...b, plugin: l.name }
  }
  return null
}

type Listed = 'mediaActions' | 'assetPanels' | 'assetAiActions' | 'assetSources' | 'documentBadges' | 'documentViews'
type Entry<K extends Listed> = NonNullable<StudioPluginDefinition[K]>[number]
type Tagged<T> = T & { plugin: string; pluginTitle: string }

/** 0.30: the loaded plugins' entries of one list-valued key; malformed entries are skipped. */
function useEntries<K extends Listed>(key: K, ok: (x: Entry<K>, plugin: string) => boolean): Tagged<Entry<K>>[] {
  const { loaded } = usePluginsContext()
  return loaded.flatMap((l) => {
    const list = l.def[key]
    if (!Array.isArray(list)) return []
    return (list as Entry<K>[]).filter((x) => !!x && typeof x === 'object' && typeof x.name === 'string' && ok(x, l.name)).map((x) => ({ ...x, plugin: l.name, pluginTitle: l.title }))
  })
}
const forKind = (kinds: string[] | undefined, kind: string | undefined) => !kinds?.length || (!!kind && kinds.includes(kind))

/** 0.30: media library actions for the toolbar or the selection bar. */
export function usePluginMediaActions(placement: MediaAction['placement']): Tagged<MediaAction>[] {
  return useEntries('mediaActions', (a) => a.placement === placement && (typeof a.run === 'function' || !!a.dialog))
}

/** 0.30: asset detail sections for an asset kind (TES-837: tabs or side cards). */
export function usePluginAssetPanels(kind: MediaAssetKind | undefined): Tagged<AssetPanel>[] {
  return useEntries('assetPanels', (x) => !!x.component && forKind(x.kinds, kind))
}

/** TES-837: AI actions on a media file of a kind. */
export function usePluginAssetAiActions(kind: MediaAssetKind | undefined): Tagged<AssetAiAction>[] {
  return useEntries('assetAiActions', (x) => typeof x.run === 'function' && Array.isArray(x.fills) && forKind(x.kinds, kind))
}

/** 0.30: asset picker tabs for image or file fields. */
export function usePluginAssetSources(kind: 'image' | 'file'): Tagged<AssetSource>[] {
  return useEntries('assetSources', (x) => !!x.component && Array.isArray(x.kinds) && x.kinds.includes(kind))
}

/** 0.30: editor header badges for a document type. */
export function usePluginDocumentBadges(type: string): Tagged<DocumentBadge>[] {
  const forType = useForType()
  return useEntries('documentBadges', (x, plugin) => typeof x.useBadge === 'function' && forType(plugin, x.types, type))
}

/** 0.30: full-width document views for a document type. */
export function usePluginDocumentViews(type: string): Tagged<DocumentView>[] {
  const forType = useForType()
  return useEntries('documentViews', (x, plugin) => !!x.component && forType(plugin, x.types, type))
}

/** Every tool of the plugins on in the project, tabs of other tools included (lib/nav-sections.ts: topTools, toolTabs). */
export function usePluginTools(): (Tool & { plugin: string; part?: string })[] {
  const { loaded } = usePluginsContext()
  // Stable while the loaded plugins are (the ⌘K palette memoizes its rows on it).
  return useMemo(() => loaded.flatMap((l) => (l.def.tools ?? []).map((t) => ({ ...t, plugin: l.name }))), [loaded])
}

/** Resolve a plugin icon: a name from the shared `icons` set (`'Rocket'`), a component, or the puzzle fallback. */
export function pluginIcon(icon: unknown): ComponentType<{ className?: string }> {
  if (typeof icon === 'function' || (typeof icon === 'object' && icon !== null)) return icon as ComponentType<{ className?: string }>
  return (typeof icon === 'string' && (icons as Record<string, ComponentType<{ className?: string }>>)[icon]) || Puzzle
}

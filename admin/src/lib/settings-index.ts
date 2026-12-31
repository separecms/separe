// TES-885: everything a search of a project's settings finds, one list for the search in Settings and for ⌘K: the pages
// and the settings inside them (SETTINGS in lib/nav.ts), the settings of the plugins that are on, and the modules and
// plugins that are off, which lead to their switch. Only what the person has here: visibleSettings() decides.
import { useMemo } from 'react'
import type { LucideIcon } from 'lucide-react'
import { pluginIcon, usePluginsContext } from '@/components/plugins/PluginsProvider'
import { SETTINGS, visibleSettings } from './nav'
import { destinations, visible } from './nav-tree'
import { ACCOUNT, accountEnv, accountPath } from './account-nav'
import { useSingleOrganization } from './organizations'
import type { Findable } from './nav-rules'
import { moduleIcon, useInstanceModules } from './modules'
import { useProjectPluginSettings, type SettingsPlugin } from './plugin-settings'
import { typeIcon } from './icons'
import { documentTypes } from './schema'
import { typeLink } from './sites'
import { useProjectTools } from '@/components/plugins/useProjectTools'
import { useProject, type ProjectCtxValue } from './project'
import { useAuth } from './auth'

/** A place a search finds. `to` is its address in the Studio. */
export interface Place extends Findable { key: string; icon: LucideIcon; to: string }

/** The settings pages of plugins that are on: the plugin, its pages and the settings on them. Also for Server admin. */
export function pluginPlaces(plugins: SettingsPlugin[] | undefined, trail: string, to: (plugin: string, page?: string) => string): Place[] {
  return (plugins ?? []).flatMap((x): Place[] => {
    const icon = pluginIcon(x.icon) as LucideIcon
    const own = `${trail} › ${x.title}`
    return [
      { key: `plugin-settings/${x.name}`, label: x.title, trail, icon, hint: `${x.title} settings`, keywords: `${x.name} plugin settings options`, to: to(x.name) },
      ...x.pages.flatMap((pg): Place[] => {
        const at = to(x.name, x.pages.length > 1 ? pg.id : undefined)
        const fields = pg.fields ?? []
        return [
          ...(x.pages.length > 1 ? [{ key: `plugin-settings/${x.name}/${pg.id}`, label: pg.title, trail: own, icon, hint: pg.description ?? undefined, keywords: `${x.name} ${pg.id}${pg.tool ? ` ${fields.map((f) => f.title).join(' ')}` : ''}`, to: at }] : []),
          // A page that is edited in one of the plugin's tools has no form to jump into.
          ...(pg.tool || pg.component ? [] : fields.map((f): Place => ({ key: `plugin-settings/${x.name}/${pg.id}#${f.name}`, label: f.title, trail: x.pages.length > 1 ? `${own} › ${pg.title}` : own, icon, to: `${at}#setting-${f.name}` }))),
        ]
      }),
    ]
  })
}

/** What is off here and can be turned on in Modules & plugins. */
export interface OffPart { key: string; title: string; text?: string; icon: LucideIcon; to: string[]; query?: string }

/** The places, from what is known of the project (the hook below reads it; test/studio-navigation.test.ts gives its own). */
export function settingsPlaces(p: Pick<ProjectCtxValue, 'to'> & ProjectCtxValue, o: { plugins?: SettingsPlugin[]; off?: OffPart[] } = {}): Place[] {
  const nodes = visibleSettings(p)
  const plugins = nodes.find((n) => n.id === 'plugins')
  return [
    ...destinations(SETTINGS, nodes).map((d): Place => ({ key: d.key, label: d.label, trail: d.trail, icon: d.node.icon, hint: d.hint, keywords: d.keywords, to: `${p.to('settings', ...d.path)}${d.hash ? `#${d.hash}` : ''}` })),
    ...pluginPlaces(o.plugins, 'Settings › Modules & plugins', (name, page) => p.to('settings', 'plugin-settings', name, page)),
    // Only for who has the switches: the others would find a page they do not have.
    ...(plugins ? (o.off ?? []).map((x): Place => ({ key: `off:${x.key}`, label: x.title, trail: 'Settings › Modules & plugins', icon: x.icon, hint: `Off in this project. ${x.text ?? ''}`.trim(), to: `${p.to('settings', ...x.to)}${x.query ?? ''}` })) : []),
  ]
}

/** The settings of the open project a search finds, for this person. */
export function useSettingsPlaces(enabled = true): Place[] {
  const p = useProject()
  const settings = useProjectPluginSettings(enabled ? p.pid : undefined).data?.plugins
  const modules = useInstanceModules(enabled).data?.modules
  const installed = usePluginsContext().server
  return useMemo(() => {
    const off: OffPart[] = [
      ...(modules ?? []).filter((m) => !p.moduleOn(m.name)).map((m) => ({ key: `module/${m.name}`, title: m.title, text: m.summary ?? m.description, icon: moduleIcon(m.name), to: ['plugins'], query: `?q=${encodeURIComponent(m.title)}` })),
      ...installed.filter((x) => !x.enabled).map((x) => ({ key: `plugin/${x.name}`, title: x.title, text: x.description, icon: pluginIcon(x.icon) as LucideIcon, to: ['plugins', x.name] })),
    ]
    return settingsPlaces(p, { plugins: settings, off })
  }, [p, settings, modules, installed])
}

/** The pages of the person's own account. */
export function useAccountPlaces(enabled = true): Place[] {
  const { single } = useSingleOrganization()
  const limited = !!useAuth().me?.sso?.only
  const modules = useInstanceModules(enabled).data?.modules
  const chat = ['notifications', 'ai'].every((n) => modules?.find((m) => m.name === n)?.enabled)
  return useMemo(() => visible(ACCOUNT, accountEnv({ single, chat, limited })).map((n): Place => ({ key: `account/${n.id}`, label: n.label, trail: ACCOUNT.label, icon: n.icon, hint: n.hint, keywords: `${n.id} ${n.keywords ?? ''}`, to: accountPath(n.id) })), [single, chat, limited])
}

/**
 * What people look for in a project's settings that is somewhere else: the project's tools (Schema, SEO), the documents
 * that hold a website's own settings ("Site settings"), and the person's account (their own two-factor).
 */
export function useOutsidePlaces(): Place[] {
  const p = useProject()
  const tools = useProjectTools()
  const account = useAccountPlaces()
  return useMemo(() => [
    ...tools.flatMap((g) => g.items.flatMap((t) => [t, ...t.tabs])).map((t): Place => ({ key: `tool/${t.id}`, label: t.label, trail: 'Project tool', icon: t.icon as LucideIcon, hint: t.hint, keywords: t.keywords, to: p.to(...t.path) })),
    ...documentTypes(p.schema).filter((t) => t.singleton && p.canReadType(t.name)).map((t): Place => ({ key: `document/${t.name}`, label: t.title ?? t.name, trail: 'Document in Content', icon: typeIcon(t) as LucideIcon, hint: t.description, keywords: t.name, to: typeLink(p.to, t, p.site) })),
    ...account,
  ], [p, tools, account])
}

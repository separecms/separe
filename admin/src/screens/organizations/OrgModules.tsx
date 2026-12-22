// 0.18 (WS-O2): Organization › Modules & plugins (administrators). Per-organization switches within what the instance
// turns on (PATCH /v1/organizations/:oid/modules { modules: { <name>: false } }); a project admin can still turn a module off
// for one project. Plugins: the instance's plugin catalog (GET /v1/plugins/catalog) with a switch per plugin, stored the
// same way (PATCH /v1/organizations/:oid/plugins { plugins: { <name>: false } }). modules-ui: the layout of every level
// (components/modules/ModulesPlugins.tsx): tabs, search, status and category filters, rows grouped by category, and a
// confirmation before turning something off.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Puzzle } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useInstanceModules } from '@/lib/modules'
import type { PluginPartEntry } from '@/lib/plugins'
import { orgApi, orgKeys, orgsUnsupported, type OrgSettings } from '@/lib/organizations'
import { Switch } from '@/components/ui/switch'
import { EmptyState } from '@/components/app/common'
import { PluginIconBox, categoryLabel } from '@/components/plugins/PluginOverview'
import { DetailBlock, LearnMore, DetailLinks, ModulesPluginsLayout, SitePage, PLUGIN_GROUPS, RowBadge, confirmTurnOff, moduleCatalogRow, moduleCatalogRows, moduleDependants, pluginOffSummary, type CatalogRow } from '@/components/modules/ModulesPlugins'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'

/** One entry of GET /v1/plugins/catalog (plugin API v2): only loaded plugins can be switched per organization. */
interface CatalogPlugin { name: string; title?: string; description?: string; version?: string | null; icon?: string | null; iconUrl?: string | null; category?: string | null; docs?: string | null; llm?: string | null; firstParty?: boolean; parts?: PluginPartEntry[]; status?: 'loaded' | 'available' | 'error'; instance?: { enabled: boolean } }

/** A stored switch map as a lookup: { name: false } is off; a name not listed follows the instance. */
const switchOn = (v: OrgSettings['plugins']) => (name: string, instanceOn: boolean) => instanceOn && v?.[name] !== false

export function OrgModules() {
  const { oid, org, canManage } = useOrg()
  const { me } = useAuth()
  const qc = useQueryClient()
  const view = useInstanceModules()
  const [busy, setBusy] = useState<string | null>(null)
  const level = { phrase: `for ${org.name}` }
  const instanceOn = (name: string) => !!view.data?.modules.find((m) => m.name === name)?.enabled
  const moduleOn = switchOn(org.settings?.modules)
  // A part (Notes) is on only where its module (Workspace) is on too; the instance's answer has that already.
  const orgOn = (name: string): boolean => {
    const partOf = view.data?.modules.find((m) => m.name === name)?.partOf
    return moduleOn(name, instanceOn(name)) && (!partOf || orgOn(partOf))
  }
  const titleOf = (name: string) => view.data?.modules.find((m) => m.name === name)?.title ?? name
  const refresh = () => qc.invalidateQueries({ queryKey: orgKeys.detail(oid) }).then(() => qc.invalidateQueries({ queryKey: ['project'] }))
  // Plugins: the catalog arrives with plugin API v2; a server without it shows no plugin list.
  const catalog = useQuery({
    queryKey: ['plugins-catalog'],
    queryFn: async () => { try { return (await api<{ plugins: CatalogPlugin[] }>('/v1/plugins/catalog')).plugins.filter((x) => !x.status || x.status === 'loaded') } catch (e) { if (orgsUnsupported(e)) return null; throw e } },
    staleTime: 60_000,
  })
  const pluginOn = switchOn(org.settings?.plugins)
  const pluginAvail = (pl: CatalogPlugin) => pl.instance?.enabled !== false
  const setModule = async (name: string, on: boolean) => {
    if (!on && !(await confirmTurnOff({ kind: 'module', title: titleOf(name), level, summary: view.data?.modules.find((m) => m.name === name)?.offSummary,
      dependants: moduleDependants(name, view.data?.modules, orgOn, (catalog.data ?? []).filter((p) => p.llm === 'required').map((p) => ({ title: p.title ?? p.name, on: pluginAvail(p) && pluginOn(p.name, true) }))) }))) return
    setBusy(name)
    try {
      await orgApi.setModules(oid, { [name]: on })
      toast.success(`${titleOf(name)} turned ${on ? 'on' : 'off'} for ${org.name}`)
      await refresh()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const setPlugin = async (name: string, title: string, on: boolean) => {
    if (!on && !(await confirmTurnOff({ kind: 'plugin', title, level, summary: pluginOffSummary('organization') }))) return
    setBusy(`plugin:${name}`)
    try { await orgApi.setPlugins(oid, { [name]: on }); toast.success(`${title} turned ${on ? 'on' : 'off'} for ${org.name}`); await refresh() } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const instanceLink = me?.user.isInstanceAdmin ? <Link className="underline underline-offset-2" to="/instance/modules">Server admin › Modules & plugins</Link> : 'Server admin › Modules & plugins'
  const offOnServer = <RowBadge locked testId="row-off-above">Off on this server</RowBadge>

  const modules: CatalogRow[] | undefined = view.data && moduleCatalogRows(view.data.modules, (m) => {
    const avail = instanceOn(m.name)
    return moduleCatalogRow(m, {
      on: orgOn(m.name), unavailable: !avail, disabled: !canManage || !avail || busy !== null, badges: !avail ? offOnServer : undefined,
      switchFor: `for ${org.name}`, isOn: orgOn, idPrefix: 'org-module', onToggle: (on) => setModule(m.name, on), titleOf,
      note: !avail ? <>Off on this server: an instance admin turns it on in {instanceLink}.</> : 'On for the organization\'s projects unless a project admin turns it off for one project.',
    })
  })
  const plugins: CatalogRow[] | undefined = catalog.data?.map((pl) => {
    const avail = pluginAvail(pl)
    const on = avail && pluginOn(pl.name, true)
    const title = pl.title ?? pl.name
    return {
      name: pl.name, title, summary: pl.description, category: pl.category ?? 'other', status: on ? 'on' : 'off', muted: !on, version: pl.version,
      icon: <PluginIconBox size="sm" icon={pl.icon} iconUrl={pl.iconUrl} />,
      badges: <>{!avail && offOnServer}{pl.llm === 'required' && <RowBadge testId="row-needs">Needs AI</RowBadge>}</>,
      control: <Switch id={`org-plugin-${pl.name}`} checked={on} disabled={!canManage || !avail || busy !== null} onCheckedChange={(v) => setPlugin(pl.name, title, v)} aria-label={`${title} plugin for ${org.name}`} />,
      parts: pl.parts?.map((x) => {
        const name = `${pl.name}.${x.name}`
        return {
          name, title: x.title, description: x.description, on: on && x.instance.enabled && pluginOn(name, true), disabled: !canManage || !on || !x.instance.enabled || busy !== null,
          badges: avail && !x.instance.enabled ? offOnServer : undefined, switchLabel: `${x.title} for ${org.name}`, onToggle: (v) => setPlugin(name, x.title, v),
        }
      }),
      details: <>
        {pl.description && <p className="text-foreground/90">{pl.description}</p>}
        <p className="text-xs text-muted-foreground">{categoryLabel(pl.category) ?? 'Other'}</p>
        <DetailBlock label="Who decides">{!avail ? <>Off on this server: an instance admin turns it on in {instanceLink}.</> : 'Each project turns it on and configures it in Settings › Modules & plugins.'}</DetailBlock>
        <DetailLinks><LearnMore docs={pl.docs} title={title} />{pl.firstParty && <SitePage kind="plugin" name={pl.name} title={title} />}</DetailLinks>
      </>,
      data: { plugin: pl.name },
    }
  })
  return (
    <>
      <SettingsHeader title="Modules & plugins" description={<>What is on in the projects of {org.name}. Modules are parts of Separe's core and plugins are extensions. The server decides what is available ({instanceLink}); here you narrow it for this organization, and a project admin can still turn a module or plugin off for one project.</>} />
      <div data-testid="org-modules-plugins">
        <ModulesPluginsLayout
          modules={{ rows: modules, loading: view.isLoading, error: view.error, onRetry: () => view.refetch(), categories: view.data?.categories ?? [], testId: 'org-modules',
            intro: 'While a module is off, its screens, settings and agent tools are hidden in the organization\'s projects. Its data stays.',
            empty: <EmptyState icon={Puzzle} title="No optional modules" variant="card">This server has no modules an organization can switch.</EmptyState> }}
          plugins={catalog.data === null ? null : {
            rows: plugins, loading: catalog.isLoading, error: catalog.error, onRetry: () => catalog.refetch(), categories: PLUGIN_GROUPS, testId: 'org-plugins',
            intro: 'Installed and turned on for the server. Each project turns its plugins on and configures them in Settings › Modules & plugins.',
            empty: <EmptyState icon={Puzzle} title="No plugins installed" variant="card">An instance admin installs plugins in Server admin › Modules & plugins.</EmptyState>,
          }} />
      </div>
    </>
  )
}

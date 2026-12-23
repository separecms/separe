// Settings › Modules & plugins (settings/plugins). modules-ui: the project's module switches and its plugins in the layout
// of every level (components/modules/ModulesPlugins.tsx): the tabs Modules and Plugins (?tab=plugins), search, the status
// and category filters, rows grouped by category, and a confirmation before turning something off. Plugins: per-project
// enablement, health (recent failures reported by the server), and the instance switch (a plugin off for the server
// cannot be turned on here). A row's name opens the plugin's page (settings/plugins/<name>: README, what it adds,
// permissions, network); Configure opens its settings in this project (settings/plugin-settings/<name>[/<page>]) while
// the plugin is on. The settings navigation has no entry per plugin.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, ArrowUpRight, Loader2, Puzzle, Settings2 } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { usePluginCatalog, usePluginReadme, type CatalogEntry } from '@/lib/plugins'
import { siteCatalogUrl } from '@/lib/site-links' // TES-753
import { invalidatePluginSettings } from '@/lib/plugin-settings'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { EmptyState, SectionCard } from '@/components/app/common'
import { DetailBlock, DetailLinks, LearnMore, ModulesPluginsLayout, SitePage, PLUGIN_GROUPS, RowBadge, confirmTurnOff, moduleCatalogRow, moduleCatalogRows, moduleDependants, pluginOffSummary, type CatalogRow } from '@/components/modules/ModulesPlugins'
import { useInstanceModules } from '@/lib/modules'
import { qk } from '@/lib/queries'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { pluginIcon, pluginsKey, usePluginTools, usePluginsContext } from '@/components/plugins/PluginsProvider'
import { toolPath } from '@/components/plugins/Slots'
import { LoadErrors } from '@/components/plugins/LoadErrors'
import { PluginTypesCard } from '@/components/plugins/PluginTypesCard'
import { HealthCard, NetworkCard, PermissionsCard, PluginIconBox, ReadmeCard, WhatItAdds, AuthorLine, categoryLabel } from '@/components/plugins/PluginOverview'
import type { ServerPlugin } from '@/components/plugins/types'
import type { ModuleName } from '@/lib/types'
import { ErrorState } from '@/components/app/StateScreen' // TES-808
import { BackLink } from '@/components/app/detail-page'

/** TES-892: is the part of the plugin that owns something on here? What has no part is the plugin's own. */
const partOn = (plugin: ServerPlugin, part: string | string[] | null | undefined) => !part || [part].flat().some((n) => plugin.parts?.find((x) => x.name === n)?.enabled)
/** The plugin's project settings pages (they show while it is on in the project). */
const projectPages = (plugin: ServerPlugin) => (plugin.settings ?? []).filter((x) => x.scope === 'project' && partOn(plugin, x.part))
const isOn = (plugin: ServerPlugin) => plugin.enabled && plugin.instanceEnabled !== false && !plugin.offByModule
const PROJECT = { phrase: 'for this project' }

export function PluginsSettings({ name }: { name?: string }) {
  const p = useProject()
  const ctx = usePluginsContext()
  const qc = useQueryClient()
  const { me } = useAuth()
  const view = useInstanceModules()
  const catalog = usePluginCatalog()
  const [busy, setBusy] = useState<string | null>(null)
  const toggles = useToggle()
  const plugins = ctx.server
  if (name && ctx.status === 'success') {
    const plugin = plugins.find((x) => x.name === name)
    if (plugin) return <PluginPage plugin={plugin} studioError={ctx.errors[plugin.name]} />
  }
  const ro = !p.can('admin') || !!p.project.archivedAt
  const titleOf = (n: string) => view.data?.modules.find((m) => m.name === n)?.title ?? n
  const llmOf = (n: string) => catalog.data?.plugins.find((x) => x.name === n)?.llm
  // The modules of this project (they were at the bottom of Settings › General until TES-517). The list is the server's
  // (GET /v1/instance/modules): no module is named here. A module the server or the organization keeps off is dimmed and
  // says who decides; one that is on can be turned off for this project (PATCH …/modules { modules: { <name>: false } }).
  const setModule = async (n: string, on: boolean) => {
    const offSummary = view.data?.modules.find((m) => m.name === n)?.offSummary
    if (!on && !(await confirmTurnOff({ kind: 'module', title: titleOf(n), level: PROJECT, summary: offSummary,
      dependants: moduleDependants(n, view.data?.modules, (x) => p.moduleOn(x as ModuleName), plugins.filter((x) => llmOf(x.name) === 'required').map((x) => ({ title: x.title, on: isOn(x) }))) }))) return
    setBusy(n)
    try {
      await p.papi.send('/modules', { method: 'PATCH', body: { modules: { [n]: on } } }) // TES-677: the body of the server and organization routes
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      toast.success(`${titleOf(n)} turned ${on ? 'on' : 'off'} for this project`)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const instanceLink = me?.user.isInstanceAdmin ? <Link className="underline underline-offset-2" to="/instance/modules">Server admin › Modules & plugins</Link> : 'Server admin › Modules & plugins'
  const modules: CatalogRow[] | undefined = view.data && moduleCatalogRows(view.data.modules, (m) => {
    const source = p.moduleSource(m.name)
    const on = p.moduleOn(m.name)
    const available = on || source === 'project'
    const above = source === 'organization' ? 'Off for the organization' : 'Off on this server'
    return moduleCatalogRow(m, {
      on, unavailable: !available, disabled: ro || !available || busy === m.name, switchFor: 'for this project', isOn: (n) => p.moduleOn(n as ModuleName), idPrefix: 'project-module',
      onToggle: (v) => setModule(m.name, v), titleOf, badges: !available ? <RowBadge locked testId="row-off-above">{above}</RowBadge> : undefined,
      note: !available
        ? (source === 'organization' ? 'Off for the organization of this project: an organization administrator chooses its modules.' : <>Turned on by an instance admin in {instanceLink}.</>)
        : 'A project admin can turn it off for this project.',
    })
  })
  return (
    <div className="space-y-6">
      <SettingsHeader title="Modules & plugins" description={<>What is on in this project. Modules are parts of Separe's core and plugins are extensions. The server and the organization decide what is available; here you turn a module or plugin off for this project, and configure the plugins that are on.</>} />
      <ReadOnlyNotice />
      {name && ctx.status === 'success' && <Alert><AlertTriangle /><AlertTitle>No plugin “{name}” on this server</AlertTitle><AlertDescription>It may have been uninstalled.</AlertDescription></Alert>}
      <div data-testid="project-modules">
        <ModulesPluginsLayout
          modules={{ rows: modules, loading: view.isLoading, error: view.error, onRetry: () => view.refetch(), categories: view.data?.categories ?? [], testId: 'project-modules-list',
            intro: 'While a module is off, its screens, settings and agent tools are hidden in this project. Its data stays.',
            empty: <EmptyState icon={Puzzle} title="No optional modules" variant="card">This server has no modules a project can switch.</EmptyState> }}
          plugins={{
            rows: ctx.status === 'success' ? plugins.map((s) => pluginRow(toggles, s, p, ctx.errors[s.name], llmOf(s.name), !!catalog.data?.plugins.find((x) => x.name === s.name)?.firstParty)) : undefined,
            loading: ctx.status === 'pending', error: ctx.status === 'error' ? ctx.error : undefined, onRetry: () => qc.invalidateQueries({ queryKey: pluginsKey(p.pid) }),
            categories: PLUGIN_GROUPS, testId: 'project-plugins-list',
            intro: 'Installed for the server by an instance admin. Turn one on to use it in this project; Configure opens its settings for this project.',
            notice: p.can('admin') && ctx.loadErrors.length > 0 ? <LoadErrors errors={ctx.loadErrors} /> : undefined,
            empty: (
              <EmptyState icon={Puzzle} title="No plugins installed" variant="card">
                An instance admin installs plugins in Server admin › Modules & plugins, or adds them to the server's <code className="text-xs">separe.config.ts</code>.
              </EmptyState>
            ),
          }} />
      </div>
    </div>
  )
}

/** Switches a plugin, or one of its parts, for the project. */
function useToggle() {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: pluginsKey(p.pid) }), qc.invalidateQueries({ queryKey: ['schema', p.pid] }), invalidatePluginSettings(qc)])
  const toggle = async (target: { name: string; title: string }, enabled: boolean, force = false): Promise<void> => {
    // modules-ui: turning off asks first (the plugin_types_in_use check below asks again when the schema uses its types).
    if (!enabled && !force && !(await confirmTurnOff({ kind: 'plugin', title: target.title, level: PROJECT, summary: pluginOffSummary('project') }))) return
    setBusy(target.name)
    try {
      await p.papi.send('/plugins', { method: 'PATCH', body: { plugins: { [target.name]: enabled }, force } }) // TES-677: one way to switch, like the server and the organization
      toast.success(`${target.title} ${enabled ? 'turned on' : 'turned off'} for this project`)
      await refresh()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'plugin_types_in_use') {
        const types = (e.details?.types ?? []).join(', ')
        if (await confirmDialog({ title: `Turn off ${target.title}?`, description: `Your schema uses types provided by this plugin (${types}). Fields of those types will fail validation until you remove them.`, confirmLabel: 'Turn off anyway', destructive: true })) return toggle(target, enabled, true)
      } else toastError(e)
    } finally { setBusy(null) }
  }
  return { busy, toggle }
}

function PluginSwitch({ plugin }: { plugin: ServerPlugin }) {
  const p = useProject()
  const { busy, toggle } = useToggle()
  const instanceOff = plugin.instanceEnabled === false || !!plugin.offByModule // 0.54: or a module it needs is off
  const on = plugin.enabled && !instanceOff
  return (
    <span className="flex items-center gap-2">
      {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
      <Switch checked={on} disabled={!p.can('admin') || !!busy || instanceOff} onCheckedChange={(v) => toggle(plugin, v)} aria-label={`${on ? 'Turn off' : 'Turn on'} ${plugin.title}`} />
    </span>
  )
}

/** The plugin's parts with their switches (TES-892), as under its row in Modules & plugins. */
function PartsCard({ plugin, on }: { plugin: ServerPlugin; on: boolean }) {
  const p = useProject()
  const { busy, toggle } = useToggle()
  return (
    <SectionCard title="Parts" description={on ? 'Each part has its own switch in this project.' : 'Turn the plugin on to use its parts.'}>
      <ul className="divide-y rounded-lg border" data-testid="plugin-parts">
        {plugin.parts!.map((x) => {
          const id = `part-${plugin.name}-${x.name}`
          return (
            <li key={x.name} className="flex items-start gap-4 px-3 py-2.5 text-sm">
              <label htmlFor={id} className="min-w-0 flex-1"><span className="block font-medium">{x.title}</span>
                <span className="text-xs text-muted-foreground">{x.instanceEnabled ? x.description : 'Off for this server.'}</span></label>
              <Switch id={id} checked={on && x.enabled} disabled={!on || !x.instanceEnabled || !p.can('admin') || !!busy} onCheckedChange={(v) => toggle({ name: `${plugin.name}.${x.name}`, title: x.title }, v)} />
            </li>
          )
        })}
      </ul>
    </SectionCard>
  )
}

/** A plugin as a row of the Plugins tab (components/modules/ModulesPlugins.tsx). */
function pluginRow(toggles: ReturnType<typeof useToggle>, plugin: ServerPlugin, p: ReturnType<typeof useProject>, studioError?: string, llm?: string | null, firstParty?: boolean): CatalogRow {
  const instanceOff = plugin.instanceEnabled === false
  const failures = p.can('admin') ? plugin.health?.errors.length ?? 0 : 0
  const on = isOn(plugin)
  const detailsTo = p.to('settings', 'plugins', plugin.name)
  const author = typeof plugin.author === 'string' ? plugin.author : plugin.author?.name
  return {
    name: plugin.name, title: plugin.title, summary: plugin.description, category: plugin.category ?? 'other', status: on ? 'on' : 'off', muted: !on, version: plugin.version, titleTo: detailsTo,
    keywords: author ?? undefined,
    icon: <PluginIconBox size="sm" icon={plugin.icon} iconUrl={plugin.iconUrl} />,
    badges: <>
      {instanceOff ? <RowBadge locked testId="row-off-above">Off on this server</RowBadge> : plugin.offByModule ? <RowBadge locked testId="row-off-above">Needs the AI module</RowBadge> : llm === 'required' && <RowBadge testId="row-needs">Needs AI</RowBadge>}
      {failures > 0 && <RowBadge tone="warning"><AlertTriangle className="size-3" aria-hidden />{failures} recent error{failures === 1 ? '' : 's'}</RowBadge>}
    </>,
    action: on && projectPages(plugin).length > 0 ? { to: p.to('settings', 'plugin-settings', plugin.name), label: 'Configure', ariaLabel: `Configure ${plugin.title}`, testId: 'plugin-configure' } : undefined,
    control: <PluginSwitch plugin={plugin} />,
    parts: plugin.parts?.map((x) => ({
      name: `${plugin.name}.${x.name}`, title: x.title, description: x.description, on: on && x.enabled, disabled: !on || !x.instanceEnabled || !p.can('admin') || !!toggles.busy,
      badges: !instanceOff && !x.instanceEnabled ? <RowBadge locked testId="row-off-above">Off on this server</RowBadge> : undefined,
      switchLabel: `${x.enabled ? 'Turn off' : 'Turn on'} ${x.title}`, onToggle: (v) => toggles.toggle({ name: `${plugin.name}.${x.name}`, title: x.title }, v),
    })),
    details: <>
      {plugin.description && <p className="text-foreground/90">{plugin.description}</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"><span>{categoryLabel(plugin.category) ?? 'Other'}</span>{author && <span>{author}</span>}</div>
      {studioError && plugin.enabled && <p className="text-xs text-destructive">The Studio part failed to load.</p>}
      {(instanceOff || plugin.offByModule) && <DetailBlock label="Who decides">{instanceOff ? 'Off on this server: an instance admin turns it on in Server admin › Modules & plugins.' : 'It needs a language model: the AI module is off for this project.'}</DetailBlock>}
      <DetailLinks>
        <Button asChild variant="ghost" size="sm"><Link to={detailsTo} aria-label={`${plugin.title} details`}>Plugin page<ArrowRight /></Link></Button>
        <LearnMore docs={plugin.docs} title={plugin.title} />
        {firstParty && <SitePage kind="plugin" name={plugin.name} title={plugin.title} />}
      </DetailLinks>
    </>,
    data: { plugin: plugin.name },
  }
}

function PluginPage({ plugin, studioError }: { plugin: ServerPlugin; studioError?: string }) {
  const p = useProject()
  const { me } = useAuth()
  const admin = p.can('admin')
  const catalog = usePluginCatalog()
  const entry: CatalogEntry | undefined = catalog.data?.plugins.find((x) => x.name === plugin.name)
  const readme = usePluginReadme(plugin.name, !!entry?.readme)
  const instanceOff = plugin.instanceEnabled === false
  const titles = Object.fromEntries(plugin.optionsSchema.map((f) => [f.name, f.title ?? f.name]))
  const tools = usePluginTools().filter((t) => t.plugin === plugin.name)
  const pages = projectPages(plugin)
  const on = isOn(plugin)
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    // Links from before 2026-11-17 pointed at the options on this page.
    if (location.hash === '#project-plugin-options' && on && pages.length) navigate(p.to('settings', 'plugin-settings', plugin.name), { replace: true })
  }, [location.hash, on, pages.length]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-6" data-testid="project-plugin-page" data-plugin={plugin.name}>
      <header className="space-y-4 border-b pb-6">
        <BackLink to={`${p.to('settings', 'plugins')}?tab=plugins`} testId="plugin-back">Modules & plugins</BackLink>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
          <PluginIconBox icon={plugin.icon} iconUrl={plugin.iconUrl} size="lg" muted={!plugin.enabled || instanceOff} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xl font-semibold tracking-tight">{plugin.title}<span className="font-mono text-sm font-normal text-muted-foreground">{plugin.version}</span></h1>
            {plugin.description && <p className="max-w-3xl text-sm text-muted-foreground">{plugin.description}</p>}
            {entry && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"><AuthorLine p={entry} />{entry.category && <span>{categoryLabel(entry.category)}</span>}{entry.license && <span>{entry.license} licence</span>}
              {entry.firstParty && <a href={siteCatalogUrl('plugin', plugin.name)} target="_blank" rel="noopener" className="inline-flex items-center gap-0.5 underline-offset-2 hover:text-foreground hover:underline" data-testid="plugin-site-page">On separe.dev<ArrowUpRight className="size-3" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>}{/* TES-753 */}</div>}
            {/* 0.33: the plugin's own Studio pages (SEO: "AI visibility", where llms.txt is edited with a preview). */}
            {(tools.length > 0 || (on && pages.length > 0)) && plugin.enabled && !instanceOff && (
              <div className="flex flex-wrap gap-2 pt-1" data-testid="plugin-tools">
                {on && pages.length > 0 && <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'plugin-settings', plugin.name)} data-testid="plugin-open-settings"><Settings2 />Configure</Link></Button>}
                {tools.map((t) => {
                  const ToolIcon = pluginIcon(t.icon)
                  return <Button key={t.name} variant="outline" size="sm" asChild><Link to={p.to(...toolPath(t.plugin, t.name))}><ToolIcon />Open {t.title}<ArrowRight /></Link></Button>
                })}
              </div>
            )}
          </div>
          </div>
          <label className="flex shrink-0 items-center gap-2 text-sm"><PluginSwitch plugin={plugin} /><span>{plugin.enabled && !instanceOff ? 'On in this project' : 'Off in this project'}</span></label>
        </div>
      </header>
      <ReadOnlyNotice />
      {instanceOff && (
        <Alert data-testid="plugin-instance-off"><AlertTriangle /><AlertTitle>Off for this server</AlertTitle>
          <AlertDescription>An instance admin turned it off in {me?.user.isInstanceAdmin ? <Link to={`/instance/plugins/${encodeURIComponent(plugin.name)}`} className="underline underline-offset-2">Server admin › Modules & plugins</Link> : 'Server admin › Modules & plugins'}, so no project can use it.</AlertDescription></Alert>
      )}
      {studioError && plugin.enabled && <ErrorState size="compact" title="The Studio part of this plugin failed to load" description={<span className="font-mono text-xs break-all">{studioError}</span>} error={{ code: 'plugin_studio_load_failed', message: studioError }} />}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-6">
          <SectionCard id="project-plugin-settings" title={<span className="flex items-center gap-2"><Settings2 className="size-4 text-muted-foreground" aria-hidden />Settings</span>}
            description={!pages.length ? 'Nothing to set in this project.' : on ? 'This plugin\'s settings for this project have their own pages.' : 'Turn the plugin on; Configure then opens its settings.'}
            actions={on && pages.length ? <Button asChild size="sm" variant="outline"><Link to={p.to('settings', 'plugin-settings', plugin.name)} data-testid="plugin-settings-link">Open settings<ArrowRight /></Link></Button> : undefined}>
            {pages.length > 0 ? (
              <ul className="divide-y rounded-lg border" data-testid="plugin-settings-pages">
                {pages.map((x, i) => {
                  const Icon = x.icon ? pluginIcon(x.icon) : Settings2
                  const body = <><Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{x.title}</span>{x.description && <span className="line-clamp-2 text-xs text-muted-foreground">{x.description}</span>}</span></>
                  return (
                    <li key={x.id}>
                      {on ? <Link to={p.to('settings', 'plugin-settings', plugin.name, i === 0 ? undefined : x.id)} className="flex min-w-0 items-start gap-2.5 rounded-[inherit] px-3 py-2 text-sm outline-none hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring/50">{body}<ArrowRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /></Link>
                        : <div className="flex min-w-0 items-start gap-2.5 px-3 py-2 text-sm text-muted-foreground">{body}</div>}
                    </li>
                  )
                })}
              </ul>
            ) : undefined}
          </SectionCard>
          {!!plugin.parts?.length && <PartsCard plugin={plugin} on={on} />}
          {on && <PluginTypesCard plugin={plugin.name} pluginTitle={plugin.title} />}
          {entry ? <ReadmeCard markdown={readme.data} name={plugin.name} loading={readme.isLoading && !!entry.readme} /> : null}
          {entry && <WhatItAdds p={entry} developers={false} />}
        </div>
        <aside className="min-w-0 space-y-6">
          {entry && <PermissionsCard p={entry} />}
          {entry && <NetworkCard p={entry} optionTitles={titles} />}
          {admin && <HealthCard warnings={plugin.warnings ?? []} health={plugin.health ?? null} />}
        </aside>
      </div>
    </div>
  )
}

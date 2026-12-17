// 0.21 (WS-W): Server admin › Modules & plugins › <plugin> (/instance/plugins/:name). What the plugin is: the header (icon, title,
// version, category, author or First-party, licence, compatibility, status) with Install / Uninstall and the instance
// switch; the README as the overview; what it adds in human terms; permissions and network access explained; where its
// settings are; where it is on; health; the changelog (TES-419), newest first.
// 2026-11-17 (owner): the settings moved to their own screens (Configure in Server admin › Modules & plugins, and in each project's
// Settings › Modules & plugins), which exist while the plugin is on; this page links to them. The old #plugin-configuration
// link opens them. API: GET /v1/instance/plugins/:name, POST …/install, …/uninstall, PATCH /v1/instance/plugins.
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Building2, Download, ExternalLink, Info, Loader2, Lock, MapPin, Server, Settings2, Sparkles, Trash2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { PERMISSION_TEXT, instancePluginApi, pluginCatalogKey, pluginDetailsKey, usePluginDetails, type PluginDetails } from '@/lib/plugins'
import { instanceSettingsPath, invalidatePluginSettings } from '@/lib/plugin-settings'
import { AuthorLine, ChangelogCard, HealthCard, HealthLine, NetworkCard, PermissionsCard, PluginIconBox, ReadmeCard, Row, StatusBadge, WhatItAdds, pluginStatus, categoryLabel } from '@/components/plugins/PluginOverview'
import { pluginIcon } from '@/components/plugins/PluginsProvider'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ErrorState, PageHeader, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { confirmTurnOff, pluginOffSummary } from '@/components/modules/ModulesPlugins'
import { fullDate } from '@/lib/time'
import { siteCatalogUrl } from '@/lib/site-links' // TES-753
import { toastError } from '@/lib/toast'


export function PluginDetailsPage({ name }: { name: string }) {
  const q = usePluginDetails(name)
  if (q.error) {
    return (
      <>
        <PageHeader title="Plugin" back={{ to: '/instance/modules?tab=plugins', label: 'Modules & plugins' }} />
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    )
  }
  if (!q.data) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="flex items-center gap-3"><Skeleton className="size-12 rounded-xl" /><div className="space-y-2"><Skeleton className="h-6 w-48" /><Skeleton className="h-4 w-72" /></div></div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]"><Skeleton className="h-96 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
      </div>
    )
  }
  return <Details d={q.data} />
}

function Details({ d }: { d: PluginDetails }) {
  const p = d.plugin
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<null | 'install' | 'uninstall' | 'switch'>(null)
  const loaded = p.status === 'loaded'
  const status = pluginStatus(p)
  const refresh = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: pluginDetailsKey(p.name) }), qc.invalidateQueries({ queryKey: pluginCatalogKey }), qc.invalidateQueries({ queryKey: ['plugins'] }), qc.invalidateQueries({ queryKey: ['project'] }), invalidatePluginSettings(qc)])
  }
  // 2026-11-17: the settings screens exist while the plugin is on for the server.
  const instancePages = (d.settings ?? p.settings ?? []).filter((x) => x.scope === 'instance')
  const settingsOpen = loaded && p.instance.enabled && instancePages.length > 0
  const location = useLocation()
  useEffect(() => {
    // Links from before 2026-11-17 pointed at the options on this page.
    if (location.hash === '#plugin-configuration' && settingsOpen) navigate(instanceSettingsPath(p.name), { replace: true })
  }, [location.hash, settingsOpen]) // eslint-disable-line react-hooks/exhaustive-deps
  const install = async () => {
    const uses = [
      p.permissions.length ? `It may ${p.permissions.map((x) => (PERMISSION_TEXT[x] ?? x).toLowerCase()).join(', ')}.` : null,
      p.network.hosts.length ? `It may call ${p.network.hosts.join(', ')}${p.network.optionHosts.length ? ' and hosts set in its options' : ''}${p.network.siteHosts ? ' and each project\'s own websites' : ''}.` : p.network.siteHosts ? 'It may call each project\'s own websites (their site URLs).' : 'It makes no calls to other servers.',
      p.llm === 'required' ? 'It needs the server\'s AI model (Server admin › AI).' : p.llm === 'optional' ? 'Some features use the server\'s AI model (Server admin › AI).' : null,
    ].filter(Boolean)
    if (!(await confirmDialog({ title: `Install ${p.title}?`, confirmLabel: 'Install', description: <span className="space-y-2 block"><span className="block">It is installed for the whole server at once, without a restart. Projects then turn it on in Settings › Modules & plugins.</span>{uses.map((u) => <span key={u} className="block">{u}</span>)}</span> }))) return
    setBusy('install')
    try {
      await instancePluginApi.install(p.name)
      toast.success(`${p.title} installed`, { description: 'Turn it on in the projects that need it.' })
      await refresh()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const uninstall = async (force = false) => {
    if (!force && !(await confirmDialog({ title: `Uninstall ${p.title}?`, description: 'Its panels, tools, routes and automation steps go from every project at once. Its settings are kept for a later install.', confirmLabel: 'Uninstall', destructive: true }))) return
    setBusy('uninstall')
    try {
      const r = await instancePluginApi.uninstall(p.name, force)
      if (r.clean) toast.success(`${p.title} uninstalled`)
      else toast.warning(`${p.title} uninstalled; restart the server to finish`, { description: r.reasons.join('; ') })
      await refresh()
      navigate('/instance/modules?tab=plugins')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'plugin_types_in_use') {
        if (await confirmDialog({ title: `Uninstall ${p.title} anyway?`, description: `${e.message}. Those fields fail validation until you remove them.`, confirmLabel: 'Uninstall anyway', destructive: true })) return uninstall(true)
      } else toastError(e)
    } finally { setBusy(null) }
  }
  const toggle = async (on: boolean) => {
    if (!on && !(await confirmTurnOff({ kind: 'plugin', title: p.title, level: { phrase: 'for this server' }, summary: pluginOffSummary('server') }))) return // modules-ui
    setBusy('switch')
    try {
      await instancePluginApi.setEnabled(p.name, on)
      toast.success(`${p.title} turned ${on ? 'on' : 'off'} for this server`)
      await refresh()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const compat = p.compatibility as { separe?: string; pluginApi?: number | number[]; node?: string } | null
  const optionTitles = Object.fromEntries(d.optionsSchema.map((f) => [f.name, f.title ?? f.name]))
  return (
    <div className="space-y-6" data-testid="plugin-details-page" data-plugin={p.name}>
      <header className="space-y-4">
        <Link to="/instance/modules?tab=plugins" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" aria-hidden />Modules & plugins</Link>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
          <PluginIconBox icon={p.icon} iconUrl={p.iconUrl} size="lg" muted={status !== 'installed'} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xl font-semibold tracking-tight">
              {p.title}{p.version && <span className="font-mono text-sm font-normal text-muted-foreground">{p.version}</span>}<StatusBadge status={status} />
            </h1>
            {p.description && <p className="max-w-3xl text-sm text-muted-foreground">{p.description}</p>}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <AuthorLine p={p} />
              {p.category && <span>{categoryLabel(p.category)}</span>}
              {p.license && <span>{p.license} licence</span>}
              {p.sourceLabel && <span>{p.sourceLabel}</span>}
            </div>
          </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {loaded && (
              <label className="flex items-center gap-2 text-sm">
                {busy === 'switch' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
                <Switch checked={p.instance.enabled} disabled={!!busy} onCheckedChange={toggle} aria-label={`${p.title} on for this server`} data-testid="plugin-instance-switch" />
                <span>{p.instance.enabled ? 'On' : 'Off'}</span>
              </label>
            )}
            {settingsOpen && <Button asChild variant="outline" data-testid="plugin-open-settings"><Link to={instanceSettingsPath(p.name)}><Settings2 />Settings</Link></Button>}
            {p.install?.installable && <Button onClick={install} disabled={!!busy} data-testid="plugin-install">{busy === 'install' ? <Loader2 className="animate-spin" /> : <Download />}Install</Button>}
            {p.install?.uninstallable && <Button variant="outline" onClick={() => uninstall()} disabled={!!busy} data-testid="plugin-uninstall">{busy === 'uninstall' ? <Loader2 className="animate-spin" /> : <Trash2 />}Uninstall</Button>}
          </div>
        </div>
        {p.install?.reason && !p.install.installable && !p.install.uninstallable && <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />{p.install.reason}</p>}
      </header>

      {p.install?.restartNeeded && <Alert><Info /><AlertTitle>Restart the server to finish uninstalling</AlertTitle><AlertDescription>{p.install.restartNeeded}.</AlertDescription></Alert>}
      {d.llm && !d.llm.available && (
        <Alert data-testid="plugin-llm-missing">
          <Sparkles />
          <AlertTitle>{p.llm === 'required' ? 'Needs the server\'s AI model' : 'Works better with the server\'s AI model'}</AlertTitle>
          <AlertDescription><p>This server has no LLM configured{d.llm.problem ? `: ${d.llm.problem.message}` : ''}. <Link to="/instance/ai" className="font-medium underline underline-offset-2">Set one up in Server admin › AI</Link>.</p></AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <ReadmeCard markdown={d.readme} name={p.name} />
          <WhatItAdds p={p} />
          <SettingsCard d={d} />
          <WhereItsOn d={d} />
          <ChangelogCard changelog={d.changelog} name={p.name} version={p.version} installed={loaded} />
        </div>
        <aside className="min-w-0 space-y-6">
          <PermissionsCard p={p} />
          <NetworkCard p={p} optionTitles={optionTitles} />
          {/* TES-825: the header already says the version, licence and source; About adds only what it does not. */}
          <SectionCard title="About">
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              {compat && <Row label="Needs">{[compat.separe && `Separe ${compat.separe}`, compat.pluginApi !== undefined && `plugin API ${[compat.pluginApi].flat().join(' or ')}`, compat.node && `Node ${compat.node}`].filter(Boolean).join(', ')}</Row>}
              {d.installedAt && <Row label="Installed">{fullDate(d.installedAt)}</Row>}
              {(p.docs || p.homepage || p.firstParty) && (
                <Row label="Links">
                  <span className="flex flex-wrap gap-x-3">
                    {p.firstParty && <a href={siteCatalogUrl('plugin', p.name)} target="_blank" rel="noopener" className="inline-flex items-center gap-1 underline-offset-2 hover:underline" data-testid="plugin-site-page">On separe.dev<ExternalLink className="size-3" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>}{/* TES-753 */}
                    {p.docs && <a href={p.docs} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">Docs<ExternalLink className="size-3" aria-hidden /></a>}
                    {p.homepage?.startsWith('https://') && <a href={p.homepage} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">Homepage<ExternalLink className="size-3" aria-hidden /></a>}
                  </span>
                </Row>
              )}
              {!d.loadError && !p.warnings.length && !d.health?.errors.length && <Row label="Health"><HealthLine health={d.health} /></Row>}
            </dl>
          </SectionCard>
          <HealthCard loadError={d.loadError} warnings={p.warnings} health={d.health} />
        </aside>
      </div>
    </div>
  )
}

/** Where the plugin's settings are: its instance pages (/instance/plugin-settings/<plugin>) and what projects set themselves. */
function SettingsCard({ d }: { d: PluginDetails }) {
  const p = d.plugin
  const all = d.settings ?? p.settings ?? []
  const inst = all.filter((x) => x.scope === 'instance')
  const proj = all.filter((x) => x.scope === 'project')
  const loaded = p.status === 'loaded'
  const active = loaded && p.instance.enabled
  const locked = d.options?.lockedByConfig ?? []
  const description = !all.length ? 'This plugin has nothing to set.'
    : active ? 'Its settings have their own pages: Configure on its card in Modules & plugins opens them too.'
    : loaded ? 'Turn the plugin on for this server; Configure then opens its settings.'
    : 'Install the plugin and turn it on; Configure then opens its settings.'
  return (
    <SectionCard id="plugin-settings" title={<span className="flex items-center gap-2"><Settings2 className="size-4 text-muted-foreground" aria-hidden />Settings</span>} description={description}
      actions={active && inst.length ? <Button asChild size="sm" variant="outline"><Link to={instanceSettingsPath(p.name)} data-testid="plugin-settings-link">Open settings<ArrowRight /></Link></Button> : undefined}>
      {all.length > 0 && (
        <div className="grid gap-5 sm:grid-cols-2" data-testid="plugin-settings-card">
          <div className="min-w-0 space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Server className="size-3.5" aria-hidden />Keys and providers (instance admins)</p>
            {inst.length ? (
              <ul className="divide-y rounded-lg border">
                {inst.map((x, i) => {
                  const Icon = x.icon ? pluginIcon(x.icon) : Settings2
                  const body = <><Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{x.title}</span>{x.description && <span className="line-clamp-2 text-xs text-muted-foreground">{x.description}</span>}</span></>
                  return (
                    <li key={x.id}>
                      {active ? <Link to={instanceSettingsPath(p.name, i === 0 ? undefined : x.id)} className="flex min-w-0 items-start gap-2.5 rounded-[inherit] px-3 py-2 text-sm outline-none hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring/50">{body}<ArrowRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /></Link>
                        : <div className="flex min-w-0 items-start gap-2.5 px-3 py-2 text-sm text-muted-foreground">{body}</div>}
                    </li>
                  )
                })}
              </ul>
            ) : <p className="text-sm text-muted-foreground">None: every option is set in each project.</p>}
            {locked.length > 0 && <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Lock className="mt-0.5 size-3 shrink-0" aria-hidden />The server's separe.config sets {locked.join(', ')}.</p>}
          </div>
          <div className="min-w-0 space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Users className="size-3.5" aria-hidden />In each project (project admins)</p>
            {proj.length ? (
              <>
                <ul className="flex flex-wrap gap-1.5">{proj.map((x) => <li key={x.id}><Badge variant="outline" className="h-6 px-2 text-xs font-normal">{x.title}</Badge></li>)}</ul>
                <p className="text-xs text-muted-foreground">In each project's Settings › Modules & plugins, Configure on {p.title}, where it is on. Values a project leaves as they are use the plugin's defaults, or the ones this server's separe.config gives the plugin.</p>
              </>
            ) : <p className="text-sm text-muted-foreground">None.</p>}
          </div>
        </div>
      )}
    </SectionCard>
  )
}

function WhereItsOn({ d }: { d: PluginDetails }) {
  const p = d.plugin
  if (p.status !== 'loaded') return null
  const projects = p.projects ?? []
  const groups = new Map<string, { name: string; items: typeof projects }>()
  for (const x of projects) {
    const key = x.organization?.id ?? ''
    if (!groups.has(key)) groups.set(key, { name: x.organization?.name ?? '', items: [] })
    groups.get(key)!.items.push(x)
  }
  return (
    <SectionCard id="plugin-where" title={<span className="flex items-center gap-2"><MapPin className="size-4 text-muted-foreground" aria-hidden />Where it's on</span>}
      description={!p.instance.enabled ? 'Off for this server, so off in every project.' : `On in ${p.enabledProjects ?? 0} of ${projects.length} project${projects.length === 1 ? '' : 's'}. Project admins turn it on or off in Settings › Modules & plugins.`}>
      {projects.length === 0 ? <p className="text-sm text-muted-foreground">No projects yet.</p> : (
        <div className="space-y-4" data-testid="plugin-where">
          {[...groups.values()].map((g) => (
            <div key={g.name} className="space-y-1.5">
              {g.name && <p className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"><Building2 className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 truncate" title={g.name}>{g.name}</span></p>}
              <ul className="divide-y rounded-lg border">
                {g.items.map((x) => (
                  <li key={x.id} className="flex min-w-0 items-center gap-3 px-3 py-2 text-sm">
                    <Link to={`/p/${x.id}/${x.dataset ?? 'production'}/settings/plugins/${encodeURIComponent(p.name)}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{x.name}</Link>
                    <Badge variant={x.enabled ? 'secondary' : 'outline'} className="h-5 shrink-0 px-1.5 text-[11px] font-normal">{x.enabled ? 'On' : 'Off'}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  )
}

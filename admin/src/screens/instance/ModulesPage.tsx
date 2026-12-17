// Server admin › Modules & plugins (modules-ui): what the server has on, in the layout every level uses
// (components/modules/ModulesPlugins.tsx): the tabs Modules (GET/PATCH /v1/instance/modules) and Plugins (GET
// /v1/plugins/catalog; ?tab=plugins, /instance/plugins redirects there), each searchable, filtered by status and
// category and grouped by category. Plugins: installed ones with their server switch, Configure
// (/instance/plugin-settings/<name>) and their page (/instance/plugins/<name>: install, uninstall, README, health); the
// ones that ship and are not installed have the status Not installed. TES-629: the instance-only modules whose switch
// lives on another page (magic_link: Sign-in methods, reach_probe: Site address) are not listed; a line links there.
import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Puzzle, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { instanceModulesKey, type ModulesView } from '@/lib/modules'
import { instancePluginApi, pluginCatalogKey, usePluginCatalog, type CatalogEntry, type PluginLoadError } from '@/lib/plugins'
import { instanceSettingsPath, invalidatePluginSettings } from '@/lib/plugin-settings'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { EmptyState, PageHeader } from '@/components/app/common'
import { LoadErrors } from '@/components/plugins/LoadErrors'
import { AuthorLine, PluginIconBox, categoryLabel } from '@/components/plugins/PluginOverview'
import { DetailBlock, DetailLinks, LearnMore, ModulesPluginsLayout, SitePage, PLUGIN_GROUPS, RowBadge, confirmTurnOff, moduleCatalogRow, moduleDependants, pluginOffSummary, type CatalogRow, type RowStatus, type CatalogTab } from '@/components/modules/ModulesPlugins'
import { toastError } from '@/lib/toast'

const SERVER = { phrase: 'for this server' }
const llmPluginsOf = (plugins: CatalogEntry[] | undefined) => (plugins ?? []).filter((p) => p.llm === 'required' && p.status === 'loaded').map((p) => ({ title: p.title, on: p.instance.enabled }))

export function ModulesPanel({ defaultTab }: { defaultTab?: CatalogTab }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: instanceModulesKey, queryFn: () => api<ModulesView>('/v1/instance/modules') })
  const catalog = usePluginCatalog()
  const save = useMutation({
    mutationFn: (modules: Record<string, boolean>) => api<ModulesView & { warnings?: { message: string }[] }>('/v1/instance/modules', { method: 'PATCH', body: { modules } }),
    onSuccess: (r, sent) => {
      qc.setQueryData(instanceModulesKey, r); void qc.invalidateQueries({ queryKey: ['project'] })
      const [name, on] = Object.entries(sent)[0]
      toast.success(`${r.modules.find((m) => m.name === name)?.title ?? name} turned ${on ? 'on' : 'off'} for this server`)
      for (const w of r.warnings ?? []) toast.warning(w.message) // TES-684: the locked types this unlocked
    },
    onError: (e) => toastError(e),
  })
  const v = q.data
  const titleOf = (name: string) => v?.modules.find((m) => m.name === name)?.title ?? name
  const isOn = (name: string) => !!v?.modules.find((m) => m.name === name)?.enabled
  const toggle = async (name: string, on: boolean) => {
    const m = v?.modules.find((x) => x.name === name)
    if (!on && !(await confirmTurnOff({ kind: 'module', title: m?.title ?? name, level: SERVER, summary: m?.offSummary, dependants: moduleDependants(name, v?.modules, isOn, llmPluginsOf(catalog.data?.plugins)) }))) return
    save.mutate({ [name]: on })
  }
  const elsewhere = v?.modules.filter((m) => m.manage) ?? []
  const modules: CatalogRow[] | undefined = v?.modules.filter((m) => !m.manage).map((m) => moduleCatalogRow(m, {
    on: m.enabled, disabled: save.isPending, switchLabel: `${m.title} module`, idPrefix: 'module', onToggle: (on) => toggle(m.name, on), titleOf, showDefault: true,
    note: 'This server decides what is available. An organization can turn it off for its projects, and a project admin for one project.',
  }))
  const plugins = useInstancePlugins(catalog)
  return (
    <>
      <PageHeader title="Modules & plugins" description="What this server has on. Modules are parts of Separe's core: nothing to install, and they follow the server's version. Plugins are extensions with their own versions and settings. An organization can narrow both lists, and a project admin can turn a module or plugin off for one project." />
      <ModulesPluginsLayout defaultTab={defaultTab}
        modules={{
          rows: modules, loading: q.isLoading, error: q.error, onRetry: () => q.refetch(), categories: v?.categories ?? [], testId: 'modules-list',
          intro: 'While a module is off, its screens, settings, API routes and agent tools are hidden and its background jobs stop. Its data stays.',
          empty: <EmptyState icon={Puzzle} title="No optional modules" variant="card">This server has no modules to switch.</EmptyState>,
          footer: elsewhere.length > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="modules-elsewhere">
              Switched on their own pages: {elsewhere.map((m, i) => <span key={m.name}>{i > 0 && (i === elsewhere.length - 1 ? ' and ' : ', ')}{m.title} in <Link className="underline underline-offset-2 hover:text-foreground" to={m.manage!.path} data-module-link={m.name}>{m.manage!.label}</Link></span>)}.
            </p>
          ),
        }}
        plugins={plugins} />
    </>
  )
}

function useInstancePlugins(q: ReturnType<typeof usePluginCatalog>) {
  const qc = useQueryClient()
  const v = q.data
  const [busy, setBusy] = useState<string | null>(null)
  const setEnabled = async (p: CatalogEntry, on: boolean) => {
    if (!on && !(await confirmTurnOff({ kind: 'plugin', title: p.title, level: SERVER, summary: pluginOffSummary('server') }))) return
    setBusy(p.name)
    try {
      await instancePluginApi.setEnabled(p.name, on)
      toast.success(`${p.title} turned ${on ? 'on' : 'off'} for this server`)
      await Promise.all([qc.invalidateQueries({ queryKey: pluginCatalogKey }), qc.invalidateQueries({ queryKey: ['plugin-details', p.name] }), qc.invalidateQueries({ queryKey: ['plugins'] }), qc.invalidateQueries({ queryKey: ['project'] }), invalidatePluginSettings(qc)])
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const loadErrors: PluginLoadError[] = v ? [
    ...(v.loadErrors ?? []),
    ...v.plugins.filter((p) => p.status === 'error' && !(v.loadErrors ?? []).some((e) => e.source === p.source || e.name === p.name))
      .map((p) => ({ source: p.source, name: p.name, code: p.error?.code ?? 'plugin_load_failed', message: p.error?.message ?? 'The plugin failed to load', hint: p.error?.hint, at: '' })),
  ] : []
  const row = (p: CatalogEntry): CatalogRow => {
    const loaded = p.status === 'loaded'
    const hasSettings = (p.settings ?? []).some((x) => x.scope === 'instance')
    const detailsTo = `/instance/plugins/${encodeURIComponent(p.name)}`
    const widgets = (p.kinds ?? []).includes('widgets')
    const failures = p.health?.failures ?? 0
    return {
      name: p.name, title: p.title, summary: p.description, category: p.category ?? 'other', status: !loaded ? 'not-installed' : p.instance.enabled ? 'on' : 'off',
      muted: !loaded || !p.instance.enabled, titleTo: detailsTo, version: p.version,
      keywords: [p.author?.name, p.sourceLabel, widgets ? 'dashboard widgets' : '', ...(p.keywords ?? [])].filter(Boolean).join(' '),
      icon: <PluginIconBox size="sm" icon={p.icon} iconUrl={p.iconUrl} />,
      badges: <>
        {!loaded && <RowBadge testId="plugin-status">Not installed</RowBadge>}
        {p.llm === 'required' && <RowBadge testId="row-needs">Needs AI</RowBadge>}
        {widgets && <RowBadge testId="plugin-kind-widgets">Dashboard widgets</RowBadge>}
        {failures > 0 && <RowBadge tone="warning">{failures} failure{failures === 1 ? '' : 's'}</RowBadge>}
      </>,
      action: loaded && p.instance.enabled && hasSettings ? { to: instanceSettingsPath(p.name), label: 'Configure', ariaLabel: `Configure ${p.title}`, testId: 'plugin-configure' } : undefined,
      control: loaded ? (
        <span className="flex items-center gap-2">
          {busy === p.name && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
          <Switch checked={p.instance.enabled} disabled={busy !== null} onCheckedChange={(on) => setEnabled(p, on)} aria-label={`${p.title} on for this server`} />
        </span>
      ) : <Button asChild variant="outline" size="sm"><Link to={detailsTo} aria-label={`Install ${p.title}`}>Install</Link></Button>,
      details: <>
        <p className="text-foreground/90">{p.description}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <AuthorLine p={p} />
          {p.sourceLabel && <span>{p.sourceLabel}</span>}
          <span>{categoryLabel(p.category) ?? 'Other'}</span>
          {p.license && <span>{p.license} licence</span>}
          {loaded && p.enabledProjects !== undefined && <span data-testid="plugin-projects">{p.instance.enabled ? `On in ${p.enabledProjects} project${p.enabledProjects === 1 ? '' : 's'}` : 'Off in every project'}</span>}
        </div>
        {p.llm === 'required' && <DetailBlock label="Needs">The AI module and a language model (Server admin › AI). It is off wherever AI is off.</DetailBlock>}
        <DetailLinks>
          <Button asChild variant="ghost" size="sm"><Link to={detailsTo} aria-label={`${p.title} details`}>{loaded ? 'Plugin page' : 'Plugin page and install'}</Link></Button>
          <LearnMore docs={p.docs} title={p.title} />
          {p.firstParty && <SitePage kind="plugin" name={p.name} title={p.title} />}
        </DetailLinks>
      </>,
      data: { plugin: p.name },
    }
  }
  const rows = v?.plugins.filter((p) => p.status !== 'error').sort((a, b) => a.title.localeCompare(b.title)).map(row)
  return {
    rows, loading: q.isLoading, error: q.error, onRetry: () => q.refetch(), categories: PLUGIN_GROUPS, statuses: ['on', 'off', 'not-installed'] as RowStatus[], testId: 'plugins-list',
    intro: 'Installed for the server. A plugin that is off here is off in every project; projects turn the others on in Settings › Modules & plugins.',
    notice: <>
      {loadErrors.length > 0 && <LoadErrors errors={loadErrors} />}
      {(v?.restartNeeded?.length ?? 0) > 0 && (
        <Alert data-testid="plugins-restart">
          <RotateCw />
          <AlertTitle>Restart the server to finish uninstalling {v!.restartNeeded!.map((r) => r.name).join(', ')}</AlertTitle>
          <AlertDescription>{v!.restartNeeded!.map((r) => <p key={r.name}>{r.name}: {r.reason}.</p>)}</AlertDescription>
        </Alert>
      )}
    </>,
    empty: (
      <EmptyState icon={Puzzle} title="No plugins installed" variant="card">
        Add plugins to <code className="text-xs">plugins: [...]</code> in the server's <code className="text-xs">separe.config.ts</code> and restart the server.
      </EmptyState>
    ),
  }
}

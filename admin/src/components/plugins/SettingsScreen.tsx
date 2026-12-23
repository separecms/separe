// 2026-11-17: one plugin's settings screen, shared by Admin (instance pages) and a project's Settings (project pages);
// TES-517: opened with Configure on the plugin's card in Modules & plugins, with a back link to that list. The header names the plugin and links to what it is (its
// detail page) and to its tools; several pages become tabs (links, so the unsaved-changes guard sees them); the body
// is the schema form (SettingsForm) or the plugin's own settings component. Loading, off, missing and error states.
// TES-517 (C1): a page with `tool` is edited in one of the plugin's Studio tools (Share images, AI visibility); it shows
// a link there instead of a second form, so every setting has one place in the Studio. TES-958: such a page has no tab;
// the links to the tools stand under the tabs, and the page's own address still opens its link card.
import { Suspense, useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BookOpen, CornerDownRight, ExternalLink, Info, MonitorSmartphone, PowerOff, Puzzle, Server, Users, X, type LucideIcon } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { guideLink, saveSettingsPage, settingsPageKey, useSettingsPage, type SettingsPageSummary, type SettingsPageView, type SettingsPlugin, type SettingsScope } from '@/lib/plugin-settings'
import { useStoredState } from '@/lib/hooks'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { andList } from '@/lib/format'
import { PluginIconBox } from './PluginOverview'
import { PluginSettingsForm, type SettingsFormContext } from './SettingsForm'
import { SettingsPreviewPanel } from './SettingsPreview'
import { PluginBoundary } from './PluginBoundary'
import { pluginIcon, usePluginTools } from './PluginsProvider'
import { toolPath } from './Slots'
import { usePluginsContext } from './context'
import { BackLink } from '@/components/app/detail-page'

export interface SettingsScreenProps {
  scope: SettingsScope
  name: string
  /** The page id from the URL (undefined: the first page). */
  page?: string
  /** The plugin from the settings list (undefined while loading, or when it is off or has no pages here). */
  plugin: SettingsPlugin | undefined
  listLoading: boolean
  listError?: unknown
  onRetry?: () => void
  /** Path of a page (undefined: the plugin's first page). */
  pageHref: (page?: string) => string
  /** "About this plugin": its detail page. */
  aboutHref: string
  /** The list the settings were opened from (Modules & plugins at this level): the back link. */
  listHref: string
  /** Where the plugin is turned on (the empty state links there). */
  manageHref: string
  manageLabel: string
  /** Project pages: the project for field components and the plugin's Studio module. */
  pid?: string
  context?: SettingsFormContext
  /** Extra header actions (the plugin's tools, its Test). */
  actions?: ReactNode
  /** Shown under the header (the Test's outcome). */
  notice?: ReactNode
}

export function PluginSettingsScreen(props: SettingsScreenProps) {
  const { scope, name, plugin, listLoading } = props
  const pages = plugin?.pages ?? []
  const current = pages.find((p) => p.id === props.page) ?? (props.page ? undefined : pages.find((p) => !p.tool) ?? pages[0])
  const q = useSettingsPage(scope, name, current?.id, props.pid)
  const qc = useQueryClient()

  if (props.listError) return <ErrorState error={props.listError} onRetry={props.onRetry} />
  if (listLoading) return <ScreenSkeleton />
  if (!plugin) {
    return (
      <EmptyState variant="card" icon={PowerOff} title={`No settings for “${name}” here`}
        action={<Button asChild variant="outline" size="sm"><Link to={props.manageHref}>{props.manageLabel}</Link></Button>}>
        {scope === 'instance' ? 'The plugin is off for this server, not installed, or has no server-wide settings. Settings appear here once it is turned on.'
          : 'The plugin is off in this project, not installed, or has no project settings. Settings appear here once it is turned on.'}
      </EmptyState>
    )
  }
  const header = <><Header {...props} plugin={plugin} current={current} /><Orientation scope={scope} plugin={plugin} to={props.context?.to} /></>
  if (!current) {
    return <div className="space-y-6">{header}<EmptyState variant="card" icon={Puzzle} title={`No page “${props.page}”`} action={<Button asChild size="sm" variant="outline"><Link to={props.pageHref()}>Open {plugin.title} settings</Link></Button>}>{plugin.title} has no such settings page.</EmptyState></div>
  }
  const notActive = q.error instanceof ApiError && q.error.code === 'plugin_not_active'
  // TES-825: when every page is edited in the same tool (Share images: Templates and Brand), one card links there: no
  // tabs of empty pages.
  const oneTool = pages.length > 1 && pages.every((x) => x.tool && x.tool.split('#')[0] === current.tool?.split('#')[0])
  const toolPages = oneTool ? pages : [current]
  const formPages = pages.filter((x) => !x.tool)
  return (
    <div className="space-y-6" data-testid="plugin-settings-screen" data-plugin={name} data-scope={scope} data-page={current.id}>
      {header}
      {pages.length > 1 && !oneTool && (
        <div className="space-y-3">
          {formPages.length > 0 && <PageTabs pages={formPages} current={current.id} hrefFor={props.pageHref} label={`${plugin.title} settings`} />}
          <ToolLinks plugin={plugin} pages={pages.filter((x) => x.tool)} hrefFor={props.pageHref} context={props.context} />
        </div>
      )}
      {current.description && pages.length > 1 && !oneTool && <p className="-mt-2 max-w-3xl text-sm text-muted-foreground" data-testid="settings-page-description">{current.description}</p>}
      {props.notice}
      {notActive ? (
        <EmptyState variant="card" icon={PowerOff} title={`${plugin.title} is off`} action={<Button asChild variant="outline" size="sm"><Link to={props.manageHref}>{props.manageLabel}</Link></Button>}>Its settings come back when it is turned on again.</EmptyState>
      ) : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <FormSkeleton />
        : current.tool ? <ToolPage plugin={plugin} pages={toolPages} tool={oneTool ? current.tool.split('#')[0] : current.tool} context={props.context} />
        : current.component ? <CustomPage view={q.data} plugin={plugin} component={current.component} />
        : <PluginSettingsForm key={`${current.id}`} view={q.data} context={props.context}
            aside={q.data.page.preview ? (values) => <SettingsPreviewPanel scope={scope} plugin={name} page={current.id} spec={q.data!.page.preview!} values={values} pid={props.pid}
              dirty={JSON.stringify(values) !== JSON.stringify(q.data!.values)} /> : undefined}
            onSave={async (values) => {
              const next = await saveSettingsPage(scope, name, current.id, values, props.pid)
              qc.setQueryData(settingsPageKey(scope, name, current.id, props.pid), next)
              // Plugin code and other screens read the effective options.
              void qc.invalidateQueries({ queryKey: ['plugins'] })
              if (scope === 'instance') void qc.invalidateQueries({ queryKey: ['plugin-details', name] })
              return next
            }} />}
    </div>
  )
}

function Header({ scope, plugin, current, aboutHref, listHref, actions }: SettingsScreenProps & { plugin: SettingsPlugin; current?: SettingsPageSummary }) {
  const single = plugin.pages.length === 1
  return (
    <header className="space-y-4 border-b pb-6">
      <BackLink to={listHref} testId="settings-back">Modules & plugins</BackLink>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <PluginIconBox icon={plugin.icon} iconUrl={plugin.iconUrl} />
        <div className="min-w-0 space-y-1">
          <h1 className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">
            {plugin.title}{single && current ? <span className="text-base font-normal text-muted-foreground">{current.title}</span> : null}
          </h1>
          {single && current?.description && <p className="max-w-3xl text-sm text-muted-foreground" data-testid="settings-page-description">{current.description}</p>}
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="settings-scope">
            {scope === 'instance' ? <><Server className="mt-px size-3.5 shrink-0" aria-hidden /><span>Server-wide keys, providers and limits. No project can change them; everything else is set in each project.</span></>
              : <><Users className="mt-px size-3.5 shrink-0" aria-hidden /><span>This project only. Values you leave as they are use the plugin's defaults, or the server's when its separe.config sets them.</span></>}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
        {actions}
        <Button asChild variant="outline" size="sm"><Link to={aboutHref} data-testid="settings-about"><Info />About this plugin</Link></Button>
      </div>
      </div>
    </header>
  )
}

/**
 * 2026-11-17 (owner: "people won't know what each plugin does"): what the plugin does, where its results show up, what
 * is usually set on this level and the guide. From the manifest's `about` (else its description). Can be hidden; a
 * "What is this?" button brings it back. Remembered per plugin and level in this browser.
 */
function Orientation({ scope, plugin, to }: { scope: SettingsScope; plugin: SettingsPlugin; to?: (...s: string[]) => string }) {
  const [hidden, setHidden] = useStoredState<boolean>(`plugin-settings.intro.${scope}.${plugin.name}`, false)
  const about = plugin.about ?? {}
  const summary = about.summary ?? plugin.description ?? ''
  const here = scope === 'instance' ? about.instance : about.project
  const guide = guideLink(plugin, scope, to)
  if (!summary && !here && !about.results?.length && !guide) return null
  if (hidden) {
    return (
      <div className="-mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => setHidden(false)} data-testid="settings-intro-show"><Info />What does {plugin.title} do?</Button>
        {guide && <GuideButton guide={guide} />}
      </div>
    )
  }
  return (
    <section className="relative rounded-xl border bg-muted/30 p-4 pr-12 sm:p-5 sm:pr-14" aria-label={`About ${plugin.title}`} data-testid="settings-orientation">
      <Button type="button" variant="ghost" size="icon-sm" className="absolute top-2.5 right-2.5 text-muted-foreground" aria-label="Hide this introduction" title="Hide" onClick={() => setHidden(true)}><X /></Button>
      <div className={cn('grid gap-5', about.results?.length && 'md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-8')}>
        <div className="min-w-0 space-y-3">
          {summary && <p className="max-w-prose text-sm leading-relaxed text-foreground" data-testid="settings-orientation-summary">{summary}</p>}
          {here && (
            <p className="flex max-w-prose items-start gap-2 text-sm leading-relaxed text-muted-foreground" data-testid="settings-orientation-here">
              {scope === 'instance' ? <Server className="mt-0.5 size-4 shrink-0" aria-hidden /> : <Users className="mt-0.5 size-4 shrink-0" aria-hidden />}
              <span><span className="font-medium text-foreground">{scope === 'instance' ? 'Set here: ' : 'Set in this project: '}</span>{here}</span>
            </p>
          )}
          {guide && <GuideButton guide={guide} />}
        </div>
        {!!about.results?.length && (
          <div className="min-w-0 space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><MonitorSmartphone className="size-3.5" aria-hidden />Where you see the results</p>
            <ul className="space-y-2 text-sm" data-testid="settings-orientation-results">
              {about.results.map((r) => <li key={r} className="flex items-start gap-2 leading-snug"><CornerDownRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span>{r}</span></li>)}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}

function GuideButton({ guide }: { guide: { href: string; external: boolean } }) {
  return guide.external
    ? <Button asChild variant="outline" size="sm"><a href={guide.href} target="_blank" rel="noopener noreferrer" data-testid="settings-guide"><BookOpen />Read the guide<ExternalLink /></a></Button>
    : <Button asChild variant="outline" size="sm"><Link to={guide.href} data-testid="settings-guide"><BookOpen />Read the guide</Link></Button>
}

/** The pages as tabs: links styled like the Studio's tab list, scrolling sideways on phones. */
function PageTabs({ pages, current, hrefFor, label }: { pages: SettingsPageSummary[]; current: string; hrefFor: (page?: string) => string; label: string }) {
  const ref = useRef<HTMLElement>(null)
  // On phones the tabs scroll sideways: keep the open page's tab in view.
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [current])
  return (
    <nav ref={ref} aria-label={label} className="-mx-4 overflow-x-auto overflow-y-hidden px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
      <ul className="inline-flex h-9 w-max items-center gap-0.5 rounded-lg bg-muted p-[3px] text-muted-foreground" data-testid="settings-tabs">
        {pages.map((p, i) => {
          const on = p.id === current
          const Icon = p.icon && pages.length < 6 ? pluginIcon(p.icon) : null // six titles fill the row at 1280 px
          return (
            <li key={p.id} className="h-full">
              <Link to={hrefFor(i === 0 ? undefined : p.id)} aria-current={on ? 'page' : undefined} data-testid={`settings-tab-${p.id}`}
                className={cn('inline-flex h-full items-center gap-1.5 rounded-md border border-transparent px-2.5 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  on ? 'bg-background text-foreground shadow-sm dark:border-input dark:bg-input/30' : 'hover:text-foreground')}>
                {Icon && <Icon className="size-3.5" aria-hidden />}{p.title}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/** TES-958: the pages edited in the plugin's tools, as one row of links straight to them (one link per tool and tab). */
function ToolLinks({ plugin, pages, hrefFor, context }: { plugin: SettingsPlugin; pages: SettingsPageSummary[]; hrefFor: (page?: string) => string; context?: SettingsFormContext }) {
  const tools = usePluginTools()
  if (!pages.length) return null
  const targets = [...new Set(pages.map((p) => p.tool!))].map((target) => {
    const [name, tab] = target.split('#')
    const list = pages.filter((p) => p.tool === target)
    const t = tools.find((x) => x.plugin === plugin.name && x.name === name)
    // Without the plugin's Studio module there is no tool: the page itself says so.
    return { target, label: andList(list.map((p) => p.title)), href: t && context?.to ? `${context.to(...toolPath(plugin.name, name))}${tab ? `#${tab}` : ''}` : hrefFor(list[0].id), tool: t?.title }
  })
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground" data-testid="settings-tool-links">
      <span>Edited next to their preview:</span>
      {targets.map((x) => (
        <Link key={x.target} to={x.href} title={x.tool ? `Opens ${x.tool}` : undefined} data-tool={x.target}
          className="inline-flex items-center gap-1 rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">
          {x.label}<ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
        </Link>
      ))}
    </div>
  )
}

/** Pages edited in one of the plugin's tools (`tool`: "<tool>" or "<tool>#<tab>"): a link there, not a second form. */
function ToolPage({ plugin, pages, tool, context }: { plugin: SettingsPlugin; pages: SettingsPageSummary[]; tool: string; context?: SettingsFormContext }) {
  const tools = usePluginTools()
  const ctx = usePluginsContext()
  const [name, tab] = tool.split('#')
  const t = tools.find((x) => x.plugin === plugin.name && x.name === name)
  if (!t && ctx.loading) return <FormSkeleton />
  const Icon = pluginIcon(t?.icon)
  const href = context?.to ? `${context.to(...toolPath(plugin.name, name))}${tab ? `#${tab}` : ''}` : null
  return (
    <div data-testid="plugin-settings-tool" data-tool={tool}>
      <EmptyState variant="card" icon={Icon as LucideIcon} title={`${andList(pages.map((x) => x.title))} ${pages.length > 1 ? 'are' : 'is'} edited in ${t?.title ?? plugin.title}`}
        action={t && href ? <Button asChild size="sm"><Link to={href} data-testid="plugin-settings-open-tool">Open {t.title}<ArrowRight /></Link></Button> : undefined}>
        {t ? 'There you see the result on real pages while you change it. Agents change the same values with update_plugin_settings.' : `${plugin.title}'s Studio module is not loaded in this project, so its tool is not available.`}
      </EmptyState>
    </div>
  )
}

/** A page the plugin draws itself (`component`), from its Studio module (`defineStudioPlugin({ settings: { … } })`). */
function CustomPage({ view, plugin, component }: { view: SettingsPageView; plugin: SettingsPlugin; component: string }) {
  const ctx = usePluginsContext()
  const loaded = ctx.loaded.find((l) => l.name === plugin.name)
  const C = loaded?.def.settings?.[component]
  if (!loaded) {
    if (ctx.loading) return <FormSkeleton />
    return <ErrorState error={new Error(ctx.errors[plugin.name] ? `The plugin's Studio module failed to load: ${ctx.errors[plugin.name]}` : 'The plugin\'s Studio module is not loaded in this project.')} />
  }
  if (!C) return <ErrorState error={new Error(`${plugin.title}'s Studio module has no settings component “${component}”.`)} />
  return (
    <div data-testid="plugin-settings-custom" data-component={component}>
      <PluginBoundary plugin={plugin.name} where={`the “${view.page.title}” settings`}>
        <Suspense fallback={<FormSkeleton />}><C plugin={plugin.name} page={view.page.id} readOnly={view.readOnly} /></Suspense>
      </PluginBoundary>
    </div>
  )
}

function ScreenSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <div className="flex items-center gap-3 border-b pb-6"><Skeleton className="size-10 rounded-xl" /><div className="space-y-2"><Skeleton className="h-6 w-48" /><Skeleton className="h-4 w-72" /></div></div>
      <FormSkeleton />
    </div>
  )
}

function FormSkeleton() {
  return <div className="space-y-4" aria-busy="true"><Skeleton className="h-9 w-72 rounded-lg" /><Skeleton className="h-64 rounded-xl" /></div>
}

// modules-ui: the one layout of "Modules & plugins" at every level: Server admin (the server), an organization's settings
// and a project's settings. Two tabs, Modules and Plugins (?tab=plugins, with counts), a toolbar (search, the status
// filter All | On | Off with counts, the category filter, Clear filters), and the rows grouped by category. A row is one
// line: icon, name, a one-line summary, the badges that matter, a quick Settings/Configure link and the switch; Details
// opens the full text, what happens while it is off, dependencies and links. The levels differ only in where a switch
// writes, the badges and notes a row carries and which statuses exist. Filters live in the URL (?q, ?status,
// ?category), so links and Back work. Turning something off asks first (confirmTurnOff); turning it on does not.
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { ArrowUpRight, ChevronDown, Lock, SearchX, Settings2, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { CountPill } from '@/components/app/CountPill'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { SearchInput } from '@/components/app/filter-bar'
import { moduleIcon, type ModuleRow } from '@/lib/modules'
import { CATEGORY_LABEL } from '@/components/plugins/PluginOverview'
import { cn } from '@/lib/utils'
import { siteCatalogUrl } from '@/lib/site-links' // TES-753

export type CatalogTab = 'modules' | 'plugins'
/** Plugin categories (the manifest's `category`) in the catalog's order; a plugin without one is listed under Other. */
export const PLUGIN_GROUPS = Object.entries(CATEGORY_LABEL).map(([id, title]) => ({ id, title }))
/** on / off at this level; not-installed: a bundled plugin the server has not installed (Server admin only). */
export type RowStatus = 'on' | 'off' | 'not-installed'
const STATUS_LABEL: Record<RowStatus | 'all', string> = { all: 'All', on: 'On', off: 'Off', 'not-installed': 'Not installed' }

/** One row of either tab. */
export interface CatalogRow {
  name: string
  title: string
  /** One line under the name. */
  summary?: string | null
  /** A category id of the tab; an id the tab does not list goes to Other. */
  category: string
  status: RowStatus
  /** The icon box. */
  icon: ReactNode
  /** Not available at this level (off above) or not installed: the row is dimmed. */
  muted?: boolean
  /** The plugin's page (the name links there). */
  titleTo?: string
  version?: string | null
  /** Small badges after the name (On by default, Needs AI, Off on this server). */
  badges?: ReactNode
  /** A Settings or Configure link next to the switch. */
  action?: { to: string; label: string; ariaLabel: string; testId: string }
  /** The switch, or a link to the page that owns it. */
  control?: ReactNode
  /** TES-892: the parts of a plugin that have their own switch, listed under the row. */
  parts?: PartRow[]
  /** What Details opens. */
  details: ReactNode
  /** More words to search by (author, what it adds). */
  keywords?: string
  /** TES-891: the parts of a module (Workspace: Comments, Discussions, Notes), each with its own switch, listed under its row. */
  moduleParts?: CatalogRow[]
  /** data-* attributes of the row (data-module, data-plugin, data-status). */
  data: Record<string, string | undefined>
}

/** A part of a plugin with its own switch (`<plugin>.<part>` in the switches of every level). */
export interface PartRow { /** The switch: `seo.images`. */ name: string; title: string; description: string; on: boolean; disabled: boolean; badges?: ReactNode; switchLabel: string; onToggle: (on: boolean) => void }

export interface CatalogTabSpec {
  rows: CatalogRow[] | undefined
  loading?: boolean
  error?: unknown
  onRetry?: () => void
  /** The tab's groups in display order; rows of an unknown category are listed under Other. */
  categories: { id: string; title: string }[]
  /** The statuses of the filter after All (default: On, Off); one whose count is 0 is left out unless it is On or Off. */
  statuses?: RowStatus[]
  /** One line under the toolbar: what the tab is and who decides. */
  intro?: ReactNode
  /** Above the list (load errors, a restart notice). */
  notice?: ReactNode
  /** Below the list (where the other switches are). */
  footer?: ReactNode
  /** What the tab shows when it has no rows at all. */
  empty: ReactNode
  testId: string
}

/** URL state of the page: ?tab=plugins&q=&status=&category=. */
function useCatalogParams() {
  const [sp, setSp] = useSearchParams()
  const set = (patch: Record<string, string | null>, push = false) => setSp((prev) => {
    const next = new URLSearchParams(prev)
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k) }
    return next
  }, { replace: !push })
  return { tab: sp.get('tab'), q: sp.get('q') ?? '', status: sp.get('status') ?? 'all', category: sp.get('category') ?? 'all', set }
}

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean)

/** The tabs, the toolbar and the grouped rows. `plugins` null: this level has no plugin list (an old server). */
export function ModulesPluginsLayout({ modules, plugins, defaultTab = 'modules' }: { modules: CatalogTabSpec; plugins: CatalogTabSpec | null; defaultTab?: CatalogTab }) {
  const params = useCatalogParams()
  const tab: CatalogTab = (params.tab === 'plugins' || (!params.tab && defaultTab === 'plugins')) && plugins ? 'plugins' : 'modules'
  const spec = tab === 'plugins' ? plugins! : modules
  const count = (s: CatalogTabSpec | null) => (s?.rows ? <CountPill count={s.rows.length} className="ml-1 group-data-[state=active]/tab:bg-primary/10 group-data-[state=active]/tab:text-primary" /> : null)
  return (
    <div className="space-y-4" data-testid="modules-plugins" data-tab={tab}>
      {/* manual: a click both presses and focuses a trigger, and automatic activation would push the tab twice (Back would stay). */}
      <Tabs value={tab} activationMode="manual" onValueChange={(v) => { if (v !== tab) params.set({ tab: v === 'modules' ? null : v, status: null, category: null }, true) }}>
        <TabsList aria-label="Modules and plugins">
          <TabsTrigger value="modules" className="group/tab" data-testid="tab-modules">Modules{count(modules)}</TabsTrigger>
          {plugins && <TabsTrigger value="plugins" className="group/tab" data-testid="tab-plugins">Plugins{count(plugins)}</TabsTrigger>}
        </TabsList>
      </Tabs>
      <CatalogTabView key={tab} tab={tab} spec={spec} params={params} />
    </div>
  )
}

function CatalogTabView({ tab, spec, params }: { tab: CatalogTab; spec: CatalogTabSpec; params: ReturnType<typeof useCatalogParams> }) {
  const noun = tab === 'modules' ? 'modules' : 'plugins'
  const rows = spec.rows
  const catTitle = (id: string) => spec.categories.find((c) => c.id === id)?.title ?? 'Other'
  const known = (id: string) => spec.categories.some((c) => c.id === id)
  const catOf = (r: CatalogRow) => (known(r.category) ? r.category : 'other')
  const groups = [...spec.categories, ...(rows?.some((r) => !known(r.category)) && !known('other') ? [{ id: 'other', title: 'Other' }] : [])]
  const status = params.status as RowStatus | 'all'
  const category = params.category
  const q = words(params.q)
  const matches = (r: CatalogRow) => !q.length || q.every((w) => [r.title, r.name, r.summary ?? '', catTitle(catOf(r)), r.keywords ?? '', ...(r.parts ?? []).map((x) => x.title)].join(' ').toLowerCase().includes(w))
  const hasStatus = (r: CatalogRow, s: RowStatus) => r.status === s || !!r.moduleParts?.some((x) => x.status === s)
  // A module is listed when it or one of its parts matches; then the parts that match are listed under it, or all of them when only the module does.
  const shown = (rows ?? []).flatMap((r) => {
    if (category !== 'all' && catOf(r) !== category) return []
    const named = r.moduleParts?.filter(matches) ?? []
    const moduleParts = r.moduleParts && (named.length ? named : matches(r) ? r.moduleParts : []).filter((x) => status === 'all' || x.status === status)
    return moduleParts?.length || (matches(r) && (status === 'all' || r.status === status)) ? [moduleParts ? { ...r, moduleParts } : r] : []
  })
  const statusCount = (s: RowStatus) => (rows ?? []).filter((r) => hasStatus(r, s)).length
  const statuses = (spec.statuses ?? ['on', 'off']).filter((s) => s === 'on' || s === 'off' || statusCount(s) > 0 || status === s)
  const filtered = !!q.length || status !== 'all' || category !== 'all'
  const reset = () => params.set({ q: null, status: null, category: null })
  const usedGroups = groups.filter((g) => (rows ?? []).some((r) => catOf(r) === g.id))

  if (spec.error) return <ErrorState error={spec.error} onRetry={spec.onRetry} />
  return (
    <div className="space-y-4">
      {spec.intro && <p className="text-sm text-muted-foreground">{spec.intro}</p>}
      {spec.notice}
      <div className="flex flex-wrap items-center gap-2" role="search" aria-label={`Filter ${noun}`} data-testid="catalog-toolbar">
        <SearchInput key={tab} value={params.q || undefined} onChange={(v) => params.set({ q: v })} placeholder={`Search ${noun}`} label={`Search ${noun}`} />
        <div className="-mx-4 max-w-[calc(100%+2rem)] overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:max-w-full sm:px-0">
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={status} onValueChange={(v) => params.set({ status: v && v !== 'all' ? v : null })} aria-label="Status" data-testid="catalog-status">
            {(['all', ...statuses] as const).map((s) => (
              <ToggleGroupItem key={s} value={s} className="px-2.5 whitespace-nowrap" data-status={s}>
                {STATUS_LABEL[s]}<span className="ml-1 tabular-nums text-muted-foreground">({s === 'all' ? rows?.length ?? 0 : statusCount(s)})</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {usedGroups.length > 1 && (
          <Select value={category} onValueChange={(v) => params.set({ category: v === 'all' ? null : v })}>
            <SelectTrigger size="sm" className="min-w-0 max-w-full sm:w-auto" aria-label="Category" data-testid="catalog-category"><SelectValue /></SelectTrigger>
            <SelectContent position="popper" align="start">
              <SelectItem value="all">All categories</SelectItem>
              {usedGroups.map((g) => <SelectItem key={g.id} value={g.id}>{g.title}<span className="ml-1 tabular-nums text-muted-foreground">({(rows ?? []).filter((r) => catOf(r) === g.id).length})</span></SelectItem>)}
            </SelectContent>
          </Select>
        )}
        {filtered && <Button variant="ghost" size="sm" onClick={reset} data-testid="catalog-clear"><X />Clear filters</Button>}
      </div>
      {spec.loading || !rows ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : rows.length === 0 ? spec.empty
        : shown.length === 0 ? (
          <EmptyState icon={SearchX} title={`No ${noun} match`} role="status" variant="card" data-testid="catalog-empty"
            action={<Button variant="outline" size="sm" onClick={reset}>Reset filters</Button>}>
            Try another word, or show every status and category.
          </EmptyState>
        ) : (
          <div className="space-y-5" data-testid={spec.testId}>
            {groups.map((g) => {
              const inGroup = shown.filter((r) => catOf(r) === g.id).sort((a, b) => a.title.localeCompare(b.title))
              if (!inGroup.length) return null
              return <CatalogGroup key={g.id} id={g.id} title={g.title} rows={inGroup} />
            })}
          </div>
        )}
      {spec.footer}
    </div>
  )
}

function CatalogGroup({ id, title, rows }: { id: string; title: string; rows: CatalogRow[] }) {
  const hid = useId()
  return (
    <section aria-labelledby={hid} data-category={id}>
      <h2 id={hid} className="mb-2 flex items-baseline gap-2 px-1 text-sm font-semibold">{title}<span className="text-xs font-normal tabular-nums text-muted-foreground">{rows.length}</span></h2>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {rows.map((r) => <CatalogRowView key={r.name} row={r} />)}
      </ul>
    </section>
  )
}

function CatalogRowView({ row: r }: { row: CatalogRow }) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  return (
    <li {...Object.fromEntries(Object.entries(r.data).map(([k, v]) => [`data-${k}`, v]))} data-status={r.status}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
          <div className={cn('shrink-0', r.muted && 'opacity-60')}>{r.icon}</div>
          <div className={cn('min-w-0 flex-1', r.muted && 'text-muted-foreground')}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {r.titleTo ? <Link to={r.titleTo} className="rounded-sm text-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50" data-testid="plugin-card-title">{r.title}</Link>
                : <span className="text-sm font-medium" data-testid="row-title">{r.title}</span>}
              {r.version && <span className="font-mono text-xs text-muted-foreground">{r.version}</span>}
              {r.badges}
            </div>
            {r.summary && <p className="line-clamp-2 text-sm text-muted-foreground sm:line-clamp-1" data-testid="row-summary">{r.summary}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {r.action && (
              <Button asChild variant="ghost" size="sm" className="max-sm:size-8 max-sm:px-0">
                <Link to={r.action.to} aria-label={r.action.ariaLabel} data-testid={r.action.testId}><Settings2 /><span className="max-sm:sr-only">{r.action.label}</span></Link>
              </Button>
            )}
            {r.control}
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Details of ${r.title}`} aria-controls={detailsId} data-testid="row-details-toggle">
                <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
              </Button>
            </CollapsibleTrigger>
          </div>
        </div>
        {!!r.parts?.length && (
          <ul aria-label={`Parts of ${r.title}`} className={cn('mb-2 space-y-1 px-3 sm:pr-14 sm:pl-16', r.muted && 'text-muted-foreground')} data-testid="row-parts">
            {r.parts.map((x) => (
              <li key={x.name} className="flex items-center gap-3 py-1" data-part={x.name} data-status={x.on ? 'on' : 'off'}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">{x.title}{x.badges}</div>
                  <p className="line-clamp-2 text-xs text-muted-foreground sm:line-clamp-1">{x.description}</p>
                </div>
                <Switch size="sm" checked={x.on} disabled={x.disabled} onCheckedChange={x.onToggle} aria-label={x.switchLabel} />
              </li>
            ))}
          </ul>
        )}
        <CollapsibleContent id={detailsId}>
          <div className="space-y-3 border-t bg-muted/30 px-3 py-3 text-sm sm:px-4 sm:pl-16" data-testid="row-details">{r.details}</div>
        </CollapsibleContent>
      </Collapsible>
      {!!r.moduleParts?.length && (
        <ul className="divide-y border-t pl-6 sm:pl-12" aria-label={`Parts of ${r.title}`} data-testid="row-parts">
          {r.moduleParts.map((x) => <CatalogRowView key={x.name} row={x} />)}
        </ul>
      )}
    </li>
  )
}

/** A small badge of a row. */
export function RowBadge({ children, locked, tone = 'outline', testId }: { children: ReactNode; locked?: boolean; tone?: 'outline' | 'secondary' | 'warning'; testId?: string }) {
  return (
    <Badge variant={tone === 'secondary' ? 'secondary' : 'outline'} data-testid={testId}
      className={cn('h-5 gap-1 px-1.5 text-[11px] font-normal', tone === 'outline' && 'text-muted-foreground', tone === 'warning' && 'border-amber-500/40 text-amber-800 dark:text-amber-300')}>
      {locked && <Lock className="size-3" aria-hidden />}{children}
    </Badge>
  )
}

/** A labelled block of the details. */
export function DetailBlock({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return <div data-testid={testId}><p className="text-xs font-medium text-foreground/80">{label}</p><div className="mt-0.5 text-muted-foreground">{children}</div></div>
}

/** The links at the bottom of the details. */
export function DetailLinks({ children }: { children: ReactNode }) {
  return <div className="-ml-2 flex flex-wrap items-center gap-1">{children}</div>
}

export function LearnMore({ docs, title }: { docs?: string | null; title: string }) {
  if (!docs) return null
  const external = /^https:\/\//.test(docs)
  return (
    <Button asChild variant="ghost" size="sm">
      {external ? <a href={docs} target="_blank" rel="noreferrer" aria-label={`Learn more about ${title}`}>Learn more<ArrowUpRight /></a>
        : <Link to={`/help/${docs}`} aria-label={`Learn more about ${title}`} data-testid="row-learn-more">Learn more<ArrowUpRight /></Link>}
    </Button>
  )
}

/** TES-753: the page of a module or a first-party plugin on separe.dev (what it does, screenshots), in a new tab. */
export function SitePage({ kind, name, title }: { kind: 'module' | 'plugin'; name: string; title: string }) {
  return (
    <Button asChild variant="ghost" size="sm">
      <a href={siteCatalogUrl(kind, name)} target="_blank" rel="noopener" aria-label={`${title} on separe.dev (opens in a new tab)`} data-testid="row-site-page">On separe.dev<ArrowUpRight /></a>
    </Button>
  )
}

// ------------------------------------------------------------------------------------------------ modules

/** The level a switch decides for, as the confirmation says it. */
export interface Level { /** "for this server", "for Acme", "for this project" */ phrase: string }

export interface ModuleRowOptions {
  on: boolean
  /** Off above this level: dimmed, the switch disabled. */
  unavailable?: boolean
  disabled?: boolean
  badges?: ReactNode
  /** Who decides, shown in the details. */
  note?: ReactNode
  /** The level, as the switch's name says it: "for this project". */
  switchFor?: string
  /** Is a module on at this level? A part is off with its module, and its switch waits for it. */
  isOn: (name: string) => boolean
  idPrefix: string
  onToggle: (on: boolean) => void
  /** The other modules by name, for "Needs …" (titles). */
  titleOf: (name: string) => string
  /** Server admin: On by default. */
  showDefault?: boolean
}

/** A module as a row of the Modules tab. The text is the server's (GET /v1/instance/modules): no module is named here. */
export function moduleCatalogRow(m: ModuleRow, o: ModuleRowOptions): CatalogRow {
  const needs = (m.requires ?? []).map(o.titleOf)
  const module = m.partOf ? o.titleOf(m.partOf) : null
  const waits = !!m.partOf && !o.unavailable && !o.isOn(m.partOf)
  const label = [m.partOf ? m.title : `${m.title} module`, o.switchFor].filter(Boolean).join(' ')
  return {
    name: m.name, title: m.title, summary: m.summary ?? m.description, category: m.category ?? 'other', status: o.on ? 'on' : 'off', muted: o.unavailable || waits,
    icon: <ModuleIconBox name={m.name} />,
    badges: <>
      {o.showDefault && m.defaultOn && <RowBadge testId="row-default-on">On by default</RowBadge>}
      {needs.map((n) => <RowBadge key={n} testId="row-needs">Needs {n}</RowBadge>)}
      {waits && <RowBadge locked testId="row-off-with">Off with {module}</RowBadge>}
      {o.badges}
    </>,
    control: <ConfirmedSwitch id={`${o.idPrefix}-${m.name}`} checked={o.on} disabled={o.disabled || waits} label={label} onChange={o.onToggle} />,
    details: <>
      <p className="text-foreground/90">{m.description}</p>
      <DetailBlock label="When off" testId="module-when-off">{m.whenOff}</DetailBlock>
      {needs.length > 0 && <DetailBlock label="Needs">{needs.join(', ')}: it does nothing while {needs.length === 1 ? 'that module is' : 'those are'} off.</DetailBlock>}
      {(waits || o.note) && <DetailBlock label="Who decides" testId="module-note">{waits ? `A part of ${module}: turn ${module} on first.` : o.note}</DetailBlock>}
      <DetailLinks>
        <LearnMore docs={m.docs} title={m.title} />
        {!m.partOf && <SitePage kind="module" name={m.name} title={m.title} />}
      </DetailLinks>
    </>,
    data: { module: m.name },
  }
}

/** The modules as rows, each part under its module: "2 of 3 on" says how much of a module that is on runs. */
export function moduleCatalogRows(modules: ModuleRow[], row: (m: ModuleRow) => CatalogRow): CatalogRow[] {
  return modules.filter((m) => !m.partOf).map((m) => {
    const r = row(m)
    const parts = modules.filter((x) => x.partOf === m.name).map(row)
    if (!parts.length) return r
    const on = parts.filter((x) => x.status === 'on').length
    return { ...r, moduleParts: parts, badges: <>{r.badges}{r.status === 'on' && <RowBadge testId="row-parts-on">{on} of {parts.length} on</RowBadge>}</> }
  })
}

export function ModuleIconBox({ name }: { name: string }) {
  const Icon = moduleIcon(name)
  return <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-gradient-to-b from-background to-muted/60 shadow-xs"><Icon className="size-4 text-foreground/80" aria-hidden /></div>
}

/** A row's switch; `onChange` asks before turning off (confirmTurnOff), so a cancelled change leaves it as it was. */
export function ConfirmedSwitch({ id, checked, disabled, label, onChange }: { id: string; checked: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} />
}

// ------------------------------------------------------------------------------------------------ turning off

/**
 * Asks before turning a module or a plugin off: names it and the level, says in one or two sentences
 * what stops (the module's offSummary), lists what stops with it, and has a destructive Turn off and Cancel. Escape or
 * Cancel resolves false and the switch stays on. Turning on never asks.
 */
export function confirmTurnOff(o: { kind: 'module' | 'plugin'; title: string; level: Level; summary?: string | null; dependants?: string[] }): Promise<boolean> {
  const summary = o.summary || (o.kind === 'plugin' ? pluginOffSummary('project')
    : 'Its screens, settings, routes and agent tools are hidden, and its background work stops. Its data is kept, and turning it on again brings everything back.')
  return confirmDialog({
    title: `Turn off ${o.title} ${o.level.phrase}?`,
    description: (
      <div className="space-y-3" data-testid="turn-off-dialog" data-kind={o.kind}>
        <p>{summary}</p>
        {!!o.dependants?.length && (
          <div className="text-left" data-testid="turn-off-dependants">
            <p className="font-medium text-foreground">These stop too:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{o.dependants.map((d) => <li key={d}>{d}</li>)}</ul>
          </div>
        )}
      </div>
    ),
    confirmLabel: 'Turn off',
    destructive: true,
  })
}

const KEPT = 'Its settings and data are kept, and turning it on again brings everything back.'
/** What happens while a plugin is off, by the level that turns it off (the confirmation's text). */
export const pluginOffSummary = (where: 'server' | 'organization' | 'project') => ({
  server: `It is off in every project: its screens, fields, agent tools and routes are gone, and its hooks stop. ${KEPT}`,
  organization: `It is off in every project of the organization: its screens, fields, agent tools and routes are gone, and its hooks stop. ${KEPT}`,
  project: `Its screens, fields, agent tools and routes are gone from this project, and its hooks stop. ${KEPT}`,
})[where]

/**
 * What stops with a module at a level: its parts and the modules that need it that are on, and the plugins that need a language model
 * (manifest "llm": "required") and are on, when the module is AI.
 */
export function moduleDependants(name: string, modules: ModuleRow[] | undefined, isOn: (name: string) => boolean, llmPlugins: { title: string; on: boolean }[] = []): string[] {
  const mods = (modules ?? []).filter((m) => m.requires?.includes(name) && isOn(m.name)).map((m) => `${m.title} (module)`)
  const parts = (modules ?? []).filter((m) => m.partOf === name && isOn(m.name)).map((m) => m.title)
  const plugins = name === 'ai' ? llmPlugins.filter((p) => p.on).map((p) => `${p.title} (plugin, needs a language model)`) : []
  return [...parts, ...mods, ...plugins]
}

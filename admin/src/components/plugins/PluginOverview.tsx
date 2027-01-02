// 0.21 (WS-W): the parts of a plugin's details page shared by Server admin › Modules & plugins › <plugin> and Settings › Modules & plugins ›
// <plugin>: status badge, README (the Help renderer: GitHub-flavoured Markdown, no raw HTML), what the plugin adds in
// human terms (raw names, permission ids included, under "For developers"), permissions in plain words, and network
// access with what each host is for. Health shows as a card only when there is a problem (TES-825).
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { AlertTriangle, BadgeCheck, Blocks, Bot, ChevronRight, CircleOff, CircleX, Code2, FileText, Globe, History, KeyRound, LayoutPanelLeft, ListChecks, Route as RouteIcon, ShieldCheck, Sparkles, Workflow, Wrench } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SectionCard } from '@/components/app/layout'
import { cn } from '@/lib/utils'
import { listOf, PERMISSION_TEXT, STUDIO_SLOT_TEXT, type CatalogEntry, type PluginChangelog, type PluginChangelogEntry } from '@/lib/plugins'
import { pluginIcon } from './PluginsProvider'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

const DocMarkdown = lazy(() => import('@/screens/help/Markdown').then((m) => ({ default: m.DocMarkdown })))

export type PluginStatus = 'installed' | 'not-installed' | 'off' | 'error'

/** Installed / Not installed / Off / Error, from a catalog entry. */
export function pluginStatus(p: Pick<CatalogEntry, 'status' | 'instance'>): PluginStatus {
  if (p.status === 'error') return 'error'
  if (p.status === 'available') return 'not-installed'
  return p.instance.enabled ? 'installed' : 'off'
}

const STATUS: Record<PluginStatus, { label: string; tone: Tone; icon: typeof BadgeCheck }> = {
  installed: { label: 'Installed', tone: 'ok', icon: BadgeCheck },
  'not-installed': { label: 'Not installed', tone: 'plain', icon: Blocks },
  off: { label: 'Off', tone: 'warn', icon: CircleOff },
  error: { label: 'Error', tone: 'bad', icon: CircleX },
}

export function StatusBadge({ status, className }: { status: PluginStatus; className?: string }) {
  const s = STATUS[status]
  return <ToneBadge tone={s.tone} className={cn('h-5 gap-1 px-1.5 text-[11px] font-medium', className)} data-testid="plugin-status"><s.icon className="size-3" aria-hidden />{s.label}</ToneBadge>
}

/** 0.31 (TES-356): only the server's sanitized SVG data URLs (base64: no quotes or parentheses to escape the CSS url()). */
const SVG_DATA_URL = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * A custom plugin icon: the SVG is a CSS mask over a currentColor box, so it is monochrome and follows the theme, the
 * muted state and hover colours exactly like a lucide icon. The SVG is never inserted as markup.
 */
export function PluginMaskIcon({ url, className }: { url: string; className?: string }) {
  const mask = `url("${url}")`
  return (
    <span aria-hidden data-testid="plugin-custom-icon" className={cn('inline-block shrink-0 bg-current', className)}
      style={{ maskImage: mask, WebkitMaskImage: mask, maskSize: 'contain', WebkitMaskSize: 'contain', maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat', maskPosition: 'center', WebkitMaskPosition: 'center' }} />
  )
}

export function PluginIconBox({ icon, iconUrl, size = 'md', muted }: { icon: unknown; iconUrl?: string | null; /** sm: the rows of Modules & plugins */ size?: 'sm' | 'md' | 'lg'; muted?: boolean }) {
  const Icon = pluginIcon(icon)
  const cls = cn('text-foreground/80', size === 'lg' ? 'size-6' : size === 'sm' ? 'size-4' : 'size-5')
  return (
    <div className={cn('flex shrink-0 items-center justify-center border bg-gradient-to-b from-background to-muted/60 shadow-xs', size === 'lg' ? 'size-12 rounded-xl' : size === 'sm' ? 'size-9 rounded-lg' : 'size-10 rounded-xl', muted && 'opacity-60')}>
      {iconUrl && SVG_DATA_URL.test(iconUrl) ? <PluginMaskIcon url={iconUrl} className={cls} /> : <Icon className={cls} aria-hidden />}
    </div>
  )
}

/** Author: a link only for third-party https URLs; first-party plugins get a badge instead. */
export function AuthorLine({ p, plain }: { p: Pick<CatalogEntry, 'author' | 'firstParty'>; /** no link (inside another link) */ plain?: boolean }) {
  if (p.firstParty) return <Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title="Made and maintained with Separe"><ShieldCheck className="size-3" aria-hidden />First-party</Badge>
  if (!p.author) return null
  return <span>by {!plain && p.author.url?.startsWith('https://') ? <a href={p.author.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-foreground hover:underline">{p.author.name}</a> : p.author.name}</span>
}

export function ReadmeCard({ markdown, name, loading }: { markdown: string | null | undefined; name: string; loading?: boolean }) {
  const [open, setOpen] = useState(false)
  const long = (markdown?.length ?? 0) > 1800
  return (
    <SectionCard title={<span className="flex items-center gap-2"><FileText className="size-4 text-muted-foreground" aria-hidden />Overview</span>} id="plugin-overview">
      {loading ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
        : markdown ? (
          <div className="relative">
            <div id={`readme-${name}`} className={cn('min-w-0 text-sm [&_.docs-prose]:max-w-none [&_h1]:text-xl', long && !open && 'max-h-[26rem] overflow-hidden')} data-testid="plugin-readme">
              <Suspense fallback={<Skeleton className="h-32" />}><DocMarkdown markdown={markdown} path={`plugins/${name}/README.md`} base="/help" /></Suspense>
            </div>
            {long && !open && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-card to-transparent" aria-hidden />}
            {long && (
              <div className={cn('flex justify-center', open ? 'mt-4' : 'relative -mt-2')}>
                <Button type="button" variant="outline" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls={`readme-${name}`} data-testid="plugin-readme-toggle">{open ? 'Show less' : 'Read more'}</Button>
              </div>
            )}
          </div>
        ) : <p className="text-sm text-muted-foreground">This plugin ships no README.</p>}
    </SectionCard>
  )
}

const FIRST_SHOWN = 5

/**
 * TES-419: the plugin's changelog, newest first. Each version is a collapsible row (the newest is open); older
 * versions beyond the first five are behind "Show all". The installed version is marked when the plugin is installed.
 */
export function ChangelogCard({ changelog, name, version, installed }: { changelog: PluginChangelog | null | undefined; name: string; version: string | null; installed: boolean }) {
  const [all, setAll] = useState(false)
  const entries = changelog?.entries ?? []
  const shown = all ? entries : entries.slice(0, FIRST_SHOWN)
  return (
    <SectionCard id="plugin-changelog" title={<span className="flex items-center gap-2"><History className="size-4 text-muted-foreground" aria-hidden />Changelog</span>}
      description={entries.length ? `${version ? `Version ${version}. ` : ''}Newest first.` : undefined}>
      {entries.length ? (
        <div className="space-y-3" data-testid="plugin-changelog">
          <ul className="divide-y rounded-lg border">
            {shown.map((e, i) => <ChangelogRow key={`${e.version}-${i}`} entry={e} name={name} current={installed && e.version === version} defaultOpen={i === 0} />)}
          </ul>
          {entries.length > FIRST_SHOWN && (
            <Button type="button" variant="outline" size="sm" onClick={() => setAll((a) => !a)} aria-expanded={all} data-testid="plugin-changelog-all">
              {all ? 'Show fewer versions' : `Show all ${entries.length} versions`}
            </Button>
          )}
        </div>
      ) : <p className="text-sm text-muted-foreground">This plugin ships no changelog.</p>}
    </SectionCard>
  )
}

function ChangelogRow({ entry, name, current, defaultOpen }: { entry: PluginChangelogEntry; name: string; current: boolean; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <li className="min-w-0" data-version={entry.version}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="plugin-changelog-version">
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
          <span className="font-mono font-medium">{entry.version}</span>
          {current && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">Installed</Badge>}
          {entry.date && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{entry.date}</span>}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="min-w-0 px-3 pb-3 pl-8 text-sm [&_.docs-prose]:max-w-none [&_h3]:mt-3 [&_h3]:text-sm [&_h3:first-child]:mt-0">
            {entry.markdown
              ? <Suspense fallback={<Skeleton className="h-16" />}><DocMarkdown markdown={entry.markdown} path={`plugins/${name}/CHANGELOG.md`} base="/help" /></Suspense>
              : <p className="text-muted-foreground">No entries.</p>}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** Category ids as people say them. */
export const CATEGORY_LABEL: Record<string, string> = {
  ai: 'AI', seo: 'SEO', content: 'Content', media: 'Media', editing: 'Editing', integrations: 'Integrations', automation: 'Automation', analytics: 'Analytics',
  commerce: 'Commerce', developer: 'Developer', localization: 'Localization', security: 'Security', widgets: 'Widgets', other: 'Other',
}
export const categoryLabel = (c: string | null | undefined) => (c ? CATEGORY_LABEL[c] ?? c : null)

interface AddItem { icon: typeof Blocks; title: string; items: { label: string; detail?: string | null }[] }

/**
 * What the plugin adds, grouped by kind, in human terms. `developers`: the raw routes, tools, hooks and extension points
 * (TES-517 C1: only in Server admin › Modules & plugins; a project's plugin page leaves them out).
 */
export function WhatItAdds({ p, developers = true }: { p: CatalogEntry; developers?: boolean }) {
  const pr = p.provides ?? {}
  const studio = (pr as { studio?: unknown }).studio
  const groups: AddItem[] = []
  const studioSlots = studio && typeof studio === 'object' ? Object.entries(studio as Record<string, unknown>).filter(([, v]) => Array.isArray(v) && v.length) : []
  if (studioSlots.length) groups.push({ icon: LayoutPanelLeft, title: 'In the Studio', items: studioSlots.filter(([k]) => k !== 'fieldTypes').map(([k, v]) => ({ label: STUDIO_SLOT_TEXT[k] ?? k, detail: (v as string[]).length > 1 ? `${(v as string[]).length}` : null })) })
  else if (studio === true) groups.push({ icon: LayoutPanelLeft, title: 'In the Studio', items: [{ label: 'Panels, pages or menus in the Studio' }] })
  const fieldTypes = [...listOf(pr.fieldTypes), ...(studio && typeof studio === 'object' ? listOf((studio as Record<string, unknown>).fieldTypes).map((t) => `${t} (input)`) : [])]
  const schemaTypes = listOf(pr.schemaTypes)
  if (fieldTypes.length || schemaTypes.length) groups.push({ icon: Blocks, title: 'Content model', items: [...schemaTypes.map((t) => ({ label: `Field type “${t}”`, detail: 'for your document types' })), ...fieldTypes.map((t) => ({ label: t.endsWith('(input)') ? `A custom input for ${t.replace(' (input)', '')} fields` : `Field type “${t}”` }))] })
  // TES-518: dashboard widgets, with the dashboard each one is for.
  const widgets = Array.isArray((pr as { dashboardWidgets?: unknown }).dashboardWidgets) ? (pr as { dashboardWidgets: { id: string; title: string; scope: string }[] }).dashboardWidgets : []
  if (widgets.length) groups.push({ icon: LayoutPanelLeft, title: 'Dashboard widgets', items: widgets.map((w) => ({ label: w.title, detail: `on ${w.scope === 'instance' ? 'the instance' : `each ${w.scope}`} dashboard` })) })
  const validators = listOf(pr.validators)
  if (validators.length) groups.push({ icon: ListChecks, title: 'Validation rules', items: validators.map((v) => ({ label: v })) })
  const tools = p.tools?.length ? p.tools : listOf(pr.mcpTools).map((n) => ({ name: n, title: n, description: null }))
  if (tools.length) groups.push({ icon: Bot, title: 'Tools for AI agents', items: tools.map((t) => ({ label: t.title, detail: t.description })) })
  else if (pr.mcpTools === true) groups.push({ icon: Bot, title: 'Tools for AI agents', items: [{ label: 'Tools agents can call over MCP' }] })
  const steps = listOf(pr.automationSteps)
  if (steps.length) groups.push({ icon: Workflow, title: 'Automation steps', items: steps.map((s) => ({ label: s.replace(/^plugin:[^/]+\//, '').replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase()), detail: 'a step you can add to automations' })) })
  const skills = p.skills?.length ? p.skills : listOf(pr.skills)
  if (skills.length) groups.push({ icon: Sparkles, title: 'Agent skills', items: skills.map((s) => ({ label: s, detail: 'instructions agents can install' })) })
  const extras = [pr.sitemap && 'Adds pages to the sitemap', listOf(pr.hooks).length && 'Reacts when content changes', pr.includePrivate && 'Sees private documents (form submissions)'].filter(Boolean) as string[]
  if (extras.length) groups.push({ icon: Wrench, title: 'Behind the scenes', items: extras.map((label) => ({ label })) })
  const routes = listOf(pr.routes)
  const raw: [string, string[]][] = [
    ['HTTP routes', routes.length ? routes : pr.routes === true ? [`/plugins/${p.name}/…`] : []], ['MCP tools', tools.map((t) => t.name)], ['Hooks', listOf(pr.hooks)],
    ['Schema types', schemaTypes], ['Validators', validators], ['Automation steps', steps], ['Extension points', p.extensionPoints ?? []],
    ['Permissions', p.permissions ?? []],
  ]
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Blocks className="size-4 text-muted-foreground" aria-hidden />What it adds</span>} id="plugin-adds">
      {groups.length === 0 ? <p className="text-sm text-muted-foreground">Nothing declared.</p> : (
        <div className="grid gap-5 sm:grid-cols-2" data-testid="plugin-adds">
          {groups.map((g) => (
            <div key={g.title} className="min-w-0 space-y-2">
              <h3 className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"><g.icon className="size-3.5" aria-hidden />{g.title}</h3>
              <ul className="space-y-1.5">
                {g.items.map((it, i) => (
                  <li key={i} className="min-w-0 text-sm"><span className="font-medium">{it.label}</span>{it.detail && <span className="block text-xs text-muted-foreground">{it.detail}</span>}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {developers && <ForDevelopers rows={raw.filter(([, v]) => v.length) as [string, string[]][]} />}
    </SectionCard>
  )
}

function ForDevelopers({ rows }: { rows: [string, string[]][] }) {
  const [open, setOpen] = useState(false)
  if (!rows.length) return null
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-5 border-t pt-3">
      <CollapsibleTrigger className="flex items-center gap-1.5 rounded-md py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="plugin-developers">
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden /><Code2 className="size-3.5" aria-hidden />For developers
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl className="mt-3 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
          {rows.map(([k, v]) => (
            <Row key={k} label={k}><span className="flex flex-wrap gap-1">{v.map((x) => <code key={x} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] break-all">{x}</code>)}</span></Row>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return <><dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">{label}</dt><dd className="min-w-0">{children}</dd></>
}

export function PermissionsCard({ p }: { p: Pick<CatalogEntry, 'permissions'> }) {
  return (
    <SectionCard title={<span className="flex items-center gap-2"><KeyRound className="size-4 text-muted-foreground" aria-hidden />Permissions</span>}
      description="What it may do, within the permissions of the person or agent using it." id="plugin-permissions">
      {p.permissions.length === 0 ? <p className="text-sm text-muted-foreground">None declared.</p> : (
        <ul className="space-y-2" data-testid="plugin-permissions">
          {p.permissions.map((perm) => (
            <li key={perm} className="flex min-w-0 items-start gap-2 text-sm">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              {/* TES-825: in words; the raw ids are under What it adds › For developers. */}
              <span className="min-w-0" title={perm}>{PERMISSION_TEXT[perm] ?? perm}</span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

export function NetworkCard({ p, optionTitles = {} }: { p: Pick<CatalogEntry, 'network'>; optionTitles?: Record<string, string> }) {
  const n = p.network ?? { outbound: false, hosts: [], optionHosts: [] }
  const purposes = n.purposes ?? {}
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Globe className="size-4 text-muted-foreground" aria-hidden />Network access</span>} id="plugin-network"
      description={n.hosts.length || n.optionHosts.length || n.siteHosts ? 'The only hosts it can call. Every request goes through the server\'s outbound guard.' : undefined}>
      {!n.hosts.length && !n.optionHosts.length && !n.siteHosts ? (
        <p className="text-sm text-muted-foreground">{n.outbound ? 'Makes outbound calls, but declares no hosts, so every call is refused.' : 'Makes no calls to other servers.'}</p>
      ) : (
        <ul className="space-y-2.5" data-testid="plugin-network">
          {n.hosts.map((h) => (
            <li key={h} className="min-w-0 text-sm"><code className="font-mono text-xs break-all">{h}</code>{purposes[h] && <span className="block text-xs text-muted-foreground">{purposes[h]}</span>}</li>
          ))}
          {n.optionHosts.map((o) => (
            <li key={o} className="min-w-0 text-sm"><span className="flex items-center gap-1.5"><RouteIcon className="size-3.5 text-muted-foreground" aria-hidden />The host in “{optionTitles[o] ?? o}”</span>
              <span className="block text-xs text-muted-foreground">{purposes[o] ?? 'When an admin sets it in the options'}</span></li>
          ))}
          {n.siteHosts && (
            <li className="min-w-0 text-sm"><span className="flex items-center gap-1.5"><Globe className="size-3.5 text-muted-foreground" aria-hidden />The project's own websites</span>
              <span className="block text-xs text-muted-foreground">{purposes.siteHosts ?? 'The hosts of the site URLs under Settings › Websites'}</span></li>
          )}
          {n.anyHostWith && (
            <li className="min-w-0 text-sm"><span className="flex items-center gap-1.5"><Globe className="size-3.5 text-muted-foreground" aria-hidden />Any public website, while “{optionTitles[n.anyHostWith] ?? n.anyHostWith}” is on</span>
              {purposes[n.anyHostWith] && <span className="block text-xs text-muted-foreground">{purposes[n.anyHostWith]}</span>}</li>
          )}
        </ul>
      )}
    </SectionCard>
  )
}

/** A healthy plugin's one line (the About card): the calls since the server started. */
export function HealthLine({ health }: { health?: { calls: number; failures: number } | null }) {
  return <span data-testid="plugin-health">No problems reported{health ? ` (${health.calls} call${health.calls === 1 ? '' : 's'} since the server started)` : ''}</span>
}

/** Load errors, warnings and recent errors; nothing while there are none. */
export function HealthCard({ loadError, warnings, health }: { loadError?: { message: string; hint?: string } | null; warnings: string[]; health?: { calls: number; failures: number; errors: { at: string; where: string; message: string; count?: number; projectId?: string }[] } | null }) {
  const errors = health?.errors ?? []
  const fine = !loadError && !warnings.length && !errors.length
  // TES-825: a card only when there is something to report; a healthy plugin is a line of its About (HealthLine).
  if (fine) return null
  return (
    <SectionCard title={<span className="flex items-center gap-2"><AlertTriangle className="size-4 text-muted-foreground" aria-hidden />Health</span>} id="plugin-health"
      description={health ? `${health.failures} failure${health.failures === 1 ? '' : 's'} in ${health.calls} call${health.calls === 1 ? '' : 's'} since the server started.` : undefined}>
      <div className="space-y-3" data-testid="plugin-health">
        {loadError && (
          <ErrorState size="compact" title="It failed to load" error={loadError} description={<><span className="block break-words">{loadError.message}</span>{loadError.hint && <span className="block">{loadError.hint}</span>}</>} />
        )}
        {warnings.length > 0 && (
          <ul className="space-y-1 text-sm text-amber-700 dark:text-amber-400" aria-label="Warnings">
            {warnings.map((w) => <li key={w} className="flex items-start gap-1.5 break-words"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{w}</li>)}
          </ul>
        )}
        {errors.length > 0 && (
          <ul className="divide-y rounded-lg border text-sm">
            {errors.map((e, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2">
                <span className="font-mono text-xs text-muted-foreground">{e.where}</span>
                <span className="min-w-0 flex-1 break-words">{e.message}{e.count && e.count > 1 ? <span className="text-muted-foreground"> ×{e.count}</span> : null}</span>
                <TimeAgo date={e.at} className="text-xs text-muted-foreground" />
              </li>
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  )
}

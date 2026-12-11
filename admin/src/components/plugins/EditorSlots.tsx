// Editor extension points for Studio plugins: document actions (footer menu), document side panels, and (0.30) badges after the title and full-width views.
import { useState } from 'react'
import { Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useMediaQuery } from '@/lib/hooks'
import { useDeskEditorExtra } from '@/components/structure/paneControls' // TES-415
import { PluginBoundary } from './PluginBoundary'
import { TabsTrigger } from '@/components/ui/tabs'
import { pluginIcon, usePluginDocumentActions, usePluginDocumentBadges, usePluginDocumentPanels } from './PluginsProvider'
import type { DocumentActionContext, DocumentBadge, DocumentBadgeDescription, DocumentBadgeProps, DocumentPanel, DocumentView, DocumentViewProps } from './types'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

/** Menu items for plugin document actions (renders nothing when no plugin contributes one). */
export function PluginDocumentActionItems({ ctx, disabled }: { ctx: DocumentActionContext; disabled?: boolean }) {
  const actions = usePluginDocumentActions(ctx.type)
  const [running, setRunning] = useState<string | null>(null)
  if (!actions.length) return null
  const run = async (a: (typeof actions)[number]) => {
    setRunning(a.name)
    try { await a.run(ctx) } catch (e) {
      const d = describeError(e)
      toast.error(`${a.title} failed`, { description: `${d.title}${d.description ? ` — ${d.description}` : ''} (plugin ${a.plugin})` })
    } finally { setRunning(null) }
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs text-muted-foreground">Plugins</DropdownMenuLabel>
      {actions.map((a) => {
        const Icon = pluginIcon(a.icon)
        let off = !!disabled || running !== null
        try { off ||= !!a.disabled?.(ctx) } catch { off = true }
        return (
          <DropdownMenuItem key={`${a.plugin}.${a.name}`} variant={a.tone === 'destructive' ? 'destructive' : 'default'} disabled={off} onSelect={() => void run(a)}>
            <Icon />{a.title}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

type Panel = DocumentPanel & { plugin: string }
export type PanelKind = 'ai' | 'seo'
/**
 * TES-335: the editor header groups plugin panels by kind, so it stays on one line however many plugins add one.
 * The plugin API has no kind field (and needs none): SEO panels (SEO, SEO insights) and AI panels (AI
 * readiness) are recognised by their plugin, name and title. Everything else keeps its own button.
 */
export function panelKind(x: { plugin: string; name: string; title: string }): PanelKind | null {
  const text = `${x.plugin} ${x.name} ${x.title}`.toLowerCase()
  if (/\bseo\b/.test(text)) return 'seo'
  if (/\bai\b|\bassist\b|\breadiness\b|\bgeo\b/.test(text)) return 'ai'
  return null
}
export const panelKey = (x: { plugin: string; name: string }) => `${x.plugin}.${x.name}`
/** The plugin panels of a type, split into the AI group, the SEO group and the rest. */
export function usePanelGroups(type: string): Record<PanelKind | 'other', Panel[]> {
  const panels = usePluginDocumentPanels(type)
  const out: Record<PanelKind | 'other', Panel[]> = { ai: [], seo: [], other: [] }
  for (const x of panels) out[panelKind(x) ?? 'other'].push(x)
  return out
}

/**
 * Panel toggles as menu items (a check marks the open one). TES-803: with `badgeProps` (the Calm Document panels menu),
 * a panel's own `useBadge` shows as a quiet number at the right, like Validation's count; a crashing hook shows nothing.
 */
export function PluginPanelMenuItems({ panels, open, onToggle, label = 'Panels', badgeProps }: { panels: Panel[]; open: string | null; onToggle: (key: string | null) => void; label?: string | null; badgeProps?: DocumentBadgeProps }) {
  if (!panels.length) return null
  return (
    <>
      {label && <DropdownMenuLabel className="text-xs text-muted-foreground">{label}</DropdownMenuLabel>}
      {panels.map((x) => {
        const key = panelKey(x)
        const Icon = pluginIcon(x.icon)
        return (
          <DropdownMenuCheckboxItem key={key} checked={open === key} onCheckedChange={(on) => onToggle(on ? key : null)}
            data-testid={`panel-toggle-${key}`}>
            <Icon />{x.title}
            {x.useBadge && badgeProps && (
              <PluginBoundary plugin={x.plugin} where={`the “${x.title}” panel count`} silent>
                <PanelCount panel={x} props={badgeProps} checked={open === key} />
              </PluginBoundary>
            )}
          </DropdownMenuCheckboxItem>
        )
      })}
    </>
  )
}

/**
 * TES-803: a panel's count in a menu: the label of its `useBadge`, quiet (no tone), its `title` as the tooltip. It lines
 * up with the menu's other counts (Validation, Release) while the panel is closed, and moves left of the check once open.
 */
function PanelCount({ panel, props, checked }: { panel: Panel; props: DocumentBadgeProps; checked: boolean }) {
  const d = panel.useBadge!(props)
  if (!d || typeof d.label !== 'string' || !d.label) return null
  return <span className={cn('ml-auto max-w-24 truncate pl-2 text-xs text-muted-foreground tabular-nums', !checked && '-mr-6')} title={d.title} data-testid="panel-count" data-badge={panelKey(panel)}>{d.label}</span>
}

function PanelButton({ panel, open, onToggle }: { panel: Panel; open: string | null; onToggle: (key: string | null) => void }) {
  const key = panelKey(panel)
  const Icon = pluginIcon(panel.icon)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={panel.title} aria-pressed={open === key} className={cn(open === key && 'bg-accent text-foreground')} onClick={() => onToggle(open === key ? null : key)}><Icon /></Button>
      </TooltipTrigger>
      <TooltipContent>{panel.title}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Header toggles for plugin panels: one SEO menu for the SEO panels (a plain button when there is only one), and a
 * button for each panel of no known kind. AI panels are listed in the AI assist menu (AgentDocMenu) instead.
 */
export function PluginPanelButtons({ type, open, onToggle }: { type: string; open: string | null; onToggle: (key: string | null) => void }) {
  const groups = usePanelGroups(type)
  const seoOpen = groups.seo.some((x) => panelKey(x) === open)
  return (
    <>
      {groups.seo.length === 1 && <PanelButton panel={groups.seo[0]} open={open} onToggle={onToggle} />}
      {groups.seo.length > 1 && (
        <DropdownMenu>
          <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="SEO" data-testid="editor-seo-menu" className={cn(seoOpen && 'bg-accent text-foreground')}><Search /></Button>
          </DropdownMenuTrigger></TooltipTrigger><TooltipContent>SEO</TooltipContent></Tooltip>
          <DropdownMenuContent align="end" className="w-56 max-w-[calc(100vw-2rem)]">
            <PluginPanelMenuItems panels={groups.seo} open={open} onToggle={onToggle} label="SEO panels" />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {groups.other.map((x) => <PanelButton key={panelKey(x)} panel={x} open={open} onToggle={onToggle} />)}
    </>
  )
}

/**
 * TES-792 (the Calm look): the same panels as menu items of the editor's Document panels menu (the SEO panels and the
 * rest; AI panels stay in the AI menu). A panel is a toggle wherever it is listed; TES-803: here its `useBadge` shows
 * as a count beside its item.
 */
export function PluginPanelItems({ type, open, onToggle, badgeProps }: { type: string; open: string | null; onToggle: (key: string | null) => void; /** TES-803: the panels' counts. */ badgeProps?: DocumentBadgeProps }) {
  const groups = usePanelGroups(type)
  return <PluginPanelMenuItems panels={[...groups.seo, ...groups.other]} open={open} onToggle={onToggle} label={null} badgeProps={badgeProps} />
}

/** The open panel, docked to the right of the form (an overlay sheet on small screens). */
export function PluginPanelAside({ open, onClose, id, typeDef, document, locale }: { open: string | null; onClose: () => void; id: string; typeDef: TypeDef; document: Record<string, any>; locale: string }) {
  const panels = usePluginDocumentPanels(typeDef.name)
  const panel = panels.find((x) => `${x.plugin}.${x.name}` === open)
  const docked = useMediaQuery('(min-width: 1280px)') // xl: the panel sits next to the form, not over it
  useDeskEditorExtra(panel && docked ? 320 : 0) // TES-415: the desk keeps the form's room next to it
  if (!panel) return null
  const C = panel.component
  return (
    <aside aria-label={panel.title} className="absolute inset-y-0 right-0 z-20 flex w-full max-w-sm flex-col border-l bg-background shadow-lg xl:static xl:z-auto xl:w-80 xl:shrink-0 xl:shadow-none">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <span className="flex-1 truncate text-sm font-medium">{panel.title}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Close panel" onClick={onClose}><X /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <PluginBoundary plugin={panel.plugin} where={`the “${panel.title}” panel`}>
          <C id={id} typeDef={typeDef} document={document} locale={locale} />
        </PluginBoundary>
      </div>
    </aside>
  )
}

// ------------------------------------------------------------------------------------------------ 0.30 badges, views

// A plugin's badge tone (the plugin API's names) as a Studio tone.
const BADGE_TONE: Record<NonNullable<DocumentBadgeDescription['tone']>, Tone> = { default: 'plain', success: 'ok', warning: 'warn', danger: 'bad' }

function PluginBadge({ badge, props }: { badge: DocumentBadge & { plugin: string }; props: DocumentBadgeProps }) {
  const d = badge.useBadge(props)
  if (!d || typeof d.label !== 'string' || !d.label) return null
  const el = (
    <ToneBadge tone={BADGE_TONE[d.tone ?? 'default'] ?? BADGE_TONE.default} tabIndex={d.title ? 0 : undefined} className="max-w-40 font-medium"
      data-testid="document-badge" data-badge={`${badge.plugin}.${badge.name}`}>
      <span className="truncate">{d.label}</span>
    </ToneBadge>
  )
  if (!d.title) return el
  return <Tooltip><TooltipTrigger asChild>{el}</TooltipTrigger><TooltipContent className="max-w-64">{d.title}</TooltipContent></Tooltip>
}

/**
 * 0.30: plugin badges after the document title (Sanity's document badges). Each badge is a hook that returns
 * `{ label, title?, tone? }` or null; a crashing badge renders nothing.
 */
export function PluginDocumentBadges(props: DocumentBadgeProps) {
  const badges = usePluginDocumentBadges(props.type)
  if (!badges.length) return null
  return (
    <span className="flex shrink-0 items-center gap-1" data-testid="document-badges">
      {badges.map((b) => (
        <PluginBoundary key={`${b.plugin}.${b.name}`} plugin={b.plugin} where={`the “${b.name}” badge`} silent>
          <PluginBadge badge={b} props={props} />
        </PluginBoundary>
      ))}
    </span>
  )
}

export const viewKey = (x: { plugin: string; name: string }) => `${x.plugin}.${x.name}`
/** Tab values of views in the editor's tab row (field group names cannot contain a colon). */
export const VIEW_TAB = 'view:'

/** 0.30: view tabs for the editor's tab row, after the field groups (or after an "Editor" tab when there are none). */
export function PluginViewTabs({ views, badgeProps, separator = true }: { views: (DocumentView & { plugin: string })[]; badgeProps?: DocumentBadgeProps
  /** 0.44: false when the editor draws the separator itself (before its built-in JSON tab). */
  separator?: boolean }) {
  if (!views.length) return null
  return (
    <>
      {separator && <span aria-hidden className="my-2.5 w-px shrink-0 self-stretch bg-border" />}
      {views.map((v) => {
        const Icon = pluginIcon(v.icon)
        return (
          <TabsTrigger key={viewKey(v)} value={VIEW_TAB + viewKey(v)} className="gap-1.5" data-testid={`view-tab-${viewKey(v)}`}>
            <Icon />{v.title}
            {v.useBadge && badgeProps && (
              <PluginBoundary plugin={v.plugin} where={`the “${v.title}” tab badge`} silent>
                <ViewTabBadge view={v} props={badgeProps} />
              </PluginBoundary>
            )}
          </TabsTrigger>
        )
      })}
    </>
  )
}

/** 0.43: a view's own badge inside its tab (the SEO analysis tab shows the score there, not in the crowded header). */
function ViewTabBadge({ view, props }: { view: DocumentView & { plugin: string }; props: DocumentBadgeProps }) {
  const d = view.useBadge!(props)
  if (!d || typeof d.label !== 'string' || !d.label) return null
  return (
    <span className={cn('rounded-md border px-1.5 text-xs leading-5 font-medium tabular-nums', BADGE_TONE[d.tone ?? 'default'] ?? BADGE_TONE.default)} data-quiet-count=""
      title={d.title} data-testid="view-tab-badge" data-badge={`${view.plugin}.${view.name}`}>{d.label}</span>
  )
}

/** 0.30: the open plugin view, in place of the form. */
export function PluginDocumentView({ view, ...props }: DocumentViewProps & { view: DocumentView & { plugin: string } }) {
  const C = view.component
  return (
    <section aria-label={view.title} className="mx-auto w-full max-w-6xl px-4 pt-6 pb-24 sm:px-8" data-testid="document-view">
      <PluginBoundary plugin={view.plugin} where={`the “${view.title}” view`}>
        <C {...props} />
      </PluginBoundary>
    </section>
  )
}

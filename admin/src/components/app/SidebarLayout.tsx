// 2026-11-23 (org-settings-shell): the left sidebar of an area page, shared by Server admin (screens/instance/AdminNav.tsx)
// and Organization settings (screens/organizations/OrgSettingsPage.tsx). From lg up: a full-height sidebar under the top
// bar with a heading (an icon, the area's name, a subtitle and the way back), grouped links with icons, and Collapse at
// the bottom (icons only with tooltips, remembered per area). Below lg the same links go into the navigation sheet
// (InstanceShell's `sheetNav`) and a one-line crumb above the page says where you are. InstanceShell's `sidebar` slot
// places the sidebar and the page beside it.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, PanelLeftClose, PanelLeftOpen, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { storage } from '@/lib/hooks'
import { cn } from '@/lib/utils'

export const sidebarLinkClass = (active: boolean) => cn('relative flex items-center rounded-md text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
  active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')

export interface SidebarSubItem { id: string; label: string; to: string; current: boolean; testId?: string }
export interface SidebarItem {
  id: string; label: string; icon: LucideIcon; to: string
  /** the item is highlighted (its page or one of its sub-pages is open) */ active: boolean
  /** aria-current: 'page' on the item's own page, 'true' while one of its sub-pages is open */ current?: 'page' | 'true'
  /** a native tooltip with more about the item (expanded sidebar) */ title?: string
  testId?: string
  /** a quiet status dot, with its text for screen readers */ dot?: { label: string; testId?: string }
  /** shown under the item while it is active (expanded sidebar only) */ subs?: SidebarSubItem[]
}
export interface SidebarGroup { id: string; label: string; items: SidebarItem[]; testId?: string; /** TES-881: the label for screen readers only (a level's tools, as in a project's sidebar) */ hideLabel?: boolean }

/** The grouped links. `collapsed`: icons only with tooltips (desktop sidebar); `onNavigate`: closes the sheet. */
export function SidebarNav({ label, groups, collapsed = false, onNavigate, testId }: { label: string; groups: SidebarGroup[]; collapsed?: boolean; onNavigate?: () => void; testId?: string }) {
  const item = (i: SidebarItem) => {
    const subs = i.active && !collapsed ? i.subs ?? [] : []
    const link = (
      <Link to={i.to} onClick={onNavigate} aria-current={i.current} title={collapsed ? undefined : i.title} data-testid={i.testId}
        className={cn(sidebarLinkClass(i.active), 'gap-2.5', collapsed ? 'size-8 justify-center' : 'min-h-8 w-full px-2.5 py-1.5')}>
        <i.icon className="size-4 shrink-0" />
        {/* TES-658: a long label ("Modules & plugins") wraps to a second line instead of being cut off; the sidebar keeps its width. */}
        <span className={collapsed ? 'sr-only' : 'line-clamp-2 min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]'}>{i.label}</span>
        {i.dot && <span className={cn('size-1.5 rounded-full bg-sky-500', collapsed && 'absolute top-1.5 right-1.5')} aria-hidden data-testid={i.dot.testId} />}
        {i.dot && <span className="sr-only">, {i.dot.label}</span>}
      </Link>
    )
    return (
      <li key={i.id}>
        {collapsed ? <Tooltip><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right">{i.label}</TooltipContent></Tooltip> : link}
        {subs.length > 0 && (
          <ul className="mt-0.5 ml-[1.15rem] flex flex-col gap-0.5 border-l pl-2" aria-label={i.label}>
            {subs.map((s) => (
              <li key={s.id}><Link to={s.to} onClick={onNavigate} aria-current={s.current ? 'page' : undefined} data-testid={s.testId}
                className={cn(sidebarLinkClass(s.current), 'min-h-7 w-full px-2.5 py-1 text-[13px]')}><span className="line-clamp-2 min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">{s.label}</span></Link></li>
            ))}
          </ul>
        )}
      </li>
    )
  }
  return (
    <nav aria-label={label} data-testid={testId} className={cn('flex flex-col overflow-x-hidden py-2', onNavigate ? 'flex-none' /* in the phone sheet, which scrolls itself */ : 'min-h-0 flex-1 overflow-y-auto', collapsed ? 'items-center gap-2 px-2' : 'gap-3 px-2.5')}>
      {groups.map((g, n) => collapsed
        ? <div key={g.id} role="group" aria-label={g.label} className={cn(n > 0 && 'border-t pt-2')}><ul className="flex flex-col items-center gap-0.5">{g.items.map(item)}</ul></div>
        : (
          <div key={g.id} className="flex flex-col gap-0.5" data-testid={g.testId}>
            <h2 className={cn('px-2.5 pt-1 pb-0.5 text-xs font-medium text-muted-foreground', g.hideLabel && 'sr-only')}>{g.label}</h2>
            <ul className="flex flex-col gap-0.5">{g.items.map(item)}</ul>
          </div>
        ))}
    </nav>
  )
}

export interface SidebarHeadingProps {
  icon: LucideIcon
  /** the area's name ("Server admin", "Organization settings") */ title: string
  /** one line under the name */ subtitle?: ReactNode
  /**
   * The thing the area belongs to (an organization's name). With it the order is: the way back, the area's name as a
   * small label, then this as the heading.
   */
  name?: string
  /** the collapsed icon's tooltip */ hint?: string
  /** the way back, under the subtitle */ back: { to: string; label: string; testId?: string }
  /** a small menu at the end of the back link's row (under the back arrow when collapsed) */ menu?: ReactNode
  collapsed?: boolean; onNavigate?: () => void; testId?: string
}

/** Where you are and the way back, at the top of the sidebar. */
export function SidebarHeading({ icon: Icon, title, subtitle, name, hint, back, menu, collapsed = false, onNavigate, testId }: SidebarHeadingProps) {
  const backLink = (width: string) => (
    <Link to={back.to} onClick={onNavigate} aria-label={`Back to ${back.label}`} title={`Back to ${back.label}`} className={cn(sidebarLinkClass(false), 'h-7 gap-2 px-2.5 text-[13px] font-normal', width)} data-testid={back.testId}>
      <ArrowLeft className="size-3.5 shrink-0" /><span className="min-w-0 truncate">{back.label}</span>
    </Link>
  )
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 border-b px-2 py-2" data-testid={testId}>
        <Tooltip><TooltipTrigger asChild><span className="flex size-8 items-center justify-center text-muted-foreground" tabIndex={0} aria-label={title}><Icon className="size-4" /></span></TooltipTrigger><TooltipContent side="right">{hint ?? title}</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><Link to={back.to} onClick={onNavigate} aria-label={`Back to ${back.label}`} className={cn(sidebarLinkClass(false), 'size-8 justify-center')}><ArrowLeft className="size-4" /></Link></TooltipTrigger><TooltipContent side="right">Back to {back.label}</TooltipContent></Tooltip>
        {menu}
      </div>
    )
  }
  if (name) {
    return (
      <div className="space-y-2.5 border-b px-2.5 py-3" data-testid={testId}>
        {backLink('w-full')}
        <div className="space-y-0.5 px-2.5">
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><Icon className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 truncate">{title}</span></p>
          <p className="truncate text-sm font-semibold" title={name} data-testid={testId && `${testId}-name`}>{name}</p>
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-1.5 border-b px-2.5 py-3" data-testid={testId}>
      {/* No right padding: a longer name ("Organization settings") uses the width up to the sidebar's edge. */}
      <p className="flex min-w-0 items-center gap-2 pl-2.5 text-sm font-semibold" title={title}><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 truncate">{title}</span></p>
      {subtitle && <div className="px-2.5 text-xs text-muted-foreground">{subtitle}</div>}
      {menu ? <div className="flex items-center gap-1">{backLink('min-w-0 flex-1')}<div className="shrink-0">{menu}</div></div> : backLink('w-full')}
    </div>
  )
}

/** Below lg (no sidebar): the area's name and the way back, above the page. */
export function SidebarCrumb({ icon: Icon, title, subtitle, back, actions, testId }: { icon: LucideIcon; title: string; subtitle?: ReactNode; back: { to: string; label: string }; actions?: ReactNode; testId?: string }) {
  return (
    <div className="-mt-2 space-y-1 lg:hidden" data-testid={testId}>
      <div className="flex min-w-0 items-center justify-between gap-3 text-sm">
        <span className="flex shrink-0 items-center gap-1.5 font-medium text-muted-foreground"><Icon className="size-4" aria-hidden />{title}</span>
        <span className="flex min-w-0 items-center gap-1">
          <Link to={back.to} aria-label={`Back to ${back.label}`} className="flex min-w-0 items-center gap-1 rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"><ArrowLeft className="size-3.5 shrink-0" /><span className="truncate">{back.label}</span></Link>
          {actions}
        </span>
      </div>
      {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
    </div>
  )
}

/**
 * The desktop sidebar (lg and up): `heading` on top, `children` (the links) in the middle, Collapse at the bottom.
 * Collapsing shows icons only and is remembered under `storageKey`. Phones and tablets get the links in the sheet.
 */
export function CollapsibleSidebar({ storageKey, heading, children, footer, testId }: { storageKey: string; heading: (collapsed: boolean) => ReactNode; children: (collapsed: boolean) => ReactNode
  /**
   * TES-881: the bottom row's link (an organization's Settings, as a project's Settings sits at the bottom of its
   * sidebar), with the collapse button beside it as an icon.
   */
  footer?: (collapsed: boolean) => ReactNode
  testId?: string }) {
  const [collapsed, setCollapsed] = useState(() => storage.get<boolean>(storageKey, false))
  const toggle = () => setCollapsed((c) => { storage.set(storageKey, !c); return !c })
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar'
  return (
    <aside className={cn('sticky top-12 hidden h-[calc(var(--app-h)-3rem)] shrink-0 flex-col border-r bg-background transition-[width] duration-150 lg:flex', collapsed ? 'w-12' : 'w-52')}
      data-collapsed={collapsed || undefined} data-testid={testId}>
      {heading(collapsed)}
      {children(collapsed)}
      {footer ? (
        <div className={cn('border-t py-2', collapsed ? 'flex flex-col items-center gap-0.5 px-2' : 'flex items-center gap-1 px-2.5')}>
          <div className={collapsed ? undefined : 'min-w-0 flex-1'}>{footer(collapsed)}</div>
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" onClick={toggle} aria-label={label} aria-expanded={!collapsed}>
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </Button>
          </TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>
        </div>
      ) : (
        <div className={cn('border-t p-2', collapsed ? 'flex justify-center' : 'px-2.5')}>
          <Button variant="ghost" size="sm" onClick={toggle} aria-label={label} title={label}
            aria-expanded={!collapsed} className={cn('h-8 text-muted-foreground', collapsed ? 'w-8 px-0' : 'w-full justify-start gap-2.5 px-2.5 font-normal')}>
            {collapsed ? <PanelLeftOpen className="size-4" /> : <><PanelLeftClose className="size-4" />Collapse</>}
          </Button>
        </div>
      )}
    </aside>
  )
}

/** TES-881: one link of a sidebar's bottom row (an organization's Settings), icon only with a tooltip when collapsed. */
export function SidebarFooterLink({ item, collapsed, onNavigate }: { item: SidebarItem; collapsed: boolean; onNavigate?: () => void }) {
  const link = (
    <Link to={item.to} onClick={onNavigate} aria-current={item.current} data-testid={item.testId}
      className={cn(sidebarLinkClass(item.active), 'gap-2.5', collapsed ? 'size-8 justify-center' : 'h-8 w-full px-2.5')}>
      <item.icon className="size-4 shrink-0" /><span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{item.label}</span>
    </Link>
  )
  return collapsed ? <Tooltip><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right">{item.label}</TooltipContent></Tooltip> : link
}

/**
 * TES-881: the top of a level's sidebar: the level's mark and name, a link to its home (an organization's Dashboard),
 * with what the level is as a small line under the name. Like a project's sidebar header (ProjectLayout SidebarBrand).
 */
export function SidebarScopeHeading({ mark, name, kind, to, collapsed = false, onNavigate, testId }: {
  mark: ReactNode; name: string; /** "Organization" */ kind: string; to: string; collapsed?: boolean; onNavigate?: () => void; testId?: string
}) {
  const link = (
    <Link to={to} onClick={onNavigate} aria-label={`${name}: ${kind.toLowerCase()} dashboard`} data-testid={testId}
      className={cn('flex h-12 shrink-0 items-center gap-2 border-b outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset', collapsed ? 'justify-center px-2' : 'px-3')}>
      <span className="flex size-7 shrink-0 items-center justify-center">{mark}</span>
      {!collapsed && <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-sm font-semibold" title={name} data-testid={testId && `${testId}-name`}>{name}</span><span className="block truncate text-xs text-muted-foreground">{kind}</span></span>}
    </Link>
  )
  return collapsed ? <Tooltip><TooltipTrigger asChild>{link}</TooltipTrigger><TooltipContent side="right">{name}</TooltipContent></Tooltip> : link
}

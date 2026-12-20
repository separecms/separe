// TES-779, TES-822: the tools of the project sidebar, in every look. Dashboard, the tools of the person's role
// (lib/nav-rules.ts roleDefaults), their pins (up to 7: documents, views, Structure places, tools), then More: every
// other tool, searchable, grouped by section, each with a pin button; Settings stays at the bottom (ProjectLayout).
// Nothing is removed: every tool is in More and in ⌘K.
// TES-880: a tool opened from More shows as a temporary row above More while it is open (highlighted, with a pin button
// to keep it), so the sidebar always says where you are; it goes away when you leave the tool.
import { useMemo, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { ArrowDown, ArrowUp, FileText, Folder, MoreHorizontal, Pin as PinIcon, PinOff, Table2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { NAV_SECTIONS, type NavSectionId } from '@/lib/nav-sections'
import { PIN_LIMIT, pinPath, pinTarget, pinnedTool, roleDefaults, type Pin } from '@/lib/nav-rules'
import { pinOf, usePinActions, usePins } from '@/lib/pins'
import { matchScore } from '@/lib/palette'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { modKey } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/app/SearchField'

/** A sidebar entry as ProjectLayout builds it: a built-in tool (with its section) or a plugin's tool. */
export interface NavToolEntry {
  key: string; href: string; label: string; icon: ComponentType<{ className?: string }>; active: boolean; badge: number
  section?: unknown
  /** A count a person does not act on (every tool but the Inbox): a quiet number in the Calm style, a pill in Classic (CSS, data-quiet-count). */
  quiet?: boolean
  /** Words the More search also matches (the tool's hint). */
  hint?: string
}

const KIND_ICON = { doc: FileText, view: Table2, place: Folder } as const
const sectionOf = (e: NavToolEntry): NavSectionId => (NAV_SECTIONS.some((s) => s.id === e.section) ? (e.section as NavSectionId) : 'developer')
/** The words after a count in More ("16 new", "4 unread"). */
const COUNT_WORD: Record<string, string> = { submissions: 'new', discussions: 'unread', tasks: 'waiting' }

export function ProjectNavTools({ collapsed, dashboard, tools, renderItem, onNavigate }: {
  collapsed: boolean
  dashboard: NavToolEntry
  /** Every tool the person may open (built-in in sidebar order, then plugins), with its count. */
  tools: NavToolEntry[]
  /** One sidebar row (an `li`); `extra` goes inside it, after the link. */
  renderItem: (e: NavToolEntry, extra?: ReactNode) => ReactNode
  onNavigate?: () => void
}) {
  const p = useProject()
  const loc = useLocation()
  const pinsQ = usePins(p.pid, true)
  const pins = pinsQ.data ?? []
  const actions = usePinActions(p)
  const keep = roleDefaults({ admin: p.perms.has('admin'), can: p.can })
  const byKey = new Map(tools.map((t) => [t.key, t]))
  const kept = keep.map((k) => byKey.get(k)).filter((x): x is NavToolEntry => !!x).map((t) => ({ ...t, quiet: t.key !== 'inbox' }))
  const hidden = tools.filter((t) => !keep.includes(t.key))

  // A pin opens where its target lives; a tool pin is the tool's entry (unavailable when the tool is not open to you).
  const base = `/p/${p.pid}/${p.ds}`
  const pinned = pins.map((x) => {
    const tool = pinnedTool(x.target)
    const entry = tool ? byKey.get(tool) ?? byKey.get(p.to('plugins', ...tool.split('/'))) : undefined
    const path = pinPath(x.target)
    const href = entry?.href ?? (path ? `${base}/${path.segs.map(encodeURIComponent).join('/')}${path.search}` : '')
    const available = x.available && !!href && (!tool || !!entry)
    const icon = entry?.icon ?? (x.kind === 'tool' ? PinIcon : KIND_ICON[x.kind])
    const active = !!href && !entry && (loc.pathname + loc.search === href || (x.kind !== 'view' && loc.pathname.startsWith(href.split('?')[0] + '/')))
    return { pin: x, available, entry: { key: `pin:${x.id}`, href, label: entry && !x.label.includes('/') ? x.label === tool ? entry.label : x.label : x.label, icon, active: entry ? entry.active : active, badge: entry?.badge ?? 0, quiet: entry?.key !== 'inbox' } as NavToolEntry }
  })
  const shownPins = pinned.filter((x) => x.available)
  // TES-880: the open tool when the sidebar has no row for it (it is in More and not pinned).
  const open = hidden.find((t) => t.active && !shownPins.some((x) => x.entry.active))
  const list = (entries: ReactNode[], label?: string) => <ul className={cn('flex flex-col gap-0.5', collapsed && 'items-center')} aria-label={label}>{entries}</ul>

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto py-2', collapsed ? 'items-center px-2' : 'px-2.5')} data-testid="nav-tools">
      {list([dashboard, ...kept].map((e) => renderItem(e)), 'Tools')}
      {shownPins.length > 0 && (
        <div className="mt-3.5" role="group" aria-label="Pinned" data-testid="nav-pinned">
          {!collapsed && <div className="flex h-6 items-center px-2.5 text-[11.5px] font-medium text-muted-foreground">Pinned</div>}
          {list(shownPins.map(({ pin, entry }, i) => renderItem(entry, collapsed ? undefined : (
            <PinMenu pin={pin} first={i === 0} last={i === shownPins.length - 1} onUnpin={() => actions.unpin.mutate({ id: pin.id, label: entry.label })}
              onMove={(d) => actions.move.mutate({ id: pin.id, position: Math.max(0, pin.position + d) })} />
          ))))}
        </div>
      )}
      <div className={cn('mt-3.5', collapsed && 'flex flex-col items-center gap-0.5')}>
        {open && (
          <div data-testid="nav-open-tool" data-temporary="" className={collapsed ? undefined : 'mb-0.5'}>
            {list([renderItem({ ...open, quiet: open.key !== 'inbox' }, collapsed ? undefined : (
              <Button variant="ghost" size="icon-xs" aria-label={`Pin ${open.label} to the sidebar`} title={pins.length >= PIN_LIMIT ? `${PIN_LIMIT} pins at most: unpin one first` : 'Pin to the sidebar'}
                disabled={pins.length >= PIN_LIMIT} data-testid="nav-open-tool-pin" onClick={() => actions.pin.mutate({ target: pinTarget.tool(toolId(open, p.to)), label: open.label })}
                className="absolute top-1/2 right-1 size-6 -translate-y-1/2 text-accent-foreground/70 opacity-0 group-hover/pin:opacity-100 focus-visible:opacity-100"><PinIcon className="size-3.5" /></Button>
            ))], 'Open from More')}
          </div>
        )}
        <MoreTools collapsed={collapsed} tools={hidden} current={!open} pins={pins} unavailable={pinned.filter((x) => !x.available).map((x) => x.pin)} onNavigate={onNavigate}
          onPin={(t) => actions.pin.mutate({ target: pinTarget.tool(toolId(t, p.to)), label: t.label })}
          onUnpin={(x) => actions.unpin.mutate({ id: x.id, label: x.label })} pinTargetOf={(t) => pinTarget.tool(toolId(t, p.to))} />
      </div>
    </div>
  )
}

/** A tool's id for a pin: a built-in tool's key, or "<plugin>/<tool>" from a plugin tool's path. */
function toolId(t: NavToolEntry, to: (...segs: string[]) => string) {
  const plugins = to('plugins') + '/'
  return t.href.startsWith(plugins) ? t.href.slice(plugins.length).split('/').map(decodeURIComponent).join('/') : t.key
}

/** The ⋯ of a pinned row: move it up or down, or unpin it (shown on hover and focus). */
function PinMenu({ pin, first, last, onUnpin, onMove }: { pin: Pin; first: boolean; last: boolean; onUnpin: () => void; onMove: (d: -1 | 1) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Options for the pin ${pin.label}`} data-testid="pin-menu"
          className="absolute top-1/2 right-1 size-6 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/pin:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100">
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="right" className="w-44">
        <DropdownMenuItem disabled={first} onSelect={() => onMove(-1)}><ArrowUp />Move up</DropdownMenuItem>
        <DropdownMenuItem disabled={last} onSelect={() => onMove(1)}><ArrowDown />Move down</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onUnpin} data-testid="pin-unpin"><PinOff />Unpin</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * More: the tools the role's sidebar leaves out, grouped by section, with a search (the palette's matcher). Each row
 * opens its tool; its pin button keeps it in the sidebar. Counts are quiet numbers. Pins whose target is gone are
 * listed at the end, to remove.
 */
function MoreTools({ collapsed, tools, current = true, pins, unavailable, onPin, onUnpin, pinTargetOf, onNavigate }: {
  collapsed: boolean; tools: NavToolEntry[]
  /** More is the current entry while one of its tools is open, unless that tool has its own (temporary) row. */ current?: boolean; pins: Pin[]; unavailable: Pin[]
  onPin: (t: NavToolEntry) => void; onUnpin: (x: Pin) => void; pinTargetOf: (t: NavToolEntry) => string; onNavigate?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const full = pins.length >= PIN_LIMIT
  const shown = useMemo(() => (q.trim() ? tools.filter((t) => matchScore(q.trim(), t.label, t.hint ?? '') > 0) : tools), [tools, q])
  const groups = NAV_SECTIONS.map((s) => ({ s, items: shown.filter((t) => sectionOf(t) === s.id) })).filter((g) => g.items.length)
  const active = current && tools.some((t) => t.active)
  // Arrow keys move between the rows' links; from the search field, Down enters the list.
  const onKeys = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const links = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-more-link]') ?? [])]
    if (!links.length) return
    e.preventDefault()
    const i = links.indexOf(document.activeElement as HTMLElement)
    links[Math.max(0, Math.min(links.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))].focus()
  }
  const trigger = (
    <button type="button" data-nav="more" data-testid="nav-more" aria-current={active ? 'page' : undefined}
      className={cn('relative flex h-8 items-center gap-2.5 rounded-md text-sm font-medium text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent/60',
        collapsed ? 'w-8 justify-center' : 'w-full px-2.5', active && 'bg-accent text-accent-foreground')}>
      <MoreHorizontal className="size-4 shrink-0" /><span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 truncate text-left'}>More</span>
    </button>
  )
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }}>
      {collapsed
        ? <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>{trigger}</PopoverTrigger></TooltipTrigger><TooltipContent side="right">More tools</TooltipContent></Tooltip>
        : <PopoverTrigger asChild>{trigger}</PopoverTrigger>}
      <PopoverContent side="right" align="start" alignOffset={-6} sideOffset={8} collisionPadding={8} className="w-72 p-1.5" aria-label="More tools" data-testid="nav-more-popover" onKeyDown={onKeys}>
        <SearchField autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a tool" aria-label="Find a tool" inputClassName="h-8 text-sm" data-testid="nav-more-search" className="mb-1" />
        <div ref={listRef} className="max-h-[min(28rem,calc(100svh-8rem))] overflow-y-auto">
          {groups.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No tool matches “{q.trim()}”.</p>}
          {groups.map(({ s, items }) => (
            <div key={s.id} role="group" aria-label={s.label}>
              <div className="px-2 pt-2 pb-0.5 text-[11.5px] font-medium text-muted-foreground">{s.label}</div>
              <ul>
                {items.map((t) => {
                  const target = pinTargetOf(t)
                  const pin = pinOf(pins, target)
                  const Icon = t.icon
                  return (
                    <li key={t.key} className="group/row flex items-center gap-1 rounded-md hover:bg-accent/60 focus-within:bg-accent/60">
                      <Link to={t.href} data-more-link="" data-testid={`more-${t.key}`} onClick={() => { setOpen(false); onNavigate?.() }} aria-current={t.active ? 'page' : undefined}
                        className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                        <Icon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="truncate">{t.label}</span>
                        {t.badge > 0 && <span className="text-xs text-muted-foreground tabular-nums">{t.badge > 99 ? '99+' : t.badge} {COUNT_WORD[t.key] ?? ''}</span>}
                      </Link>
                      <Button variant="ghost" size="icon-xs" className={cn('mr-1 size-7 text-muted-foreground', !pin && 'opacity-60 group-hover/row:opacity-100 focus-visible:opacity-100')}
                        aria-pressed={!!pin} aria-label={pin ? `Unpin ${t.label}` : `Pin ${t.label} to the sidebar`} title={!pin && full ? `${PIN_LIMIT} pins at most: unpin one first` : pin ? 'Unpin' : 'Pin to the sidebar'}
                        disabled={!pin && full} data-testid={`more-pin-${t.key}`} onClick={() => (pin ? onUnpin(pin) : onPin(t))}>
                        {pin ? <PinOff className="size-3.5" /> : <PinIcon className="size-3.5" />}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          {unavailable.length > 0 && (
            <div role="group" aria-label="Unavailable pins">
              <div className="px-2 pt-2 pb-0.5 text-[11.5px] font-medium text-muted-foreground">Unavailable pins</div>
              <ul>{unavailable.map((x) => (
                <li key={x.id} className="flex h-8 items-center gap-2 px-2 text-sm text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate" title="Deleted, or you can no longer open it">{x.label}</span>
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => onUnpin(x)}>Remove</Button>
                </li>
              ))}</ul>
            </div>
          )}
        </div>
        <p className="mt-1 border-t px-2 pt-2 pb-1 text-xs text-muted-foreground">Pin a tool to keep it in the sidebar ({pins.length} of {PIN_LIMIT}). Everything is also in {modKey}K.</p>
      </PopoverContent>
    </Popover>
  )
}

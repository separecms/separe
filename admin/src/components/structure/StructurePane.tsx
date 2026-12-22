// A structure list pane: items with icons, live badges, section labels, dividers; roving keyboard navigation.
import { Fragment, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronRight, ExternalLink, MoreHorizontal, SlidersHorizontal, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CountPill, type CountTone } from '@/components/app/CountPill'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActionItems } from '@/components/app/ActionItems'
import { useProject } from '@/lib/project'
import { usePinAction, usePinTopAction } from '@/lib/pins' // TES-779, TES-883
import { PrivateIcon } from '@/components/app/Private'
import { TypeLockIcon } from '@/components/app/TypeLock' // TES-684
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState } from '@/components/app/common'
import { PaneHeader } from './PaneFrame' // TES-415; TES-701: the header shared with Media's pane
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/urls'
import type { ResolvedBadge, ResolvedItem } from './api'
import { FileTextIcon, FolderIcon, ListFilterIcon, PuzzleIcon, SettingsIcon, structureIcon } from './icons'

/** The tones of a Structure badge (its schema names) as the tones of the shared pill. */
const TONE: Record<string, CountTone> = { default: 'muted', accent: 'primary', success: 'ok', warning: 'warn', danger: 'bad' }

export function CountBadge({ badge, className }: { badge: ResolvedBadge; className?: string }) {
  // Accent/danger counters only draw attention when there is something to look at.
  const tone = badge.count === 0 && (badge.tone === 'accent' || badge.tone === 'danger') ? 'default' : badge.tone
  return <CountPill count={badge.count} tone={TONE[tone] ?? 'muted'} className={className} aria-label={`${badge.count} items`} />
}

export function itemIcon(item: Pick<ResolvedItem, 'icon' | 'kind' | 'opens' | 'type'>, typeIcon?: (type: string) => any) {
  const fallback = item.kind === 'group' || item.kind === 'dynamic' ? FolderIcon
    : item.kind === 'list' ? ListFilterIcon
    : item.kind === 'link' ? ExternalLink
    : item.kind === 'tool' ? PuzzleIcon
    : item.type && typeIcon ? typeIcon(item.type)
    : item.kind === 'document' ? SettingsIcon : FileTextIcon
  return structureIcon(item.icon, fallback)
}

/** Move focus between rows (↑/↓/Home/End), into the next pane (→) and back to the parent pane (←). */
export function onPaneKeyDown(e: KeyboardEvent<HTMLElement>) {
  const el = e.target as HTMLElement
  if (!el.matches('[data-desk-item]')) return
  const pane = el.closest('[data-pane-index]') as HTMLElement | null
  const items = [...(e.currentTarget.querySelectorAll<HTMLElement>('[data-desk-item]'))]
  const i = items.indexOf(el)
  const focusPane = (idx: number, which: 'selected' | 'first') => {
    const target = document.querySelector<HTMLElement>(`[data-pane-index="${idx}"]`)
    if (!target) return false
    const next = (which === 'selected' && target.querySelector<HTMLElement>('[data-desk-item][aria-current]')) || target.querySelector<HTMLElement>('[data-desk-item]')
    next?.focus()
    return !!next
  }
  const idx = Number(pane?.dataset.paneIndex ?? -1)
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); items[Math.min(i + 1, items.length - 1)]?.focus(); break
    case 'ArrowUp': e.preventDefault(); items[Math.max(i - 1, 0)]?.focus(); break
    case 'Home': e.preventDefault(); items[0]?.focus(); break
    case 'End': e.preventDefault(); items[items.length - 1]?.focus(); break
    case 'ArrowRight':
      if (el.getAttribute('aria-current') && focusPane(idx + 1, 'first')) e.preventDefault()
      else if (el.dataset.opens === 'list' || el.dataset.opens === 'documents' || el.dataset.opens === 'document') { e.preventDefault(); el.click() }
      break
    case 'ArrowLeft': if (idx > 0) { e.preventDefault(); focusPane(idx - 1, 'selected') } break
  }
}

/** TES-779: a Structure item's ⋯: Pin to the sidebar, or Unpin; for a project admin also the top of Content for everyone (TES-883). Shown on hover and focus, over the row's end. */
function ItemMenu({ target, label, topType }: { target: string; label: string; /** The type this item can pin to the top of Content. */ topType?: string }) {
  const p = useProject()
  const pin = usePinAction(p, 'place.pin', target, label)
  const top = usePinTopAction(p, topType)
  if (!pin) return null
  const action = { ...pin, label: pin.label ? pin.label.replace('this place', 'from the sidebar') : 'Pin to the sidebar' }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${label || 'the item'}`} data-testid="structure-item-menu"
          className="absolute top-1/2 right-1 size-6 -translate-y-1/2 bg-accent text-muted-foreground opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100">
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="right" className="w-64"><ActionItems actions={top ? [action, top] : [action]} /></DropdownMenuContent>
    </DropdownMenu>
  )
}

export function StructurePane({ title, icon, items, selectedId, focused, hrefFor, backHref, editHref, typeIcon, problems = 0, actions, pinFor, topTypeOf }: {
  title: string
  icon?: string
  items: ResolvedItem[]
  /** Id of the item open in the next pane. */
  selectedId?: string
  /** True when nothing is open to the right (the selection is the user's current focus). */
  focused: boolean
  hrefFor: (item: ResolvedItem) => string
  backHref?: string
  editHref?: string
  typeIcon?: (type: string) => any
  /** TES-343 (admins, root pane): Structure items skipped because they are broken; a warning row links to Settings › Structure. */
  problems?: number
  /** TT: extra header buttons (the root pane's Import). */
  actions?: ReactNode
  /** TES-779: an item's pin target; each row gets a ⋯ with Pin to the sidebar. */
  pinFor?: (item: ResolvedItem) => string | null
  /** TES-883: the type an item can pin to (or unpin from) the top of Content for everyone. */
  topTypeOf?: (item: ResolvedItem) => string | undefined
}) {
  const HeaderIcon = icon ? structureIcon(icon, FolderIcon) : null
  return (
    <div className="flex h-full min-w-0 flex-col">
      <PaneHeader title={title} icon={HeaderIcon} backHref={backHref}>
        {actions}
        {editHref && (
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" asChild aria-label="Structure settings"><Link to={editHref}><SlidersHorizontal /></Link></Button>
          </TooltipTrigger><TooltipContent>Structure settings</TooltipContent></Tooltip>
        )}
      </PaneHeader>
      <nav aria-label={title} className="min-h-0 flex-1 overflow-y-auto p-1.5" onKeyDown={onPaneKeyDown}>
        {items.length === 0 && <EmptyState className="py-10" icon={FolderIcon} title="Nothing here">This list has no items you can see.</EmptyState>}
        {problems > 0 && editHref && (
          <Link to={editHref} data-testid="structure-skipped" className="mb-1 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 outline-none hover:bg-amber-500/15 focus-visible:ring-2 focus-visible:ring-ring/50 dark:text-amber-300">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{problems} Structure item{problems === 1 ? '' : 's'} skipped because of problems. Only admins see this. <span className="underline underline-offset-2">Fix in Settings</span></span>
          </Link>
        )}
        {items.map((item, i) => {
          const prev = items[i - 1]
          const section = item.section && item.section !== prev?.section ? item.section : null
          if (item.kind === 'divider') {
            return (
              <div key={`d${i}`} role="separator" className="mx-2 my-1.5">
                {item.title ? <div className="pt-2 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{item.title}</div> : <div className="h-px bg-border" />}
              </div>
            )
          }
          const Icon = itemIcon(item, typeIcon)
          const selected = selectedId === item.id
          const cls = cn('group flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            selected ? (focused ? 'bg-accent font-medium text-foreground' : 'bg-accent/60 text-foreground') : 'text-foreground/80 hover:bg-accent/60 hover:text-foreground')
          const body = <>
            <Icon className={cn('size-4 shrink-0', selected ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground')} />
            <span className="min-w-0 truncate text-left">{item.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
            {item.private && <PrivateIcon inline />}
            {item.type && (item.opens === 'documents' || item.opens === 'document') && <TypeLockIcon type={item.type} inline />}
            <span className="flex-1" />
            {item.badge && <CountBadge badge={item.badge} />}
            {item.opens === 'link' ? <ExternalLink className="size-3.5 shrink-0 opacity-40" />
              : item.opens === 'list' || item.opens === 'documents' ? <ChevronRight className={cn('size-3.5 shrink-0 transition-opacity', selected ? 'opacity-70' : 'opacity-30 group-hover:opacity-60')} /> : null}
          </>
          const row = item.opens === 'link'
            ? <a href={safeHref(item.url)} target="_blank" rel="noreferrer" className={cls} data-desk-item="" data-opens="link">{body}</a>
            : <Link to={hrefFor(item)} className={cls} aria-current={selected ? 'page' : undefined} data-desk-item="" data-opens={item.opens ?? ''}
                data-prefetch={item.type && item.opens === 'documents' ? `type:${item.type}` : undefined /* TES-787: the type's views, read on hover or focus */}>{body}</Link>
          const shown = item.description ? <Tooltip><TooltipTrigger asChild>{row}</TooltipTrigger><TooltipContent side="right">{item.description}</TooltipContent></Tooltip> : row
          const target = pinFor?.(item)
          return (
            <Fragment key={item.id || i}>
              {section && <div className="px-2 pt-3 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{section}</div>}
              {target ? <div className="group/item relative">{shown}<ItemMenu target={target} label={item.title} topType={topTypeOf?.(item)} /></div> : shown}
            </Fragment>
          )
        })}
      </nav>
    </div>
  )
}

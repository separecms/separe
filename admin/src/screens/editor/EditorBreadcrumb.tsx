// TES-161, TES-350: the editor header's title block. The document title has a line of its own, so it gets the whole
// width of the block; the trail (Content › … › parent) sits above it in small type and yields first: it sizes to its
// own width (container queries, since the editor is one desk column among several), the earlier crumbs drop into the
// "…" menu, and the parent (the document type in Presentation) stays and truncates. Every crumb has a tooltip.
// `after` (plugin badges) sits at the end of the trail line, so the title keeps its whole line; without a trail it
// follows the title.
// TES-793: a crumb whose structure pane is folded into the breadcrumb shows that pane instead of leaving the editor
// (StructureCrumb; the desk's DeskStructureCtx says which crumbs fold). TES-803: the crumb of the list beside the
// document opens that list wide. A back button left of the block goes one level up; a wide trail shows every crumb.
import { Fragment, useContext, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, Maximize2 } from 'lucide-react'
import { Breadcrumb, BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { DeskEditorCtx, useStructureCrumbs } from '@/components/structure/paneControls'

export interface EditorCrumb { title: string; href: string; icon?: ComponentType<{ className?: string }> | null }

// Visibility by trail width: below 20rem "… › parent", from 20rem "first › … › parent", from 32rem every crumb (up to
// four before the parent; a deeper trail keeps "first › … › parent").
const NARROW = '@xs:hidden', WIDE = 'hidden @xs:inline-flex @lg:hidden', FULL = 'hidden @lg:inline-flex'

/** TES-793: a crumb whose pane is folded: a button that shows the pane (and hides it again). */
export function StructureCrumb({ title, href, icon: Icon, open, onToggle, className }: { title: string; href: string; icon?: ComponentType<{ className?: string }> | null; open: boolean; onToggle: () => void; className?: string }) {
  return (
    <Tooltip><TooltipTrigger asChild>
      <button type="button" onClick={onToggle} aria-expanded={open} data-structure-crumb={href} data-testid="structure-crumb"
        className={cn('flex min-w-0 max-w-48 items-center gap-1 rounded-sm transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', open && 'text-foreground', className)}>
        {Icon && <Icon className="size-3 shrink-0" />}<span className="truncate">{title}</span>
      </button>
    </TooltipTrigger><TooltipContent>{open ? `Hide ${title}` : `Show ${title} beside the list`}</TooltipContent></Tooltip>
  )
}

function CrumbLink({ c, className }: { c: EditorCrumb; className?: string }) {
  const Icon = c.icon
  const structure = useStructureCrumbs()
  const fold = structure?.crumb(c.href)
  if (fold) return <BreadcrumbItem className={cn('min-w-0', className)}><StructureCrumb title={c.title} href={c.href} icon={Icon} open={fold.open} onToggle={fold.toggle} /></BreadcrumbItem>
  // TES-803: the crumb of the list beside the document opens the list wide (the expand icon shows on hover and focus).
  const wide = structure?.wide(c.href)
  if (wide) return (
    <BreadcrumbItem className={cn('min-w-0', className)}>
      <Tooltip><TooltipTrigger asChild>
        <BreadcrumbLink asChild><Link to={wide} className="group/wide flex min-w-0 max-w-48 items-center gap-1 rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="list-wide-crumb">
          {Icon && <Icon className="size-3 shrink-0" />}<span className="truncate">{c.title}</span><span className="sr-only">, open full width</span>
          <Maximize2 aria-hidden className="size-3 shrink-0 opacity-0 transition-opacity group-hover/wide:opacity-100 group-focus-visible/wide:opacity-100" />
        </Link></BreadcrumbLink>
      </TooltipTrigger><TooltipContent>Open {c.title} full width</TooltipContent></Tooltip>
    </BreadcrumbItem>
  )
  return (
    <BreadcrumbItem className={cn('min-w-0', className)}>
      <Tooltip><TooltipTrigger asChild>
        <BreadcrumbLink asChild><Link to={c.href} className="flex min-w-0 max-w-48 items-center gap-1">{Icon && <Icon className="size-3 shrink-0" />}<span className="truncate">{c.title}</span></Link></BreadcrumbLink>
      </TooltipTrigger><TooltipContent>{c.title}</TooltipContent></Tooltip>
    </BreadcrumbItem>
  )
}

function CrumbMenu({ items, className }: { items: EditorCrumb[]; className?: string }) {
  const structure = useStructureCrumbs()
  if (!items.length) return null
  return (
    <BreadcrumbItem className={cn('shrink-0', className)}>
      <DropdownMenu>
        <Tooltip><TooltipTrigger asChild>
          <DropdownMenuTrigger className="flex items-center rounded-sm transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`Show ${items.length} more level${items.length === 1 ? '' : 's'}`}>
            <BreadcrumbEllipsis className="size-4" />
          </DropdownMenuTrigger>
        </TooltipTrigger><TooltipContent>{items.map((c) => c.title).join(' › ')}</TooltipContent></Tooltip>
        <DropdownMenuContent align="start" className="max-w-72">
          {items.map((c, i) => { const Icon = c.icon; const fold = structure?.crumb(c.href); return fold ? (
            <DropdownMenuItem key={c.href} onSelect={fold.toggle} style={{ paddingLeft: `${0.5 + i * 0.75}rem` }}>{Icon && <Icon />}<span className="truncate">{fold.open ? `Hide ${c.title}` : c.title}</span></DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={c.href} asChild>
              <Link to={c.href} style={{ paddingLeft: `${0.5 + i * 0.75}rem` }}>{Icon && <Icon />}<span className="truncate">{c.title}</span></Link>
            </DropdownMenuItem>
          ) })}
        </DropdownMenuContent>
      </DropdownMenu>
    </BreadcrumbItem>
  )
}

/**
 * `page` is the open document's title; without one (singletons) the last crumb is the title. 0.30: `after` (plugin
 * badges) sits at the end of the trail line, right-aligned, so badges never take width from the title.
 */
export function EditorBreadcrumb({ crumbs, page, after, className }: { crumbs: EditorCrumb[]; page?: ReactNode; after?: ReactNode; className?: string }) {
  const trail = page === undefined ? crumbs.slice(0, -1) : crumbs
  const title = page === undefined ? crumbs.at(-1)?.title : page
  const parent = trail.at(-1)
  const before = trail.slice(0, -1)
  const sep = (show?: string) => <BreadcrumbSeparator className={cn('shrink-0 [&>svg]:size-3', show)} />
  const all = before.length <= 4
  // One level up: the parent, or, while the parent's list is open beside the document, the level above that list.
  const structure = useStructureCrumbs()
  const up = parent && structure?.wide(parent.href) ? before.at(-1) : parent
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      {up && <BackButton to={up} />}
    <div className="flex min-w-0 flex-1 flex-col justify-center" data-testid="editor-title-block">
      {parent && (
        <div className="flex min-w-0 items-center gap-2">
        <Breadcrumb className="@container min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap gap-1 overflow-hidden text-xs leading-4 sm:gap-1.5">
            {before.length > 0 && <Fragment>
              <CrumbMenu items={before} className={NARROW} />{sep(NARROW)}
              <CrumbLink c={before[0]} className={cn('shrink-[4]', all ? WIDE : 'hidden @xs:inline-flex')} />{sep(all ? WIDE : 'hidden @xs:inline-flex')}
              {before.length > 1 && <><CrumbMenu items={before.slice(1)} className={all ? WIDE : 'hidden @xs:inline-flex'} />{sep(all ? WIDE : 'hidden @xs:inline-flex')}</>}
              {all && before.map((c) => <Fragment key={c.href}><CrumbLink c={c} className={cn('shrink-[4]', FULL)} />{sep(FULL)}</Fragment>)}
            </Fragment>}
            <CrumbLink c={parent} className="shrink" />
          </BreadcrumbList>
        </Breadcrumb>
        </div>
      )}
      <div className="flex min-w-0 items-center gap-1.5">
        <Tooltip><TooltipTrigger asChild>
          <span className="min-w-0 truncate text-sm leading-5 font-medium" data-testid="editor-title">{title}</span>
        </TooltipTrigger><TooltipContent className="max-w-80">{title}</TooltipContent></Tooltip>
        {/* Badges (Private, plugin badges) sit on the title's line, centred with it. */}
        {after && <div className="flex shrink-0 items-center gap-1" data-testid="editor-badges">{after}</div>}
      </div>
    </div>
    </div>
  )
}

/** One level up from the document (the parent's list, or the level above the list open beside it), as its tooltip says. From 1024 px: below that the header's own Back to list does it. */
function BackButton({ to }: { to: EditorCrumb }) {
  // The desk's own Back to (a list that does not fit beside the editor) is the one arrow then.
  const desk = useContext(DeskEditorCtx)
  if (desk?.lead || (desk?.previous && !desk.previous.show)) return null
  return (
    <Tooltip><TooltipTrigger asChild>
      <Link to={to.href} aria-label={`Back to ${to.title}`} data-testid="editor-back"
        className="hidden size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground lg:flex transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ArrowLeft className="size-4" />
      </Link>
    </TooltipTrigger><TooltipContent>Back to {to.title}</TooltipContent></Tooltip>
  )
}

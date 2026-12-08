// 0.28 (W2): the Portable Text toolbar's "+ Insert" menu. Items come from ptInsertItems (schema members, enriched by
// Studio plugins); the field's `options.insertMenu` adds Sanity's group tabs, filter box and list/grid views.
import { useMemo, useRef, useState, type ComponentType } from 'react'
import { Box, Database, File, ImageIcon, Images, Info, LayoutGrid, Link2, List, ListCollapse, ListTree, MousePointerClick, Music, Plus, Quote, Repeat2, SeparatorHorizontal, SquareCode, SquarePlay, Table2, Video, CircleQuestionMark } from 'lucide-react'
import { ICONS } from '@/lib/icons'
import type { SchemaDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { pluginIcon, usePluginsContext } from '@/components/plugins/PluginsProvider'
import { byCategory, filterInsertItems, insertGroups, insertMenuOptions, ptInsertItems, type PTInsertItem } from './insert-items'

type IconC = ComponentType<{ className?: string }>
const KIND_ICON: Record<string, IconC> = { image: ImageIcon, file: File, reference: Link2, gallery: Images, code: SquareCode, table: Table2, embed: SquarePlay, video: Video, audio: Music, callout: Info, divider: SeparatorHorizontal, toggle: ListCollapse, tableOfContents: ListTree, databaseView: Database, syncedBlock: Repeat2 } // TES-722: audio and Notion's blocks
/** TES-351: pictures for schema objects recognised by name (insert-items.ts OBJECT_HINTS). */
const HINT_ICON: Record<string, IconC> = { callout: Info, divider: SeparatorHorizontal, faq: CircleQuestionMark, button: MousePointerClick, quote: Quote, video: Video }

/** The icon of an insert item: a plugin's icon, a schema type icon name, else one for its kind or its name. */
export function insertItemIcon(it: Pick<PTInsertItem, 'icon' | 'kind' | 'plugin' | 'iconHint'>): IconC {
  if (it.icon && (it.plugin || typeof it.icon !== 'string')) return pluginIcon(it.icon)
  if (typeof it.icon === 'string' && ICONS[it.icon]) return ICONS[it.icon]
  return KIND_ICON[it.kind] ?? (it.iconHint ? HINT_ICON[it.iconHint] : undefined) ?? Box
}

/** The field's insert items with the loaded Studio plugins (for the toolbar and W1's slash menu). */
export function usePTInsertItems(field: { of?: any[]; options?: Record<string, any> }, schema?: SchemaDef): PTInsertItem[] {
  const { loaded } = usePluginsContext()
  return useMemo(() => ptInsertItems(field, loaded, schema), [field, loaded, schema])
}

export function InsertMenu({ field, items, onInsert }: { field: { of?: any[]; options?: Record<string, any> }; items: PTInsertItem[]; onInsert: (item: PTInsertItem) => void }) {
  const menu = insertMenuOptions(field, items.length)
  const groups = insertGroups(field, items)
  const [open, setOpen] = useState(false)
  const [group, setGroup] = useState<string | null>(null)
  const [view, setView] = useState<'list' | 'grid'>(menu.views[0])
  const [q, setQ] = useState('')
  const cmd = useRef<HTMLDivElement>(null)
  if (!items.length) return null
  const shown = filterInsertItems(items, group, q)
  const blocks = shown.filter((it) => !it.inline)
  const inline = shown.filter((it) => it.inline)
  const pick = (it: PTInsertItem) => { setOpen(false); setQ(''); onInsert(it) }
  const icons = menu.showIcons

  const listItem = (it: PTInsertItem) => {
    const Icon = insertItemIcon(it)
    return (
      <CommandItem key={`${it.inline ? 'i' : 'b'}.${it.type}`} value={`${it.inline ? 'inline:' : ''}${it.type}`} onSelect={() => pick(it)} className="items-start gap-3 py-2" data-testid="pt-insert-item" data-type={it.type}>
        {icons && <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/50"><Icon className="size-3.5" /></span>}
        <span className="min-w-0"><span className="block text-sm font-medium">{it.title}</span>{it.description && <span className="block truncate text-xs text-muted-foreground">{it.description}</span>}</span>
      </CommandItem>
    )
  }
  const gridItem = (it: PTInsertItem) => {
    const Icon = insertItemIcon(it)
    return (
      <CommandItem key={`${it.inline ? 'i' : 'b'}.${it.type}`} value={`${it.inline ? 'inline:' : ''}${it.type}`} onSelect={() => pick(it)} className="flex-col items-stretch gap-1.5 p-1.5" data-testid="pt-insert-item" data-type={it.type}>
        <span className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-md border bg-muted/50">
          {it.image ? <img src={it.image} alt="" className="size-full object-cover" /> : <Icon className="size-8 text-muted-foreground" />}
        </span>
        <span className="truncate px-0.5 text-xs font-medium">{it.title}</span>
      </CommandItem>
    )
  }
  const render = view === 'grid' ? gridItem : listItem
  const groupCls = view === 'grid' ? '[&_[cmdk-group-items]]:grid [&_[cmdk-group-items]]:grid-cols-2 [&_[cmdk-group-items]]:gap-1.5 sm:[&_[cmdk-group-items]]:grid-cols-3' : undefined

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" onMouseDown={(e) => e.preventDefault()} aria-label="Insert block"><Plus />Insert</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] p-0" data-testid="pt-insert-menu"
        onOpenAutoFocus={(e) => { e.preventDefault(); (cmd.current?.querySelector('input') ?? cmd.current)?.focus() }}
        onCloseAutoFocus={(e) => e.preventDefault() /* focus stays in the editor or the new block's panel */}>
        {(groups.length > 0 || menu.views.length > 1) && (
          <div className="flex items-center gap-2 border-b px-2 py-1.5">
            {groups.length > 0 ? (
              <div role="tablist" aria-label="Block groups" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
                {[{ name: null as string | null, title: 'All' }, ...groups].map((g) => (
                  <button key={g.name ?? '*'} type="button" role="tab" aria-selected={group === g.name} onClick={() => setGroup(g.name)}
                    className={cn('shrink-0 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                      group === g.name && 'bg-muted text-foreground')}>{g.title}</button>
                ))}
              </div>
            ) : <span className="flex-1 px-1 text-xs font-medium text-muted-foreground">Insert block</span>}
            {menu.views.length > 1 && (
              <ToggleGroup type="single" size="sm" value={view} onValueChange={(v) => v && setView(v as 'list' | 'grid')} aria-label="View">
                <ToggleGroupItem value="list" aria-label="List view" className="size-7 p-0"><List className="size-3.5" /></ToggleGroupItem>
                <ToggleGroupItem value="grid" aria-label="Grid view" className="size-7 p-0"><LayoutGrid className="size-3.5" /></ToggleGroupItem>
              </ToggleGroup>
            )}
          </div>
        )}
        <Command ref={cmd} shouldFilter={false} loop tabIndex={-1} className="outline-none" label="Insert block">
          {menu.filter && <CommandInput value={q} onValueChange={setQ} placeholder="Filter blocks…" aria-label="Filter blocks" />}
          <CommandList className="max-h-[min(22rem,60vh)]">
            <CommandEmpty>No blocks match.</CommandEmpty>
            {/* TES-351: without group tabs, blocks are listed under their headings (Media, Structure, Callouts …). */}
            {blocks.length > 0 && (groups.length || group !== null
              ? <CommandGroup className={groupCls}>{blocks.map(render)}</CommandGroup>
              : byCategory(blocks).map((c) => <CommandGroup key={c.category} heading={c.category} className={groupCls}>{c.items.map(render)}</CommandGroup>))}
            {inline.length > 0 && <CommandGroup heading="Inline, in the text" className={groupCls}>{inline.map(render)}</CommandGroup>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

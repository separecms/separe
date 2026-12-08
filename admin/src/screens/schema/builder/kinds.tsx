// Type builder: the icon of each palette kind and a small sketch of the input it becomes (the palette's previews).
import {
  AlignLeft, AtSign, AudioLines, Box, Braces, Calendar, CalendarClock, Clock, Code, CodeXml, Component, ExternalLink, Globe, Group, Hash, Image, Images, Info, Link, Link2,
  List, ListChecks, ListTree, MapPin, Palette, Paperclip, Phone, Pilcrow, Rows3, Sigma, SlidersHorizontal, SquareFunction, Table, Tags, ToggleLeft, Type, UserRound, UsersRound, Video, Waypoints, type LucideIcon,
} from 'lucide-react'
import type { PaletteItem, PreviewShape } from '@separecms/type-editor'
import { cn } from '@/lib/utils'

const ICONS: Record<string, LucideIcon> = {
  type: Type, 'align-left': AlignLeft, pilcrow: Pilcrow, hash: Hash, 'link-2': Link2, 'at-sign': AtSign, link: Link, palette: Palette, 'toggle-left': ToggleLeft, list: List,
  'list-checks': ListChecks, tags: Tags, calendar: Calendar, 'calendar-clock': CalendarClock, clock: Clock, image: Image, images: Images, paperclip: Paperclip, video: Video,
  'audio-lines': AudioLines, 'code-xml': CodeXml, waypoints: Waypoints, 'list-tree': ListTree, 'user-round': UserRound, 'external-link': ExternalLink, group: Group, 'rows-3': Rows3,
  info: Info, globe: Globe, 'map-pin': MapPin, 'sliders-horizontal': SlidersHorizontal, code: Code, table: Table, braces: Braces, component: Component, box: Box, phone: Phone,
  sigma: Sigma, 'square-function': SquareFunction, // TES-482 (N2): rollup, formula
  'users-round': UsersRound, // TES-569: byline
}

export const paletteIcon = (item: Pick<PaletteItem, 'icon'>): LucideIcon => ICONS[item.icon] ?? Box

const bar = 'rounded-sm bg-muted-foreground/25'
const box = 'rounded border border-muted-foreground/30 bg-background'

/** A sketch of the input a kind becomes. Decorative: the title and the description say the same in words. */
export function KindPreview({ shape, className }: { shape: PreviewShape; className?: string }) {
  return (
    <div aria-hidden className={cn('flex h-12 w-20 shrink-0 flex-col justify-center gap-1 rounded-md border bg-muted/40 p-1.5', className)} data-shape={shape}>
      {sketch(shape)}
    </div>
  )
}

function sketch(shape: PreviewShape) {
  switch (shape) {
    case 'line': return <div className={cn(box, 'flex h-4 items-center px-1')}><div className={cn(bar, 'h-1 w-8')} /></div>
    case 'area': return <div className={cn(box, 'flex h-8 flex-col gap-0.5 p-1')}><div className={cn(bar, 'h-1 w-full')} /><div className={cn(bar, 'h-1 w-10')} /><div className={cn(bar, 'h-1 w-6')} /></div>
    case 'rich': return <><div className="flex gap-0.5"><div className={cn(bar, 'size-1.5')} /><div className={cn(bar, 'size-1.5')} /><div className={cn(bar, 'size-1.5')} /></div><div className={cn(box, 'flex h-6 flex-col gap-0.5 p-1')}><div className="h-1 w-8 rounded-sm bg-muted-foreground/50" /><div className={cn(bar, 'h-1 w-full')} /></div></>
    case 'number': return <div className={cn(box, 'flex h-4 items-center justify-between px-1 text-[8px] leading-none text-muted-foreground')}><span>42</span><span>▴▾</span></div>
    case 'toggle': return <div className="flex items-center gap-1"><div className="flex h-3 w-6 items-center justify-end rounded-full bg-primary/70 p-0.5"><div className="size-2 rounded-full bg-background" /></div><div className={cn(bar, 'h-1 w-6')} /></div>
    case 'date': return <div className={cn(box, 'flex h-4 items-center gap-1 px-1')}><div className="size-2 rounded-[2px] border border-muted-foreground/50" /><div className={cn(bar, 'h-1 w-7')} /></div>
    case 'select': return <div className={cn(box, 'flex h-4 items-center justify-between px-1 text-[8px] leading-none text-muted-foreground')}><div className={cn(bar, 'h-1 w-7')} /><span>▾</span></div>
    case 'checks': return <>{[8, 6, 9].map((w, i) => <div key={i} className="flex items-center gap-1"><div className={cn('size-2 rounded-[2px] border border-muted-foreground/50', i < 2 && 'bg-primary/70')} /><div className={bar} style={{ height: 4, width: w * 4 }} /></div>)}</>
    case 'chips': return <div className={cn(box, 'flex h-5 items-center gap-0.5 px-1')}><div className="h-2.5 w-5 rounded-full bg-primary/30" /><div className="h-2.5 w-4 rounded-full bg-primary/30" /><div className="h-2.5 w-3 rounded-full bg-primary/30" /></div>
    case 'ref': return <div className={cn(box, 'flex h-5 items-center gap-1 px-1')}><div className="size-2.5 rounded-sm bg-primary/40" /><div className={cn(bar, 'h-1 w-8')} /></div>
    case 'person': return <div className={cn(box, 'flex h-5 items-center gap-1 px-1')}><div className="size-3 rounded-full bg-primary/40" /><div className={cn(bar, 'h-1 w-8')} /></div>
    case 'image': return <div className={cn(box, 'relative h-8 overflow-hidden')}><div className="absolute bottom-0 left-1 size-0 border-x-[7px] border-b-[10px] border-x-transparent border-b-muted-foreground/30" /><div className="absolute bottom-0 left-5 size-0 border-x-[10px] border-b-[14px] border-x-transparent border-b-muted-foreground/40" /><div className="absolute top-1 right-1.5 size-1.5 rounded-full bg-muted-foreground/40" /></div>
    case 'file': return <div className={cn(box, 'flex h-5 items-center gap-1 px-1')}><div className="h-3 w-2.5 rounded-[2px] border border-muted-foreground/50" /><div className={cn(bar, 'h-1 w-8')} /></div>
    case 'group': return <div className="flex flex-col gap-1 rounded border border-dashed border-muted-foreground/40 p-1"><div className={cn(box, 'h-2.5')} /><div className={cn(box, 'h-2.5')} /></div>
    case 'list': return <>{[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-1"><div className="flex flex-col gap-px"><div className="h-px w-1.5 bg-muted-foreground/50" /><div className="h-px w-1.5 bg-muted-foreground/50" /></div><div className={cn(box, 'h-2.5 flex-1')} /></div>)}</>
    case 'color': return <div className={cn(box, 'flex h-5 items-center gap-1 px-1')}><div className="size-3 rounded-full bg-gradient-to-br from-primary to-pink-500" /><div className={cn(bar, 'h-1 w-7')} /></div>
    case 'map': return <div className={cn(box, 'relative h-8 overflow-hidden')}><div className="absolute inset-x-0 top-3 h-px bg-muted-foreground/25" /><div className="absolute inset-y-0 left-6 w-px bg-muted-foreground/25" /><div className="absolute top-1.5 left-8 size-2 rounded-full rounded-bl-none bg-primary/70" /></div>
    case 'code': return <div className={cn(box, 'flex h-8 flex-col gap-0.5 p-1')}><div className="h-1 w-6 rounded-sm bg-primary/40" /><div className={cn(bar, 'ml-2 h-1 w-8')} /><div className="h-1 w-3 rounded-sm bg-primary/40" /></div>
    case 'table': return <div className={cn(box, 'grid h-8 grid-cols-3 grid-rows-3 overflow-hidden')}>{Array.from({ length: 9 }, (_, i) => <div key={i} className={cn('border-muted-foreground/20', i % 3 < 2 && 'border-r', i < 6 && 'border-b', i < 3 && 'bg-muted-foreground/15')} />)}</div>
    case 'note': return <div className="flex gap-1 rounded border border-primary/30 bg-primary/5 p-1"><div className="size-2 rounded-full bg-primary/50" /><div className="flex flex-1 flex-col gap-0.5"><div className={cn(bar, 'h-1 w-full')} /><div className={cn(bar, 'h-1 w-6')} /></div></div>
    case 'slider': return <div className="relative h-3"><div className="absolute inset-x-0 top-1 h-1 rounded-full bg-muted-foreground/25" /><div className="absolute top-1 left-0 h-1 w-9 rounded-full bg-primary/60" /><div className="absolute top-0 left-8 size-3 rounded-full border border-primary/70 bg-background" /></div>
  }
}

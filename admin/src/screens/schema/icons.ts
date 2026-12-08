// Schema screen: icons for field kinds (describeField's `kind`) and for types.
import {
  AlignLeft, AtSign, Box, Braces, Calendar, CalendarClock, Clock, File, Film, Flag, Hash, Image, Images, Link, Link2, List, ListChecks, MapPin,
  MessageSquareText, MousePointerClick, Palette, Phone, Pilcrow, SlidersHorizontal, SquareCode, SquarePlay, Table2, Tags, ToggleLeft, Type, UserRound,
  Waypoints, Sigma, SquareFunction, ArrowLeftRight, type LucideIcon,
} from 'lucide-react'
import type { TypeDef } from '@/lib/types'
import { typeIcon } from '@/lib/icons'
import { structureIcon } from '@/components/structure/icons'

const BY_KIND: Record<string, LucideIcon> = {
  string: Type, text: AlignLeft, portableText: Pilcrow, block: Pilcrow, number: Hash, range: SlidersHorizontal, boolean: ToggleLeft, date: Calendar,
  datetime: CalendarClock, time: Clock, select: ListChecks, selectMany: ListChecks, tags: Tags, reference: Waypoints, references: Waypoints,
  image: Image, images: Images, gallery: Images, file: File, slug: Link2, email: AtSign, url: Link, link: MousePointerClick, phone: Phone,
  user: UserRound, color: Palette, geopoint: MapPin, country: Flag, json: Braces, object: Box, array: List, video: Film, embed: SquarePlay,
  code: SquareCode, table: Table2, message: MessageSquareText,
  rollup: Sigma, formula: SquareFunction, inverse: ArrowLeftRight, // TES-482: computed fields
}

/** The icon of a field kind (describeField's `kind` or a field type name). */
export const fieldIcon = (kind: string): LucideIcon => BY_KIND[kind] ?? Braces
/** A type's icon: a lucide name (kebab-case) or a legacy schema icon key, else by what the type is. */
export const schemaTypeIcon = (t: Pick<TypeDef, 'icon' | 'singleton' | 'type' | 'taxonomy'> | undefined): LucideIcon => structureIcon(t?.icon, typeIcon(t))

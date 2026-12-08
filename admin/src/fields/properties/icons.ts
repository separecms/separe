// 0.54 (TES-443): the icon of a property row (and a database column header): by its compact kind, else its field type.
import { ArrowLeftRight, Calendar, CircleChevronDown, Hash, Link, ListChecks, SquareCheck, Tags, Type, UserRound, Waypoints, type LucideIcon } from 'lucide-react'
import type { ExtraPropertyKind, FieldDef } from '@/lib/types'
import { iconFor } from '../fieldIcons' // TES-527: not the registry, so lists load without the inputs
import type { PropertyKind } from './model'

const BY_KIND: Partial<Record<PropertyKind, LucideIcon>> = { select: CircleChevronDown, multiSelect: ListChecks, tags: Tags, references: Waypoints, inverse: ArrowLeftRight }

export const propertyIcon = (field: Pick<FieldDef, 'type'>, kind: PropertyKind): LucideIcon => BY_KIND[kind] ?? iconFor(field.type)

/** The icon of a per-document property kind. */
export const EXTRA_ICON: Record<ExtraPropertyKind, LucideIcon> = {
  text: Type, number: Hash, checkbox: SquareCheck, date: Calendar, url: Link, select: CircleChevronDown, multiSelect: ListChecks, person: UserRound, relation: Waypoints,
}

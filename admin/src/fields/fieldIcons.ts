// TES-527: the icon of a field type, without the field inputs. Lists, views and column headers show these icons before
// any input loads; registry.tsx records the icons that registerFieldType sets explicitly (plugins), and the rest are the
// field type's own (lib/fieldtypes.ts).
import { Box, type LucideIcon } from 'lucide-react'
import { fieldTypeMeta } from '@/lib/fieldtypes'

const ICONS = new Map<string, LucideIcon>()

/** Called by registerFieldType for an entry with an icon of its own. */
export function setFieldIcon(type: string, icon: LucideIcon | undefined) {
  if (icon) ICONS.set(type, icon)
  else ICONS.delete(type)
}

export const iconFor = (type: string): LucideIcon => ICONS.get(type) ?? fieldTypeMeta(type)?.icon ?? Box

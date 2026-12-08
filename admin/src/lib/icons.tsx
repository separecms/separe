import { FileText, Settings, User, Users, Tag, PenLine, File, Image, Home, LayoutGrid, Layers, Calendar, Globe, Folder, Link, Zap, Box, type LucideIcon } from 'lucide-react'
import type { TypeDef } from './types'

export const ICONS: Record<string, LucideIcon> = {
  document: FileText, file: File, edit: PenLine, user: User, users: Users, tag: Tag, settings: Settings, image: Image,
  home: Home, grid: LayoutGrid, layers: Layers, calendar: Calendar, globe: Globe, folder: Folder, link: Link, zap: Zap, object: Box,
}
export function typeIcon(t?: Pick<TypeDef, 'icon' | 'singleton' | 'type' | 'taxonomy'> | null): LucideIcon {
  if (t?.icon && ICONS[t.icon]) return ICONS[t.icon]
  if (t?.type === 'object') return Box
  if (t?.taxonomy) return Tag // WS-H: a document type with the taxonomy option
  return t?.singleton ? Settings : FileText
}

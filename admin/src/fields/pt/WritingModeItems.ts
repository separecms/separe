// 0.28 W1: the block types the writing mode's slash menu offers for a Portable Text field. W2: they are the "+ Insert"
// menu's items (ptInsertItems in insert-items.ts, Studio plugins' portableTextBlocks included), so both menus always
// list the same blocks. Inline objects stay in "+ Insert": the slash menu inserts blocks between paragraphs.
import type { ComponentType } from 'react'
import { insertItemIcon } from './InsertMenu'
import { byCategory, type PTInsertItem } from './insert-items'

export interface WritingInsertItem {
  /** The block object's `_type`. */
  type: string
  title: string
  description?: string
  icon?: ComponentType<{ className?: string }>
  group?: string
  /** TES-351: the heading it is listed under (Media, Structure, Callouts …) and extra search words. */
  category?: string
  keywords?: string
  /** TES-722: what the block is (media kinds open the chooser) and its place among Notion's basic blocks. */
  kind?: string
  rank?: number
}

/** Insert items as the slash menu shows them (block objects only, icons resolved to components). */
export function writingInsertItems(items: PTInsertItem[]): WritingInsertItem[] {
  return byCategory(items.filter((it) => !it.inline)).flatMap((c) => c.items)
    .map((it) => ({ type: it.type, title: it.title, description: it.description, icon: insertItemIcon(it), group: it.group, category: it.category, keywords: it.keywords, kind: it.kind, rank: it.rank }))
}

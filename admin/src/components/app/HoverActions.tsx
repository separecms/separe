import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

/**
 * A row's actions that appear over the row's end while it is hovered or focused, or while one of its menus is open,
 * so the title keeps the whole width of its column (Notion-style); on touch screens they stay in place, visible.
 * The row needs `relative` (or another positioned box) and `group/row`. The actions sit on `--row-bg` (default the
 * accent colour, as a hovered row) with a short fade over the text they cover; set `[--row-bg:…]` on the row when its
 * hover colour differs.
 */
export function HoverActions({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div data-slot="hover-actions" {...props}
      className={cn('absolute inset-y-0.5 right-0.5 z-10 flex items-center gap-1 rounded-md pl-1 opacity-0',
        'bg-[var(--row-bg,var(--color-accent))] shadow-[-10px_0_8px_-4px_var(--row-bg,var(--color-accent))]',
        'group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[data-state=open]]:opacity-100 has-[:focus-visible]:opacity-100',
        'pointer-coarse:static pointer-coarse:shrink-0 pointer-coarse:bg-transparent pointer-coarse:opacity-100 pointer-coarse:shadow-none',
        className)} />
  )
}

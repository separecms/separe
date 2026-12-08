// 0.54 (TES-447): the pages sidebar's width and the tree's indentation. Pure (no imports), so test/pages-layout.test.ts
// runs it under Node. The width is remembered per project and type in local storage (screens/pages/PagesHome.tsx).

export const SIDEBAR = { default: 300, min: 220, max: 480 } as const
/** px per level in the Notion-style page tree (the classic tree pane keeps components/tree/dnd.ts INDENT). */
export const NOTION_INDENT = 12

/** A stored or dragged width inside the limits; anything that is not a finite number gives the default. */
export function clampSidebar(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return SIDEBAR.default
  return Math.round(Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, v)))
}

/** Storage keys (lib/hooks.ts `storage` adds the "separe." prefix). */
export const sidebarKeys = (pid: string, type: string) => ({ width: `pages.sidebar.width.${pid}.${type}`, hidden: `pages.sidebar.collapsed.${pid}.${type}` })

/** The ⌘\ / Ctrl+\ shortcut (Shift and Alt not held). */
export const isSidebarShortcut = (e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) =>
  (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === '\\' || e.code === 'Backslash')

// 2026-11-16 (owner): the project sidebar in sections instead of one "Developer" group that mixed editor, marketing,
// operations and developer tools. Dashboard on top, then Content, Work, Insights and Developer, then Help and Settings.
// Plugin tools pick their section with `section` in their Studio definition (docs/reference/plugin-api/studio.md#tools); an
// unknown or missing section puts them in Developer. The sidebar, the collapsed sidebar, the navigation sheet and the
// ⌘K palette all group with groupNav(). No imports: node's test runner loads it (test/nav-sections.test.ts).
// TES-517 (C1): a plugin tool may name a `parent` tool ("<plugin>/<tool>"); it is then a tab of that
// tool's page instead of a sidebar entry (SEO: Audit, Search insights, AI visibility, Share images). The "SEO & AI"
// section went with it: SEO is one entry in Insights.

export type NavSectionId = 'content' | 'work' | 'insights' | 'developer'
export interface NavSection {
  id: NavSectionId
  label: string
  /** Open until the person collapses it (Developer starts collapsed, as the old group did). */
  defaultOpen: boolean
}

/** The sections, in sidebar order. */
export const NAV_SECTIONS: NavSection[] = [
  { id: 'content', label: 'Content', defaultOpen: true },
  { id: 'work', label: 'Work', defaultOpen: true },
  { id: 'insights', label: 'Insights', defaultOpen: true },
  { id: 'developer', label: 'Developer', defaultOpen: false },
]
const IDS = new Set<string>(NAV_SECTIONS.map((s) => s.id))

/** A plugin's `section`, or Developer when it is missing or not one of the sections. */
export const navSectionOf = (v: unknown): NavSectionId => (typeof v === 'string' && IDS.has(v) ? (v as NavSectionId) : 'developer')

/**
 * The built-in plugins' tools in the order the owner set (2026-11-16): SEO, then its tabs Search insights, AI
 * visibility and Share images; AI assets after Trash. Other plugins' tools follow them, in plugin
 * load order. The same order sorts the tabs of a tool with children.
 */
export const PLUGIN_TOOL_ORDER = ['seo/seo', 'seo-insights/insights', 'geo/geo', 'og/share-images', 'ai-assets/studio']

export interface NavGroup<T> { section: NavSection; items: T[] }

/** A plugin tool as the navigation sees it: `parent` names the tool it is a tab of ("<plugin>/<tool>"). */
export interface ToolRef { plugin: string; name: string; parent?: unknown }
export const toolKey = (t: { plugin: string; name: string }) => `${t.plugin}/${t.name}`

const rankOf = (t: { plugin: string; name: string }) => { const i = PLUGIN_TOOL_ORDER.indexOf(toolKey(t)); return i < 0 ? PLUGIN_TOOL_ORDER.length : i }
const byRank = <T extends { plugin: string; name: string }>(list: T[]): T[] => list.map((p, i) => ({ p, i })).sort((a, b) => rankOf(a.p) - rankOf(b.p) || a.i - b.i).map((x) => x.p)

/**
 * The tool a tool is a tab of: its `parent` when that tool is available (its plugin is on) and is itself a top-level
 * tool (one level of tabs). Otherwise null: the tool has its own sidebar entry.
 */
export function parentTool<T extends ToolRef>(t: T, all: T[]): T | null {
  if (typeof t.parent !== 'string' || t.parent === toolKey(t)) return null
  const p = all.find((x) => toolKey(x) === t.parent)
  if (!p) return null
  return typeof p.parent === 'string' && p.parent !== toolKey(p) && all.some((x) => toolKey(x) === p.parent) ? null : p
}

/** The tools with a sidebar entry (and a ⌘K row of their own): those that are no other tool's tab. */
export const topTools = <T extends ToolRef>(all: T[]): T[] => all.filter((t) => !parentTool(t, all))

/**
 * The tabs of the page a tool opens: its parent (or itself) first, then the tools that name it as their parent, in the
 * built-in order, then load order. A tool without children has one tab (the page shows no tab bar).
 */
export function toolTabs<T extends ToolRef>(t: T, all: T[]): T[] {
  const root = parentTool(t, all) ?? t
  return [root, ...byRank(all.filter((x) => x !== root && parentTool(x, all) === root))]
}

/**
 * Groups navigation entries by section, in section order. Built-in entries (`core`, already in their order) come first
 * in a section, then plugin tools (`plugins`, with `plugin`, `name` and an optional `section`). Empty sections are left
 * out. Pass top-level tools only (topTools): tabs of another tool have no entry.
 */
export function groupNav<C extends { section: NavSectionId }, P extends { plugin: string; name: string; section?: unknown }>(core: C[], plugins: P[] = []): NavGroup<C | P>[] {
  const sorted = byRank(plugins)
  return NAV_SECTIONS.map((section) => ({
    section,
    items: [...core.filter((c) => c.section === section.id), ...sorted.filter((p) => navSectionOf(p.section) === section.id)] as (C | P)[],
  })).filter((g) => g.items.length > 0)
}

/** Which sections are open: the stored choice per section, else the section's default. */
export function sectionsOpen(stored: unknown): Record<NavSectionId, boolean> {
  const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {}
  return Object.fromEntries(NAV_SECTIONS.map((x) => [x.id, typeof s[x.id] === 'boolean' ? s[x.id] : x.defaultOpen])) as Record<NavSectionId, boolean>
}

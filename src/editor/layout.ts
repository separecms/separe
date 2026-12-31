// The article layout and the editor's panels (the `editor` option's `mode: "article"`, `lead`, `image` and `panels`).
// Pure and Studio-safe (alias @separecms/editor-layout): the server resolves the option with it (./expand.ts) and checks
// it (./meta.ts); the Studio lays out the editor with `editorLayout` (admin/src/screens/editor/Article*.tsx) and the type
// builder edits it (src/schema/type-editor.ts). Docs: docs/guides/studio/editor.md#article-layout-and-sidebar,
// docs/reference/schema/types.md#article-layout-and-panels.
//
//   editor: { mode: 'article', title: 'title', lead: 'excerpt', body: 'body', image: 'mainImage',
//             panels: [{ name: 'organize', title: 'Organize', fields: ['categories', 'tags'] },
//                      { name: 'seo', title: 'SEO', position: 'below', fields: ['seo'], collapsed: true }] }
//
// The article canvas shows the title as a large heading, the lead under it and the body in a reading column. A panel is
// a titled group of fields that folds, in the sidebar (`position: "sidebar"`, the default) or below the article or the
// form (`"below"`). The sidebar starts with the built-in summary (the image, status, words, last edit, publish date,
// URL). A field is in one place: the canvas, one panel, or the form of its tab.
//
// Tabs (groups): the article canvas is the type's default tab (the group with `default: true`, else the first; the one
// tab when the type has none). A panel with `group` shows on those tabs only. Without it, a sidebar panel shows on every
// tab and a panel below shows on the tabs of its fields (on every tab when they have none). "All fields" is the plain
// form with every field.
import { featuredImageField, featuredImageOption } from '../schema/type-options.ts'
import { fieldGroups } from '../schema/groups.ts'
import { titleField, type TitledType } from '../schema/title.ts'

/** The keys of a panel. */
export const PANEL_KEYS = ['name', 'title', 'position', 'group', 'fields', 'collapsed', 'description'] as const
/** Where a panel shows: in the sidebar (the default) or below the article or the form. */
export const PANEL_POSITIONS = ['sidebar', 'below'] as const
export type PanelPosition = (typeof PANEL_POSITIONS)[number]
/** A panel's name: a letter, then letters, digits, `_` or `-`. */
export const PANEL_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
/** At most this many panels. */
export const MAX_PANELS = 20
/** The Portable Text check, as ./expand.ts has it (kept here so this module imports no server code). */
const isPT = (f: { type?: unknown; of?: unknown } | undefined) => f?.type === 'array' && Array.isArray(f.of) && f.of.some((m) => !!m && typeof m === 'object' && (m as { type?: unknown }).type === 'block')
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A panel as written. */
export interface EditorPanel { name: string; title?: string; position?: PanelPosition; group?: string | string[]; fields: string[]; collapsed?: boolean; description?: string }
/** A panel with its defaults: the title from the name, the sidebar, `collapsed` false; `group` only when written (a list). */
export interface ResolvedPanel { name: string; title: string; position: PanelPosition; group?: string[]; fields: string[]; collapsed: boolean; description?: string }

/** "organize" → "Organize", "seoAndSharing" → "Seo and sharing", "more-fields" → "More fields". */
export function panelTitle(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase()
  return words ? words[0].toUpperCase() + words.slice(1) : name
}

/** A panel name from a title ("SEO and sharing" → "seoAndSharing"), unique among `taken`. */
export function panelName(title: string, taken: Iterable<string> = []): string {
  const parts = title.normalize('NFKD').replace(/[^\w\s-]/g, '').split(/[\s_-]+/).filter(Boolean)
  let base = parts.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('')
  if (!/^[a-zA-Z]/.test(base)) base = `panel${base}`
  base = base.slice(0, 60)
  const used = new Set(taken)
  let name = base
  for (let i = 2; used.has(name); i++) name = `${base}${i}`
  return name
}

/**
 * The panels with their defaults. Entries that are not panels (no valid name, no field list) are skipped, a repeated
 * panel name or a field already shown by an earlier panel is dropped: meta-validation refuses all of these, so a stored
 * schema never has them; the Studio reads what is left.
 */
export function resolvePanels(raw: unknown): ResolvedPanel[] {
  if (!Array.isArray(raw)) return []
  const names = new Set<string>()
  const placed = new Set<string>()
  const out: ResolvedPanel[] = []
  for (const p of raw.slice(0, MAX_PANELS)) {
    if (!isObj(p) || typeof p.name !== 'string' || !PANEL_NAME_RE.test(p.name) || names.has(p.name) || !Array.isArray(p.fields)) continue
    names.add(p.name)
    const fields = p.fields.filter((f): f is string => typeof f === 'string' && !!f && !placed.has(f))
    for (const f of fields) placed.add(f)
    const group = fieldGroups(p)
    out.push({
      name: p.name, title: typeof p.title === 'string' && p.title.trim() ? p.title.trim() : panelTitle(p.name),
      position: p.position === 'below' ? 'below' : 'sidebar', ...(p.group !== undefined && group.length ? { group } : {}), fields, collapsed: p.collapsed === true,
      ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
    })
  }
  return out
}

/** The image field the article layout shows by default: the type's featured image (built in or named). */
export function defaultArticleImage(t: { type?: unknown; featuredImage?: unknown; fields?: unknown }): string | null {
  const o = featuredImageOption(t as never)
  if (!o) return null
  return o.builtIn ? o.field : featuredImageField(t as never)
}

// ------------------------------------------------------------------------------------------------ the Studio's layout

interface LayoutField { name: string; type: string; hidden?: unknown; of?: unknown; group?: unknown }

/** A panel with its fields (fields the type does not have, or hidden ones, are left out). */
export type LayoutPanel<F extends LayoutField> = Omit<ResolvedPanel, 'fields'> & { fields: F[] }

/** Where the editor shows each field of a type with the `editor` option. */
export interface EditorLayout<F extends LayoutField> {
  mode: 'form' | 'document' | 'article'
  /** Article mode: the canvas's large heading (a string field). */
  title: F | null
  /** Article mode: the standfirst under the title (a string or text field). */
  lead: F | null
  /** Article mode: the text in the reading column (a Portable Text field). */
  body: F | null
  /** Article mode: the image at the top of the sidebar's summary (an image field). */
  image: F | null
  /** The panels, in order, with their fields; a panel left without fields is dropped. */
  panels: LayoutPanel<F>[]
  /** The editor has a sidebar: article mode (the summary at least), or a sidebar panel. */
  sidebar: boolean
  /** Field names shown in the article canvas (title, lead, body). */
  inCanvas: Set<string>
  /** Field names shown in a panel, or as the summary's image. */
  inPanels: Set<string>
}

/**
 * The editor's layout for a type (as written or expanded): the article canvas's fields and the panels with their fields.
 * Types without the option, and Notion-style pages, have no canvas and no panels here (a page has its own layout:
 * admin/src/fields/properties/model.ts pageLayout).
 */
export function editorLayout<F extends LayoutField>(t: { type?: string; fields: F[]; editor?: unknown; featuredImage?: unknown; preview?: TitledType['preview'] }): EditorLayout<F> {
  const o = isObj(t.editor) ? t.editor : {}
  const mode = o.mode === 'document' || o.mode === 'article' ? o.mode : 'form'
  const byName = new Map(t.fields.map((f) => [f.name, f]))
  const visible = (f: F | undefined): f is F => !!f && f.hidden !== true
  const named = (k: string) => (typeof o[k] === 'string' && o[k] ? byName.get(o[k] as string) : undefined)
  if (mode === 'document' || t.type === 'object') return { mode, title: null, lead: null, body: null, image: null, panels: [], sidebar: false, inCanvas: new Set(), inPanels: new Set() }
  let title: F | null = null, lead: F | null = null, body: F | null = null, image: F | null = null
  if (mode === 'article') {
    // The heading is typed into: the shared title rule, over the visible string fields.
    const tc = named('title') ?? byName.get(titleField({ ...t, fields: t.fields.filter((f) => visible(f) && f.type === 'string') }) ?? '')
    title = visible(tc) && tc.type === 'string' ? tc : null
    const bc = named('body') ?? t.fields.find((f) => visible(f) && isPT(f))
    body = visible(bc) && isPT(bc) ? bc : null
    const lc = o.lead === null ? undefined : named('lead')
    lead = visible(lc) && (lc.type === 'string' || lc.type === 'text') && lc !== title ? lc : null
    const ic = o.image === null ? undefined : named('image') ?? (o.image === undefined ? byName.get(defaultArticleImage(t) ?? '') : undefined)
    image = visible(ic) && ic.type === 'image' ? ic : null
  }
  const inCanvas = new Set([title, lead, body].filter((f): f is F => !!f).map((f) => f.name))
  const inPanels = new Set<string>(image ? [image.name] : [])
  const panels = resolvePanels(o.panels).map((p) => {
    const fields = p.fields.map((n) => byName.get(n)).filter((f): f is F => visible(f) && !inCanvas.has(f.name) && !inPanels.has(f.name))
    for (const f of fields) inPanels.add(f.name)
    return { ...p, fields }
  }).filter((p) => p.fields.length > 0)
  return { mode, title, lead, body, image, panels, sidebar: mode === 'article' || panels.some((p) => p.position === 'sidebar'), inCanvas, inPanels }
}

/** The tabs a panel belongs to: its `group`, else its fields' groups ([]: no tab of its own). */
export function panelTabs(p: { group?: string[]; fields: { group?: unknown }[] }): string[] {
  return p.group ?? [...new Set(p.fields.flatMap((f) => fieldGroups(f)))]
}

/**
 * Does the panel show on `tab` (a group name; `null` when the type has no tabs)? A panel with `group` shows on those
 * tabs; without it a sidebar panel shows on every tab and a panel below on its fields' tabs (every tab when they have none).
 */
export function panelOnTab(p: { position: PanelPosition; group?: string[]; fields: { group?: unknown }[] }, tab: string | null): boolean {
  if (tab === null) return true
  if (p.group) return p.group.includes(tab)
  if (p.position === 'sidebar') return true
  const tabs = panelTabs(p)
  return !tabs.length || tabs.includes(tab)
}

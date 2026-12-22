// The type builder's model of the editor layout (the `editor` option's mode, the article canvas's fields and the panels),
// re-exported by ./type-editor.ts (alias @separecms/type-editor). Studio-safe: the layout and its checks are the
// server's own (src/editor/layout.ts, src/editor/meta-layout.ts). Each function returns a patch for the type, the same
// keys an agent sends with upsert_type.
import { isObj } from '../lib/json.ts'
import { editorLayout, panelTitle, resolvePanels, type EditorPanel, type PanelPosition } from '../editor/layout.ts'
import { editorOptions } from '../editor/expand.ts'
import { checkLayout } from '../editor/meta-layout.ts'
import { kindPatch } from './type-editor.ts' // a call-time import: ./type-editor.ts re-exports this module
import type { TypeDef } from './types.ts'

type Json = Record<string, any>
/** The editor's modes as the builder names them: Form, Article, Page (a Notion-style page). */
export type EditorModeChoice = 'form' | 'article' | 'document'

const editorOf = (t: Json): Json => ({ ...(isObj(t.editor) ? t.editor : {}) })
/** The option without empty keys; a form with nothing else set is no option at all. */
function tidy(ed: Json): Json | undefined {
  for (const k of Object.keys(ed)) if (ed[k] === undefined || (Array.isArray(ed[k]) && k === 'panels' && !ed[k].length)) delete ed[k]
  const keys = Object.keys(ed)
  if (!keys.length || (keys.length === 1 && ed.mode === 'form')) return undefined
  return ed
}

/** What the Editor layout section shows: the mode, the canvas's fields, the panels as written and the fields left for them. */
export function editorLayoutOf(t: Json): {
  mode: EditorModeChoice
  title: string | null; lead: string | null; body: string | null; image: string | null
  /** The image is the default (the featured image), not set on the option. */
  imageDefault: boolean
  panels: (EditorPanel & { position: PanelPosition })[]
  /** Visible top-level fields in no place yet (not in the canvas, the summary or a panel). */
  free: { name: string; title: string; type: string }[]
} {
  const fields = (Array.isArray(t.fields) ? t.fields : []).filter(isObj) as { name: string; type: string; title?: string; hidden?: unknown }[]
  const ed = editorOf(t)
  const mode: EditorModeChoice = ed.mode === 'document' || ed.mode === 'article' ? ed.mode : 'form'
  const l = editorLayout({ type: String(t.type ?? 'document'), fields, editor: ed, featuredImage: t.featuredImage })
  const panels = (Array.isArray(ed.panels) ? ed.panels : []).filter(isObj).map((p) => ({ ...(p as unknown as EditorPanel), position: (p.position === 'below' ? 'below' : 'sidebar') as PanelPosition, fields: Array.isArray(p.fields) ? p.fields.filter((x: unknown): x is string => typeof x === 'string') : [] }))
  const placed = new Set([...l.inCanvas, ...(l.image ? [l.image.name] : []), ...panels.flatMap((p) => p.fields)])
  return {
    mode, title: l.title?.name ?? null, lead: l.lead?.name ?? null, body: l.body?.name ?? null, image: l.image?.name ?? null,
    imageDefault: ed.image === undefined, panels,
    free: fields.filter((f) => f.hidden !== true && f.type !== 'message' && !placed.has(f.name)).map((f) => ({ name: f.name, title: String(f.title ?? panelTitle(f.name)), type: f.type })),
  }
}

/**
 * Switch the editor's mode. Page is the Notion-style kind (an icon and a cover, as the wizard makes it); leaving it keeps
 * the nesting. The article's own keys (lead, image) go with the article; the panels stay for a form.
 */
export function editorModePatch(t: Json, mode: EditorModeChoice): Json {
  const cur = editorOf(t)
  if (mode === 'document') {
    const { lead: _l, image: _i, panels: _p, ...rest } = cur
    return kindPatch({ ...t, editor: rest }, 'notion')
  }
  let base: Json = {}
  let ed: Json = cur
  if (cur.mode === 'document') { base = kindPatch(t, isObj(t.tree) ? 'tree' : 'standard'); ed = editorOf(base) }
  delete ed.mode
  if (mode === 'article') return { ...base, editor: { mode: 'article', ...ed } }
  delete ed.lead; delete ed.image
  return { ...base, editor: tidy({ mode: 'form', ...ed }) }
}

/** Set the article canvas's fields: a name, null (none: lead and image) or undefined (the default). */
export function articlePatch(t: Json, patch: { title?: string | null; lead?: string | null; body?: string | null; image?: string | null }): Json {
  const ed = editorOf(t)
  for (const k of ['title', 'lead', 'body', 'image'] as const) if (k in patch) { if (patch[k] === undefined) delete ed[k]; else ed[k] = patch[k] }
  return { editor: tidy(ed) }
}

/** Set the panels (in order); an empty list removes the key. Defaults are not written (position "sidebar", collapsed false). */
export function panelsPatch(t: Json, panels: EditorPanel[]): Json {
  const ed = editorOf(t)
  ed.panels = panels.map((p) => {
    const out: Json = { name: p.name }
    if (p.title) out.title = p.title
    if (p.position === 'below') out.position = 'below'
    if (p.group !== undefined && (Array.isArray(p.group) ? p.group.length : p.group)) out.group = p.group
    out.fields = p.fields
    if (p.collapsed) out.collapsed = true
    if (p.description) out.description = p.description
    return out as EditorPanel
  })
  if (!ed.mode && ed.panels.length) ed.mode = 'form'
  return { editor: tidy(ed) }
}

/** The panels that hold a field (the builder's field settings). */
export const panelOfField = (t: Json, field: string): string | null => resolvePanels(editorOf(t).panels).find((p) => p.fields.includes(field))?.name ?? null

/** The layout's problems with the server's own check, in plain words (the builder's problems list). */
export function layoutProblems(t: Json): string[] {
  const ed = editorOf(t)
  if (!isObj(t.editor)) return []
  return checkLayout(ed, 'editor', t as TypeDef, editorOptions(t as TypeDef), new Set(['featuredImage', 'corrections', 'parent', 'order', 'icon', 'cover'])).map((i) => i.message)
}

/** A renamed top-level field, in the layout. */
export function renameInLayout(ed: Json, from: string, to: string): void {
  for (const k of ['lead', 'image'] as const) if (ed[k] === from) ed[k] = to
  if (Array.isArray(ed.panels)) for (const p of ed.panels) if (isObj(p) && Array.isArray(p.fields)) p.fields = p.fields.map((x: unknown) => (x === from ? to : x))
}

/** A removed top-level field leaves the canvas (that place is chosen automatically again), the properties and the panels (a panel left empty goes too). */
export function dropFromLayout(ed: Json, name: string): void {
  for (const k of ['title', 'lead', 'body', 'image'] as const) if (ed[k] === name) delete ed[k]
  if (Array.isArray(ed.properties)) ed.properties = ed.properties.filter((x: unknown) => x !== name)
  if (!Array.isArray(ed.panels)) return
  ed.panels = ed.panels.map((p: unknown) => (isObj(p) && Array.isArray(p.fields) ? { ...p, fields: p.fields.filter((x: unknown) => x !== name) } : p))
    .filter((p: unknown) => !isObj(p) || !Array.isArray(p.fields) || p.fields.length > 0)
  if (!ed.panels.length) delete ed.panels
}

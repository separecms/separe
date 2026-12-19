// Which tab shows which field when a type has the editor layout (the article canvas and panels, src/editor/layout.ts).
//  - The article canvas (title, lead, body) is on the main tab: the type's default group, else its first, else a tab of
//    its own (WRITE_TAB: "Write", or "Editor" in form mode) next to "All fields" when the type has no groups.
//  - A panel shows on the tabs panelOnTab says; its fields are in the panel there and in no form.
//  - Every other field is in the form of its tabs (all of them when the type has no groups), as before.
//  - "All fields" is the plain form with every field.
import { inGroup } from '@separecms/groups'
import { editorLayout, panelOnTab, type EditorLayout, type LayoutPanel } from '@separecms/editor-layout'
import type { FieldDef, TypeDef } from '@/lib/types'

/** The canvas tab's value when the type has no groups. */
export const WRITE_TAB = '_write'

export interface LayoutTabs {
  layout: EditorLayout<FieldDef>
  /** The editor has a canvas or panels. */
  on: boolean
  /** The tab the editor opens on: the default group, else the first, else WRITE_TAB (null: no layout). */
  mainTab: string | null
  /** The tab with the article canvas (null: not article mode). */
  canvasTab: string | null
  /** The panels on a tab (none on "All fields"). */
  panelsOn: (tab: string) => LayoutPanel<FieldDef>[]
  /** The fields of a tab's form: in the tab, not in its canvas or its panels. */
  formFields: (tab: string, fields: FieldDef[]) => FieldDef[]
  /** Does the tab show the field (in its canvas, a panel, the sidebar's summary or its form)? */
  shows: (tab: string, name: string) => boolean
}

export function layoutTabs(typeDef: TypeDef, groups: { name: string }[]): LayoutTabs {
  const layout = editorLayout(typeDef)
  const article = layout.mode === 'article'
  const grouped = groups.length > 0
  const on = article || layout.panels.length > 0
  const mainTab = on ? (grouped ? (groups.find((g) => (g as { default?: boolean }).default) ?? groups[0]).name : WRITE_TAB) : null
  const canvasTab = article ? mainTab : null
  const tabOf = (tab: string) => (grouped && tab !== WRITE_TAB ? tab : null)
  const panelsOn = (tab: string) => (tab === 'all' ? [] : layout.panels.filter((p) => panelOnTab(p, tabOf(tab))))
  const inTab = (f: FieldDef | undefined, tab: string) => !!f && (tab === 'all' || !grouped || inGroup(f, tab))
  const formFields = (tab: string, fields: FieldDef[]) => {
    if (tab === 'all' || !on) return fields
    const inPanels = new Set(panelsOn(tab).flatMap((p) => p.fields.map((f) => f.name)))
    return fields.filter((f) => inTab(f, tab) && !inPanels.has(f.name) && f !== layout.image && !(tab === canvasTab && layout.inCanvas.has(f.name)))
  }
  const shows = (tab: string, name: string) => {
    if (tab === 'all') return true
    if (tab === canvasTab && layout.inCanvas.has(name)) return true
    if (layout.image?.name === name) return true // the sidebar's summary, on every tab
    if (panelsOn(tab).some((p) => p.fields.some((f) => f.name === name))) return true
    const f = typeDef.fields.find((x) => x.name === name)
    return !!f && formFields(tab, [f]).length > 0
  }
  return { layout, on, mainTab, canvasTab, panelsOn, formFields, shows }
}

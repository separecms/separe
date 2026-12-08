// 0.28 W1: how a Portable Text input opens and closes writing mode, and where a form path points.
// The document editor provides the context (it owns the document, autosave and the URL); inputs outside a document
// editor (plugin options, dialogs) get no context and show no expand button.
import { createContext, useContext } from 'react'
import { isObj, isPortableText, localeMap, memberTypeName, pathSegments, resolveFields } from '@/lib/schema'
import type { FieldDef, MemberDef, SchemaDef, TypeDef } from '@/lib/types'

export interface WritingModeApi {
  /** Whether the field at this form path (e.g. `body`, `body.en`, `sections[2].content`) can open in writing mode. */
  canOpen: (path: string) => boolean
  open: (path: string) => void
  close: () => void
}
export const WritingModeCtx = createContext<WritingModeApi | null>(null)
export const useWritingMode = () => useContext(WritingModeCtx)

/** The query parameter that keeps writing mode open across reloads (`?write=<fieldPath>`). */
export const WRITE_PARAM = 'write'

export interface LocaleInfo { ids: string[]; defaultLocale: string }

/**
 * The Portable Text field at a form path and its current value, or null when the path does not end at one.
 * Localized fields need their locale segment (`body.en`), the way the form builds paths.
 */
export function ptFieldAt(typeDef: TypeDef, schema: SchemaDef | undefined, doc: Record<string, any> | null | undefined, path: string, loc: LocaleInfo): { field: FieldDef | MemberDef; value: unknown } | null {
  const segs = pathSegments(path)
  if (!doc || !segs.length || typeof segs[0] !== 'string') return null
  let fields: (FieldDef | MemberDef)[] | undefined = typeDef.fields
  let field: FieldDef | MemberDef | null = null
  let cur: any = doc
  let localeDone = true
  for (const s of segs) {
    if (typeof s === 'number') {
      if (!field || field.type !== 'array' || !Array.isArray(cur) || !isObj(cur[s])) return null
      const item = cur[s]
      const of: MemberDef[] = field.of ?? []
      const member = of.find((m) => memberTypeName(m) === item._type) ?? (of.length === 1 ? of[0] : undefined)
      if (!member) return null
      field = member
      cur = item
      fields = resolveFields(member, schema)
      localeDone = true
      continue
    }
    if (field?.localized && !localeDone) {
      if (!loc.ids.includes(s)) return null
      cur = localeMap(cur, loc.defaultLocale)[s]
      localeDone = true
      continue
    }
    const next: FieldDef | MemberDef | undefined = (fields ?? []).find((f) => (f as FieldDef).name === s)
    if (!next) return null
    field = next
    cur = isObj(cur) ? cur[s] : undefined
    fields = resolveFields(next, schema)
    localeDone = !next.localized
  }
  if (!field || !localeDone || !isPortableText(field)) return null
  return { field, value: cur }
}

/**
 * Set the value at a form path; returns the top-level field and its new value (for the editor's `onField`).
 * Empty values remove their key, and an emptied locale map becomes undefined, like the form does.
 */
export function setAtPath(doc: Record<string, any>, path: string, value: unknown, defaultLocale: string): { name: string; value: unknown } {
  const segs = pathSegments(path)
  const name = String(segs[0])
  const setIn = (cur: any, i: number): any => {
    if (i === segs.length) return value
    const s = segs[i]
    if (typeof s === 'number') {
      const arr = Array.isArray(cur) ? [...cur] : []
      arr[s] = setIn(arr[s], i + 1)
      return arr
    }
    // A localized value stored without its locale map counts as the default locale's value.
    const obj: Record<string, any> = isObj(cur) ? { ...cur } : cur !== undefined && cur !== null ? { [defaultLocale]: cur } : {}
    const v = setIn(obj[s], i + 1)
    if (v === undefined) delete obj[s]
    else obj[s] = v
    return Object.keys(obj).length ? obj : undefined
  }
  return { name, value: setIn(doc[name], 1) }
}

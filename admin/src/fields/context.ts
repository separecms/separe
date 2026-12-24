import { createContext, useContext } from 'react'
import type { ProjectApi } from '@/lib/api'
import type { DocumentWriteInfo, Locale, SchemaDef, TypeDef, ValidationIssue } from '@/lib/types'
import type { IntegrityIssue } from '@/lib/integrity'

export interface FormContextValue {
  pid: string
  ds: string
  papi: ProjectApi
  schema: SchemaDef
  typeDef: TypeDef
  locale: string
  locales: Locale[]
  defaultLocale: string
  issueMap: Map<string, ValidationIssue[]>
  focus: { path: string; n: number } | null
  readOnly: boolean
  /** TES-583: the write limit of the person's role on this document (its fields are read-only in `typeDef`). */
  limit?: DocumentWriteInfo
  /** TES-583: the languages whose texts the person may change, where the rest is read-only (left out: every one). */
  languages?: string[]
  doc: Record<string, any>
  /** Build an in-app link. */
  to: (...segs: (string | undefined)[]) => string
  /**
   * TES-247: translation sync of a document-level translation: the top-level fields that follow the source document,
   * the ones this translation unlinked, and the toggle (writes `_syncUnlinked`).
   */
  sync?: { fields: string[]; unlinked: string[]; sourceLang?: string; toggle: (field: string, unlink: boolean) => void }
  /**
   * 0.44 (TES-421): the document is in one language (a document-level i18n type). `localized` has no effect then: its
   * fields, and object types such as `seo`, hold one value, edited without locale badges.
   */
  oneLanguage?: boolean
  /** 0.44 (TES-424): set a top-level field of the document (a primary item's built-in field, next to its array). */
  setField?: (name: string, value: unknown) => void
  /** TES-514: stored values that do not fit their field, by index path; the field shows "Invalid value" with Reset value. */
  integrity?: Map<string, IntegrityIssue>
  /** When the last edit of this editor was saved (ms): what plugins ask the server about the stored draft follows it. */
  savedAt?: number | null
  /**
   * An input that batches its edits (the Portable Text editor) says it holds some (`on`) and that it handed them over:
   * the save indicator, a save and closing the tab count them as unsaved meanwhile.
   */
  editing?: (key: string, on: boolean) => void
  /** The document has a published version (2026-12-04: its slug is locked, and changing it warns that links break). */
  published?: boolean
  /** A settings form, not a document: its lists have no copy and paste, and an item is named by its own title. */
  settings?: boolean
}

/**
 * 0.44 (TES-423): the documents already in an array of references, so a row's picker shows them as added instead of
 * offering them again. `null` outside such an array, or when the array allows repeats (`unique: false`).
 */
export const RefListCtx = createContext<Set<string> | null>(null)
export const FormCtx = createContext<FormContextValue | null>(null)
export const useForm = () => useContext(FormCtx)!

/** TES-164: translation completeness, shown as locale dots and its own popover section instead of warning badges. */
const TRANSLATION_CODES = new Set(['missing_translation', 'localization_shape'])
export const isTranslationIssue = (i: Pick<ValidationIssue, 'code'>) => TRANSLATION_CODES.has(i.code)

export function issueIndex(v?: { errors: ValidationIssue[]; warnings: ValidationIssue[] }) {
  const map = new Map<string, ValidationIssue[]>()
  for (const i of [...(v?.errors ?? []), ...(v?.warnings ?? [])]) {
    if (!map.has(i.path)) map.set(i.path, [])
    map.get(i.path)!.push(i)
  }
  return map
}
export const focusWithin = (focus: FormContextValue['focus'], path: string) =>
  !!focus?.path && (focus.path === path || focus.path.startsWith(path + '.') || focus.path.startsWith(path + '['))

/** All issues at or below a path. */
export function issuesUnder(map: Map<string, ValidationIssue[]>, path: string) {
  const out: ValidationIssue[] = []
  for (const [p, list] of map) if (p === path || p.startsWith(path + '.') || p.startsWith(path + '[')) out.push(...list)
  return out
}

export interface WidgetProps<T = any> {
  field: any
  value: T
  onChange: (v: T | undefined) => void
  path: string
  id: string
  readOnly?: boolean
  level?: number
  /**
   * 0.54 (TES-443): `property` = the compact presentation of a Notion-style page's property rows and database cells:
   * quiet borderless inputs, pills and chips, pickers that are bottom sheets on phones. Inputs without a compact
   * presentation are never rendered with it (Field opens them in a side sheet instead; fields/properties/model.ts
   * `propertyKind` lists the ones that have one).
   */
  variant?: 'form' | 'property'
  /** 0.54: focus the input (or open its picker) on mount, e.g. a property just added from "+ Add property". */
  autoFocus?: boolean
}

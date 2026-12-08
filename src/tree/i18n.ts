// TES-412: translatable page trees (a `tree` type with `i18n: "document"`). Each language has its own tree: a page's
// parent is a page in the same language (validated as tree_parent_language, src/taxonomy/validate.ts). This module holds
// the language helpers the tree service and the translate action share: which languages a page's translation group
// has, where a new translation goes (under the translation of its source's parent), and the structure sync that copies
// parents and order from one language onto the translations.
import type { Doc } from '../query/index.ts'
import type { Obj } from '../lib/json.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { baseOf } from '../lib/names.ts'


/** A page's language (documents without `_lang` are in the default locale). */
export const pageLang = (d: Obj, defaultLocale: string): string => (typeof d._lang === 'string' && d._lang ? d._lang : defaultLocale)

/** The translation group of a page: its source's base id (the source itself has no `_translationOf`). */
export const groupOf = (d: Obj): string => (typeof d._translationOf === 'string' && d._translationOf ? d._translationOf : baseOf(String(d._id)))

export interface TranslationIndex {
  /** The page of a group in a language (base id), if it exists. */
  find(group: string, lang: string): Doc | undefined
  /** The languages a page's group has, sorted. */
  languagesOf(d: Obj): string[]
}

/** Groups of the current pages of one type (all languages). `docs` are current versions with base ids (a drafts view). */
export function translationIndex(docs: Iterable<Doc>, defaultLocale: string): TranslationIndex {
  const byGroup = new Map<string, Map<string, Doc>>()
  for (const d of docs) {
    const g = groupOf(d)
    let m = byGroup.get(g)
    if (!m) byGroup.set(g, (m = new Map()))
    m.set(pageLang(d, defaultLocale), d)
  }
  const langs = new Map<string, string[]>()
  return {
    find: (group, lang) => byGroup.get(group)?.get(lang),
    languagesOf: (d) => {
      const g = groupOf(d)
      let l = langs.get(g)
      if (!l) langs.set(g, (l = [...(byGroup.get(g)?.keys() ?? [])].sort()))
      return l
    },
  }
}

/**
 * Where a new translation of `source` into `lang` goes: under the translation of the source's parent when that exists
 * (`parent`), at the top level when the source is a top-level page, or at the top level with `untranslated` set to the
 * source's parent id when that parent has no translation in `lang` yet.
 */
export function translatedParent(source: Obj, lang: string, pages: Iterable<Doc>, defaultLocale: string): { parent: string | null; untranslated?: string } {
  const p = parentOf(source)
  if (!p) return { parent: null }
  const docs = [...pages]
  const parentDoc = docs.find((d) => baseOf(d._id) === p)
  if (!parentDoc) return { parent: null, untranslated: p }
  const hit = translationIndex(docs, defaultLocale).find(groupOf(parentDoc), lang)
  return hit ? { parent: baseOf(hit._id) } : { parent: null, untranslated: p }
}

export interface StructureChange { id: string; lang: string; source: string; parent?: { from: string | null; to: string | null }; order?: { from: number | null; to: number | null } }
export interface StructureSkip { id: string; lang: string; source: string; code: 'parent_not_translated'; parent: string; message: string }

/**
 * The patches that give the translations in `to` the structure of their sources in `from`: the parent becomes the
 * translation of the source's parent (null at the top level), the order the source's order. `only` limits it to these
 * source pages; `overlay` applies planned changes to the sources first (a move in the same transaction).
 */
export function structurePatches(all: Doc[], o: { from: string; to: string[]; only?: Set<string>; overlay?: Map<string, { set: Obj; unset: string[] }>; orderable: boolean; defaultLocale: string }) {
  const loc = o.defaultLocale
  const current = (d: Doc): Doc => {
    const p = o.overlay?.get(baseOf(d._id))
    if (!p) return d
    const next: Doc = { ...d, ...p.set }
    for (const k of p.unset) delete next[k]
    return next
  }
  const docs = all.map(current)
  const idx = translationIndex(docs, loc)
  const byId = new Map(docs.map((d) => [baseOf(d._id), d]))
  const patches: { id: string; set: Obj; unset: string[] }[] = []
  const changes: StructureChange[] = []
  const skipped: StructureSkip[] = []
  let untranslated = 0
  for (const s of docs) {
    const sid = baseOf(s._id)
    if (pageLang(s, loc) !== o.from || (o.only && !o.only.has(sid))) continue
    const sp = parentOf(s)
    const sParent = sp ? byId.get(sp) : undefined
    for (const lang of o.to) {
      const t = idx.find(groupOf(s), lang)
      if (!t) { untranslated++; continue }
      const tid = baseOf(t._id)
      let parent: string | null = null
      if (sp) {
        const tp = sParent ? idx.find(groupOf(sParent), lang) : undefined
        if (!tp) {
          skipped.push({ id: tid, lang, source: sid, code: 'parent_not_translated', parent: sp,
            message: `${tid} stays where it is: the parent of ${sid} (${sp}) has no ${lang} translation` })
          continue
        }
        parent = baseOf(tp._id)
      }
      const set: Obj = {}
      const unset: string[] = []
      const change: StructureChange = { id: tid, lang, source: sid }
      const curParent = parentOf(t)
      if (curParent !== parent) {
        if (parent) set.parent = { _type: 'reference', _ref: parent }
        else unset.push('parent')
        change.parent = { from: curParent, to: parent }
      }
      if (o.orderable) {
        const want = typeof s.order === 'number' ? s.order : null
        const have = typeof t.order === 'number' ? t.order : null
        if (want !== have) {
          if (want === null) unset.push('order')
          else set.order = want
          change.order = { from: have, to: want }
        }
      }
      if (Object.keys(set).length || unset.length) { patches.push({ id: tid, set, unset }); changes.push(change) }
    }
  }
  return { patches, changes, skipped, untranslated }
}

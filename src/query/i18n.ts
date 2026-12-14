// WS-C: GROQ-lite helpers for locales and document-level translations.
//   separe::locale(value, $lang)      localized value with per-locale fallbacks, then the default locale
//   separe::translation(id, $lang)    the document of id's translation group in $lang (fallback chain honoured)
//   separe::translations(id)          every document of id's translation group (source first)
import type { DatasetView, Doc } from './evaluate.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { baseOf } from '../lib/names.ts'
import { onViewCarry } from './views.ts'

export interface LocaleEnv { defaultLocale?: string; fallbacks?: Record<string, string[]> }

/** `lang`, then its fallback chain, then the default locale (deduped). */
export function localeChain(lang: unknown, env: LocaleEnv): string[] {
  const out: string[] = []
  const push = (l: unknown) => { if (typeof l === 'string' && l && !out.includes(l)) out.push(l) }
  push(lang)
  if (typeof lang === 'string') for (const l of env.fallbacks?.[lang] ?? []) push(l)
  push(env.defaultLocale)
  return out
}

export function localeValue(a: unknown, lang: unknown, env: LocaleEnv): unknown {
  if (!isObj(a)) return a ?? null
  for (const l of localeChain(lang, env)) if (a[l] != null) return a[l]
  const first = Object.values(a).find((v) => v != null)
  return first ?? null
}

/** The group root (base id) a document belongs to: its `_translationOf`, else its own base id. */
export const groupRootOf = (doc: Obj): string => (typeof doc._translationOf === 'string' ? doc._translationOf : baseOf(String(doc._id)))

// Translation groups per view (a view is one store generation, so a WeakMap cache is safe).
const groupCache = new WeakMap<DatasetView, Map<string, Doc[]>>()
/** The group a document is in, or undefined: documents without `_translationOf` or `_lang` are in none. */
const rootOf = (d: Doc): string | undefined => (typeof d._translationOf === 'string' || typeof d._lang === 'string' ? groupRootOf(d) : undefined)
function groups(view: DatasetView): Map<string, Doc[]> {
  let g = groupCache.get(view)
  if (g) return g
  g = new Map()
  for (const d of view.all()) {
    const root = rootOf(d)
    if (!root) continue
    let l = g.get(root)
    if (!l) g.set(root, (l = []))
    if (root === baseOf(d._id)) l.unshift(d)
    else l.push(d)
  }
  groupCache.set(view, g)
  return g
}

// TES-757: the groups follow the views over a write. Only the groups of the documents that changed are made again,
// from their members that stay and the ones that came, in the order a build has: the group's root versions first (the
// last one in the view's order first), then the translations in the view's order.
onViewCarry((from, to, delta, order) => {
  const g = groupCache.get(from)
  if (!g) return
  groupCache.delete(from)
  const touched = new Set<string>()
  for (const d of [...delta.removed, ...delta.added]) { const r = rootOf(d); if (r) touched.add(r) }
  const gone = new Set(delta.removed)
  for (const root of touched) {
    const members = (g.get(root) ?? []).filter((d) => !gone.has(d))
    for (const d of delta.added) if (rootOf(d) === root) members.push(d)
    if (!members.length) { g.delete(root); continue }
    const roots = members.filter((d) => baseOf(d._id) === root).sort((a, b) => order(b) - order(a))
    const rest = members.filter((d) => baseOf(d._id) !== root).sort((a, b) => order(a) - order(b))
    g.set(root, [...roots, ...rest])
  }
  groupCache.set(to, g)
})

function groupOf(idOrDoc: unknown, view: DatasetView): Doc[] {
  const id = isObj(idOrDoc) ? idOrDoc._id : idOrDoc
  if (typeof id !== 'string') return []
  const doc = view.byId(id) ?? view.byId(baseOf(id))
  if (!doc) return []
  const root = groupRootOf(doc)
  return groups(view).get(root) ?? [doc]
}

export function translationOf(idOrDoc: unknown, lang: unknown, view: DatasetView, env: LocaleEnv): Doc | null {
  const group = groupOf(idOrDoc, view)
  for (const l of localeChain(lang, env)) {
    const hit = group.find((d) => (d._lang ?? env.defaultLocale) === l)
    if (hit) return hit
  }
  return null
}

export const translationsOf = (idOrDoc: unknown, view: DatasetView): Doc[] => groupOf(idOrDoc, view)

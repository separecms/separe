// Resolves loose term keys (id, code or slug, as sent by agents, REST clients and CSV imports) to term ids.
import { isObj, type Obj } from '../lib/json.ts'
import { contentSlugBase } from '../lib/text.ts'
import { baseOf } from '../lib/names.ts'

/** Uncapped slug of a term key (the algorithm of slug fields, src/lib/text.ts; TES-750: in any script). */
export const slugKey = contentSlugBase

interface Keys { ids: Set<string>; code: Map<string, string>; codeCi: Map<string, string>; slug: Map<string, string>; merged: Map<string, string> }

type TermResolver = (taxonomy: string, key: string) => string | undefined

/**
 * Builds a resolver over a document source (raw rows: drafts and published). Lookups are lazy per taxonomy and
 * read the source at first use, so terms created earlier in the same transaction resolve too.
 * Order: exact id → exact code → slug → case-insensitive code → slugified key. Redirect aliases (`mergedInto`) are followed.
 */
export function termResolver(docs: () => Iterable<Obj>, defaultLocale?: string): TermResolver {
  const byTax = new Map<string, Keys>()
  const keys = (tax: string): Keys => {
    let k = byTax.get(tax)
    if (k) return k
    k = { ids: new Set(), code: new Map(), codeCi: new Map(), slug: new Map(), merged: new Map() }
    for (const d of docs()) {
      if (d._type !== tax) continue
      const id = baseOf(String(d._id))
      k.ids.add(id)
      if (typeof d.code === 'string' && d.code) { k.code.set(d.code, id); k.codeCi.set(d.code.toLowerCase(), id) }
      const slug = isObj(d.slug) ? d.slug.current : d.slug
      if (typeof slug === 'string' && slug) k.slug.set(slug, id)
      else {
        const title = isObj(d.title) ? (defaultLocale ? d.title[defaultLocale] : undefined) ?? Object.values(d.title)[0] : d.title
        if (typeof title === 'string' && title && slugKey(title)) k.slug.set(slugKey(title), id)
      }
      if (isObj(d.mergedInto) && typeof d.mergedInto._ref === 'string') k.merged.set(id, d.mergedInto._ref)
    }
    byTax.set(tax, k)
    return k
  }
  return (tax, raw) => {
    const key = baseOf(String(raw).trim())
    if (!key) return undefined
    const k = keys(tax)
    let id = k.ids.has(key) ? key : k.code.get(key) ?? k.slug.get(key) ?? k.codeCi.get(key.toLowerCase()) ?? k.slug.get(slugKey(key))
    for (let i = 0; id && k.merged.has(id) && i < 10; i++) id = k.merged.get(id)
    return id
  }
}

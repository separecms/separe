// ⌘K palette helpers. TES-341: documents are searched on the server only when the person types (the empty palette
// lists places, not documents); pages, settings, types and actions are matched here with the same word rules, and the
// matches are highlighted. TES-432: documents through the search engine, plus a document id typed as it is.
import type { TypeDef } from './types'
import { mediaSelectExpr, titleSelectExpr } from './preview'
import { isSearchIndexed, type SearchRequest } from './search'
import { searchExprs, searchTerms } from './doclist'

export const PALETTE_MATCHES = 50

/** Slug of a palette row (for display and the item's filter value). */
function slugExpr(types: TypeDef[]): string {
  const exprs = new Set<string>()
  for (const t of types) for (const f of t.fields) if (f.type === 'slug') exprs.add(f.localized ? `separe::locale(${f.name}, $lang).current` : `${f.name}.current`)
  return exprs.size ? `coalesce(${[...exprs].join(', ')})` : 'null'
}

/** The fields of a palette row, as a GROQ-lite projection of the found documents. */
function paletteProjection(types: TypeDef[]): string {
  return `{_id, _type, _updatedAt, "_visibility": coalesce(_visibility, _inheritedVisibility), "title": ${titleSelectExpr(types)}, "slug": ${slugExpr(types)}, "media": ${mediaSelectExpr(types)}}` // 0.43 (TES-413): the featured image
}

/**
 * TES-432: the palette's document search, through the server's search engine (ranked, typo tolerant, with highlights).
 * The server answers with the caller's access: types outside a role's read scope and private types the caller may not
 * read are never searched or counted.
 */
export function paletteSearch(types: TypeDef[], search: string, lang: string): SearchRequest | null {
  const indexed = types.filter(isSearchIndexed)
  if (!words(search).length || !indexed.length) return null
  return { q: search.trim(), types: indexed.map((t) => t.name), perspective: 'drafts', pageSize: PALETTE_MATCHES, projection: paletteProjection(indexed), params: { lang } }
}

/** Form submissions are not in the search index: the palette finds them by title, slug and id (each word a prefix). */
export function paletteFormQuery(types: TypeDef[], search: string, lang: string): { query: string; params: Record<string, unknown> } | null {
  const forms = types.filter((t) => !isSearchIndexed(t))
  const q = searchTerms(search)
  if (!q || !forms.length) return null
  return {
    query: `*[_type in $types && [${searchExprs(forms).join(', ')}] match $q] | order(_updatedAt desc)[0...${PALETTE_MATCHES}]${paletteProjection(forms)}`,
    params: { types: forms.map((t) => t.name), lang, q },
  }
}

/** A document id typed into the palette ("post-12", "drafts.welcome") is looked up too (ids are not searched as words). */
export function paletteIdQuery(types: TypeDef[], search: string, lang: string): { query: string; params: Record<string, unknown> } | null {
  const id = search.trim().replace(/^drafts\./, '')
  if (!types.length || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{2,127}$/.test(id) || !/[-_.0-9]/.test(id)) return null
  return { query: `*[_type in $types && _id == $id][0...1]${paletteProjection(types)}`, params: { types: types.map((t) => t.name), id, lang } }
}

/** Lower-cased words of a search (letters and digits). */
export function words(search: string): string[] {
  return search.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8)
}

/**
 * How well a destination matches the typed words: 0 = no match. Every word must appear in the label or the
 * keywords; a label that starts with the search ranks first, then labels with a word starting with it.
 */
export function matchScore(search: string, label: string, keywords = ''): number {
  const ws = words(search)
  if (!ws.length) return 0
  const l = label.toLowerCase()
  const hay = `${l} ${keywords.toLowerCase()}`
  // A plural finds the singular too ("tokens" → "New API token").
  if (!ws.every((w) => hay.includes(w) || (w.length > 3 && w.endsWith('s') && hay.includes(w.slice(0, -1))))) return 0
  if (l.startsWith(search.trim().toLowerCase())) return 4
  const lw = words(l)
  if (ws.every((w) => lw.some((x) => x.startsWith(w)))) return 3
  if (ws.every((w) => l.includes(w))) return 2
  return 1
}

/** Splits text into plain and matched parts (odd indexes are matches) for highlighting. */
export function highlightParts(text: string, search: string): string[] {
  const ws = words(search).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!text || !ws.length) return [text]
  return text.split(new RegExp(`(${ws.sort((a, b) => b.length - a.length).join('|')})`, 'giu'))
}

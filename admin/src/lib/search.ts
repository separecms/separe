// TES-432: the search engine's answers (POST /p/:pid/v1/search/:dataset; docs/guides/search.md) and their snippets.
// Snippets come HTML escaped with the matched words in <mark>; snippetParts turns them into text parts, so the Studio
// renders them as React text (never as HTML).

export interface SearchHighlight { path: string; snippet: string }

/**
 * The search index holds documents of this type: form submissions (a type with a `form` block) are personal data and
 * are not indexed; lists and the palette search them by their fields (GROQ `match`), as Submissions does.
 */
export const isSearchIndexed = (t: { form?: unknown }): boolean => !t.form
export interface SearchHit<D = unknown> {
  id: string
  type: string
  lang: string
  title: string
  score: number
  updatedAt: string | null
  highlights: SearchHighlight[]
  document?: D
}
export type SearchFacet = 'type' | 'language' | 'site' | 'terms'
export interface SearchAnswer<D = unknown> {
  query: string
  perspective: 'published' | 'drafts'
  matched: 'words' | 'typos' | 'substring' | 'none'
  corrections?: { word: string; matches: string[] }[]
  capped?: boolean
  hits: SearchHit<D>[]
  page: number
  pageSize: number
  total: number
  pages: number
  facets?: Partial<Record<SearchFacet, { value: string; count: number; title?: string }[]>>
  indexing?: { done: number; total: number } | true
}
export interface SearchRequest {
  q: string
  types?: string[]
  languages?: string[]
  site?: string
  terms?: string[]
  perspective?: 'published' | 'drafts'
  facets?: SearchFacet[]
  filter?: string
  projection?: string
  params?: Record<string, unknown>
  typos?: boolean
  page?: number
  pageSize?: number
  sort?: 'relevance' | 'updatedAt' | 'title'
  order?: 'asc' | 'desc'
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m)

/** A snippet as text parts: `mark` for the matched words. */
export function snippetParts(snippet: string): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = []
  for (const [i, part] of snippet.split(/<\/?mark>/).entries()) if (part) out.push({ text: unescape(part), mark: i % 2 === 1 })
  return out
}

/**
 * TES-849: the parts of a snippet that start near its first match: when more than `lead` characters come before it (about a third of a narrow list),
 * they give way to "…" and the words just before the match, so a one-line snippet cut at its end still shows the match.
 */
export function focusParts(parts: { text: string; mark: boolean }[], lead = 24): { text: string; mark: boolean }[] {
  const first = parts.findIndex((p) => p.mark)
  if (first <= 0) return parts
  const before = parts.slice(0, first).map((p) => p.text).join('')
  if (before.length <= lead) return parts
  const tail = before.slice(before.length - lead)
  const word = tail.search(/\s\S/) // start at a word, not in the middle of one
  return [{ text: `…${word >= 0 && word < lead - 8 ? tail.slice(word + 1) : tail.trimStart()}`, mark: false }, ...parts.slice(first)]
}

/** The snippet's text without marks. */
export const snippetText = (snippet: string): string => snippetParts(snippet).map((p) => p.text).join('')

/** The highlight to show under a title: the first one that is not the title itself. */
export function contextSnippet(highlights: SearchHighlight[] | undefined, title: string): string | undefined {
  return highlights?.find((h) => snippetText(h.snippet).trim() !== title.trim())?.snippet
}

/**
 * The search of a form's reference picker (reference and link fields): without text the picker lists the 200 most
 * recently updated documents of its types; with text it also asks the search engine, so a document older than those
 * 200 is found too (as TES-674 did for the Query builder's picker). `filter` is the field's own GROQ filter
 * (options.filter). Form submissions are not in the index: they stay in the list only. Null: nothing to ask.
 */
export function referenceSearch(o: { q: string; types: { name: string; form?: unknown }[]; filter?: string; params?: Record<string, unknown>; projection: string; pageSize?: number }): SearchRequest | null {
  const q = o.q.trim()
  const types = o.types.filter(isSearchIndexed).map((t) => t.name)
  if (!q || !types.length) return null
  return { q, types, perspective: 'drafts', ...(o.filter ? { filter: `(${o.filter})` } : {}), params: o.params ?? {}, projection: o.projection, pageSize: o.pageSize ?? 30 }
}

/** A reference picker's options: the listed documents, then the search's matches that are not among them (by document id). */
export function mergeReferenceOptions<T extends { _id: string }>(listed: T[], found: T[]): T[] {
  const base = (id: string) => id.replace(/^drafts\./, '')
  const seen = new Set(listed.map((d) => base(d._id)))
  return [...listed, ...found.filter((d) => !seen.has(base(d._id)) && !!seen.add(base(d._id)))]
}

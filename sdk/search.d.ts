// separe/search (TES-432): helpers for a website's search page. The search itself is `client.search(q, options)`.
import type { SearchOptions } from './index.js'

export interface HighlightPart { text: string; mark: boolean }
/** A snippet (HTML escaped, matched words in `<mark>`) as text parts, to render the marks without HTML. */
export declare function highlightParts(snippet: string): HighlightPart[]
/** A snippet without its marks, as plain text. */
export declare function snippetText(snippet: string): string

/** What a search page's URL carries. */
export interface SearchPageState { q?: string; page?: number; type?: string | string[]; language?: string; site?: string; term?: string | string[] }
type ParamsLike = URLSearchParams | Record<string, string | string[] | undefined>
/** A search page's URL (`?q=&page=&type=&language=&site=&term=`) as `client.search` options (`q` and `page` always set). */
export declare function readSearchParams<D extends Partial<SearchOptions> = {}>(params: ParamsLike | undefined | null, defaults?: D): D & SearchOptions & { q: string; page: number }
/** The URL of a search page state (`page` 1 and empty values are left out). */
export declare function searchHref(path: string, state?: SearchPageState): string

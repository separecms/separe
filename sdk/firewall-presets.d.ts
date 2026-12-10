import type { FirewallRule } from './firewall.js'
import type { AiCategory } from './ai-bots.js'

export declare const LISTS_VERSION: string
export declare const UA_LISTS: Record<'ai-training' | 'ai-search' | 'ai-assistants' | 'scrapers' | 'tools', string[]>
/** Categories of list entries: the AI categories (sdk/ai-bots.js) plus `http-library`, `seo`, `scanner`, `browser-automation`, `scraper`. */
export type EntryCategory = AiCategory | 'http-library' | 'seo' | 'scanner' | 'browser-automation' | 'scraper'
export declare const CATEGORY_LIST: Record<EntryCategory, keyof typeof UA_LISTS>
/** The category of a list entry (built-in entries from the AI catalogue or the scrapers table). */
/** The AI catalogue category of a list entry (`/regex/` entries by their literal text), or null. */
export declare function catalogueCategory(pattern: string): AiCategory | null
export declare function entryCategory(list: keyof typeof UA_LISTS, pattern: string): EntryCategory
export interface FirewallPreset { title: string; description: string; /** One line on what turning it on costs (AI presets). */ tradeoff?: string; tradeoffLevel?: 'info' | 'warning'; scopes: ('instance' | 'project')[]; rules: FirewallRule[] }
export declare const PRESETS: Record<'ai-training' | 'ai-search' | 'empty-ua' | 'strict-anonymous-queries' | 'protect-forms' | 'protect-sign-in' | 'secret-file-probes', FirewallPreset>
/** Paths vulnerability scanners probe for (rule path patterns), and the match that holds them outside Separe's own paths. */
export declare const PROBE_PATHS: string[]
export declare const PROBE_MATCH: { routeGroup: ('other' | 'studio')[]; path: string[] }

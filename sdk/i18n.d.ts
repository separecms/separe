// TES-247 / TES-248: dictionary, redirect and pathname helpers (zero dependencies).

/** A dictionary message: a string with `{name}` placeholders, or plural forms picked by `count`. */
export type DictionaryMessage = string | Partial<Record<'zero' | 'one' | 'two' | 'few' | 'many' | 'other', string>>
export type MessageParams = Record<string, string | number | null | undefined>

export declare const PLURAL_CATEGORIES: readonly ['zero', 'one', 'two', 'few', 'many', 'other']
export declare const DICTIONARY_KEY_RE: RegExp
export declare function placeholdersOf(message: DictionaryMessage): string[]
export declare function formatMessage(message: DictionaryMessage, params?: MessageParams, locale?: string): string

export interface Translator<K extends string = string> {
  /** A missing key returns `fallback` formatted with `params` (0.15), or the key itself. */
  (key: K, params?: MessageParams | null, fallback?: string): string
  has(key: string): boolean
  locale: string
  messages: Record<string, DictionaryMessage>
}
/** WS-I 0.15: what a missing-key reporter receives: the fallback text and the param names (never their values). */
export interface MissingKeyInfo { defaultValue?: string; params?: string[]; description?: string }
export interface MissingKeyReporter {
  /** Queue a key (once per session); sent after `delay` ms with other keys, at most 100 per request. */
  report(key: string, info?: MissingKeyInfo): void
  /** Send what is queued now (e.g. at the end of a build or a test). */
  flush(): Promise<void>
  /** False when created disabled, or after a 401/403/404 answer. */
  readonly enabled: boolean
  pending(): number
}
export interface MissingKeyReporterOptions {
  /** Off unless true. Typical: `enabled: process.env.NODE_ENV === 'development'`. */
  enabled?: boolean
  /** A `createClient()` client; with `token` (a `dictionary:register` token). */
  client?: { registerDictionaryKeys(keys: unknown[], options?: { token?: string; source?: 'auto' | 'extract'; lang?: string }): Promise<unknown> }
  token?: string
  /** Instead of `client`: POST `{ keys, source, lang? }` to this URL (a same-origin route that adds the token on the server). */
  endpoint?: string
  /** Language of the fallback texts (default: the project's default language). */
  lang?: string
  /** Debounce in ms (default 1000). */
  delay?: number
  /** Most keys reported per session (default 500). */
  maxKeys?: number
  fetch?: typeof fetch
  headers?: Record<string, string>
  onRegistered?: (result: { created: string[]; existing: string[] } | any) => void
  onError?: (error: unknown) => void
}
export declare function createMissingKeyReporter(options?: MissingKeyReporterOptions): MissingKeyReporter

export declare function createTranslator<K extends string = string>(messages: Record<string, DictionaryMessage> | null | undefined, options?: {
  locale?: string
  /** Called for every missing key (each call, not deduplicated). */
  onMissing?: (key: string, info: { fallback?: string; params?: MessageParams }) => void
  /** WS-I 0.15: register missing keys in the dictionary (a `createMissingKeyReporter()` result, or a function). */
  report?: MissingKeyReporter | ((key: string, info: MissingKeyInfo) => void) | null
}): Translator<K>

export type RedirectStatus = 301 | 302 | 307 | 308
/** A managed redirect (redirect manager, routing snapshot). */
export interface Redirect {
  id?: string
  from: string
  to: string
  status?: RedirectStatus
  match?: 'exact' | 'regex'
  /** '' or missing = every site. */
  site?: string
  /** '' or missing = every language. */
  lang?: string
  enabled?: boolean
}
export interface CompiledRedirects { exact: Map<string, unknown[]>; regex: unknown[] }
export declare const REDIRECT_STATUSES: readonly RedirectStatus[]
export declare function redirectKey(path: string): string
/** The query parameters of an exact redirect source (`/?p=101` → [["p", "101"]]), sorted. */
export declare function redirectSourceQuery(from: string): [string, string][]
/** The comparison key of an exact redirect source: the path's key plus its sorted query. */
export declare function redirectSourceKey(from: string): string
export declare function checkRedirect(r: unknown): { field: string; message: string }[]
export declare function compileRedirects(list: Redirect[] | null | undefined): CompiledRedirects
export declare function matchRedirect(compiled: CompiledRedirects | null | undefined, request: { path: string; site?: string; lang?: string }): { to: string; status: RedirectStatus; id: string } | null
export declare function redirectLoops(list: Redirect[]): { loops: { ids: string[]; paths: string[] }[]; chains: { id: string; hops: number; paths: string[] }[] }

export declare function matchPathname(pattern: string, path: string): Record<string, string> | null
export declare function fillPathname(pattern: string, params?: Record<string, string | number>): string

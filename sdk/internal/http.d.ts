// Internal (not a package entry point): types of the HTTP plumbing the SDK's clients share (used by tests).
export { SepareClientError } from '../index.js'
export declare const DEFAULT_CLIENT_NAME: string
export declare const REQUEST_TAG_RE: RegExp
export declare function normalizeTagPrefix(prefix: string | undefined | null): string | undefined
export declare function normalizeClientName(name: string | undefined | null): string
export declare function requestTag(prefix: string | undefined, tag: string | null | undefined): string | undefined
export declare function withTag(url: string, tag: string | undefined): string
export declare function needsPreflight(init?: { method?: string; headers?: Record<string, string> }): boolean
export declare function withClientHeader<T extends { method?: string; headers?: Record<string, string> }>(init: T, clientName: string | undefined, inBrowser?: boolean): T & { headers: Record<string, string> }
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>

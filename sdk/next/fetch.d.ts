// Internal module (not a package entry point): the data half of defineLive() from separe/next/live.
import type { DefineLiveOptions } from './live.js'
import type { SepareFetchHelpers } from './index.js'
export declare function createFetchHelpers(options: Omit<DefineLiveOptions, 'browserToken'>): SepareFetchHelpers
export declare function loadDraftMode(): Promise<(() => Promise<{ isEnabled: boolean; enable(): void; disable(): void }>) | null>
export { inferTypes, isTypedQuery, previewPerspective } from './index.js'
/** The props defineLive() hands to the client <SepareLive/> (only these reach the browser). */
export declare function liveProps(config: { apiHost: string; projectId: string; dataset: string; apiVersion?: string; useProjectHostname?: boolean; requestTagPrefix?: string }, options?: { draft?: boolean; browserToken?: string; tagPrefix?: string }): {
  apiHost: string; useProjectHostname: boolean | undefined; projectId: string; dataset: string; apiVersion: string | undefined; tagPrefix: string | undefined; requestTagPrefix: string | undefined; includeDrafts: boolean; token: string | undefined
}

// Types for scripts/env-reference.mjs (used by test/config.test.ts).
export declare const ENV_PAGE: string
export declare const START: string
export declare const END: string
/** The Markdown of the generated variable list (without the markers). */
export declare function renderEnvReference(env: Record<string, { type: string; group: string; description: string; default?: string | number | boolean; external?: true; internal?: true }>): string
/** The page with the generated block replaced, or null when the markers are missing. */
export declare function withEnvReference(page: string, env: Parameters<typeof renderEnvReference>[0]): string | null

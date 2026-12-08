// Types for scripts/check-plugin-versions.mjs (used by test/plugin-versions.test.ts).
export interface PluginCheckError { plugin: string; message: string; fix: string }
export declare const HARD_CODED_VERSION: RegExp
export declare function ignoredPluginPath(rel: string): boolean
export declare function lastReleaseTag(root: string): string | null
export declare function changedPluginFiles(root: string, ref: string): string[]
export declare function checkPlugins(root: string, opts?: { since?: string | false }): { plugins: string[]; errors: PluginCheckError[]; notes: string[] }

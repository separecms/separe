// Types for scripts/check-docs-coverage.mjs (used by test/docs-coverage.test.ts).
export interface ErrorHelper { name: string; index: number; exported: boolean }
export interface Route { method: string; path: string }
export declare function filesUnder(dir: string, exts?: string[]): string[]
export declare function stripComments(src: string): string
export declare function callArgs(src: string, open: number): string[]
export declare function codeLiterals(expr: string | undefined): string[]
export declare function errorHelpers(src: string): ErrorHelper[]
export declare function errorCodesIn(src: string, helpers?: ErrorHelper[]): Set<string>
export declare function backtickedTokens(md: string): Set<string>
export declare function envVarsIn(src: string): Set<string>
export declare function mcpToolsIn(src: string): Set<string>
export declare function routesIn(src: string): Route[]
export declare function expandBraces(path: string): string[]
export declare function documentedPaths(md: string): string[]
export declare function pathCovers(doc: string, route: string): boolean
export declare function cliDocumented(md: string, command: string, sub?: string): boolean
export declare function navIds(src: string): string[]
export declare function toolHelp(src: string): Map<string, string>
export declare function runtimeSurface(): Promise<{ routes: (Route & { file: string })[]; tools: { name: string; file: string }[] }>

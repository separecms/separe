// Types for scripts/e2e-map.mjs (used by e2e/support/fixtures.ts, e2e/global-teardown.ts and test/gates-plan.test.ts).
export interface SpecUsage { files: string[]; api: string[]; at: string; commit: string | null }
export interface UsageMap { version: number; updated: string | null; specs: Record<string, SpecUsage> }
export interface CoverageEntry { url: string; source?: string; functions: { functionName: string; ranges: { startOffset: number; endOffset: number; count: number }[] }[] }
export declare const MAP_FILE: string
export declare const MAP_VERSION: number
export declare function readMap(file?: string): UsageMap
export declare function specName(file: string): string
export declare function normalizePath(pathname: string, pid?: string | null): string
export declare class Recorder {
  request(spec: string, url: string, origin: string, pid?: string | null): void
  coverage(spec: string, entries: CoverageEntry[]): void
  flush(dir: string): void
}
export declare function mergeRun(opts: { usageDir: string; root: string; file?: string; commit?: string | null; now?: Date }): number

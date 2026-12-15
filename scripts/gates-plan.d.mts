// Types for scripts/gates-plan.mjs (used by test/gates-plan.test.ts).
import type { Repo } from './gates-deps.mjs'
import type { UsageMap } from './e2e-map.mjs'
export declare const CORE_SPECS: string[]
export interface Plan { e2e: Map<string, string[]>; pgE2e: Map<string, string[]>; broad: { file: string; why: string }[]; pg: { file: string; why: string }[]; docker: string[]; notes: string[] }
export declare function planFor(input: { changed: string[]; repo: Repo; map: UsageMap; specs: string[]; sqlOf?: (f: string) => boolean }): Plan
export declare function areaTokens(file: string): string[]
export declare function allSpecs(root?: string): string[]
export declare function changedFiles(base: string): string[]
export declare function resolveBase(since?: string | null): { ref: string; why: string }
export declare function greenFile(root?: string): string

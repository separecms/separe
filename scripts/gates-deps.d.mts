// Types for scripts/gates-deps.mjs (used by test/gates-cache.test.ts).
export interface TestInputs { paths: string[]; markers: string[]; git: 'tags' | 'full' | null; unsure: boolean }
export interface Parsed { specs: string[]; dynamicImport: boolean; git: 'tags' | 'full' | null; engineEnv: boolean; processes: boolean }
export declare const ROOT: string
export declare const GLOBAL_INPUTS: string[]
export declare const VERSION_STAMPED: string[]
export declare const HOLDS_SQL: RegExp
export declare function parseSource(src: string): Parsed
export declare class Repo {
  constructor(root?: string)
  /** Content hash of a file (package.json without its "version"), or its kind when it is not a file. */
  hash(rel: string): string
  closure(rel: string): string[]
  runtimeEdges(rel: string): string[]
  source(rel: string): string
  files: string[]
  testInputs(testFile: string): TestInputs
  staticKey(testFile: string, extra?: string): { key: string; inputs: TestInputs }
  engineDependent(testFile: string): boolean
  engineInput(rel: string): boolean
  engineHash(rel: string): string
  engineKey(testFile: string, extra?: string): { key: string; inputs: TestInputs }
  studioInputs(): string[]
}

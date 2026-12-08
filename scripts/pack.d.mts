// Types for scripts/pack.mjs (used by test/packages.test.ts).
export declare const ROOT: string
export declare const INPUTS: string[]
export declare const PACKAGES: { dir: string; name: string }[]
export declare const CLIENT_PLUGIN_FILES: string[]
export declare function inSeparePackage(file: string): boolean
export declare const SERVER_PACKAGES: string[]
export declare function codeOnly(code: string): string
export declare function importsOf(code: string): string[]
export declare function closure(bases: string | string[], entries: string[]): { files: string[]; external: string[] }
export declare function sdkSpecifier(file: string, exportsMap: Record<string, string | Record<string, string>>): string
export declare function checkSeparePackage(dir: string): void
export declare const LICENSE_TEXTS: Record<string, RegExp>
export declare function spdxOf(code: string): string | null
export declare function checkLicense(dir: string): void
export interface PackResult { name: string; version: string; tarball: string; size: number; unpackedSize: number; files: number; paths: string[] }
export declare function build(opts?: { out?: string; adminDist?: string; log?: (line: string) => void }): {
  version: string; out: string; rewritten: number; results: PackResult[]; client: { cli: number; external: string[] }
}

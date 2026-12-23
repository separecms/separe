// Types for scripts/check-docs-manual.mjs (used by test/docs-manual.test.ts).
export declare const MAX_WORDS: number
export declare function manualProblems(path: string, md: string, read: (page: string) => string | null): string[]

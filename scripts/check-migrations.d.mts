// Types for scripts/check-migrations.mjs (used by test/check-migrations.test.ts and test/upgrade.test.ts).
type Env = Record<string, string | undefined>
export declare const WITHOUT_TAGS: string
export declare function missingReleaseTags(opts?: { root?: string; frozenSince?: string; env?: Env }): string | null
export declare function checkMigrations(opts?: { root?: string; frozenSince?: string; squashesAllowed?: boolean; lastSquash?: string; env?: Env }): { problems: string[]; tags: string[]; files: number }

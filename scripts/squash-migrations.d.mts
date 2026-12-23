// Types for scripts/squash-migrations.mjs (used by test/migrations.test.ts).
export interface Scratch { exec(sql: string): void; checksum(): string; dump(): Record<string, string>; rows(): Record<string, string[]>; close(): void }
export declare function sqliteScratch(): Scratch
export declare function postgresScratch(url: string): Promise<Scratch>
export declare function squashedBaseline(engine: 'sqlite' | 'postgres', version: string, date: string, files: { name: string; sql: string }[]): string
export declare function squashMigrations(opts: {
  version: string
  dirs: Partial<Record<'sqlite' | 'postgres', string>>
  scratch: Partial<Record<'sqlite' | 'postgres', () => Promise<Scratch>>>
  date?: string
  dryRun?: boolean
  allowed?: boolean
  /** A baseline written by hand per engine, instead of the old files joined. */
  baselines?: Partial<Record<'sqlite' | 'postgres', string>>
}): Promise<{ engine: 'sqlite' | 'postgres'; dir: string; squashed: string[]; schema: string }[]>

/** The SQL that merges the stored switches of `parts` (each with whether it was on by default) into `into`, for one engine. */
export function mergeModulesSql(engine: 'sqlite' | 'postgres', merge: { into: string; parts: Record<string, boolean>; defaultOn?: boolean; keepSwitches?: boolean }): string

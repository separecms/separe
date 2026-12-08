// One definition of how text a person typed (or an id) goes into a SQL LIKE pattern. No imports: any store can use it.
//
//   where.push(`title LIKE ? ${LIKE_ESCAPE}`); params.push(`%${likeEscape(q)}%`)
//
// The wildcards of the text are escaped, never removed: "_" is part of ids, MCP tool names (get_document) and route
// paths, and a pattern without it matches something else or nothing. The clause works on SQLite and on Postgres (the
// dialect turns LIKE into ILIKE, which takes the same ESCAPE).

/** The ESCAPE clause that goes with likeEscape(). */
export const LIKE_ESCAPE = "ESCAPE '\\'"

/** `s` with the LIKE wildcards (% and _) and the escape character itself escaped. */
export const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`)

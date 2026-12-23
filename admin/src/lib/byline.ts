// TES-569: bylines in the Studio. TES-688: the roles, the list's second line ("Ada Lovelace and 2 others", a GROQ-lite
// expression over the field) and the reading of authorship are the server's own (src/schema/byline.ts, Studio-safe),
// re-exported here, so the Studio and the server cannot disagree. Relative import: test/byline.test.ts runs this file under Node.
export { BYLINE_ROLES, CREDIT_TYPE, authorsOf, authorshipField, automaticAuthorship, bylineRoles, bylineSubtitleExpr } from '../../../src/schema/byline.ts'
export type { AuthorshipKind, Credit } from '../../../src/schema/byline.ts'

export interface BylineCredit { _key: string; _type?: 'bylineCredit'; person?: { _type: 'reference'; _ref: string; _weak?: boolean }; role?: string }

/** "Ada Lovelace", "Ada Lovelace and 1 other", "Ada Lovelace and 2 others" (the lead author and how many more). */
export function bylineLine(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names[0]} and ${names.length - 1} other${names.length === 2 ? '' : 's'}`
}

/** The ids of the authors of a byline value, lead author first. */
export const authorRefs = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).filter((c) => c && typeof c === 'object' && (c.role ?? 'author') === 'author' && typeof c.person?._ref === 'string').map((c) => String(c.person._ref))

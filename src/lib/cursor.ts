// TES-638: the one cursor codec of the lists that page with a cursor (src/lib/paging.ts: lists that cannot count, or
// that page a computed result): the data integrity report, backlinks and the rows of a saved view. A cursor is opaque
// to clients (base64url); inside it is either an offset ("o:<n>") or the sort key of the last row ("a:<key>").
import { SepareError } from './errors.ts'

const invalid = () => new SepareError(400, 'bad_request', 'Invalid cursor', { hint: 'Pass the next value of the previous answer unchanged, or leave cursor out for the first page' })
const empty = (c: unknown) => c === undefined || c === null || c === ''
const inside = (c: unknown, re: RegExp): RegExpExecArray => {
  const m = typeof c === 'string' ? re.exec(Buffer.from(c, 'base64url').toString()) : null
  if (!m) throw invalid()
  return m
}

/** A cursor that continues after `offset` rows. */
export const offsetCursor = (offset: number): string => Buffer.from(`o:${offset}`).toString('base64url')
/** The offset of a cursor from offsetCursor (0 for none); `400 bad_request` for anything else. */
export const readOffsetCursor = (c: unknown): number => (empty(c) ? 0 : Number(inside(c, /^o:(\d{1,9})$/)[1]))

/** A cursor that continues after the row with this sort key. */
export const afterCursor = (key: string): string => Buffer.from(`a:${key}`).toString('base64url')
/** The sort key of a cursor from afterCursor (null for none); `400 bad_request` for anything else. */
export const readAfterCursor = (c: unknown): string | null => (empty(c) ? null : inside(c, /^a:(.{1,200})$/)[1])

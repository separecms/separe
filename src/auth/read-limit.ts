// TES-1012: the read limit of a custom MCP server: which documents exist for its callers. A type scope (TypeScope) is
// not enough for that: published documents of a public dataset stay readable whatever it names, and it knows no
// single documents. This module is the model and the question about one version of a document; src/content/views.ts
// asks it wherever it decides what a caller reads.
//
// Rules that keep it a boundary:
//  - Deny by default: a type that is not named is not there, in a public dataset too.
//  - Private documents of a named type only when the server says so.
//  - A filter reads only the document it is asked about (the language of write filters, ./write-scope.ts), so nobody
//    changes what is visible by editing another document. An error, or a filter that cannot be read, matches nothing.
import { sha256 } from '../lib/ids.ts'
import { stableStringify } from '../lib/json.ts'
import { matchesWriteFilter } from './write-scope.ts'

export interface ReadLimitType { /** a condition on the document's own fields, null = every document */ filter: string | null; /** also its private documents */ private: boolean }
export interface ReadLimit {
  /** The same limits have the same key: readers share views and cached results by it. */
  readonly key: string
  /** Only what is published: no draft, no older version. */
  readonly published: boolean
  readonly types: ReadonlyMap<string, ReadLimitType>
  /** Files of the media library: none, the ones a readable document uses, or all of them. */
  readonly media: 'none' | 'used' | 'library'
}

export function readLimit(l: Omit<ReadLimit, 'key'>): ReadLimit {
  const types = [...l.types].sort((a, b) => (a[0] < b[0] ? -1 : 1))
  return Object.freeze({ ...l, key: sha256(stableStringify([l.published, l.media, types])).slice(0, 24) })
}

/** Does the limit let its holder read this version of a document (`isPrivate`: the version is private content)? Files are asked elsewhere. */
export function inReadLimit(l: ReadLimit, doc: Record<string, unknown>, isPrivate: boolean): boolean {
  const t = l.types.get(String(doc._type))
  if (!t || (isPrivate && !t.private)) return false
  if (l.published && String(doc._id).startsWith('drafts.')) return false
  return t.filter === null || matchesWriteFilter({ filter: t.filter, identity: null }, doc)
}

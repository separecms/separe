// TES-982: the visibility of media library files and folders. A file is private when it is private itself or when any
// folder above it is; there is no public exception inside a private folder, and a file keeps its own state when a folder
// changes. The rule itself is isPrivateLibraryFile (src/content/visibility.ts): every read path asks it through
// isPrivateDoc and canRead. This file keeps what that rule reads:
//
//   `_visibility: 'private'`           the file's own state (left out: public)
//   `_inheritedVisibility: 'private'`  a folder above it is private (server-managed)
//
// Every commit stamps the assets it writes (stampAssets, called by ContentCommits.commit), and a change of a folder
// writes the files below it in the transaction of the folder's row (src/media/folders.ts). So a read never walks the
// folder tree, and no write path can store a file that forgot its folder.
import type { DatabaseSync } from 'node:sqlite'
import type { Doc } from '../query/index.ts'
import { stmt } from '../store/sqlite/db.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { inheritedVisibility, isPrivateLibraryFile, ownVisibility } from '../content/visibility.ts'
import type { Visibility } from '../forms/types.ts'
import { headOf } from './versions.ts'
import { SepareError } from '../lib/errors.ts'
import { can, PRIVATE_MEDIA, scopeReads } from '../auth/permissions.ts'
import type { Ctx } from '../content/types.ts'

export interface FolderPrivacyRow { id: string; parent_id: string | null; private: number }
const NONE: ReadonlySet<string> = new Set()

/** The folders whose files are private: the private ones and every folder below them. */
export function privateFolderIds(rows: Iterable<FolderPrivacyRow>): ReadonlySet<string> {
  const children = new Map<string, string[]>()
  const out = new Set<string>()
  for (const r of rows) {
    if (r.private) out.add(r.id)
    if (r.parent_id) { const l = children.get(r.parent_id); if (l) l.push(r.id); else children.set(r.parent_id, [r.id]) }
  }
  // A Set iterates over what is added while it is walked: this is the walk down the tree.
  for (const id of out) for (const c of children.get(id) ?? []) out.add(c)
  return out
}

/** The same for a dataset as stored; one query when nothing is private. */
export function privateFolders(db: DatabaseSync, datasetId: string): ReadonlySet<string> {
  if (!stmt(db, 'SELECT 1 AS x FROM asset_folders WHERE dataset_id = ? AND private = 1 LIMIT 1').get(datasetId)) return NONE
  return privateFolderIds(stmt(db, 'SELECT id, parent_id, private FROM asset_folders WHERE dataset_id = ?').all(datasetId) as unknown as FolderPrivacyRow[])
}

/** A library file (not a file in private storage, which follows its documents). */
export const isLibraryFile = (d: Doc | null | undefined): d is Doc => !!d && ASSET_TYPES.has(d._type) && d.private !== true

/** `d` with what its folder says now (the same object when nothing changes). */
export function stampAsset(d: Doc, folders: ReadonlySet<string>): Doc {
  const inherits = isLibraryFile(d) && typeof d.folder === 'string' && folders.has(d.folder)
  if (inherits ? inheritedVisibility(d) === 'private' : !('_inheritedVisibility' in d)) return d
  const { _inheritedVisibility: _i, ...rest } = d
  return (inherits ? { ...rest, _inheritedVisibility: 'private' } : rest) as Doc
}

/** `d` with its own state set: public is the absence of the field. */
export function withOwnVisibility(d: Doc, v: Visibility): Doc {
  const { _visibility: _v, ...rest } = d
  return (v === 'private' ? { ...rest, _visibility: 'private' } : rest) as Doc
}

/**
 * The assets of a write as it stores them. `carry` is for data that comes from somewhere else (an import, a promotion,
 * a restore of a snapshot or from the Trash): a file never ends up more visible than it arrives or than it is here. One
 * whose private folder is not private (or not there) in this dataset becomes private itself.
 *
 * The versions of a file have one state: a file replaced by a private one is private too (its `replacedBy` would name a
 * private file to everyone), and a version that comes in for a file that is private here is private.
 */
export function stampAssets(upserts: Doc[], folders: () => ReadonlySet<string>, before: (id: string) => Doc | null | undefined, carry = false): void {
  let set: ReadonlySet<string> | undefined
  for (let i = 0; i < upserts.length; i++) {
    const d = upserts[i]
    if (!ASSET_TYPES.has(d._type)) continue
    let next = stampAsset(d, (set ??= folders()))
    if (carry && isLibraryFile(next) && !isPrivateLibraryFile(next)) {
      const closedHere = (id: unknown) => { const was = typeof id === 'string' ? before(id) : null; return !!was && isPrivateLibraryFile(was) }
      if (isPrivateLibraryFile(d) || closedHere(d._id) || closedHere(d.replaces)) next = withOwnVisibility(next, 'private')
    }
    upserts[i] = next
  }
  // The file in use decides, as this write leaves it.
  const written = new Map(upserts.map((d) => [d._id, d]))
  for (let i = 0; i < upserts.length; i++) {
    const d = upserts[i]
    if (!isLibraryFile(d) || typeof d.replacedBy !== 'string' || isPrivateLibraryFile(d)) continue
    const head = headOf((id) => written.get(id) ?? before(id) ?? undefined, d)
    if (isPrivateLibraryFile(stampAsset(head, set ?? NONE))) upserts[i] = withOwnVisibility(d, 'private')
  }
}

/** How a file's visibility is shown: the effective state, its own, and whether a folder makes it private. */
export function fileVisibility(d: Doc): { visibility: Visibility; ownVisibility: Visibility; inherited: boolean } {
  return { visibility: isPrivateLibraryFile(d) || d.private === true ? 'private' : 'public', ownVisibility: ownVisibility(d) === 'private' ? 'private' : 'public', inherited: inheritedVisibility(d) === 'private' }
}

/**
 * A file that takes the place of another (a replacement, a restored version) goes to its folder and gets its state, and
 * stays private when it was private before: putting a file in use never opens it.
 */
export function followFile<T extends Record<string, unknown>>(doc: T, from: Doc): T {
  const was = isPrivateLibraryFile(doc as unknown as Doc)
  const o = doc as Record<string, unknown>
  if (typeof from.folder === 'string') o.folder = from.folder; else delete o.folder
  if (ownVisibility(from) === 'private' || (was && !isPrivateLibraryFile(from))) o._visibility = 'private'; else delete o._visibility
  return doc
}

/** Does the change make a private file public? The effect counts, whatever caused it. */
export const opensFile = (before: Doc | null | undefined, after: Doc | null | undefined): boolean =>
  isLibraryFile(before) && isLibraryFile(after) && isPrivateLibraryFile(before) && !isPrivateLibraryFile(after)

/** A `visibility` argument: undefined when it is left out. */
export function parseVisibility(v: unknown): Visibility | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (v === 'public' || v === 'private') return v
  throw new SepareError(400, 'invalid_visibility', `visibility must be "public" or "private" (got ${JSON.stringify(v).slice(0, 40)})`, { hint: 'A file is private when it is private itself or when a folder above it is' })
}

/** May the caller see the private files of the library? Members who read content do; a token needs the grant. */
export const seesPrivate = (ctx: Pick<Ctx, 'access'>): boolean => scopeReads(ctx.access, PRIVATE_MEDIA, true)

/** Opening a file takes content:publish, and only somebody who can see it may do it: a token without the grant cannot help itself to one. */
export const mayOpen = (ctx: Pick<Ctx, 'access' | 'ds'>): boolean => can(ctx.access, 'content:publish', ctx.ds.name) && seesPrivate(ctx)

/** 403 when files would become public and the caller may not publish. */
export function assertMayOpen(ctx: Pick<Ctx, 'access' | 'ds'>, opened: readonly string[]): void {
  if (!opened.length || mayOpen(ctx)) return
  if (can(ctx.access, 'content:publish', ctx.ds.name)) {
    throw new SepareError(403, 'media_private_hidden', 'This change would make private files public that this token cannot see', {
      details: { required: PRIVATE_MEDIA, count: opened.length }, hint: `A token opens private files only when its types.read names "${PRIVATE_MEDIA}". Ask an admin for such a token, or keep the files private`,
    })
  }
  throw new SepareError(403, 'media_publish_required', `${opened.length === 1 ? 'A private file' : `${opened.length} private files`} would become public, which needs content:publish`, {
    details: { required: 'content:publish', ...(seesPrivate(ctx) ? { files: opened.slice(0, 20) } : {}), count: opened.length },
    hint: 'Making a file public is publishing it, also when a move or a folder does it. Ask someone who may publish, or keep the files private',
  })
}

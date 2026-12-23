// TES-546: folders of the media library. Virtual and nested, one folder per asset, per dataset: a folder is a row of
// asset_folders (000_baseline.sql), an asset names its folder in its `folder` field. Moving changes only that field
// (through ContentService, so it has history), never a file or a URL. An asset without a folder, or with the id of a
// folder that is gone (a deleted folder, a document imported from another dataset), is at the top level.
// Shared by the HTTP routes (src/server/routes/media.ts) and the MCP tools (src/mcp/tools/media.ts).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import type { Doc } from '../query/index.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { assertContentWritable } from '../content/gate.ts' // TES-878
import { mediaLibrary } from './library.ts'
import { systemCommit } from '../content/commit.ts'
import { earlierVersions, versionIds } from './versions.ts' // TES-545: a file's versions stay in one folder
import { ASSET_TYPES } from '../schema/builtins.ts'
import { FOLDER_ID } from './fields.ts'
import { isPrivateLibraryFile } from '../content/visibility.ts'
import { assertMayOpen, fileVisibility, isLibraryFile, opensFile, parseVisibility, privateFolderIds, stampAsset, seesPrivate } from './visibility.ts' // TES-982
import { visibilityEffect, type VisibilityEffect } from './visibility-plan.ts'
import type { Visibility } from '../forms/types.ts'
import type { ActivityAction } from '../activity/actions.ts'

/** Levels of nesting: a top-level folder is level 1. */
export const MAX_FOLDER_DEPTH = 8
/** Folders per dataset. */
export const MAX_FOLDERS = 2000
export const MAX_FOLDER_NAME = 120
/** The value that names the top level in `folder`, `parent` and `moveTo`. */
export const ROOT = 'root'

interface Row { id: string; parent_id: string | null; name: string; private: number; created_by: string | null; created_at: string; updated_at: string }

export interface AssetFolder {
  id: string
  name: string
  parent: string | null
  /** Names from the top level, joined by " / ". */
  path: string
  /** 1 at the top level. */
  depth: number
  /** Assets directly in this folder. */
  assetCount: number
  /** Assets in this folder and every folder below it. */
  totalCount: number
  /** Folders directly below. */
  folderCount: number
  /** TES-982: "private" when the folder or one above it is: every file in it is private. */
  visibility: Visibility
  /** The folder's own state. */
  ownVisibility: Visibility
  /** The folder above that makes it private, when it is not private itself. */
  privateBecauseOf: { id: string; name: string } | null
  createdAt: string
  updatedAt: string
}

const COLUMNS = 'id, parent_id, name, private, created_by, created_at, updated_at'

const badRequest = (message: string, hint?: string) => new SepareError(400, 'bad_request', message, hint ? { hint } : {})
const notFound = (ref: string) => new SepareError(404, 'asset_folder_not_found', `Folder ${ref} not found`, {
  hint: 'List the folders with GET /assets/<dataset>/folders or list_asset_folders; pass a folder id (fld_…), a path like "Brand/Campaign", or "root" for the top level',
})

/** Unicode NFC without control and format characters (zero-width spaces and joiners, soft hyphens, BOM). */
const cleanText = (v: string) => v.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, '')
/** How sibling names and path parts are compared: NFC, without format characters, case-insensitive. */
export const nameKey = (v: string) => cleanText(v).replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * A folder name: NFC, trimmed, 1–120 characters, no "/" (it separates the levels of a path), no control or format
 * characters, and not "root" or an id (fld_…), which folder arguments read as the top level or an id.
 */
export function folderName(v: unknown): string {
  if (typeof v !== 'string') throw new SepareError(400, 'invalid_folder_name', 'name must be a string', { hint: 'Send { "name": "Campaigns" }' })
  const s = cleanText(v).replace(/\s+/g, ' ').trim()
  if (!s) throw new SepareError(400, 'invalid_folder_name', 'The folder name is empty', { hint: 'Send a name of 1 to 120 characters' })
  if (s.length > MAX_FOLDER_NAME) throw new SepareError(400, 'invalid_folder_name', `The folder name is longer than ${MAX_FOLDER_NAME} characters`, { hint: 'Use a shorter name' })
  if (s.includes('/')) throw new SepareError(400, 'invalid_folder_name', 'A folder name cannot contain "/"', { hint: '"/" separates the levels of a folder path; create the parent folder and then this one inside it' })
  if (s === '.' || s === '..') throw new SepareError(400, 'invalid_folder_name', `"${s}" is not a folder name`)
  if (s.toLowerCase() === ROOT || FOLDER_ID.test(s)) {
    throw new SepareError(400, 'invalid_folder_name', `"${s}" is reserved`, { hint: '"root" names the top level and fld_… a folder id in folder arguments; pick another name, e.g. "Root files"' })
  }
  return s
}

/** The tree of one dataset's folders. */
class Tree {
  rows: Map<string, Row>
  children = new Map<string | null, Row[]>()
  constructor(rows: Row[]) {
    this.rows = new Map(rows.map((r) => [r.id, r]))
    for (const r of rows) {
      // A row whose parent is gone (never written so, but tolerated) shows at the top level.
      const p = r.parent_id && this.rows.has(r.parent_id) ? r.parent_id : null
      const list = this.children.get(p) ?? []
      list.push(r)
      this.children.set(p, list)
    }
    for (const list of this.children.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
  }
  parentOf(id: string): string | null { const p = this.rows.get(id)?.parent_id ?? null; return p && this.rows.has(p) ? p : null }
  /** Ids from the top level down to `id`. */
  chain(id: string): string[] {
    const out: string[] = []
    for (let cur: string | null = id, n = 0; cur && n <= MAX_FOLDER_DEPTH * 4; cur = this.parentOf(cur), n++) out.unshift(cur)
    return out
  }
  depth(id: string | null): number { return id ? this.chain(id).length : 0 }
  path(id: string): string { return this.chain(id).map((x) => this.rows.get(x)!.name).join(' / ') }
  /** `id` and every folder below it. */
  subtree(id: string): Set<string> {
    const out = new Set<string>([id])
    const walk = (x: string) => { for (const c of this.children.get(x) ?? []) if (!out.has(c.id)) { out.add(c.id); walk(c.id) } }
    walk(id)
    return out
  }
  /** Levels below `id` (0 for a folder without subfolders). */
  height(id: string): number {
    let h = 0
    for (const c of this.children.get(id) ?? []) h = Math.max(h, 1 + this.height(c.id))
    return h
  }
  sibling(parent: string | null, name: string, except?: string): Row | undefined {
    const n = nameKey(name)
    return (this.children.get(parent) ?? []).find((r) => r.id !== except && nameKey(r.name) === n)
  }
  /** TES-982: the nearest private folder of the chain, from `id` up. */
  closedBy(id: string | null): Row | undefined { return id ? this.chain(id).reverse().map((x) => this.rows.get(x)!).find((r) => r.private) : undefined }
  /** Depth-first order, siblings by name (the order of the Studio's tree). */
  ordered(): Row[] {
    const out: Row[] = []
    const walk = (p: string | null) => { for (const r of this.children.get(p) ?? []) { out.push(r); walk(r.id) } }
    walk(null)
    return out
  }
}

const NO_FILES: ReadonlySet<string> = new Set()
/** The effect as an answer: counts and the documents; the ids of the files stay out of it (a folder can hold thousands). */
export const shown = ({ toPrivate, toPublic, ...e }: VisibilityEffect) => ({ toPrivate: toPrivate.length, toPublic: toPublic.length, ...e, publicCopies: e.publicCopies.length })
const counted = (e: VisibilityEffect) => ({ ...(e.toPrivate.length ? { toPrivate: e.toPrivate.length } : {}), ...(e.toPublic.length ? { toPublic: e.toPublic.length } : {}) })
const insertRow = (db: App['admin']['db'], datasetId: string, r: Row) =>
  stmt(db, `INSERT INTO asset_folders (dataset_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(datasetId, r.id, r.parent_id, r.name, r.private, r.created_by, r.created_at, r.updated_at)

class AssetFolders {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }
  get #lib() { return mediaLibrary(this.app) }

  #rows(datasetId: string): Row[] {
    return stmt(this.#db, `SELECT ${COLUMNS} FROM asset_folders WHERE dataset_id = ?`).all(datasetId) as unknown as Row[]
  }
  tree(ctx: Ctx): Tree { return new Tree(this.#rows(ctx.ds.id)) }
  /** TES-982: the folders the caller may know about: a token without the grant finds no private folder, nor any inside one. */
  #readable(ctx: Ctx, tree: Tree = this.tree(ctx)): Tree {
    return seesPrivate(ctx) ? tree : new Tree([...tree.rows.values()].filter((x) => !tree.closedBy(x.id)))
  }
  /**
   * A folder a write names, as the caller knows the tree: a private folder is not found without the grant, also as a
   * parent or a target. The write itself works on the whole tree, so what the caller cannot see never goes astray.
   */
  target(ctx: Ctx, ref: unknown): string | null { return this.resolve(this.#readable(ctx), ref) }

  /** The folder an asset is in, as the tree knows it (null = the top level, also for a folder that is gone). */
  static folderOf(d: Doc, tree: Tree): string | null {
    const f = typeof d.folder === 'string' ? d.folder : null
    return f && tree.rows.has(f) ? f : null
  }

  /**
   * Resolve a folder argument: a folder id, a path of names from the top level ("Brand/Campaign", case-insensitive),
   * or "root" / null for the top level (returns null). Anything else that names no folder, also an empty, blank or
   * slashes-only value, is 404 asset_folder_not_found: a typo never moves files to the top level.
   */
  resolve(tree: Tree, ref: unknown): string | null {
    if (ref == null || ref === ROOT) return null
    if (typeof ref !== 'string') throw badRequest('A folder is a folder id (fld_…), a path like "Brand/Campaign", or "root"')
    if (FOLDER_ID.test(ref)) { if (tree.rows.has(ref)) return ref; throw notFound(ref) }
    const parts = ref.split('/').map(nameKey).filter(Boolean)
    if (!parts.length) throw notFound(JSON.stringify(ref))
    let cur: string | null = null
    for (const part of parts) {
      const r = tree.sibling(cur, part)
      if (!r) throw notFound(`"${ref}"`)
      cur = r.id
    }
    return cur
  }

  #shape(tree: Tree, r: Row, counts: Map<string | null, number>): AssetFolder {
    let total = 0
    for (const id of tree.subtree(r.id)) total += counts.get(id) ?? 0
    const closed = tree.closedBy(r.id)
    return {
      id: r.id, name: r.name, parent: tree.parentOf(r.id), path: tree.path(r.id), depth: tree.depth(r.id),
      assetCount: counts.get(r.id) ?? 0, totalCount: total, folderCount: tree.children.get(r.id)?.length ?? 0,
      visibility: closed ? 'private' : 'public', ownVisibility: r.private ? 'private' : 'public', privateBecauseOf: closed && closed.id !== r.id ? { id: closed.id, name: closed.name } : null, createdAt: r.created_at, updatedAt: r.updated_at,
    }
  }
  /** Files per folder as the library lists them: earlier versions of replaced files are not counted (TES-545). */
  #counts(ctx: Ctx, tree: Tree): Map<string | null, number> {
    const m = new Map<string | null, number>()
    const every = this.#lib.assets(ctx)
    const versions = versionIds(every, this.#get(ctx))
    for (const d of every) { if (versions.has(d._id)) continue; const f = AssetFolders.folderOf(d, tree); m.set(f, (m.get(f) ?? 0) + 1) }
    return m
  }
  /** Library assets by id (not private files): the lookup the version chain walks. */
  #get(ctx: Ctx) {
    const raw = this.app.store.load(ctx.ds)
    return (id: string) => { const d = raw.get(id); return d && ASSET_TYPES.has(d._type) && d.private !== true ? d : undefined }
  }

  /**
   * What moving `docs` into `folder` (null = the top level) changes: the files not there yet, and (TES-545) the earlier
   * versions of each file in use that moves, so a file's versions stay in one folder. Shared by move and the bulk
   * update's `folder` (src/media/library.ts).
   */
  movePlan(ctx: Ctx, tree: Tree, docs: Doc[], folder: string | null): { moved: string[]; unchanged: string[]; versions: string[] } {
    const off = (d: Doc) => AssetFolders.folderOf(d, tree) !== folder || (folder === null && d.folder !== undefined)
    const given = new Set(docs.map((d) => d._id))
    const moved = docs.filter(off).map((d) => d._id)
    const get = this.#get(ctx)
    const versions = new Set<string>()
    for (const d of docs) if (moved.includes(d._id)) for (const v of earlierVersions(get, d)) if (!given.has(v._id) && off(v)) versions.add(v._id)
    return { moved, unchanged: docs.map((d) => d._id).filter((id) => !moved.includes(id)), versions: [...versions] }
  }

  /** Every folder of the dataset in tree order, with asset counts, and the count at the top level. */
  list(ctx: Ctx) {
    this.#lib.needRead(ctx)
    const tree = this.#readable(ctx)
    const counts = this.#counts(ctx, tree)
    let all = 0
    for (const n of counts.values()) all += n
    return { folders: tree.ordered().map((r) => this.#shape(tree, r, counts)), root: { assetCount: counts.get(null) ?? 0, totalCount: all }, maxDepth: MAX_FOLDER_DEPTH }
  }

  get(ctx: Ctx, ref: string): AssetFolder {
    this.#lib.needRead(ctx)
    const tree = this.#readable(ctx)
    const id = this.resolve(tree, ref)
    if (!id) throw badRequest('"root" is the top level, not a folder', 'List the folders with list_asset_folders')
    return this.#shape(tree, tree.rows.get(id)!, this.#counts(ctx, tree))
  }

  /** Folders of a list filter: the folder alone, or with every folder below it. `null` folder = the top level. */
  filter(ctx: Ctx, ref: unknown, subfolders: boolean): ((d: Doc) => boolean) | undefined {
    const tree = this.#readable(ctx)
    const id = this.resolve(tree, ref)
    if (id === null) return subfolders ? undefined : (d) => AssetFolders.folderOf(d, tree) === null
    const ids = subfolders ? tree.subtree(id) : new Set([id])
    return (d) => { const f = AssetFolders.folderOf(d, tree); return f !== null && ids.has(f) }
  }

  #guard(ctx: Ctx) {
    this.#lib.needWrite(ctx)
    assertContentWritable(this.app.admin, ctx.project.id, ctx.ds.name)
  }
  /** A private folder keeps no name in the log, as private files and private documents keep no title. */
  #activity(ctx: Ctx, action: ActivityAction, folder: { id: string; path: string; visibility: Visibility }, details: Record<string, unknown> = {}) {
    this.app.activity.record({ action, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access.principal, target: { type: 'asset_folder', id: folder.id, label: folder.visibility === 'private' ? null : folder.path }, details })
  }
  #tooDeep(depth: number) {
    return new SepareError(422, 'asset_folder_too_deep', `Folders nest at most ${MAX_FOLDER_DEPTH} levels (this would make ${depth})`, { details: { maxDepth: MAX_FOLDER_DEPTH, depth }, hint: 'Choose a parent higher up the tree' })
  }
  /** `known`: the folders the caller may know about. A name taken by another one is only said to be taken. */
  #exists(known: Tree, parent: string | null, r: Row, moved?: string) {
    if (!known.rows.has(r.id) || (moved && !known.rows.has(moved))) {
      return new SepareError(409, 'asset_folder_exists', `${parent ? `"${known.path(parent)}"` : 'The top level'} already has a folder of that name`, { details: { parent }, hint: 'Pick another name' })
    }
    const tree = known
    return new SepareError(409, 'asset_folder_exists', `${parent ? `"${tree.path(parent)}"` : 'The top level'} already has a folder "${r.name}"`, { details: { id: r.id, parent }, hint: 'Pick another name, or use the existing folder' })
  }

  create(ctx: Ctx, input: { name?: unknown; parent?: unknown; visibility?: unknown; dryRun?: boolean }) {
    this.#guard(ctx)
    const name = folderName(input.name)
    const visibility = parseVisibility(input.visibility)
    const r = tx(this.#db, () => {
      const tree = this.tree(ctx), known = this.#readable(ctx, tree)
      const parent = this.resolve(known, input.parent)
      if (tree.rows.size >= MAX_FOLDERS) throw new SepareError(413, 'too_many_folders', `A dataset has at most ${MAX_FOLDERS} folders`, { hint: 'Delete folders you no longer need, or sort with tags instead' })
      const depth = tree.depth(parent) + 1
      if (depth > MAX_FOLDER_DEPTH) throw this.#tooDeep(depth)
      const same = tree.sibling(parent, name)
      if (same) throw this.#exists(known, parent, same)
      const now = nowIso()
      const row: Row = { id: newId('fld'), parent_id: parent, name, private: visibility === 'private' ? 1 : 0, created_by: ctx.access.author, created_at: now, updated_at: now }
      const next = new Tree([...tree.rows.values(), row])
      const folder = this.#shape(next, row, new Map())
      if (input.dryRun) return { folder, dryRun: true }
      insertRow(this.#db, ctx.ds.id, row)
      return { folder, dryRun: false }
    })
    if (!r.dryRun) this.#activity(ctx, 'media.folder_created', r.folder, r.folder.ownVisibility === 'private' ? { visibility: 'private' } : {})
    return r
  }

  /**
   * TES-982: the files whose stored visibility or folder is different once the folders are `rows` and `moved` files are
   * in `to`. Both sides are stamped, so the effect is what readers get.
   */
  #filesAfter(ctx: Ctx, rows: Iterable<Row>, moved: ReadonlySet<string> = NO_FILES, to: string | null = null) {
    const closed = privateFolderIds(rows)
    const changes: { before: Doc; after: Doc }[] = []
    for (const d of this.app.store.load(ctx.ds).values()) {
      if (!isLibraryFile(d)) continue
      let next: Doc = d
      if (moved.has(d._id)) { const { folder: _f, ...rest } = d; next = (to ? { ...rest, folder: to } : rest) as Doc }
      next = stampAsset(next, closed)
      if (next !== d) changes.push({ before: d, after: next })
    }
    return { closed, changes }
  }

  /** The changes an answer counts: a private file the caller may not see is left out, unless the change opens it. */
  #told(ctx: Ctx, changes: { before: Doc; after: Doc }[]) {
    return seesPrivate(ctx) ? changes : changes.filter((c) => !isPrivateLibraryFile(c.before) || opensFile(c.before, c.after))
  }

  /** The folder rows and the files they change, in one commit: no reader ever sees a folder and its files disagree. */
  #commit(ctx: Ctx, rows: () => void, files: { closed: ReadonlySet<string>; changes: { after: Doc }[] }, kind: string) {
    if (!files.changes.length) { tx(this.#db, rows); return }
    systemCommit(this.app.content, ctx, { upserts: files.changes.map((c) => c.after), kind, privateFolders: files.closed, inTransaction: rows })
  }

  /**
   * Rename a folder, move it under another parent (`parent`: a folder or "root"), and/or make it private or public
   * (TES-982). Its assets and subfolders come along. `effect` says what the change does to the visibility of files:
   * a folder that opens files needs content:publish, whether its own state or its place does it.
   */
  update(ctx: Ctx, ref: string, input: { name?: unknown; parent?: unknown; visibility?: unknown; dryRun?: boolean }) {
    this.#guard(ctx)
    const visibility = parseVisibility(input.visibility)
    if (input.name === undefined && input.parent === undefined && !visibility) throw badRequest('Send name, parent or visibility', '{ "name": "New name" } renames; { "parent": "root" } moves the folder to the top level; { "visibility": "private" } makes it and every file in it private')
    const tree = this.tree(ctx), known = this.#readable(ctx, tree)
    const id = this.resolve(known, ref)
    if (!id) throw badRequest('The top level cannot be renamed, moved or made private', 'Create a private folder for private files')
    const row = tree.rows.get(id)!
    const name = input.name === undefined ? row.name : folderName(input.name)
    const parent = input.parent === undefined ? tree.parentOf(id) : this.resolve(known, input.parent)
    if (parent && tree.subtree(id).has(parent)) throw new SepareError(422, 'asset_folder_cycle', 'A folder cannot move into itself or a folder below it', { details: { id, parent }, hint: 'Choose a parent outside this folder' })
    const depth = tree.depth(parent) + 1 + tree.height(id)
    if (depth > MAX_FOLDER_DEPTH) throw this.#tooDeep(depth)
    const same = tree.sibling(parent, name, id)
    if (same) throw this.#exists(known, parent, same)
    const before = { name: row.name, parent: tree.parentOf(id), path: tree.path(id), visibility: (row.private ? 'private' : 'public') as Visibility }
    const next: Row = { ...row, name, parent_id: parent, private: visibility ? (visibility === 'private' ? 1 : 0) : row.private, updated_at: nowIso() }
    const changedRows = (t: Tree) => new Tree([...t.rows.values()].map((r) => (r.id === id ? next : r)))
    const nextTree = changedRows(tree), nextKnown = changedRows(known)
    const folder = this.#shape(nextKnown, next, this.#counts(ctx, nextKnown))
    const opened = next.private !== row.private, moved = parent !== before.parent
    const changed = name !== row.name || moved || opened
    const files = opened || moved ? this.#filesAfter(ctx, nextTree.rows.values()) : { closed: NO_FILES, changes: [] }
    // Every file of the folder, so the counts also say what stays as it is.
    const inside = new Map(files.changes.map((c) => [c.before._id, c]))
    if (visibility) { const below = tree.subtree(id); for (const d of this.#lib.every(ctx)) { const f = AssetFolders.folderOf(d, tree); if (f && below.has(f) && !inside.has(d._id)) inside.set(d._id, { before: d, after: d }) } }
    const effect = visibilityEffect(this.app, ctx, this.#told(ctx, [...inside.values()]), visibility)
    if (input.dryRun || !changed) return { folder, previous: before, changed, effect: shown(effect), dryRun: !!input.dryRun }
    assertMayOpen(ctx, effect.toPublic)
    this.#commit(ctx, () => {
      stmt(this.#db, 'UPDATE asset_folders SET name = ?, parent_id = ?, private = ?, updated_at = ? WHERE dataset_id = ? AND id = ?').run(name, parent, next.private, next.updated_at, ctx.ds.id, id)
    }, files, 'visibility')
    if (name !== row.name || moved) this.#activity(ctx, name !== row.name ? 'media.folder_renamed' : 'media.folder_moved', folder, { ...(tree.closedBy(id) ? {} : { from: before.path }), ...(folder.visibility === 'private' ? {} : { to: folder.path }), ...counted(effect) })
    if (opened) this.#activity(ctx, 'media.folder_visibility', folder, { visibility, ...counted(effect) })
    return { folder, previous: before, changed, effect: shown(effect), dryRun: false }
  }

  /**
   * Delete a folder. Only an empty one (no assets, no subfolders), unless `moveTo` names where its contents go (a
   * folder or "root"): its assets move there and its subfolders become subfolders there, with their contents.
   */
  async delete(ctx: Ctx, ref: string, opts: { moveTo?: unknown; dryRun?: boolean } = {}) { return this.deletion(ctx, ref, opts) }
  deletion(ctx: Ctx, ref: string, opts: { moveTo?: unknown; dryRun?: boolean } = {}) {
    this.#guard(ctx)
    const tree = this.tree(ctx), known = this.#readable(ctx, tree)
    const id = this.resolve(known, ref)
    if (!id) throw badRequest('The top level cannot be deleted')
    const assets = this.#lib.every(ctx).filter((d) => AssetFolders.folderOf(d, tree) === id).map((d) => d._id) // also files the caller may not read: they never go astray
    const subfolders = (tree.children.get(id) ?? []).map((r) => r.id)
    const folder = { id, path: tree.path(id) }
    const empty = !assets.length && !subfolders.length
    // What the answers name: contents the caller may not see move too, and are only said to be there.
    const raw = this.app.store.load(ctx.ds)
    const seenAssets = seesPrivate(ctx) ? assets : assets.filter((x) => !isPrivateLibraryFile(raw.get(x)!)), seenFolders = subfolders.filter((x) => known.rows.has(x))
    const hidden = seenAssets.length < assets.length || seenFolders.length < subfolders.length
    if (!empty && opts.moveTo === undefined) {
      throw new SepareError(409, 'asset_folder_not_empty', `"${folder.path}" holds ${seenAssets.length} file(s) and ${seenFolders.length} folder(s)${hidden ? ', and private ones you cannot see' : ''}`, {
        details: { id, assets: seenAssets.length, folders: seenFolders.length, ...(hidden ? { hidden: true } : {}) },
        hint: 'Move or delete them first, or pass moveTo with a folder id, a path or "root" to move them there',
      })
    }
    const target = empty ? null : this.resolve(known, opts.moveTo)
    if (target && tree.subtree(id).has(target)) throw new SepareError(422, 'asset_folder_cycle', 'moveTo cannot be the folder itself or a folder below it', { details: { id, moveTo: target }, hint: 'Choose a folder outside the one you delete, or "root"' })
    for (const s of subfolders) {
      const depth = tree.depth(target) + 1 + tree.height(s)
      if (depth > MAX_FOLDER_DEPTH) throw this.#tooDeep(depth)
      const same = tree.sibling(target, tree.rows.get(s)!.name, id) // the deleted folder itself is no sibling any more
      if (same) throw this.#exists(known, target, same, s)
    }
    const now = nowIso()
    const rows = [...tree.rows.values()].filter((r) => r.id !== id).map((r) => (r.parent_id === id ? { ...r, parent_id: target, updated_at: now } : r))
    const files = this.#filesAfter(ctx, rows, new Set(assets), target)
    const effect = visibilityEffect(this.app, ctx, this.#told(ctx, files.changes)) // TES-982
    const plan = { deleted: folder, moveTo: empty ? null : target ? { id: target, path: tree.path(target) } : ROOT, movedAssets: seenAssets, movedFolders: seenFolders, ...(hidden ? { hidden: true } : {}), effect: shown(effect) }
    if (opts.dryRun) return { ...plan, dryRun: true }
    assertMayOpen(ctx, effect.toPublic)
    this.#commit(ctx, () => {
      for (const s of subfolders) stmt(this.#db, 'UPDATE asset_folders SET parent_id = ?, updated_at = ? WHERE dataset_id = ? AND id = ?').run(target, now, ctx.ds.id, s)
      stmt(this.#db, 'DELETE FROM asset_folders WHERE dataset_id = ? AND id = ?').run(ctx.ds.id, id)
    }, files, 'edit')
    this.#activity(ctx, 'media.folder_deleted', { ...folder, visibility: tree.closedBy(id) ? 'private' : 'public' }, { assets: assets.length, folders: subfolders.length, ...(empty || (target && tree.closedBy(target)) ? {} : { moveTo: target ?? ROOT }), ...counted(effect) })
    return { ...plan, dryRun: false }
  }

  /** Uploads into a folder: the folder is resolved before the file is stored (404 asset_folder_not_found first). */
  uploadTarget(ctx: Ctx, ref: unknown): string | null {
    if (ref === undefined || ref === null || ref === '') return null
    this.#lib.needWrite(ctx)
    return this.target(ctx, ref)
  }
  /**
   * After an upload into a folder: a new file got its folder in the upload's own commit (app.uploadAsset `folder`).
   * A file that was already in the library (deduplicated) moves only when it is at the top level, so an upload never
   * pulls a file out of the folder someone sorted it into. Private files too (a form upload, a private page's image).
   * TES-982: nor does an upload change who may open a file that was already there: a public file stays out of a private folder.
   */
  place<T extends { document: Doc; deduplicated?: boolean }>(ctx: Ctx, r: T, folder: string | null): T & { visibility: Visibility } {
    const placed = this.#place(ctx, r, folder)
    return { ...placed, visibility: isLibraryFile(placed.document) ? fileVisibility(placed.document).visibility : 'private' }
  }
  #place<T extends { document: Doc; deduplicated?: boolean }>(ctx: Ctx, r: T, folder: string | null): T {
    if (!folder) return r
    const tree = this.tree(ctx)
    const cur = AssetFolders.folderOf(r.document, tree)
    if (cur === folder || (r.deduplicated && (cur !== null || (isLibraryFile(r.document) && tree.closedBy(folder) && !isPrivateLibraryFile(r.document))))) return r
    systemCommit(this.app.content, ctx, { upserts: [{ ...r.document, folder } as Doc], kind: 'edit' })
    return { ...r, document: this.app.store.load(ctx.ds).get(r.document._id) ?? r.document }
  }

  /** TES-546: a dataset copy keeps the folders (same ids, so the copied assets stay in them). */
  copyDataset(fromId: string, toId: string) {
    stmt(this.#db, `INSERT INTO asset_folders (dataset_id, ${COLUMNS}) SELECT ?, ${COLUMNS} FROM asset_folders WHERE dataset_id = ?`).run(toId, fromId)
  }
}

export type { Tree }
export { AssetFolders }

const instances = new WeakMap<App, AssetFolders>()
export function assetFolders(app: App): AssetFolders {
  let f = instances.get(app)
  if (!f) instances.set(app, (f = new AssetFolders(app)))
  return f
}

// ------------------------------------------------------------------ data operations (src/dataops/)
// TES-546: folders travel with their assets: promote, export and import, snapshots and their restore, and the copy to
// another server (a snapshot restored there). Ids are kept, so the assets' `folder` fields stay valid.

/** A folder as exports and snapshots carry it. */
export interface PortableFolder { id: string; parent: string | null; name: string; /** TES-982: left out when public. */ visibility?: 'private'; createdAt?: string; updatedAt?: string }

/** Every folder of a dataset, in a stable order. */
export function datasetFolders(app: App, datasetId: string): PortableFolder[] {
  const rows = stmt(app.admin.db, `SELECT ${COLUMNS} FROM asset_folders WHERE dataset_id = ? ORDER BY id`).all(datasetId) as unknown as Row[]
  return rows.map((r) => ({ id: r.id, parent: r.parent_id ?? null, name: r.name, ...(r.private ? { visibility: 'private' as const } : {}), createdAt: r.created_at, updatedAt: r.updated_at }))
}

/** The folders a set of asset documents uses, with their ancestors (a selection export carries only those). */
export function foldersUsedBy(all: PortableFolder[], docs: Iterable<Doc>): PortableFolder[] {
  const byId = new Map(all.map((f) => [f.id, f]))
  const keep = new Set<string>()
  for (const d of docs) for (let id = typeof d.folder === 'string' ? d.folder : null, n = 0; id && byId.has(id) && !keep.has(id) && n < 64; n++) { keep.add(id); id = byId.get(id)!.parent }
  return all.filter((f) => keep.has(f.id))
}

/** Folders from an archive or a snapshot manifest: well-formed rows only (an id, a valid name, a parent id or null). */
export function portableFolders(v: unknown): PortableFolder[] {
  if (!Array.isArray(v)) return []
  const out: PortableFolder[] = []
  const seen = new Set<string>()
  for (const x of v.slice(0, MAX_FOLDERS)) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    if (typeof o.id !== 'string' || !FOLDER_ID.test(o.id) || seen.has(o.id)) continue
    let name: string
    try { name = folderName(o.name) } catch { continue }
    const parent = typeof o.parent === 'string' && FOLDER_ID.test(o.parent) ? o.parent : null
    seen.add(o.id)
    out.push({ id: o.id, parent, name, ...(o.visibility === 'private' ? { visibility: 'private' as const } : {}), createdAt: typeof o.createdAt === 'string' ? o.createdAt : undefined, updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : undefined })
  }
  return out
}

const insertFolder = (app: App, datasetId: string, f: PortableFolder, author: string | null) => {
  const now = nowIso()
  insertRow(app.admin.db, datasetId, { id: f.id, parent_id: f.parent, name: f.name, private: f.visibility === 'private' ? 1 : 0, created_by: author, created_at: f.createdAt ?? now, updated_at: f.updatedAt ?? now })
}

/**
 * A restore or a mirror: the dataset's folders become exactly `folders`. TES-982: a folder that is private here now stays
 * private, whatever the older copy says.
 */
export function replaceDatasetFolders(app: App, datasetId: string, folders: PortableFolder[], author: string | null = null) {
  tx(app.admin.db, () => {
    const closed = new Set(datasetFolders(app, datasetId).filter((f) => f.visibility === 'private').map((f) => f.id))
    stmt(app.admin.db, 'DELETE FROM asset_folders WHERE dataset_id = ?').run(datasetId)
    for (const f of folders) insertFolder(app, datasetId, closed.has(f.id) ? { ...f, visibility: 'private' } : f, author)
  })
}

/**
 * A promote, an import or a restore of selected documents: the folders the dataset does not have yet are added (by
 * id; the ones it has stay as they are). A name a new folder shares with a sibling gets " (2)", " (3)", ….
 * Returns how many were added.
 */
export function mergeDatasetFolders(app: App, datasetId: string, folders: PortableFolder[], author: string | null = null): number {
  if (!folders.length) return 0
  return tx(app.admin.db, () => {
    const rows = stmt(app.admin.db, `SELECT ${COLUMNS} FROM asset_folders WHERE dataset_id = ?`).all(datasetId) as unknown as Row[]
    const tree = new Tree(rows)
    let added = 0
    // Parents first, so a new folder's parent is known when its name is checked.
    const pending = folders.filter((f) => !tree.rows.has(f.id))
    const ids = new Set(pending.map((f) => f.id))
    const order: PortableFolder[] = []
    const visit = (f: PortableFolder, depth = 0) => {
      if (!ids.has(f.id) || depth > MAX_FOLDER_DEPTH * 4) return
      ids.delete(f.id)
      const p = f.parent ? pending.find((x) => x.id === f.parent) : undefined
      if (p) visit(p, depth + 1)
      order.push(f)
    }
    for (const f of pending) visit(f)
    if (tree.rows.size + order.length > MAX_FOLDERS) throw new SepareError(413, 'too_many_folders', `A dataset has at most ${MAX_FOLDERS} folders`, { hint: 'Delete folders you no longer need in the target, then try again' })
    for (const f of order) {
      const parent = f.parent && tree.rows.has(f.parent) ? f.parent : null
      let name = f.name
      for (let n = 2; tree.sibling(parent, name); n++) name = `${f.name.slice(0, MAX_FOLDER_NAME - 6)} (${n})`
      const row: Row = { id: f.id, parent_id: parent, name, private: f.visibility === 'private' ? 1 : 0, created_by: author, created_at: f.createdAt ?? nowIso(), updated_at: f.updatedAt ?? nowIso() }
      insertFolder(app, datasetId, { ...f, parent, name }, author)
      tree.rows.set(row.id, row)
      tree.children.set(parent, [...(tree.children.get(parent) ?? []), row])
      added++
    }
    return added
  })
}

/**
 * A promote or an import into a dataset that has the same file: a file the target sorted into one of its folders
 * stays there (the target's own sorting wins); otherwise it takes the incoming folder. `known`: the target's folders
 * after the merge.
 */
export function keepTargetFolder(incoming: Doc, current: Doc | undefined, known: Set<string>): Doc {
  const own = typeof current?.folder === 'string' && known.has(current.folder) ? current.folder : null
  return own && incoming.folder !== own ? { ...incoming, folder: own } : incoming
}

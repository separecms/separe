// Shared data-ops primitives: consistent capture, NDJSON, diffs, and atomic per-dataset replacement.
//
// Documents are handled generically: every field (including system fields added by other features, e.g. _sites,
// _lang, _translationOf, _hidden) is carried through unchanged. Only _id/_type/_rev/_createdAt/_updatedAt are
// interpreted, and asset documents get their `url` recomputed for the receiving instance.
import { foldFormerSettings } from '../plugins/former.ts' // TES-892
import { keepBrandFiles } from '../branding/brand.ts' // TES-830
import { assertTypesUnlocked } from '../content/type-lock.ts' // TES-684
import { assertNotEmbargoed } from '../content/embargo.ts' // TES-559
import { NOTE_TYPE, authorOf } from '../notes/model.ts' // TES-586
import { stampOf, unreviewed, requiresHumanReview, humanReviewRequired } from '../ai/provenance.ts' // TES-560
import { existsSync, readFileSync } from 'node:fs'
import { addedEnvRefs, withoutAddedEnvRefs } from '../content/project-settings.ts' // review of 0.76
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import type { Dataset, Project, PreparedWrite, WriteScope } from '../store/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { expand, UNRESTRICTED, type Access } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES } from '../auth/write-scope.ts' // TES-583
import type { Ctx, VisibilityChange } from '../content/service.ts'
import { takenDown, type PublishedVersion } from '../content/types.ts'
import { SepareError } from '../lib/errors.ts'
import { newTxId, nowIso } from '../lib/ids.ts'
import { stableStringify, isObj, type Obj } from '../lib/json.ts'
import type { SchemaDefinition } from '../schema/types.ts'
import { privateBlobKey } from '../forms/signed.ts' // WS-I
import { prepareSettingsPatch } from '../content/project-settings.ts' // WS-S (TES-240)
import { DOC_ID, DATASET_NAME, DOTTED_NAME, isDraftId as isDraft } from '../lib/names.ts'
import { reinherit } from '../tree/visibility.ts' // TES-477
import { privacyOf, isPrivateDoc, isPrivateLibraryFile, ownVisibility } from '../content/visibility.ts' // TES-509
import { comments } from '../comments/service.ts' // TES-521

import { privateFolders, stampAssets } from '../media/visibility.ts' // TES-982
import { datasetFolders, type PortableFolder } from '../media/folders.ts' // TES-546
import type { RedirectRow } from '../i18n/redirects.ts' // TES-750
export { isDraftId as isDraft, baseOf as baseId } from '../lib/names.ts' // the draft-id helpers under data-ops' names
export const isAssetDoc = (d: Doc) => ASSET_TYPES.has(d._type)

/**
 * `docs`: every document of the dataset, sorted by id, as the mirror held them at the capture. TES-570: the capture
 * holds references, not NDJSON; a commit replaces mirror documents instead of changing them, so writing them out later
 * (ndjsonChunks) still gives the dataset as it was at the capture.
 */
export interface CapturedDataset { name: string; visibility: 'public' | 'private'; docs: Doc[]; generation: number; contentVersion: number; /** TES-546: the media folders */ folders: PortableFolder[]; /** TES-750: the managed redirects (manual and automatic) */ redirects?: RedirectRow[] }
export interface Capture {
  projectId: string
  projectName: string
  capturedAt: string
  schema: { version: number; definition: SchemaDefinition }
  settings: Obj
  /** WS-B custom roles (portable form). */
  roles: PortableRole[]
  datasets: CapturedDataset[]
}

/** Keys that never leave the server in exports or snapshots. */
const SECRET_KEY_RE = /(secret|password|passphrase|token|apikey|api_key|privatekey|private_key|credential)/i
export function stripSecrets<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripSecrets) as T
  if (isObj(v)) {
    const out: Obj = {}
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY_RE.test(k)) out[k] = stripSecrets(x)
    return out as T
  }
  return v
}

// ------------------------------------------------------------------ WS-B custom roles + audit log
export interface PortableRole { name: string; description: string; permissions: string[]; datasets: string[] | null; /** C15 */ types: { read: string[] | null; write: string[] | null }; /** TES-583 */ writeScope: WriteScope | null }

const PORTABLE_ROLE_KEYS: ReadonlySet<string> = new Set(['name', 'description', 'permissions', 'datasets', 'types', 'writeScope'])

/** Custom roles of a project without ids or memberships (memberships, invitations, sessions and 2FA never travel). */
export function projectRoles(app: App, projectId: string): PortableRole[] {
  try {
    return app.identity.store.roles(projectId).map((r) => ({ name: r.name, description: r.description ?? '', permissions: [...r.permissions], datasets: r.datasets ?? null, types: { read: r.types.read, write: r.types.write },
      writeScope: r.writeScope && { filter: r.writeScope.filter, fields: r.writeScope.fields, locales: r.writeScope.locales } }))
  } catch { return [] }
}

/**
 * Creates or updates roles by name; roles that only exist locally are kept. WS-S (TES-240): every role goes through
 * the same validator as `POST /v1/projects/:pid/roles` (no "admin", known permissions, datasets and type names);
 * an invalid role is skipped with a warning instead of being stored.
 */
export function applyRoles(app: App, projectId: string, roles: unknown): { applied: number; warnings: string[] } {
  const out = { applied: 0, warnings: [] as string[] }
  if (roles === undefined || roles === null) return out
  if (!Array.isArray(roles)) { out.warnings.push('roles: expected an array; no roles were applied'); return out }
  for (const [i, r] of (roles as PortableRole[]).entries()) {
    const label = r && typeof r.name === 'string' ? `role "${r.name}"` : `roles[${i}]`
    if (!r || typeof r !== 'object' || typeof r.name !== 'string') { out.warnings.push(`${label}: skipped (a role needs a name)`); continue }
    // TES-583: a key this version does not know may be a limit: the role is not made without it.
    const unknown = Object.keys(r).filter((k) => !PORTABLE_ROLE_KEYS.has(k))
    if (unknown.length) { out.warnings.push(`${label}: skipped (this server does not know ${unknown.join(', ')} of a role; upgrade it first)`); continue }
    const cur = app.identity.store.roleByName(projectId, r.name)
    try {
      const v = app.identity.validateRole(projectId, { name: r.name, description: r.description, permissions: r.permissions as never, datasets: r.datasets, types: r.types, writeScope: r.writeScope }, cur)
      const { name: _n, ...input } = v
      if (cur) app.identity.store.updateRole(projectId, cur.id, input)
      else app.identity.store.createRole(projectId, v)
      out.applied++
    } catch (e) {
      if (!(e instanceof SepareError)) throw e
      out.warnings.push(`${label}: skipped (${e.message})`)
    }
  }
  return out
}

/**
 * WS-S (TES-240): settings from an archive, snapshot or project.json, merged onto the current settings (secrets kept)
 * and validated like `PATCH /v1/projects/:pid`. `firewall` is never taken from a file (it has its own store and
 * lockout check). Throws the validator's 400; returns the settings to store.
 */
export function prepareIncomingSettings(current: Obj, incoming: Obj, warnings: string[]): Obj {
  const { defaultDataset: _d, firewall, ...s } = incoming
  if (firewall !== undefined) warnings.push('settings.firewall was not applied (set it with PATCH /v1/projects/:pid/firewall)')
  // Review of 0.76: an archive or snapshot never brings in env: references the project does not have (only instance
  // admins set them, in the project itself).
  const refs = addedEnvRefs(current, s)
  if (refs.length) warnings.push(`${refs.join(', ')}: env: references were not applied (an instance admin sets them in the project)`)
  // TES-830: brand images are this server's files: an archive brings the display name, the project keeps its images.
  if ('brand' in s) {
    const kept = keepBrandFiles(current.brand, s.brand)
    if (JSON.stringify(kept) !== JSON.stringify(s.brand ?? null) && s.brand) warnings.push('settings.brand: the brand images were not applied (upload them with PUT /v1/projects/<project>/brand/<slot>)')
    s.brand = kept
  }
  if (isObj(s.plugins)) s.plugins = foldFormerSettings(s.plugins) // TES-892: from an older server
  const merged = mergeSettingsKeepingSecrets(current, { ...stripSecrets(withoutAddedEnvRefs(current, s) as Obj), defaultDataset: current.defaultDataset })
  try {
    return { ...merged, ...(prepareSettingsPatch(current as never, merged as never).patch as Obj) }
  } catch (e) {
    if (!(e instanceof SepareError)) throw e
    throw new SepareError(e.status, e.code, `Imported settings: ${e.message}`, { details: e.details, hint: 'Fix the settings in the archive (project.json / manifest) or run again without settings' })
  }
}

/** Applies incoming (secret-stripped) settings without losing the secrets the destination already has. */
export function mergeSettingsKeepingSecrets(current: Obj, incoming: Obj): Obj {
  const out: Obj = { ...incoming }
  for (const [k, v] of Object.entries(current)) {
    if (SECRET_KEY_RE.test(k)) { if (!(k in incoming)) out[k] = v }
    else if (isObj(v) && isObj(incoming[k])) out[k] = mergeSettingsKeepingSecrets(v, incoming[k] as Obj)
  }
  return out
}

export function systemAccess(projectId: string, author = 'system'): Access {
  return { principal: { kind: 'anonymous' }, projectId, perms: expand(['admin']), datasets: null, types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author }
}
export function systemCtx(app: App, project: Project, ds: Dataset, author = 'system'): Ctx {
  return { project, ds, access: systemAccess(project.id, author) }
}

const byId = (a: Doc, b: Doc) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0)
/** Documents in the order of every NDJSON file Separe writes (by id). */
export const sortedDocs = (docs: Iterable<Doc>): Doc[] => [...docs].sort(byId)

// ------------------------------------------------------------------ NDJSON, streamed (TES-570)
//
// A dataset is written and read one line at a time, never as one string or buffer: V8 refuses strings over 512 MB
// (about 90,000 news articles), and a whole-dataset buffer would double the memory of the mirror.

/** Bytes per chunk of ndjsonChunks: big enough for fast writes, small next to any dataset. */
export const NDJSON_CHUNK = 1 << 20

/** NDJSON of `items` (one JSON value per line, in the given order) in chunks of about `size` bytes. */
export function* ndjsonChunks(items: Iterable<unknown>, size = NDJSON_CHUNK): Generator<Buffer> {
  let lines: string[] = []
  let bytes = 0
  for (const x of items) {
    const line = JSON.stringify(x)
    lines.push(line)
    bytes += line.length + 1 // UTF-16 units: a lower bound of the bytes, enough to bound a chunk
    if (bytes >= size) { yield Buffer.from(lines.join('\n') + '\n', 'utf8'); lines = []; bytes = 0 }
  }
  if (lines.length) yield Buffer.from(lines.join('\n') + '\n', 'utf8')
}

/** The byte length of the NDJSON of `items` (what ndjsonChunks yields in total), without holding it. */
export function ndjsonBytes(items: Iterable<unknown>): number {
  let n = 0
  for (const x of items) n += Buffer.byteLength(JSON.stringify(x)) + 1
  return n
}

/**
 * Calls `onLine` with every line of an NDJSON byte stream (its number from 1, the text without the line break). Lines
 * are cut at the newline byte, which never occurs inside a UTF-8 character, so a chunk may end anywhere.
 */
export async function eachNdjsonLine(src: AsyncIterable<Uint8Array>, onLine: (text: string, line: number) => void): Promise<void> {
  let line = 0
  for await (const batch of ndjsonLineBatches(src)) for (const text of batch) onLine(text, ++line)
}

/** The lines of an NDJSON byte stream, in one batch per chunk of the source (the lines that chunk completes). */
export async function* ndjsonLineBatches(src: AsyncIterable<Uint8Array>): AsyncGenerator<string[]> {
  let carry: Buffer[] = [] // the start of a line that continues in the next chunk (copies: a source may reuse its buffer)
  for await (const c of src) {
    const chunk = Buffer.isBuffer(c) ? c : Buffer.from(c.buffer, c.byteOffset, c.byteLength)
    let start = 0
    let nl = chunk.indexOf(0x0a)
    if (nl === -1) { carry.push(Buffer.from(chunk)); continue }
    const lines: string[] = []
    if (carry.length) { carry.push(chunk.subarray(0, nl)); lines.push(Buffer.concat(carry).toString('utf8')); carry = []; start = nl + 1; nl = chunk.indexOf(0x0a, start) }
    while (nl !== -1) { lines.push(chunk.toString('utf8', start, nl)); start = nl + 1; nl = chunk.indexOf(0x0a, start) }
    if (start < chunk.length) carry.push(Buffer.from(chunk.subarray(start)))
    yield lines
  }
  if (carry.length) yield [Buffer.concat(carry).toString('utf8')]
}

/** One line of a data.ndjson as a document (null for a blank line); 400 invalid_ndjson names the bad line. */
export function parseDocLine(raw: string, line: number, source = 'data.ndjson'): Doc | null {
  const t = raw.trim()
  if (!t) return null
  let d: unknown
  try { d = JSON.parse(t) } catch (e) { throw new SepareError(400, 'invalid_ndjson', `${source}:${line}: ${(e as Error).message}`) }
  if (!isObj(d) || typeof d._id !== 'string' || typeof d._type !== 'string') throw new SepareError(400, 'invalid_ndjson', `${source}:${line}: every line must be a document with _id and _type`)
  return d as Doc
}

/** The documents of an NDJSON byte stream (a Separe or Sanity data.ndjson), read line by line. */
export async function readNdjsonDocs(src: AsyncIterable<Uint8Array>, source = 'data.ndjson'): Promise<Doc[]> {
  const out: Doc[] = []
  await eachNdjsonLine(src, (raw, line) => { const d = parseDocLine(raw, line, source); if (d) out.push(d) })
  return out
}

/**
 * Point-in-time capture of a project (or some of its datasets). Runs synchronously in one tick, so it observes a
 * single generation of every dataset: no commit can interleave (commits mutate the in-memory mirror synchronously).
 * TES-570: it takes the documents (references, sorted by id), not their NDJSON; writers stream them with ndjsonChunks.
 */
export function captureProject(app: App, projectId: string, datasets?: string[]): Capture {
  const project = app.project(projectId)
  const all = app.admin.datasets(projectId)
  const selected = datasets?.length ? datasets.map((n) => {
    const d = all.find((x) => x.name === n)
    if (!d) throw new SepareError(404, 'not_found', `Dataset "${n}" not found`, { hint: `Datasets: ${all.map((x) => x.name).join(', ')}` })
    return d
  }) : all
  const schema = app.schemas.get(projectId)
  const out: Capture = {
    projectId, projectName: project.name, capturedAt: nowIso(),
    schema: { version: schema.version, definition: schema.def }, settings: stripSecrets(project.settings as unknown as Obj), roles: projectRoles(app, projectId), datasets: [],
  }
  for (const ds of selected) {
    const docs = sortedDocs(app.store.load(ds).values())
    out.datasets.push({ name: ds.name, visibility: ds.visibility, docs, generation: app.store.generation(ds), contentVersion: app.admin.contentVersion(ds.id), folders: datasetFolders(app, ds.id), redirects: app.redirects.list(projectId, ds.id) })
  }
  return out
}

/** WS-I: kind "private" = a private asset (path `private/<file>`), stored outside the public blob prefix. */
export interface AssetFile { kind: 'images' | 'files' | 'private'; file: string; path: string; sha1?: string; size?: number }
/** Blob files referenced by asset documents (deduplicated by path). */
export function assetFiles(docs: Iterable<Doc>): AssetFile[] {
  const seen = new Map<string, AssetFile>()
  for (const d of docs) {
    if (!isAssetDoc(d) || typeof d.path !== 'string') continue
    const m = /^(images|files|private)\/([A-Za-z0-9._-]+)$/.exec(d.path) // WS-I: private assets travel with exports/snapshots too
    if (!m || seen.has(d.path)) continue
    seen.set(d.path, { kind: m[1] as AssetFile['kind'], file: m[2], path: d.path, sha1: typeof d.sha1hash === 'string' ? d.sha1hash : undefined, size: typeof d.size === 'number' ? d.size : undefined })
  }
  return [...seen.values()]
}

// WS-G preview images are referenced from the schema by relative path: "/images/<pid>/<dataset>/<file>". Their blobs
// travel with exports/snapshots and the paths are rewritten for the destination project.
const SCHEMA_IMG_RE = /^\/images\/[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*\/([a-f0-9]{40}-\d+x\d+\.[a-z0-9]+)$/

function mapStrings(v: unknown, fn: (s: string) => string): unknown {
  if (typeof v === 'string') return fn(v)
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn))
  if (isObj(v)) { const o: Obj = {}; for (const [k, x] of Object.entries(v)) o[k] = mapStrings(x, fn); return o }
  return v
}

/** Image files the schema itself references (page-builder preview images). */
export function schemaAssetFiles(def: unknown): AssetFile[] {
  const out = new Map<string, AssetFile>()
  mapStrings(def, (s) => { const m = SCHEMA_IMG_RE.exec(s); if (m) out.set(m[1], { kind: 'images', file: m[1], path: `images/${m[1]}` }); return s })
  return [...out.values()]
}

/** Rewrites schema preview-image paths for this instance (project id, default dataset). */
export function rewriteSchemaAssets<T>(app: App, projectId: string, def: T): T {
  const project = app.admin.project(projectId)
  const ds = project ? app.admin.dataset(projectId, project.settings.defaultDataset) : undefined
  return mapStrings(def, (s) => {
    const m = SCHEMA_IMG_RE.exec(s)
    if (!m) return s
    const dsName = /^\/images\/[^/]+\/([^/]+)\//.exec(s)?.[1] ?? ds?.name ?? 'production'
    return `/images/${projectId}/${dsName}/${m[1]}`
  }) as T
}

export function uniqueAssets(...lists: AssetFile[][]): AssetFile[] {
  const m = new Map<string, AssetFile>()
  for (const l of lists) for (const a of l) if (!m.has(a.path)) m.set(a.path, a)
  return [...m.values()]
}

/** Local path of a blob for this instance (data/blobs/<pid>/…). */
export function blobPath(app: App, projectId: string, path: string): string {
  // feat/comment-attachments: comment files (snapshots only) live in the private store under private/<pid>/comments/.
  const cf = COMMENT_FILE.exec(path)
  if (cf) return app.privateBlobs.path(privateBlobKey(projectId, `comments/${cf[1]}`))
  // WS-I: private assets live in the private blob store (never under a CDN-served key), also after an import/restore.
  const priv = /^private\/([A-Za-z0-9._-]+)$/.exec(path)
  if (priv) return app.privateBlobs.path(privateBlobKey(projectId, priv[1]))
  return app.blobs.path(app.blobKey(projectId, path))
}
/** WS-I: names of document types that hold private documents in a schema definition (marked in export manifests). */
export function privateTypeNames(def: unknown): string[] {
  const types = isObj(def) && Array.isArray(def.types) ? def.types : []
  return types.filter((t: any) => isObj(t) && (t.visibility === 'private' || t.perDocumentVisibility === true)).map((t: any) => String(t.name)) // TES-455
}
/**
 * P (TES-013): data ops write blobs to their local path (blobPath). On remote storage (S3) that path is a cache file,
 * so the bytes are stored in the bucket as well. No-op on local storage.
 */
/** feat/comment-attachments: a snapshot path of a comment attachment (blobs/comment-files/<file>). */
export const COMMENT_FILE = /^comment-files\/([a-f0-9]{40}(?:-\d{1,6}x\d{1,6})?\.[a-z0-9]{1,8})$/
export async function commitBlob(app: App, projectId: string, path: string): Promise<void> {
  const cf = COMMENT_FILE.exec(path)
  if (cf) { if (app.privateBlobs.putAsync) { const local = blobPath(app, projectId, path); if (existsSync(local)) await app.privateBlobs.putAsync(privateBlobKey(projectId, `comments/${cf[1]}`), readFileSync(local)) } return }
  const priv = /^private\/([A-Za-z0-9._-]+)$/.exec(path)
  const storage = priv ? app.privateBlobs : app.blobs
  if (!storage.putAsync) return
  const local = blobPath(app, projectId, path)
  if (existsSync(local)) await storage.putAsync(priv ? privateBlobKey(projectId, priv[1]) : app.blobKey(projectId, path), readFileSync(local))
}

/** Asset documents carry an absolute URL that depends on the instance; recompute it from `path`. */
export function fixAssetUrl(app: App, project: Project, ds: Dataset, d: Doc): Doc {
  if (!isAssetDoc(d) || typeof d.path !== 'string') return d
  const m = /^(images|files)\/(.+)$/.exec(d.path)
  if (!m) return d
  const url = app.assetUrl({ project, ds, access: systemAccess(project.id) }, m[2], m[1] as 'images' | 'files')
  return d.url === url ? d : { ...d, url }
}

// ------------------------------------------------------------------ diffs

const IGNORE_IN_DIFF = new Set(['_rev', '_updatedAt'])
export function contentKey(d: Doc): string {
  const o: Obj = {}
  for (const [k, v] of Object.entries(d)) if (!IGNORE_IN_DIFF.has(k)) o[k] = v
  return stableStringify(o)
}

export interface DocChange { id: string; type: string; op: 'added' | 'removed' | 'changed'; fields?: string[] }
export interface DocDiff { added: number; removed: number; changed: number; unchanged: number; changes: DocChange[]; truncated: boolean }

/** Content diff (ignoring _rev/_updatedAt) from `before` to `after`, with top-level changed fields. */
export function diffDocs(before: Iterable<Doc>, after: Iterable<Doc>, limit = 500): DocDiff {
  const a = new Map<string, Doc>(); for (const d of before) a.set(d._id, d)
  const b = new Map<string, Doc>(); for (const d of after) b.set(d._id, d)
  const changes: DocChange[] = []
  let added = 0, removed = 0, changed = 0, unchanged = 0
  for (const [id, d] of b) {
    const prev = a.get(id)
    if (!prev) { added++; changes.push({ id, type: d._type, op: 'added' }); continue }
    if (contentKey(prev) === contentKey(d)) { unchanged++; continue }
    changed++
    const keys = new Set([...Object.keys(prev), ...Object.keys(d)])
    const fields = [...keys].filter((k) => !IGNORE_IN_DIFF.has(k) && stableStringify(prev[k]) !== stableStringify(d[k])).sort()
    changes.push({ id, type: d._type, op: 'changed', fields })
  }
  for (const [id, d] of a) if (!b.has(id)) { removed++; changes.push({ id, type: d._type, op: 'removed' }) }
  changes.sort((x, y) => (x.id < y.id ? -1 : 1))
  return { added, removed, changed, unchanged, changes: changes.slice(0, limit), truncated: changes.length > limit }
}

// ------------------------------------------------------------------ atomic dataset replacement

export interface ReplaceResult { dataset: string; upserted: number; deleted: number; unchanged: number; /** TES-982: files that arrived public and stay private, as they are here */ keptPrivate?: number }

function normalizeIncoming(d: Doc, txId: string, now: string): Doc {
  if (!DOC_ID.test(d._id)) throw new SepareError(422, 'invalid_id', `Invalid document id ${JSON.stringify(d._id)}`, { hint: 'Ids: letters, digits, "_" and "-", optional "drafts." prefix' })
  if (typeof d._type !== 'string' || !d._type) throw new SepareError(422, 'bad_request', `Document ${d._id} has no _type`)
  // WS-S (TES-215): type names are schema names or dotted system types; never path fragments ("../x").
  if (!DOTTED_NAME.test(d._type) || d._type.length > 128) throw new SepareError(422, 'invalid_type', `Document ${d._id} has an invalid _type ${JSON.stringify(d._type)}`)
  const out = { ...d }
  if (typeof out._rev !== 'string' || !out._rev) out._rev = txId
  if (typeof out._createdAt !== 'string') out._createdAt = now
  if (typeof out._updatedAt !== 'string') out._updatedAt = out._createdAt as string
  return out as Doc
}

/** TES-584: who promotes, and their exception. */
export interface PromotionReview { access?: Access; exception?: { reason: unknown } }
/**
 * The review gate of a promotion: every published version that changes, against the rules of the target, and the ones it
 * removes (`removed`: published ids, with whether a draft of the document stays). Throws 409 review_required.
 */
export function promotionReview(app: App, project: Project, ds: Dataset, changed: Doc[], current: ReadonlyMap<string, Doc>, o: PromotionReview, author: string, dryRun = false, removed: { id: string; draftStays: boolean }[] = []) {
  const base = systemCtx(app, project, ds, author)
  const versions: PublishedVersion[] = changed.filter((d) => !isDraft(d._id) && !isAssetDoc(d)).map((d) => ({ id: d._id, type: d._type, before: current.get(d._id), after: d, source: d, draft: false }))
  for (const x of removed) { const d = isDraft(x.id) ? undefined : current.get(x.id); if (d && !isAssetDoc(d)) versions.push(takenDown(d, x.draftStays ? 'unpublish' : 'delete')) } // TES-973
  for (const d of changed) { const was = isDraft(d._id) ? undefined : current.get(d._id); if (was && was._type !== d._type && !isAssetDoc(was)) versions.push(takenDown(was, 'delete')) }
  const r = app.reviews.check(o.access ? { ...base, access: o.access } : base, versions, { review: o.exception ? { exception: o.exception } : {}, dryRun })
  if (r.error) throw r.error
  return r
}

/**
 * Make a dataset contain exactly `next` (atomically): one transaction with history rows of kind `kind`. Validation results are refreshed afterwards.
 * With notify, published changes are fanned out like normal commits (webhooks).
 */
export function replaceDataset(app: App, project: Project, ds: Dataset, nextDocs: Doc[], opts: { author: string; kind: string; notify?: boolean; /** TES-584: a promotion meets the review rules of the target */ review?: PromotionReview; label?: string; /** TES-560: an AI agent imports (every document it changes is AI content) */ aiImporter?: boolean
  /** TES-684: a restore of selected documents (not the dataset as it was): locked types refuse it like any edit. */ selected?: boolean }): ReplaceResult {
  const txId = newTxId()
  const now = nowIso()
  const current = app.store.load(ds)
  const next = new Map<string, Doc>()
  for (const d of nextDocs) {
    const n = fixAssetUrl(app, project, ds, normalizeIncoming(d, txId, now))
    if (next.has(n._id)) throw new SepareError(422, 'duplicate_id', `Document ${n._id} appears twice`)
    next.set(n._id, n)
  }
  // TES-586 (security review): an archive import never changes who wrote a note: an existing note keeps its author, so
  // an import cannot make someone else's personal note the importer's (and readable by them).
  if (opts.kind === 'import') for (const [id, d] of next) {
    const prev = current.get(id)
    if (d._type !== NOTE_TYPE || !prev || prev._type !== NOTE_TYPE) continue
    const author = authorOf(prev)
    if (author) d.author = author
    else delete d.author
  }
  reinherit(app.schemas.get(project.id), next) // TES-477: imports, restores and promotions do not pass through the write pipeline
  // TES-982: files with what the folders say here; none ends up more visible than it arrives or than it is now.
  const files = [...next.values()].filter(isAssetDoc)
  const arrived = new Set(files.filter((d) => !isPrivateLibraryFile(d)).map((d) => d._id))
  stampAssets(files, () => privateFolders(app.admin.db, ds.id), (id) => current.get(id), true)
  for (const d of files) next.set(d._id, d)
  const keptPrivate = files.filter((d) => arrived.has(d._id) && ownVisibility(d) === 'private').length
  const upserts: Doc[] = []
  const deletes: string[] = []
  let unchanged = 0
  const schema = app.schemas.get(project.id)
  for (const [id, d] of next) {
    const prev = current.get(id)
    // TES-610: "unchanged" is about content (an archive carries the _rev and _updatedAt it had then). A changed
    // document gets this transaction as its revision, as every other write does: keeping the archived _rev overwrote
    // that revision's history row (author, kind, time) and let a stale ifRevisionID pass again.
    if (prev && contentKey(prev) === contentKey(d)) { unchanged++; continue }
    d._rev = txId
    // TES-560: an archive import never brings a review (an archive can say anything): its stamps come without one, and
    // an AI agent's import is AI content throughout. Published versions of types with ai.requireHumanReview must not
    // newly hold unreviewed AI content, as on every publish path. A promotion (same server) and a snapshot restore
    // (the server's own backup) keep their stamps; a promotion meets the rule too.
    if (!isAssetDoc(d)) {
      if (opts.kind === 'import') {
        const s = unreviewed(stampOf(d._ai))
        const stamp = opts.aiImporter ? { generated: s?.generated ?? (prev ? 'assisted' as const : 'generated' as const), writtenAt: now } : s
        if (stamp) d._ai = stamp
        else delete d._ai
      }
      if ((opts.kind === 'import' || opts.kind === 'promote') && !isDraft(id) && requiresHumanReview(schema.get(d._type))) {
        const s = stampOf(d._ai), before = stampOf(prev?._ai)
        if (s && !s.reviewedAt && !(before && !before.reviewedAt && before.writtenAt === s.writtenAt)) throw humanReviewRequired(id, d._type, s)
      }
    }
    upserts.push(d)
  }
  for (const id of current.keys()) if (!next.has(id)) deletes.push(id)
  const before = new Map(deletes.map((id) => [id, current.get(id)!]))
  const events = (ups: Doc[], dels: string[], hasDraft: (id: string) => boolean) => [
    ...ups.filter((d) => !isDraft(d._id) && !isAssetDoc(d)).map((d) => ({ op: 'published' as const, doc: d, transactionId: txId, before: current.get(d._id) ?? null })),
    ...dels.filter((id) => !isDraft(id) && !isAssetDoc(before.get(id)!)).map((id) => ({ op: hasDraft(id) ? 'unpublished' as const : 'deleted' as const, doc: before.get(id)!, transactionId: txId, before: before.get(id) ?? null })),
  ]
  if (upserts.length || deletes.length) {
    // TES-684: a locked document type refuses a promotion or a restore of selected documents that changes its documents;
    // a restore of a snapshot or a backup replaces the data as it was and passes (the store commit lets it through by w.typeLocks).
    const asItWas = opts.kind === 'restore' && !opts.selected
    if (!asItWas) assertTypesUnlocked(app, project.id, [...upserts.flatMap((d) => [d._type, current.get(d._id)?._type]), ...deletes.map((id) => current.get(id)?._type)])
    // TES-559: a promotion or an import may not publish an embargoed version; a restore brings the data back as it was.
    if (opts.kind !== 'restore') { const schema = app.schemas.get(project.id); assertNotEmbargoed((t) => schema.get(t), upserts, (id) => current.get(id)) }
    // TES-584: a promotion publishes: what a review rule covers was approved with exactly this content. A restore brings the data back as it was.
    const reviewed = opts.kind === 'restore' ? null : promotionReview(app, project, ds, upserts, current, opts.review ?? {}, opts.author, false, deletes.map((id) => ({ id, draftStays: next.has(`drafts.${id}`) })))
    const kinds = new Map<string, string>([...upserts.map((d) => [d._id, opts.kind] as const), ...deletes.map((id) => [id, opts.kind] as const)])
    const w: PreparedWrite = { transactionId: txId, author: opts.author, upserts, deletes, validation: new Map(), mutations: [{ system: opts.kind, label: opts.label ?? '' }], kinds, schemaVersion: app.schemas.get(project.id).version,
      reviewed: reviewed ? { sources: reviewed.sources, record: reviewed.record } : 'exempt',
      previous: new Map([...upserts.map((d) => [d._id, current.get(d._id) ?? null] as const), ...deletes.map((id) => [id, current.get(id) ?? null] as const)]), // TES-450: for the commit listeners
      ...(asItWas ? { typeLocks: 'restore' as const } : {}), ...(opts.kind === 'restore' ? { embargo: 'restore' as const } : {}) }
    // TES-509: files follow the documents whose visibility the replace changes (their own switch, or what a page
    // inherits), as after any write: the job is stored with the commit.
    const visibility = visibilityChanges(app, project, current, next, upserts, deletes)
    // TES-147: with notify, webhook deliveries are enqueued in the same transaction; without, no listener is told.
    const ctx = systemCtx(app, project, ds, opts.author)
    app.content.commit(ctx, w, { carried: true, ...(opts.notify ? { events: events(upserts, deletes, (id) => next.has(`drafts.${id}`)) } : { quiet: true }), visibility })
    reviewed?.afterCommit?.()
    if (upserts.some((d) => !isDraft(d._id)) || deletes.some((id) => !isDraft(id))) app.admin.bumpContentVersion(ds.id)
    if (deletes.length) comments(app).forgetMissing(ds) // TES-521: comments go with documents a replace removes for good
  }
  return { dataset: ds.name, upserted: upserts.length, deleted: deletes.length, unchanged, ...(keptPrivate ? { keptPrivate } : {}) }
}

/** TES-509: the documents (base ids) that the replace makes private or public; new and removed ones do not count. */
function visibilityChanges(app: App, project: Project, current: Map<string, Doc>, next: Map<string, Doc>, upserts: Doc[], deletes: string[]): VisibilityChange[] {
  const privacy = privacyOf(app.schemas.get(project.id))
  if (!privacy.perDocument.size) return []
  const out: VisibilityChange[] = []
  const seen = new Set<string>()
  for (const id of [...upserts.map((d) => d._id), ...deletes]) {
    const b = isDraft(id) ? id.slice(7) : id
    if (seen.has(b)) continue
    seen.add(b)
    const was = current.get(b) ?? current.get(`drafts.${b}`), now = next.get(b) ?? next.get(`drafts.${b}`)
    if (!was || !now || !privacy.perDocument.has(now._type)) continue
    const priv = isPrivateDoc(now, privacy)
    if (isPrivateDoc(was, privacy) !== priv) out.push({ id: b, to: priv ? 'private' : 'public' })
  }
  return out
}

/** Revalidate after bulk writes so the issues report reflects imported/restored content. */
export function revalidate(app: App, projectId: string) {
  // TES-541: in chunks in the background after the first few hundred documents (the issues report says when it is not complete).
  try { void app.content.revalidateProject(projectId) } catch (e) { console.warn(`[separe] revalidation failed: ${(e as Error).message}`) }
  // WS-K: re-sync the route index after restores/imports (URLs that disappeared become previous paths → 308).
  try { app.routes.syncProject(app.project(projectId)) } catch (e) { console.warn(`[separe] route index sync failed: ${(e as Error).message}`) }
}

export function ensureDataset(app: App, projectId: string, name: string, visibility: 'public' | 'private' = 'private'): Dataset {
  if (!DATASET_NAME.test(name)) throw new SepareError(400, 'bad_request', `Invalid dataset name "${name}"`)
  return app.admin.dataset(projectId, name) ?? app.admin.createDataset(projectId, name, visibility)
}


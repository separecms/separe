// TES-561: preview links (core since TES-888; table preview_links, migration 043). A member with preview:share
// shares the draft of a document, or a content release, with someone who has no account. The link opens a read-only
// page on this server (src/server/routes/preview-links.ts, GET /preview/<token>); nothing here needs a website.
//
// The secret: 256 random bits in the URL. Stored as a SHA-256 hash, which is the lookup key, and never logged (the
// request log redacts route parameters named `token`). With SEPARE_SECRET_KEY the secret is also stored encrypted
// (src/lib/secrets.ts), so the link can be copied again; without the key it is shown once, when the link is made.
//
// What a link reads: exactly its target, through an access of its own (linkAccess):
//   - content:read in the link's dataset and nothing else;
//   - the type scope its creator had when the link was made (read_scope), so a referenced document outside it stays hidden;
//   - when a person made it (a session, or an agent credential acting for a person): that person's access now. A removed
//     member, a disabled account or a role that no longer reads the dataset stops the link at once (status "suspended").
// The page shows the target's own content. Of a referenced document it shows the title, of an asset the file, and only
// when the link's access reads them. Documents of a private type (form submissions, internal records) are never shown,
// as the target or by title; a document that is private by its own setting can be shared on purpose, and is not named
// as a reference of another one (linkReads).
//
// Files (TES-979): the third kind of target is a fixed list of files of the media library (`files` of the row; a folder
// is never shared live). Private files can be shared: that is the point of it, and whoever makes the link must read each
// of them. The entry keeps that choice (`private`): a file that was public when it was shared and is made private later
// leaves the page, because nobody chose to share a private file. A deleted file leaves it too, for good (`gone`: an
// upload of the same bytes has the same id). The page and the bytes ask sharedFiles() on every request.
//
// Who shares: the project's Who can share (settings.ts `share`, TES-888): "nobody" makes no links and opens none,
// "editors" lets everyone with preview:share make them, "admins" only project admins (shareRefusal).
// Who manages links: preview:share in the dataset. A caller sees the links whose target they may read. The URL is
// handed out again only to the link's creator and to callers who read everything in the dataset: a link can show
// documents (a whole release) its creator reads, which a type-limited caller must not gain by copying it.
import { sharingForbidden } from '../sharing/service.ts'
import { hidesReads } from '../sharing/model.ts'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES } from '../auth/write-scope.ts' // TES-583
import type { Doc } from '../query/index.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { newId, nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { stmt, runDeferred } from '../store/sqlite/db.ts'
import { can, personOf } from '../auth/permissions.ts'
import { baseOf, draftOf } from '../content/types.ts'
import { documentTitle } from '../schema/title.ts'
import { encryptSecret, decryptSecret, isEncrypted, secretKeyMaterial } from '../lib/secrets.ts'
import { isPrivateDoc, isPrivateLibraryFile, isPrivateType, privacyOf } from '../content/visibility.ts'
import { isLibraryFile, seesPrivate } from '../media/visibility.ts'
import { mediaLibrary } from '../media/library.ts'
import { releases } from '../releases/service.ts'
import { previewLinkSettings } from './settings.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export type PreviewTargetKind = 'document' | 'release' | 'files'
export type PreviewLinkStatus = 'active' | 'expiring' | 'expired' | 'revoked' | 'suspended'
export const PREVIEW_LINK_STATUSES: PreviewLinkStatus[] = ['active', 'expiring', 'expired', 'revoked', 'suspended']
/** Where a link opens. "cms": the read-only page of this server. A later destination (the project's website) is another value. */
export const PREVIEW_DESTINATIONS = ['cms'] as const
export const PREVIEW_LINK_LIMITS = { label: 120, perTarget: 25, perProject: 2000, expiringHours: 24, files: 100 } as const
export const PREVIEW_PATH = '/preview/'
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const DAY = 86_400_000

export interface PreviewLink {
  id: string
  projectId: string
  dataset: string
  target: { kind: PreviewTargetKind; id: string; type: string | null; title: string }
  destination: string
  label: string
  status: PreviewLinkStatus
  createdBy: { id: string; userId: string | null; name: string }
  createdAt: string
  updatedAt: string
  expiresAt: string
  revokedAt: string | null
  revokedBy: string | null
  revokedReason: string | null
  lastOpenedAt: string | null
  openCount: number
  /**
   * A link of files (target.kind "files"), else null: how many were shared, how many the page shows now (a deleted file
   * and one that was made private since are left out) and how many of those are private. `ids` names them, for one link.
   */
  files: { shared: number; count: number; private: number; ids?: string[] } | null
  /** Files only: may the visitor download them, and how often somebody did (a ZIP counts once). */
  allowDownload: boolean | null
  downloadCount: number | null
  /** The link itself, when the caller may copy it and the server stored it (see `urlState`). */
  url: string | null
  /** "available"; "not_stored" (a server without SEPARE_SECRET_KEY shows a link once); "not_yours" (only its creator, or a caller who reads every type, copies it). */
  urlState: 'available' | 'not_stored' | 'not_yours'
}

interface Row {
  id: string; project_id: string; dataset: string; target_kind: string; target_id: string; target_type: string | null; target_title: string; destination: string
  token_hash: string; token_sealed: string | null; label: string; read_scope: string; created_by: string; created_by_user: string | null; created_by_name: string
  created_at: string; updated_at: string; expires_at: string; revoked_at: string | null; revoked_by: string | null; revoked_reason: string | null
  last_opened_at: string | null; open_count: number | bigint
  files: string | null; allow_download: number | bigint; download_count: number | bigint
}

/** One file of a link, as stored. Its place in the list is its number in the addresses, so entries stay where they are. */
interface FileEntry { id: string; private?: true; gone?: true }
/** A file a link shows now. `n`: its number, from 1. */
export interface SharedFile { n: number; doc: Doc }

function entriesOf(r: Pick<Row, 'files'>): FileEntry[] {
  try { const v = JSON.parse(r.files ?? '[]'); return Array.isArray(v) ? v.filter((e): e is FileEntry => typeof e?.id === 'string') : [] } catch { return [] } // an unreadable list shares nothing
}
/** What a visitor sees as the name of a file: the name it was uploaded with. */
export const sharedFileName = (d: Doc): string => String(d.originalFilename || `file.${d.extension ?? 'bin'}`)

/** What the public page gets for a secret. `unknown` covers a malformed secret, no such link and a project that shares nothing. */
export type PreviewResolution =
  | { state: 'unknown' }
  | { state: 'expired' | 'gone'; link: { expiresAt: string } }
  | { state: 'ok'; row: Row; ctx: Ctx; link: { id: string; kind: PreviewTargetKind; targetId: string; expiresAt: string; label: string; allowDownload: boolean } }

const invalid = (message: string, o: { details?: unknown; hint?: string } = {}) => new SepareError(400, 'invalid_preview_link', message, {
  details: o.details, hint: o.hint ?? 'Send { "document": "<id>" }, { "release": "<id>" } or { "files": ["<asset id>", …] }, with "label" (optional) and "expiresInDays" or "expiresAt" (optional, within the project\'s maximum: GET /v1/projects/<project>/preview-links/settings)' })
const notFound = (id: string) => new SepareError(404, 'preview_link_not_found', `Preview link ${String(id).slice(0, 80)} not found`, { hint: 'GET /v1/projects/<project>/preview-links lists the links you may manage (MCP list_preview_links)' })

const services = new WeakMap<App, PreviewLinks>()
export function previewLinks(app: App): PreviewLinks {
  let s = services.get(app)
  if (!s) services.set(app, (s = new PreviewLinks(app)))
  return s
}

export class PreviewLinks {
  app: App
  constructor(app: App) {
    this.app = app
    // A deleted document or release takes its links with it (they are revoked, reason "target_deleted").
    app.content.listen({ name: 'preview-links', drafts: true, inTransaction: false, run: (ctx, w) => {
      if (!w.deletes.length) return
      const raw = app.store.load(ctx.ds)
      const gone = new Set<string>()
      for (const id of w.deletes) { const base = baseOf(id); if (!raw.has(base) && !raw.has(draftOf(base))) gone.add(base) }
      if (gone.size) { this.#targetsDeleted(ctx, 'document', gone); this.#filesDeleted(ctx, gone) }
    } })
    releases(app).eventListeners.push((ctx, op, release) => { if (op === 'release.deleted') this.#targetsDeleted(ctx, 'release', new Set([release.id])) })
  }
  get #db() { return this.app.admin.db }

  /** Can this server hand a link out again (it stores the secret encrypted)? */
  get storesLinks(): boolean { return !!secretKeyMaterial() }

  url(secret: string): string {
    return `${this.app.config.publicUrl.replace(/\/$/, '')}${PREVIEW_PATH}${secret}`
  }

  // ------------------------------------------------------------------------------------------------ access
  /**
   * The access a link reads with (see the top of this file), or null when its creator no longer reads the dataset.
   * `anonymous` with a permission set: a server-made access that no request can present.
   */
  linkAccess(r: Row, project: Project, ds: Dataset): Access | null {
    let scopes: unknown
    try { scopes = JSON.parse(r.read_scope) } catch { return null } // an unreadable scope never widens the link
    const lists = (Array.isArray(scopes) ? scopes : [null]).map((s) => (Array.isArray(s) ? s.filter((t): t is string => typeof t === 'string') : null))
    if (!lists.length) lists.push(null)
    const extra = lists.slice(1).map((read) => ({ read, write: [] as string[] }))
    if (r.created_by_user) {
      const user = this.app.admin.userById(r.created_by_user)
      if (!user || user.status !== 'active') return null
      const now = this.app.identity.access({ kind: 'user', user }, project.id)
      if (!can(now, 'content:read', ds.name)) return null
      extra.push({ read: now.types.read, write: [] })
    }
    return { principal: { kind: 'anonymous' }, projectId: project.id, perms: new Set(['content:read']), datasets: [ds.name], types: { read: lists[0], write: [] }, extraTypes: extra, writeScopes: NO_WRITE_SCOPES, author: `preview:${r.id}` }
  }

  /**
   * May a link (`ctx` carries its access) show this document: as its target, by title as a reference of the target, or
   * as a file the target uses?
   */
  linkReads(ctx: Ctx, doc: Doc | undefined, as: 'target' | 'reference' | 'asset'): doc is Doc {
    if (!doc || !this.app.content.canRead(ctx, doc)) return false
    if (as === 'asset') return !isPrivateLibraryFile(doc) // TES-982: a link is open to anyone who has it
    // TES-556 (security review S3): a restricted document shows on a link (as its target, in a release, by its title as
    // a reference) only while the link's maker has full access to it: a link shares it with anyone who has the URL.
    if (hidesReads(this.app.sharing.listsOf(ctx.ds, doc)) && this.app.sharing.levelOn(ctx, doc) !== 'full') return false // TES-852: a lock hides nothing
    const schema = this.app.schemas.get(ctx.project.id)
    if (isPrivateType(schema.get(doc._type))) return false
    return as === 'target' || !isPrivateDoc(doc, privacyOf(schema))
  }

  /** Is the file open only to people who sign in: private in the library, or in a private dataset? */
  #closed(ds: Dataset, d: Doc): boolean { return ds.visibility === 'private' || isPrivateLibraryFile(d) }

  /** The files of a link that it shows now (`ctx` carries the link's access; see the top of this file). */
  sharedFiles(ctx: Ctx, r: Pick<Row, 'files'>): SharedFile[] {
    const raw = this.app.store.load(ctx.ds)
    return entriesOf(r).flatMap((e, i) => {
      const doc = e.gone ? undefined : raw.get(e.id)
      return isLibraryFile(doc) && this.app.content.canRead(ctx, doc) && (e.private || !this.#closed(ctx.ds, doc)) ? [{ n: i + 1, doc }] : []
    })
  }

  /** The files a caller names, each one theirs to read (404 otherwise, as everywhere for a private file they may not see). */
  #filesOf(ctx: Ctx, v: unknown): Doc[] {
    const ids = Array.isArray(v) && v.every((x) => typeof x === 'string' && x) ? [...new Set(v as string[])] : []
    const max = PREVIEW_LINK_LIMITS.files
    if (!ids.length || ids.length > max) throw invalid(`files must be a list of 1 to ${max} asset ids`, { details: { field: 'files', max }, hint: ids.length > max ? `A link shares at most ${max} files: make several links` : 'Send { "files": ["image-…", "file-…"] }; GET /p/<project>/v1/assets/<dataset> (MCP list_assets) lists the ids' })
    return ids.map((id) => mediaLibrary(this.app).get(ctx, id))
  }

  /** How many private files the call would hand to anyone with the link: what an agent asks a person about. */
  privateFilesOf(ctx: Ctx, input: { files?: unknown }): number {
    return input.files === undefined ? 0 : this.#filesOf(ctx, input.files).filter((d) => this.#closed(ctx.ds, d)).length
  }
  /** The same for a change of a link: its private files, when it would stay open longer or start to allow downloads. */
  privateFilesWidened(project: Project, access: Access, id: string, patch: Record<string, unknown>, now = Date.now()): number {
    const r = this.#row(project, access, id)
    const longer = (patch.expiresAt !== undefined || patch.expiresInDays !== undefined) && this.#expiry(project.id, patch, now) > r.expires_at
    if (r.revoked_at || !(longer || (patch.allowDownload === true && !Number(r.allow_download)))) return 0
    return this.#filesNow(project, r)?.private ?? 0
  }

  /** `files` of a link's view; null for the other kinds. */
  #filesNow(project: Project, r: Row, ids = false): PreviewLink['files'] {
    if (r.target_kind !== 'files') return null
    const ds = this.app.admin.dataset(project.id, r.dataset)
    const access = ds ? this.linkAccess(r, project, ds) : null
    const now = ds && access ? this.sharedFiles({ project, ds, access }, r) : []
    return { shared: entriesOf(r).length, count: now.length, private: now.filter((f) => this.#closed(ds!, f.doc)).length, ...(ids ? { ids: now.map((f) => f.doc._id) } : {}) }
  }

  /** The read lists of every scope the creator is held to, as stored in read_scope. */
  #scopeOf(a: Access): string {
    return JSON.stringify([a.types.read, ...(a.userTypes ? [a.userTypes.read] : []), ...(a.extraTypes ?? []).map((s) => s.read)])
  }

  #status(r: Row, now: number, alive: (r: Row) => boolean): PreviewLinkStatus {
    if (r.revoked_at) return 'revoked'
    const left = Date.parse(r.expires_at) - now
    if (!(left > 0)) return 'expired'
    if (!alive(r)) return 'suspended'
    return left <= PREVIEW_LINK_LIMITS.expiringHours * 3_600_000 ? 'expiring' : 'active'
  }

  /** Whether each row's creator still reads its dataset, asked once per creator and dataset. */
  #aliveCheck(project: Project): (r: Row) => boolean {
    const memo = new Map<string, boolean>()
    return (r) => {
      const key = `${r.created_by_user ?? ''}\n${r.dataset}`
      let ok = memo.get(key)
      if (ok === undefined) {
        const ds = this.app.admin.dataset(project.id, r.dataset)
        ok = !!ds && (!r.created_by_user || this.linkAccess({ ...r, read_scope: '[null]' }, project, ds) !== null)
        memo.set(key, ok)
      }
      return ok
    }
  }

  /** May the caller see this link (its target is inside what they read)? */
  #visible(project: Project, access: Access, r: Row): boolean {
    const ds = this.app.admin.dataset(project.id, r.dataset)
    if (!ds || !can(access, 'preview:share', ds.name) || !can(access, 'content:read', ds.name)) return false
    const ctx: Ctx = { project, ds, access }
    if (r.target_kind === 'release') return true
    const raw = this.app.store.load(ds)
    // Every file must be the caller's to read. The title can name a deleted file, which only people who see private files know of.
    if (r.target_kind === 'files') return entriesOf(r).every((e) => { const d = e.gone ? undefined : raw.get(e.id); return d ? this.app.content.canRead(ctx, d) : seesPrivate(ctx) })
    const live = [raw.get(draftOf(r.target_id)), raw.get(r.target_id)].filter((d): d is Doc => !!d)
    if (live.length) return live.every((d) => this.app.content.canRead(ctx, d))
    // A deleted document: its type is left to judge by, and its restriction (TES-556; kept until the Trash purges it).
    return !!r.target_type && this.app.content.canReadType(ctx, r.target_type, 'private') && !this.app.content.hiddenIn(ctx).has(r.target_id)
  }

  /** May the caller copy the link again: its creator, or a caller who reads every type of the dataset. */
  #mayCopy(project: Project, access: Access, r: Row): boolean {
    const person = personOf(access)
    if (person ? person === r.created_by_user : access.author === r.created_by) return true
    const ds = this.app.admin.dataset(project.id, r.dataset)
    return !!ds && can(access, 'content:read', ds.name) && this.app.content.readsEverything({ project, access })
  }

  #view(project: Project, access: Access, r: Row, now: number, alive: (r: Row) => boolean, one = true): PreviewLink {
    let url: string | null = null
    let urlState: PreviewLink['urlState'] = 'not_stored'
    if (r.token_sealed && isEncrypted(r.token_sealed) && secretKeyMaterial()) {
      urlState = this.#mayCopy(project, access, r) ? 'available' : 'not_yours'
      if (urlState === 'available') { try { url = this.url(decryptSecret(r.token_sealed)) } catch { urlState = 'not_stored' } } // another key since: as if it was never stored
    }
    return {
      id: r.id, projectId: r.project_id, dataset: r.dataset,
      target: { kind: r.target_kind as PreviewTargetKind, id: r.target_id, type: r.target_type, title: r.target_title },
      destination: r.destination, label: r.label, status: this.#status(r, now, alive),
      createdBy: { id: r.created_by, userId: r.created_by_user, name: r.created_by_name },
      createdAt: r.created_at, updatedAt: r.updated_at, expiresAt: r.expires_at,
      revokedAt: r.revoked_at, revokedBy: r.revoked_by, revokedReason: r.revoked_reason,
      lastOpenedAt: r.last_opened_at, openCount: Number(r.open_count),
      files: this.#filesNow(project, r, one), allowDownload: r.target_kind === 'files' ? !!Number(r.allow_download) : null, downloadCount: r.target_kind === 'files' ? Number(r.download_count) : null,
      url, urlState,
    }
  }

  // ------------------------------------------------------------------------------------------------ input
  #label(v: unknown): string {
    if (v === undefined || v === null) return ''
    if (typeof v !== 'string') throw invalid('label must be a string', { details: { field: 'label' } })
    const label = v.trim()
    if (label.length > PREVIEW_LINK_LIMITS.label || /[\r\n\u0000]/.test(label)) throw invalid(`label must be one line of up to ${PREVIEW_LINK_LIMITS.label} characters`, { details: { field: 'label', max: PREVIEW_LINK_LIMITS.label } })
    return label
  }

  #allowDownload(v: unknown, kind: PreviewTargetKind): boolean {
    if (v === undefined || v === null) return true
    if (typeof v !== 'boolean') throw invalid('allowDownload must be true or false', { details: { field: 'allowDownload' } })
    if (kind !== 'files') throw invalid('allowDownload is for links of files', { details: { field: 'allowDownload' }, hint: 'Leave allowDownload out for a document or a release' })
    return v
  }

  /** The expiry of a new or changed link: `expiresAt` (a time) or `expiresInDays`, else the project's default; never past its maximum. */
  #expiry(projectId: string, input: { expiresAt?: unknown; expiresInDays?: unknown }, now: number): string {
    const s = previewLinkSettings(this.app, projectId)
    const max = now + s.maxExpiryDays * DAY
    const tooLong = (field: string) => invalid(`A preview link in this project is valid for at most ${s.maxExpiryDays} days`, { details: { field, maxExpiryDays: s.maxExpiryDays, latest: new Date(max).toISOString() },
      hint: `Choose an expiry within ${s.maxExpiryDays} days from now. A project admin changes the maximum in Settings › Preview links (PATCH /v1/projects/<project>/preview-links/settings)` })
    if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresInDays !== undefined && input.expiresInDays !== null) throw invalid('Send expiresAt or expiresInDays, not both', { details: { field: 'expiresAt' } })
    if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
      const d = input.expiresInDays
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 1) throw invalid('expiresInDays must be a whole number of days, at least 1', { details: { field: 'expiresInDays' } })
      if (d > s.maxExpiryDays) throw tooLong('expiresInDays')
      return new Date(now + d * DAY).toISOString()
    }
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      const t = typeof input.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(input.expiresAt) ? Date.parse(input.expiresAt) : NaN
      if (!Number.isFinite(t)) throw invalid('expiresAt must be an ISO 8601 time such as 2027-01-31T17:00:00Z', { details: { field: 'expiresAt' } })
      if (t <= now + 60_000) throw invalid('expiresAt must be in the future', { details: { field: 'expiresAt' }, hint: 'Choose a later time. To end a link now, revoke it (DELETE /v1/projects/<project>/preview-links/<id>, MCP revoke_preview_links)' })
      if (t > max + 60_000) throw tooLong('expiresAt')
      return new Date(Math.min(t, max)).toISOString()
    }
    return new Date(now + s.defaultExpiryDays * DAY).toISOString()
  }

  // ------------------------------------------------------------------------------------------------ management
  /**
   * TES-888: why the project's Who can share refuses this caller (null: they may share). The permission preview:share
   * is checked on its own (create).
   */
  shareRefusal(project: Project, access: Access): SepareError | null {
    const share = previewLinkSettings(this.app, project.id).share
    if (share === 'editors' || (share === 'admins' && can(access, 'admin'))) return null
    return new SepareError(403, 'preview_sharing_not_allowed', share === 'nobody' ? 'This project does not share preview links' : 'In this project only admins share preview links', {
      details: { share },
      hint: `A project admin chooses who can share in Settings › Preview links (PATCH /v1/projects/<project>/preview-links/settings { "share": "editors" | "admins" | "nobody" }; MCP update_settings { section: "previewLinks" })`,
    })
  }

  /** Make a link to a document, a release or files of `ctx` (the caller's own access; preview:share is checked here). */
  create(ctx: Ctx, input: Record<string, unknown>, now = Date.now()): { link: PreviewLink; url: string } {
    const { project, ds, access } = ctx
    if (!can(access, 'preview:share', ds.name)) throw new SepareError(403, 'forbidden', 'Sharing a preview link needs the preview:share permission in the dataset', { details: { required: 'preview:share' }, hint: 'Editors, developers and admins have it; a project admin can grant it with a custom role' })
    const refused = this.shareRefusal(project, access)
    if (refused) throw refused
    // A link shows drafts: its creator must read them. (Published documents of a public dataset are readable without content:read.)
    if (!can(access, 'content:read', ds.name)) throw new SepareError(403, 'forbidden', 'Sharing a preview link needs content:read in the dataset: a link shows drafts', { details: { required: 'content:read' }, hint: 'Use a credential that reads the dataset\'s content, or ask a project admin for a role with content:read and preview:share' })
    const known = ['document', 'release', 'files', 'allowDownload', 'label', 'expiresAt', 'expiresInDays', 'dataset', 'destination']
    const extra = Object.keys(input).filter((k) => !known.includes(k))
    if (extra.length) throw invalid(`Unknown field: ${extra.join(', ')}`, { details: { allowed: known } })
    if (input.destination !== undefined && !(PREVIEW_DESTINATIONS as readonly unknown[]).includes(input.destination)) throw invalid('destination must be "cms": a preview link opens on this server', { details: { field: 'destination', allowed: [...PREVIEW_DESTINATIONS] } })
    const hasDoc = typeof input.document === 'string' && !!input.document
    const hasRelease = typeof input.release === 'string' && !!input.release
    const hasFiles = input.files !== undefined && input.files !== null
    if (Number(hasDoc) + Number(hasRelease) + Number(hasFiles) !== 1) throw invalid('Name what to share: "document" (a document id), "release" (a release id) or "files" (asset ids), one of them')
    const label = this.#label(input.label)
    const expiresAt = this.#expiry(project.id, input, now)

    let kind: PreviewTargetKind, targetId: string, type: string | null = null, title = ''
    let files: FileEntry[] | null = null
    const allowDownload = this.#allowDownload(input.allowDownload, hasFiles ? 'files' : hasDoc ? 'document' : 'release')
    if (hasDoc) {
      kind = 'document'
      targetId = baseOf(String(input.document))
      this.app.content.assertReadable(ctx, targetId)
      const raw = this.app.store.load(ds)
      const doc = raw.get(draftOf(targetId)) ?? raw.get(targetId)
      if (!doc) throw documentNotFound(targetId)
      // TES-556 (security review S3): a link shows a restricted document to anyone who has it, which changes who reads
      // it: only who may change its access (full) makes one.
      const level = this.app.sharing.levelOn(ctx, doc)
      if (hidesReads(this.app.sharing.listsOf(ctx.ds, doc)) && level !== 'full') throw sharingForbidden(targetId, 'A preview link shows it to anyone with the link, so it needs full access')
      const def = this.app.schemas.get(project.id).get(doc._type)
      type = doc._type
      title = documentTitle(def, doc, project.settings.i18n.defaultLanguage, { max: 200 })
    } else if (hasFiles) {
      kind = 'files'
      const docs = this.#filesOf(ctx, input.files)
      files = docs.map((d) => ({ id: d._id, ...(this.#closed(ds, d) ? { private: true as const } : {}) }))
      targetId = docs[0]._id
      type = docs[0]._type
      title = `${sharedFileName(docs[0]).slice(0, 180)}${docs.length > 1 ? ` and ${docs.length - 1} more` : ''}`
    } else {
      if (!previewLinkSettings(this.app, project.id).releases) throw new SepareError(403, 'preview_releases_disabled', 'This project shares single documents only: sharing a release is turned off', { hint: 'Share the documents one by one, or ask a project admin to allow releases in Settings › Preview links (PATCH /v1/projects/<project>/preview-links/settings { "releases": true })' })
      kind = 'release'
      const r = releases(this.app).get(ctx, String(input.release)) // 404 release_not_found
      targetId = r.id
      title = r.title
    }

    const count = (sql: string, ...p: unknown[]) => Number((stmt(this.#db, sql).get(...(p as never[])) as { n: number | bigint }).n)
    if (count('SELECT COUNT(*) AS n FROM preview_links WHERE project_id = ?', project.id) >= PREVIEW_LINK_LIMITS.perProject) {
      throw new SepareError(409, 'too_many_preview_links', `A project holds at most ${PREVIEW_LINK_LIMITS.perProject} preview links`, { hint: 'Expired and revoked links are deleted after the retention of Settings › Preview links; shorten it, or wait for the daily clean-up' })
    }
    // Files: the limit is for the same selection, not for the file that happens to come first in it.
    const selection = files && JSON.stringify(files.map((f) => f.id).sort())
    const valid = (stmt(this.#db, 'SELECT files FROM preview_links WHERE project_id = ? AND dataset = ? AND target_kind = ? AND target_id = ? AND revoked_at IS NULL AND expires_at > ?').all(project.id, ds.name, kind, targetId, new Date(now).toISOString()) as unknown as Pick<Row, 'files'>[])
      .filter((r) => !selection || JSON.stringify(entriesOf(r).map((f) => f.id).sort()) === selection)
    if (valid.length >= PREVIEW_LINK_LIMITS.perTarget) {
      throw new SepareError(409, 'too_many_preview_links', `At most ${PREVIEW_LINK_LIMITS.perTarget} links of ${files ? 'the same files' : `one ${kind}`} can be valid at a time`, { details: { kind, id: targetId, max: PREVIEW_LINK_LIMITS.perTarget }, hint: 'Revoke a link that is no longer needed (DELETE /v1/projects/<project>/preview-links/<id>, MCP revoke_preview_links), or send the same link to several people' })
    }

    const secret = randomSecret(32)
    const id = newId('plk')
    const at = new Date(now).toISOString()
    const principal = access.principal
    const name = principal.kind === 'user' ? principal.user.name || principal.user.email : access.agent?.kind === 'token' ? access.agent.label : 'API'
    const row: Row = {
      id, project_id: project.id, dataset: ds.name, target_kind: kind, target_id: targetId, target_type: type, target_title: title, destination: 'cms',
      token_hash: sha256(secret), token_sealed: this.storesLinks ? encryptSecret(secret) : null, label, read_scope: this.#scopeOf(access),
      created_by: access.author, created_by_user: personOf(access), created_by_name: String(name ?? '').slice(0, 200),
      created_at: at, updated_at: at, expires_at: expiresAt, revoked_at: null, revoked_by: null, revoked_reason: null, last_opened_at: null, open_count: 0,
      files: files && JSON.stringify(files), allow_download: allowDownload ? 1 : 0, download_count: 0,
    }
    // The link must open for its own target: a template or a note is readable by its writers, never through a link.
    if (kind === 'document') {
      const la = this.linkAccess(row, project, ds)
      const raw = this.app.store.load(ds)
      const doc = raw.get(draftOf(targetId)) ?? raw.get(targetId)
      if (!la || !this.linkReads({ project, ds, access: la }, doc, 'target')) throw invalid('This document cannot be shared with a preview link', { details: { document: targetId, type }, hint: 'Documents of a private type (form submissions, internal records), documents shared with chosen people, templates and notes are not shared by link' })
    }
    if (files) {
      const la = this.linkAccess(row, project, ds)
      if (!la || this.sharedFiles({ project, ds, access: la }, row).length !== files.length) throw invalid('These files cannot be shared with a preview link', { hint: 'The link reads with your access, and it cannot open every file you named' })
    }
    stmt(this.#db, `INSERT INTO preview_links (id, project_id, dataset, target_kind, target_id, target_type, target_title, destination, token_hash, token_sealed, label, read_scope,
      created_by, created_by_user, created_by_name, created_at, updated_at, expires_at, files, allow_download) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(row.id, row.project_id, row.dataset, row.target_kind, row.target_id, row.target_type, row.target_title, row.destination, row.token_hash, row.token_sealed, row.label, row.read_scope,
        row.created_by, row.created_by_user, row.created_by_name, row.created_at, row.updated_at, row.expires_at, row.files, row.allow_download)
    this.app.activity.record({ action: 'preview_link.created', projectId: project.id, dataset: ds.name, actor: access, docType: type,
      target: this.#logged(row), details: { linkId: id, kind, label, expiresAt, ...(files ? { files: files.length, private: files.filter((f) => f.private).length, allowDownload } : {}) } })
    const link = this.#view(project, access, row, now, () => true)
    return { link: { ...link, url: this.url(secret), urlState: 'available' }, url: this.url(secret) }
  }

  /** The target as the activity log names it. More people read the log than private files: a selection with one is only counted. */
  #logged(r: Row): { type: string; id: string; label: string } {
    const files = r.target_kind === 'files' ? entriesOf(r) : null
    const hidden = files?.some((f) => { const d = f.gone ? undefined : this.app.store.load(this.app.admin.dataset(r.project_id, r.dataset)!).get(f.id); return f.private || !d || isPrivateLibraryFile(d) })
    return hidden ? { type: r.target_kind, id: r.id, label: files!.length === 1 ? 'a private file' : `${files!.length} files` } : { type: r.target_kind, id: r.target_id, label: r.target_title }
  }

  #rows(projectId: string, f: { dataset?: string; kind?: string; targetId?: string } = {}): Row[] {
    const where = ['project_id = ?']
    const params: unknown[] = [projectId]
    if (f.dataset) { where.push('dataset = ?'); params.push(f.dataset) }
    if (f.kind) { where.push('target_kind = ?'); params.push(f.kind) }
    if (f.targetId && f.kind !== 'files') { where.push('target_id = ?'); params.push(f.targetId) }
    const rows = stmt(this.#db, `SELECT * FROM preview_links WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id`).all(...(params as never[])) as unknown as Row[]
    return f.targetId && f.kind === 'files' ? rows.filter((r) => entriesOf(r).some((e) => e.id === f.targetId && !e.gone)) : rows // any file of the list
  }

  /** The links of a project the caller may manage, newest first; narrowed to a dataset, a target, statuses or a search text. */
  list(project: Project, access: Access, f: { dataset?: string; kind?: PreviewTargetKind; targetId?: string; statuses?: PreviewLinkStatus[]; q?: string } = {}, now = Date.now()): PreviewLink[] {
    const alive = this.#aliveCheck(project)
    const q = f.q?.trim().toLowerCase()
    const out: PreviewLink[] = []
    for (const r of this.#rows(project.id, { dataset: f.dataset, kind: f.kind, targetId: f.targetId ? baseOf(f.targetId) : undefined })) {
      if (!this.#visible(project, access, r)) continue
      const link = this.#view(project, access, r, now, alive, false)
      if (f.statuses?.length && !f.statuses.includes(link.status)) continue
      if (q && ![link.label, link.target.title, link.target.id, link.createdBy.name].some((s) => s.toLowerCase().includes(q))) continue
      out.push(link)
    }
    return out
  }

  #row(project: Project, access: Access, id: string): Row {
    const r = stmt(this.#db, 'SELECT * FROM preview_links WHERE id = ? AND project_id = ?').get(String(id), project.id) as unknown as Row | undefined
    if (!r || !this.#visible(project, access, r)) throw notFound(id)
    return r
  }

  get(project: Project, access: Access, id: string, now = Date.now()): PreviewLink {
    return this.#view(project, access, this.#row(project, access, id), now, this.#aliveCheck(project))
  }

  /** Change a link's label or expiry (extend or shorten, within the project's maximum from now). A revoked link stays revoked. */
  update(project: Project, access: Access, id: string, patch: Record<string, unknown>, now = Date.now()): PreviewLink {
    const r = this.#row(project, access, id)
    const known = ['label', 'expiresAt', 'expiresInDays', 'allowDownload']
    const extra = Object.keys(patch).filter((k) => !known.includes(k))
    if (extra.length) throw invalid(`Unknown field: ${extra.join(', ')}`, { details: { allowed: known }, hint: 'Send { "label"?: "…", "expiresAt"?: "<ISO time>" | "expiresInDays"?: <days>, "allowDownload"?: true | false (links of files) }' })
    if (r.revoked_at) throw new SepareError(409, 'preview_link_revoked', 'This preview link was revoked and cannot be changed', { hint: 'Make a new link (POST /v1/projects/<project>/preview-links, MCP create_preview_link)' })
    const label = patch.label !== undefined ? this.#label(patch.label) : r.label
    const expires = patch.expiresAt !== undefined || patch.expiresInDays !== undefined ? this.#expiry(project.id, patch, now) : r.expires_at
    const download = patch.allowDownload !== undefined && patch.allowDownload !== null ? Number(this.#allowDownload(patch.allowDownload, r.target_kind as PreviewTargetKind)) : Number(r.allow_download)
    const changed = [...(label !== r.label ? ['label'] : []), ...(expires !== r.expires_at ? ['expiresAt'] : []), ...(download !== Number(r.allow_download) ? ['allowDownload'] : [])]
    if (!changed.length) return this.#view(project, access, r, now, this.#aliveCheck(project))
    const at = new Date(now).toISOString()
    stmt(this.#db, 'UPDATE preview_links SET label = ?, expires_at = ?, allow_download = ?, updated_at = ? WHERE id = ?').run(label, expires, download, at, r.id)
    this.app.activity.record({ action: 'preview_link.updated', projectId: project.id, dataset: r.dataset, actor: access, docType: r.target_type,
      target: this.#logged(r), details: { linkId: r.id, kind: r.target_kind, changed, label, expiresAt: expires, ...(r.target_kind === 'files' ? { allowDownload: !!download } : {}) } })
    return this.#view(project, access, { ...r, label, expires_at: expires, allow_download: download, updated_at: at }, now, this.#aliveCheck(project))
  }

  /** Revoke links: each stops opening at once and for good. Ids that are already revoked are returned as they are. All ids must exist (404 otherwise, nothing changed). */
  revoke(project: Project, access: Access, ids: string[], now = Date.now()): PreviewLink[] {
    const rows = [...new Set(ids)].map((id) => this.#row(project, access, id))
    const at = new Date(now).toISOString()
    const out: PreviewLink[] = []
    for (const r of rows) {
      if (!r.revoked_at) {
        stmt(this.#db, 'UPDATE preview_links SET revoked_at = ?, revoked_by = ?, revoked_reason = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL').run(at, access.author, 'revoked', at, r.id)
        this.app.activity.record({ action: 'preview_link.revoked', projectId: project.id, dataset: r.dataset, actor: access, docType: r.target_type,
          target: this.#logged(r), details: { linkId: r.id, kind: r.target_kind, label: r.label } })
      }
      out.push(this.#view(project, access, r.revoked_at ? r : { ...r, revoked_at: at, revoked_by: access.author, revoked_reason: 'revoked', updated_at: at }, now, () => true))
    }
    return out
  }

  #targetsDeleted(ctx: Ctx, kind: PreviewTargetKind, ids: Set<string>) {
    const open = (stmt(this.#db, 'SELECT * FROM preview_links WHERE project_id = ? AND dataset = ? AND target_kind = ? AND revoked_at IS NULL').all(ctx.project.id, ctx.ds.name, kind) as unknown as Row[]).filter((r) => ids.has(r.target_id))
    if (!open.length) return
    const at = nowIso()
    const by = new Map<string, Row[]>()
    for (const r of open) {
      stmt(this.#db, 'UPDATE preview_links SET revoked_at = ?, revoked_by = ?, revoked_reason = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL').run(at, ctx.access.author, 'target_deleted', at, r.id)
      by.set(r.target_id, [...(by.get(r.target_id) ?? []), r])
    }
    for (const [targetId, list] of by) {
      this.app.activity.record({ action: 'preview_link.revoked', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, docType: list[0].target_type,
        target: { type: kind, id: targetId, label: list[0].target_title }, details: { kind, reason: 'target_deleted', links: list.length } })
    }
  }

  /** Files that were deleted leave every link that shares them; a link without any file left ends. */
  #filesDeleted(ctx: Ctx, ids: Set<string>) {
    const open = stmt(this.#db, "SELECT * FROM preview_links WHERE project_id = ? AND dataset = ? AND target_kind = 'files' AND revoked_at IS NULL").all(ctx.project.id, ctx.ds.name) as unknown as Row[]
    const at = nowIso()
    for (const r of open) {
      const entries = entriesOf(r)
      if (!entries.some((e) => !e.gone && ids.has(e.id))) continue
      const left = entries.map((e) => (ids.has(e.id) ? { ...e, gone: true as const } : e))
      const files = JSON.stringify(left)
      if (left.some((e) => !e.gone)) { stmt(this.#db, 'UPDATE preview_links SET files = ?, updated_at = ? WHERE id = ?').run(files, at, r.id); continue }
      stmt(this.#db, 'UPDATE preview_links SET files = ?, revoked_at = ?, revoked_by = ?, revoked_reason = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL').run(files, at, ctx.access.author, 'target_deleted', at, r.id)
      this.app.activity.record({ action: 'preview_link.revoked', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, docType: r.target_type,
        target: this.#logged({ ...r, files }), details: { linkId: r.id, kind: 'files', reason: 'target_deleted', links: 1 } })
    }
  }

  // ------------------------------------------------------------------------------------------------ the public page
  /**
   * The link behind a secret. Unknown, malformed, of a deleted project and of a project that shares nothing all answer
   * `unknown`: nothing tells them apart outside. `expired` and `gone` (revoked, its target deleted, its creator without
   * access) are told only to someone who holds a secret that was valid once.
   */
  resolve(secret: string, now = Date.now()): PreviewResolution {
    if (typeof secret !== 'string' || !TOKEN.test(secret)) return { state: 'unknown' }
    const r = stmt(this.#db, 'SELECT * FROM preview_links WHERE token_hash = ?').get(sha256(secret)) as unknown as Row | undefined
    if (!r || r.destination !== 'cms') return { state: 'unknown' }
    const project = this.app.admin.project(r.project_id)
    if (!project || previewLinkSettings(this.app, project.id).share === 'nobody') return { state: 'unknown' }
    const link = { expiresAt: r.expires_at }
    if (r.revoked_at) return { state: 'gone', link }
    if (!(Date.parse(r.expires_at) > now)) return { state: 'expired', link }
    const ds = this.app.admin.dataset(project.id, r.dataset)
    const access = ds ? this.linkAccess(r, project, ds) : null
    if (!ds || !access) return { state: 'gone', link }
    if (r.target_kind === 'release' && !previewLinkSettings(this.app, project.id).releases) return { state: 'gone', link }
    if (r.target_kind === 'files' && !this.sharedFiles({ project, ds, access }, r).length) return { state: 'gone', link }
    return { state: 'ok', row: r, ctx: { project, ds, access }, link: { id: r.id, kind: r.target_kind as PreviewTargetKind, targetId: r.target_id, expiresAt: r.expires_at, label: r.label, allowDownload: !!Number(r.allow_download) } }
  }

  /** Count one open of the page. Deferred: a busy database never fails the page. */
  opened(id: string, now = Date.now()) {
    runDeferred(this.#db, 'UPDATE preview_links SET open_count = open_count + 1, last_opened_at = ? WHERE id = ?', new Date(now).toISOString(), id)
  }

  /** Count one download: a file, or the archive of all of them. */
  downloaded(id: string) {
    runDeferred(this.#db, 'UPDATE preview_links SET download_count = download_count + 1 WHERE id = ?', id)
  }

  // ------------------------------------------------------------------------------------------------ maintenance
  /** Delete expired and revoked links past their project's retention. Runs whatever the project's Who can share says. */
  cleanUp(now = Date.now()): number {
    const at = new Date(now).toISOString()
    const projects = stmt(this.#db, `SELECT DISTINCT project_id FROM preview_links WHERE (revoked_at IS NOT NULL OR expires_at < ?) AND ${notInTrash()}`).all(at) as { project_id: string }[]
    let deleted = 0
    for (const { project_id } of projects) {
      const cutoff = new Date(now - previewLinkSettings(this.app, project_id).retentionDays * DAY).toISOString()
      const r = stmt(this.#db, 'DELETE FROM preview_links WHERE project_id = ? AND ((revoked_at IS NOT NULL AND revoked_at < ?) OR (revoked_at IS NULL AND expires_at < ?))').run(project_id, cutoff, cutoff)
      deleted += Number(r.changes)
    }
    return deleted
  }
}

/** Daily, first run a few minutes after boot. */
export function startPreviewLinkCleanUp(app: App, intervalMs = DAY): () => void {
  return app.jobs.every('preview-links-clean-up', { intervalMs, firstMs: 4 * 60_000, run: () => { previewLinks(app).cleanUp() } })
}

export const isPreviewTargetKind = (v: unknown): v is PreviewTargetKind => v === 'document' || v === 'release' || v === 'files'

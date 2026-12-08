// TES-587: Other files, the service over every file source (src/files/registry.ts). One list for the files outside the
// media library: comment attachments, form uploads, files of private documents and plugin sources. Routes:
// src/server/routes/files.ts; MCP: src/mcp/tools/files.ts; guide: docs/guides/images-and-media/other-files-and-privacy.md#other-files.
//
// Access: the permission `files:manage` in a dataset (project admins and owners, custom roles and tokens that grant it,
// the superadmin). A caller without it in any dataset gets 403 everywhere. Inside a dataset each source applies its
// own rule (the comment's document, the submission must be readable), and every operation fetches the file again
// through the source with the caller's access, so a list that went stale never reaches a file the caller lost.
import { NOTE_TYPE } from '../notes/model.ts' // TES-586
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Access } from '../auth/permissions.ts'
import type { Dataset, Project } from '../store/types.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { fileSources, fileId, parseFileId, FILE_STATES, type FileSource, type SourceFile, type FileState, type FileBody, type FileUse } from './registry.ts'
import './sources/index.ts'
import './plugins.ts' // plugin file sources
import { kindOf, ASSET_KINDS, type AssetKind } from '../media/kinds.ts'
import { people } from '../content/people.ts'
import { checkUrlSignature, urlSignature, windowExpiry, type SignatureCheck, type UrlSigning } from '../lib/signed-url.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { zipStream, zipNames, type ZipEntry } from '../media/zip.ts'
import { statSync, readFileSync } from 'node:fs'
import { assertNotAiDestroy, assertNotAiExpose } from '../ai/runtime/scope.ts'
import { assetFolders } from '../media/folders.ts'
import { projectStorage } from '../organizations/usage.ts'
import { systemAccess } from '../dataops/core.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121

/** Limits of one ZIP download, one delete and one page. */
export const FILE_LIMITS = {
  zipFiles: 500,
  zipBytes: 1024 * 1024 * 1024,
  /** ZIP downloads that may run at once per project (plugin files are held in memory while they stream). */
  zipsPerProject: 2,
  deleteFiles: 200,
  pageSize: 200,
  /** Bytes a copy to the library reads into memory (the media pipeline's input). */
  copyBytes: 200 * 1024 * 1024,
} as const

export const FILE_SORTS = ['createdAt', 'name', 'size'] as const

export interface FileQuery {
  dataset?: string
  source?: string[]
  kind?: string[]
  state?: string[]
  /** Uploader ids (usr_…, tok_…) or kinds (`visitor`, `system`). */
  uploader?: string[]
  /** "Files of this person": a user id or an email address (see personMatcher). */
  person?: string
  from?: string
  to?: string
  minSize?: number
  maxSize?: number
  q?: string
  page?: number
  pageSize?: number
  sort?: string
  order?: string
}

export interface FileView {
  id: string
  source: string
  sourceLabel: string
  dataset: string
  name: string
  mimeType: string
  kind: AssetKind
  size: number
  width?: number
  height?: number
  pages?: number
  createdAt: string
  state: FileState
  private: boolean
  uploadedBy: { kind: string; id: string | null; name: string } | null
  usedIn: (FileUse & { studioUrl: string | null })[]
  /** Signed for 30 to 60 minutes: inline for images and PDFs in the Studio, else a download. */
  url: string
  thumbUrl?: string
  downloadUrl: string
  expiresAt: string
  /** What the source lets a caller do with it. */
  can: { delete: boolean; copyToLibrary: boolean }
}

interface Located { project: Project; ds: Dataset; ctx: Ctx; source: FileSource; file: SourceFile }

// The id is not echoed: a caller learns nothing from ids of other projects (test/security-organizations-walk.test.ts).
const notFound = (_id: string) => new SepareError(404, 'file_not_found', 'File not found', {
  hint: 'List the files again (GET /v1/projects/<pid>/files or list_other_files): ids are <source>:<dataset>:<id>, and a file the caller may not manage does not exist for it',
})

export class OtherFiles {
  app: App
  #zips = new Map<string, number>()
  constructor(app: App) { this.app = app }

  // ---------------------------------------------------------------- access
  /** The datasets where the caller holds files:manage (403 when there is none). */
  datasets(project: Project, access: Access, only?: string): Dataset[] {
    const all = this.app.admin.datasets(project.id).filter((d) => can(access, 'files:manage', d.name))
    if (!all.length) throw forbidden('files:manage')
    if (only === undefined || only === '') return all
    const ds = all.find((d) => d.name === only)
    if (!ds) {
      if (this.app.admin.dataset(project.id, only)) throw forbidden('files:manage')
      throw new SepareError(404, 'not_found', 'Dataset not found', { hint: 'GET /v1/projects/<pid>/datasets lists them' })
    }
    return [ds]
  }

  sources(project: Project, access: Access) {
    this.datasets(project, access)
    return fileSources(this.app, project).map((s) => ({ id: s.id, label: s.label, description: s.description, deleteRule: s.deleteRule ?? null, delete: !!s.delete, ...(s.plugin ? { plugin: s.plugin } : {}) }))
  }

  /** One file through its source, with the caller's access (404 file_not_found otherwise). */
  async locate(project: Project, access: Access, id: unknown): Promise<Located> {
    this.datasets(project, access) // 403 first for a caller without files:manage anywhere, whatever the id
    const p = parseFileId(id)
    if (!p) throw notFound(String(id))
    const ds = this.app.admin.datasets(project.id).find((d) => d.name === p.dataset)
    if (!ds || !can(access, 'files:manage', ds.name)) throw notFound(String(id))
    const source = fileSources(this.app, project).find((s) => s.id === p.source)
    if (!source) throw notFound(String(id))
    const ctx: Ctx = { project, ds, access }
    const file = source.get ? await source.get(this.app, ctx, p.id) : (await source.list(this.app, ctx)).find((f) => f.id === p.id)
    if (!file) throw notFound(String(id))
    return { project, ds, ctx, source, file }
  }

  // ---------------------------------------------------------------- list
  async all(project: Project, access: Access, dataset?: string): Promise<{ ds: Dataset; source: FileSource; file: SourceFile }[]> {
    const out: { ds: Dataset; source: FileSource; file: SourceFile }[] = []
    const sources = fileSources(this.app, project)
    for (const ds of this.datasets(project, access, dataset)) {
      const ctx: Ctx = { project, ds, access }
      for (const s of sources) {
        let files: SourceFile[]
        try { files = await s.list(this.app, ctx) } catch (e) {
          if (s.plugin) { console.error(`[separe] file source ${s.id} failed:`, (e as Error).message); continue } // a plugin never breaks the list
          throw e
        }
        for (const f of files) out.push({ ds, source: s, file: f })
      }
    }
    return out
  }

  async list(project: Project, access: Access, q: FileQuery) {
    const kinds = check('kind', q.kind, ASSET_KINDS)
    const states = check('state', q.state, FILE_STATES)
    const sort = q.sort ?? 'createdAt'
    if (!(FILE_SORTS as readonly string[]).includes(sort)) throw badRequest(`sort must be one of ${FILE_SORTS.join(', ')}`)
    const order = q.order ?? (sort === 'name' ? 'asc' : 'desc')
    if (order !== 'asc' && order !== 'desc') throw badRequest('order must be asc or desc')
    const pageSize = Math.min(FILE_LIMITS.pageSize, Math.max(1, Math.floor(q.pageSize ?? 20))) // 0.121 (SIZE-5): 20 by default
    const page = Math.max(1, Math.floor(q.page ?? 1))
    const from = date('from', q.from), to = date('to', q.to, true)
    const person = q.person ? this.personMatcher(q.person) : null
    const text = (q.q ?? '').trim().toLowerCase()
    const all = await this.all(project, access, q.dataset)
    const labels = people(this.app, project, access)
    const tokens = authorLabels(this.app, project.id)
    const uploaderKey = (f: SourceFile) => f.uploadedBy ? (f.uploadedBy.id ?? f.uploadedBy.kind) : ''
    const keep = (x: { ds: Dataset; source: FileSource; file: SourceFile }, skip?: string) => {
      const f = x.file
      if (skip !== 'source' && q.source?.length && !q.source.includes(x.source.id)) return false
      if (skip !== 'kind' && kinds && !kinds.includes(kindOf(f.mimeType))) return false
      if (skip !== 'state' && states && !states.includes(f.state)) return false
      if (skip !== 'uploader' && q.uploader?.length && !q.uploader.includes(uploaderKey(f))) return false
      if (from && f.createdAt < from) return false
      if (to && f.createdAt > to) return false
      if (q.minSize !== undefined && f.size < q.minSize) return false
      if (q.maxSize !== undefined && f.size > q.maxSize) return false
      if (text && !f.name.toLowerCase().includes(text)) return false
      if (person && !person(f)) return false
      return true
    }
    const rows = all.filter((x) => keep(x))
    const dir = order === 'asc' ? 1 : -1
    rows.sort((a, b) => {
      const v = sort === 'name' ? a.file.name.localeCompare(b.file.name) : sort === 'size' ? a.file.size - b.file.size : a.file.createdAt.localeCompare(b.file.createdAt)
      return (v || a.file.id.localeCompare(b.file.id)) * dir
    })
    const total = rows.length
    const slice = rows.slice((page - 1) * pageSize, page * pageSize)
    const count = <T extends string>(skip: string, key: (x: { ds: Dataset; source: FileSource; file: SourceFile }) => T) => {
      const m = new Map<T, number>()
      for (const x of all) if (keep(x, skip)) m.set(key(x), (m.get(key(x)) ?? 0) + 1)
      return m
    }
    const uploaderName = (f: SourceFile) => this.uploaderName(f, labels, tokens)
    const upl = new Map<string, { id: string; kind: string; name: string; count: number }>()
    for (const x of all) {
      if (!keep(x, 'uploader') || !x.file.uploadedBy) continue
      const k = uploaderKey(x.file)
      const cur = upl.get(k) ?? { id: k, kind: x.file.uploadedBy.kind, name: uploaderName(x.file), count: 0 }
      cur.count++
      upl.set(k, cur)
    }
    const bySource = count('source', (x) => x.source.id)
    return {
      files: slice.map((x) => this.view({ project, ds: x.ds, source: x.source, file: x.file, ctx: { project, ds: x.ds, access } }, labels, tokens)),
      page, pageSize, total, pages: Math.max(1, Math.ceil(total / pageSize)), sort, order,
      bytes: rows.reduce((n, x) => n + x.file.size, 0),
      sources: fileSources(this.app, project).map((s) => ({ id: s.id, label: s.label, description: s.description, deleteRule: s.deleteRule ?? null, delete: !!s.delete, count: bySource.get(s.id) ?? 0, ...(s.plugin ? { plugin: s.plugin } : {}) })),
      facets: {
        kind: [...count('kind', (x) => kindOf(x.file.mimeType))].map(([id, n]) => ({ id, count: n })),
        state: [...count('state', (x) => x.file.state)].map(([id, n]) => ({ id, count: n })),
        uploaders: [...upl.values()].sort((a, b) => b.count - a.count),
        datasets: [...new Set(all.map((x) => x.ds.name))],
      },
      ...(person ? { person: q.person } : {}),
    }
  }

  async get(project: Project, access: Access, id: unknown): Promise<FileView> {
    const l = await this.locate(project, access, id)
    return this.view(l, people(this.app, project, access), authorLabels(this.app, project.id))
  }

  /**
   * "Files of this person" (data subject requests). `person` is a user id or an email address. A file matches when
   *  - that person uploaded it (comment attachments: the uploader; a user id, or the account with that email), or
   *  - it is about that person: a form upload whose submission has the address in one of its fields of type `email`
   *    (exact match after trimming, case-insensitive). Names, phone numbers and free text are never matched, and an
   *    address typed into a text field does not count: the definition stays predictable for an audit.
   * With a user id, the account's email address is matched against submissions too.
   */
  personMatcher(person: string): (f: SourceFile) => boolean {
    const v = person.trim()
    if (!v || v.length > 320) throw badRequest('person must be a user id or an email address', undefined, 'e.g. ?person=usr_… or ?person=ana@example.com')
    let userId: string | null = null
    let email: string | null = null
    if (v.includes('@')) {
      email = v.toLowerCase()
      userId = this.app.admin.userByEmail(email)?.id ?? null
    } else {
      if (!/^usr_[A-Za-z0-9]{1,40}$/.test(v)) throw badRequest('person must be a user id (usr_…) or an email address')
      userId = v
      const u = this.app.admin.userById(v)
      email = u?.email ? u.email.toLowerCase() : null
    }
    return (f) => (!!userId && f.uploadedBy?.id === userId) || (!!email && !!f.subjects?.includes(email))
  }

  uploaderName(f: SourceFile, labels: ReturnType<typeof people>, tokens: ReturnType<typeof authorLabels>): string {
    const u = f.uploadedBy
    if (!u) return 'Unknown'
    if (u.kind === 'visitor') return 'Website visitor'
    if (u.kind === 'system') return 'Test submission'
    if (u.kind === 'token') return u.id ? `${tokens(u.id).name} (token)` : 'API token'
    return u.id ? labels.label(u.id).name : 'Member' // people rules: never an email
  }

  view(l: Located, labels: ReturnType<typeof people>, tokens: ReturnType<typeof authorLabels>, now = Date.now()): FileView {
    const { project, ds, source, file: f } = l
    const id = fileId(source.id, ds.name, f.id)
    const signed = this.sign(project.id, id, now)
    const kind = kindOf(f.mimeType)
    const studio = `${this.app.config.publicUrl}/admin/p/${encodeURIComponent(project.id)}/${encodeURIComponent(ds.name)}`
    return {
      id, source: source.id, sourceLabel: source.label, dataset: ds.name, name: f.name, mimeType: f.mimeType, kind, size: f.size,
      ...(f.width ? { width: f.width, height: f.height } : {}), ...(f.pages ? { pages: f.pages } : {}),
      createdAt: f.createdAt, state: f.state, private: f.private,
      uploadedBy: f.uploadedBy ? { kind: f.uploadedBy.kind, id: f.uploadedBy.id, name: this.uploaderName(f, labels, tokens) } : null,
      usedIn: f.usedIn.map((u) => ({ ...u, studioUrl: studioUrlOf(studio, u) })),
      url: signed.url, ...(kind === 'image' && /^image\/(jpeg|png|gif|webp|avif)$/.test(f.mimeType) ? { thumbUrl: `${signed.url}&w=480&h=360&fit=max&auto=format` } : {}),
      downloadUrl: `${signed.url}&dl=1`, expiresAt: signed.expiresAt,
      can: { delete: !!source.delete, copyToLibrary: true },
    }
  }

  // ---------------------------------------------------------------- signed URLs
  #signing(): UrlSigning { return { purpose: 'other-files', keyFile: secretKeyFile(this.app.config), maxTtlS: 3600 } }
  sign(projectId: string, id: string, now = Date.now()): { url: string; expiresAt: string } {
    const exp = windowExpiry(3600, now)
    const sig = urlSignature(this.#signing(), `${projectId}\n${id}`, exp)
    return { url: `${this.app.config.publicUrl}/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(id)}/content?exp=${exp}&sig=${sig}`, expiresAt: new Date(exp * 1000).toISOString() }
  }
  verify(projectId: string, id: string, exp: string | undefined, sig: string | undefined, now = Date.now()): SignatureCheck {
    return checkUrlSignature(this.#signing(), `${projectId}\n${id}`, exp, sig, now)
  }

  /**
   * The file behind a signed URL: looked up again with full read access (the signature was issued to a caller who
   * could manage it), so a deleted file, or one that moved, is gone for the URL too.
   */
  async locateSigned(project: Project, id: string): Promise<Located> {
    return this.locate(project, systemAccess(project.id, 'system:files'), id)
  }

  async open(l: Located): Promise<FileBody> {
    const body = await l.source.open(this.app, l.ctx, l.file)
    if (!body) throw new SepareError(404, 'file_missing', `The stored file of ${l.file.name.slice(0, 120)} is missing`, { hint: 'The orphans report and `separe doctor` check the storage; the file can only be deleted' })
    return body
  }

  // ---------------------------------------------------------------- ZIP
  /** Several files as one streamed ZIP (store-only: files are already compressed). Limits: FILE_LIMITS. */
  async zip(project: Project, access: Access, ids: unknown): Promise<{ stream: AsyncGenerator<Buffer>; filename: string; files: number; bytes: number }> {
    const list = idList(ids, FILE_LIMITS.zipFiles, 'download')
    // Security review (hardening): at most FILE_LIMITS.zipsPerProject downloads at once per project.
    const running = this.#zips.get(project.id) ?? 0
    if (running >= FILE_LIMITS.zipsPerProject) throw new SepareError(429, 'zip_busy', `${running} downloads of this project are running; at most ${FILE_LIMITS.zipsPerProject} at once`, { details: { max: FILE_LIMITS.zipsPerProject, retryAfterSeconds: 30 }, hint: 'Wait until a download finishes, then try again' })
    this.#zips.set(project.id, running + 1)
    let handed = false
    try {
    const located: Located[] = []
    for (const id of list) located.push(await this.locate(project, access, id))
    const total = located.reduce((n, l) => n + l.file.size, 0)
    if (total > FILE_LIMITS.zipBytes) throw new SepareError(413, 'zip_too_large', `The selection has ${(total / 1048576).toFixed(0)} MB; a download holds at most ${FILE_LIMITS.zipBytes / 1048576} MB`, { details: { maxBytes: FILE_LIMITS.zipBytes, bytes: total }, hint: 'Download fewer files at once' })
    // Entry names: one folder per source, the file's own name made safe (no directories, no traversal, duplicates numbered).
    const bySource = new Map<string, number[]>()
    located.forEach((l, i) => { const k = l.source.id; bySource.set(k, [...(bySource.get(k) ?? []), i]) })
    const names: string[] = new Array(located.length)
    for (const [src, idx] of bySource) {
      const folder = src.replace(/[^a-z0-9.-]/g, '_')
      const safe = zipNames(idx.map((i) => located[i].file.name.split(/[\\/]/).pop()!.replace(/\.{2,}/g, '.')))
      idx.forEach((i, k) => { names[i] = `${folder}/${safe[k]}` })
    }
    const entries: ZipEntry[] = []
    let bytes = 0
    for (let i = 0; i < located.length; i++) {
      const body = await this.open(located[i])
      const size = 'bytes' in body ? body.bytes.byteLength : statSync(body.path).size
      bytes += size
      if (bytes > FILE_LIMITS.zipBytes) throw new SepareError(413, 'zip_too_large', `A download holds at most ${FILE_LIMITS.zipBytes / 1048576} MB`, { details: { maxBytes: FILE_LIMITS.zipBytes }, hint: 'Download fewer files at once' })
      entries.push('bytes' in body ? { name: names[i], bytes: body.bytes } : { name: names[i], path: body.path })
    }
    let freed = false, started = false
    const release = () => { if (freed) return; freed = true; const n = (this.#zips.get(project.id) ?? 1) - 1; if (n > 0) this.#zips.set(project.id, n); else this.#zips.delete(project.id) }
    const inner = zipStream(entries)
    // The slot is held until the stream ends, fails or is abandoned by the client (return()); a stream nobody starts
    // reading gives it back after a minute.
    const stream = (async function* () { started = true; try { yield* inner } finally { release() } })()
    setTimeout(() => { if (!started) release() }, 60_000).unref?.()
    handed = true
    return { stream, filename: `${project.id}-other-files-${new Date().toISOString().slice(0, 10)}.zip`, files: entries.length, bytes }
    } finally { if (!handed) { const n = (this.#zips.get(project.id) ?? 1) - 1; if (n > 0) this.#zips.set(project.id, n); else this.#zips.delete(project.id) } }
  }

  // ---------------------------------------------------------------- delete
  /**
   * Delete files, each following its source's rule (src/files/registry.ts `delete`). Every file is fetched again with
   * the caller's access first. `dryRun` answers what would go and what would be refused, and changes nothing. One
   * activity event (`file.deleted`) per dataset and source that deleted something. AI agents never delete (the floor).
   */
  async delete(project: Project, access: Access, ids: unknown, o: { dryRun?: boolean } = {}) {
    const list = idList(ids, FILE_LIMITS.deleteFiles, 'delete')
    const dryRun = o.dryRun === true
    if (!dryRun) assertNotAiDestroy('delete files', { files: list.length })
    const groups = new Map<string, { l: Located; files: SourceFile[]; ids: string[] }>()
    const skipped: { id: string | null; index?: number; code: string; reason: string }[] = []
    for (const [index, id] of list.entries()) {
      let l: Located
      try { l = await this.locate(project, access, id) } catch (e) {
        // Not echoed: an id of another project names nothing here. `index` is its place in the request's ids.
        if (e instanceof SepareError && e.code === 'file_not_found') { skipped.push({ id: null, index, code: 'file_not_found', reason: 'Not found, or not yours to manage' }); continue }
        throw e
      }
      if (!l.source.delete) { skipped.push({ id, code: 'delete_unsupported', reason: `${l.source.label} cannot be deleted here` }); continue }
      const k = `${l.source.id}\n${l.ds.name}`
      const g = groups.get(k) ?? { l, files: [], ids: [] }
      g.files.push(l.file); g.ids.push(id)
      groups.set(k, g)
    }
    const deleted: { id: string; name: string; size: number; source: string; dataset: string }[] = []
    for (const g of groups.values()) {
      const r = await g.l.source.delete!(this.app, g.l.ctx, g.files, { dryRun })
      const gone = new Set(r.deleted)
      for (const f of g.files) if (gone.has(f.id)) deleted.push({ id: fileId(g.l.source.id, g.l.ds.name, f.id), name: f.name, size: f.size, source: g.l.source.id, dataset: g.l.ds.name })
      for (const s of r.skipped) skipped.push({ ...s, id: fileId(g.l.source.id, g.l.ds.name, s.id) })
      if (!dryRun && r.deleted.length) {
        const files = g.files.filter((f) => gone.has(f.id))
        this.app.activity.record({
          action: 'file.deleted', category: 'media', projectId: project.id, dataset: g.l.ds.name, actor: access,
          target: { type: 'files', id: g.l.source.id, label: g.l.source.label },
          summary: `Deleted ${files.length === 1 ? `“${files[0].name.slice(0, 120)}”` : `${files.length} files`} (${g.l.source.label})`,
          details: { source: g.l.source.id, count: files.length, bytes: files.reduce((n, f) => n + f.size, 0),
            files: files.slice(0, 100).map((f) => ({ id: f.id, name: f.name.slice(0, 200), size: f.size, state: f.state, usedIn: f.usedIn.slice(0, 5).map((u) => ({ kind: u.kind, id: u.id })) })) },
        })
      }
    }
    return { dryRun, deleted, skipped, bytes: deleted.reduce((n, f) => n + f.size, 0) }
  }

  // ---------------------------------------------------------------- copy to the library
  /**
   * A new asset made from a file, in the file's dataset; the file stays where it is. `visibility`: `private` (the
   * default when the file is private) makes a private asset (`private-image-…`: signed URLs only, for private
   * documents, never in the library grid); `library` makes an ordinary library asset (a public URL, signed in a private
   * dataset). Needs assets:write in that dataset too. `folder` and `altText` as for an upload.
   */
  async copyToLibrary(project: Project, access: Access, input: { id?: unknown; folder?: unknown; altText?: unknown; title?: unknown; visibility?: unknown; dryRun?: boolean }) {
    const l = await this.locate(project, access, input.id)
    assertCan(access, 'assets:write', l.ds.name)
    const vis = input.visibility === undefined || input.visibility === null ? (l.file.private ? 'private' : 'library') : input.visibility
    if (vis !== 'private' && vis !== 'library') throw badRequest('visibility must be "private" or "library"', undefined, 'private: a private asset (signed URLs only); library: a library asset with a public URL')
    // Security review D5: a private file made public is on the AI floor (a person decides), also in a dry run's answer.
    if (vis === 'library' && l.file.private && !input.dryRun) assertNotAiExpose('make a private file public', { file: fileId(l.source.id, l.ds.name, l.file.id) })
    const str = (v: unknown, name: string, max: number) => {
      if (v === undefined || v === null || v === '') return undefined
      if (typeof v !== 'string' || v.length > max) throw badRequest(`${name} must be a string of at most ${max} characters`)
      return v.trim() || undefined
    }
    const altText = str(input.altText, 'altText', 1000), title = str(input.title, 'title', 300)
    const folders = assetFolders(this.app)
    const folder = folders.uploadTarget(l.ctx, input.folder)
    if (l.file.size > FILE_LIMITS.copyBytes) throw new SepareError(413, 'too_large', `Files over ${FILE_LIMITS.copyBytes / 1048576} MB cannot be copied here`, { hint: 'Download the file and upload it to the library instead' })
    const kind = /^image\/(jpeg|png|gif|webp|avif|svg\+xml|tiff|heic|heif)$/.test(l.file.mimeType) ? 'image' : 'file'
    if (input.dryRun) return { dryRun: true, file: l.file.name, dataset: l.ds.name, visibility: vis, folder, kind }
    const body = await this.open(l)
    const bytes = 'bytes' in body ? body.bytes : new Uint8Array(readFileSync(body.path))
    const r = folders.place(l.ctx, await this.app.uploadAsset(l.ctx, bytes, { kind, filename: l.file.name, title, altText, private: vis === 'private', folder }), folder)
    this.app.activity.record({
      action: 'file.copied_to_library', category: 'media', projectId: project.id, dataset: l.ds.name, actor: access,
      target: { type: 'asset', id: String(r.document._id), label: l.file.name.slice(0, 200) },
      summary: `Copied “${l.file.name.slice(0, 120)}” (${l.source.label}) to ${vis === 'private' ? 'a private asset' : 'the media library'}`,
      details: { from: fileId(l.source.id, l.ds.name, l.file.id), source: l.source.id, asset: r.document._id, visibility: vis, deduplicated: !!r.deduplicated, folder },
    })
    return { asset: r.document, deduplicated: !!r.deduplicated, visibility: vis, dataset: l.ds.name }
  }

  // ---------------------------------------------------------------- usage
  /** A project's stored bytes by source (the library and every file source), as the organization's quota counts them. */
  usage(project: Project, access: Access) {
    this.datasets(project, access)
    const s = projectStorage(this.app, project.id)
    const labels = new Map<string, string>([['assets', 'Media library'], ...fileSources(this.app, project).map((x) => [x.id, x.label] as [string, string])])
    return { total: s.total, bySource: Object.entries(s.bySource).map(([id, bytes]) => ({ id, label: labels.get(id) ?? id, bytes })) }
  }
}

function studioUrlOf(base: string, u: FileUse): string | null {
  if (u.kind === 'discussion') return u.trashed ? null : `${base}/discussions/${encodeURIComponent(u.id)}${u.commentId ? `?post=${encodeURIComponent(u.commentId)}` : ''}` // TES-585
  if (!u.documentId || !u.documentType || u.trashed) return null
  if (u.kind === 'submission') return `${base}/submissions/${encodeURIComponent(u.documentType)}/${encodeURIComponent(u.documentId)}`
  // TES-586: a note (and its discussion) opens on the Notes screen.
  const doc = u.documentType === NOTE_TYPE ? `${base}/notes/${encodeURIComponent(u.documentId)}` : `${base}/content/${encodeURIComponent(u.documentType)}/${encodeURIComponent(u.documentId)}`
  if (u.kind === 'comment') return `${doc}?comment=${encodeURIComponent(u.commentId ?? u.id)}`
  return doc
}

function check<T extends string>(name: string, v: string[] | undefined, allowed: readonly T[]): T[] | null {
  if (!v || !v.length) return null
  const bad = v.filter((x) => !(allowed as readonly string[]).includes(x))
  if (bad.length) throw badRequest(`Unknown ${name}: ${bad.slice(0, 5).join(', ')}`, undefined, `${name} is one of ${allowed.join(', ')}`)
  return v as T[]
}

function date(name: string, v: string | undefined, end = false): string | null {
  if (!v) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return end ? `${v}T23:59:59.999Z` : `${v}T00:00:00.000Z`
  const t = Date.parse(v)
  if (!Number.isFinite(t)) throw badRequest(`${name} must be a date (YYYY-MM-DD) or an ISO time`)
  return new Date(t).toISOString()
}

function idList(ids: unknown, max: number, what: string): string[] {
  if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== 'string' || x.length > 400)) throw badRequest('ids must be a non-empty array of file ids', undefined, 'File ids come from GET /v1/projects/<pid>/files (list_other_files): <source>:<dataset>:<id>')
  const list = [...new Set(ids as string[])]
  if (list.length > max) throw new SepareError(413, 'too_many_files', `At most ${max} files per ${what}`, { details: { max }, hint: `Split the selection into batches of ${max}` })
  return list
}

const instances = new WeakMap<App, OtherFiles>()
export function otherFiles(app: App): OtherFiles {
  let s = instances.get(app)
  if (!s) instances.set(app, (s = new OtherFiles(app)))
  return s
}

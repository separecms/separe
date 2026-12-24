// Composition root: stores + services shared by REST, MCP, CDN and the admin.
import { withoutPrivateFields } from '../content/private-fields.ts' // TES-858
import { installSharing, type SharingService } from '../sharing/service.ts' // TES-556
import { join } from 'node:path'
import { people } from '../content/people.ts' // TES-560
import { allowPrivateNetwork } from '../lib/outbound.ts'
import type { Config } from '../config.ts'
import { SsoStore } from '../auth/sso/store.ts' // TES-582
import { AdminStore } from '../store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../store/sqlite/content-store.ts'
import type { ContentStore, Dataset, Project, User } from '../store/types.ts'
import { SchemaService } from '../schema/service.ts'
import { ContentService, systemCommit, type Ctx } from '../content/service.ts'
import { ingest, fetchUrl, blobPut, forcedDeleteRefused, type BlobStorage } from '../media/media.ts'
import { enqueueEvents } from '../webhooks/worker.ts'
import { installAssetWebhooks } from '../webhooks/assets.ts' // TES-544
import { SepareError, notFound } from '../lib/errors.ts'
import { datasetNotFound, projectNotFound } from '../auth/project-boundary.ts' // TES-743
import { can, uploaderKey, assertCan, PRIVATE_MEDIA } from '../auth/permissions.ts'
import type { Obj } from '../lib/json.ts'
import type { DatasetView } from '../query/index.ts'
import { AGENT_DEFAULT_PERMISSIONS } from '../auth/permissions.ts'
import { privateBlobKey } from '../forms/signed.ts' // WS-I
import { privacyOf, isPrivateDoc, isPrivateLibraryFile } from '../content/visibility.ts' // WS-I
import { fileFollow } from '../media/follow.ts' // TES-477
import { Identity } from '../identity/service.ts' // WS-B
import { aiAccessContext } from '../ai/access.ts' // 0.37 (TES-372)
import { agentLinkProblem, linkedAccess, linkedAgent } from '../ai/agent-link.ts' // TES-551 (M3)
import { recoverAccess } from '../auth/credential-recovery.ts' // TES-597
import { installActivity } from '../activity/index.ts' // 0.34 (TES-365)
import { installSecurityLog } from '../security/log.ts' // TES-767
import type { ActivityLog } from '../activity/log.ts'
import { PluginRuntime } from '../plugins/runtime.ts' // WS-A
import { RouteService } from '../i18n/routeIndex.ts' // WS-K
import { RedirectService } from '../i18n/redirects.ts' // WS-K 0.5 (TES-248)
import { DictionaryService } from '../i18n/dictionary.ts' // WS-K 0.5 (TES-247)
import { installLiveHooks } from '../live/index.ts' // TES-008
import { installCacheHooks } from '../cache/index.ts' // WS-M
import { recordAssetUpload, assetUploader } from '../media/uploads.ts' // WS-P
import { aiTags } from '../media/ai-tags.ts' // TES-549
import { uploadSimilar, installHashCleanup } from '../media/similar.ts' // TES-548
import { uploadLimit, ingestSettings, newFileVisibility } from '../media/settings.ts' // QQ
import { seesPrivate } from '../media/visibility.ts' // TES-982
import type { Visibility } from '../forms/types.ts'
import { applySiteAddress } from '../setup/site-address.ts' // TES-396
import { applyBaseDomain } from '../setup/project-hosts.ts' // TES-417
import { releases } from '../releases/service.ts' // TES-010
import { assertContentWritable, installWriteGate } from '../content/gate.ts' // TES-878
import { trashAssetFiles } from '../content/trash.ts' // 0.40 (TES-387)
import { repairChain } from '../media/versions.ts' // TES-545
import { openMainDatabase, openBlobStorage } from '../store/backends.ts' // P (TES-013)
import { emailService, type EmailService } from '../email/service.ts' // WS-N
import { installInstanceEmail } from '../email/instance.ts' // 0.19 (WS-Q)
import { installSessionSettings } from '../identity/session-settings.ts' // TES-429
import { moduleEnabled, type ModuleName } from '../modules.ts'
import { coreSettingsKeys, registerSettingsKeys } from '../content/settings-keys.ts'
import { registerFileSections } from '../setup/settings-file-section.ts'
import { RETENTION_FILE_SECTION, VIEWS_FILE_SECTION } from '../setup/settings-file.ts'
import { PUBLISH_REVIEW_TASKS } from '../agent/publish-review.ts' // TES-584
import { installDocumentReviews, type DocumentReviews } from '../inbox/document-reviews.ts' // TES-584
import { registerTaskSources } from '../agent/task-types.ts'
import { DRAFT_REVIEW_TASKS } from '../agent/draft-review.ts'
import { forgetReviews } from '../ai/content-reviews.ts' // TES-935
import { TOOL_CALL_TASKS } from '../agent/tool-call-tasks.ts'
import { SCHEDULE_TASKS } from '../releases/schedule-tasks.ts'
import { WAITING_TASKS } from '../releases/waiting-tasks.ts'
import { installModules } from '../modules/index.ts' // TES-894
import { installInbox } from '../inbox/jobs.ts' // TES-771
import { installWelcome } from '../setup/welcome.ts' // TES-778
import { Jobs } from '../lib/jobs.ts'
import { writePause } from '../store/maintenance/pause.ts' // TES-460
import { installBranding } from '../branding/brand.ts' // TES-830
import { reserveStorage } from '../organizations/usage.ts' // 0.18 (WS-O1); 0.20 (WS-V): storage reservations
import { installSearch } from '../search/service.ts' // TES-432
import { installPassages } from '../knowledge/passages.ts' // TES-763

export class App {
  config: Config
  admin: AdminStore
  store: ContentStore
  schemas: SchemaService
  content: ContentService
  /** WS-B: roles, invitations, email, 2FA, audit log. */
  identity: Identity
  /** TES-582: single sign-on: connections, domains, identities (src/auth/sso/). */
  sso: SsoStore
  /** The activity log: services and route handlers record their events with `app.activity.record({ action, … })` (src/activity/log.ts). */
  get activity(): ActivityLog { return this.identity?.activity }
  /** TES-517 (B5): the periodic jobs of this process (started in main.ts; `jobs.list()` says what runs). */
  jobs = new Jobs({ moduleEnabled: (name) => moduleEnabled(this, name as ModuleName),
    // TES-460: heavy maintenance of an SQLite file pauses the jobs that write to it (src/store/maintenance/pause.ts).
    paused: (name) => { const p = writePause(this); return !!p && (p.database === 'main' || name.startsWith('analytics')) } })
  blobs: BlobStorage
  /** WS-I: private assets (form uploads, files of private types). Never reachable through the public CDN routes. */
  privateBlobs: BlobStorage
  /** P (TES-013): the database: SQLite in the data directory, or Postgres with SEPARE_DATABASE_URL. */
  database: 'sqlite' | 'postgres' = 'sqlite'
  /** P: where data and media live, without secrets (startup log). */
  storageInfo?: { database: string; blobs: string }
  cacheDir: string
  /** Printed on first boot to create the first admin. */
  setupToken?: string
  /**
   * TES-441: maintenance mode while a Studio restore runs: every request except /healthz, the Studio's files, sign-in and
   * the restore status answers 503 (src/server/http.ts). In memory: a restart always ends it.
   */
  maintenance: { reason: 'restore'; restoreId: string; since: string; message: string; retryAfter: number } | null = null
  /** TES-441: stop the server and exit with this code so its supervisor starts it again (set by start() in src/main.ts). */
  restartHandler?: (code: number) => void
  /** WS-A: instance plugins (load with `await app.plugins.loadFromEnv()` before createHttpApp). */
  plugins: PluginRuntime
  /** WS-K: route index, previous paths and URL conflicts (src/i18n/routeIndex.ts). */
  routes: RouteService
  /** WS-K 0.5: the redirect manager and the UI dictionary (admin database). */
  redirects: RedirectService
  dictionary: DictionaryService
  /** TES-556: restricted documents (src/sharing/service.ts), the read rule installed on `content.sharing`. */
  sharing: SharingService
  /** TES-584: the review before a document goes live (src/inbox/document-reviews.ts), the gate installed on `content.reviews`. */
  reviews: DocumentReviews

  constructor(config: Config) {
    this.config = config
    const { db, kind, label } = openMainDatabase(config) // P (TES-013): SQLite, or Postgres with SEPARE_DATABASE_URL
    this.admin = new AdminStore(db)
    this.sso = new SsoStore(db) // TES-582
    this.store = new SqliteContentStore(db) // the same store runs on Postgres through the PgDatabase adapter
    this.database = kind
    this.storageInfo = { database: label, blobs: '' }
    const media = openBlobStorage(config) // P: local blobs, or S3 with SEPARE_S3_URL
    this.blobs = media.blobs
    this.storageInfo.blobs = media.label
    this.privateBlobs = this.blobs // keys live under private/<pid>/…, which no public route resolves
    this.cacheDir = join(config.dataDir, 'cache', 'images')
    this.schemas = new SchemaService(this.admin)
    installWriteGate(this) // WS-G (TES-209), TES-536, TES-684, TES-559, TES-878: the backstop of every commit (src/content/gate.ts)
    this.content = new ContentService(this.store, this.admin, this.schemas)
    this.content.personName = (ctx, id) => people(this, ctx.project, ctx.access).label(id).name // TES-560: AI provenance names reviewers so
    this.routes = new RouteService(this) // WS-K
    this.content.routes = this.routes
    this.redirects = new RedirectService(this.admin.db) // WS-K 0.5
    this.routes.redirects = this.redirects
    this.dictionary = new DictionaryService(this.admin.db)
    // WS-L: `user` fields check project membership (and the role filter) through the identity store.
    this.content.members = (pid, uid) => { const g = this.identity?.store.grant(pid, uid); return g ? { role: g.custom?.name ?? g.role } : undefined }
    // TES-482 (N3): person mentions name someone who may read the document (an active member or organization administrator).
    this.content.personAccess = (pid, uid) => { const u = this.admin.userById(uid); return u && u.status === 'active' && this.identity ? this.identity.userAccess(pid, u) : null }
    // TES-147: webhook deliveries are enqueued by an in-transaction commit listener. In SQLite mode it runs inside the commit transaction,
    // after the write is applied to the in-memory store (reverted if the transaction fails), so lookups, the route
    // index sync and the delivery rows all commit or roll back together.
    // TES-570: the published route index follows every write (first, so the webhooks listener's sync sees it current).
    this.content.listen({ name: 'routes', drafts: true, quiet: true, inTransaction: true, run: (ctx, write) => this.routes.advance(ctx, write) })
    this.content.listen({ name: 'webhooks', drafts: false, inTransaction: true, run: (ctx, _write, events) => {
      const urls = this.routes.afterCommit(ctx, events) // WS-K: sync the route index; webhook payloads gain urls/previousUrls
      const view = this.content.view(ctx.ds, 'published')
      // WS-I: private documents only reach hooks with includePrivate; other hooks deref through the public view.
      const schema = this.schemas.get(ctx.project.id)
      const priv = privacyOf(schema)
      // The public view on first use only: building it scans the dataset (its template types), and most writes have no
      // hook whose filter or projection follows a reference.
      let pub: DatasetView | undefined
      enqueueEvents(this.admin, ctx.ds.id, events, (id) => view.byId(id), { isPrivate: (d) => isPrivateDoc(d, priv), publicLookup: (id) => (pub ??= this.content.publicView(ctx.ds, ctx.project.id)).byId(id), withoutPrivateFields: (d) => withoutPrivateFields(d, schema) }, // TES-858
        (ev) => urls(ev.doc._id)) // WS-K: urls / previousUrls of routed documents
    } })
    installAssetWebhooks(this) // TES-544: asset.created / updated / replaced / deleted
    applySiteAddress(this, { seed: true }) // TES-396: the stored site address (SEPARE_PUBLIC_URL still wins)
    applyBaseDomain(this) // TES-417: the stored base domain of project hosts
    // WS-N: the dev inbox is the default transport on a loopback SEPARE_PUBLIC_URL.
    const devEmail = /^https?:\/\/(localhost|127\.[\d.]+|\[::1\])(:\d+)?(\/|$)/i.test(config.publicUrl)
    installSessionSettings(this) // TES-429: session limits from the environment and Server admin › Sign-in methods › Sessions (before the identity service prunes)
    this.identity = new Identity(this.admin, { publicUrl: config.publicUrl, devEmail }) // WS-B
    this.identity.aiContext = (pid) => aiAccessContext(this, pid) // 0.37 (TES-372): ai:use per project
    this.identity.agentLink = (a) => linkedAccess(this, a) // TES-551 (M3): tokens that act as a custom agent
    this.identity.agentOfToken = (t) => linkedAgent(this, t)
    this.identity.agentLinkProblem = (t) => agentLinkProblem(this, t)
    this.identity.revokeAgentAccess = (uid) => recoverAccess(this, uid) // TES-597: account recovery ends agent credentials
    this.identity.orgs.adoptInstanceName(config.publicUrl) // 0.18 (WS-O1): the migrated default organization is named after the instance
    this.identity.mailer.pipeline = (m, meta) => emailService(this).sendViaMailer(m, meta) // WS-N: account mail is logged too
    installInstanceEmail(this, { dev: devEmail }) // 0.19 (WS-Q): the transport configured in Server admin › Email
    installActivity(this) // 0.34 (TES-365): content and media events, IP privacy, plugin origin
    installSecurityLog(this) // TES-767: sign-in events and firewall bans into the security log (src/security/log.ts)
    installCacheHooks(this) // WS-M: CDN purge on publish
    installHashCleanup(this) // TES-548: deleted images drop their perceptual hash
    aiTags(this) // TES-549: AI tags for new images (settings.media.aiTags)
    installLiveHooks(this) // TES-008: live content events
    fileFollow(this) // TES-477: files follow the visibility of their documents
    installBranding(this) // TES-830: brand files go with the project or organization deleted
    this.reviews = installDocumentReviews(this) // TES-584: the review before a document goes live
    this.sharing = installSharing(this) // TES-556: restricted documents, read by their people and project admins only
    this.store.hooks.afterPurge.add('content-reviews', (ds, ids) => forgetReviews(this, ds, ids)) // TES-935
    registerTaskSources([DRAFT_REVIEW_TASKS, PUBLISH_REVIEW_TASKS, TOOL_CALL_TASKS, WAITING_TASKS, SCHEDULE_TASKS]) // the core's kinds in the Inbox
    registerSettingsKeys(coreSettingsKeys())
    registerFileSections([RETENTION_FILE_SECTION, VIEWS_FILE_SECTION])
    installWelcome(this) // TES-778: when the welcome started on this server; a deleted account takes its welcome state
    installInbox(this) // TES-771: the Inbox's notifications join its Updates; mapped activity entries notify people
    installSearch(this) // TES-432: the search index follows every commit
    installPassages(this) // TES-763: passages of documents and the text of files follow every commit
    this.plugins = new PluginRuntime(this) // WS-A: after content/schemas so it can attach its hooks
    releases(this) // TES-010: release perspectives (release:<id>) for queries
    installModules(this) // TES-894: the optional modules (src/modules/index.ts): what they add, their hooks and listeners
  }

  /** The first instance admin, created as "Local owner" when there is none (local CLI commands need no login). */
  localOwner(): User {
    return this.admin.listUsers().find((u) => u.isInstanceAdmin) ?? this.admin.createUser({ email: 'local@separe', name: 'Local owner', isInstanceAdmin: true, status: 'active' })
  }

  /** WS-N: the email pipeline (per-project settings, log, outbox, delivery events). */
  get email(): EmailService { return emailService(this) }

  project(pid: string): Project {
    const p = this.admin.project(pid)
    if (!p) throw projectNotFound(pid) // TES-743: the same answer as for a project the caller cannot see
    return p
  }

  dataset(project: Project, name?: string): Dataset {
    const ds = this.admin.dataset(project.id, name ?? project.settings.defaultDataset)
    // WS-O3 (O3-01): this runs before the caller's access is known (pctx, delivery), so the hint must not list the
    // project's datasets: anyone, including other organizations and anonymous callers, would learn private dataset names.
    // TES-743: the same answer as for a private dataset the caller cannot read (src/auth/project-boundary.ts).
    if (!ds) throw datasetNotFound(project.id, name ?? project.settings.defaultDataset)
    return ds
  }

  /** Blob key: blobs are scoped by project (shared across datasets). */
  blobKey(projectId: string, key: string) { return `${projectId}/${key}` }

  /** H (0.15): the origin public asset URLs are built on: SEPARE_MEDIA_URL (a CDN host like cdn.sanity.io), else SEPARE_PUBLIC_URL. */
  get mediaBase(): string { return this.config.mediaUrl ?? this.config.publicUrl }

  /** TES-316 (H12): the MCP endpoint (`<SEPARE_PUBLIC_URL>/mcp`), also the OAuth resource agents are issued tokens for. */
  get mcpUrl(): string { return `${this.config.publicUrl}/mcp` }

  assetUrl(ctx: Ctx, file: string, kind: 'images' | 'files' | 'thumbs') {
    return `${this.mediaBase}/${kind}/${ctx.project.id}/${ctx.ds.name}/${file}`
  }

  /**
   * QQ: ingest() options from the project's settings.media: the upload limit (project, capped by the instance),
   * metadata mode, credit from tags and resize on upload. Every upload path uses them, so a replace or a re-upload of
   * the same file gives the same asset id.
   */
  ingestOptions(ctx: Ctx, kind: 'image' | 'file') {
    const media = ctx.project.settings.media
    const limit = uploadLimit(media, kind, kind === 'image' ? this.config.maxImageBytes : this.config.maxFileBytes)
    return { maxBytes: limit.bytes, limitHint: limit.hint, ...ingestSettings(media) }
  }

  /** TES-546: `folder` (a folder id the caller resolved, src/media/folders.ts) goes into the new asset's own commit. */
  async uploadAsset(ctx: Ctx, bytes: Uint8Array, opts: { kind: 'image' | 'file'; filename?: string; title?: string; altText?: string; private?: boolean; folder?: string | null; /** TES-982: the file's own state (default: the project's setting for new files) */ visibility?: Visibility }) {
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
    assertContentWritable(this.admin, ctx.project.id, ctx.ds.name) // WS-O3 (O3-15), TES-536: before the blob is stored, not at the commit
    // 0.18 (WS-O1): the organization's storage quota. 0.20 (WS-V, R-06): reserved before anything is written, so
    // parallel uploads cannot pass it together; the reservation ends once the asset is committed or the upload fails.
    const reservation = reserveStorage(this, ctx.project.organizationId, bytes.byteLength)
    try {
      if (opts.private) {
        const { doc, existing } = await this.preparePrivateAsset(ctx, bytes, opts)
        if (existing) {
          // Security review (notes-pages): the same bytes stored privately before. The caller gets that file only when
          // they uploaded it, or may read it where something uses it; never another person's file (its name, title
          // and alt text included) or their fresh upload, which nothing uses yet.
          const up = assetUploader(this.admin.db, ctx.ds.id, existing._id)
          const used = this.content.referrers(ctx.ds, existing._id).some((s) => s !== existing._id) || this.content.noteOnlyAssets(ctx.ds).has(existing._id)
          if (up === uploaderKey(ctx.access) || (this.content.canRead(ctx, existing) && (up === undefined || used))) return { document: existing, deduplicated: true }
          throw new SepareError(409, 'private_file_exists', 'This file is already stored privately for someone else', {
            hint: 'Upload it to the media library instead (without private), or save a changed copy (another format or size) to keep a private file of your own',
          })
        }
        systemCommit(this.content, ctx, { upserts: [(opts.folder ? { ...doc, folder: opts.folder } : doc) as any], kind: 'upload' })
        reservation.commit()
        recordAssetUpload(this.admin.db, ctx.ds.id, String(doc._id), uploaderKey(ctx.access)) // who may use the fresh file (notes)
        return { document: this.store.load(ctx.ds).get(doc._id as string)!, deduplicated: false }
      }
      const r = await ingest(bytes, { ...opts, ...this.ingestOptions(ctx, opts.kind) })
      const existing = this.store.load(ctx.ds).get(r.doc._id as string)
      // TES-982: bytes that are here as a private file, under this id or as the other kind (an image stored as a file).
      // One who may not see it is told so, instead of getting it or opening its address with a public copy.
      const closed = existing ? isPrivateLibraryFile(existing) : this.content.mediaFiles(ctx.ds).closed.has(String(r.doc.assetId))
      if (closed && !seesPrivate(ctx)) {
        throw new SepareError(409, 'private_asset_exists', 'This file is already in the media library as a private file', {
          hint: `A token sees private files only when its types.read names "${PRIVATE_MEDIA}". Ask an editor to make the file public, or upload a changed copy`,
        })
      }
      if (existing) {
        const document = this.fillMissingMeta(ctx, existing, opts)
        const similar = await uploadSimilar(this, ctx, document, r.bytes) // TES-548: a warning, never a block
        return { document, deduplicated: true, ...(similar?.length ? { similar } : {}) }
      }
      const key = this.blobKey(ctx.project.id, r.key)
      await blobPut(this.blobs, key, r.bytes) // P: non-blocking on S3
      const { file, ...doc } = r.doc
      const kind = opts.kind === 'image' ? 'images' : 'files'
      const full = { ...doc, path: r.key, url: this.assetUrl(ctx, String(file), kind), ...(opts.folder ? { folder: opts.folder } : {}), ...((closed ? 'private' : opts.visibility ?? newFileVisibility(ctx.project.settings.media)) === 'private' ? { _visibility: 'private' } : {}) } as Obj
      systemCommit(this.content, ctx, { upserts: [full as any], kind: 'upload' })
      reservation.commit()
      recordAssetUpload(this.admin.db, ctx.ds.id, String(full._id), ctx.access.author) // WS-P: uploader filter
      const document = this.store.load(ctx.ds).get(full._id as string)!
      const similar = await uploadSimilar(this, ctx, document, r.bytes) // TES-548: images that look like this one (a warning, never a block)
      return { document, deduplicated: false, ...(similar?.length ? { similar } : {}) }
    } finally { reservation.release() }
  }

  /**
   * OO: an upload that deduplicates to an existing asset still records the title and alt text it was given, where the
   * asset has none (existing values are never overwritten; edit them with PATCH /assets or update_assets).
   */
  fillMissingMeta<T extends Obj & { _id: string }>(ctx: Ctx, existing: T, opts: { title?: string; altText?: string }): T {
    const set: Obj = {}
    const keys = existing._type === 'separe.imageAsset' ? ['title', 'altText'] as const : ['title'] as const
    for (const k of keys) {
      const v = opts[k]?.trim()
      if (v && !(typeof existing[k] === 'string' && (existing[k] as string).trim())) set[k] = v
    }
    if (!Object.keys(set).length) return existing
    this.content.mutate(ctx, [{ patch: { id: existing._id, set } } as never])
    return (this.store.load(ctx.ds).get(existing._id) as T | undefined) ?? existing
  }

  /**
   * WS-I: ingest bytes as a private asset without committing (callers commit it with the document that uses it).
   * Private assets get their own ids (`private-image-…`, `private-file-…`), `private: true`, `url: null`, and blobs
   * under private/<pid>/. Access is only through short-lived signed URLs (src/forms/signed.ts). No permission check:
   * callers (uploadAsset, the forms endpoint) authorize first.
   */
  async preparePrivateAsset(ctx: Ctx, bytes: Uint8Array, opts: { kind: 'image' | 'file'; filename?: string; title?: string; altText?: string; maxBytes?: number }) {
    assertContentWritable(this.admin, ctx.project.id, ctx.ds.name, { datasetOnly: true }) // TES-536: before the file is stored
    const own = this.ingestOptions(ctx, opts.kind)
    const r = await ingest(bytes, { ...opts, ...own, maxBytes: opts.maxBytes ?? own.maxBytes, limitHint: opts.maxBytes ? undefined : own.limitHint })
    const { file, ...rest } = r.doc
    const id = `private-${rest._id}`
    const existing = this.store.load(ctx.ds).get(id)
    const key = privateBlobKey(ctx.project.id, String(file))
    await blobPut(this.privateBlobs, key, r.bytes) // P: non-blocking on S3
    const doc = { ...rest, _id: id, private: true, path: `private/${file}`, url: null } as Obj
    return { doc, existing, file: String(file) }
  }

  async importAsset(ctx: Ctx, url: string, opts: { filename?: string; title?: string; altText?: string; kind?: 'image' | 'file'; folder?: string | null; private?: boolean; visibility?: Visibility }) {
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
    assertContentWritable(this.admin, ctx.project.id, ctx.ds.name) // WS-O3 (O3-15), TES-536: before fetching the URL
    const { bytes, filename } = await fetchUrl(url, this.config.maxFileBytes, allowPrivateNetwork())
    const name = opts.filename ?? filename
    let kind = opts.kind
    if (!kind) {
      // An image the library handles as one (jpeg, png, webp, avif, gif, svg); an icon or a TIFF is stored as a file.
      const { sniff, IMAGE_EXT } = await import('../media/media.ts')
      kind = sniff(bytes, name) in IMAGE_EXT ? 'image' : 'file'
    }
    return this.uploadAsset(ctx, bytes, { ...opts, kind, filename: name })
  }

  /**
   * TES-532 (owner): the types of the documents using an asset that the caller may not write. A forced delete leaves
   * their references pointing at nothing, so it needs write access to every one of them.
   */
  assetUsersNotWritable(ctx: Ctx, id: string): string[] {
    const raw = this.store.load(ctx.ds)
    const types = new Set<string>()
    for (const s of this.content.referrers(ctx.ds, id)) {
      const t = raw.get(s)?._type
      if (s.replace(/^drafts\./, '') !== id && typeof t === 'string' && !can(ctx.access, 'content:write', ctx.ds.name, t)) types.add(t)
    }
    return [...types].sort()
  }

  deleteAsset(ctx: Ctx, id: string, force = false) {
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
    assertContentWritable(this.admin, ctx.project.id, ctx.ds.name, { datasetOnly: true }) // TES-536
    const raw = this.store.load(ctx.ds)
    const doc = raw.get(id)
    // TES-450: a private file (a form upload, a private page's image) is unknown to callers who may not read it.
    if (!doc || !String(doc._type).startsWith('separe.') || !this.content.canRead(ctx, doc)) throw notFound(`Asset ${id}`)
    const users = this.content.referrers(ctx.ds, id)
    // TES-450: documents outside the caller's read scope are neither named nor broken (force does not reach them), as for replace.
    const hidden = users.filter((s) => !this.content.canRead(ctx, raw.get(s)))
    if (hidden.length) {
      throw new SepareError(403, 'forbidden', `The asset is used by ${hidden.length} document(s) outside your read scope`, { details: { required: 'content:read' }, hint: 'Ask a project admin to delete it' })
    }
    if (users.length && !force) {
      throw new SepareError(409, 'reference_integrity', `Asset is used by ${users.length} document(s)`, { details: { referencedBy: users }, hint: 'Remove it from those documents or pass force=true' })
    }
    if (users.length) {
      const types = this.assetUsersNotWritable(ctx, id)
      if (types.length) throw forcedDeleteRefused(types)
    }
    // TES-545: an earlier version of a file goes alone; the chain closes over it in the same transaction.
    systemCommit(this.content, ctx, { deletes: [id], upserts: repairChain((x) => raw.get(x), doc), kind: 'delete' })
    // Blobs are content-addressed and may be shared by other datasets of the project.
    const stillUsed = this.admin.datasets(ctx.project.id).some((d) => this.store.load(d).has(id))
    // 0.40 (TES-387): a public asset went to the Trash (systemCommit): its files move aside until it is restored or purged.
    if (doc.private !== true) {
      trashAssetFiles(this, ctx, doc, stillUsed)
      if (stillUsed) return
    } else this.blobs.delete(this.blobKey(ctx.project.id, `thumbs/${ctx.ds.name}/${doc.assetId}.webp`)) // WS-S (S-42): per-dataset thumbnail
    if (!stillUsed) {
      if (doc.private === true) this.privateBlobs.delete(privateBlobKey(ctx.project.id, String(doc.path).replace(/^private\//, ''))) // WS-I
      else {
        // H (0.15): the file is gone; ask the CDN (settings.cache.purge) to drop its cached URLs, every size and format.
        const purge = ctx.project.settings.cache?.purge
        if (purge) {
          const sha1 = String(doc.assetId)
          void import('../cache/index.ts').then(({ purger }) => import('../cache/http.ts').then(({ assetCacheTag }) => purger(this).purgeNow(ctx.project.id, ctx.ds.name, purge, [assetCacheTag(ctx.project.id, sha1)])))
            .catch((e) => console.error('[separe] asset purge failed', e))
        }
      }
    }
  }

  /** Agent onboarding: a draft-only token (no publish) plus copy-paste connection snippets. */
  createAgentToken(projectId: string, label: string, createdBy: string | null, permissions = AGENT_DEFAULT_PERMISSIONS) {
    const { token, secret } = this.admin.createToken({ projectId, label, permissions, createdBy })
    return { token, secret, mcp: this.mcpSnippet(secret) }
  }

  mcpSnippet(secret: string) {
    const url = this.mcpUrl
    return {
      url,
      claudeCode: `claude mcp add --transport http separe ${url} --header "Authorization: Bearer ${secret}"`,
      json: { mcpServers: { separe: { type: 'http', url, headers: { Authorization: `Bearer ${secret}` } } } },
    }
  }
}

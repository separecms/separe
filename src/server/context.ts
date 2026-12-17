// Composition root: stores + services shared by REST, MCP, CDN and the admin.
import { withoutPrivateFields } from '../content/private-fields.ts' // TES-858
import { installSharing, type SharingService } from '../sharing/service.ts' // TES-556
import { join } from 'node:path'
import { people } from '../content/people.ts' // TES-560
import { allowPrivateNetwork } from '../lib/outbound.ts'
import type { Config } from '../config.ts'
import { AdminStore } from '../store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../store/sqlite/content-store.ts'
import type { ContentStore, Dataset, Project, User } from '../store/types.ts'
import { SchemaService } from '../schema/service.ts'
import { ContentService, systemCommit, type Ctx } from '../content/service.ts'
import { ingest, fetchUrl, blobPut, forcedDeleteRefused, type BlobStorage } from '../media/media.ts'
import { enqueueEvents } from '../webhooks/worker.ts'
import { installAssetWebhooks } from '../webhooks/assets.ts' // TES-544
import { installRunWrites } from '../ai/runtime/writes.ts' // TES-551 (M2)
import { SepareError, notFound } from '../lib/errors.ts'
import { datasetNotFound, projectNotFound } from '../auth/project-boundary.ts' // TES-743
import { can, uploaderKey, assertCan } from '../auth/permissions.ts'
import type { Obj } from '../lib/json.ts'
import type { DatasetView } from '../query/index.ts'
import { AGENT_DEFAULT_PERMISSIONS } from '../auth/permissions.ts'
import { privateBlobKey } from '../forms/signed.ts' // WS-I
import { privacyOf, isPrivateDoc } from '../content/visibility.ts' // WS-I
import { fileFollow } from '../media/follow.ts' // TES-477
import { installForms } from '../forms/wire.ts' // WS-I
import { Identity } from '../identity/service.ts' // WS-B
import { aiAccessContext } from '../ai/access.ts' // 0.37 (TES-372)
import { agentLinkProblem, linkedAccess, linkedAgent } from '../ai/agent-link.ts' // TES-551 (M3)
import { recoverAccess } from '../auth/credential-recovery.ts' // TES-597
import { installActivity } from '../activity/index.ts' // 0.34 (TES-365)
import { installNotifications } from '../notifications/service.ts' // the notifications module
import { installSecurityLog } from '../security/log.ts' // TES-767
import type { ActivityLog } from '../activity/log.ts'
import { PluginRuntime } from '../plugins/runtime.ts' // WS-A
import { RouteService } from '../i18n/routeIndex.ts' // WS-K
import { RedirectService } from '../i18n/redirects.ts' // WS-K 0.5 (TES-248)
import { DictionaryService } from '../i18n/dictionary.ts' // WS-K 0.5 (TES-247)
import { installLiveHooks } from '../live/index.ts' // TES-008
import { installCacheHooks } from '../cache/index.ts' // WS-M
import { installFeedHooks } from '../feeds/websub.ts' // 0.99 (TES-557): WebSub pings on publish
import { recordAssetUpload, assetUploader } from '../media/uploads.ts' // WS-P
import { uploadSimilar, installHashCleanup } from '../media/similar.ts' // TES-548
import { uploadLimit, ingestSettings } from '../media/settings.ts' // QQ
import { applySiteAddress } from '../setup/site-address.ts' // TES-396
import { applyBaseDomain } from '../setup/project-hosts.ts' // TES-417
import { releases } from '../releases/service.ts' // TES-010
import { assertWritable } from '../content/archive.ts' // WS-G (TES-209)
import { assertDatasetWritable } from '../content/freeze.ts' // TES-536
import { assertTypesUnlocked, projectTypeLocks } from '../content/type-lock.ts' // TES-684
import { assertNotEmbargoed, embargoField } from '../content/embargo.ts' // TES-559
import { trashAssetFiles } from '../content/trash.ts' // 0.40 (TES-387)
import { repairChain } from '../media/versions.ts' // TES-545
import { openMainDatabase, openBlobStorage } from '../store/backends.ts' // P (TES-013)
import { automations } from '../automations/service.ts' // TES-281
import { installAiGoals } from '../ai/goals/service.ts' // TES-773: events mark standing goals for a check
import { emailService, type EmailService } from '../email/service.ts' // WS-N
import { installInstanceEmail } from '../email/instance.ts' // 0.19 (WS-Q)
import { installSessionSettings } from '../identity/session-settings.ts' // TES-429
import { moduleEnabled, type ModuleName } from '../modules.ts'
import { installNotes } from '../notes/install.ts' // TES-586
import { installInbox } from '../inbox/jobs.ts' // TES-771
import { installChat } from '../chat/service.ts' // TES-833
import { installAiMemory } from '../ai/memory.ts' // TES-551 (M4)
import { installWelcome } from '../setup/welcome.ts' // TES-778
import { Jobs } from '../lib/jobs.ts'
import { writePause } from '../store/maintenance/pause.ts' // TES-460
import { installProfiles } from '../profiles/service.ts' // TES-483
import { installBranding } from '../branding/brand.ts' // TES-830
import { reserveStorage } from '../organizations/usage.ts' // 0.18 (WS-O1); 0.20 (WS-V): storage reservations
import { installComments } from '../comments/service.ts' // TES-521
import { installDiscussions } from '../discussions/service.ts' // TES-585
import { installSearch } from '../search/service.ts' // TES-432
import { installKnowledge } from '../knowledge/install.ts' // TES-763

export class App {
  config: Config
  admin: AdminStore
  store: ContentStore
  schemas: SchemaService
  content: ContentService
  /** WS-B: roles, invitations, email, 2FA, audit log. */
  identity: Identity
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

  /** TES-684: is the type_locks module on for the project (src/content/type-lock.ts)? */
  typeLocksOn = (projectId: string): boolean => moduleEnabled(this, 'type_locks', projectId)

  constructor(config: Config) {
    this.config = config
    const { db, kind, label } = openMainDatabase(config) // P (TES-013): SQLite, or Postgres with SEPARE_DATABASE_URL
    this.admin = new AdminStore(db)
    this.store = new SqliteContentStore(db) // the same store runs on Postgres through the PgDatabase adapter
    this.database = kind
    this.storageInfo = { database: label, blobs: '' }
    const media = openBlobStorage(config) // P: local blobs, or S3 with SEPARE_S3_URL
    this.blobs = media.blobs
    this.storageInfo.blobs = media.label
    this.privateBlobs = this.blobs // keys live under private/<pid>/…, which no public route resolves
    this.cacheDir = join(config.dataDir, 'cache', 'images')
    this.schemas = new SchemaService(this.admin)
    // WS-G (TES-209): backstop for every commit (imports, form intake, uploads, jobs): archived projects are read-only.
    const commit = this.store.commit.bind(this.store)
    // 0.20 (WS-V, R-10): the retention job's erasures (deletes only) are the one exception: private submissions must
    // not outlive their retention period because the project is archived or its organization suspended.
    // TES-536: a frozen dataset refuses every commit but its freezing operation's (and the same retention erasures).
    // TES-684: a locked document type refuses every commit that touches one of its documents (as it was or as the write
    // leaves it), except a restore of a snapshot or a backup (w.typeLocks) and the same retention erasures.
    this.store.commit = (ds, w) => {
      if (!(w.erasure === 'retention' && !w.upserts.length)) {
        assertWritable(this.admin, ds.projectId); assertDatasetWritable(this.admin, ds.projectId, ds.name)
        if (w.typeLocks !== 'restore' && projectTypeLocks(this, ds.projectId).size) {
          const raw = w.previous ? undefined : this.store.load(ds)
          const was = (id: string) => (w.previous ? w.previous.get(id) : raw!.get(id))?._type
          assertTypesUnlocked(this, ds.projectId, [...w.upserts.flatMap((d) => [d._type, was(d._id)]), ...w.deletes.map(was)])
        }
        // TES-559: no commit stores a published version that is still embargoed (the write pipeline checked it already;
        // this catches promotions and system writes). A restore brings the data back as it was (w.embargo).
        const published = w.embargo === 'restore' ? [] : w.upserts.filter((d) => !d._id.startsWith('drafts.'))
        if (published.length) {
          const schema = this.schemas.get(ds.projectId)
          if (published.some((d) => embargoField(schema.get(d._type)))) {
            const raw = w.previous ? undefined : this.store.load(ds)
            assertNotEmbargoed((t) => schema.get(t), published, (id) => (w.previous ? w.previous.get(id) : raw!.get(id)))
          }
        }
      }
      commit(ds, w)
    }
    this.content = new ContentService(this.store, this.admin, this.schemas)
    this.content.typeLocksOn = this.typeLocksOn // TES-684
    this.schemas.typeLocksOn = this.typeLocksOn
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
    installNotifications(this) // the notifications module hears new activity entries (rules send them to channels)
    installSecurityLog(this) // TES-767: sign-in events and firewall bans into the security log (src/security/log.ts)
    installCacheHooks(this) // WS-M: CDN purge on publish
    installFeedHooks(this) // 0.99 (TES-557): WebSub (only with the feeds module on and a hub set)
    installHashCleanup(this) // TES-548: deleted images drop their perceptual hash
    installLiveHooks(this) // TES-008: live content events
    fileFollow(this) // TES-477: files follow the visibility of their documents
    installForms(this) // WS-I: form emails via the WS-B mailer, erasures into the audit log
    installProfiles(this) // TES-483: -> on user references in GROQ, the query cache stamp
    installComments(this) // TES-521: comments go with documents deleted for good
    installBranding(this) // TES-830: brand files go with the project or organization deleted
    this.sharing = installSharing(this) // TES-556: restricted documents, read by their people and project admins only
    installNotes(this) // TES-586: who reads a note, the bell's note notices, subscribers hearing about changes and comments
    installAiMemory(this) // TES-551 (M4): a deleted account takes its AI preferences, feedback and open proposals
    installWelcome(this) // TES-778: when the welcome started on this server; a deleted account takes its welcome state
    installDiscussions(this) // TES-585: discussion notifications in the bell
    installInbox(this) // TES-771: the Inbox's notifications join the bell; mapped activity entries notify people
    installChat() // TES-833: new Inbox rows a person wants in chat go to their direct message with the app
    installSearch(this) // TES-432: the search index follows every commit
    installKnowledge(this) // TES-763: passages of documents and the text of files follow every commit; the knowledge module's entry type
    installRunWrites(this) // TES-551 (M2): the documents an AI agent run writes (revert_ai_run)
    installAiGoals(this) // TES-773: a published document or a new asset marks the standing goals that listen for it
    this.plugins = new PluginRuntime(this) // WS-A: after content/schemas so it can attach its hooks
    releases(this) // TES-010: release perspectives (release:<id>) for queries
    automations(this) // TES-281: automation triggers (commit, release and schema hooks); the worker starts in main.ts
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
  async uploadAsset(ctx: Ctx, bytes: Uint8Array, opts: { kind: 'image' | 'file'; filename?: string; title?: string; altText?: string; private?: boolean; folder?: string | null }) {
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
    assertWritable(this.admin, ctx.project.id) // WS-O3 (O3-15): before the blob is stored, not at the commit
    assertDatasetWritable(this.admin, ctx.project.id, ctx.ds.name) // TES-536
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
      if (existing) {
        const document = this.fillMissingMeta(ctx, existing, opts)
        const similar = await uploadSimilar(this, ctx, document, r.bytes) // TES-548: a warning, never a block
        return { document, deduplicated: true, ...(similar?.length ? { similar } : {}) }
      }
      const key = this.blobKey(ctx.project.id, r.key)
      await blobPut(this.blobs, key, r.bytes) // P: non-blocking on S3
      const { file, ...doc } = r.doc
      const kind = opts.kind === 'image' ? 'images' : 'files'
      const full = { ...doc, path: r.key, url: this.assetUrl(ctx, String(file), kind), ...(opts.folder ? { folder: opts.folder } : {}) } as Obj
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
    assertDatasetWritable(this.admin, ctx.project.id, ctx.ds.name) // TES-536: before the file is stored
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

  async importAsset(ctx: Ctx, url: string, opts: { filename?: string; title?: string; altText?: string; kind?: 'image' | 'file'; folder?: string | null; private?: boolean }) {
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
    assertWritable(this.admin, ctx.project.id) // WS-O3 (O3-15): before fetching the URL
    assertDatasetWritable(this.admin, ctx.project.id, ctx.ds.name) // TES-536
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
    assertDatasetWritable(this.admin, ctx.project.id, ctx.ds.name) // TES-536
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

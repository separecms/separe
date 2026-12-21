import { serve } from '@hono/node-server'
import { env } from './config.ts'
import { loadConfig, type Config } from './config.ts'
import { App } from './server/context.ts'
import { createHttpApp } from './server/http.ts'
import { startWebhookWorker } from './webhooks/worker.ts'
import { allowPrivateNetwork } from './lib/outbound.ts'
import { assessSecret, generateSetupToken, isLocalUrl } from './setup/secrets.ts' // WS-O
import { ensureSecretKey } from './setup/secret-key.ts'
import { warnHeapAtStart } from './setup/heap-estimate.ts' // TES-570
import { SepareError } from './lib/errors.ts'
import { startRetentionJob } from './forms/retention.ts'
import { startClientRetentionJob } from './client-details/record.ts' // TES-700
import { startPreviewLinkCleanUp } from './preview-links/service.ts' // TES-561
import { startProjectTrash } from './projects/trash.ts' // TES-925
import { startFileHygiene } from './files/orphans.ts' // TES-587
import { startRevisionRetentionJob } from './content/retention.ts' // WS-R (TES-014)
import { startActivityArchiveJob } from './activity/archive.ts' // 0.34 (TES-365)
import { startAiRetentionJob } from './ai/retention.ts' // 0.37 (TES-372), 0.43 (TES-378)
import { startSessionCleanup } from './identity/session-settings.ts' // TES-429
import { startInstanceTokenRetention } from './identity/instance-tokens.ts' // TES-528
import { serverBackups } from './backups/service.ts' // TES-430
import { recoverMaintenance } from './store/maintenance/index.ts' // TES-460
import { flushOnStop } from './store/maintenance/pause.ts' // TES-460
import { openAppWithRestore } from './backups/studio-restore.ts' // TES-441
import { dataops } from './dataops/service.ts' // WS-E
import { analytics } from './analytics/index.ts' // WS-N
import { firewall } from './firewall/index.ts' // WS-F: shared sync, lists updates
import { startSecurityLog } from './security/log.ts' // TES-767
import { startNotesJobs } from './notes/install.ts' // TES-586
import { startReleaseScheduler } from './releases/scheduler.ts' // TES-010
import { search } from './search/service.ts' // TES-432
import { live } from './live/index.ts' // TES-008
import { closeSubscriptions } from './mcp/subscriptions.ts' // TES-728
import { automations } from './automations/service.ts' // TES-281
import { emailService } from './email/service.ts' // WS-N
import { notifications } from './notifications/service.ts' // the notifications module
import { fileFollow } from './media/follow.ts' // TES-477
import { imageWarm } from './media/warm.ts' // TES-707
import { startSiteAddressSync } from './setup/site-address.ts' // TES-396
import { JOB_LIMITS } from './plugins/jobs.ts' // TES-534
import { startNotices } from './email/notices.ts' // TES-530
import { startDigests } from './digest/service.ts' // TES-819: the digests module
import { startInbox } from './inbox/jobs.ts' // TES-771
import { startChat } from './chat/service.ts' // TES-833
import { inboxLive } from './inbox/live.ts' // TES-843: the live Inbox streams end with the server
import { startUpdaterResults } from './updates/updater.ts' // TES-775
import { backfillImageHashes } from './media/similar.ts' // TES-548
import { agentRunner } from './ai/runtime/runner.ts' // TES-551 (M2): background runs of AI agents
import { startAiGoalChecks } from './ai/goals/service.ts' // TES-773
import { startAiMemoryJobs } from './ai/memory.ts' // TES-551 (M4): expired proposals
import { startTelemetryExport } from './ai/evals/otel.ts' // TES-551 (M5)

/**
 * 0.31.1: Node's default limit for request headers is 16 KB, and a larger request gets HTTP 431 before Separe sees it.
 * On localhost every port shares the browser's cookies, so other local apps (Supabase auth cookies are about 3 KB each)
 * could lock the Studio out. 64 KB leaves room; a reverse proxy in front of a public server keeps its own, lower limit.
 */
export const SERVER_OPTIONS = { maxHeaderSize: 64 * 1024 }

/** Everything that runs in the background of a server process, on a timer or after an event (the tests start it without a server). */
export function startJobs(app: App) {
  // TES-517 (B5): every periodic job registers with app.jobs (src/lib/jobs.ts: one overlap guard, one log format,
  // the module gate); `app.jobs.stopAll()` ends them at shutdown and `app.jobs.list()` says what runs.
  startWebhookWorker(app.jobs, app.admin, 2000, { allowPrivate: allowPrivateNetwork(app.config.publicUrl) }) // TES-212
  startRetentionJob(app) // WS-I: daily deletion of submissions past form.retentionDays
  startClientRetentionJob(app) // TES-700: daily deletion of client details past their retention
  startPreviewLinkCleanUp(app) // TES-561: daily deletion of expired and revoked preview links past their retention
  startRevisionRetentionJob(app) // WS-R (TES-014): daily revision retention (settings.history)
  startActivityArchiveJob(app) // 0.34 (TES-365): daily activity retention and archive
  startAiRetentionJob(app) // 0.37 (TES-372), 0.43 (TES-378): daily AI log and assistant conversation retention (settings.ai.logRetentionDays)
  dataops(app).startScheduler() // WS-E: scheduled snapshots
  serverBackups(app).startScheduler() // TES-430: server backups (nothing runs while the frequency is off)
  recoverMaintenance(app) // TES-460: a maintenance lock, pause or run that a crashed process of this host left behind
  startReleaseScheduler(app) // TES-010: scheduled releases and document schedules (catch-up on start)
  automations(app).start() // TES-281: automation runs (resumes runs and waits left by a previous process)
  agentRunner(app).start() // TES-551 (M2): background runs of AI agents (resumes runs a previous process left)
  startAiGoalChecks(app) // TES-773: standing goals of agents, checked on their schedule and after events (reports only)
  startAiMemoryJobs(app) // TES-551 (M4): proposed instructions nobody decided expire after 30 days
  startTelemetryExport(app) // TES-551 (M5): the optional OTLP trace export of the AI log (off by default)
  emailService(app).start() // WS-N: email outbox (retries, retention)
  notifications(app).start() // the notifications module: deliveries to channels (retries, auto-pause, retention)
  firewall(app).start() // WS-F (TES-269): shared buckets/bans sync, curated-list updates
  startSecurityLog(app) // TES-767: hourly retention of the security log (default 7 days)
  startSiteAddressSync(app) // TES-396: a change by another process (CLI, a second server) takes effect within 10 s
  startSessionCleanup(app) // TES-429: hourly, sessions that ended more than a day ago
  startInstanceTokenRetention(app) // TES-528: daily, instance tokens revoked or expired more than 90 days ago
  app.jobs.every('plugin-jobs', { intervalMs: JOB_LIMITS.tickMs, firstMs: JOB_LIMITS.tickMs, run: () => app.plugins.runDueJobs(Date.now(), { wait: false }) }) // the worker does not wait for slow runs // TES-534: ctx.jobs of plugins
  startNotesJobs(app) // TES-586: note reminders (due rows of note_reminders) and the grouped emails about note changes
  startUpdaterResults(app) // TES-775: with the opt-in updater, record each finished update once (activity, email to instance admins)
  startInbox(app) // TES-771: new Needs you items, reminders and saved view subscriptions (every minute; reminders hourly)
  startDigests(app) // TES-819: digests administrators defined, every 5 minutes (each digest's own schedule; skipped while the module is off there)
  startChat(app) // TES-833: chat events a stopped process left, and their retention (every 30 seconds)
  startNotices(app) // TES-530: hourly notices (tokens, disk, quotas, failing webhooks, approval reminders, security releases, certificate and site address) and the daily digests every 15 minutes
  startProjectTrash(app) // TES-925: hourly, deleted projects whose time in the trash is over go for good
  startFileHygiene(app) // TES-587: daily expiry of unsent uploads and the orphans scan; queued scans every 15 seconds
  fileFollow(app).start() // TES-477, TES-509: finish file moves a previous process left, retry failed ones (files follow their documents)
  imageWarm(app).start() // TES-707: make image sizes on upload and publish, in the background, before the first visitor asks
  app.content.resumeValidation() // TES-541: validation passes a previous process left unfinished
  app.jobs.every('image-hashes', { intervalMs: 10 * 60_000, firstMs: 30_000, run: () => backfillImageHashes(app) }) // TES-548: perceptual hashes of images stored before 0.82 or by imports
  search(app).start() // TES-432: Postgres creates pg_trgm and its trigram indexes once, before the first search
}

export async function start(overrides: Partial<Config> = {}) {
  const config = loadConfig(overrides)
  const key = ensureSecretKey(config) // before anything reads SEPARE_SECRET_KEY: the variable, or <data>/secret.key (created on first start)
  // TES-441: a restore from the Studio is applied here, before any store opens; then the App opens (migrations) and the result is recorded.
  const app = await openAppWithRestore(config, (c) => new App(c), { secretFromEnv: key.source === 'env' })
  if (app.admin.userCount() === 0) app.setupToken = firstRunSetupToken(config) // WS-O
  // TES-570: before any dataset is loaded (each loads on its first read), warn when the datasets need more heap than
  // this process has, with the NODE_OPTIONS to set. Row counts and stored sizes only; an error is logged, never fatal.
  warnHeapAtStart(app.admin.db, { queryCacheMb: env.num('SEPARE_QUERY_CACHE_MAX_MB') })
  if (app.config.s3?.createBucket && 'ensureBucket' in app.blobs) { if (await (app.blobs as { ensureBucket(): Promise<boolean> }).ensureBucket()) console.log(`  Created bucket ${app.config.s3.bucket}`) } // P
  if (app.database === 'postgres' || app.config.s3) console.log(`  Storage: ${app.storageInfo?.database} · media ${app.storageInfo?.blobs}`) // P (TES-013)
  await app.plugins.loadFromEnv() // WS-A: instance plugins from separe.config.* (before routes are mounted)
  if (app.plugins.plugins.size) console.log(`  Plugins: ${[...app.plugins.plugins.values()].map((p) => `${p.name}@${p.version}`).join(', ')}`)
  const http = createHttpApp(app)
  startJobs(app)
  const shared = firewall(app).sharedInfo()
  if (shared.backend === 'sqlite') console.log(`  Firewall: buckets and bans shared via ${shared.file} (sync every ${shared.intervalMs} ms)`)
  const server = serve({ fetch: http.fetch, port: config.port, hostname: config.host, serverOptions: SERVER_OPTIONS }, (info) => {
    console.log(`  Separe on http://${info.address === '0.0.0.0' ? 'localhost' : info.address}:${info.port}`)
    console.log(`  Admin  ${config.publicUrl}/admin/   ·   MCP  ${app.mcpUrl}   ·   Guide  ${config.publicUrl}/llms.txt`)
    if (config.mediaUrl) console.log(`  Media  ${config.mediaUrl} (media-only host${config.mediaHosts?.length ? `; also ${config.mediaHosts.join(', ')}` : ''})`) // H (0.15)
  })
  // Keep idle connections longer than the clients and proxies in front of the server do (Node closes them after 5 s): a
  // client that reuses a connection the server has just closed gets ECONNRESET. 65 s is above the 60 s idle timeout of
  // common load balancers; headersTimeout must stay above it.
  const node = server as unknown as { keepAliveTimeout: number; headersTimeout: number }
  node.keepAliveTimeout = 65_000
  node.headersTimeout = 66_000
  const stop = () => {
    closeSubscriptions(app); live(app).close(); inboxLive(app).close(); app.jobs.stopAll(); app.activity.hub.close(); server.close(); analytics(app).close(); void app.plugins.dispose()
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.() // WS-X: Postgres write-behind (audit log, activity) lands before exit
    flushOnStop(app) // TES-460: SQLite writes that waited for a locked file (heavy maintenance) land too, if the file is free
  }
  // TES-441: a Studio restore exits with RESTORE_EXIT_CODE (75) so the supervisor starts Separe again (Docker restart
  // policy, systemd Restart=on-failure); the next start applies the restore before it opens any store.
  app.restartHandler = (code) => { stop(); process.exit(code) }
  return { app, http, server, stop }
}

/**
 * WS-O: the one-time setup token while the instance has no users. A generated token is printed once (the person
 * setting up must copy it). A SEPARE_SETUP_TOKEN is never printed; a weak one is refused when the public URL is not
 * local (anyone who reaches the server first could become its administrator) and warned about loudly on localhost.
 */
export function firstRunSetupToken(config: Config): string {
  const fixed = env.secret('SEPARE_SETUP_TOKEN')
  if (!fixed) {
    const token = generateSetupToken()
    console.log(`\n  First run: open ${config.publicUrl}/admin/ and enter this one-time setup token:\n\n      ${token}\n\n  It stops working once the first admin exists. Or run \`separe init\` to create the admin from the terminal.\n`)
    return token
  }
  const a = assessSecret(fixed)
  if (!a.strong) {
    if (!isLocalUrl(config.publicUrl)) {
      throw new SepareError(500, 'setup_token_weak', `SEPARE_SETUP_TOKEN is too weak for a server at ${config.publicUrl} (${a.reasons.join(', ')})`, {
        hint: 'Unset SEPARE_SETUP_TOKEN to get a generated token in the log, or set one from `openssl rand -base64 24` (`separe init` writes a strong one)',
      })
    }
    console.warn(`\n  ⚠  WARNING: SEPARE_SETUP_TOKEN is weak (${a.reasons.join(', ')}).\n     Anyone who reaches ${config.publicUrl} before you can use it to become the administrator.\n     This is only allowed because the public URL is local; a server with a public URL refuses to start with it.\n     Use \`openssl rand -base64 24\` or \`separe init\`.\n`)
  }
  console.log(`\n  First run: open ${config.publicUrl}/admin/ and enter the setup token from SEPARE_SETUP_TOKEN.\n`)
  return fixed
}

if (import.meta.main) {
  const { stop } = await start()
  process.on('SIGINT', () => { stop(); process.exit(0) })
  process.on('SIGTERM', () => { stop(); process.exit(0) })
}

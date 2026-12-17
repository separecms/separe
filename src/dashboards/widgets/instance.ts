// TES-518, TES-640, TES-661: the built-in widgets of the instance dashboard (All organizations): the superadmin's view of
// the server. The dashboard route already needs `instance:admin` (the superadmin; instance tokens have no admin scope),
// and each widget checks it again (`can('admin')`), so no other credential ever reads them.
//
// Providers: the server's health is the doctor's cheap checks without outbound calls (GET /v1/instance/doctor with
// offline=1 and only=HEALTH_WIDGET_CHECKS: no data integrity scan, no child processes; the Health page runs them all),
// updates the cached result of the daily update check only (never a request to the update source), backups the server
// backup status and the projects' backup summary (GET /v1/instance/backups and …/overview). Disk and storage reads the
// services directly (the free space of the file systems, the storage backends, the organizations' media).
import { statfsSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { storageStatus } from '../../store/backends.ts'
import { storageBytes } from '../../organizations/usage.ts'
import { checkForUpdates } from '../../updates/check.ts'
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { problemsOf, type CheckResult } from '../../setup/doctor-checks.ts' // TES-750: the short form of a check that warns or fails
import type { DigestSectionOut } from '../../digest/blocks.ts'
import { INSTANCE_DIGESTS } from './instance-digests.ts'

const admin = (a: { can(p: string): boolean }) => a.can('admin')

/**
 * The doctor checks the Server health widget runs on every dashboard load: reads of the configuration, the database's
 * small tables and the file system's free space. Left out: data_integrity (reads every document of every project),
 * rclone and version (start a process), email_send, and the checks that need the network (media, ai, public_url,
 * project_hosts, clock, project_email), which offline only skips. Server admin › Health runs everything.
 */
export const HEALTH_WIDGET_CHECKS = ['node', 'config', 'env_file', 'data_dir', 'secret_key', 'setup_token', 'database', 'migrations', 'postgres', 'search', 'file_moves', 'email', 'disk', 'backups', 'server_backups', 'studio', 'network'] as const

/** The hourly notices job runs the daily update check (src/email/notices.ts): when it runs next, if it is scheduled. */
function nextNoticesRun(ctx: WidgetContext): string | null {
  const j = ctx.app.jobs?.list().find((x) => x.name === 'notices')
  if (!j) return null
  const last = j.lastRunAt ? Date.parse(j.lastRunAt) : NaN
  return Number.isFinite(last) ? new Date(last + j.intervalMs).toISOString() : null
}

/** The server backup status (GET /v1/instance/backups), once per request: Backups and Disk and storage share it. */
const backupsView = (ctx: WidgetContext) => ctx.memo('instance-backups', () => ctx.call<Record<string, any>>({ method: 'GET', path: '/v1/instance/backups' }))

/** Free space of the file system that holds `dir` (its nearest existing parent). */
function diskOf(dir: string) {
  let d = resolve(dir)
  while (!existsSync(d)) { const up = resolve(d, '..'); if (up === d) break; d = up }
  try {
    const s = statfsSync(d)
    const total = Number(s.blocks) * Number(s.bsize), free = Number(s.bavail) * Number(s.bsize)
    return { path: d, totalBytes: total, freeBytes: free, freePercent: total ? Math.round((free / total) * 1000) / 10 : null }
  } catch { return { path: d, totalBytes: null, freeBytes: null, freePercent: null } }
}

const WIDGETS: DashboardWidgetDef[] = [
  {
    id: 'server-setup', scope: 'instance', title: 'Getting started with the server', category: 'technical', width: 12,
    description: 'What is left to set up on the server (site address, email, first project, backups). It hides itself when everything is done or the superadmin hid it.',
    visible: admin,
    data: async (ctx) => (await ctx.call<{ checklist?: unknown }>({ method: 'GET', path: '/v1/instance/setup' })).checklist ?? null,
  },
  {
    id: 'instance-health', scope: 'instance', title: 'Server health', category: 'technical', width: 6,
    description: 'The server\'s quick checks (configuration, database, email transport, disk, backups, network exposure), without outbound calls or a scan of the content: how many pass and the ones that warn or fail, each with a hint. Server admin › Health (MCP get_instance_status) runs every check.',
    visible: admin,
    data: async (ctx) => {
      const r = await ctx.call<{ ok: boolean; version: string; generatedAt: string; summary: Record<string, number>; checks?: CheckResult[] }>({ method: 'GET', path: '/v1/instance/doctor', query: { offline: '1', only: HEALTH_WIDGET_CHECKS.join(',') } })
      return { ok: r.ok, version: r.version, checkedAt: r.generatedAt, summary: r.summary, problems: problemsOf(r.checks ?? []) }
    },
  },
  {
    id: 'backups', scope: 'instance', title: 'Backups', category: 'technical', width: 6,
    description: 'The server backup (last run, last success, next run, failures in a row, warnings) and the projects\' backups: how many fail, run on no schedule or are off.',
    visible: admin,
    data: async (ctx) => {
      const [v, o] = await Promise.all([backupsView(ctx), ctx.call<Record<string, any>>({ method: 'GET', path: '/v1/instance/backups/overview' })])
      return {
        server: {
          running: !!v.running, last: v.last ? { status: v.last.status, at: v.last.at, bytes: v.last.bytes ?? null, error: v.last.error ?? null } : null,
          lastSuccessAt: v.lastSuccessAt ?? null, nextRunAt: v.nextRunAt ?? null, schedule: v.schedule ?? null, failingStreak: v.failingStreak ?? 0,
          warnings: (v.warnings ?? []).map((w: Record<string, unknown>) => ({ code: w.code, message: w.message, hint: w.hint ?? null })),
        },
        projects: o.summary ?? null,
        nextRuns: (o.nextRuns ?? []).slice(0, 3),
      }
    },
  },
  {
    id: 'storage', scope: 'instance', title: 'Disk and storage', category: 'technical', width: 6,
    description: 'Free space where the data and the backups live, the database and media storage in use, and how much media the organizations hold.',
    visible: admin,
    data: async (ctx) => {
      const app = ctx.app
      const st = storageStatus(app)
      const v = await backupsView(ctx).catch(() => null)
      const orgs = app.identity?.orgs.list() ?? []
      let mediaBytes = 0
      for (const o of orgs) { try { mediaBytes += storageBytes(app, o.id) } catch { /* a broken organization never breaks the widget */ } }
      return {
        data: diskOf(app.config.dataDir),
        backups: v?.disk ? { path: v.disk.path, totalBytes: v.disk.totalBytes, freeBytes: v.disk.freeBytes, freePercent: v.disk.freePercent, warn: !!v.disk.warn } : null,
        database: { kind: st.database.kind, reachable: st.database.reachable, latencyMs: st.database.latencyMs },
        media: st.media.kind === 's3' ? { kind: 's3', bucket: st.media.bucket } : { kind: 'local' },
        mediaBytes, organizations: orgs.length,
      }
    },
  },
  {
    id: 'updates', scope: 'instance', title: 'Updates', category: 'technical', width: 6,
    description: 'The running Separe version and the newest release, with whether it has security fixes. Reads the last daily update check only (never the network; checked: false until the first one); nothing is installed.',
    visible: admin,
    data: async (ctx) => {
      const r = await checkForUpdates({ dataDir: ctx.app.config.dataDir, cachedOnly: true })
      const checked = !!r.checkedAt
      return {
        current: r.current, latest: r.latest ?? null, updateAvailable: !!r.updateAvailable, status: r.status, message: r.message, checked, checkedAt: r.checkedAt ?? null,
        nextCheckAt: !r.enabled ? null : r.nextCheckAt ?? (checked ? null : nextNoticesRun(ctx)),
        security: !!r.summary?.security, highlights: (r.summary?.highlights ?? []).slice(0, 3),
        versions: (r.versions ?? []).length, releaseNotesUrl: r.releaseNotesUrl ?? null, currentDeprecated: r.currentDeprecated ?? null,
      }
    },
  },
]

/**
 * TES-819: every instance widget, each with its digest adapter (./instance-digests.ts) when it has one: the server's
 * own digests (instance admins) take their sections from this dashboard.
 */
export const INSTANCE_WIDGETS: DashboardWidgetDef[] = WIDGETS.map((w) => {
  const adapter = INSTANCE_DIGESTS[w.id]
  if (!adapter || !w.data) return w
  const data = w.data
  return { ...w, digest: (ctx, settings): Promise<DigestSectionOut> => adapter(ctx, async () => data(ctx, settings)) }
})

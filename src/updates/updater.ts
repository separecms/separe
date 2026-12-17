// TES-775 (step 2): the server's view of the opt-in updater (src/updater/), for Server admin › Updates, the routes of
// src/server/routes/updates.ts (a person in the Studio; agents are refused: TES-856) and doctor's `updater` check. The server never updates itself: it can
// only ask the updater, over its socket and with the shared secret, to update to a version from the official channel.
// Results come back by reading the updater's status: a finished job is recorded once (activity instance.update_finished,
// an email to instance admins), by whichever server process reads it first (the new version after an update, or the old
// one after a rollback). Guide: docs/self-hosting/updater.md.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { env as vars, processEnvironment, type Environment } from '../config.ts'
import { SepareError } from '../lib/errors.ts'
import { VERSION } from '../version.ts'
import { checkForUpdates, updateCheckEnabled } from './check.ts'
import { detectInstall, type InstallInfo } from './install.ts'
import { upgradeNotesOf } from './notes.ts'
import { newerThan, stableVersion, type JobSummary, type UpdateJob, type UpdatePlan, type UpdaterStatus } from '../updater/protocol.ts'
import { updaterStatus, updaterUpdate, type UpdaterEndpoint } from '../updater/client.ts'
import { MIN_SECRET_LENGTH } from '../updater/daemon.ts'
import { notifyPerson, studio } from '../email/notices.ts'
import { serverUpdateEmail } from '../email/templates.ts'

/** The socket and secret of this server's updater; null without SEPARE_UPDATER_SECRET (no updater installed). */
export function updaterEndpoint(e: Environment = processEnvironment()): UpdaterEndpoint | null {
  const secret = vars.secret('SEPARE_UPDATER_SECRET', e)
  if (!secret) return null
  return { secret, socket: vars.str('SEPARE_UPDATER_SOCKET', e)! }
}

export interface UpdaterView {
  /** SEPARE_UPDATER_SECRET is set: the install has an updater (install.sh --with updater). */
  installed: boolean
  /** It answered its status. */
  reachable: boolean
  /** The updater's own version and how it runs steps. */
  version: string | null
  runner: 'docker' | 'local' | null
  busy: boolean
  /** The running job, else the last one (with its log). */
  job: UpdateJob | null
  history: JobSummary[]
  /** Why it is not reachable (or misconfigured), with the hint. */
  problem: { code: string; message: string; hint: string | null } | null
  /**
   * Can this install get one? A Docker server install by the install script with the host command: the updater runs
   * that command. Other installs (npx, plain Node, git, Docker by hand, this computer) keep the upgrade command.
   */
  supported: boolean
  /** The command that adds the updater to this install (null when it is not supported or already installed). */
  addCommand: string | null
}

/** Docker on a server, installed by the install script, with the host command: the installs the updater supports. */
export const updaterSupported = (install: Pick<InstallInfo, 'method' | 'installer' | 'local' | 'hostCommand'>) => install.method === 'docker' && !!install.installer && !install.local && !!install.hostCommand

const cache = new WeakMap<App, { at: number; view: UpdaterView }>()
const FRESH_MS = 5000

/** The updater as the server sees it. Cached for a few seconds (every Studio tab asks for the maintenance notice). */
export async function updaterView(app: App, o: { endpoint?: UpdaterEndpoint | null; install?: InstallInfo; fresh?: boolean } = {}): Promise<UpdaterView> {
  const c = cache.get(app)
  if (!o.fresh && o.endpoint === undefined && c && Date.now() - c.at < FRESH_MS) return c.view
  const ep = o.endpoint === undefined ? updaterEndpoint() : o.endpoint
  const install = o.install ?? detectInstall()
  const supported = updaterSupported(install)
  const base: UpdaterView = { installed: !!ep, reachable: false, version: null, runner: null, busy: false, job: null, history: [], problem: null, supported,
    addCommand: supported && !ep ? `sudo ${install.hostCommand} upgrade --with updater` : null }
  let view = base
  if (ep && ep.secret.length < MIN_SECRET_LENGTH) view = { ...base, problem: { code: 'updater_misconfigured', message: `SEPARE_UPDATER_SECRET is shorter than ${MIN_SECRET_LENGTH} characters, so the updater refuses to start`, hint: 'Run sudo separe-server upgrade --with updater on the server: it writes a new secret into .env' } }
  else if (ep) {
    try {
      const s: UpdaterStatus = await updaterStatus(ep)
      view = { ...base, reachable: true, version: s.updater, runner: s.runner, busy: s.busy, job: s.job, history: s.history }
    } catch (e) {
      const err = e instanceof SepareError ? e : new SepareError(503, 'updater_unreachable', (e as Error).message)
      view = { ...base, problem: { code: err.code, message: err.message, hint: err.hint ?? null } }
    }
  }
  if (o.endpoint === undefined) cache.set(app, { at: Date.now(), view })
  return view
}

/** Tests and the start route: forget the cached view. */
export const forgetUpdaterView = (app: App) => { cache.delete(app) }

/** The notice editors see while an update runs (null otherwise). Never names who asked or the log. */
export async function updateNotice(app: App): Promise<{ version: string; from: string | null; since: string; phase: string } | null> {
  if (!updaterEndpoint()) return null
  const v = await updaterView(app)
  const j = v.job
  return v.busy && j && !j.finishedAt ? { version: j.version, from: j.from, since: j.requestedAt, phase: j.phase } : null
}

/** The person or agent in one line, for the updater's log and the activity. */
export const actorLabel = (p: Principal | undefined | null): string => {
  if (!p) return 'someone'
  const any = p as unknown as { kind?: string; label?: string; email?: string; user?: { email?: string } }
  return any.user?.email ?? any.email ?? any.label ?? any.kind ?? 'someone'
}

export interface StartInput { version: unknown; dryRun?: boolean; actor: Principal; by: string; via: 'studio' | 'mcp' | 'api'; approval?: string | null }

/**
 * Ask the updater to update to `version` (dryRun: only check the release and say what would run). The server checks
 * what it can first (an updater, a stable version newer than this one, a version the update check knows); the updater
 * checks the release against the official channel itself, whatever the server says.
 */
export async function startUpdate(app: App, i: StartInput, o: { endpoint?: UpdaterEndpoint | null; install?: InstallInfo } = {}): Promise<{ dryRun: true; plan: UpdatePlan } | { job: UpdateJob }> {
  const ep = o.endpoint === undefined ? updaterEndpoint() : o.endpoint
  const install = o.install ?? detectInstall()
  if (!ep) {
    throw new SepareError(409, 'updater_not_installed', 'This server has no updater, so it cannot be updated from the Studio', {
      hint: updaterSupported(install) ? `Add it on the server: sudo ${install.hostCommand} upgrade --with updater (docs/self-hosting/updater.md). Or upgrade there now: sudo ${install.hostCommand} upgrade` : 'Upgrade on the server with the steps of Server admin › Updates (GET /v1/instance/updates). The updater is for Docker installs on a server by the install script (docs/self-hosting/updater.md)',
    })
  }
  const version = stableVersion(i.version)
  if (!version) throw new SepareError(400, 'invalid_version', 'version must be a release version such as 0.201.0', { hint: 'Pick a version from GET /v1/instance/updates (versions[].version)' })
  if (!newerThan(version, VERSION)) throw new SepareError(409, 'update_not_newer', `Separe ${version} is not newer than the running ${VERSION}: updates never downgrade or reinstall`, { details: { current: VERSION, version }, hint: 'To go back after an update, run sudo separe-server upgrade --rollback on the server' })
  if (updateCheckEnabled()) {
    const check = await checkForUpdates({ dataDir: app.config.dataDir })
    if (check.status === 'ok' && !check.versions.some((v) => v.version === version)) {
      throw new SepareError(422, 'update_unknown_version', `Separe ${version} is not a release the update check knows`, { details: { versions: check.versions.map((v) => v.version) }, hint: 'Check for updates again (GET /v1/instance/updates?refresh=1) and pick one of its versions' })
    }
  }
  const r = await updaterUpdate(ep, { version, ...(i.dryRun ? { dryRun: true } : {}), requestedBy: i.by })
  forgetUpdaterView(app)
  if ('dryRun' in r) return { dryRun: true, plan: r }
  app.activity.record({ action: 'instance.update_started', via: i.via === 'mcp' ? 'mcp' : undefined, actor: i.actor, target: { type: 'instance', id: 'updates' },
    details: { version, from: VERSION, job: r.job.id, ...(i.approval ? { approval: i.approval } : {}) } })
  return { job: r.job }
}

// ------------------------------------------------------------------------------------------------ release notes

const notesCache = new Map<string, string | null>()
const RAW = 'https://raw.githubusercontent.com/separecms/separe'

/**
 * The Upgrade notes of each version after this one up to `to` (docs/releases/<v>.md of the release's tag): what a person
 * must change, shown before the Update button. Versions without a section are left out. Read once per version.
 */
export async function upgradeNotes(to: string, versions: string[], o: { fetch?: typeof fetch } = {}): Promise<{ version: string; notes: string; url: string }[]> {
  if (!updateCheckEnabled()) return []
  const f = o.fetch ?? fetch
  const out: { version: string; notes: string; url: string }[] = []
  for (const v of versions.slice(0, 20)) {
    if (!newerThan(v, VERSION) || !stableVersion(v) || !newerThan(to, v) && to !== v) continue
    let text = notesCache.get(v)
    if (text === undefined) {
      try {
        const r = await f(`${RAW}/v${v}/docs/releases/${v}.md`, { signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'separe-update-check' } })
        text = r.ok ? upgradeNotesOf((await r.text()).slice(0, 500_000)) : null
        if (r.ok || r.status === 404) notesCache.set(v, text)
      } catch { text = null }
    }
    if (text) out.push({ version: v, notes: text, url: `https://github.com/separecms/separe/blob/v${v}/docs/releases/${v}.md#upgrade-notes` })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ results

const RECORDED = (id: string) => `updater:recorded:${id}`
const RECENT_MS = 7 * 864e5

/**
 * Record each finished job once: the activity event, and an email to the instance admins. Runs from the `updater` job
 * (every minute while an updater is installed) and when the Studio reads the updater. Jobs older than a week are left
 * alone (a restored database must not mail about old updates).
 */
export async function recordUpdaterResults(app: App, view?: UpdaterView): Promise<number> {
  if (!updaterEndpoint() && !view) return 0
  const v = view ?? await updaterView(app)
  if (!v.reachable) return 0
  let n = 0
  for (const h of v.history) {
    if (!h.finishedAt || !h.outcome || Date.now() - Date.parse(h.finishedAt) > RECENT_MS) continue
    const key = RECORDED(h.id)
    if (app.admin.settings.raw(key, { fresh: true }) !== undefined || !app.admin.settings.compareAndSet(key, null, JSON.stringify({ at: new Date().toISOString() }))) continue
    n++
    app.activity.record({ action: 'instance.update_finished', actor: { kind: 'system', id: 'updater', label: 'Updater' }, target: { type: 'instance', id: 'updates' },
      outcome: h.outcome === 'updated' ? 'success' : 'failed',
      details: { version: h.version, from: h.from, outcome: h.outcome, job: h.id, requestedBy: h.requestedBy, message: h.message } })
    const admins = app.admin.listUsers().filter((x) => x.isInstanceAdmin && x.status === 'active')
    for (const user of admins) {
      void notifyPerson(app, { user, kind: 'server.updates', projectId: null, source: 'system', ref: { job: h.id }, key: `update:${h.id}`,
        message: (to, manage) => serverUpdateEmail({ to, server: app.config.publicUrl, outcome: h.outcome!, version: h.version, from: h.from, message: h.message ?? '', url: `${studio(app)}/instance/updates`, manage }) })
    }
  }
  return n
}

/** The `updater` job: while an updater is installed, record finished jobs (every minute; a no-op without one). */
export function startUpdaterResults(app: App) {
  if (!updaterEndpoint()) return
  app.jobs.every('updater-results', { intervalMs: 60_000, firstMs: 15_000, run: () => recordUpdaterResults(app) })
}

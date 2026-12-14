// TES-355: GET /v1/instance/updates, the update check for instance admins (Server admin › Updates in the Studio, MCP
// get_instance_status { part: "updates" }, src/mcp/tools/instance-status.ts). The check itself is src/updates/check.ts; the steps for this installation
// come from src/updates/install.ts. The server never updates itself: the answer says what to run on the host.
// TES-775 (step 2): with the opt-in updater (docs/self-hosting/updater.md) an instance admin can ask it to update:
//   GET  /v1/instance/updates                 the check, the steps, and `updater` (installed, reachable, the job and its log)
//   GET  /v1/instance/updates/notes?version=  the highlights, breaking changes and Upgrade notes up to that version
//   POST /v1/instance/updates/start { version, dryRun? }   a person in the Studio, with a step-up confirmation (agents:
//                                             MCP start_update, held for a person's approval)
//   GET  /v1/instance/updates/notice          every signed-in person: the update that runs now (the Studio's notice)
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { checkForUpdates, type UpdateCheck } from '../../updates/check.ts'
import { detectInstall, upgradeSteps, type InstallInfo, type InstallMethod } from '../../updates/install.ts'
import { actorLabel, recordUpdaterResults, startUpdate, updateNotice, updaterEndpoint, updaterView, upgradeNotes, type UpdaterView } from '../../updates/updater.ts'
import { instancePermissions } from '../../auth/permissions.ts'
import { requireStepUp } from '../../auth/step-up.ts'
import { SepareError } from '../../lib/errors.ts'
import { stableVersion } from '../../updater/protocol.ts'

interface UpdatesView extends UpdateCheck {
  /**
   * `dir`: the npm install or the checkout; in Docker the folder on the host when the install script wrote it into .env
   * (SEPARE_INSTALL_DIR, TES-750), else null: the container does not know it.
   * `installer`: TES-745, the install script installed it, on a server or on a computer (null: another way).
   * `hostCommand`: TES-775, the command the install script put on the host (`separe-server`), null without one; the
   * steps then start with `sudo separe-server upgrade`, else with the script's curl command.
   * `steps`: the commands to upgrade to the latest release, empty while no newer release exists.
   */
  install: { method: InstallMethod; dir: string | null; installer: 'server' | 'local' | null; hostCommand: string | null; steps: string[] }
  /** TES-775: the opt-in updater: whether it is installed and answers, the running or last job with its log, the history. */
  updater: UpdaterView
}

/** The check plus how to upgrade this installation (the target is the latest version, or the running one). `install`: tests. */
export async function updatesView(app: App, opts: { refresh?: boolean; install?: InstallInfo; people?: boolean } = {}): Promise<UpdatesView> {
  const check = await checkForUpdates({ dataDir: app.config.dataDir, refresh: opts.refresh })
  const install = opts.install ?? detectInstall()
  const installer = install.local ? 'local' : install.installer ? 'server' : null
  const updater = await updaterView(app, { install, fresh: true })
  void recordUpdaterResults(app, updater).catch(() => undefined) // a job that finished is recorded by the first reader
  // TES-528: ops instance tokens see no personal data (who asked for an update).
  const shown = opts.people === false ? { ...updater, job: updater.job && { ...updater.job, requestedBy: null }, history: updater.history.map((x) => ({ ...x, requestedBy: null })) } : updater
  return { ...check, install: { method: install.method, dir: install.dir, installer, hostCommand: install.hostCommand ?? null, steps: check.updateAvailable ? upgradeSteps(install, check.latest!, app.config) : [] }, updater: shown }
}

export function registerUpdates(http: Http, app: App, h: Helpers) {
  // Instance admins (TES-475: and `ops` instance tokens): the answer names the install directory and the database path.
  http.get('/v1/instance/updates', async (c) => {
    const p = h.instanceOps(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await updatesView(app, { refresh: h.bool(c.req.query('refresh')), people: instancePermissions(p).has('instance:admin') }))
  })

  // TES-775: what changes up to a version: highlights, breaking changes and the Upgrade notes of each release.
  http.get('/v1/instance/updates/notes', async (c) => {
    h.instanceOps(c)
    c.header('Cache-Control', 'private, no-store')
    const version = stableVersion(c.req.query('version'))
    if (!version) throw new SepareError(400, 'invalid_version', 'version must be a release version such as 0.201.0', { hint: 'Pass ?version= with one of GET /v1/instance/updates versions[].version' })
    const check = await checkForUpdates({ dataDir: app.config.dataDir })
    const at = check.versions.findIndex((x) => x.version === version)
    const span = at < 0 ? [] : check.versions.slice(at) // newest first: the target and every release between it and this one
    if (!span.length) throw new SepareError(404, 'update_unknown_version', `Separe ${version} is not a release the update check knows`, { hint: 'Check again (GET /v1/instance/updates?refresh=1) and pick one of its versions' })
    const notes = await upgradeNotes(version, span.map((v) => v.version))
    return c.json({
      version, current: check.current,
      versions: span.map((v) => ({ version: v.version, kind: v.kind, published: v.published, url: v.url, highlights: v.notes?.highlights ?? [], breaking: v.notes?.breaking ?? [], security: v.notes?.security ?? 0 })),
      breaking: span.some((v) => (v.notes?.breaking.length ?? 0) > 0) || notes.length > 0,
      upgradeNotes: notes,
      notes: check.notes,
    })
  })

  // TES-775: start an update through the updater. A person in the Studio only, with a step-up confirmation (always
  // asked: a new version of the server's code); agents use MCP start_update, which waits for a person's approval.
  http.post('/v1/instance/updates/start', async (c) => {
    const u = h.instanceAdmin(c)
    c.header('Cache-Control', 'no-store')
    const p = c.get('principal')
    if (c.get('internal') || p.kind !== 'user' || p.agent) {
      throw new SepareError(403, 'people_only', 'Starting an update is for a person signed in to the Studio', { hint: 'Agents use the MCP tool start_update, which waits for an instance admin\'s approval. Or upgrade on the server: sudo separe-server upgrade' })
    }
    const b = await h.body<Record<string, unknown>>(c)
    const dryRun = b.dryRun === true
    if (!dryRun) await requireStepUp(c, app, h, u, b, { always: true })
    const r = await startUpdate(app, { version: b.version, dryRun, actor: p, by: actorLabel(p), via: 'studio' })
    return c.json(r, 'job' in r ? 202 : 200)
  })

  // TES-775: the notice every signed-in person sees while an update runs (version and phase only).
  http.get('/v1/instance/updates/notice', async (c) => {
    h.userOf(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ update: await updateNotice(app).catch(() => null), updater: !!updaterEndpoint() }) // updater false: nothing to poll
  })
}

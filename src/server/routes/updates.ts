// TES-355: GET /v1/instance/updates, the update check for instance admins (Server admin › Updates in the Studio, MCP
// get_instance_status { part: "updates" }, src/mcp/tools/instance-status.ts). The check itself is src/updates/check.ts; the steps for this installation
// come from src/updates/install.ts. The server never updates itself: the answer only says what to run on the host.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { checkForUpdates, type UpdateCheck } from '../../updates/check.ts'
import { detectInstall, upgradeSteps, type InstallInfo, type InstallMethod } from '../../updates/install.ts'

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
}

/** The check plus how to upgrade this installation (the target is the latest version, or the running one). `install`: tests. */
export async function updatesView(app: App, opts: { refresh?: boolean; install?: InstallInfo } = {}): Promise<UpdatesView> {
  const check = await checkForUpdates({ dataDir: app.config.dataDir, refresh: opts.refresh })
  const install = opts.install ?? detectInstall()
  const installer = install.local ? 'local' : install.installer ? 'server' : null
  return { ...check, install: { method: install.method, dir: install.dir, installer, hostCommand: install.hostCommand ?? null, steps: check.updateAvailable ? upgradeSteps(install, check.latest!, app.config) : [] } }
}

export function registerUpdates(http: Http, app: App, h: Helpers) {
  // Instance admins (TES-475: and `ops` instance tokens): the answer names the install directory and the database path.
  http.get('/v1/instance/updates', async (c) => {
    h.instanceOps(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await updatesView(app, { refresh: h.bool(c.req.query('refresh')) }))
  })
}

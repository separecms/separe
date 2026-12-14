// TES-775 (step 2): start_update, the agent path of "Update to x.y.z" (Server admin › Updates). It asks the opt-in
// updater (docs/self-hosting/updater.md) to update the server to a release from the official channel. Every call that is
// not a dry run waits for an instance admin's approval at the instance (Tool.hold), whatever the agent policy says;
// the approved call then runs as the agent. A dry run checks the release with the updater and says what would happen.
// Reading the progress: get_instance_status { part: "updates" } (updater.job with its log).
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool } from '../registry.ts'
import { SepareError } from '../../lib/errors.ts'
import { instancePermissions } from '../../auth/permissions.ts'
import { startUpdate } from '../../updates/updater.ts'

const noAdmin = () => new SepareError(403, 'forbidden', 'start_update needs an instance admin\'s agent credential', {
  details: { required: 'instance:admin' }, hint: 'Connect with a personal agent token or account connection of an instance admin (Account › Connections). Ops instance tokens only read: get_instance_status { part: "updates" }',
})

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  const admin = () => { const p = cred.instancePrincipal(); return p && instancePermissions(p).has('instance:admin') ? p : null }
  if (!admin() && !catalog) return []
  return [{
    name: 'start_update', toolset: 'instance', title: 'Update the server', group: 'instance', perm: 'admin',
    annotations: { title: 'Update the server', ...ANN.destructiveWrite, openWorldHint: true },
    hold: true,
    heldOutside: () => ({ scope: 'instance' }),
    description: 'Update this Separe server to a newer release through its updater (instance admins; Docker installs by the install script with install.sh --with updater). ' +
      'Read get_instance_status { part: "updates" } first: versions lists the releases (pick one; breaking changes and Upgrade notes are in GET /v1/instance/updates/notes?version=… through call_api), and updater says whether an updater is installed and reachable. ' +
      'dryRun: true asks the updater to check the release against the official channel (npm with provenance, the git tag, the installer\'s SHA-256) and returns the plan; nothing changes and no approval is needed. ' +
      'Without dryRun the call always waits for an instance admin\'s approval (Server admin › Approvals), whatever your policy; once approved, the updater backs up the databases, runs the installer, checks the new version with doctor and rolls back when it is not healthy. ' +
      'The server restarts during the update. Follow it with get_instance_status { part: "updates" } (updater.job.phase, outcome and log). Errors: updater_not_installed, updater_unreachable, update_not_newer, update_unknown_version, update_in_progress, update_rate_limited, release_not_found, release_unverified.',
    inputSchema: toolHelpers.obj({
      version: { type: 'string', description: 'The release to update to, such as 0.201.0 (one of get_instance_status { part: "updates" } versions[].version; newer than the running version)' },
      dryRun: { type: 'boolean', description: 'Only check the release with the updater and return the plan; nothing changes' },
    }, ['version']),
    explain: (a) => (typeof a?.version === 'string' ? {
      headline: `Update the server to Separe ${a.version}`,
      subject: { label: 'Server admin › Updates' },
      points: ['The updater checks the release, backs up the databases and runs the installer', 'The server restarts: editors see a notice and the Studio is unavailable for a few minutes', 'It rolls back to the previous version when the new one is not healthy'],
    } : undefined),
    run: async (a) => {
      const p = admin(); if (!p) throw noAdmin()
      return startUpdate(app, { version: a.version, dryRun: a.dryRun === true, actor: p, by: `${cred.label}${cred.client ? ` (${cred.client})` : ''}, an agent`, via: 'mcp' })
    },
  }]
})

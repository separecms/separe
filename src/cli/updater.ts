// TES-775 (step 2): `separe-server updater serve|status`, the opt-in updater (docs/self-hosting/updater.md). It runs as
// its own Compose service (docker-compose.updater.yml, added by install.sh --with updater), the only part of an install
// with rights over Docker and the host: the server only asks it, over a Unix socket and with a shared secret, to update
// to a version from the official channel. It never opens the database and loads none of the server's modules.
//   separe-server updater serve   [--socket <path>] [--state-dir <dir>] [--server-url <url>] [--runner docker|local] [--host-command <path>] [--socket-owner uid:gid]
//   separe-server updater status  [--socket <path>] [--json]
import { parseArgs } from '../../sdk/cli/args.ts'
import { printError, CliError } from '../../sdk/cli/tty.ts'
import { unknownSubcommand } from '../../sdk/cli/commands.ts'
import { env, processEnvironment } from '../config.ts'
import { VERSION } from '../version.ts'
import { helpText } from './help.ts'
import { MIN_SECRET_LENGTH, Updater } from '../updater/daemon.ts'
import { dockerRunner, HOST_COMMAND, localRunner } from '../updater/runner.ts'
import { updaterStatus } from '../updater/client.ts'

export const UPDATER_SUBCOMMANDS = ['serve', 'status']
const STATE_DIR = '/var/lib/separe-updater'
/** The server's service on the Compose network (healthz and the version it runs). */
const SERVER_URL = 'http://separe:4400'

export async function updaterCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>, pos: string[]
  try {
    ({ values: v, positionals: pos } = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: { socket: { type: 'string' }, 'state-dir': { type: 'string' }, 'server-url': { type: 'string' }, runner: { type: 'string' }, 'host-command': { type: 'string' }, 'socket-owner': { type: 'string' },
        json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    }))
  } catch (e) { printError(e); return 2 }
  const sub = pos[0]
  if (v.help || !sub) { console.log(helpText('updater')); return v.help ? 0 : 1 }
  if (!UPDATER_SUBCOMMANDS.includes(sub)) { const u = unknownSubcommand('updater', sub); printError(new CliError(u.message, u)); return 1 }
  const e = processEnvironment()
  const secret = env.secret('SEPARE_UPDATER_SECRET', e)
  const socket = typeof v.socket === 'string' ? v.socket : env.str('SEPARE_UPDATER_SOCKET', e)!
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    printError(new CliError(secret ? `SEPARE_UPDATER_SECRET is shorter than ${MIN_SECRET_LENGTH} characters` : 'SEPARE_UPDATER_SECRET is not set', {
      code: 'updater_misconfigured', hint: 'sudo separe-server upgrade --with updater writes it into the install\'s .env (docs/self-hosting/updater.md)' }), { json: !!v.json })
    return 1
  }

  if (sub === 'status') {
    try {
      const s = await updaterStatus({ socket, secret })
      if (v.json) { console.log(JSON.stringify(s, null, 2)); return 0 }
      const j = s.job
      console.log([`Updater ${s.updater} (${s.runner}) on ${socket}`, s.busy && j ? `Running: the update to ${j.version} (${j.phase})` : 'Idle',
        ...(j && !s.busy ? [`Last: ${j.version}: ${j.outcome}${j.message ? `, ${j.message}` : ''}`] : [])].join('\n'))
      return 0
    } catch (err) { printError(err, { json: !!v.json }); return 1 }
  }

  // serve
  const runnerKind = typeof v.runner === 'string' ? v.runner : 'docker'
  if (runnerKind !== 'docker' && runnerKind !== 'local') { printError(new CliError('--runner is docker or local', { code: 'bad_request', hint: 'docker (default): each step runs in a helper container on the host; local: the updater runs on the host itself (systemd)' })); return 2 }
  const command = typeof v['host-command'] === 'string' ? v['host-command'] : HOST_COMMAND
  const runner = runnerKind === 'local' ? localRunner(command) : dockerRunner({ command })
  // The server's container runs as 1000:1000 (SEPARE_RUN_AS in the image): the socket belongs to it, mode 0600.
  const owner = /^(\d+):(\d+)$/.exec(typeof v['socket-owner'] === 'string' ? v['socket-owner'] : '1000:1000')
  if (!owner) { printError(new CliError('--socket-owner is uid:gid, such as 1000:1000', { code: 'bad_request', hint: 'The user the server runs as: only it may use the socket' })); return 2 }
  const updater = new Updater({ secret, socket, stateDir: typeof v['state-dir'] === 'string' ? v['state-dir'] : STATE_DIR, runner,
    serverUrl: typeof v['server-url'] === 'string' ? v['server-url'] : SERVER_URL, version: VERSION,
    socketOwner: process.getuid?.() === 0 ? { uid: Number(owner[1]), gid: Number(owner[2]) } : null })
  await updater.listen()
  const stop = async () => { await updater.close(); process.exit(0) }
  process.once('SIGTERM', () => { void stop() })
  process.once('SIGINT', () => { void stop() })
  return await new Promise<number>(() => { /* serves until stopped */ })
}

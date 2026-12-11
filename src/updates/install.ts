// TES-355: how this server was installed, and the exact upgrade steps for that method (the Studio's Server admin › Updates,
// GET /v1/instance/updates and `separe-server upgrade` print them). The steps follow docs/self-hosting/deployment.md
// (Upgrading; Docker › Upgrading and rolling back). Only npm installs are upgraded by `separe-server upgrade` itself;
// a Docker image or a git checkout is never modified by the running code. TES-775: on a Docker server installed by the
// install script, the host command of the same name (`sudo separe-server upgrade`) runs the script on the host.
import { existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { env as vars, processEnvironment, type Config, type Environment } from '../config.ts'

export type InstallMethod = 'npm' | 'git' | 'docker' | 'unknown'
export interface InstallInfo {
  method: InstallMethod
  /** npm: the directory with package.json and node_modules/@separecms/server; git: the checkout; Docker by the install script: SEPARE_INSTALL_DIR (the folder on the host), else null. */
  dir: string | null
  /** The @separecms/server package (or checkout) the running code comes from. */
  packageRoot: string
  /** TES-450: Docker installed by the install script (it sets SEPARE_SERVER_IPS): upgrade by running the script again. */
  installer?: boolean
  /** TES-737: the install script installed it on a computer (it writes SEPARE_INSTALLER=local): no sudo, in ~/separe unless --dir chose another folder. */
  local?: boolean
  /** TES-775: the command the install script put on the host (SEPARE_HOST_COMMAND, a server install): `sudo <it> upgrade` runs the script for the install. */
  hostCommand?: string
}

/** The repository or package root of the running code (src/updates → ../..). */
export const PACKAGE_ROOT = resolve(import.meta.dirname, '../..')

export const inContainer = (exists: (p: string) => boolean = existsSync) => exists('/.dockerenv') || exists('/run/.containerenv')

/** Detect the install method of the code at `packageRoot` (default: the running code). */
export function detectInstall(opts: { packageRoot?: string; exists?: (p: string) => boolean; env?: Environment } = {}): InstallInfo {
  const exists = opts.exists ?? existsSync
  const packageRoot = opts.packageRoot ?? PACKAGE_ROOT
  if (inContainer(exists)) {
    const e = opts.env ?? processEnvironment()
    const local = vars.str('SEPARE_INSTALLER', e) === 'local'
    const installer = local || vars.list('SEPARE_SERVER_IPS', e).length > 0
    // TES-750: the container does not see the host's folders; the install script writes its folder into .env.
    const hostDir = vars.str('SEPARE_INSTALL_DIR', e)?.trim()
    const dir = installer && hostDir && hostDir.startsWith('/') && !/[\r\n]/.test(hostDir) ? hostDir.replace(/(.)\/+$/, '$1') : null
    // TES-775: a command name only (the script writes separe-server); anything else is ignored, never shown.
    const host = vars.str('SEPARE_HOST_COMMAND', e)?.trim()
    const hostCommand = installer && !local && host && /^[a-z][a-z0-9._-]{0,63}$/.test(host) ? host : undefined
    return { method: 'docker', dir, packageRoot, installer, ...(local ? { local } : {}), ...(hostCommand ? { hostCommand } : {}) }
  }
  const marker = `${sep}node_modules${sep}@separecms${sep}server`
  const i = packageRoot.lastIndexOf(marker)
  if (i > 0 && packageRoot.endsWith(marker)) return { method: 'npm', dir: packageRoot.slice(0, i), packageRoot }
  if (exists(join(packageRoot, '.git'))) return { method: 'git', dir: packageRoot, packageRoot }
  return { method: 'unknown', dir: null, packageRoot }
}

const shellQuote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

/** A command that makes a consistent copy of the database before an upgrade (the deployment guide's backup step). */
export function backupCommand(config: Pick<Config, 'dataDir' | 'databaseUrl'>, version: string): string {
  if (config.databaseUrl) return `pg_dump --format=custom --file=separe-before-${version}.dump "$SEPARE_DATABASE_URL"`
  const db = join(config.dataDir, 'separe.db')
  return `sqlite3 ${shellQuote(db)} ".backup '${db.replace(/'/g, '')}.before-${version}'"`
}

type ScriptInstall = Pick<InstallInfo, 'method' | 'dir' | 'installer' | 'local' | 'hostCommand'>

/**
 * TES-775: the command that runs `args` for an install by the install script, on the host. With the host command
 * (SEPARE_HOST_COMMAND): `sudo separe-server upgrade --version v1.2.3`, `sudo separe-server doctor`. Without it, the
 * fallback: the script again for `upgrade …` (curl, with --dir when the folder is known), `docker compose exec` in the
 * folder for any other command. Null for an install the script did not make. The one place that builds these lines:
 * Server admin › Updates, GET /v1/instance/updates, doctor's version check and `separe-server upgrade` use it (the
 * script's own end screen builds the same in bash: installer_command in scripts/install.sh).
 */
export function hostCommandLine(install: ScriptInstall, args: string): string | null {
  if (install.method !== 'docker' || !install.installer) return null
  const sudo = install.local ? '' : 'sudo '
  if (install.hostCommand && !install.local) return `sudo ${install.hostCommand} ${args}`
  const upgrade = /^upgrade(?: (.*))?$/.exec(args)
  // TES-750: the container knows the folder on the host only from SEPARE_INSTALL_DIR (--dir may have put it anywhere): else a placeholder, never a guess.
  if (upgrade) return `curl -fsSL https://separe.dev/install.sh | ${sudo}bash -s -- ${[upgrade[1], install.dir ? `--dir ${shellQuote(install.dir)}` : ''].filter(Boolean).join(' ')}`.trimEnd()
  return `cd ${install.dir ? shellQuote(install.dir) : '<your install folder>'} && ${sudo}docker compose exec separe separe-server ${args}`
}

/**
 * The hint of doctor's version check (and so of Server admin › Health) when a newer release exists: the steps as `code`
 * spans, so the check's `commands` carry each one to copy (TES-775).
 */
export function upgradeHint(install: ScriptInstall, version: string, notesUrl: string | null, config: Pick<Config, 'dataDir' | 'databaseUrl'>): string {
  const notes = notesUrl ? ` (notes: ${notesUrl})` : ''
  if (install.method === 'npm') return `\`npx separe-server upgrade --dry-run\`, then \`npx separe-server upgrade\`${notes}`
  return `${upgradeSteps(install, version, config).map((s) => `\`${s}\``).join(', then ')}${notes}`
}

/**
 * The upgrade steps for this installation, one shell command per line. `version` is the target. npm installs use
 * `separe-server upgrade`, which makes the backup, installs, verifies and keeps what --rollback needs.
 */
export function upgradeSteps(install: ScriptInstall, version: string, config: Pick<Config, 'dataDir' | 'databaseUrl'>): string[] {
  const v = version.replace(/^v/, '')
  const cd = install.dir ? [`cd ${shellQuote(install.dir)}`] : []
  // The install script backs up, keeps the previous image and rolls back on a failure (docs/self-hosting/install-script.md#upgrade).
  const upgrade = hostCommandLine(install, `upgrade --version v${v}`)
  if (upgrade) return [upgrade, hostCommandLine(install, 'doctor')!]
  switch (install.method) {
    case 'npm':
      return [...cd, `npx separe-server upgrade --to ${v} --dry-run`, `npx separe-server upgrade --to ${v}`, 'sudo systemctl restart separe']
    case 'git':
      return [...cd, backupCommand(config, v), 'git fetch --tags', `git checkout v${v}`, 'npm ci --omit=dev', 'npm run build:admin', 'sudo systemctl restart separe']
    case 'docker':
      return [
        'docker tag separe:local separe:previous',
        'docker compose stop separe',
        'docker compose run --rm --no-deps -T --entrypoint tar separe czf - -C /data . > separe-data-before-upgrade.tar.gz',
        `git fetch --tags && git checkout v${v}`,
        'docker compose --profile tls up -d --build',
        'docker compose logs -f separe',
      ]
    default:
      return [backupCommand(config, v), `npm install @separecms/server@${v}`, 'sudo systemctl restart separe']
  }
}

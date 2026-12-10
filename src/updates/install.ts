// TES-355: how this server was installed, and the exact upgrade steps for that method (the Studio's Server admin › Updates,
// GET /v1/instance/updates and `separe-server upgrade` print them). The steps follow docs/self-hosting/deployment.md
// (Upgrading; Docker › Upgrading and rolling back). Only npm installs are upgraded by `separe-server upgrade` itself;
// a Docker image or a git checkout is never modified by the running code.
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
    return { method: 'docker', dir, packageRoot, installer, ...(local ? { local } : {}) }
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

/**
 * The upgrade steps for this installation, one shell command per line. `version` is the target. npm installs use
 * `separe-server upgrade`, which makes the backup, installs, verifies and keeps what --rollback needs.
 */
export function upgradeSteps(install: Pick<InstallInfo, 'method' | 'dir' | 'installer' | 'local'>, version: string, config: Pick<Config, 'dataDir' | 'databaseUrl'>): string[] {
  const v = version.replace(/^v/, '')
  const cd = install.dir ? [`cd ${shellQuote(install.dir)}`] : []
  // The install script backs up, keeps the previous image and rolls back on a failure (docs/self-hosting/install-script.md#upgrade).
  // TES-750: the container knows the folder on the host only from SEPARE_INSTALL_DIR (--dir may have put it anywhere): else a placeholder, never a guess.
  if (install.method === 'docker' && install.local) return [`curl -fsSL https://separe.dev/install.sh | bash -s -- --version v${v}`, `cd ${install.dir ? shellQuote(install.dir) : '<your install folder>'} && docker compose exec separe separe-server doctor`]
  // TES-742: a server install's folder is unknown too (--dir moves it from /opt/separe).
  if (install.method === 'docker' && install.installer) return [`curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v${v}`, `cd ${install.dir ? shellQuote(install.dir) : '<your install folder>'} && sudo docker compose exec separe separe-server doctor`]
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

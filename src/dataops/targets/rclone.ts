// rclone: the one engine behind the rclone, sftp and ftp targets. Separe only invokes the binary with
// argument arrays. An "rclone" target names a remote configured with `rclone config` on the server; the typed kinds
// (remotes.ts) build an on-the-fly remote from environment variables for each call instead: no config file is
// written, and credentials never appear on the command line or in logs.
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, renameSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { redactCredentials, run, type RunResult } from './exec.ts'
import { SepareError } from '../../lib/errors.ts'
import { checkKey, roundTripTest, TargetError, type BackupTarget, type ListItem, type PutSource, type TestResult } from './types.ts'

export interface RcloneConfig {
  /** "remote:path", e.g. "gdrive:backups/separe" */
  remote: string
  configFile?: string
  binary?: string
}

/** What a typed target adds to every call: an on-the-fly remote in the environment and its own error label. */
export interface RcloneSession {
  /** RCLONE_CONFIG_<NAME>_* variables (secrets obscured as rclone expects). */
  env: Record<string, string>
  /** Extra global flags (e.g. none today; kept for backend tweaks). */
  args?: string[]
  cleanup?: () => void
}

const REMOTE_RE = /^[A-Za-z0-9_][A-Za-z0-9_. -]*:[A-Za-z0-9._/ ~-]*$/

/** The rclone release the Docker image ships (Dockerfile ARG RCLONE_VERSION); older ones work for the rclone kind. */
export const RCLONE_IMAGE_VERSION = '1.75.2'

let versionCache: Promise<string | null> | null = null
/** "1.75.2", or null when rclone is not installed. Cached per process. */
export function rcloneVersion(binary = 'rclone'): Promise<string | null> {
  if (binary !== 'rclone') return run(binary, ['version'], { timeoutMs: 15_000 }).then((r) => parseVersion(r.stdout.toString()), () => null)
  versionCache ??= run('rclone', ['version'], { timeoutMs: 15_000 }).then((r) => parseVersion(r.stdout.toString()), () => null)
  return versionCache
}
const parseVersion = (s: string) => /rclone v?(\d+\.\d+(?:\.\d+)?)/.exec(s)?.[1] ?? null
/** Tests reset the cache after changing PATH. */
export function resetRcloneVersionCache() { versionCache = null }

export const rcloneMissing = () => new SepareError(503, 'rclone_missing', 'rclone is not installed on the server', {
  hint: 'The Separe Docker image includes rclone. On other installs, install it from https://rclone.org/install/ (or your package manager) and make sure it is on the PATH of the Separe process; `separe-server doctor` checks it',
})

// ------------------------------------------------------------------ errors with a name and a next step
interface Failure { re: RegExp; code: string; message: string; hint: string }
const FAILURES: Failure[] = [
  { re: /host key mismatch|knownhosts: key mismatch|key is unknown/i, code: 'host_key_mismatch', message: 'The server presented a different host key than the pinned one',
    hint: 'If the server was reinstalled or its key was rotated, clear the host key, run Test and confirm the new fingerprint with your provider. Otherwise someone may be intercepting the connection: do not continue' },
  { re: /unable to authenticate|unexpected message type 51|\b530\b|login incorrect|401 unauthorized|logon is invalid|logon failure|authentication failed|auth.*fail/i, code: 'target_auth_failed', message: 'The server refused the user name or password (or key)',
    hint: 'Check the user name and the password or private key. Hetzner Storage Box: the user is uXXXXX (or uXXXXX-subN) and SSH/SFTP has to be enabled for it' },
  { re: /connection refused/i, code: 'target_connection_refused', message: 'The server refused the connection',
    hint: 'Check the host and the port (SFTP 22, Hetzner Storage Box 23; FTP 21, implicit FTPS 990) and that the service is running and reachable from this server' },
  { re: /no such host|server misbehaving|name resolution/i, code: 'target_host_not_found', message: 'The host name does not resolve', hint: 'Check the spelling of the host (e.g. u12345.your-storagebox.de) and the DNS of this server' },
  { re: /i\/o timeout|deadline exceeded|no route to host|network is unreachable|timed out|timeout/i, code: 'target_timeout', message: 'The server did not answer in time',
    hint: 'A firewall may block the port, or the host is down. Check that this server can reach the host on that port' },
  { re: /must use encryption|TLS required|SSL required|policy requires SSL/i, code: 'target_tls_error', message: 'The server only accepts encrypted (TLS) connections',
    hint: 'Choose explicit TLS (FTPS on port 21) or implicit TLS (port 990) instead of plain FTP' },
  { re: /x509|certificate|tls: |handshake failure/i, code: 'target_tls_error', message: 'The TLS connection failed (certificate or protocol)',
    hint: 'Check the TLS mode (explicit FTPS on port 21, implicit on 990). A self-signed certificate (NAS) needs "Accept a self-signed certificate"' },
  // An rclone target with an SMB remote (the SMB recipe in docs/reference/backup-targets.md).
  { re: /share name cannot be found|bad network name|network name not found/i, code: 'target_share_not_found', message: 'The SMB share does not exist', hint: 'Check the share name in the rclone remote (remote:share/folder; the share is the top-level shared folder, e.g. "backups")' },
  { re: /permission denied|403 forbidden|access is denied|access_denied|\b550\b|\b553\b|read-only file system/i, code: 'target_permission_denied', message: 'The server refused access to the path',
    hint: 'Check that the user may write to the path. Use a path inside the user\'s home (Hetzner Storage Box: e.g. "backups/separe")' },
]

/**
 * Turns rclone's stderr into a named error with a hint. The credentials of the typed kinds are in the environment, but
 * rclone repeats the address of a remote as it is configured, with a user name and password in it: they are hidden.
 */
export function rcloneFailure(kind: string, op: string, stderr: string): SepareError {
  const t = tail(redactCredentials(stderr))
  const f = FAILURES.find((x) => x.re.test(stderr))
  if (f) return new SepareError(502, f.code, `${kind}: ${f.message} (${op}: ${t})`, { hint: f.hint, details: { kind, op } })
  return new TargetError(kind, `${op} failed: ${t}`)
}

export class RcloneTarget implements BackupTarget {
  readonly kind: string = 'rclone'
  readonly listable = true
  c: RcloneConfig
  /** Fewer retries during a connection test: a wrong password should fail in seconds, not minutes. */
  quick = false
  constructor(c: RcloneConfig) {
    if (!c.remote || !REMOTE_RE.test(c.remote) || c.remote.split('/').includes('..')) throw new TargetError('rclone', 'remote must look like "name:path" (configure it with `rclone config`)')
    if (c.binary && !/^[A-Za-z0-9._/+-]+$/.test(c.binary)) throw new TargetError('rclone', 'binary is not a valid executable path')
    this.c = { ...c, remote: c.remote.replace(/\/+$/, '') }
  }

  base(): string[] { return this.c.configFile ? ['--config', this.c.configFile] : [] }
  path(key: string) { const r = this.c.remote; return `${r}${r.endsWith(':') ? '' : '/'}${checkKey(key)}` }
  /** Global flags (--config) must precede the subcommand's `--` separator. */
  args(...a: string[]) { return [...this.base(), ...(this.quick ? ['--retries', '1', '--low-level-retries', '1', '--contimeout', '15s'] : []), ...a] }

  /** Typed targets override this to add their on-the-fly remote (and check the host first). */
  async session(): Promise<RcloneSession | null> { return null }

  async #run(args: string[]): Promise<RunResult> {
    const s = await this.session()
    try {
      if (!s) return await run(this.c.binary ?? 'rclone', args, { timeoutMs: 3_600_000 })
      return await run(this.c.binary ?? 'rclone', [...(s.args ?? []), ...args], { timeoutMs: 3_600_000, env: s.env })
    } catch (e) {
      if (/not installed or not on PATH/.test((e as Error).message)) throw rcloneMissing()
      throw e
    } finally { s?.cleanup?.() }
  }

  async put(key: string, src: PutSource) {
    let dir: string | undefined
    let local: string
    if (src instanceof Uint8Array) { dir = mkdtempSync(join(tmpdir(), 'separe-rclone-')); local = join(dir, 'upload'); writeFileSync(local, src) } else local = src.file
    try {
      const r = await this.#run(this.args('copyto', '--', local, this.path(key)))
      if (r.code !== 0) throw rcloneFailure(this.kind, 'copyto', r.stderr)
    } finally { if (dir) rmSync(dir, { recursive: true, force: true }) }
  }

  async getFile(key: string, dest: string) {
    mkdirSync(dirname(dest), { recursive: true })
    const tmp = `${dest}.part`
    const r = await this.#run(this.args('copyto', '--', this.path(key), tmp))
    if (r.code !== 0) {
      rmSync(tmp, { force: true })
      if (notFound(r.code, r.stderr)) return false
      throw rcloneFailure(this.kind, 'copyto', r.stderr)
    }
    if (!existsSync(tmp)) return false // rclone copyto of a missing source can exit 0 without writing
    renameSync(tmp, dest)
    return true
  }

  async get(key: string) {
    const d = mkdtempSync(join(tmpdir(), 'separe-rclone-'))
    try { const f = join(d, 'x'); return (await this.getFile(key, f)) ? new Uint8Array(readFileSync(f)) : null } finally { rmSync(d, { recursive: true, force: true }) }
  }

  async list(prefix: string): Promise<ListItem[]> {
    const dir = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : ''
    const target = dir ? this.path(dir) : this.c.remote
    const r = await this.#run(this.args('lsf', '-R', '--files-only', '--format', 'sp', '--separator', ';', '--', target))
    if (r.code !== 0) {
      if (notFound(r.code, r.stderr)) return []
      throw rcloneFailure(this.kind, 'lsf', r.stderr)
    }
    return r.stdout.toString('utf8').split('\n').filter(Boolean).map((line) => {
      const i = line.indexOf(';')
      const rel = line.slice(i + 1)
      return { key: dir ? `${dir}/${rel}` : rel, size: Number(line.slice(0, i)) }
    }).filter((x) => x.key.startsWith(prefix) && !x.key.endsWith('.part'))
  }

  async delete(key: string) {
    const r = await this.#run(this.args('deletefile', '--', this.path(key)))
    if (r.code !== 0 && !notFound(r.code, r.stderr)) throw rcloneFailure(this.kind, 'deletefile', r.stderr)
  }

  async exists(key: string) {
    const r = await this.#run(this.args('lsf', '--', this.path(key)))
    if (r.code !== 0) { if (notFound(r.code, r.stderr)) return false; throw rcloneFailure(this.kind, 'lsf', r.stderr) }
    return r.stdout.toString('utf8').trim().length > 0
  }

  /** Write, read, list and delete a probe object; failures carry the named error code and its hint. */
  async test(): Promise<TestResult> {
    this.quick = true
    try { return await roundTripTest(this) } finally { this.quick = false }
  }
}

// rclone exit codes: 3 = directory not found, 4 = file not found.
const notFound = (code: number, stderr: string) => code === 3 || code === 4 || /not found|doesn't exist|no such file/i.test(stderr) && !/share name|network name|no such host/i.test(stderr)
const tail = (s: string) => s.trim().split('\n').slice(-2).join(' | ') || '(no output)'

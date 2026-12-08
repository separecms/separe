// TES-442: the typed network targets (SFTP, FTP/FTPS). Each builds an on-the-fly rclone remote named
// "separe" from RCLONE_CONFIG_SEPARE_* environment variables for every call: no config file, no credentials on the
// command line (argv is visible to every user of the host; a process environment only to its owner and root), and
// passwords obscured the way rclone expects (obscure() below; obscuring is an encoding, not encryption: the
// protection is that the value never leaves this process's environment). The host's own RCLONE_* variables and its
// ssh-agent are not inherited, so a typed target only ever uses what its form says.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { processEnvironment } from '../../config.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isIP } from 'node:net'
import { createCipheriv, randomBytes } from 'node:crypto'
import { SepareError } from '../../lib/errors.ts'
import { assertPublicUrl, guardedLookup, isPrivateAddress } from '../../lib/outbound.ts'
import { RcloneTarget, type RcloneSession } from './rclone.ts'
import { failedTest, roundTripTest, type TestResult } from './types.ts'
import { findHostKey, hostKeySetting, scanHostKey, HostKeyScanError, type HostKey } from './ssh-hostkey.ts'

export const TYPED_KINDS = ['sftp', 'ftp'] as const
export type TypedKind = (typeof TYPED_KINDS)[number]
export const isTypedKind = (k: string): k is TypedKind => (TYPED_KINDS as readonly string[]).includes(k)

/** rclone's `obscure`: AES-256-CTR with rclone's published key and a random IV, base64url. Reversible by design. */
const OBSCURE_KEY = Buffer.from('9c935b48730a554d6bfd7c63c886a92bd390198eb8128afbf4de162b8b95f638', 'hex')
export function obscure(plain: string): string {
  const iv = randomBytes(16)
  const c = createCipheriv('aes-256-ctr', OBSCURE_KEY, iv)
  return Buffer.concat([iv, c.update(plain, 'utf8'), c.final()]).toString('base64url')
}

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\])$/
const USER_RE = /^[^\s:;,"'`\\]{1,128}$/
const PATH_RE = /^[A-Za-z0-9._/ ~@+-]*$/
export const DEFAULT_PORTS: Record<string, number> = { sftp: 22, ftp: 21, ftps: 990 }

const bad = (msg: string, hint?: string) => new SepareError(400, 'bad_request', msg, hint ? { hint } : {})

/** Normalized remote folder: no "..", no leading "~/" (rclone paths are relative to the login directory already). */
export function remoteFolder(kind: string, path: unknown): string {
  const p = typeof path === 'string' ? path.trim() : ''
  if (!PATH_RE.test(p) || p.split('/').includes('..')) throw bad(`path may only contain letters, digits, spaces and . _ - / ~ @ + (no "..")`)
  if (p.includes('~') && !/^~(\/|$)/.test(p)) throw bad('"~" is only allowed at the start of path')
  let out = p.replace(/^~\/?/, '').replace(/\/+$/, '')
  if (kind !== 'sftp') out = out.replace(/^\/+/, '') // FTP paths are relative to the login root
  return out
}

/** The host:port a typed target connects to (for the private-address guard and the host key). */
export function endpoint(kind: TypedKind, c: Record<string, unknown>): { host: string; port: number } {
  const def = kind === 'ftp' && c.tls === 'implicit' ? DEFAULT_PORTS.ftps : DEFAULT_PORTS[kind]
  return { host: String(c.host), port: Number(c.port ?? def) || def }
}

/**
 * Validates a typed target's configuration. `plain` holds the secrets as the client sent them in this request (before
 * sealing), so key formats can be checked; `hasSecret` tells whether a secret is stored or sent.
 */
export function checkTypedConfig(kind: TypedKind, c: Record<string, unknown>, plain: Record<string, unknown>, hasSecret: (k: string) => boolean) {
  const host = String(c.host ?? '')
  if (!HOST_RE.test(host)) throw bad(`Invalid host ${JSON.stringify(host)}`, 'A host name (u12345.your-storagebox.de, nas.local) or an IP address; IPv6 in brackets ([2001:db8::1])')
  if (c.port !== undefined && (!Number.isInteger(c.port) || (c.port as number) < 1 || (c.port as number) > 65535)) throw bad('port must be 1–65535')
  if (c.user !== undefined && !USER_RE.test(String(c.user))) throw bad('user may not contain spaces, quotes, ":", ";" or ","')
  remoteFolder(kind, c.path)
  if (kind === 'sftp') {
    const auth = c.auth ?? 'password'
    if (auth === 'password' && !hasSecret('password')) throw bad('Password (password) is required for password authentication', 'Or switch auth to "key" and paste a private key')
    if (auth === 'key' && !hasSecret('privateKey') && !c.keyFile) throw bad('Private key (privateKey) is required for key authentication', 'Paste the private key (the whole file, from -----BEGIN to -----END). Its public key goes into the server\'s authorized_keys (Hetzner Storage Box: .ssh/authorized_keys)')
    if (typeof plain.privateKey === 'string' && plain.privateKey) checkPrivateKey(plain.privateKey, typeof plain.keyPassphrase === 'string' && !!plain.keyPassphrase)
    if (c.keyFile !== undefined && !/^[A-Za-z0-9._/~@+-]+$/.test(String(c.keyFile))) throw bad('keyFile must be a file path without spaces')
    if (c.hostKey !== undefined && !hostKeySetting(c.hostKey)) throw bad('hostKey must be the server\'s public key ("ssh-ed25519 AAAA…", as ssh-keyscan prints it) or its fingerprint ("SHA256:…")', 'Leave it empty and run Test: Separe shows the fingerprint the server presents so you can confirm it')
  } else if (!hasSecret('password')) {
    throw bad('Password (password) is required')
  }
}

/** rclone reads PEM keys (PKCS#1, PKCS#8, SEC1) and unencrypted OpenSSH keys; encrypted OpenSSH-format keys it cannot. */
export function checkPrivateKey(pem: string, hasPassphrase: boolean) {
  const t = pem.trim()
  const m = /^-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----\s+([\s\S]+?)\s+-----END \1-----$/.exec(t)
  if (!m) throw new SepareError(400, 'ssh_key_invalid', 'privateKey is not a private key in PEM or OpenSSH format', { hint: 'Paste the whole private key file, from -----BEGIN … PRIVATE KEY----- to -----END … PRIVATE KEY----- (not the .pub file)' })
  if (m[1] === 'OPENSSH PRIVATE KEY') {
    const blob = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
    const magic = 'openssh-key-v1\0'
    if (blob.subarray(0, magic.length).toString('latin1') === magic) {
      const n = blob.readUInt32BE(magic.length)
      const cipher = blob.subarray(magic.length + 4, magic.length + 4 + n).toString('latin1')
      if (cipher !== 'none') throw new SepareError(400, 'ssh_key_unsupported', 'This private key is encrypted in the OpenSSH format, which rclone cannot read', {
        hint: 'Use a key without a passphrase made for backups (Separe stores it encrypted with SEPARE_SECRET_KEY): ssh-keygen -t ed25519 -N "" -f separe-backup. Or convert an RSA/ECDSA key to PEM: ssh-keygen -p -m PEM -f <key>',
      })
    }
  } else if (/ENCRYPTED/.test(m[1]) || /Proc-Type: 4,ENCRYPTED/.test(m[2])) {
    if (!hasPassphrase) throw new SepareError(400, 'ssh_key_unsupported', 'This private key is encrypted: enter its passphrase too', { hint: 'Fill in "Key passphrase", or use a key without a passphrase' })
  }
}

export interface TypedOptions {
  /** May the target reach private, loopback and link-local addresses? (project targets: SEPARE_ALLOW_PRIVATE_NETWORK) */
  allowPrivate: boolean
  binary?: string
}

/** A typed target: an rclone target whose remote comes from its fields. */
export class TypedRcloneTarget extends RcloneTarget {
  override readonly kind: TypedKind
  cfg: Record<string, unknown>
  #secret: (k: string) => string | undefined
  #opts: TypedOptions
  #ready: Promise<HostKey | null> | null = null

  constructor(kind: TypedKind, cfg: Record<string, unknown>, secret: (k: string) => string | undefined, opts: TypedOptions) {
    const folder = remoteFolder(kind, cfg.path)
    super({ remote: `separe:${folder}`, binary: opts.binary })
    this.kind = kind
    this.cfg = cfg
    this.#secret = secret
    this.#opts = opts
  }

  get endpoint() { return endpoint(this.kind, this.cfg) }

  /** The private-address guard (resolved now; rclone resolves again a moment later) and, for SFTP, the host key. */
  prepare(): Promise<HostKey | null> {
    this.#ready ??= (async () => {
      const { host, port } = this.endpoint
      if (!this.#opts.allowPrivate) await assertPublicHost(host)
      if (this.kind !== 'sftp') return null
      const setting = hostKeySetting(this.cfg.hostKey)
      const lookup = this.#opts.allowPrivate ? undefined : guardedLookup
      if (setting && 'key' in setting) return setting.key
      try {
        if (setting && 'fingerprint' in setting) {
          const k = await findHostKey(bare(host), port, setting.fingerprint, { lookup })
          if (!k) throw new SepareError(502, 'host_key_mismatch', `${host}:${port} has no host key with the fingerprint ${setting.fingerprint}`, {
            hint: 'Check the fingerprint (your provider lists it; ssh-keygen -lf shows it for a key). If the server key changed legitimately, clear the host key and run Test to confirm the new one', details: { host, port },
          })
          return k
        }
        const k = await scanHostKey(bare(host), port, { lookup })
        throw hostKeyUnconfirmed(host, port, k)
      } catch (e) {
        if (e instanceof HostKeyScanError) throw scanFailure(host, port, e)
        throw e
      }
    })()
    this.#ready.catch(() => { this.#ready = null }) // retry on the next call
    return this.#ready
  }

  override async session(): Promise<RcloneSession> {
    const hostKey = await this.prepare()
    const c = this.cfg
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(processEnvironment())) if (v !== undefined && !k.startsWith('RCLONE_') && k !== 'SSH_AUTH_SOCK') env[k] = v
    const set = (k: string, v: string | number | boolean | undefined) => { if (v !== undefined && v !== '') env[`RCLONE_CONFIG_SEPARE_${k}`] = String(v) }
    const pass = this.#secret('password')
    const { host, port } = this.endpoint
    let cleanup: (() => void) | undefined
    set('TYPE', this.kind)
    set('HOST', bare(host)); set('PORT', port)
    set('USER', c.user as string | undefined)
    if (pass) set('PASS', obscure(pass))
    if (this.kind === 'ftp') {
      const tls = c.tls ?? 'explicit'
      if (tls === 'implicit') set('TLS', true)
      if (tls === 'explicit') set('EXPLICIT_TLS', true)
      if (c.selfSigned) set('NO_CHECK_CERTIFICATE', true)
    }
    if (this.kind === 'sftp') {
      set('KEY_USE_AGENT', false)
      set('ASK_PASSWORD', false)
      if ((c.auth ?? 'password') === 'key') {
        delete env.RCLONE_CONFIG_SEPARE_PASS // key auth only, even when a password is still stored
        const pem = this.#secret('privateKey')
        if (pem) set('KEY_PEM', pem.trim().replace(/\r?\n/g, '\\n'))
        else if (c.keyFile) set('KEY_FILE', String(c.keyFile))
        const kp = this.#secret('keyPassphrase')
        if (kp) set('KEY_FILE_PASS', obscure(kp))
      }
      // The pinned key in a known_hosts file of its own (public data): rclone verifies the server's signature with it.
      const dir = mkdtempSync(join(tmpdir(), 'separe-sftp-'))
      const file = join(dir, 'known_hosts')
      writeFileSync(file, `${port === 22 ? bare(host) : `[${bare(host)}]:${port}`} ${hostKey!.type} ${hostKey!.key}\n`, { mode: 0o600 })
      set('KNOWN_HOSTS_FILE', file)
      // Ask for that key type only: rclone would otherwise negotiate the server's preferred type (often RSA) and
      // report a mismatch against a pinned Ed25519 key.
      set('HOST_KEY_ALGORITHMS', hostKey!.type === 'ssh-rsa' ? 'rsa-sha2-512 rsa-sha2-256 ssh-rsa' : hostKey!.type)
      cleanup = () => rmSync(dir, { recursive: true, force: true })
    }
    return { env, args: ['--config', '/dev/null'], cleanup }
  }

  override async test(): Promise<TestResult> {
    const t0 = performance.now()
    try { await this.prepare() } catch (e) { return failedTest(e, Math.round(performance.now() - t0)) }
    this.quick = true
    try { return await roundTripTest(this) } finally { this.quick = false }
  }
}

const bare = (host: string) => host.replace(/^\[|\]$/g, '')

/** Refuses private, loopback and link-local hosts (literal or resolved). */
export async function assertPublicHost(host: string) {
  const h = bare(host)
  if (isIP(h) && isPrivateAddress(h)) throw privateHost(host)
  try { await assertPublicUrl(`http://${isIP(h) === 6 ? `[${h}]` : h}/`) } catch (e) {
    if ((e as SepareError).code === 'private_address') throw privateHost(host)
    throw e
  }
}
/** Save-time check without DNS: literal private addresses and localhost names. */
export function literalPrivateHost(host: string): boolean {
  const h = bare(host).toLowerCase()
  return (isIP(h) !== 0 && isPrivateAddress(h)) || h === 'localhost' || h.endsWith('.localhost')
}
export const privateHost = (host: string) => new SepareError(400, 'private_address', `${host} is a private, loopback or link-local address`, {
  hint: 'Project backup targets only reach public hosts. A NAS on the local network: ask the instance admin to add it to the server backups (Server admin › Services › Backups), or to set SEPARE_ALLOW_PRIVATE_NETWORK=1 on a self-hosted server',
})

function hostKeyUnconfirmed(host: string, port: number, k: HostKey) {
  const alg = k.type.replace(/^ssh-|^ecdsa-sha2-/, '').toUpperCase()
  return new SepareError(409, 'host_key_unconfirmed', `Confirm the host key of ${host}:${port}: ${alg} ${k.fingerprint}`, {
    hint: 'Compare this fingerprint with the one your provider publishes (Hetzner: docs.hetzner.com, Storage Box › SSH host keys; your own server: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub). If it matches, save it as the target\'s hostKey (the Studio\'s Trust button does this) and test again',
    details: { host, port, keyType: k.type, fingerprint: k.fingerprint, hostKey: `${k.type} ${k.key}` },
  })
}

function scanFailure(host: string, port: number, e: HostKeyScanError): SepareError {
  const map: Record<string, [string, string]> = {
    connection_refused: ['target_connection_refused', 'Check the host and the SSH port (22; Hetzner Storage Box: 23) and that SSH is enabled'],
    connection_timeout: ['target_timeout', 'A firewall may block the port, or the host is down'],
    host_not_found: ['target_host_not_found', 'Check the spelling of the host, e.g. u12345.your-storagebox.de'],
    private_address: ['private_address', privateHost(host).hint!],
    not_ssh: ['target_connection_failed', `Nothing speaks SSH on port ${port}: check the port`],
  }
  const [code, hint] = map[e.code] ?? ['target_connection_failed', 'Check the host and the port']
  return new SepareError(502, code, `sftp: ${e.message}`, { hint, details: { host, port } })
}

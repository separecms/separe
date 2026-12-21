// Target registry: the one implementation of every backup target kind, used by project snapshots (src/dataops) and
// server backups (src/backups) alike. Per kind: its configuration schema (rendered by the Studio's one target dialog,
// read by agents), where it may be used (scopes), who may configure it (operatorOnly, network), validation, secret
// sealing and the construction of BackupTarget instances from stored records.
import { isAbsolute, resolve, relative, dirname, basename, join, sep } from 'node:path'
import { env } from '../../config.ts'
import { readFileSync, realpathSync } from 'node:fs'
import { SepareError } from '../../lib/errors.ts'
import { openSecret, sealSecret, describeSecret, secretKeyMaterial, missingKey } from '../../lib/secrets.ts'
import { encryptObject, decryptObject } from '../crypto.ts'
import { LocalTarget } from './local.ts'
import { S3Target } from './s3.ts'
import { RcloneTarget } from './rclone.ts'
import { SepareTarget } from './separe.ts'
import { TypedRcloneTarget, checkTypedConfig, isTypedKind, literalPrivateHost, privateHost, endpoint } from './remotes.ts'
import type { FetchFn } from './http-util.ts'
import { checkKey, writeFileAtomic, type BackupTarget, type PutSource } from './types.ts'

export type { BackupTarget } from './types.ts'
export { SepareTarget } from './separe.ts'

/**
 * One field of a target form. The Studio renders the form from these specs (admin/src/components/backups/TargetDialog.tsx);
 * agents read them from GET …/backup/kinds and GET /v1/instance/backups. `showIf`: shown (and `required`) only while
 * another field has one of the values; `warn`: a warning for some values; `operatorOnly`: instance admins only.
 */
export interface FieldSpec {
  name: string; label: string; type: 'string' | 'number' | 'boolean' | 'select' | 'text'; secret?: boolean; required?: boolean; placeholder?: string; help?: string
  options?: string[]; optionLabels?: Record<string, string>; default?: string | number | boolean
  showIf?: { field: string; in: string[] }; warn?: { in: string[]; message: string }; operatorOnly?: boolean
}
/** Where a kind can be used: project snapshots, an organization's backup policy (TES-925) or server backups. */
export type TargetScope = 'project' | 'organization' | 'server'
export interface KindSpec {
  kind: string; label: string; description: string; fields: FieldSpec[]
  scopes: TargetScope[]
  /** Reaches the host itself (its directories, its rclone remotes): instance admins only (TES-213). */
  operatorOnly: boolean
  /** Connects to a host named in its fields: project targets reach public addresses only (SEPARE_ALLOW_PRIVATE_NETWORK). */
  network: boolean
}

const prefixField: FieldSpec = { name: 'prefix', label: 'Prefix', type: 'string', placeholder: 'separe/my-site', help: 'Folder inside the bucket/container. Use one prefix per project; a target of an organization adds one for each project itself.' }
const folderField = (placeholder: string, help: string): FieldSpec => ({ name: 'path', label: 'Folder', type: 'string', placeholder, help })
const passwordField = (required: boolean, help = 'Stored encrypted with SEPARE_SECRET_KEY; handed to rclone in its environment, never on a command line.'): FieldSpec =>
  ({ name: 'password', label: 'Password', type: 'string', secret: true, required, help })
const ALL: TargetScope[] = ['project', 'organization', 'server']

export const TARGET_KINDS: KindSpec[] = [
  { kind: 'local', label: 'Local directory', description: 'A directory on the server (e.g. a mounted NAS or second disk).', scopes: ALL, operatorOnly: true, network: false, fields: [
    { name: 'path', label: 'Directory', type: 'string', required: true, placeholder: '/mnt/backups/separe', help: 'Absolute path on the server.' }] },
  { kind: 's3', label: 'S3-compatible', description: 'AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces, Wasabi, Hetzner Object Storage, Google Cloud Storage (HMAC interop).', scopes: ALL, operatorOnly: false, network: true, fields: [
    { name: 'endpoint', label: 'Endpoint', type: 'string', placeholder: 'https://s3.eu-central-1.amazonaws.com', help: 'Leave empty for AWS (derived from region). R2: https://<account>.r2.cloudflarestorage.com' },
    { name: 'region', label: 'Region', type: 'string', placeholder: 'us-east-1', help: 'R2 and GCS: "auto".' },
    { name: 'bucket', label: 'Bucket', type: 'string', required: true },
    prefixField,
    { name: 'accessKeyId', label: 'Access key ID', type: 'string', required: true, help: 'Or env:AWS_ACCESS_KEY_ID' },
    { name: 'secretAccessKey', label: 'Secret access key', type: 'string', secret: true, required: true, help: 'Encrypted with SEPARE_SECRET_KEY, or env:AWS_SECRET_ACCESS_KEY' },
    { name: 'sessionToken', label: 'Session token', type: 'string', secret: true, help: 'Only for temporary STS credentials.' },
    { name: 'forcePathStyle', label: 'Path-style addressing', type: 'boolean', help: 'Needed by MinIO and most self-hosted servers.' }] },
  // TES-442: SFTP and FTP/FTPS are rclone remotes built from these fields for each call (remotes.ts). WebDAV, SMB and
  // everything else go through the rclone kind (recipes in docs/reference/backup-targets.md).
  { kind: 'sftp', label: 'SFTP', description: 'An SSH server: Hetzner Storage Box, a Synology or QNAP NAS, any Linux server. Password or private key; the server\'s host key is pinned.', scopes: ALL, operatorOnly: false, network: true, fields: [
    { name: 'host', label: 'Host', type: 'string', required: true, placeholder: 'u12345.your-storagebox.de', help: 'Hetzner Storage Box: uXXXXX.your-storagebox.de. Synology: the NAS address (turn on SFTP in Control Panel › File Services › FTP › SFTP).' },
    { name: 'port', label: 'Port', type: 'number', placeholder: '22', help: '22 by default. Hetzner Storage Box: 23.' },
    { name: 'user', label: 'User', type: 'string', required: true, placeholder: 'u12345' },
    { name: 'auth', label: 'Sign in with', type: 'select', options: ['password', 'key'], optionLabels: { password: 'Password', key: 'Private key' }, default: 'password' },
    { ...passwordField(true), showIf: { field: 'auth', in: ['password'] } },
    { name: 'privateKey', label: 'Private key', type: 'text', secret: true, showIf: { field: 'auth', in: ['key'] }, placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----',
      help: 'The whole private key file. Its public key (.pub) goes into ~/.ssh/authorized_keys on the server. Make a key just for backups: ssh-keygen -t ed25519 -N "" -f separe-backup. Keys encrypted in the OpenSSH format are not supported.' },
    { name: 'keyPassphrase', label: 'Key passphrase', type: 'string', secret: true, showIf: { field: 'auth', in: ['key'] }, help: 'Only for an encrypted key in PEM format (ssh-keygen -m PEM).' },
    { name: 'keyFile', label: 'Key file on the server', type: 'string', showIf: { field: 'auth', in: ['key'] }, operatorOnly: true, placeholder: '/home/separe/.ssh/id_ed25519', help: 'Instead of a pasted key: a key file the Separe process can read (instance admins only).' },
    { name: 'hostKey', label: 'Host key', type: 'string', placeholder: 'Empty: confirm it at the first test', help: 'Leave empty: Test shows the fingerprint the server presents, and you confirm it. Or paste the public key line (ssh-keyscan -p 23 u12345.your-storagebox.de) or its SHA256 fingerprint.' },
    folderField('backups/separe', 'Relative to the login directory, or absolute with a leading "/". Created when missing. Use one folder per project; a target of an organization adds one for each project itself.')] },
  { kind: 'ftp', label: 'FTP / FTPS', description: 'An FTP server, encrypted with TLS (FTPS) by default: a NAS, web hosting space, Hetzner Storage Box.', scopes: ALL, operatorOnly: false, network: true, fields: [
    { name: 'host', label: 'Host', type: 'string', required: true, placeholder: 'ftp.example.com' },
    { name: 'tls', label: 'Encryption', type: 'select', options: ['explicit', 'implicit', 'none'], default: 'explicit',
      optionLabels: { explicit: 'Explicit TLS (FTPS, port 21)', implicit: 'Implicit TLS (FTPS, port 990)', none: 'Plain FTP (insecure)' },
      warn: { in: ['none'], message: 'Plain FTP sends the password and every backup unencrypted over the network. Use it only inside a network you trust, and turn on snapshot encryption.' } },
    { name: 'port', label: 'Port', type: 'number', placeholder: '21', help: '21 (explicit TLS and plain FTP) or 990 (implicit TLS).' },
    { name: 'user', label: 'User', type: 'string', required: true },
    passwordField(true),
    { name: 'selfSigned', label: 'Accept a self-signed certificate', type: 'boolean', showIf: { field: 'tls', in: ['explicit', 'implicit'] }, help: 'NAS devices often have one. The connection stays encrypted, but the server is not verified.' },
    folderField('backups/separe', 'Relative to the FTP login directory. Created when missing.')] },
  { kind: 'rclone', label: 'rclone (advanced)', description: 'Any of rclone\'s 70+ backends (WebDAV, SMB, Azure Blob, Google Drive, Dropbox, OneDrive, …) through a remote configured with `rclone config` on the server.', scopes: ALL, operatorOnly: true, network: false, fields: [
    { name: 'remote', label: 'Remote', type: 'string', required: true, placeholder: 'nas:backups/separe', help: 'Configured with `rclone config` on the server (recipes in docs/reference/backup-targets.md).' },
    { name: 'configFile', label: 'rclone config file', type: 'string' }] },
  { kind: 'separe', label: 'Separe instance', description: 'Another Separe server. Push = deploy (e.g. local → production).', scopes: ['project'], operatorOnly: false, network: true, fields: [
    { name: 'url', label: 'Server URL', type: 'string', required: true, placeholder: 'https://cms.example.com' },
    { name: 'projectId', label: 'Remote project ID', type: 'string', required: true },
    { name: 'token', label: 'Admin API token', type: 'string', secret: true, required: true, help: 'A token of the remote project with the admin permission.' }] },
]

/** The kinds a scope offers. */
export const kindsFor = (scope: TargetScope) => TARGET_KINDS.filter((k) => k.scopes.includes(scope))

const COMMON_SECRET = 'passphrase'

export interface TargetRecord {
  id: string
  /** The project; an organization target (TES-925) has its organization's id here, a server target '_instance'. */
  projectId: string
  name: string
  kind: string
  /** Non-secret configuration. */
  config: Record<string, unknown>
  /** Sealed secrets: "env:NAME" or "enc:v1:…". */
  secrets: Record<string, string>
  /** Encrypt snapshot objects on this target (AES-256-GCM). */
  encrypt: boolean
  builtin?: boolean
  /** TES-925: a target of the project's organization. A project reaches it only behind its own prefix (PrefixedTarget). */
  organization?: boolean
  createdAt: string
  updatedAt: string
  lastTest?: { ok: boolean; message: string; at: string } | null
}

export function kindSpec(kind: string): KindSpec {
  const k = TARGET_KINDS.find((x) => x.kind === kind)
  if (!k) throw new SepareError(400, 'bad_request', `Unknown target kind "${kind}"`, { hint: `Kinds: ${TARGET_KINDS.map((x) => x.kind).join(', ')}. Other storage (WebDAV, SMB, Azure Blob, …) is an rclone target: docs/reference/backup-targets.md#rclone-recipes` })
  return k
}

const shown = (f: FieldSpec, config: Record<string, unknown>, spec: KindSpec) => {
  if (!f.showIf) return true
  const dep = spec.fields.find((x) => x.name === f.showIf!.field)
  return f.showIf.in.includes(String(config[f.showIf.field] ?? dep?.default ?? ''))
}

/** Validates input and splits it into config + sealed secrets. `prev` keeps secrets the client did not resend. */
export function prepareTargetInput(kind: string, input: Record<string, unknown>, prev?: TargetRecord): { config: Record<string, unknown>; secrets: Record<string, string> } {
  const spec = kindSpec(kind)
  const config: Record<string, unknown> = {}
  const secrets: Record<string, string> = { ...(prev?.secrets ?? {}) }
  const plain: Record<string, unknown> = {}
  const allowed = new Set([...spec.fields.map((f) => f.name), COMMON_SECRET])
  for (const k of Object.keys(input)) if (!allowed.has(k)) throw new SepareError(400, 'bad_request', `Unknown field "${k}" for ${kind} targets`, { hint: `Fields: ${[...allowed].join(', ')}` })
  for (const f of [...spec.fields, { name: COMMON_SECRET, label: 'Passphrase', type: 'string', secret: true } as FieldSpec]) {
    const v = input[f.name]
    if (f.secret) {
      if (v === undefined || (typeof v === 'object' && v !== null && (v as { set?: boolean }).set)) continue // keep
      if (v === null || v === '') { delete secrets[f.name]; continue }
      if (typeof v !== 'string') throw new SepareError(400, 'bad_request', `${f.name} must be a string`)
      plain[f.name] = v
      secrets[f.name] = sealSecret(v)
      continue
    }
    if (v === undefined || v === null || v === '') { if (f.default !== undefined && !prev) config[f.name] = f.default; continue }
    if (f.type === 'number') { const n = Number(v); if (!Number.isFinite(n)) throw new SepareError(400, 'bad_request', `${f.name} must be a number`); config[f.name] = n }
    else if (f.type === 'boolean') config[f.name] = v === true || v === 'true'
    else if (f.type === 'select') { if (!f.options!.includes(String(v))) throw new SepareError(400, 'bad_request', `${f.name} must be one of ${f.options!.join(', ')}`); config[f.name] = String(v) }
    else config[f.name] = String(v)
  }
  for (const f of spec.fields) {
    if (!f.required || !shown(f, config, spec)) continue
    if (isTypedKind(kind) && f.secret) continue // checkTypedConfig below knows the alternatives (an SFTP key or key file)
    const present = f.secret ? !!secrets[f.name] : config[f.name] !== undefined
    if (!present) throw new SepareError(400, 'bad_request', `${f.label} (${f.name}) is required for ${spec.label} targets`)
  }
  if (kind === 'local' && !isAbsolute(String(config.path))) throw new SepareError(400, 'bad_request', 'path must be absolute')
  if (kind === 's3' && typeof config.accessKeyId === 'string' && !/^env:|^[A-Za-z0-9_+/=-]{3,128}$/.test(config.accessKeyId)) throw new SepareError(400, 'bad_request', 'accessKeyId looks invalid')
  if (isTypedKind(kind)) checkTypedConfig(kind, config, plain, (k) => !!secrets[k])
  return { config, secrets }
}

// ---------------------------------------------------------------- WS-S (TES-213): host-reaching target settings
// A project admin is a tenant on a shared instance. Settings that reach the host itself (its directories, its
// rclone remotes, its environment variables, its files) belong to the instance operator: an instance admin or the CLI.

/** Who is configuring a target. The CLI and instance admins are the operator. */
export interface TargetActor { instanceAdmin: boolean }
export const OPERATOR: TargetActor = { instanceAdmin: true }

const operatorOnly = (what: string, hint: string) => new SepareError(403, 'instance_admin_required', `${what} can only be configured by an instance admin`, { hint })

/** Allowed parent directories for custom local targets (SEPARE_BACKUP_ROOTS, comma or colon separated). */
export function backupRoots(): string[] {
  return (env.raw('SEPARE_BACKUP_ROOTS') ?? '').split(/[,:]/).map((s) => s.trim()).filter((s) => s && isAbsolute(s)).map((s) => realish(s))
}

/** realpath of the longest existing prefix, plus the rest (so symlinked parents cannot escape a root). */
export function realish(p: string): string {
  const abs = resolve(p)
  let head = abs
  const tail: string[] = []
  for (;;) {
    try { return join(realpathSync(head), ...tail) } catch { /* not there yet */ }
    const up = dirname(head)
    if (up === head) return abs
    tail.unshift(basename(head))
    head = up
  }
}
const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r) && !r.startsWith(sep)) }

/** Is this directory usable as a local target root (never the instance's own data)? */
export function checkLocalPath(path: string, projectId: string, actor: TargetActor, forbidden: string[]) {
  const real = realish(path)
  for (const f of forbidden) {
    const fr = realish(f)
    if (inside(real, fr) || inside(fr, real)) throw new SepareError(400, 'path_not_allowed', 'A local backup target cannot be inside (or contain) the data directory', { hint: 'Use a separate directory, e.g. a mounted backup disk' })
  }
  const roots = backupRoots()
  if (!actor.instanceAdmin) {
    if (!roots.length) throw operatorOnly('Local directory targets', 'Ask the operator to set SEPARE_BACKUP_ROOTS; administrators may then use <root>/<project or organization id>/…')
    if (!roots.some((r) => inside(real, join(r, projectId)))) throw new SepareError(403, 'path_not_allowed', `path must be inside ${roots.map((r) => join(r, projectId)).join(' or ')}`)
  } else if (roots.length && !roots.some((r) => inside(real, r))) {
    throw new SepareError(403, 'path_not_allowed', `path must be inside SEPARE_BACKUP_ROOTS (${roots.join(', ')})`)
  }
}

/** Refuse host-reaching settings from non-operators. `input` is the raw request config (before sealing). */
export function checkTargetPrivilege(kind: string, input: Record<string, unknown>, actor: TargetActor) {
  if (actor.instanceAdmin) return
  const spec = kindSpec(kind)
  if (spec.operatorOnly && kind !== 'local') throw operatorOnly(`${spec.label} targets`, 'They use the server\'s own rclone remotes. Use SFTP, FTP, S3 or a Separe instance instead.')
  for (const f of spec.fields) {
    if (f.operatorOnly && input[f.name] !== undefined && input[f.name] !== null && input[f.name] !== '') throw operatorOnly(`${f.label} (${f.name})`, 'It reads a file on the server. Paste the private key instead; it is stored encrypted.')
  }
  const envRef = (v: unknown) => typeof v === 'string' && /^env:/.test(v.trim())
  for (const [k, v] of Object.entries(input)) {
    if (envRef(v) || (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v as Record<string, unknown>).some(envRef))) {
      throw operatorOnly(`"env:" references (${k})`, 'They read the server environment. Enter the credential itself; it is stored encrypted.')
    }
  }
}

/** Target names: 1–64 letters, digits, spaces, ".", "_" or "-" ("local" is the built-in target). */
export function checkTargetName(raw: unknown): string {
  const name = String(raw ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name) || name === 'local') throw new SepareError(400, 'bad_request', 'name: 1–64 letters, digits, spaces, ".", "_" or "-" (not "local")')
  return name
}

/** Where and by whom a target is saved: the one policy for project targets and server backup targets. */
export interface SaveContext {
  scope: TargetScope
  /** The project, the organization (TES-925), or '_instance' for server backups. */
  projectId: string
  actor: TargetActor
  /** Directories a custom local target may never use (the instance's own data). */
  forbiddenRoots: string[]
  /** May network targets reach private addresses (server backups: yes; projects: SEPARE_ALLOW_PRIVATE_NETWORK)? */
  allowPrivate: boolean
}

/**
 * Checks and prepares a target's configuration for saving (create: no `prev`; update: the stored record, whose
 * secrets are kept unless resent). Used by both services, so every rule lives here once.
 */
export function prepareTarget(kind: string, input: Record<string, unknown>, ctx: SaveContext, prev?: TargetRecord): { config: Record<string, unknown>; secrets: Record<string, string> } {
  const spec = kindSpec(kind)
  if (!spec.scopes.includes(ctx.scope)) {
    const offered = kindsFor(ctx.scope).map((k) => k.kind)
    throw new SepareError(400, 'bad_request', `${spec.label} targets cannot be used for ${{ server: 'server backups', organization: 'the backups of an organization', project: 'project snapshots' }[ctx.scope]}`, { hint: `Kinds: ${offered.join(', ')}` })
  }
  checkTargetPrivilege(kind, input, ctx.actor) // TES-213
  const { config, secrets } = prepareTargetInput(kind, prev ? { ...prev.config, ...input } : input, prev)
  if (kind === 'local' && (!prev || input.path !== undefined)) checkLocalPath(String(config.path), ctx.projectId, ctx.actor, ctx.forbiddenRoots)
  if (isTypedKind(kind) && !ctx.allowPrivate) {
    const { host } = endpoint(kind, config)
    if (literalPrivateHost(host)) throw privateHost(host)
  }
  return { config, secrets }
}

/** API view: config plus a description of each secret (never the value). */
export function publicTarget(r: TargetRecord) {
  const secrets: Record<string, ReturnType<typeof describeSecret>> = {}
  for (const [k, v] of Object.entries(r.secrets)) secrets[k] = describeSecret(v)
  // TES-213: the built-in target's directory is the server's data directory: not shown.
  const config = r.builtin ? { ...r.config, path: undefined } : r.config
  return { id: r.id, name: r.name, kind: r.kind, config, secrets, encrypt: r.encrypt, builtin: !!r.builtin, createdAt: r.createdAt, updatedAt: r.updatedAt, lastTest: r.lastTest ?? null }
}

export interface BuildOptions {
  fetch?: FetchFn; localRoot?: string
  /** TES-213: directories a custom local target may never use */ forbiddenRoots?: string[]
  /** TES-442: may SFTP/FTP targets reach private addresses? (default false) */ allowPrivate?: boolean
}

export function buildTarget(r: TargetRecord, opts: BuildOptions = {}): BackupTarget {
  const c = r.config as Record<string, any>
  const s = (k: string) => openSecret(r.secrets[k], k)
  let t: BackupTarget
  switch (r.kind) {
    case 'local':
      if (!r.builtin) for (const f of opts.forbiddenRoots ?? []) checkLocalPath(String(c.path), r.projectId, OPERATOR, [f]) // TES-213: also for older records
      t = new LocalTarget(r.builtin ? opts.localRoot! : String(c.path)); break
    case 's3': t = new S3Target({ endpoint: c.endpoint, region: c.region, bucket: c.bucket, prefix: c.prefix, forcePathStyle: c.forcePathStyle, partSizeMb: c.partSizeMb, multipartThreshold: c.multipartThreshold },
      { accessKeyId: openSecret(c.accessKeyId, 'accessKeyId') ?? '', secretAccessKey: s('secretAccessKey') ?? '', sessionToken: s('sessionToken') }, opts); break
    case 'sftp': case 'ftp':
      checkTypedConfig(r.kind, c, {}, (k) => !!r.secrets[k])
      t = new TypedRcloneTarget(r.kind, c, s, { allowPrivate: !!opts.allowPrivate, binary: c.binary }); break
    case 'rclone': t = new RcloneTarget({ remote: c.remote, configFile: c.configFile, binary: c.binary }); break
    case 'separe': t = new SepareTarget({ url: c.url, projectId: c.projectId }, s('token'), opts); break
    default: throw new SepareError(400, 'bad_request', `Unknown target kind ${r.kind}`)
  }
  if (r.encrypt) {
    const pass = s(COMMON_SECRET)
    if (!pass && !secretKeyMaterial()) throw missingKey()
    t = new EncryptedTarget(t, pass)
  }
  return t
}

/**
 * TES-925: one project's part of a target that several projects share: every key lives under `prefix` (with its slash,
 * so "ab" never reaches "abc"). Keys are checked before the prefix is added, so no key can leave it.
 */
export class PrefixedTarget implements BackupTarget {
  #of: BackupTarget
  #prefix: string
  constructor(of: BackupTarget, prefix: string) { this.#of = of; checkKey(prefix); this.#prefix = `${prefix}/` }
  get kind() { return this.#of.kind }
  get listable() { return this.#of.listable }
  #key(key: string) { return this.#prefix + checkKey(key) }
  put(key: string, src: PutSource, meta?: { contentType?: string }) { return this.#of.put(this.#key(key), src, meta) }
  get(key: string) { return this.#of.get(this.#key(key)) }
  getFile(key: string, dest: string) { return this.#of.getFile(this.#key(key), dest) }
  async list(prefix: string) {
    if (prefix.split('/').some((s) => s === '.' || s === '..')) throw new SepareError(400, 'invalid_key', `Invalid prefix ${JSON.stringify(prefix)}`)
    return (await this.#of.list(this.#prefix + prefix)).filter((i) => i.key.startsWith(this.#prefix)).map((i) => ({ ...i, key: i.key.slice(this.#prefix.length) }))
  }
  delete(key: string) { return this.#of.delete(this.#key(key)) }
  exists(key: string) { return this.#of.exists(this.#key(key)) }
  test() { return this.#of.test() }
}

/** Encrypts every object (AES-256-GCM) before it leaves the server; listing/existence are passed through. */
export class EncryptedTarget implements BackupTarget {
  inner: BackupTarget
  #pass?: string
  constructor(inner: BackupTarget, passphrase?: string) { this.inner = inner; this.#pass = passphrase }
  get kind() { return this.inner.kind }
  get listable() { return this.inner.listable }
  async put(key: string, src: PutSource) {
    const bytes = src instanceof Uint8Array ? src : new Uint8Array(readFileSync(src.file))
    await this.inner.put(key, encryptObject(bytes, this.#pass), { contentType: 'application/octet-stream' })
  }
  async get(key: string) { const b = await this.inner.get(key); return b ? new Uint8Array(decryptObject(b, this.#pass)) : null }
  async getFile(key: string, dest: string) { const b = await this.get(key); if (!b) return false; writeFileAtomic(dest, b); return true }
  list(prefix: string) { return this.inner.list(prefix) }
  delete(key: string) { return this.inner.delete(key) }
  exists(key: string) { return this.inner.exists(key) }
  async test() {
    const r = await this.inner.test()
    if (!r.ok) return r
    try {
      const key = `.separe-test/enc-${Date.now()}.bin`
      await this.put(key, Buffer.from('encrypted probe'))
      const ok = Buffer.from((await this.get(key)) ?? []).toString() === 'encrypted probe'
      await this.delete(key)
      return ok ? { ...r, message: `${r.message}; encryption OK` } : { ok: false, message: 'Encryption round trip failed' }
    } catch (e) { return { ok: false, message: (e as Error).message } }
  }
}

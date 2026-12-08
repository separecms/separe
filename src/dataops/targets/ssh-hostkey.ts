// TES-442: SSH host keys for SFTP targets. A tiny ssh-keyscan: it runs the SSH transport handshake up to the server's
// key exchange reply and reads the host key from it (no authentication, nothing is sent after it). rclone then pins
// that key (`host_keys`) and verifies the server's signature on every connection, so this scan only has to show the
// key; whoever confirms it compares the fingerprint with the one the provider publishes.
import { connect } from 'node:net'
import { createHash, createECDH, generateKeyPairSync, getDiffieHellman, randomBytes } from 'node:crypto'

export interface HostKey {
  /** Key type of the blob: ssh-ed25519, ecdsa-sha2-nistp256, ssh-rsa, … */
  type: string
  /** base64 of the public key blob (the second field of a known_hosts line) */
  key: string
  /** "SHA256:…" as ssh-keygen -l prints it */
  fingerprint: string
}

/** Host key algorithms in the order a scan asks for them (the first the server has wins). */
export const HOST_KEY_ALGORITHMS = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa']
const KEX = ['curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521', 'diffie-hellman-group14-sha256', 'diffie-hellman-group16-sha512', 'diffie-hellman-group14-sha1']
const CIPHERS = 'aes128-ctr,aes192-ctr,aes256-ctr,aes128-gcm@openssh.com,aes256-gcm@openssh.com,chacha20-poly1305@openssh.com'
const MACS = 'hmac-sha2-256-etm@openssh.com,hmac-sha2-512-etm@openssh.com,hmac-sha2-256,hmac-sha2-512,hmac-sha1'
const KEY_TYPES = new Set(['ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-dss'])

export function fingerprint(keyBase64: string): string {
  return `SHA256:${createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest('base64').replace(/=+$/, '')}`
}

/** The key type inside a public key blob (its first SSH string). */
function blobType(blob: Buffer): string | null {
  if (blob.length < 4) return null
  const n = blob.readUInt32BE(0)
  return n > 0 && n < 64 && blob.length >= 4 + n ? blob.subarray(4, 4 + n).toString('latin1') : null
}

/**
 * Parses what a person pastes as a host key: "ssh-ed25519 AAAA…", a known_hosts line ("host ssh-ed25519 AAAA… comment")
 * or an `ssh-keyscan` line. Returns null for anything else (a fingerprint is handled by the caller).
 */
export function parseHostKey(text: string): HostKey | null {
  const parts = text.trim().split(/\s+/)
  for (let i = 0; i < parts.length - 1; i++) {
    if (!KEY_TYPES.has(parts[i]) || !/^[A-Za-z0-9+/]+={0,2}$/.test(parts[i + 1])) continue
    const blob = Buffer.from(parts[i + 1], 'base64')
    if (blobType(blob) !== parts[i]) return null
    return { type: parts[i], key: parts[i + 1], fingerprint: fingerprint(parts[i + 1]) }
  }
  return null
}

export const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}=?$/

/** The configured value: a pinned key, a fingerprint to match on the next connection, or nothing yet. */
export function hostKeySetting(v: unknown): { key: HostKey } | { fingerprint: string } | null {
  if (typeof v !== 'string' || !v.trim()) return null
  const s = v.trim()
  if (FINGERPRINT_RE.test(s)) return { fingerprint: s.replace(/=$/, '') }
  const k = parseHostKey(s)
  return k ? { key: k } : null
}

// ------------------------------------------------------------------ the scan
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const sshString = (b: Buffer | string) => { const x = typeof b === 'string' ? Buffer.from(b) : b; return Buffer.concat([u32(x.length), x]) }
const mpint = (b: Buffer) => { let x = b; while (x.length > 1 && x[0] === 0 && !(x[1] & 0x80)) x = x.subarray(1); return sshString(x[0] & 0x80 ? Buffer.concat([Buffer.from([0]), x]) : x) }
function packet(payload: Buffer): Buffer {
  let pad = 8 - ((5 + payload.length) % 8)
  if (pad < 4) pad += 8
  return Buffer.concat([u32(1 + payload.length + pad), Buffer.from([pad]), payload, randomBytes(pad)])
}
function readString(b: Buffer, off: number): [Buffer, number] {
  const n = b.readUInt32BE(off)
  if (off + 4 + n > b.length) throw new Error('truncated SSH message')
  return [b.subarray(off + 4, off + 4 + n), off + 4 + n]
}

function kexInit(hostKeyAlgorithms: string[], kexList: string[]): Buffer {
  const lists = [kexList.join(','), hostKeyAlgorithms.join(','), CIPHERS, CIPHERS, MACS, MACS, 'none', 'none', '', '']
  return Buffer.concat([Buffer.from([20]), randomBytes(16), ...lists.map((l) => sshString(l)), Buffer.from([0]), u32(0)])
}

function clientKexMessage(kex: string): Buffer {
  if (kex.startsWith('curve25519')) {
    const { publicKey } = generateKeyPairSync('x25519')
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
    return Buffer.concat([Buffer.from([30]), sshString(raw)])
  }
  if (kex.startsWith('ecdh-sha2-')) {
    const curve = { nistp256: 'prime256v1', nistp384: 'secp384r1', nistp521: 'secp521r1' }[kex.slice('ecdh-sha2-'.length)]!
    const e = createECDH(curve)
    return Buffer.concat([Buffer.from([30]), sshString(e.generateKeys())])
  }
  const dh = getDiffieHellman(kex.includes('group16') ? 'modp16' : 'modp14')
  return Buffer.concat([Buffer.from([30]), mpint(dh.generateKeys())])
}

export class HostKeyScanError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

/**
 * Connects to host:port and returns the server's host key for the first of `algorithms` it supports. `lookup` is the
 * DNS lookup to connect with (the outbound guard for targets that may not reach private addresses).
 */
export function scanHostKey(host: string, port: number, opts: { algorithms?: string[]; timeoutMs?: number; lookup?: any; kex?: string[] } = {}): Promise<HostKey> {
  const algorithms = opts.algorithms ?? HOST_KEY_ALGORITHMS
  const kexList = opts.kex ?? KEX
  return new Promise((resolve, reject) => {
    const sock = connect({ host: host.replace(/^\[|\]$/g, ''), port, ...(opts.lookup ? { lookup: opts.lookup } : {}) })
    let buf = Buffer.alloc(0)
    let versionSeen = false
    let kex: string | null = null
    let done = false
    const finish = (err: Error | null, key?: HostKey) => {
      if (done) return
      done = true
      clearTimeout(timer)
      sock.destroy()
      if (err) reject(err); else resolve(key!)
    }
    const timer = setTimeout(() => finish(new HostKeyScanError('connection_timeout', `No SSH answer from ${host}:${port} within ${Math.round((opts.timeoutMs ?? 15_000) / 1000)} s`)), opts.timeoutMs ?? 15_000)
    sock.on('error', (e: NodeJS.ErrnoException) => {
      const code = e.code === 'ECONNREFUSED' ? 'connection_refused' : e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' ? 'host_not_found' : e.code === 'ETIMEDOUT' || e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'connection_timeout' : (e as { code?: string }).code === 'private_address' ? 'private_address' : 'connection_failed'
      finish(new HostKeyScanError(code, `${host}:${port}: ${e.message}`))
    })
    sock.on('close', () => finish(new HostKeyScanError('connection_failed', `${host}:${port} closed the connection before sending its host key`)))
    sock.on('connect', () => { sock.write('SSH-2.0-Separe_hostkey\r\n'); sock.write(packet(kexInit(algorithms, kexList))) })
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      try {
        while (!versionSeen) {
          const nl = buf.indexOf(10)
          if (nl < 0) { if (buf.length > 8192) throw new HostKeyScanError('not_ssh', `${host}:${port} is not an SSH server`); return }
          const line = buf.subarray(0, nl).toString('latin1').replace(/\r$/, '')
          buf = buf.subarray(nl + 1)
          if (line.startsWith('SSH-')) {
            if (!/^SSH-(2\.0|1\.99)-/.test(line)) throw new HostKeyScanError('not_ssh', `${host}:${port} speaks ${line.slice(0, 40)}, not SSH 2`)
            versionSeen = true
          }
        }
        while (buf.length >= 5) {
          const len = buf.readUInt32BE(0)
          if (len > 256 * 1024) throw new HostKeyScanError('not_ssh', `${host}:${port} sent an invalid SSH packet`)
          if (buf.length < 4 + len) return
          const pad = buf[4]
          const payload = buf.subarray(5, 4 + len - pad)
          buf = buf.subarray(4 + len)
          const type = payload[0]
          if (type === 20) { // server KEXINIT: pick the key exchange and answer with our half of it
            let off = 17
            const [kexNames] = readString(payload, off); off += 4 + kexNames.length
            const [hkList] = readString(payload, off)
            const serverKex = kexNames.toString().split(',')
            const serverHk = hkList.toString().split(',')
            kex = kexList.find((k) => serverKex.includes(k)) ?? null
            if (!kex) throw new HostKeyScanError('ssh_negotiation_failed', `${host}:${port} offers no key exchange this check supports (${serverKex.slice(0, 4).join(', ')})`)
            if (!algorithms.some((a) => serverHk.includes(a))) throw new HostKeyScanError('ssh_negotiation_failed', `${host}:${port} has no host key of the types ${algorithms.join(', ')} (it offers ${serverHk.join(', ')})`)
            sock.write(packet(clientKexMessage(kex)))
          } else if (type === 31 && kex) { // KEX_ECDH_REPLY / KEXDH_REPLY: the first field is the host key blob
            const [blob] = readString(payload, 1)
            const t = blobType(blob)
            if (!t || !KEY_TYPES.has(t)) throw new HostKeyScanError('ssh_negotiation_failed', `${host}:${port} sent a host key of an unknown type`)
            const key = blob.toString('base64')
            return finish(null, { type: t, key, fingerprint: fingerprint(key) })
          } else if (type === 1) {
            throw new HostKeyScanError('connection_failed', `${host}:${port} disconnected during the key exchange`)
          }
        }
      } catch (e) { finish(e as Error) }
    })
  })
}

/** Algorithms to ask for when a scan has to find the key of a given fingerprint: each key type once. */
export const SCAN_ROUNDS: string[][] = [['ssh-ed25519'], ['ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521'], ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa']]

/** Finds the server key whose fingerprint is `fp` (one connection per key type), or null. */
export async function findHostKey(host: string, port: number, fp: string, opts: { lookup?: any; timeoutMs?: number } = {}): Promise<HostKey | null> {
  for (const algorithms of SCAN_ROUNDS) {
    try {
      const k = await scanHostKey(host, port, { ...opts, algorithms })
      if (k.fingerprint === fp) return k
    } catch (e) {
      if (e instanceof HostKeyScanError && e.code === 'ssh_negotiation_failed') continue
      throw e
    }
  }
  return null
}


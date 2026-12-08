// Optional encryption of snapshot objects (AES-256-GCM), keyed by a per-target passphrase or SEPARE_SECRET_KEY.
// Credentials at rest: src/lib/secrets.ts.
//
// Two object formats, told apart by their magic (TES-667):
//   TSENC1 | iv(12) | tag(16) | ciphertext
//     The key is HKDF(SEPARE_SECRET_KEY). The instance key is random and long, so a key-stretching function adds
//     nothing there, and HKDF costs microseconds for each of the thousands of objects of a snapshot. Objects that an
//     earlier version wrote with a target passphrase have this magic too (HKDF of the passphrase, a fixed salt): they
//     are still read, never written.
//   TSENC2 | log2N | r | p | salt(16) | iv(12) | tag(16) | ciphertext
//     The key is scrypt(passphrase, salt) with the parameters of server backups (src/lib/archive-key.ts): a passphrase a
//     person typed has little entropy, so guessing it must cost work, and the random salt rules out tables computed in
//     advance. The header carries the salt and the parameters, so any server with the passphrase restores the object.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { deriveArchiveKey, SCRYPT } from '../lib/archive-key.ts'
import { SepareError } from '../lib/errors.ts'
import { deriveKey, secretKeyMaterial } from '../lib/secrets.ts'

const OBJ_MAGIC = Buffer.from('TSENC1')
const OBJ_MAGIC_2 = Buffer.from('TSENC2')
const MAGIC_LEN = 6
const SALT_LEN = 16
/** TSENC2: the bytes between the magic and the iv (log2N, r, p, salt). */
const KDF_HEADER = 3 + SALT_LEN
const MIN_PASSPHRASE = 16

// ------------------------------------------------------------------ passphrase keys

// scrypt takes tens of milliseconds and a snapshot has thousands of objects, so a process derives each key once.
// It writes with one salt per passphrase for its lifetime; objects of earlier processes (and other servers) bring
// their own salt in the header. Entries are named by a keyed digest, so no fast hash of a passphrase stays in memory.
const cacheKey = randomBytes(32)
const derived = new Map<string, Buffer>()
const writeSalts = new Map<string, Buffer>()
const MAX_DERIVED = 256
const digest = (...parts: (string | Uint8Array)[]) => { const h = createHmac('sha256', cacheKey); for (const p of parts) h.update(p).update('\0'); return h.digest('hex') }

function passphraseKey(passphrase: string, salt: Buffer, log2N: number, r: number, p: number): Buffer {
  const id = digest(passphrase, salt, Buffer.from([log2N, r, p]))
  let key = derived.get(id)
  if (!key) {
    key = deriveArchiveKey(passphrase, salt, log2N, r, p)
    if (derived.size >= MAX_DERIVED) derived.delete(derived.keys().next().value!)
    derived.set(id, key)
  }
  return key
}

function writeSalt(passphrase: string): Buffer {
  const id = digest(passphrase)
  let salt = writeSalts.get(id)
  if (!salt) { salt = randomBytes(SALT_LEN); writeSalts.set(id, salt) }
  return salt
}

/** Forget the derived keys and the salts of this process (as a restart does). */
export function resetSnapshotKeys() { derived.clear(); writeSalts.clear() }

// ------------------------------------------------------------------ object encryption (snapshots)

const hasMagic = (b: Uint8Array, magic: Buffer) => Buffer.from(b.buffer, b.byteOffset, Math.min(b.byteLength, MAGIC_LEN)).equals(magic)
export const isEncryptedObject = (b: Uint8Array) => (b.byteLength > MAGIC_LEN + 28 && hasMagic(b, OBJ_MAGIC)) || (b.byteLength > MAGIC_LEN + KDF_HEADER + 28 && hasMagic(b, OBJ_MAGIC_2))

const undecryptable = (hint: string) => new SepareError(500, 'snapshot_decrypt_failed', 'Could not decrypt snapshot data (wrong SEPARE_SECRET_KEY or passphrase, or the object is corrupt)', { hint })

/** passphrase: a per-target passphrase (scrypt, TSENC2), else SEPARE_SECRET_KEY (HKDF, TSENC1). */
export function encryptObject(plain: Uint8Array, passphrase?: string): Buffer {
  let key: Buffer
  let header: Buffer
  if (passphrase) {
    if (passphrase.length < MIN_PASSPHRASE) throw new SepareError(400, 'weak_passphrase', `The passphrase of an encrypted backup target must have at least ${MIN_PASSPHRASE} characters`, { hint: 'Set a longer passphrase on the backup target (a long sentence, or `openssl rand -base64 24`) and keep it somewhere safe: restores need it' })
    const salt = writeSalt(passphrase)
    key = passphraseKey(passphrase, salt, SCRYPT.log2N, SCRYPT.r, SCRYPT.p)
    header = Buffer.concat([OBJ_MAGIC_2, Buffer.from([SCRYPT.log2N, SCRYPT.r, SCRYPT.p]), salt])
  } else {
    key = deriveKey('snapshots', secretKeyMaterial(), 'separe-snapshots')
    header = OBJ_MAGIC
  }
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([c.update(plain), c.final()])
  return Buffer.concat([header, iv, c.getAuthTag(), ct])
}

export function decryptObject(data: Uint8Array, passphrase?: string): Buffer {
  const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (!isEncryptedObject(b)) return b
  const stretched = hasMagic(b, OBJ_MAGIC_2)
  if (stretched && !passphrase) throw undecryptable('This snapshot was encrypted with a passphrase: set the passphrase the backup target had when the snapshot was made')
  const o = MAGIC_LEN + (stretched ? KDF_HEADER : 0)
  try {
    const key = stretched
      ? passphraseKey(passphrase!, b.subarray(MAGIC_LEN + 3, o), b[MAGIC_LEN], b[MAGIC_LEN + 1], b[MAGIC_LEN + 2])
      : deriveKey('snapshots', passphrase ?? secretKeyMaterial(), 'separe-snapshots') // also passphrase objects written before TSENC2
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(o, o + 12))
    d.setAuthTag(b.subarray(o + 12, o + 28))
    return Buffer.concat([d.update(b.subarray(o + 28)), d.final()])
  } catch (e) {
    if (e instanceof SepareError && e.code !== 'invalid_backup') throw e // a missing or weak SEPARE_SECRET_KEY says so itself
    throw undecryptable(passphrase
      ? 'Use the passphrase the backup target had when the snapshot was made'
      : 'Use the SEPARE_SECRET_KEY the server had when the snapshot was made, or the passphrase of its backup target')
  }
}

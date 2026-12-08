// The instance secret (SEPARE_SECRET_KEY) and the purpose-bound keys derived from it for keyed hashes and signed URLs
// (private media and files, comment attachments, form uploads, unsubscribe links, magic links). The AES keys of stored
// credentials derive from the same root in ./secrets.ts, so one variable serves every feature.
import { createHmac, randomBytes } from 'node:crypto'
import { env as vars } from '../config.ts'
import { readOrCreateSecretKeyFile } from '../setup/secret-key.ts'

let root: Buffer | undefined
let warned = false

/**
 * The root secret: SEPARE_SECRET_KEY (any string of 32+ characters). The server sets it from <data>/secret.key when it
 * is unset (src/setup/secret-key.ts); a process that did not start the server reads (or creates) the same file, and
 * uses its value the same way. Without a file (tests, in-memory) a random key per process.
 */
function rootSecret(fallbackFile?: string): Buffer {
  const env = vars.secret('SEPARE_SECRET_KEY')
  if (env) {
    if (env.length < 32 && !warned) { warned = true; console.warn('[separe] SEPARE_SECRET_KEY is shorter than 32 characters; use a long random value') }
    return Buffer.from(env, 'utf8')
  }
  if (root) return root
  root = fallbackFile ? Buffer.from(readOrCreateSecretKeyFile(fallbackFile).key, 'utf8') : randomBytes(32)
  return root
}

/** Purpose-bound sub-key: HMAC(root, "separe:<purpose>"). Keys for different features never coincide. */
export function subKey(purpose: string, fallbackFile?: string): Buffer {
  return createHmac('sha256', rootSecret(fallbackFile)).update(`separe:${purpose}`).digest()
}

/** HMAC-SHA256 of `data` with `key`, base64url (signatures of signed URLs and links). */
export function hmacHex(key: Buffer, data: string): string {
  return createHmac('sha256', key).update(data).digest('base64url')
}

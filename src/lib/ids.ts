import { randomBytes, createHash } from 'node:crypto'

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz'
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

function encode(alphabet: string, len: number): string {
  const bytes = randomBytes(len)
  let s = ''
  for (let i = 0; i < len; i++) s += alphabet[bytes[i] % alphabet.length]
  return s
}

/** Internal ids: prefix + 20 crockford chars, e.g. usr_0hk3... */
export const newId = (prefix: string) => `${prefix}_${encode(CROCKFORD, 20)}`
/** Project ids look like Sanity's: 8 chars [a-z0-9]. */
export const newProjectId = () => encode('abcdefghijklmnopqrstuvwxyz0123456789', 8)
/** Array item keys: 8 base62 chars. */
export const newKey = () => encode(BASE62, 8)
/** Transaction ids become document _rev values. */
export const newTxId = () => encode(BASE62, 22)
export const randomSecret = (bytes = 32) => randomBytes(bytes).toString('base64url')
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')
export const nowIso = () => new Date().toISOString()

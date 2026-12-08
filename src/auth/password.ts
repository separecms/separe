import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'

const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64
const opts = { N, r: R, p: P, maxmem: 64 * 1024 * 1024 }

function derive(password: string, salt: Buffer, params = opts): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, KEYLEN, params, (err, key) => (err ? reject(err) : resolve(key))))
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false
  const [algo, n, r, p, salt, hash] = stored.split('$')
  if (algo !== 'scrypt' || !salt || !hash) return false
  // A stored hash that cannot be read (truncated, hand-edited, parameters scrypt refuses) is a wrong password, not a 500.
  let key: Buffer
  try { key = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 }) } catch { return false }
  const expected = Buffer.from(hash, 'base64url')
  return key.length === expected.length && timingSafeEqual(key, expected)
}

// Identity crypto helpers: constant-time comparison, base32, TOTP (RFC 6238 / RFC 4226), recovery codes.
// Secrets at rest (2FA secrets too) are sealed by src/lib/secrets.ts.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Constant-time string comparison. Both sides are hashed first so length differences do not leak through timing. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb) && a.length === b.length
}

// ---------------------------------------------------------------- base32 (RFC 4648, no padding)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32Encode(buf: Uint8Array): string {
  let bits = 0, value = 0, out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5 }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '')
  let bits = 0, value = 0
  const out: number[] = []
  for (const ch of clean) {
    const i = B32.indexOf(ch)
    if (i < 0) throw new Error('Invalid base32')
    value = (value << 5) | i
    bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  return Buffer.from(out)
}

// ---------------------------------------------------------------- TOTP
const TOTP_PERIOD = 30
const TOTP_DIGITS = 6

/** HOTP (RFC 4226) with HMAC-SHA1. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', secret).update(msg).digest()
  const off = mac[mac.length - 1] & 0x0f
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3]
  return String(bin % 10 ** digits).padStart(digits, '0')
}
export const totpStep = (now = Date.now()) => Math.floor(now / 1000 / TOTP_PERIOD)
export function totp(secret: Buffer, now = Date.now()): string { return hotp(secret, totpStep(now)) }

/**
 * Verify a TOTP code within ±window steps. Returns the matched step, or null.
 * Steps <= lastStep are rejected (replay protection): a code works once, and never after a later code was used.
 * Every candidate is compared, so timing does not reveal which step matched.
 */
export function verifyTotp(secret: Buffer, code: string, opts: { lastStep?: number; window?: number; now?: number } = {}): number | null {
  const c = String(code ?? '').replace(/\s/g, '')
  if (!/^\d{6}$/.test(c)) return null
  const step = totpStep(opts.now)
  const w = opts.window ?? 1
  let match: number | null = null
  for (let s = step - w; s <= step + w; s++) {
    if (safeEqual(hotp(secret, s), c) && s > (opts.lastStep ?? 0) && match === null) match = s
  }
  return match
}
export function newTotpSecret(): string { return base32Encode(randomBytes(20)) }
export function otpauthUrl(secretB32: string, account: string, issuer = 'Separe'): string {
  const label = encodeURIComponent(`${issuer}:${account}`)
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD}`
}

// ---------------------------------------------------------------- recovery codes
const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
/** 10 codes like "k7m2-xq9p-4t": 10 symbols from a 31-char alphabet ≈ 49 bits each. */
export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const b = randomBytes(10)
    const s = [...b].map((x) => RC_ALPHABET[x % RC_ALPHABET.length]).join('')
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`
  })
}
const normalizeRecoveryCode = (code: string) => String(code ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
export const hashRecoveryCode = (userId: string, code: string) => createHash('sha256').update(`${userId}:${normalizeRecoveryCode(code)}`).digest('hex')

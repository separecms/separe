// Internal (not a package entry point): the HMAC, base64url and constant-time helpers every signed thing in the SDK
// uses (draft-mode tokens and cookies, webhook signatures, signed live events). Web Crypto only, so it runs in Node,
// browsers and edge runtimes.

const enc = new TextEncoder()

/** UTF-8 bytes of a string; bytes and ArrayBuffers pass through as a Uint8Array. */
export const bytes = (v) => (typeof v === 'string' ? enc.encode(v) : v instanceof Uint8Array ? v : new Uint8Array(v))

/** An HMAC-SHA256 signing key from a secret (string or bytes). */
export function hmacKey(secret) {
  return crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

/** HMAC-SHA256 of `message` (string or bytes) with `secret` (string, bytes or a key from `hmacKey`). */
export async function hmacSha256(secret, message) {
  const key = secret && typeof secret === 'object' && 'algorithm' in secret ? secret : await hmacKey(secret)
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(message)))
}

/** base64url without padding. */
export function base64UrlEncode(data) {
  let s = ''
  for (const b of bytes(data)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** base64url (padding optional) to bytes; throws on invalid input. */
export function base64UrlDecode(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Lower-case hex of bytes. */
export const toHex = (data) => Array.from(bytes(data), (b) => b.toString(16).padStart(2, '0')).join('')

/** Constant-time comparison of two byte arrays (the length is not secret). */
export function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

/** Constant-time string comparison (the length is not secret). */
export function timingSafeEqualString(a, b) {
  a = String(a); b = String(b)
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

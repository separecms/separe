// Standard Webhooks signatures (Svix, Resend, Clerk …): `webhook-signature` (Svix: `svix-signature`) holds one or more
// space-separated `v1,<base64 HMAC-SHA256(key, "<id>.<timestamp>.<body>")>`. Used by the email delivery events
// (src/email/events.ts) and signed incoming automation hooks (src/automations/signature.ts); each caller reads its own
// headers, derives the key from its secret and checks the timestamp against its own window.
import { createHmac, timingSafeEqual } from 'node:crypto'

/** Constant-time: does any of `given` (decoded digests) equal `expected`? Every candidate is compared. */
export function anyEqual(expected: Buffer, given: Buffer[]): boolean {
  let ok = false
  for (const g of given) {
    const same = g.length === expected.length
    // Compare equal lengths only; a wrong length is compared with the expected digest itself so the time is the same.
    const r = timingSafeEqual(same ? g : expected, expected)
    ok = (same && r) || ok
  }
  return ok
}

/** A base64 or base64url digest as bytes; empty when it is not one. */
export const decodeBase64Digest = (s: string): Buffer => {
  const t = s.trim()
  return /^[A-Za-z0-9+/_-]+={0,2}$/.test(t) ? Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : Buffer.alloc(0)
}

/**
 * Check a Standard Webhooks signature header. `signatures`: how many `v1` entries it has (0: the request is unsigned);
 * `ok`: one of them signs `<id>.<timestamp>.<body>` with `key`; `digest`: the HMAC the server computed.
 */
export function verifyStandardWebhook(key: Buffer, id: string, timestamp: string, body: string | Buffer, sigHeader: string): { ok: boolean; signatures: number; digest: Buffer } {
  const sigs = sigHeader.split(/\s+/).filter((s) => s.startsWith('v1,')).map((s) => decodeBase64Digest(s.slice(3)))
  const digest = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest()
  return { ok: sigs.length > 0 && anyEqual(digest, sigs), signatures: sigs.length, digest }
}

/**
 * The HMAC key of a "whsec_<base64>" secret: strict base64 of at least `minBytes` bytes, or null. Junk after "whsec_"
 * would decode to an empty key, which anyone can sign with (TES-589), so every caller rejects a null key.
 */
export function whsecKey(secret: string, minBytes = 16): Buffer | null {
  const b64 = secret.startsWith('whsec_') ? secret.slice(6) : secret
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) return null
  const key = Buffer.from(b64, 'base64')
  return key.length >= minBytes && key.toString('base64') === b64 ? key : null
}
